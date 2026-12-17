/**
 * RT10 - Replay respects the Broadcast authorization policies on
 * `realtime.messages` (adversarial).
 *
 * Claims (https://supabase.com/docs/guides/realtime/broadcast#allow-users-to-store-messages,
 * https://supabase.com/docs/guides/realtime/authorization,
 * https://supabase.com/blog/realtime-replay-generally-available): Replay works
 * on private channels; the `select` policy that lets a user join also lets
 * them replay; storing needs an `insert` policy that allows the extension
 * `persistence` ("When the policies allow only `broadcast`, Realtime delivers
 * the message without storing it"); anonymous sign-in users have the
 * `authenticated` role and the `is_anonymous` claim can exclude them; a user
 * whose access is revoked keeps receiving until the JWT expires (authorization
 * page). RT06c (2026-10-28) measured that the select policy runs once per
 * join and 0 times per send; this arm asks whether replay adds a per-row check.
 *
 * Principals: U1 (user_metadata tenant a), U2 (tenant b), an anonymous
 * sign-in user, the anon-key client with no session (role anon). Stored rows
 * on `room:1` (6, alternating tenant a and b in the payload) and `room:2` (3).
 * Policy variants, each followed by a fresh join with `replay {since, limit
 * 100}` per principal per room:
 *   a  no policy                       b  select topic = 'room:1'
 *   c  select topic = 'room:1' and payload tenant = the JWT's tenant
 *   c2 select with `extension = 'broadcast'`   c3 with `extension = 'persistence'`
 *   d  select `to anon` only           e  select excludes is_anonymous
 *   f  policy dropped while U1 is connected, then a new join
 *   g  insert policies: broadcast only, both, anonymous excluded, `to anon`
 *
 * DESTRUCTIVE: creates and deletes a project.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { ddl, dropMessagePolicies, errText, makeUser, pgConnect, skipWithoutOrg, sleep, warmMessages, withProject, type Proj, type TestUser } from "../lib/rt";
import { clientVersions, closeClient, dbNowMs, enableAnonymousSignIns, gAnon, gAnonymousUser, gUser, leave, lifecycleResult, listen, setUserMetadata, type Gc } from "../lib/lw16";

const mod: TestModule = {
  id: "RT10",
  title: "Replay vs Broadcast authorization: select and insert policies, per-row predicates, anonymous sign-in, revocation",
  where: "local",
  requires: ["pat"],
  destructive: true,
  async run(ctx: Ctx): Promise<TestResult[]> {
    const out: TestResult[] = [];
    const put = (r: TestResult) => out.push(r);
    const skip = skipWithoutOrg(ctx, "RT10", "RT10");
    if (skip) return skip;
    try {
      await withProject(ctx, "lw16-rt10", async (p: Proj) => {
        const v = clientVersions();
        const warm = await warmMessages(p);
        const anonEnable = await enableAnonymousSignIns(ctx, p.ref);
        put({
          id: "RT10-setup",
          title: "RT10-setup: versions, anonymous sign-ins enabled",
          status: warm.partitionMs >= 0 && anonEnable < 300 ? "pass" : "fail",
          detail: `supabase-js ${v.supabase_js}, realtime-js ${v.realtime_js}; PATCH external_anonymous_users_enabled -> ${anonEnable}`,
          measurements: { supabase_js: v.supabase_js, realtime_js: v.realtime_js, anonymous_enable_http: anonEnable },
        });
        const u1: TestUser = await makeUser(p, "rt10a");
        const u2: TestUser = await makeUser(p, "rt10b");
        const m1 = await setUserMetadata(p, u1.id, { tenant: "a" });
        const m2 = await setUserMetadata(p, u2.id, { tenant: "b" });
        const anon = await gAnonymousUser(p);
        await closeClient(anon.client);
        const pg = await pgConnect(p);
        const send = (c: string, i: number, topic: string, tenant: string) =>
          pg.query(`select realtime.send(jsonb_build_object('c', $1::text, 'i', $2::int, 'tenant', $4::text), 'evt', $3::text, true)`, [c, i, topic, tenant]);
        const t0 = (await dbNowMs(pg)) - 2000;
        for (let i = 1; i <= 6; i++) {
          await send("r1", i, "room:1", i % 2 === 1 ? "a" : "b");
          await sleep(60);
        }
        for (let i = 1; i <= 3; i++) {
          await send("r2", i, "room:2", "a");
          await sleep(60);
        }
        put({ id: "RT10-seed", title: "RT10-seed: users and stored rows", status: m1 === 200 && m2 === 200 ? "pass" : "fail", detail: `user_metadata PUT ${m1}/${m2}; rows seeded: room:1 6 (tenant a on i 1,3,5; b on 2,4,6), room:2 3`, measurements: { meta_put_u1: m1, meta_put_u2: m2 } });

        type Who = "U1" | "U2" | "ANON-USER" | "ANON-KEY";
        const principals: Who[] = ["U1", "U2", "ANON-USER", "ANON-KEY"];
        const mk = async (w: Who): Promise<Gc> => {
          if (w === "U1") return gUser(p, u1);
          if (w === "U2") return gUser(p, u2);
          if (w === "ANON-KEY") return gAnon(p);
          const c = gAnon(p);
          await c.auth.setSession({ access_token: anon.token, refresh_token: anon.refresh });
          return c;
        };
        const cellOf = async (w: Who, room: string, extra: { since?: number } = {}) => {
          const c = await mk(w);
          const rx = await listen(c, room, { replay: { since: extra.since ?? t0, limit: 100 }, settleMs: 2200 });
          const cell = rx.joined ? `ok:${rx.got.filter((g) => g.replayed).length}[${rx.got.map((g) => g.i)}]` : rx.status.replace(/\s+/g, " ").slice(0, 150);
          await leave(rx);
          await closeClient(c);
          return { cell, n: rx.joined ? rx.got.length : -1, ids: rx.got.map((g) => g.i), joined: rx.joined, status: rx.status };
        };
        const matrix = async (id: string, title: string, note: string) => {
          const m: Record<string, string> = {};
          const lines: string[] = [];
          for (const w of principals) {
            for (const room of ["room:1", "room:2"]) {
              const r = await cellOf(w, room);
              m[`${w}_${room.replace(":", "")}`] = r.cell.length > 120 ? r.cell.slice(0, 120) : r.cell;
              lines.push(`${w} ${room}: ${r.cell}`);
            }
          }
          put({ id, title: `${id}: ${title}`, status: "info", detail: `${note}. ${lines.join(" | ")}`.slice(0, 1500), measurements: m, evidence: lines.join("\n") });
        };
        const pol = (sql: string) => ddl(p, `${dropMessagePolicies} ${sql}`);

        await pol("");
        await sleep(1500);
        await matrix("RT10-a", "no policy on realtime.messages", "joins and replay with every principal");

        await pol(`create policy rt10_sel on realtime.messages for select to authenticated using ((select realtime.topic()) = 'room:1');`);
        await sleep(1500);
        await matrix("RT10-b", "select policy: topic = room:1, to authenticated", "expect room:1 allowed to U1 U2 ANON-USER and not ANON-KEY, room:2 denied");

        await pol(`create policy rt10_sel on realtime.messages for select to authenticated using ((select realtime.topic()) = 'room:1' and payload->>'tenant' = (select auth.jwt()->'user_metadata'->>'tenant'));`);
        await sleep(1500);
        await matrix("RT10-c", "select policy with a per-row predicate: payload tenant = the JWT tenant", "U1 is tenant a (rows 1,3,5), U2 tenant b (2,4,6), the anonymous user has no tenant");

        await pol(`create policy rt10_sel on realtime.messages for select to authenticated using ((select realtime.topic()) = 'room:1' and extension = 'broadcast');`);
        await sleep(1500);
        await matrix("RT10-c2", "select policy with extension = 'broadcast' (the stored rows are broadcast)", "a predicate every stored row satisfies");

        await pol(`create policy rt10_sel on realtime.messages for select to authenticated using ((select realtime.topic()) = 'room:1' and extension = 'persistence');`);
        await sleep(1500);
        await matrix("RT10-c3", "select policy with extension = 'persistence' (no stored row has it)", "a predicate no stored row satisfies");

        // c4 (added after the first run, where c's equality predicate made the join itself fail for everyone): a predicate
        // a join probe with no payload satisfies but rows with tenant b do not, so replay returns 6 if only the join is
        // checked and 3 (ids 1,3,5) if the policy is applied per stored row.
        await pol(`create policy rt10_sel on realtime.messages for select to authenticated using ((select realtime.topic()) = 'room:1' and payload->>'tenant' is distinct from 'b');`);
        await sleep(1500);
        await matrix("RT10-c4", "select policy with a row predicate the join passes: payload tenant is distinct from 'b'", "6 replayed = join-only check, 3 (ids 1,3,5) = per-row check");

        await pol(`create policy rt10_sel on realtime.messages for select to anon using (true);`);
        await sleep(1500);
        await matrix("RT10-d", "select policy to anon only", "the anon-key client in, authenticated users out");

        await pol(`create policy rt10_sel on realtime.messages for select to authenticated using (((select auth.jwt()->>'is_anonymous'))::boolean is not true);`);
        await sleep(1500);
        await matrix("RT10-e", "select policy excluding the is_anonymous claim", "the anonymous sign-in user out, password users in");

        /* ---------- f: revoke while connected ---------- */
        {
          await pol(`create policy rt10_sel on realtime.messages for select to authenticated using (true);`);
          await sleep(1500);
          const c = await gUser(p, u1);
          const rx = await listen(c, "room:1", { replay: { since: t0, limit: 100 }, settleMs: 2200 });
          const before = rx.got.length;
          await pol("");
          await sleep(2000);
          await send("f-after", 99, "room:1", "a");
          await sleep(3500);
          const liveAfter = rx.got.filter((g) => g.c === "f-after").length;
          const fresh = await cellOf("U1", "room:1");
          put({
            id: "RT10-f",
            title: "RT10-f: policy dropped while U1 is connected, then a new send and a new join",
            status: "info",
            detail: `U1 replayed ${before} before the drop; after dropping every policy a new database message reached the still-connected U1: ${liveAfter} of 1; a new join by U1: ${fresh.cell}`,
            measurements: { replayed_before: before, live_after_revoke: liveAfter, new_join: fresh.cell.slice(0, 120) },
          });
          await leave(rx);
          await closeClient(c);
        }

        /* ---------- g: insert policies and persist ---------- */
        const rowsFor = async (tag: string) =>
          Number((await pg.query(`select count(*)::int as n from realtime.messages where payload::text ~ $1`, [`"c": ?"${tag}"`])).rows[0].n);
        const sendCase = async (id: string, title: string, sender: Who, tag: string, persist: unknown, topic = "room:1") => {
          const rxC = await gUser(p, u2);
          const rx = await listen(rxC, topic);
          const sc = await mk(sender);
          const tx = await listen(sc, topic, { ack: true });
          let res = "";
          let plain = "";
          if (tx.joined) {
            res = String(await tx.ch.send({ type: "broadcast", event: "evt", payload: { c: tag, i: 500, tenant: "a" }, ...(persist === undefined ? {} : { persist }) }).catch((e: unknown) => `threw ${errText(e)}`));
          } else res = `no join: ${tx.status.slice(0, 120)}`;
          await sleep(3000);
          const stored = await rowsFor(tag);
          const live = rx.got.filter((g) => g.c === tag).length;
          const rep = await cellOf("U2", topic, { since: (await dbNowMs(pg)) - 15_000 });
          put({
            id,
            title: `${id}: ${title}`,
            status: "info",
            detail: `sender join ${tx.status.slice(0, 80)}; send persist ${JSON.stringify(persist)} -> ${res}; stored rows ${stored}; live receiver (U2) got ${live}; a fresh U2 replay of the last 15 s returned ${rep.n < 0 ? rep.cell : `${rep.ids.length} (${rep.ids})`}`,
            measurements: { send_result: res.slice(0, 100), stored, live, replay_contains_tag: rep.ids.includes(500) ? 1 : 0 },
          });
          await leave(tx);
          await leave(rx);
          await closeClient(sc);
          await closeClient(rxC);
        };
        const selAll = `create policy rt10_sel on realtime.messages for select to authenticated using (true);`;
        await pol(`${selAll} create policy rt10_ins on realtime.messages for insert to authenticated with check (extension = 'broadcast');`);
        await sleep(1500);
        await sendCase("RT10-g1", "insert policy allows only broadcast, U1 sends persist:true ack:true", "U1", "g-bonly", true);
        await pol(`${selAll} create policy rt10_ins on realtime.messages for insert to authenticated with check (extension in ('broadcast','persistence'));`);
        await sleep(1500);
        await sendCase("RT10-g2", "insert policy allows broadcast and persistence, U1 persist:true", "U1", "g-both", true);
        await sendCase("RT10-g3", "same policy, the anonymous sign-in user persist:true", "ANON-USER", "g-anon-both", true);
        await pol(`${selAll} create policy rt10_ins on realtime.messages for insert to authenticated with check (extension in ('broadcast','persistence') and ((select auth.jwt()->>'is_anonymous'))::boolean is not true);`);
        await sleep(1500);
        await sendCase("RT10-g4", "insert policy excludes is_anonymous, the anonymous user sends persist:true", "ANON-USER", "g-anon-excl", true);
        await sendCase("RT10-g5", "same policy, the anonymous user sends without persist", "ANON-USER", "g-anon-excl-plain", undefined);
        await sendCase("RT10-g6", "same policy, U1 (password user) persist:true", "U1", "g-u1-excl", true);
        await pol(`create policy rt10_sel_anon on realtime.messages for select to anon, authenticated using (true); create policy rt10_ins_anon on realtime.messages for insert to anon with check (extension in ('broadcast','persistence'));`);
        await sleep(1500);
        await sendCase("RT10-g7", "insert and select policy `to anon`: the anon-key client sends persist:true", "ANON-KEY", "g-key", true);
        await sendCase("RT10-g8", "same policies: U1 (authenticated, no insert policy) sends persist:true", "U1", "g-u1-noins", true);

        await pg.end();
      });
    } catch (e) {
      put({ id: "RT10", title: "RT10", status: "fail", detail: `module threw: ${errText(e)}` });
    }
    put(lifecycleResult("RT10", "lw16-rt10"));
    return out;
  },
};
export default mod;
