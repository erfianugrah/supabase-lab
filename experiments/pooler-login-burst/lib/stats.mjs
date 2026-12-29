// Pure helpers: percentiles, Prometheus text parsing, window statistics.

/** Nearest-rank percentile; -1 on an empty sample. */
export function pct(xs, p) {
  if (!xs.length) return -1;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
}

export const round = (x, d = 2) => (Number.isFinite(x) ? Math.round(x * 10 ** d) / 10 ** d : x);

/** Latency summary for a list of ms values. */
export function latSummary(xs) {
  return {
    n: xs.length,
    p50: round(pct(xs, 50)),
    p95: round(pct(xs, 95)),
    p99: round(pct(xs, 99)),
    max: xs.length ? round(Math.max(...xs)) : -1,
    over20: xs.filter((x) => x > 20).length,
    over50: xs.filter((x) => x > 50).length,
  };
}

/**
 * Parse Prometheus text into { cpu: {core: {busy, idle}}, pgb: {"name{labels}": value} }.
 * Only the families the experiment reads are kept.
 */
export function parseMetrics(text) {
  const cpu = {};
  const pgb = {};
  for (const line of text.split("\n")) {
    if (line.startsWith("node_cpu_seconds_total")) {
      const m = /cpu="([^"]+)".*mode="([^"]+)".*?\}\s+(\S+)$/.exec(line) ?? /mode="([^"]+)".*cpu="([^"]+)".*?\}\s+(\S+)$/.exec(line);
      if (!m) continue;
      const labels = line.slice(line.indexOf("{") + 1, line.indexOf("}"));
      const core = /cpu="([^"]+)"/.exec(labels)?.[1];
      const mode = /mode="([^"]+)"/.exec(labels)?.[1];
      const v = Number(line.slice(line.lastIndexOf(" ") + 1));
      if (core === undefined || !mode) continue;
      cpu[core] ??= { busy: 0, idle: 0 };
      if (mode === "idle" || mode === "iowait") cpu[core].idle += v;
      else cpu[core].busy += v;
    } else if (line.startsWith("pgbouncer_")) {
      const i = line.lastIndexOf(" ");
      const key = line.slice(0, i).replace(/supabase_identifier="[^"]*",?/g, "").replace(/,\}/, "}");
      const v = Number(line.slice(i + 1));
      if (Number.isFinite(v)) pgb[key] = v;
    }
  }
  return { cpu, pgb };
}

/** Sum a pgbouncer family (all label sets) in one scrape. */
export function sumFamily(pgb, name) {
  let s = 0;
  let seen = false;
  for (const [k, v] of Object.entries(pgb)) {
    if (k === name || k.startsWith(`${name}{`)) {
      s += v;
      seen = true;
    }
  }
  return seen ? s : null;
}

/** Busy percentage per core and overall between two scrapes. */
export function cpuBetween(a, b) {
  const cores = {};
  let tb = 0;
  let tt = 0;
  for (const c of Object.keys(b.cpu)) {
    if (!a.cpu[c]) continue;
    const db = b.cpu[c].busy - a.cpu[c].busy;
    const di = b.cpu[c].idle - a.cpu[c].idle;
    if (db + di > 0) cores[c] = round((100 * db) / (db + di), 1);
    tb += db;
    tt += db + di;
  }
  const vals = Object.values(cores);
  return { overall: tt > 0 ? round((100 * tb) / tt, 1) : null, max_core: vals.length ? Math.max(...vals) : null, cores };
}

const GAUGES = ["pgbouncer_pools_client_waiting_connections", "pgbouncer_pools_client_maxwait_seconds", "pgbouncer_pools_client_active_connections", "pgbouncer_pools_server_active_connections", "pgbouncer_pools_server_idle_connections", "pgbouncer_pools_server_login_connections", "pgbouncer_pools_server_used_connections"];
// Names as the Metrics API exposes them (smoke 20261229-044137 family list).
// process_cpu_seconds_total: which process it belongs to is not established.
const COUNTERS = ["pgbouncer_stats_client_wait_seconds_total", "pgbouncer_stats_queries_pooled_total", "pgbouncer_stats_queries_duration_seconds_total", "process_cpu_seconds_total"];

/** Metrics-API summary for the scrapes inside [t0, t1]. */
export function metricsWindow(scrapes, t0, t1) {
  const w = scrapes.filter((s) => s.t >= t0 && s.t <= t1);
  const out = { scrapes: w.length, gauges_max: {}, counter_delta: {}, cpu: null };
  if (!w.length) return out;
  for (const g of GAUGES) {
    const vs = w.map((s) => sumFamily(s.pgb, g)).filter((v) => v !== null);
    if (vs.length) out.gauges_max[g.replace("pgbouncer_pools_", "")] = round(Math.max(...vs), 3);
  }
  // Wider range for counters: nearest scrape at or before t0 and at or after t1.
  const before = [...scrapes].reverse().find((s) => s.t <= t0) ?? w[0];
  const after = scrapes.find((s) => s.t >= t1) ?? w[w.length - 1];
  for (const c of COUNTERS) {
    const a = sumFamily(before.pgb, c);
    const b = sumFamily(after.pgb, c);
    if (a !== null && b !== null) out.counter_delta[c.replace("pgbouncer_stats_", "")] = round(b - a, 3);
  }
  if (after.t > before.t) out.cpu = cpuBetween(before, after);
  return out;
}

/** pg_stat_activity samples inside [t0, t1]. */
export function activityWindow(samples, t0, t1) {
  const w = samples.filter((s) => s.t >= t0 && s.t <= t1 && !s.err);
  const mx = (k) => (w.length ? Math.max(...w.map((s) => s[k])) : null);
  const mean = (k) => (w.length ? round(w.reduce((a, s) => a + s[k], 0) / w.length, 1) : null);
  return { samples: w.length, auth_backends_max: mx("auth_backends"), total_max: mx("total"), active_max: mx("active"), idle_in_txn_max: mx("idle_in_txn"), idle_mean: mean("idle") };
}
