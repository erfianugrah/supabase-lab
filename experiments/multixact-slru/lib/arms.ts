/**
 * Arms and the artifact cells for them. An arm is one workload on one server;
 * a module runs several arms alternating A, B, C, A, B, C ... so warm-up and
 * VM drift favour none of them, n times, and reports each metric as
 * "median (min-max)" across the n runs.
 */
import type { TestResult } from "../../../harness/src/types";
import { oneRun, type RunOpts, type RunResult } from "./bench";
import type { Server } from "./rig";
import { cellOf, describe } from "./workload";

export interface ArmDef {
  id: string;
  /** Short label for the title. */
  label: string;
  srv: Server;
  opts: RunOpts;
}

/** Runs per arm, MX_RUNS (default 3, minimum 1). */
export function runsPerArm(): number {
  const n = Number(process.env.MX_RUNS ?? "3");
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 3;
}

/** Measured seconds per run, MX_SECONDS (default 20). */
export function measureSeconds(): number {
  const n = Number(process.env.MX_SECONDS ?? "20");
  return Number.isFinite(n) && n >= 5 ? Math.floor(n) : 20;
}

export async function alternate(arms: ArmDef[], n: number, log: (m: string) => void): Promise<Record<string, RunResult[]>> {
  const out: Record<string, RunResult[]> = {};
  for (const a of arms) out[a.id] = [];
  for (let r = 1; r <= n; r++) {
    for (const a of arms) {
      const t0 = Date.now();
      const res = await oneRun(a.srv, a.opts);
      (out[a.id] as RunResult[]).push(res);
      const p = res.problems.length ? ` PROBLEMS: ${res.problems.join("; ")}` : "";
      log(
        `${a.id} run ${r}/${n}: batch p50 ${res.n.batch_p50_ms?.toFixed(1)} ms, p95 ${res.n.batch_p95_ms?.toFixed(1)} ms, ` +
          `${res.n.mx_per_min?.toFixed(0)} mx/min, member reads ${res.n.mem_read_total} (${((Date.now() - t0) / 1000).toFixed(0)} s)${p}`,
      );
    }
  }
  return out;
}

const col = (runs: RunResult[], key: string) => runs.map((r) => r.n[key] ?? Number.NaN);

/** One TestResult for an arm: spread cells over its runs, the per-run values in evidence. */
export function armResult(modId: string, a: ArmDef, runs: RunResult[], title: string): TestResult {
  const good = runs.filter((r) => r.problems.length === 0);
  const all = runs.flatMap((r) => r.problems);
  const o = a.opts;
  const m: Record<string, number | string> = {
    workload: describe(o.spec),
    image: a.srv.img.label,
    server_settings: Object.entries(a.srv.settings).map(([k, v]) => `${k}=${v}`).join(" ") || "image defaults",
    clients: o.clients,
    hot_parents: o.hot,
    rate_target: o.rate ?? "closed loop",
    synchronous_commit: o.sync,
    warmup_s: o.warmupS,
    measured_s: o.measureS,
    runs: runs.length,
    runs_clean: good.length,
    batch_tps: cellOf(col(runs, "batch_tps"), 0),
    batch_p50_ms: cellOf(col(runs, "batch_p50_ms")),
    batch_p95_ms: cellOf(col(runs, "batch_p95_ms")),
    batch_p99_ms: cellOf(col(runs, "batch_p99_ms")),
  };
  if (o.spec.upd !== "none") {
    m.upd_tps = cellOf(col(runs, "upd_tps"), 0);
    m.upd_p95_ms = cellOf(col(runs, "upd_p95_ms"));
  }
  if (o.rate) m.sched_lag_p95_ms = cellOf(col(runs, "lag_p95_ms"));
  if (a.srv.img.major === 17) {
    // how long the member buffers cover at the rate new member pages are started (PG17: pages = buffers, default 32)
    const bufs = Number(a.srv.settings.multixact_member_buffers ?? 32);
    m.member_buffers = bufs;
    m.member_buffer_history_s = cellOf(col(runs, "mem_zero_s").map((z) => (z > 0 ? bufs / z : Number.NaN)), 2);
  }
  Object.assign(m, {
    mx_per_min: cellOf(col(runs, "mx_per_min"), 0),
    mx_per_batch: cellOf(col(runs, "mx_per_batch"), 2),
    members_per_mx: cellOf(col(runs, "members_per_mx")),
    mem_hit_per_s: cellOf(col(runs, "mem_hit_s"), 0),
    mem_read_per_s: cellOf(col(runs, "mem_read_s"), 0),
    mem_read_pct: cellOf(col(runs, "mem_read_pct"), 2),
    member_pages_started_per_s: cellOf(col(runs, "mem_zero_s"), 0),
    mem_reads_per_batch: cellOf(col(runs, "mem_reads_per_batch"), 2),
    mem_blocks_per_batch: cellOf(col(runs, "mem_blocks_per_batch"), 1),
    off_hit_per_s: cellOf(col(runs, "off_hit_s"), 0),
    off_read_per_s: cellOf(col(runs, "off_read_s"), 0),
    subtrans_read_per_s: cellOf(col(runs, "sub_read_s"), 0),
    wait_mxslru_pct_of_active: cellOf(col(runs, "wait_mxslru_pct"), 0),
    wait_lock_pct_of_active: cellOf(col(runs, "wait_lock_pct"), 0),
    wait_cpu_pct_of_active: cellOf(col(runs, "wait_cpu_pct"), 0),
    active_backends_avg: cellOf(col(runs, "active_avg"), 1),
    top_waits_per_run: runs.map((r) => r.s.top_waits ?? "n/a").join(" | "),
    server_cpu_pct_mid: cellOf(col(runs, "srv_cpu_pct"), 0),
    client_cpu_pct_mid: cellOf(col(runs, "cli_cpu_pct"), 0),
    vm_load_after_per_run: runs.map((r) => r.s.vm_load_post ?? "n/a").join(" | "),
    vm_load1_before: col(runs, "vm_load1_pre").map((x) => x.toFixed(1)).join(" / "),
    rows_diff_per_run: col(runs, "rows_diff").join(" / "),
    batch_p95_ms_per_run: col(runs, "batch_p95_ms").map((x) => x.toFixed(1)).join(" / "),
    mem_read_per_s_per_run: col(runs, "mem_read_s").map((x) => x.toFixed(0)).join(" / "),
  });
  const bad = runs.length === 0 || good.length === 0;
  return {
    id: `${modId}-${a.id}`,
    title: `${title}: ${a.label}`,
    status: bad ? "fail" : "info",
    detail: bad
      ? `no clean run: ${all.slice(0, 3).join("; ")}`
      : `batch p95 ${m.batch_p95_ms} ms, ${m.mx_per_min} multixacts/min, member block reads ${m.mem_read_per_s}/s (median and range over ${good.length} runs)`,
    measurements: m,
    evidence: JSON.stringify(runs.map((r) => ({ n: r.n, s: r.s, problems: r.problems }))),
  };
}

/** Per-run ratio of `key` between two arms (run i of A over run i of B; the runs alternate, so they sit side by side in time). */
export function ratioCell(a: RunResult[], b: RunResult[], key: string, digits = 1): string {
  const r: number[] = [];
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const x = a[i]?.n[key];
    const y = b[i]?.n[key];
    if (x !== undefined && y !== undefined && y > 0) r.push(x / y);
  }
  return cellOf(r, digits);
}
