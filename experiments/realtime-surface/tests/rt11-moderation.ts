/**
 * RT11 - moderating stored Broadcast messages with SQL.
 *
 * Claim (https://supabase.com/docs/guides/realtime/broadcast#when-to-use-replay):
 * "Delete a row in `realtime.messages` to remove a message, or update the
 * `payload` of a JSON message to edit it. Clients that join later replay the
 * corrected history." Also (same page, "How long messages are kept"): the
 * `expires_at` column holds the time replay stops returning a message, and
 * database-sent messages have none.
 *
 * One throwaway project, one user, policies allowing select and
 * insert (`broadcast`, `persistence`) for `authenticated`, supabase-js
 * 2.120.1. Seven messages on one topic: five persisted by a WebSocket
 * `send` (`persist: true`, `ack: true`) and two sent by `realtime.send`.
 *   RT11a   who owns the table, which roles hold which privileges, RLS on
 *   RT11b   baseline replay (7), as `postgres`: delete one row and update
 *           another's payload, then a fresh replay and what an already
 *           connected client received
 *   RT11c   the same delete and update as the `authenticated` role with no
 *           delete/update policy, then with policies
 *   RT11d   `expires_at` edits: set a persisted row's expires_at into the
 *           past; set one on a database-sent row (which has none)
 *
 * DESTRUCTIVE: creates and deletes a project.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { ddl, dropMessagePolicies, errText, makeUser, pgConnect, skipWithoutOrg, sleep, warmMessages, withProject, type Proj, type TestUser } from "../lib/rt";
import { clientVersions, closeClient, dbNowMs, gUser, leave, lifecycleResult, listen } from "../lib/lw16";

const mod: TestModule = {
  id: "RT11",
  title: "Moderation by SQL: delete and update rows in realtime.messages, then replay; authenticated role; expires_at edits",
  where: "local",
  requires: ["pat"],
  destructive: true,
  async run(ctx: Ctx): Promise<TestResult[]> {
    const out: TestResult[] = [];
    const put = (r: TestResult) => out.push(r);
    const skip = skipWithoutOrg(ctx, "RT11", "RT11");
    if (skip) return skip;
    try {
      await withProject(ctx, "lw16-rt11", async (p: Proj) => {
        const v = clientVersions();
        const warm = await warmMessages(p);
        put({ id: "RT11-setup", title: "RT11-setup: client versions", status: warm.partitionMs >= 0 ? "pass" : "fail", detail: `supabase-js ${v.supabase_js}, realtime-js ${v.realtime_js}`, measurements: { supabase_js: v.supabase_js, realtime_js: v.realtime_js } });
        const user: TestUser = await makeUser(p, "rt11");
        const other: TestUser = await makeUser(p, "rt11o");
        await ddl(
          p,
          `${dropMessagePolicies}
           create policy rt11_read on realtime.messages for select to authenticated using (true);
           create policy rt11_write on realtime.messages for insert to authenticated with check (extension in ('broadcast','persistence'));`,
        );
        const pg = await pgConnect(p);
        const topic = "rt11:a";

        /* ---------- RT11a: ownership and privileges ---------- */
        const own = (
          await pg.query(`select c.relowner::regrole::text as owner, c.relrowsecurity as rls, c.relforcerowsecurity as forced, current_user as me,
              has_table_privilege('postgres', 'realtime.messages', 'DELETE') as pg_del, has_table_privilege('postgres', 'realtime.messages', 'UPDATE') as pg_upd,
              has_table_privilege('authenticated', 'realtime.messages', 'DELETE') as auth_del, has_table_privilege('authenticated', 'realtime.messages', 'UPDATE') as auth_upd,
              has_table_privilege('authenticated', 'realtime.messages', 'SELECT') as auth_sel, has_table_privilege('authenticated', 'realtime.messages', 'INSERT') as auth_ins
             from pg_class c where c.oid = 'realtime.messages'::regclass`)
        ).rows[0];
        put({
          id: "RT11a",
          title: "RT11a: realtime.messages ownership, RLS and table privileges",
          status: "info",
          detail: `owner ${own.owner}, RLS ${own.rls}, forced ${own.forced}; session user ${own.me}; postgres DELETE ${own.pg_del} UPDATE ${own.pg_upd}; authenticated SELECT ${own.auth_sel} INSERT ${own.auth_ins} DELETE ${own.auth_del} UPDATE ${own.auth_upd}`,
          measurements: { owner: own.owner, rls: String(own.rls), session_user: own.me, postgres_delete: String(own.pg_del), postgres_update: String(own.pg_upd), authenticated_delete: String(own.auth_del), authenticated_update: String(own.auth_upd) },
        });

        /* ---------- seed: 5 persisted, 2 database-sent ---------- */
        const t0 = (await dbNowMs(pg)) - 2000;
        const sender = await gUser(p, user);
        const tx = await listen(sender, topic, { ack: true });
        const results: string[] = [];
        for (let i = 1; i <= 5; i++) results.push(String(await tx.ch.send({ type: "broadcast", event: "evt", payload: { c: "m", i }, persist: true })));
        for (let i = 6; i <= 7; i++) await pg.query(`select realtime.send(jsonb_build_object('c', 'm', 'i', $1::int), 'evt', $2::text, true)`, [i, topic]);
        await sleep(2500);
        const shape = (await pg.query(`select id, extension, payload::text as pl, expires_at is not null as has_exp from realtime.messages where topic = $1 order by inserted_at`, [topic])).rows;
        put({
          id: "RT11-seed",
          title: "RT11-seed: 5 persisted by WebSocket send, 2 by realtime.send",
          status: shape.length === 7 ? "pass" : "fail",
          detail: `send results [${results}]; rows ${shape.length}; payload of row 1 ${shape[0]?.pl}; payload of row 6 ${shape[5]?.pl}; extension by row [${shape.map((r) => r.extension)}]; expires_at set by row [${shape.map((r) => (r.has_exp ? 1 : 0))}]`,
          measurements: { rows: shape.length, persisted_ok: results.filter((x) => x === "ok").length },
        });

        const find = (n: number) => `payload::text ~ '"i": ?${n}([^0-9]|$)'`;
        const replay = async (label: string, since = t0) => {
          const c = await gUser(p, user);
          const rx = await listen(c, topic, { replay: { since, limit: 100 }, settleMs: 2500 });
          const g = rx.got.map((m) => ({ i: m.i, r: m.replayed, raw: m.raw }));
          await leave(rx);
          await closeClient(c);
          return { status: rx.status, ids: g.map((x) => x.i), raws: g, label };
        };
        const base = await replay("baseline");
        put({ id: "RT11b-baseline", title: "RT11b: baseline replay of the 7 messages", status: base.ids.length === 7 ? "pass" : "info", detail: `join ${base.status}; replayed [${base.ids}]`, measurements: { replayed: base.ids.length } });

        // an already connected client, joined live (no replay), to see whether moderation sends it anything
        const watcherC = await gUser(p, other);
        const watcher = await listen(watcherC, topic);

        /* ---------- RT11b: moderation as postgres ---------- */
        const run = async (q: string, args: unknown[] = []) => {
          try {
            const r = await pg.query(q, args);
            return { ok: true, n: r.rowCount ?? 0, err: "", rows: r.rows };
          } catch (e) {
            return { ok: false, n: 0, err: errText(e), rows: [] as any[] };
          }
        };
        const del = await run(`delete from realtime.messages where topic = $1 and ${find(2)} returning id`, [topic]);
        const upd = await run(`update realtime.messages set payload = payload || jsonb_build_object('edited', true, 'note', 'moderated') where topic = $1 and ${find(4)} returning payload::text as pl`, [topic]);
        const updDb = await run(`update realtime.messages set payload = payload || jsonb_build_object('edited', true) where topic = $1 and ${find(6)} returning payload::text as pl`, [topic]);
        await sleep(1500);
        const after = await replay("after");
        const edited4 = after.raws.find((g) => g.i === 4)?.raw ?? "";
        const edited6 = after.raws.find((g) => g.i === 6)?.raw ?? "";
        put({
          id: "RT11b-postgres",
          title: "RT11b: as postgres, delete message 2 (persisted), edit the payload of 4 (persisted) and 6 (database-sent)",
          status: del.ok && upd.ok ? "info" : "info",
          detail: `delete ${del.ok ? `rowCount ${del.n}` : del.err}; update 4 ${upd.ok ? `rowCount ${upd.n}` : upd.err}; update 6 ${updDb.ok ? `rowCount ${updDb.n}` : updDb.err}; fresh replay [${after.ids}] (message 2 ${after.ids.includes(2) ? "still there" : "gone"}); message 4 replayed with edit: ${edited4.includes("moderated")}; message 6 with edit: ${edited6.includes("edited")}; the client already connected received ${watcher.got.length} message(s) after the moderation`,
          measurements: { delete_rows: del.ok ? del.n : -1, update4_rows: upd.ok ? upd.n : -1, update6_rows: updDb.ok ? updDb.n : -1, replayed_after: after.ids.length, msg2_in_replay: after.ids.includes(2) ? 1 : 0, msg4_edit_replayed: edited4.includes("moderated") ? 1 : 0, msg6_edit_replayed: edited6.includes("edited") ? 1 : 0, connected_client_events: watcher.got.length },
          evidence: `replay after: ${after.raws.map((g) => g.raw).join("\n")}`,
        });
        await leave(watcher);
        await closeClient(watcherC);

        /* ---------- RT11c: as the authenticated role ---------- */
        const asAuth = async (q: string, args: unknown[] = []) => {
          try {
            await pg.query("begin");
            await pg.query("set local role authenticated");
            await pg.query(`select set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', $2, true)`, [JSON.stringify({ sub: user.id, role: "authenticated" }), user.id]);
            const r = await pg.query(q, args);
            await pg.query("commit");
            return { ok: true, n: r.rowCount ?? 0, err: "" };
          } catch (e) {
            await pg.query("rollback").catch(() => null);
            return { ok: false, n: 0, err: errText(e) };
          }
        };
        const aDel1 = await asAuth(`delete from realtime.messages where topic = $1 and ${find(3)}`, [topic]);
        const aUpd1 = await asAuth(`update realtime.messages set payload = payload || '{"x":1}'::jsonb where topic = $1 and ${find(3)}`, [topic]);
        await ddl(p, `create policy rt11_del on realtime.messages for delete to authenticated using (true); create policy rt11_upd on realtime.messages for update to authenticated using (true) with check (true);`);
        await sleep(1000);
        const aUpd2 = await asAuth(`update realtime.messages set payload = payload || '{"x":1}'::jsonb where topic = $1 and ${find(3)}`, [topic]);
        const aDel2 = await asAuth(`delete from realtime.messages where topic = $1 and ${find(3)}`, [topic]);
        const afterAuth = await replay("after-auth");
        put({
          id: "RT11c",
          title: "RT11c: delete and update as the authenticated role, without and with delete/update policies",
          status: "info",
          detail: `no policy: delete ${aDel1.ok ? `rowCount ${aDel1.n}` : aDel1.err}; update ${aUpd1.ok ? `rowCount ${aUpd1.n}` : aUpd1.err}. With policies: update ${aUpd2.ok ? `rowCount ${aUpd2.n}` : aUpd2.err}; delete ${aDel2.ok ? `rowCount ${aDel2.n}` : aDel2.err}; replay afterwards [${afterAuth.ids}] (message 3 ${afterAuth.ids.includes(3) ? "still there" : "gone"})`,
          measurements: { nopolicy_delete: aDel1.ok ? `rows ${aDel1.n}` : aDel1.err.slice(0, 80), nopolicy_update: aUpd1.ok ? `rows ${aUpd1.n}` : aUpd1.err.slice(0, 80), policy_update_rows: aUpd2.ok ? aUpd2.n : -1, policy_delete_rows: aDel2.ok ? aDel2.n : -1, msg3_in_replay_after: afterAuth.ids.includes(3) ? 1 : 0 },
        });

        /* ---------- RT11d: expires_at edits ---------- */
        {
          const c = await gUser(p, user);
          const t2 = await listen(c, topic, { ack: true });
          await t2.ch.send({ type: "broadcast", event: "evt", payload: { c: "x", i: 101 }, persist: { ttl: 3600 } });
          await t2.ch.send({ type: "broadcast", event: "evt", payload: { c: "x", i: 102 }, persist: { ttl: 3600 } });
          await sleep(2500);
          const sinceX = (await dbNowMs(pg)) - 8000;
          const pre = await replay("expires-pre", sinceX);
          const e1 = await run(`update realtime.messages set expires_at = now() - interval '1 second' where topic = $1 and ${find(101)} returning expires_at::text as e`, [topic]);
          const e2 = await run(`update realtime.messages set expires_at = now() - interval '1 second' where topic = $1 and ${find(7)} returning expires_at::text as e`, [topic]);
          await sleep(1500);
          const post = await replay("expires-post", t0);
          put({
            id: "RT11d",
            title: "RT11d: expires_at set into the past on a persisted row (101) and on a database-sent row (7)",
            status: "info",
            detail: `before the edit a replay of the last 8 s returned [${pre.ids}]; update 101 ${e1.ok ? `rowCount ${e1.n}` : e1.err}; update 7 ${e2.ok ? `rowCount ${e2.n}` : e2.err}; replay since the start now returns [${post.ids}] (101 ${post.ids.includes(101) ? "returned" : "dropped"}, 102 ${post.ids.includes(102) ? "returned" : "dropped"}, 7 ${post.ids.includes(7) ? "returned" : "dropped"})`,
            measurements: { update_persisted_rows: e1.ok ? e1.n : -1, update_dbsent_rows: e2.ok ? e2.n : -1, persisted_expired_dropped: post.ids.includes(101) ? 0 : 1, persisted_other_kept: post.ids.includes(102) ? 1 : 0, dbsent_expired_dropped: post.ids.includes(7) ? 0 : 1 },
          });
          await leave(t2);
          await closeClient(c);
        }
        await leave(tx);
        await closeClient(sender);
        await pg.end();
      });
    } catch (e) {
      put({ id: "RT11", title: "RT11", status: "fail", detail: `module threw: ${errText(e)}` });
    }
    put(lifecycleResult("RT11", "lw16-rt11"));
    return out;
  },
};
export default mod;
