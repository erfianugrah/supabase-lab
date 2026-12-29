import { expect, test } from "bun:test";
import {
  appNameFor, effectiveN, makeBarrier, markdownPoolGrowth, markdownSupavisor, openRate, parseRates, pickPoolerConfig, pickShared, poolGrowthPlan,
  probeWindow, redactShapes, runBurst, serverConnCountSql, serverConnFilter, summariseRun, supavisorSteps, terminateIdleSql, timeToReach, waitByCompletion, waitByRank, waitMs, waitStats,
} from "./arms.mjs";

test("waitMs subtracts the sleep and never goes negative", () => {
  expect(waitMs(1450.5, 200)).toBe(1250.5);
  expect(waitMs(199.2, 200)).toBe(0);
});

test("barrier: nothing runs before release, everything after, release is idempotent", async () => {
  const b = makeBarrier();
  const order: string[] = [];
  const ps = [1, 2, 3].map((i) => b.wait().then(() => order.push(`w${i}`)));
  await Promise.resolve();
  expect(order).toEqual([]);
  expect(b.released).toBe(false);
  b.release();
  b.release();
  await Promise.all(ps);
  expect(order).toEqual(["w1", "w2", "w3"]);
  expect(b.released).toBe(true);
});

test("runBurst sends every query in one tick after all clients wait; errors are recorded, not thrown", async () => {
  const order: string[] = [];
  const mk = (i: number) => ({
    query: async () => {
      order.push(`send${i}`);
      await Promise.resolve();
      if (i === 2) throw new Error("boom\nline");
    },
  });
  const recs = await runBurst([mk(0), mk(1), mk(2)], { sleepMs: 200 });
  expect(order.slice(0, 3)).toEqual(["send0", "send1", "send2"]);
  expect(recs.map((r) => r.i)).toEqual([0, 1, 2]);
  expect(recs[0].ok).toBe(true);
  expect(recs[2]).toMatchObject({ ok: false, err: "boom line", wait: null });
});

test("runBurst wait = latency - sleep, measured with an injected clock", async () => {
  const delays = [200, 450, 900];
  let calls = 0;
  // The first three now() calls are the shared start; the next three are the completions in client order.
  const now = () => (calls++ < 3 ? 0 : delays[calls - 4]);
  const clients = delays.map(() => ({ query: async () => {} }));
  const recs = await runBurst(clients, { sleepMs: 200, now, epoch: () => 5000 });
  expect(recs.map((r) => r.latency)).toEqual(delays);
  expect(recs.map((r) => r.wait)).toEqual([0, 250, 700]);
  expect(recs.every((r) => r.send === 5000)).toBe(true);
});

const mkRecs = (waits: number[], step = 0) => waits.map((w, i) => ({ i, send: 1000 + i * step, done: 1000 + 200 + w, latency: 200 + w, wait: w, ok: true }));

test("waitStats and rank buckets", () => {
  const recs = mkRecs([0, 10, 20, 30, 40, 50, 60, 70, 80, 90]);
  const s = waitStats([...recs, { i: 10, send: 1, done: 2, latency: 1, wait: null, ok: false }]);
  expect(s).toMatchObject({ n: 10, errors: 1, p50: 40, p95: 90, max: 90 });
  const b = waitByRank(recs, 5);
  expect(b.length).toBe(5);
  expect(b[0]).toMatchObject({ rank_from: 1, rank_to: 2, p50: 0, max: 10 });
  expect(b[4]).toMatchObject({ rank_from: 9, rank_to: 10, max: 90 });
  const c = waitByCompletion(recs, 5);
  expect(c[4].done_offset_ms_max).toBe(1290);
});

test("pool timeline: time to reach N and implied open rate", () => {
  const t0 = 10_000;
  // 4 conns before; +1 every 25 ms until 14 at t0+250 then flat.
  const poll = [{ t: t0 - 100, total: 4, active: 0 }, ...Array.from({ length: 11 }, (_, i) => ({ t: t0 + i * 25, total: 4 + i, active: 4 + i })), { t: t0 + 400, total: 14, active: 3 }, { t: t0 + 500, err: "x" }];
  expect(timeToReach(poll, t0, 10)).toBe(150);
  expect(timeToReach(poll, t0, 99)).toBeNull();
  const r = openRate(poll, t0, t0 + 600);
  expect(r).toMatchObject({ start: 4, peak: 14, peak_at_ms: 250 });
  expect(r.conns_per_s).toBe(40);
  expect(openRate([{ t: t0, total: 5, active: 0 }], t0, t0 + 10).conns_per_s).toBeNull();
  // Warm pool already at its peak before t0 (full run 2026-12-29 printed -284): no time to peak.
  const warm = openRate([{ t: t0 - 284, total: 32, active: 0 }, { t: t0 + 100, total: 32, active: 32 }], t0, t0 + 600);
  expect(warm).toMatchObject({ start: 32, peak: 32, peak_at_ms: null, conns_per_s: null });
});

test("summariseRun joins waits, pool timeline and probe windows", () => {
  const recs = mkRecs([0, 100, 300]);
  const poll = [{ t: 1000, total: 1, active: 0 }, { t: 1100, total: 3, active: 3 }];
  const probe = [[1050, 0, 0, 8, 0], [1060, 1, 0, 9, 0], [5000, 0, 0, 99, 0]];
  const r = summariseRun({ kind: "cold", pair: 1, n: 3, recs, poll, probe, probePaths: { dedicated: 0, direct: 1 } });
  expect(r.wait.max).toBe(300);
  expect(r.server_conns.time_to_reach_n_ms).toBe(100);
  expect(r.probes.dedicated.n).toBe(1);
  expect(r.probes.direct.p50).toBe(9);
  expect(probeWindow(probe, 0, 0, 10_000).n).toBe(2);
});

test("server-conn filter excludes the harness direct sessions and quotes values", () => {
  const f = serverConnFilter();
  expect(f).toContain("usename = 'postgres'");
  expect(f).toContain("NOT LIKE 'plb-direct-%'");
  expect(f).toContain("pid <> pg_backend_pid()");
  expect(f).not.toContain("client_addr");
  expect(serverConnFilter({ local: true })).toContain("client_addr IS NULL");
  expect(serverConnFilter({ user: "o'brien" })).toContain("'o''brien'");
  expect(serverConnCountSql()).toContain("count(*) filter (where state = 'active')");
  expect(serverConnCountSql()).toContain("where backend_type = 'client backend'");
  const t = terminateIdleSql();
  expect(t).toContain("pg_terminate_backend(pid)");
  expect(t).toContain("state <> 'active'");
  expect(t).toContain("NOT LIKE 'plb-direct-%'");
});

test("app names: direct sessions are told apart from pooler sessions", () => {
  expect(appNameFor("direct_5432")).toBe("plb-direct-probe");
  expect(appNameFor("dedicated_pgbouncer_6543")).toBe("plb-ded-probe");
  expect(appNameFor("shared_supavisor_transaction")).toBe("plb-shared-probe");
});

test("effectiveN clamps to the pool size and says so", () => {
  expect(effectiveN(260, 400)).toMatchObject({ n: 260, clamped: false });
  expect(effectiveN(260, 200)).toMatchObject({ n: 200, clamped: true });
  expect(effectiveN(260, null)).toMatchObject({ n: 260, clamped: false });
  expect(effectiveN(260, null).note).toContain("not reported");
});

test("pickPoolerConfig keeps scalar settings and drops credential or address shaped keys", () => {
  const c = pickPoolerConfig({ pool_mode: "transaction", default_pool_size: 40, server_idle_timeout: 600, db_host: "h", connection_string: "x", nested: { a: 1 }, ignore: null });
  expect(c).toEqual({ pool_mode: "transaction", default_pool_size: 40, server_idle_timeout: 600, ignore: null });
});

test("step ordering interleaves dedicated and shared at each rate", () => {
  const s = supavisorSteps([100, 150, 180]);
  expect(s.map((x) => `${x.target}${x.rate}`)).toEqual(["dedicated100", "shared100", "dedicated150", "shared150", "dedicated180", "shared180"]);
  expect(s.map((x) => x.id)).toEqual(["V01", "V02", "V03", "V04", "V05", "V06"]);
  expect(poolGrowthPlan(3).map((x) => `${x.kind}${x.pair}`)).toEqual(["cold1", "warm1", "cold2", "warm2", "cold3", "warm3"]);
  expect(parseRates("100, 150,180", [1])).toEqual([100, 150, 180]);
  expect(parseRates("x", [7])).toEqual([7]);
});

test("pickShared prefers the transaction-mode primary entry and builds the pooler user", () => {
  const e = [{ database_type: "READ_REPLICA", db_host: "r.example.test", pool_mode: "transaction" }, { database_type: "PRIMARY", db_host: "p.example.test", db_port: 6543, pool_mode: "transaction" }];
  expect(pickShared(e, "REF")).toMatchObject({ host: "p.example.test", port: 6543, user: "postgres.REF" });
  expect(pickShared([{ database_type: "PRIMARY", db_host: "s.example.test", pool_mode: "session", db_port: 5432 }], "R", { SVP_SHARED_PORT: "6543" })?.port).toBe(6543);
  expect(pickShared([], "R")).toBeNull();
});

test("redactShapes removes addresses, supabase hostnames, refs and known secrets from new output fields", () => {
  const v6 = "2001:db8:aaaa:bbbb:cccc:dddd:eeee:ffff"; // documentation range
  const ref = "abcdefghijklmnopqrst";
  const text = `connect ECONNREFUSED [${v6}]:5432 db.${ref}.supabase.co aws-0-xx-1.pooler.supabase.com user postgres.${ref} from 203.0.113.9 pw=hunter2 at [04:47:14]`;
  const out = redactShapes(text, ["hunter2"]);
  expect(out).not.toContain(v6);
  expect(out).not.toContain(ref);
  expect(out).not.toContain("supabase.co");
  expect(out).not.toContain("pooler.supabase.com");
  expect(out).not.toContain("203.0.113.9");
  expect(out).not.toContain("hunter2");
  expect(out).toContain("[04:47:14]");
  expect(out).toContain("<addr>");
});

test("markdown output carries no address or ref-shaped token", () => {
  const recs = mkRecs([0, 50, 120]);
  const run = summariseRun({ kind: "cold", pair: 1, n: 3, recs, poll: [{ t: 1000, total: 1, active: 0 }, { t: 1200, total: 3, active: 3 }], probe: [], probePaths: { dedicated: 0, direct: 1 } });
  const facts = { stamp: "s", plan: "team", region: "r", size: "4xl", vantage: "v", pooler_config: { default_pool_size: 3 }, n: 3, n_requested: 3, n_note: "ok", pairs: 1, sql: "SELECT pg_sleep(0.2)", filter_sql: serverConnFilter(), cleanup: { deleted: true }, host_drift_ms: 1 };
  const md = redactShapes(markdownPoolGrowth(facts, [run]));
  expect(md).toContain("| 1 | cold 1 | 3 |");
  const sv = markdownSupavisor({ ...facts, shared_pool_mode: "transaction", shared_port: 6543 }, [{ id: "V01", target: "shared", target_rate: 100, load: { achieved_ok_per_s: 90, achieved_attempts_per_s: 99, errors_total: 1, errors: { "x": 1 }, connect_ms_worst_proc: { p50: 1, p95: 2, p99: 3, max: 4 } }, probe: { shared: { n: 2, p50: 1, p99: 2, max: 3 }, pooler_6543: { n: 0 }, comparison: { n: 0 } } }]);
  expect(sv).toContain("| V01 | shared | 100 | 90 | 99 | 1 | 1/2/3/4 | 1/2/3 | - | - |");
  expect(redactShapes(sv)).toBe(sv);
});
