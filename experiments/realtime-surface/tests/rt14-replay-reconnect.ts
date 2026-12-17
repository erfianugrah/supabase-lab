/**
 * RT14 - reconnect with Replay: re-sent `since`, duplicates, and a gap bigger
 * than `limit`.
 *
 * Claim (https://supabase.com/docs/guides/realtime/broadcast#when-to-use-replay):
 * "The JavaScript client sends the same `since` when it rejoins, so it also
 * gets messages it already has. To skip them, put your own ID in each message
 * payload ... Replay sends at most `limit` messages, the most recent ones. If
 * the client missed more than that, it doesn't get the older ones." Compare RT02
 * (2026-10-10): Postgres Changes lost 25 of 25 rows across a 30 s disconnect.
 *
 * One throwaway project, two users, policies allowing select and insert
 * (`broadcast`, `persistence`), supabase-js 2.120.1. A receiver joins
 * `private` with `replay {since: start, limit}` and 5 persisted messages
 * arrive live (sent by a second client with `persist: true, ack: true`); the
 * receiver's socket is closed (code 4000, the RT02 method) with
 * `reconnectAfterMs` fixed at 8 s; the sender stores `gap` more messages while
 * it is away; after the receiver rejoins, every message that arrived is
 * classified.
 *   S1  limit 10, gap 25, socket drop     S2  limit 100, gap 25, then a second
 *   S3  limit 10, gap 3                       drop with gap 3
 *   S4  limit 100, gap 0 (nothing missed) S5  limit 100, gap 5, manual
 *                                             disconnect() then connect()
 * Also recorded: the `since` the channel would send on rejoin, before and after
 * the drop, read from the client object.
 *
 * DESTRUCTIVE: creates and deletes a project.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { ddl, dropMessagePolicies, errText, makeUser, pgConnect, skipWithoutOrg, sleep, warmMessages, withProject, type Proj, type TestUser } from "../lib/rt";
import { clientVersions, closeClient, dbNowMs, dropSocket, gUser, isAsc, leave, lifecycleResult, listen, type Gc, type Rx } from "../lib/lw16";

const range = (a: number, b: number) => (b < a ? [] : Array.from({ length: b - a + 1 }, (_, i) => a + i));

const mod: TestModule = {
  id: "RT14",
  title: "Replay on reconnect: same since re-sent, duplicates, gap larger than limit",
  where: "local",
  requires: ["pat"],
  destructive: true,
  async run(ctx: Ctx): Promise<TestResult[]> {
    const out: TestResult[] = [];
    const put = (r: TestResult) => out.push(r);
    const skip = skipWithoutOrg(ctx, "RT14", "RT14");
    if (skip) return skip;
    try {
      await withProject(ctx, "lw16-rt14", async (p: Proj) => {
        const v = clientVersions();
        const warm = await warmMessages(p);
        put({ id: "RT14-setup", title: "RT14-setup: client versions", status: warm.partitionMs >= 0 ? "pass" : "fail", detail: `supabase-js ${v.supabase_js}, realtime-js ${v.realtime_js}`, measurements: { supabase_js: v.supabase_js, realtime_js: v.realtime_js } });
        const rcv: TestUser = await makeUser(p, "rt14r");
        const snd: TestUser = await makeUser(p, "rt14s");
        await ddl(
          p,
          `${dropMessagePolicies}
           create policy rt14_read on realtime.messages for select to authenticated using (true);
           create policy rt14_write on realtime.messages for insert to authenticated with check (extension in ('broadcast','persistence'));`,
        );
        const pg = await pgConnect(p);

        const joinSince = (rx: Rx): string => {
          const ch = rx.ch as any;
          const cands = [ch?.params?.config?.broadcast?.replay, ch?.joinPush?.payload?.config?.broadcast?.replay];
          return cands.map((c) => (c ? JSON.stringify(c) : "n/a")).join(" | ");
        };
        const waitRejoin = async (rx: Rx, expectSubscribed: number, maxMs = 60_000) => {
          const t = Date.now();
          while (Date.now() - t < maxMs) {
            if (rx.st.statusLog.filter((l) => l.status === "SUBSCRIBED").length >= expectSubscribed) return Date.now() - t;
            await sleep(250);
          }
          return -1;
        };

        const scenario = async (name: string, limit: number, gap: number, drop: "socket" | "manual", second?: number) => {
          const topic = `rt14:${name}`;
          const since = (await dbNowMs(pg)) - 1500;
          const rc: Gc = await gUser(p, rcv, { reconnectAfterMs: () => 8000 });
          const rx = await listen(rc, topic, { replay: { since, limit }, settleMs: 1500 });
          const sc = await gUser(p, snd);
          const tx = await listen(sc, topic, { ack: true });
          let next = 1;
          const store = async (n: number) => {
            const res: string[] = [];
            for (let k = 0; k < n; k++) res.push(String(await tx.ch.send({ type: "broadcast", event: "evt", payload: { c: name, i: next++ }, persist: true })));
            return res;
          };
          const live = await store(5);
          await sleep(2000);
          const liveIds = rx.got.map((m) => m.i);
          const sinceBefore = joinSince(rx);
          const mark1 = rx.got.length;

          const phase = async (gapN: number, subscribedWanted: number) => {
            const dropAt = Date.now();
            const gapFrom = next;
            if (drop === "socket") dropSocket(rc);
            else (rc as any).realtime.disconnect();
            await sleep(500);
            const res = await store(gapN);
            if (drop === "manual") {
              await sleep(7000);
              (rc as any).realtime.connect();
            }
            const rejoinMs = await waitRejoin(rx, subscribedWanted);
            await sleep(4000);
            const after = rx.got.filter((m) => m.at > dropAt);
            return { dropAt, gapFrom, gapTo: next - 1, res, rejoinMs, after };
          };
          const ph1 = await phase(gap, 2);
          const seen = range(1, 5);
          const gapIds = range(ph1.gapFrom, ph1.gapTo);
          const ids1 = ph1.after.map((m) => m.i);
          const dups1 = ids1.filter((i) => seen.includes(i)).length;
          const gotGap1 = gapIds.filter((i) => ids1.includes(i));
          const sinceAfter = joinSince(rx);
          put({
            id: `RT14-${name}`,
            title: `RT14-${name}: limit ${limit}, ${gap} messages stored while the receiver was away (${drop} drop)`,
            status: "info",
            detail: `live before the drop [${liveIds}] (send results ok ${live.filter((x) => x === "ok").length}/5; gap sends ok ${ph1.res.filter((x) => x === "ok").length}/${gap}); rejoin after ${ph1.rejoinMs} ms; arrived after the drop: ${ids1.length} [${ids1}] all replayed ${ph1.after.every((m) => m.replayed)}; duplicates of the 5 already seen ${dups1}; of the ${gap} stored while away ${gotGap1.length} arrived${gap > 0 ? ` (missing ${gapIds.filter((i) => !ids1.includes(i)).length}: ${gapIds.filter((i) => !ids1.includes(i)).slice(0, 6)}${gapIds.filter((i) => !ids1.includes(i)).length > 6 ? ",..." : ""})` : ""}; ascending ${isAsc(ids1)}; since before ${sinceBefore}, after ${sinceAfter}`,
            measurements: { limit, gap, live_before: liveIds.length, rejoin_ms: ph1.rejoinMs, arrived_after: ids1.length, duplicates_of_seen: dups1, gap_delivered: gotGap1.length, gap_missing: gap - gotGap1.length, newest_first_i: ids1[0] ?? -1, last_i: ids1.at(-1) ?? -1, since_changed: sinceBefore === sinceAfter ? 0 : 1 },
            evidence: `join since: before ${sinceBefore}; after ${sinceAfter}\narrived: ${ids1}`,
          });
          if (second !== undefined) {
            const mark2 = rx.got.length;
            const ph2 = await phase(second, 3);
            const ids2 = ph2.after.map((m) => m.i);
            const prev = range(1, ph2.gapFrom - 1);
            put({
              id: `RT14-${name}-drop2`,
              title: `RT14-${name}-drop2: a second drop of the same receiver, ${second} more stored while away`,
              status: "info",
              detail: `rejoin after ${ph2.rejoinMs} ms; arrived ${ids2.length} [${ids2.length > 20 ? `${ids2.slice(0, 5)},...,${ids2.slice(-5)}` : ids2}]; messages seen before this drop that arrived again ${ids2.filter((i) => prev.includes(i)).length} of ${prev.length}; new ones delivered ${range(ph2.gapFrom, ph2.gapTo).filter((i) => ids2.includes(i)).length} of ${second}; total received over the run ${rx.got.length} (live ${rx.got.filter((m) => !m.replayed).length}, replayed ${rx.got.filter((m) => m.replayed).length}; before this drop ${mark2}, before the first ${mark1})`,
              measurements: { arrived_after: ids2.length, seen_again: ids2.filter((i) => prev.includes(i)).length, new_delivered: range(ph2.gapFrom, ph2.gapTo).filter((i) => ids2.includes(i)).length, total_received: rx.got.length },
            });
          }
          await leave(tx);
          await closeClient(sc);
          await leave(rx);
          await closeClient(rc);
        };

        await scenario("s1", 10, 25, "socket");
        await scenario("s2", 100, 25, "socket", 3);
        await scenario("s3", 10, 3, "socket");
        await scenario("s4", 100, 0, "socket");
        await scenario("s5", 100, 5, "manual");
        await pg.end();
      });
    } catch (e) {
      put({ id: "RT14", title: "RT14", status: "fail", detail: `module threw: ${errText(e)}` });
    }
    put(lifecycleResult("RT14", "lw16-rt14"));
    return out;
  },
};
export default mod;
