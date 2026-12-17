/**
 * RT07 - RT03 again at the Replay GA ceilings.
 *
 * Claims (https://supabase.com/docs/guides/realtime/broadcast#get-earlier-messages
 * and https://supabase.com/blog/realtime-replay-generally-available): `limit`
 * is 1 to 100, default 25, replay returns the most recent `limit` messages
 * oldest first, and messages sent in the same database transaction keep the
 * order they were sent in. RT03 (2026-10-10) measured the old ceiling: 26, 100
 * clamped to 25 with no error. Superseded here: the cap, the default.
 *
 * One throwaway project, an authenticated user with select and insert
 * policies on `realtime.messages`, supabase-js 2.120.1 (`supabase-js-gl`).
 *   RT07a   120 `realtime.send` messages as separate autocommit statements on
 *           one private topic (distinct `inserted_at` counted)
 *   RT07b   5 transactions of 10 `realtime.send` each on a second topic
 *   RT07c   a fresh subscriber per `limit` through supabase-js: omitted, 1, 25,
 *           26, 100, 101, 0, -1, "25", 1.5, 1000, null; count, `i` sequence,
 *           join error
 *   RT07d   raw Phoenix joins for the same odd values, so the server's own
 *           reply is visible; missing and non-numeric `since`
 *   RT07e   same-transaction order: replay of the 50 transaction messages
 *   RT07f   `since` at the millisecond boundary of messages 30, 60 and 90
 *           (floor - 1, floor, floor + 1 ms; 3 fresh subscribers each) with the
 *           microsecond remainder of `inserted_at`
 *
 * DESTRUCTIVE: creates and deletes a project.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { ddl, dropMessagePolicies, errText, makeUser, pgConnect, skipWithoutOrg, sleep, warmMessages, withProject, type Proj, type TestUser } from "../lib/rt";
import { clientVersions, closeClient, dbNowMs, gUser, isAsc, leave, lifecycleResult, listen, rawJoin, seq } from "../lib/lw16";

const mod: TestModule = {
  id: "RT07",
  title: "Replay at the GA ceilings: limit 1 to 100, 101, 0, -1, string; since at the ms boundary; same-transaction order",
  where: "local",
  requires: ["pat"],
  destructive: true,
  async run(ctx: Ctx): Promise<TestResult[]> {
    const out: TestResult[] = [];
    const put = (r: TestResult) => out.push(r);
    const skip = skipWithoutOrg(ctx, "RT07", "RT07");
    if (skip) return skip;
    try {
      await withProject(ctx, "lw16-rt07", async (p: Proj) => {
        const v = clientVersions();
        const warm = await warmMessages(p);
        put({
          id: "RT07-setup",
          title: "RT07-setup: client versions",
          status: warm.partitionMs >= 0 ? "pass" : "fail",
          detail: `supabase-js ${v.supabase_js}, realtime-js ${v.realtime_js}; partition ${warm.partitionMs} ms after the first join`,
          measurements: { supabase_js: v.supabase_js, realtime_js: v.realtime_js },
        });
        const user: TestUser = await makeUser(p, "rt07");
        await ddl(
          p,
          `${dropMessagePolicies}
           create policy rt07_read on realtime.messages for select to authenticated using (true);
           create policy rt07_write on realtime.messages for insert to authenticated with check (extension in ('broadcast','persistence'));`,
        );
        const pg = await pgConnect(p);
        const send = (c: string, i: number, topic: string) => pg.query(`select realtime.send(jsonb_build_object('c', $1::text, 'i', $2::int), 'evt', $3::text, true)`, [c, i, topic]);

        /* ---------- RT07a: 120 autocommit sends ---------- */
        const since0 = (await dbNowMs(pg)) - 2000;
        for (let i = 1; i <= 120; i++) {
          await send("a", i, "rt07:a");
          await sleep(40);
        }
        const pa = (await pg.query(`select count(*)::int as n, count(distinct inserted_at)::int as d from realtime.messages where topic = 'rt07:a'`)).rows[0];
        put({ id: "RT07a", title: "RT07a: 120 realtime.send messages persisted", status: pa.n === 120 ? "pass" : "fail", detail: `rows ${pa.n}, distinct inserted_at ${pa.d}`, measurements: { persisted: pa.n, distinct_inserted_at: pa.d } });

        /* ---------- RT07b: 5 transactions x 10 ---------- */
        const sinceTx = (await dbNowMs(pg)) - 1000;
        for (let t = 0; t < 5; t++) {
          await pg.query("begin");
          for (let k = 1; k <= 10; k++) await send("tx", t * 10 + k, "rt07:tx");
          await pg.query("commit");
          await sleep(60);
        }
        const pb = (await pg.query(`select count(*)::int as n, count(distinct inserted_at)::int as d from realtime.messages where topic = 'rt07:tx'`)).rows[0];
        put({ id: "RT07b", title: "RT07b: 5 transactions of 10 realtime.send", status: pb.n === 50 ? "pass" : "fail", detail: `rows ${pb.n}, distinct inserted_at ${pb.d} (one per transaction would be 5)`, measurements: { persisted: pb.n, distinct_inserted_at: pb.d } });

        const replayOnce = async (topic: string, replay: Record<string, unknown>, settleMs = 2500) => {
          const c = await gUser(p, user);
          const rx = await listen(c, topic, { replay, settleMs });
          const got = rx.got;
          await leave(rx);
          await closeClient(c);
          return { rx, got };
        };

        /* ---------- RT07c: limit sweep through supabase-js ---------- */
        const limits: Array<[string, unknown, boolean]> = [
          ["omitted", undefined, false],
          ["1", 1, true],
          ["25", 25, true],
          ["26", 26, true],
          ["100", 100, true],
          ["101", 101, true],
          ["0", 0, true],
          ["-1", -1, true],
          ["str25", "25", true],
          ["1.5", 1.5, true],
          ["1000", 1000, true],
          ["null", null, true],
        ];
        for (const [name, lim, has] of limits) {
          const { rx, got } = await replayOnce("rt07:a", { since: since0, ...(has ? { limit: lim } : {}) });
          const order = seq(got);
          put({
            id: `RT07c-${name}`,
            title: `RT07c: replay since before message 1, limit ${name}`,
            status: "info",
            detail: rx.ctorError ? `constructor: ${rx.ctorError}` : `join ${rx.status}; received ${got.length}, replayed ${got.filter((g) => g.replayed).length}; first ${order[0] ?? "-"} last ${order.at(-1) ?? "-"}`,
            measurements: { limit: name, join: rx.status, received: got.length, replayed: got.filter((g) => g.replayed).length, first_i: order[0] ?? -1, last_i: order.at(-1) ?? -1, ascending: isAsc(order) ? 1 : 0 },
            evidence: `order [${order}]`,
          });
        }

        /* ---------- RT07d: raw joins ---------- */
        const raws: Array<[string, Record<string, unknown>]> = [
          ["limit101", { replay: { since: since0, limit: 101 } }],
          ["limit0", { replay: { since: since0, limit: 0 } }],
          ["limitneg1", { replay: { since: since0, limit: -1 } }],
          ["limitstr25", { replay: { since: since0, limit: "25" } }],
          ["limitfrac", { replay: { since: since0, limit: 1.5 } }],
          ["limitnull", { replay: { since: since0, limit: null } }],
          ["limit100", { replay: { since: since0, limit: 100 } }],
          ["since-missing", { replay: { limit: 10 } }],
          ["since-string", { replay: { since: String(since0), limit: 10 } }],
          ["since-future", { replay: { since: Date.now() + 3_600_000, limit: 10 } }],
          ["since-zero", { replay: { since: 0, limit: 10 } }],
          ["since-seconds", { replay: { since: Math.floor(since0 / 1000), limit: 10 } }],
          ["replay-empty", { replay: {} }],
        ];
        for (const [name, cfg] of raws) {
          const r = await rawJoin(p, user.token, "rt07:a", cfg);
          const order = r.broadcasts.map((b) => b.i);
          put({
            id: `RT07d-${name}`,
            title: `RT07d: raw join ${name}`,
            status: "info",
            detail: `reply ${r.reply.slice(0, 220)}; broadcast frames ${r.broadcasts.length} (replayed flag on ${r.broadcasts.filter((b) => b.replayed).length}); first ${order[0] ?? "-"} last ${order.at(-1) ?? "-"}`,
            measurements: { join_status: r.status, reason: r.reason.slice(0, 120) || "-", frames: r.broadcasts.length, first_i: order[0] ?? -1, last_i: order.at(-1) ?? -1 },
          });
        }

        /* ---------- RT07e: same-transaction order ---------- */
        for (let rep = 1; rep <= 3; rep++) {
          const { rx, got } = await replayOnce("rt07:tx", { since: sinceTx, limit: 100 });
          const order = seq(got);
          const inOrder = order.length === 50 && order.every((x, k) => x === k + 1);
          put({
            id: `RT07e-rep${rep}`,
            title: `RT07e: replay of the 50 same-transaction messages, subscriber ${rep}`,
            status: inOrder ? "pass" : "info",
            detail: `join ${rx.status}; received ${got.length}; sent order 1..50 reproduced: ${inOrder}; ascending ${isAsc(order)}`,
            measurements: { received: got.length, exact_send_order: inOrder ? 1 : 0, ascending: isAsc(order) ? 1 : 0 },
            evidence: `order [${order}]`,
          });
        }

        /* ---------- RT07f: since at the millisecond boundary ---------- */
        for (const k of [30, 60, 90]) {
          const m = (await pg.query(`select (extract(epoch from inserted_at at time zone 'UTC') * 1000000)::bigint as us from realtime.messages where topic = 'rt07:a' and (payload->>'i')::int = $1`, [k])).rows[0];
          const us = BigInt(m.us);
          const floorMs = Number(us / 1000n);
          const remUs = Number(us % 1000n);
          for (const delta of [-1, 0, 1]) {
            const firsts: number[] = [];
            const counts: number[] = [];
            for (let rep = 0; rep < 3; rep++) {
              const { got } = await replayOnce("rt07:a", { since: floorMs + delta, limit: 100 }, 2000);
              firsts.push(got[0]?.i ?? -1);
              counts.push(got.length);
            }
            put({
              id: `RT07f-m${k}-${delta >= 0 ? "p" : "m"}${Math.abs(delta)}`,
              title: `RT07f: since = floor(ms of message ${k}'s inserted_at) ${delta >= 0 ? "+" : "-"} ${Math.abs(delta)}, limit 100`,
              status: "info",
              detail: `microsecond remainder ${remUs}; 3 subscribers: first i [${firsts}], received [${counts}]; message ${k} ${firsts.every((f) => f === k) ? "included" : firsts.every((f) => f === k + 1) ? "excluded" : "mixed"}`,
              measurements: { message: k, delta_ms: delta, remainder_us: remUs, first_i: firsts.join("/"), received: counts.join("/"), included: firsts.every((f) => f === k) ? 1 : firsts.every((f) => f === k + 1) ? 0 : -1 },
            });
          }
        }
        await pg.end();
      });
    } catch (e) {
      put({ id: "RT07", title: "RT07", status: "fail", detail: `module threw: ${errText(e)}` });
    }
    put(lifecycleResult("RT07", "lw16-rt07"));
    return out;
  },
};
export default mod;
