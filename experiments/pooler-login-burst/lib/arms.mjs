// Pure logic for the round 2 arms (no network, no clock reads unless injected):
//   pool-growth  N held 6543 clients start one query at the same instant against
//                a cold (emptied) and a warm (just grown) server pool.
//   supavisor    the same TLS login steps against the shared pooler, interleaved
//                with the dedicated pooler as a same-run control.
import { latSummary, pct, round } from "./stats.mjs";

// ---- naming -----------------------------------------------------------------

/** Every direct 5432 session of the harness carries a name starting with this. */
export const DIRECT_APP_PREFIX = "plb-direct-";
/** Every session the harness opens through the dedicated pooler (6543). */
export const DED_APP_PREFIX = "plb-ded-";
export const SHARED_APP_PREFIX = "plb-shared-";

/** application_name for a harness connection, from its path label. */
export function appNameFor(label, role = "probe") {
  const l = String(label ?? "");
  const kind = /dedicated|6543/.test(l) ? (/shared/.test(l) ? "shared" : "ded") : /shared/.test(l) ? "shared" : "direct";
  return `plb-${kind}-${role}`;
}

// ---- server-connection filter ----------------------------------------------

/**
 * WHERE clause (no leading WHERE) selecting the pooler's server connections for
 * the app pool in pg_stat_activity. Assumption to verify on the first live run:
 * PgBouncer server connections log in as `postgres`, and the harness's own direct
 * sessions are the only other `postgres` sessions, told apart by application_name.
 * `local: true` additionally requires a loopback or unix-socket client_addr (the
 * pooler runs on the database host); default is off because it is unverified.
 */
export function serverConnFilter({ user = "postgres", excludeAppPrefix = DIRECT_APP_PREFIX, local = false } = {}) {
  const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
  const parts = [
    "backend_type = 'client backend'",
    "pid <> pg_backend_pid()",
    `usename = ${q(user)}`,
    `coalesce(application_name, '') NOT LIKE ${q(`${excludeAppPrefix.replace(/[\\%_]/g, "\\$&")}%`)}`,
  ];
  if (local) parts.push("(client_addr IS NULL OR client_addr <<= '127.0.0.0/8'::inet OR client_addr = '::1'::inet)");
  return parts.join("\n  and ");
}

/** Count of pooler server connections, how many are active, and the ones carrying a harness pooler name. */
export function serverConnCountSql(opts = {}) {
  return `select count(*)::int as total,
  count(*) filter (where state = 'active')::int as active,
  count(*) filter (where application_name like '${DED_APP_PREFIX}%')::int as named
from pg_stat_activity
where ${serverConnFilter(opts)}`;
}

/** Terminate the idle matching backends; the pooler reopens on demand. */
export function terminateIdleSql(opts = {}) {
  return `select count(pg_terminate_backend(pid))::int as terminated
from pg_stat_activity
where ${serverConnFilter(opts)}
  and state <> 'active'`;
}

/** One-off discovery grouping so the first live run shows what the filter selects. Addresses are classed, never printed. */
export function discoverySql() {
  return `select usename, coalesce(application_name, '') as application_name, state,
  case when client_addr is null then 'socket'
       when client_addr <<= '127.0.0.0/8'::inet or client_addr = '::1'::inet then 'loopback'
       when client_addr <<= '10.0.0.0/8'::inet or client_addr <<= '172.16.0.0/12'::inet or client_addr <<= '192.168.0.0/16'::inet or client_addr <<= 'fc00::/7'::inet then 'private'
       else 'other' end as addr_kind,
  backend_type, count(*)::int as n
from pg_stat_activity
where pid <> pg_backend_pid()
group by 1, 2, 3, 4, 5
order by n desc, 1, 2`;
}

// ---- N versus pool size ------------------------------------------------------

/** Clamp the requested client count to the pool size when it is known. */
export function effectiveN(requested, poolSize) {
  const req = Math.max(1, Math.floor(Number(requested) || 0));
  const ps = Number(poolSize);
  if (!Number.isFinite(ps) || ps <= 0) return { n: req, clamped: false, note: "pool size not reported by the API; N left as requested, check the server-conn timeline for a plateau below N" };
  if (req > ps) return { n: ps, clamped: true, note: `requested N ${req} is above the pool size ${ps}; N lowered to the pool size` };
  return { n: req, clamped: false, note: `N ${req} is within the pool size ${ps}` };
}

const SECRETISH = /pass|secret|token|key|url|string|host|addr|user|dns/i;
/** Scalar pooler settings from GET /config/database/pgbouncer, minus anything credential- or address-shaped. */
export function pickPoolerConfig(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj ?? {})) {
    if (SECRETISH.test(k)) continue;
    if (v === null || ["number", "string", "boolean"].includes(typeof v)) out[k] = v;
  }
  return out;
}

// ---- barrier and burst ------------------------------------------------------

/** A latch: wait() promises resolve together on release(); release() is idempotent. */
export function makeBarrier() {
  let open = false;
  let resolve;
  const gate = new Promise((r) => (resolve = r));
  return {
    wait: () => gate,
    release: () => {
      open = true;
      resolve();
    },
    get released() {
      return open;
    },
  };
}

/** Latency minus the in-query sleep, never below zero (the sleep is a floor, a smaller reading is clock noise). */
export function waitMs(latencyMs, sleepMs = 200) {
  return Math.max(0, round(latencyMs - sleepMs, 3));
}

/**
 * Release every client from a shared barrier and run one query on each in the
 * same tick. `clients[i].query(sql)` returns a promise. `now` and `epoch` are
 * injectable (performance.now, Date.now). Returns records in client order.
 */
export async function runBurst(clients, { sql = "SELECT pg_sleep(0.2)", sleepMs = 200, now = () => performance.now(), epoch = () => Date.now() } = {}) {
  const barrier = makeBarrier();
  const recs = new Array(clients.length);
  const jobs = clients.map(async (c, i) => {
    await barrier.wait();
    const t0 = now();
    const send = epoch();
    try {
      await c.query(sql);
      const lat = now() - t0;
      recs[i] = { i, send, done: send + Math.round(lat), latency: round(lat, 3), wait: waitMs(lat, sleepMs), ok: true };
    } catch (e) {
      const lat = now() - t0;
      recs[i] = { i, send, done: send + Math.round(lat), latency: round(lat, 3), wait: null, ok: false, err: String(e?.message ?? e).replace(/\s+/g, " ").slice(0, 120) };
    }
  });
  // Let every job reach the barrier, then open it once.
  await Promise.resolve();
  barrier.release();
  await Promise.all(jobs);
  return recs;
}

// ---- burst statistics ---------------------------------------------------------

/** p50/p95/max of wait over the successful clients, plus error count. */
export function waitStats(recs) {
  const ws = recs.filter((r) => r.ok).map((r) => r.wait);
  return { n: ws.length, errors: recs.length - ws.length, p50: round(pct(ws, 50)), p95: round(pct(ws, 95)), max: ws.length ? round(Math.max(...ws)) : -1, mean: ws.length ? round(ws.reduce((a, b) => a + b, 0) / ws.length) : -1 };
}

/** Median and max wait per arrival-rank bucket (rank = send order, ties by client index). */
export function waitByRank(recs, buckets = 10) {
  const ok = recs.filter((r) => r.ok).sort((a, b) => a.send - b.send || a.i - b.i);
  const out = [];
  const size = Math.max(1, Math.ceil(ok.length / buckets));
  for (let s = 0; s < ok.length; s += size) {
    const ws = ok.slice(s, s + size).map((r) => r.wait);
    out.push({ rank_from: s + 1, rank_to: s + ws.length, p50: round(pct(ws, 50)), max: round(Math.max(...ws)) });
  }
  return out;
}

/** Same wait series ordered by completion time: the staircase a one-at-a-time pool opener draws. */
export function waitByCompletion(recs, buckets = 10) {
  const ok = recs.filter((r) => r.ok).sort((a, b) => a.done - b.done || a.i - b.i);
  const out = [];
  const size = Math.max(1, Math.ceil(ok.length / buckets));
  for (let s = 0; s < ok.length; s += size) {
    const sl = ok.slice(s, s + size);
    out.push({ done_rank_from: s + 1, done_rank_to: s + sl.length, done_offset_ms_max: sl[sl.length - 1].done, wait_p50: round(pct(sl.map((r) => r.wait), 50)) });
  }
  return out;
}

/** Pool timeline samples [{t,total,active}] clipped to [t0 - pre, t1], as offsets from t0. */
export function timelineWindow(samples, t0, t1, preMs = 500) {
  return samples.filter((s) => !s.err && s.t >= t0 - preMs && s.t <= t1).map((s) => [s.t - t0, s.total, s.active]);
}

/** First offset (ms from t0) at which the server-connection count reached n, or null. */
export function timeToReach(samples, t0, n) {
  const hit = samples.find((s) => !s.err && s.t >= t0 && s.total >= n);
  return hit ? hit.t - t0 : null;
}

/**
 * Implied open rate: new server connections per second between the t0 count and
 * the peak count, over the time to first reach the peak. null when nothing grew.
 */
export function openRate(samples, t0, t1) {
  const w = samples.filter((s) => !s.err && s.t >= t0 - 300 && s.t <= t1);
  if (!w.length) return { start: null, peak: null, peak_at_ms: null, conns_per_s: null };
  const before = [...w].reverse().find((s) => s.t <= t0) ?? w[0];
  const peak = Math.max(...w.map((s) => s.total));
  const at = w.find((s) => s.total === peak);
  const grew = peak - before.total;
  const dt = at.t - t0;
  // No growth (a warm pool already at its peak): the first peak sample predates t0, so there is no time to peak.
  return { start: before.total, peak, peak_at_ms: grew > 0 ? dt : null, conns_per_s: grew > 0 && dt > 0 ? round((grew * 1000) / dt, 1) : null };
}

/** Probe latency (path index p) inside [t0, t1] from parsed probe samples. */
export function probeWindow(samples, p, t0, t1) {
  return latSummary(samples.filter((s) => s[1] === p && s[0] >= t0 && s[0] <= t1).map((s) => s[3]));
}

/** One run's summary row. */
export function summariseRun({ kind, pair, n, recs, poll, probe, probePaths, sleepMs = 200 }) {
  const t0 = Math.min(...recs.map((r) => r.send));
  const t1 = Math.max(...recs.map((r) => r.done));
  const probes = {};
  for (const [name, p] of Object.entries(probePaths)) probes[name] = probeWindow(probe, p, t0, t1);
  return {
    kind,
    pair,
    n,
    sleep_ms: sleepMs,
    window_ms: t1 - t0,
    wait: waitStats(recs),
    wait_by_arrival_rank: waitByRank(recs),
    wait_by_completion_rank: waitByCompletion(recs).map((b) => ({ ...b, done_offset_ms_max: b.done_offset_ms_max - t0 })),
    server_conns: { time_to_reach_n_ms: timeToReach(poll, t0, n), ...openRate(poll, t0, t1), timeline_ms_total_active: timelineWindow(poll, t0, t1 + 1000) },
    completion_rate_per_s: t1 > t0 ? round((recs.filter((r) => r.ok).length * 1000) / (t1 - t0), 1) : null,
    probes,
  };
}

/** Order of runs: cold then warm, per pair. */
export function poolGrowthPlan(pairs) {
  const out = [];
  for (let pair = 1; pair <= pairs; pair++) for (const kind of ["cold", "warm"]) out.push({ order: out.length + 1, kind, pair });
  return out;
}

// ---- supavisor arm --------------------------------------------------------------

/** "100,150,180" -> [100,150,180]; bad input falls back. */
export function parseRates(text, fallback) {
  const xs = String(text ?? "").split(/[,\s]+/).map(Number).filter((x) => Number.isFinite(x) && x > 0);
  return xs.length ? xs : fallback;
}

/** Interleaved order: for each rate, the dedicated control then the shared pooler. */
export function supavisorSteps(rates) {
  const steps = [];
  for (const r of rates) {
    steps.push({ variant: "dedicated_tls", target: "dedicated", mode: "tls", rate: r, rep: 1 });
    steps.push({ variant: "shared_tls", target: "shared", mode: "tls", rate: r, rep: 1 });
  }
  return steps.map((s, i) => ({ ...s, id: `V${String(i + 1).padStart(2, "0")}` }));
}

/** Transaction-mode shared pooler target from GET /config/database/pooler. Port 6543 unless the entry or override says otherwise. */
export function pickShared(entries, ref, env = {}) {
  const list = Array.isArray(entries) ? entries.filter((e) => e && e.db_host) : [];
  const primary = list.filter((e) => e.database_type === "PRIMARY");
  const tx = primary.find((e) => String(e.pool_mode).toLowerCase() === "transaction") ?? primary[0] ?? list[0];
  if (!tx) return null;
  const port = Number(env.SVP_SHARED_PORT) || (String(tx.pool_mode).toLowerCase() === "transaction" && Number(tx.db_port) ? Number(tx.db_port) : 6543);
  return { label: "shared_supavisor_transaction", host: tx.db_host, port, user: `postgres.${ref}`, pool_mode_reported: tx.pool_mode ?? null };
}

// ---- redaction ---------------------------------------------------------------

const V4 = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;
const V6 = /(?<![0-9a-fA-F:])(?:[0-9a-fA-F]{0,4}:){4,7}[0-9a-fA-F]{0,4}(?![0-9a-fA-F:])/g;
const HOST = /\b[a-z0-9][a-z0-9.-]*\.(?:supabase\.(?:co|com|red|net)|pooler\.supabase\.com)\b/gi;
const REF = /(?:(?<=\\[nrtbf])|(?<![A-Za-z0-9]))[a-z]{20}(?![A-Za-z0-9])/g;
/** Last-line scrub for new output fields: addresses, supabase hostnames, ref-shaped tokens, known secrets. */
export function redactShapes(text, extra = []) {
  let s = String(text);
  for (const x of extra) if (x) s = s.split(x).join("<redacted>");
  return s.replace(HOST, "<host>").replace(V6, "<addr>").replace(V4, "<ip>").replace(REF, "<ref>");
}

// ---- markdown ------------------------------------------------------------------

const f = (x) => (x === null || x === undefined ? "-" : x);

export function markdownPoolGrowth(facts, runs) {
  const o = [];
  o.push(`# pooler-login-burst - pool-growth arm ${facts.stamp}`, "");
  o.push(`Plan: ${facts.plan}; region ${facts.region}; compute ${facts.size}; vantage ${facts.vantage}.`);
  o.push(`Dedicated pooler config via API: ${JSON.stringify(facts.pooler_config)}.`);
  o.push(`N ${facts.n} (requested ${facts.n_requested}): ${facts.n_note}. Pairs ${facts.pairs}. Burst query: ${facts.sql}.`);
  o.push(`Server-connection filter: ${facts.filter_sql.replace(/\s+/g, " ")}`);
  o.push(`Cleanup: ${JSON.stringify(facts.cleanup)}. Host clock drift ${facts.host_drift_ms} ms.`, "");
  o.push("Wait = client latency minus the in-query sleep. Server conns come from pg_stat_activity polled every 100 ms on a direct connection.", "");
  o.push("| run | kind | N | wait p50 | p95 | max (ms) | errors | pool before | peak | time to peak (ms) | time to N (ms) | open rate conns/s | probes 6543 p50/p99 | probes direct p50/p99 |");
  o.push("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|");
  for (const [i, r] of runs.entries()) {
    const p = r.probes ?? {};
    const pl = (s) => (s && s.n ? `${s.p50}/${s.p99}` : "-");
    o.push(`| ${i + 1} | ${r.kind} ${r.pair} | ${r.n} | ${r.wait.p50} | ${r.wait.p95} | ${r.wait.max} | ${r.wait.errors} | ${f(r.server_conns.start)} | ${f(r.server_conns.peak)} | ${f(r.server_conns.peak_at_ms)} | ${f(r.server_conns.time_to_reach_n_ms)} | ${f(r.server_conns.conns_per_s)} | ${pl(p.dedicated)} | ${pl(p.direct)} |`);
  }
  for (const [i, r] of runs.entries()) {
    o.push("", `Run ${i + 1} (${r.kind} ${r.pair}) wait by arrival rank (p50/max ms): ${r.wait_by_arrival_rank.map((b) => `${b.rank_from}-${b.rank_to}: ${b.p50}/${b.max}`).join("; ")}`);
  }
  return `${o.join("\n")}\n`;
}

export function markdownSupavisor(facts, rows) {
  const o = [];
  o.push(`# pooler-login-burst - supavisor arm ${facts.stamp}`, "");
  o.push(`Plan: ${facts.plan}; region ${facts.region}; compute ${facts.size}; vantage ${facts.vantage}.`);
  o.push(`Dedicated pooler config via API: ${JSON.stringify(facts.pooler_config)}. Shared pooler mode reported: ${facts.shared_pool_mode}; port ${facts.shared_port}.`);
  o.push(`Cleanup: ${JSON.stringify(facts.cleanup)}. Host clock drift ${facts.host_drift_ms} ms.`, "");
  o.push("Latencies are probe SELECT 1 round trips in ms, p50/p99/max, during the step. Connect ms is the load generator's login latency (worst process) p50/p95/p99/max.", "");
  o.push("| step | target | offered/s | ok/s | attempts/s | errors | connect ms p50/p95/p99/max | shared probe | dedicated probe | direct probe |");
  o.push("|---|---|---|---|---|---|---|---|---|---|");
  const pl = (s) => (s && s.n ? `${s.p50}/${s.p99}/${s.max}` : "-");
  for (const r of rows) {
    const c = r.load?.connect_ms_worst_proc;
    o.push(`| ${r.id} | ${r.target} | ${r.target_rate} | ${f(r.load?.achieved_ok_per_s)} | ${f(r.load?.achieved_attempts_per_s)} | ${f(r.load?.errors_total)} | ${c ? [c.p50, c.p95, c.p99, c.max].map((v) => (v == null ? "-" : round(v, 1))).join("/") : "-"} | ${pl(r.probe.shared)} | ${pl(r.probe.pooler_6543)} | ${pl(r.probe.comparison)} |`);
  }
  const errs = {};
  for (const r of rows) for (const [k, v] of Object.entries(r.load?.errors ?? {})) errs[`${r.target}: ${k}`] = (errs[`${r.target}: ${k}`] ?? 0) + v;
  o.push("", "Load errors by text:", ...(Object.keys(errs).length ? Object.entries(errs).map(([k, v]) => `- ${v} x ${k}`) : ["- none"]));
  return `${o.join("\n")}\n`;
}
