// Per-step statistics and the markdown summary. Pure given its inputs.
import { activityWindow, latSummary, metricsWindow } from "./stats.mjs";

/** Parse probe.jsonl text into { samples: [t,p,c,lat,delay][], errors: [{t,p,c,err}] }. */
export function parseProbe(text) {
  const samples = [];
  const errors = [];
  for (const line of text.split("\n")) {
    if (!line) continue;
    try {
      if (line[0] === "[") samples.push(JSON.parse(line));
      else errors.push(JSON.parse(line));
    } catch {}
  }
  return { samples, errors };
}

export function mergeLoad(procs) {
  const errors = {};
  let attempts = 0, ok = 0, skipped = 0, okRate = 0, attRate = 0, cpu = 0, lagMax = 0, lagP99 = 0, inflight = 0;
  const c = { p50: -1, p95: -1, p99: -1, max: -1 };
  for (const p of procs) {
    attempts += p.attempts; ok += p.ok; skipped += p.skipped_inflight_cap; okRate += p.achieved_ok_per_s; attRate += p.achieved_attempts_per_s;
    cpu += p.cpu_pct_of_one_core; lagMax = Math.max(lagMax, p.event_loop_lag_ms.max); lagP99 = Math.max(lagP99, p.event_loop_lag_ms.p99); inflight += p.inflight_max;
    for (const [k, v] of Object.entries(p.errors)) errors[k] = (errors[k] ?? 0) + v;
    for (const k of Object.keys(c)) c[k] = Math.max(c[k], p.connect_ms[k]);
  }
  return { procs: procs.length, attempts, ok, errors, errors_total: Object.values(errors).reduce((a, b) => a + b, 0), skipped_inflight_cap: skipped, achieved_ok_per_s: Math.round(okRate * 10) / 10, achieved_attempts_per_s: Math.round(attRate * 10) / 10, loadgen_cpu_pct_sum: Math.round(cpu * 10) / 10, loadgen_event_loop_lag_ms: { p99_worst_proc: lagP99, max: lagMax }, inflight_max_sum: inflight, connect_ms_worst_proc: c };
}

/** One summary row per step. `paths` names the probe paths by index. */
export function stepRow(step, probe, metrics, activity, restMs) {
  const inWin = (t0, t1) => probe.samples.filter((s) => s[0] >= t0 && s[0] <= t1);
  const w = inWin(step.t_start, step.t_end);
  const rest = inWin(step.t_end, step.t_end + restMs);
  const byPath = (arr, p) => arr.filter((s) => s[1] === p).map((s) => s[3]);
  const perr = probe.errors.filter((e) => e.t >= step.t_start && e.t <= step.t_end).length;
  return {
    id: step.id, variant: step.variant, target_rate: step.rate, rep: step.rep, t_start: step.t_start, t_end: step.t_end,
    load: step.load,
    probe: { pooler_6543: latSummary(byPath(w, 0)), comparison: latSummary(byPath(w, 1)), probe_errors: perr, pooler_6543_rest_after: latSummary(byPath(rest, 0)), comparison_rest_after: latSummary(byPath(rest, 1)), ...(probe.samples.some((x) => x[1] === 2) ? { shared: latSummary(byPath(w, 2)), shared_rest_after: latSummary(byPath(rest, 2)) } : {}) },
    metrics: metricsWindow(metrics, step.t_start, step.t_end),
    activity: activityWindow(activity, step.t_start, step.t_end),
  };
}

const L = (s) => (s.n ? `${s.p50}/${s.p95}/${s.p99}/${s.max}` : "-");

export function markdown(facts, rows) {
  const out = [];
  out.push(`# pooler-login-burst - ${facts.mode} run ${facts.stamp}`, "");
  out.push(`Plan: ${facts.plan}; region ${facts.region}; compute ${facts.size}; vantage ${facts.vantage}.`);
  out.push(`Image: ${facts.image.app_version ?? "unknown"} (Postgres ${facts.image.db_version ?? "?"}); PgBouncer bundled: ${facts.pgbouncer.pgbouncer_release ?? "unresolved"} per ${facts.pgbouncer.version_path ?? "n/a"} at supabase/postgres@${facts.pgbouncer.commit_sha ?? "n/a"}.`);
  out.push(`ini template (${facts.pgbouncer.ini_path ?? "n/a"}): auth_type ${facts.pgbouncer.ini_auth_type}, auth_query "${facts.pgbouncer.ini_auth_query}", so_reuseport enabled: ${facts.pgbouncer.ini_so_reuseport_enabled}, default_pool_size ${facts.pgbouncer.ini_default_pool_size}.`);
  out.push(`Dedicated pooler config via API: ${JSON.stringify(facts.pooler_config)}.`);
  out.push(`Comparison path: ${facts.comparison_path} (${facts.comparison_reason}). Plaintext (sslmode=disable) on 6543: ${facts.plaintext.accepted ? "accepted" : `refused (${facts.plaintext.detail})`}.`);
  out.push(`Metrics API pgbouncer families seen: ${(facts.pgbouncer_families ?? []).join(", ") || "none"}.`);
  out.push(`Cleanup: ${JSON.stringify(facts.cleanup)}. Host clock drift ${facts.host_drift_ms} ms (over 2000 means the machine slept and timings are void).`, "");
  out.push("Latencies are probe SELECT 1 round trips in ms as p50/p95/p99/max from the vantage (they include the network round trip); n is the 6543 sample count.", "");
  out.push("| step | variant | target/s | ok/s | errors | loadgen cpu% (lag max ms) | 6543 p50/95/99/max | cmp p50/95/99/max | >50ms 6543 / cmp | waiting max | maxwait s | wait s delta | auth backends max | active max | idle-in-txn max | DB cpu% (max core) | srv active/login/idle max | process cpu s | n |");
  out.push("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|");
  for (const r of rows) {
    const g = r.metrics.gauges_max;
    const cd = r.metrics.counter_delta;
    const cpu = r.metrics.cpu;
    out.push(
      `| ${r.id} | ${r.variant} | ${r.target_rate} | ${r.load?.achieved_ok_per_s ?? "-"} | ${r.load?.errors_total ?? "-"} | ${r.load ? `${r.load.loadgen_cpu_pct_sum} (${r.load.loadgen_event_loop_lag_ms.max})` : "-"} | ${L(r.probe.pooler_6543)} | ${L(r.probe.comparison)} | ${r.probe.pooler_6543.over50} / ${r.probe.comparison.over50} | ${g.client_waiting_connections ?? "-"} | ${g.client_maxwait_seconds ?? "-"} | ${cd.client_wait_seconds_total ?? "-"} | ${r.activity.auth_backends_max ?? "-"} | ${r.activity.active_max ?? "-"} | ${r.activity.idle_in_txn_max ?? "-"} | ${cpu ? `${cpu.overall} (${cpu.max_core})` : "-"} | ${g.server_active_connections ?? "-"}/${g.server_login_connections ?? "-"}/${g.server_idle_connections ?? "-"} | ${cd.process_cpu_seconds_total ?? "-"} | ${r.probe.pooler_6543.n} |`,
    );
  }
  const errs = {};
  for (const r of rows) for (const [k, v] of Object.entries(r.load?.errors ?? {})) errs[`${r.variant}: ${k}`] = (errs[`${r.variant}: ${k}`] ?? 0) + v;
  out.push("", "Load errors by text:", ...(Object.keys(errs).length ? Object.entries(errs).map(([k, v]) => `- ${v} x ${k}`) : ["- none"]));
  return `${out.join("\n")}\n`;
}
