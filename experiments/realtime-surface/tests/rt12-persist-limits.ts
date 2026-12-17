/**
 * RT12 - persist rate cap, load behaviour and payload size.
 *
 * Claims (https://supabase.com/blog/realtime-replay-generally-available,
 * https://supabase.com/docs/guides/realtime/broadcast#store-messages,
 * https://supabase.com/docs/guides/realtime/limits): "Realtime caps how many
 * messages each connection can store per second. It writes them in batches";
 * a send past the cap resolves `persistence_rate_limit` (logs:
 * `PersistenceLimitReached`); a connection that sends faster than the plan
 * allows has its extra messages queued, and a queue that gets too long closes
 * the channel; Broadcast payload limit 3,000 KB on Pro and Team (256 KB on
 * Free); replay returns up to 100 messages per request on every plan. No
 * source read states the persist cap's number.
 *
 * One throwaway project, two users (sender, receiver), policies allowing select
 * and insert (`broadcast`, `persistence`), supabase-js 2.120.1, default
 * compute. Bounded: the rate ladder sends 11,220 messages in total (and the
 * receiver counts the same number of deliveries); the payload cases send 14
 * messages; the replay case stores at most 100 messages of 1 MB.
 *   RT12a   one connection, `persist: true`, paced at 20, 50, 100, 200, 500 and
 *           1000 messages per second with `ack: true`, and 200 and 1000 per
 *           second with `ack: false`: results by value, rows stored, live
 *           deliveries to a second client, whether the sender's channel closed
 *   RT12b   Realtime log lines matching `Persist` after the ladder
 *   RT12c   persisted payloads of 1, 100, 256, 1000, 2000, 2900, 3000 and 3100 KB
 *           (a string of that many characters inside the payload): result,
 *           stored row size, delivery
 *   RT12d   up to 100 persisted messages of 1 MB, then a fresh subscriber
 *           replaying with limit 100: messages and bytes received, time to the
 *           first and the last
 *
 * Not measured: the Free-plan 256 KB ceiling (needs a Free-org project), the
 * documented pause of persistence writes when the database fails (would need a
 * broken database), a per-project vs per-connection cap (one connection only).
 *
 * DESTRUCTIVE: creates and deletes a project.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { logsQuery } from "../../../harness/src/platform";
import { ddl, dropMessagePolicies, errText, makeUser, pgConnect, skipWithoutOrg, sleep, warmMessages, withProject, type Proj, type TestUser } from "../lib/rt";
import { clientVersions, closeClient, dbNowMs, gUser, leave, lifecycleResult, listen } from "../lib/lw16";

const mod: TestModule = {
  id: "RT12",
  title: "Persist limits: per-connection rate cap, queue and channel close, payload size, replay of 1 MB messages",
  where: "local",
  requires: ["pat"],
  destructive: true,
  async run(ctx: Ctx): Promise<TestResult[]> {
    const out: TestResult[] = [];
    const put = (r: TestResult) => out.push(r);
    const skip = skipWithoutOrg(ctx, "RT12", "RT12");
    if (skip) return skip;
    try {
      await withProject(ctx, "lw16-rt12", async (p: Proj) => {
        const v = clientVersions();
        const warm = await warmMessages(p);
        put({ id: "RT12-setup", title: "RT12-setup: client versions", status: warm.partitionMs >= 0 ? "pass" : "fail", detail: `supabase-js ${v.supabase_js}, realtime-js ${v.realtime_js}; default compute`, measurements: { supabase_js: v.supabase_js, realtime_js: v.realtime_js } });
        const snd: TestUser = await makeUser(p, "rt12s");
        const rcv: TestUser = await makeUser(p, "rt12r");
        await ddl(
          p,
          `${dropMessagePolicies}
           create policy rt12_read on realtime.messages for select to authenticated using (true);
           create policy rt12_write on realtime.messages for insert to authenticated with check (extension in ('broadcast','persistence'));`,
        );
        const pg = await pgConnect(p);
        const startedAt = new Date();
        let sentTotal = 0;

        /* ---------- RT12a: rate ladder ---------- */
        const steps: Array<{ label: string; rate: number; secs: number; ack: boolean }> = [
          { label: "ack-20", rate: 20, secs: 6, ack: true },
          { label: "ack-50", rate: 50, secs: 6, ack: true },
          { label: "ack-100", rate: 100, secs: 6, ack: true },
          { label: "ack-200", rate: 200, secs: 6, ack: true },
          { label: "ack-500", rate: 500, secs: 4, ack: true },
          { label: "ack-1000", rate: 1000, secs: 3, ack: true },
          { label: "noack-200", rate: 200, secs: 5, ack: false },
          { label: "noack-1000", rate: 1000, secs: 3, ack: false },
        ];
        for (const s of steps) {
          const topic = `rt12:${s.label}`;
          const rc = await gUser(p, rcv);
          const rx = await listen(rc, topic);
          const sc = await gUser(p, snd);
          const tx = await listen(sc, topic, { ack: s.ack });
          const total = s.rate * s.secs;
          const tally: Record<string, number> = {};
          const bump = (k: string) => (tally[k] = (tally[k] ?? 0) + 1);
          const pending: Promise<void>[] = [];
          const t0 = performance.now();
          let sent = 0;
          let lastAckAt = 0;
          while (sent < total) {
            const due = Math.min(total, Math.floor(((performance.now() - t0) / 1000) * s.rate) + 1);
            while (sent < due) {
              const i = ++sent;
              pending.push(
                tx.ch
                  .send({ type: "broadcast", event: "evt", payload: { c: s.label, i }, persist: true })
                  .then((r: unknown) => {
                    bump(String(r));
                    lastAckAt = performance.now() - t0;
                  })
                  .catch((e: unknown) => bump(`threw ${errText(e).slice(0, 60)}`)),
              );
            }
            await sleep(15);
          }
          const sendMs = performance.now() - t0;
          await Promise.race([Promise.allSettled(pending), sleep(30_000)]);
          sentTotal += sent;
          await sleep(5000);
          const rows = Number((await pg.query(`select count(*)::int as n from realtime.messages where topic = $1`, [topic])).rows[0].n);
          const liveIds = new Set(rx.got.filter((m) => !m.replayed).map((m) => m.i));
          const closedStatuses = tx.st.statusLog.map((l) => l.status).filter((x) => x !== "SUBSCRIBED");
          put({
            id: `RT12a-${s.label}`,
            title: `RT12a: ${s.rate} messages/s for ${s.secs} s, persist:true, ack:${s.ack}`,
            status: "info",
            detail: `sent ${sent} in ${Math.round(sendMs)} ms (${Math.round((sent / sendMs) * 1000)}/s); results ${JSON.stringify(tally)}; last ack ${Math.round(lastAckAt)} ms; rows stored ${rows}; delivered live to the second client ${liveIds.size}; sender channel statuses after join [${closedStatuses}]`,
            measurements: { rate: s.rate, ack: s.ack ? 1 : 0, sent, actual_per_s: Math.round((sent / sendMs) * 1000), ok: tally["ok"] ?? 0, results: JSON.stringify(tally).slice(0, 200), stored: rows, live: liveIds.size, sender_status_changes: closedStatuses.join(">") || "none" },
          });
          await leave(tx);
          await closeClient(sc);
          await leave(rx);
          await closeClient(rc);
        }
        const ladderEnd = new Date();

        /* ---------- RT12b: logs ---------- */
        {
          let rowsFound: Array<Record<string, unknown>> = [];
          let status = 0;
          let err = "";
          for (let k = 0; k < 8 && rowsFound.length === 0; k++) {
            await sleep(k === 0 ? 20_000 : 30_000);
            const r = await logsQuery(p.ctx, `select timestamp, event_message from realtime_logs where event_message like '%Persist%' or event_message like '%UnableToPersist%' order by timestamp desc limit 20`, 1);
            status = r.status;
            err = r.error;
            rowsFound = r.rows as Array<Record<string, unknown>>;
          }
          const msgs = rowsFound.map((r) => String(r.event_message ?? "").slice(0, 140));
          const kinds = new Set(msgs.map((m) => (/PersistenceLimitReached|UnableToPersistMessage|[A-Za-z]*Persist[A-Za-z]*/.exec(m) ?? ["?"])[0]));
          put({
            id: "RT12b",
            title: "RT12b: Realtime log lines mentioning persistence after the ladder",
            status: "info",
            detail: `logs endpoint HTTP ${status}${err ? ` (${err})` : ""}; matching lines ${rowsFound.length}; kinds [${[...kinds]}]; window ${startedAt.toISOString()} to ${ladderEnd.toISOString()}`,
            measurements: { logs_http: status, lines: rowsFound.length, kinds: [...kinds].join(",") || "none" },
            evidence: msgs.slice(0, 10).join("\n"),
          });
        }

        /* ---------- RT12c: payload size ---------- */
        for (const kb of [1, 100, 256, 1000, 2000, 2900, 3000, 3100]) {
          const topic = `rt12:size-${kb}`;
          const rc = await gUser(p, rcv);
          const rx = await listen(rc, topic);
          const sc = await gUser(p, snd);
          const tx = await listen(sc, topic, { ack: true });
          const pad = "x".repeat(kb * 1000);
          const t0 = performance.now();
          let res = "";
          try {
            res = String(await Promise.race([tx.ch.send({ type: "broadcast", event: "evt", payload: { c: `size${kb}`, i: 1, pad }, persist: true }), sleep(40_000).then(() => "no answer in 40 s")]));
          } catch (e) {
            res = `threw ${errText(e)}`;
          }
          const ms = Math.round(performance.now() - t0);
          await sleep(4000);
          const row = (await pg.query(`select count(*)::int as n, coalesce(max(octet_length(payload::text)), 0)::int as bytes from realtime.messages where topic = $1`, [topic])).rows[0];
          const statuses = tx.st.statusLog.map((l) => l.status + (l.err ? `(${l.err.slice(0, 80)})` : "")).filter((x) => !x.startsWith("SUBSCRIBED"));
          put({
            id: `RT12c-${kb}kb`,
            title: `RT12c: persisted payload of ${kb} KB (${kb * 1000} characters)`,
            status: "info",
            detail: `result ${res.slice(0, 120)} after ${ms} ms; rows stored ${row.n} (payload text ${row.bytes} bytes); delivered live ${rx.got.length}; sender status changes [${statuses}]`,
            measurements: { kb, result: res.slice(0, 100), ack_ms: ms, stored: row.n, stored_bytes: row.bytes, live: rx.got.length, sender_status_changes: statuses.join(">") || "none" },
          });
          await leave(tx);
          await closeClient(sc);
          await leave(rx);
          await closeClient(rc);
        }

        /* ---------- RT12d: replay of up to 100 x 1 MB ---------- */
        {
          const topic = "rt12:big";
          const since = (await dbNowMs(pg)) - 1000;
          const sc = await gUser(p, snd);
          const tx = await listen(sc, topic, { ack: true });
          const pad = "y".repeat(1_000_000);
          const tally: Record<string, number> = {};
          const t0 = performance.now();
          let sent = 0;
          for (let i = 1; i <= 100 && performance.now() - t0 < 240_000; i++) {
            const r = String(await Promise.race([tx.ch.send({ type: "broadcast", event: "evt", payload: { c: "big", i, pad }, persist: true }), sleep(30_000).then(() => "no answer in 30 s")]).catch((e: unknown) => `threw ${errText(e).slice(0, 60)}`));
            tally[r] = (tally[r] ?? 0) + 1;
            sent++;
          }
          const sendMs = Math.round(performance.now() - t0);
          await sleep(4000);
          const rows = (await pg.query(`select count(*)::int as n, pg_size_pretty(coalesce(sum(octet_length(payload::text)), 0)) as sz from realtime.messages where topic = $1`, [topic])).rows[0];
          const rc = await gUser(p, rcv);
          const tj = Date.now();
          const rx = await listen(rc, topic, { replay: { since, limit: 100 }, settleMs: 20_000, timeoutMs: 60_000 });
          const tfirst = rx.got[0] ? rx.got[0].at - tj : -1;
          const tlast = rx.got.at(-1) ? rx.got.at(-1)!.at - tj : -1;
          const bytes = rx.got.reduce((a, m) => a + m.bytes, 0);
          put({
            id: "RT12d",
            title: "RT12d: replay of persisted 1 MB messages, limit 100",
            status: "info",
            detail: `sent ${sent} x 1 MB in ${sendMs} ms, results ${JSON.stringify(tally)}; rows stored ${rows.n} (${rows.sz}); a fresh subscriber joined ${rx.status} and received ${rx.got.length} messages (${Math.round(bytes / 1e6)} MB as JSON text), first after ${tfirst} ms, last after ${tlast} ms, ascending ${rx.got.every((m, k) => k === 0 || m.i > rx.got[k - 1]!.i)}`,
            measurements: { sent, send_ms: sendMs, results: JSON.stringify(tally).slice(0, 160), stored: rows.n, replayed: rx.got.length, mb_received: Math.round(bytes / 1e6), first_ms: tfirst, last_ms: tlast },
          });
          await leave(tx);
          await closeClient(sc);
          await leave(rx);
          await closeClient(rc);
        }
        put({ id: "RT12-total", title: "RT12-total: messages sent by the ladder", status: "info", detail: `${sentTotal} ladder messages sent (plus 8 payload cases and up to 100 large messages), against the 100,000 bound`, measurements: { ladder_sent: sentTotal } });
        await pg.end();
      });
    } catch (e) {
      put({ id: "RT12", title: "RT12", status: "fail", detail: `module threw: ${errText(e)}` });
    }
    put(lifecycleResult("RT12", "lw16-rt12"));
    return out;
  },
};
export default mod;
