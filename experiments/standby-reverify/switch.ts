// Step 5: rehearse the switch. Timings are client-side from a Singapore laptop (about 200-250 ms per
// query round trip to either region), connections are opened before the clock starts.
import { connect, now } from "./lib.ts";
import { writeFileSync } from "node:fs";
const p = await connect("primary"), p2 = await connect("primary"), s = await connect("standby");
const out: string[] = []; const log = (m: string) => { const l = `${now()} ${m}`; console.log(l); out.push(l); };
const timed = async (label: string, f: () => Promise<any>) => { const t = performance.now(); let r, err; try { r = await f(); } catch (e) { err = (e as Error).message; } const ms = Math.round(performance.now() - t); log(`${label}: ${ms} ms${err ? " ERROR " + err : ""}`); return { r, err, ms }; };
await p.query(`create or replace procedure public.write_burst(start_id int, n int, gap_ms int) language plpgsql as $$
declare t0 timestamptz := clock_timestamp(); begin
  for i in 1..n loop
    perform pg_sleep(greatest(0, extract(epoch from (t0 + (i * gap_ms) * interval '1 millisecond') - clock_timestamp())));
    insert into public.lag_probe (id, payload) values (start_id + i, 'burst'); commit;
  end loop; end $$`);
await p.query("insert into public.seq_probe (v) select 'p' || g from generate_series(1,5) g");
log("5 identity rows written on primary; starting 150-row burst (ids 10001-10150, 30 ms spacing)");
await p.query("call public.write_burst(10000, 150, 30)");
const T0 = performance.now(); log("T0 writes stopped (burst call returned)");
let caught = 0; for (;;) { const r = await s.query("select max(id) m from public.lag_probe"); if (Number(r.rows[0].m) >= 10150) break; caught++; await new Promise((r) => setTimeout(r, 50)); }
const T1 = performance.now(); log(`T1 standby has id 10150 (+${Math.round(T1 - T0)} ms after T0, ${caught} extra polls)`);
const sum = "select count(*) n, max(id) mx, md5(string_agg(id::text||coalesce(payload,''), ',' order by id)) h from public.lag_probe";
const [a, b] = await Promise.all([p2.query(sum), s.query(sum)]); log(`parity primary ${JSON.stringify(a.rows[0])} standby ${JSON.stringify(b.rows[0])} equal=${JSON.stringify(a.rows[0]) === JSON.stringify(b.rows[0])}`);
const seqs = await Promise.all([p2.query("select count(*) n from public.seq_probe"), s.query("select count(*) n from public.seq_probe")]); log(`seq_probe rows primary ${seqs[0].rows[0].n} standby ${seqs[1].rows[0].n}`);
const d = await timed("T2 DROP SUBSCRIPTION stb_sub on standby", () => s.query("DROP SUBSCRIPTION stb_sub"));
const T2 = performance.now(); log(`T2 done (+${Math.round(T2 - T0)} ms after T0)`);
const w = await timed("T3 first INSERT on standby (lag_probe id 900001)", () => s.query("insert into public.lag_probe (id, written_at, payload) values (900001, clock_timestamp(), 'standby-first-write')"));
const T3 = performance.now(); log(`T3 first standby write committed (+${Math.round(T3 - T0)} ms after T0)`);
const rb = await timed("T4 read back on standby", () => s.query("select id, payload from public.lag_probe where id = 900001"));
log(`readback ${JSON.stringify(rb.r?.rows)}`);
await timed("T5 identity insert on standby WITHOUT setval", () => s.query("insert into public.seq_probe (v) values ('after-switch')"));
await timed("T6 setval to max(id)", () => s.query("select setval(pg_get_serial_sequence('public.seq_probe','id'), (select max(id) from public.seq_probe))"));
await timed("T7 identity insert on standby after setval", () => s.query("insert into public.seq_probe (v) values ('after-switch-2') returning id"));
const sl = await p2.query("select slot_name from pg_replication_slots"); log(`primary slots after DROP SUBSCRIPTION: ${JSON.stringify(sl.rows)}`);
const sub = await s.query("select count(*) n from pg_subscription"); log(`standby subscriptions left: ${sub.rows[0].n}`);
writeFileSync("evidence/switch.out", out.join("\n") + "\n");
await p.end(); await p2.end(); await s.end();
