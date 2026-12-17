/**
 * RT09 - `ttl` against retention, `expires_at`, and the daily partition drop.
 * TWO PHASES over about four days on one KEPT project; skips unless `PHASE` is
 * set.
 *
 * Claims (https://supabase.com/docs/guides/realtime/broadcast#how-long-messages-are-kept):
 * "Realtime keeps messages for 72 hours. It stores them in daily partitions and
 * drops a whole partition at once, so a row can stay a little longer before
 * Realtime deletes it. This applies to every row in `realtime.messages`";
 * "`ttl` sets how long replay returns a message, not how long Realtime keeps
 * it. The `expires_at` column holds the UTC time when replay stops returning
 * the message. After that, the row stays until Realtime drops its partition,
 * and a direct `select` on the table still returns it"; "Broadcast from the
 * Database doesn't support `ttl`, so its messages have no `expires_at`".
 * RT03 (2026-10-10) could not observe the boundary ("at least 72 hours and at
 * most 4 days" in the docs text read then).
 *
 *   PHASE=start   creates `rt-lw16-rt09-` (Team-plan lab org, default
 *                 compute), sends one message per ttl (1 s, 5 s, 3600 s,
 *                 86400 s, `persist: true`) from a WebSocket sender with
 *                 `ack: true` plus one `realtime.send`, replays at +3 s and
 *                 +8 s after the 5 s ttl message, reads `expires_at -
 *                 inserted_at` and the partitions of `realtime.messages`, tries
 *                 to back-date `inserted_at`, and writes the project ref, the
 *                 database password, the test user and the message tags to
 *                 `evidence/rt09-state.json` (gitignored). The project is NOT
 *                 deleted.
 *   PHASE=check   reads that file and records, with the age of the messages:
 *                 which messages replay returns (`since` at the start and
 *                 `since` four days back), whether each row is still
 *                 selectable, its `expires_at`, and the partition list with
 *                 bounds. Run it at intervals (for example +1 h, +24 h, +48 h,
 *                 +71 h, +73 h, +76 h, +96 h). It deletes the project when
 *                 `FINAL=1` is set or when the age passes 100 hours, and
 *                 records the delete HTTP status.
 *
 *   sx SUPABASE_ACCESS_TOKEN -- env PVLAB_ORG_PRO=<team lab org slug> PHASE=start make run ONLY=RT09
 *   sx SUPABASE_ACCESS_TOKEN -- env PVLAB_ORG_PRO=<team lab org slug> PHASE=check make run ONLY=RT09
 *   ... PHASE=check FINAL=1 make run ONLY=RT09        # last check, then delete
 *
 * Cost: one default-compute project for about four days (compute hours only).
 * DESTRUCTIVE: creates a project and, on the final check, deletes it.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { mgmt } from "../../../harness/src/mgmt";
import { fetchKeys } from "../../../harness/src/platform";
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { ddl, dropMessagePolicies, errText, makeUser, pgConnect, skipWithoutOrg, sleep, warmMessages, withProject, type Proj, type TestUser } from "../lib/rt";
import { clientVersions, closeClient, dbNowMs, gUser, leave, lifecycleResult, listen } from "../lib/lw16";

const STATE = new URL("../evidence/rt09-state.json", import.meta.url);

interface State {
  ref: string;
  name: string;
  dbPass: string;
  user: { id: string; email: string; password: string };
  startedAt: string;
  sinceMs: number;
  topic: string;
  tags: Array<{ tag: string; kind: string; ttl: number | null }>;
  checks: Array<Record<string, unknown>>;
  final?: { deletedAt: string; http: number };
}

const partitionsSql = `select c.relname as name, pg_get_expr(c.relpartbound, c.oid) as bound,
    (select count(*) from realtime.messages m where m.tableoid = c.oid)::int as n
  from pg_inherits i join pg_class c on c.oid = i.inhrelid where i.inhparent = 'realtime.messages'::regclass order by c.relname`;

const mod: TestModule = {
  id: "RT09",
  title: "ttl vs retention and expires_at: two phases on a kept project (PHASE=start, PHASE=check)",
  where: "local",
  requires: ["pat"],
  destructive: true,
  async run(ctx: Ctx): Promise<TestResult[]> {
    const phase = process.env.PHASE ?? "";
    if (phase !== "start" && phase !== "check") {
      return [{ id: "RT09", title: "RT09", status: "skip", detail: "PHASE=start or PHASE=check not set (two-phase module, see the file header)" }];
    }
    const out: TestResult[] = [];
    const put = (r: TestResult) => out.push(r);

    if (phase === "start") {
      const skip = skipWithoutOrg(ctx, "RT09", "RT09");
      if (skip) return skip;
      if (existsSync(STATE)) {
        return [{ id: "RT09", title: "RT09", status: "fail", detail: "evidence/rt09-state.json already exists: a kept project may still be running; finish it with PHASE=check FINAL=1 or move the file aside" }];
      }
      try {
        await withProject(
          ctx,
          "lw16-rt09",
          async (p: Proj) => {
           // keep: true means withProject never deletes; a throw before the state file is written would orphan the project
           try {
            const v = clientVersions();
            const warm = await warmMessages(p);
            put({ id: "RT09-setup", title: "RT09-setup: client versions", status: warm.partitionMs >= 0 ? "pass" : "fail", detail: `supabase-js ${v.supabase_js}, realtime-js ${v.realtime_js}`, measurements: { supabase_js: v.supabase_js, realtime_js: v.realtime_js } });
            const user: TestUser = await makeUser(p, "rt09");
            await ddl(
              p,
              `${dropMessagePolicies}
               create policy rt09_read on realtime.messages for select to authenticated using (true);
               create policy rt09_write on realtime.messages for insert to authenticated with check (extension in ('broadcast','persistence'));`,
            );
            const pg = await pgConnect(p);
            const topic = "rt09:a";
            const sinceMs = (await dbNowMs(pg)) - 2000;
            const c = await gUser(p, user);
            const tx = await listen(c, topic, { ack: true });
            const tags: State["tags"] = [];
            const sendOne = async (tag: string, i: number, persist: unknown, ttl: number | null, kind: string) => {
              const res = String(await tx.ch.send({ type: "broadcast", event: "evt", payload: { c: tag, i }, persist }).catch((e: unknown) => `threw ${errText(e)}`));
              tags.push({ tag, kind, ttl });
              return res;
            };
            const t5 = Date.now();
            const results = [
              await sendOne("ttl5", 1, { ttl: 5 }, 5, "client"),
              await sendOne("ttl1", 2, { ttl: 1 }, 1, "client"),
              await sendOne("ttl3600", 3, { ttl: 3600 }, 3600, "client"),
              await sendOne("ttl86400", 4, { ttl: 86400 }, 86400, "client"),
              await sendOne("ptrue", 5, true, 259200, "client"),
            ];
            await pg.query(`select realtime.send(jsonb_build_object('c', 'dbsent', 'i', 6), 'evt', $1::text, true)`, [topic]);
            tags.push({ tag: "dbsent", kind: "database", ttl: null });
            const replayAt = async (waitUntilMs: number) => {
              await sleep(Math.max(0, t5 + waitUntilMs - Date.now()));
              const rc = await gUser(p, user);
              const rx = await listen(rc, topic, { replay: { since: sinceMs, limit: 100 }, settleMs: 1500 });
              const got = rx.got.map((m) => m.c);
              await leave(rx);
              await closeClient(rc);
              return got;
            };
            const r3 = await replayAt(3000);
            const r8 = await replayAt(8000);
            const rowsNow = (await pg.query(`select payload::text as pl, extension, inserted_at::text as ins, expires_at::text as exp, round(extract(epoch from (expires_at - inserted_at))::numeric, 3)::text as ttl_s from realtime.messages where topic = $1 order by inserted_at`, [topic])).rows;
            const parts = (await pg.query(partitionsSql)).rows;
            put({
              id: "RT09-start",
              title: "RT09-start: messages with ttl 1, 5, 3600, 86400, persist:true and one database-sent; replay at +3 s and +8 s",
              status: "info",
              detail: `send results [${results}]; replay at +3 s after the ttl-5 send returned [${r3}]; at +8 s [${r8}]; rows ${rowsNow.length}, expires_at - inserted_at by row [${rowsNow.map((r) => r.ttl_s ?? "null")}]; partitions ${parts.map((r) => `${r.name} ${r.bound} (${r.n})`).join("; ")}`,
              measurements: { replay_3s: r3.join(","), replay_8s: r8.join(","), rows: rowsNow.length, partitions: parts.length },
              evidence: rowsNow.map((r) => `${r.pl} | ${r.extension} | inserted ${r.ins} | expires ${r.exp ?? "null"} | ttl_s ${r.ttl_s ?? "null"}`).join("\n"),
            });
            // back-dating shortcut: does the schema allow a row older than the partitions?
            const back = async (q: string) => {
              try {
                const r = await pg.query(q);
                return `ok rowCount ${r.rowCount}`;
              } catch (e) {
                return errText(e);
              }
            };
            const bInsert = await back(`insert into realtime.messages (topic, extension, payload, event, private, inserted_at, updated_at) values ('rt09:back', 'broadcast', '{"c":"back-insert","i":7}', 'evt', true, now() - interval '4 days', now() - interval '4 days')`);
            const bUpdate = await back(`update realtime.messages set inserted_at = inserted_at - interval '4 days' where topic = '${topic}' and payload::text ~ '"c": ?"ttl3600"'`);
            put({ id: "RT09-backdate", title: "RT09-backdate: back-dating inserted_at as the database role", status: "info", detail: `insert with inserted_at four days old: ${bInsert}; update of an existing row's inserted_at: ${bUpdate}`, measurements: { insert_old: bInsert.slice(0, 120), update_old: bUpdate.slice(0, 120) } });
            const state: State = { ref: p.ref, name: `rt-lw16-rt09`, dbPass: p.dbPass, user: { id: user.id, email: user.email, password: user.password }, startedAt: new Date(t5).toISOString(), sinceMs, topic, tags, checks: [] };
            writeFileSync(STATE, JSON.stringify(state, null, 2));
            await leave(tx);
            await closeClient(c);
            await pg.end();
           } catch (e) {
            if (!existsSync(STATE)) {
              const d = await mgmt(ctx, "DELETE", `/projects/${p.ref}`);
              put({ id: "RT09-teardown", title: "RT09-teardown: start failed before the state file, project deleted", status: d.status === 200 ? "info" : "fail", detail: `DELETE HTTP ${d.status}` });
            }
            throw e;
           }
          },
          { keep: true },
        );
      } catch (e) {
        put({ id: "RT09", title: "RT09", status: "fail", detail: `module threw: ${errText(e)}` });
      }
      put(lifecycleResult("RT09", "lw16-rt09"));
      return out;
    }

    /* ---------- PHASE=check ---------- */
    if (!existsSync(STATE)) return [{ id: "RT09", title: "RT09", status: "skip", detail: "evidence/rt09-state.json not found: run PHASE=start first" }];
    const st = JSON.parse(readFileSync(STATE, "utf8")) as State;
    if (st.final) return [{ id: "RT09", title: "RT09", status: "skip", detail: `the project was already deleted at ${st.final.deletedAt} (HTTP ${st.final.http})` }];
    try {
      const pctx: Ctx = { ...ctx, ref: st.ref };
      const keys = await fetchKeys(pctx);
      const host = `${st.ref}.${ctx.apiHostSuffix ?? "supabase.co"}`;
      const p: Proj = { ref: st.ref, url: `https://${host}`, host, anon: keys.anon, service: keys.service, ctx: pctx, owned: false, dbPass: st.dbPass };
      const user: TestUser = { id: st.user.id, email: st.user.email, password: st.user.password, token: "" };
      const ageH = (Date.now() - Date.parse(st.startedAt)) / 3_600_000;
      const pg = await pgConnect(p);
      const replayWith = async (since: number) => {
        const c = await gUser(p, user);
        const rx = await listen(c, st.topic, { replay: { since, limit: 100 }, settleMs: 2500 });
        const got = rx.got.map((m) => m.c);
        const status = rx.status;
        await leave(rx);
        await closeClient(c);
        return { got, status };
      };
      const rStart = await replayWith(st.sinceMs);
      const rBack = await replayWith(Date.now() - 4 * 86_400_000);
      const rows = (await pg.query(`select payload::text as pl, extension, inserted_at::text as ins, expires_at::text as exp, (expires_at is not null and expires_at < now()) as expired, tableoid::regclass::text as part from realtime.messages where topic = $1 order by inserted_at`, [st.topic])).rows;
      const tagOf = (pl: string) => (/"c": ?"([^"]+)"/.exec(pl) ?? [])[1] ?? "?";
      const parts = (await pg.query(partitionsSql)).rows;
      const nowDb = (await pg.query(`select now()::text as n`)).rows[0].n;
      const rowTags = rows.map((r) => tagOf(String(r.pl)));
      const expiredTags = rows.filter((r) => r.expired).map((r) => tagOf(String(r.pl)));
      const check = {
        at: new Date().toISOString(),
        age_h: Math.round(ageH * 100) / 100,
        replay_since_start: rStart.got,
        replay_since_4d: rBack.got,
        rows_selectable: rowTags,
        rows_past_expires_at: expiredTags,
        partitions: parts.map((r) => `${r.name} ${r.bound} (${r.n})`),
      };
      st.checks.push(check);
      put({
        id: `RT09-check-${st.checks.length}`,
        title: `RT09-check ${st.checks.length}: age ${check.age_h} h`,
        status: "info",
        detail: `replay since the start returns [${rStart.got}] (join ${rStart.status}); since four days back [${rBack.got}]; rows still selectable [${rowTags}]; rows whose expires_at has passed [${expiredTags}]; partitions ${check.partitions.join("; ")}; database now ${nowDb}`,
        measurements: { age_h: check.age_h, replayed: rStart.got.length, replayed_4d: rBack.got.length, rows_selectable: rowTags.length, rows_past_expires_at: expiredTags.length, partitions: parts.length, replay_tags: rStart.got.join(",") },
        evidence: rows.map((r) => `${tagOf(String(r.pl))} | partition ${r.part} | inserted ${r.ins} | expires ${r.exp ?? "null"}`).join("\n"),
      });
      await pg.end();
      if (process.env.FINAL === "1" || ageH >= 100) {
        const d = await mgmt(pctx, "DELETE", `/projects/${st.ref}`);
        const when = new Date().toISOString();
        st.final = { deletedAt: when, http: d.status };
        put({ id: "RT09-lifecycle", title: "RT09-lifecycle: kept project deleted after the final check", status: d.status === 200 ? "pass" : "fail", detail: `created ${st.startedAt}; deleted ${when} HTTP ${d.status}`, measurements: { delete_http: d.status, age_h: check.age_h } });
      }
      writeFileSync(STATE, JSON.stringify(st, null, 2));
    } catch (e) {
      put({ id: "RT09", title: "RT09", status: "fail", detail: `check threw: ${errText(e)}` });
    }
    return out;
  },
};
export default mod;
