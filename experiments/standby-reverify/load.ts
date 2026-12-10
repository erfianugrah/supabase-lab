// Step 3: 2000 rows at 30 ms steady spacing (60 s) written on the primary by a server-side procedure
// (one COMMIT per row, schedule anchored to t0 so the rate does not drift), while the laptop samples
// replication state once a second. Lag per row = standby arrived_at - primary written_at (host clocks).
import { connect, now } from "./lib.ts";
import { writeFileSync, appendFileSync } from "node:fs";
const N = 2000, GAP_MS = 30;
const w = await connect("primary"), sp = await connect("primary"), ss = await connect("standby");
await w.query(`create or replace procedure public.write_load(n int, gap_ms int) language plpgsql as $$
declare t0 timestamptz := clock_timestamp(); begin
  for i in 1..n loop
    perform pg_sleep(greatest(0, extract(epoch from (t0 + (i * gap_ms) * interval '1 millisecond') - clock_timestamp())));
    insert into public.lag_probe (id, payload) values (i, 'x');
    commit;
  end loop; end $$`);
writeFileSync("evidence/samples.jsonl", "");
let running = true;
const sampler = (async () => {
  while (running) {
    const t = now();
    const [a, b, c] = await Promise.all([
      sp.query("select write_lag, flush_lag, replay_lag, pg_wal_lsn_diff(pg_current_wal_lsn(), replay_lsn) as backlog_bytes from pg_stat_replication"),
      sp.query("select pg_wal_lsn_diff(pg_current_wal_lsn(), confirmed_flush_lsn) as slot_lag_bytes, active from pg_replication_slots where slot_name='stb_slot'"),
      ss.query("select (select count(*) from public.lag_probe where id>0) n, (select now()-latest_end_time from pg_stat_subscription where subname='stb_sub') as since_end"),
    ]);
    appendFileSync("evidence/samples.jsonl", JSON.stringify({ t, walsender: a.rows[0], slot: b.rows[0], standby: c.rows[0] }) + "\n");
    await new Promise((r) => setTimeout(r, 1000));
  }
})();
const tStart = now(); console.log("write start", tStart);
await w.query(`call public.write_load(${N}, ${GAP_MS})`);
console.log("write done", now());
await new Promise((r) => setTimeout(r, 8000)); running = false; await sampler;
const r = await ss.query("select id, extract(epoch from (arrived_at - written_at))*1000 as lag_ms from public.lag_probe where id>0 order by id");
const lags = r.rows.map((x: any) => Number(x.lag_ms)).sort((a: number, b: number) => a - b);
const q = (p: number) => lags[Math.min(lags.length - 1, Math.ceil(p * lags.length) - 1)];
writeFileSync("evidence/lag.csv", "id,lag_ms\n" + r.rows.map((x: any) => `${x.id},${x.lag_ms}`).join("\n"));
const wr = await w.query("select count(*) n, min(written_at) first, max(written_at) last from public.lag_probe where id>0");
console.log(JSON.stringify({ primary: wr.rows[0], standby_rows: lags.length, min: lags[0], p50: q(0.5), p95: q(0.95), p99: q(0.99), max: lags[lags.length - 1], neg: lags.filter((x: number) => x < 0).length }));
await w.end(); await sp.end(); await ss.end();
