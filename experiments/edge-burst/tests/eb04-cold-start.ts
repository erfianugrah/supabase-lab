/**
 * EB04 - Edge Function cold start versus warm, on the EB01 project.
 *
 * Re-runs the edge-resilience W18 method (n invocations each after an idle
 * gap, then back-to-back warm invocations) with more samples and the worker
 * age the function reports (edge-function-limits EF09 method: a random id and
 * the isolate's age at request start, stamped by `eb-probe`).
 *
 *   EB04a  cold: PVLAB_EB_COLD_N (30) invocations, each after PVLAB_EB_COLD_GAP_S
 *          (60) s of no traffic to the function; client-side total time from
 *          this lab's Mac, x-region pinned; p50/p95/p99 and the share whose
 *          worker was new (id not seen before) or younger than
 *          PVLAB_EB_FRESH_MS (1000) ms at request start
 *   EB04b  warm control: 20 back-to-back invocations right after a warm-up
 *   EB04c  same metrics side by side (the cold-over-warm differences)
 *
 * Not settled: whether the idle gap is long enough to retire a worker on this
 * platform (the share of fresh isolates in EB04a says so); other regions,
 * sizes, bundle sizes (the function is a no-op). The client-side time includes
 * the Mac-to-edge round trip in both arms, so the difference is the cold cost.
 * At the defaults the module takes about 31 minutes (30 x 60 s of idle plus the
 * invocations). Must run before EB99, which deletes the project.
 */
import { logsQuery } from "../../../harness/src/platform.js";
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types.js";
import { type ColdSample, parseProbe, share, summariseCold } from "../lib/cold.js";
import { PROBE_SLUG, REGION, ensureProject, errText, fireFor, scrub, sleep, skipWithout } from "../lib/eb.js";

const num = (k: string, d: number) => {
  const v = Number(process.env[k]);
  return Number.isFinite(v) && process.env[k] !== "" && process.env[k] !== undefined ? v : d;
};
const COLD_N = num("PVLAB_EB_COLD_N", 30);
const GAP_S = num("PVLAB_EB_COLD_GAP_S", 60);
const WARM_N = 20;
const FRESH_MS = num("PVLAB_EB_FRESH_MS", 1000);
// #446: after the series, wait for log ingestion and read the Edge logs for the window
// (0 turns it off). Samples slower than SLOW_MS are matched to their rows by sb-request-id.
const LOG_WAIT_S = num("PVLAB_EB_LOG_WAIT_S", 150);
const SLOW_MS = num("PVLAB_EB_SLOW_MS", 5000);

type Sample = ColdSample & { text: string; startedAt: number; reqId: string };

type Fire = ReturnType<typeof fireFor>;

async function one(fire: Fire): Promise<Sample> {
  const startedAt = Date.now();
  const t0 = performance.now();
  const a = await fire();
  const ms = Math.round(performance.now() - t0);
  const b = parseProbe(a.text);
  return { status: a.status, ms, wid: b?.wid ?? "", ageMs: b?.ageMs ?? -1, text: a.text, startedAt, reqId: a.reqId ?? "" };
}

async function writeRaw(tag: string, rows: Sample[]): Promise<void> {
  const dir = process.env.PVLAB_EB_RAW_DIR;
  if (!dir) return;
  await Bun.write(`${dir}/${tag}.csv`, ["i,status,ms,wid,age_ms,started_at,req_id", ...rows.map((r, i) => [i, r.status, r.ms, r.wid, r.ageMs, new Date(r.startedAt).toISOString(), r.reqId].join(","))].join("\n") + "\n");
}

const mod: TestModule = {
  id: "EB04",
  title: "cold start: n invocations after an idle gap versus 20 back-to-back, with worker age",
  where: "local",
  requires: ["pat"],
  destructive: true,
  async run(ctx: Ctx): Promise<TestResult[]> {
    const skip = skipWithout(ctx, "EB04", this.title);
    if (skip) return skip;
    try {
      const p = await ensureProject(ctx);
      const fire = fireFor(p, PROBE_SLUG);
      const seen = new Set<string>();

      // The function was deployed at setup; wait for the first 200 (fresh deploys propagate over ~10 s).
      let first = await one(fire);
      for (let i = 0; i < 24 && first.status !== 200; i++) {
        await sleep(5_000);
        first = await one(fire);
      }
      if (first.wid) seen.add(first.wid);

      const tWindow = Date.now();
      const cold: Sample[] = [];
      for (let i = 0; i < COLD_N; i++) {
        await sleep(GAP_S * 1000);
        const r = await one(fire);
        cold.push(r);
        ctx.log(`EB04 cold ${i + 1}/${COLD_N}: ${r.status} ${r.ms} ms, worker age ${r.ageMs} ms`);
      }
      await writeRaw("EB04-cold", cold);
      const c = summariseCold(cold, seen, FRESH_MS);

      // Warm control: one untimed call, then back-to-back.
      await one(fire);
      const warm: Sample[] = [];
      for (let i = 0; i < WARM_N; i++) warm.push(await one(fire));
      await writeRaw("EB04-warm", warm);
      const w = summariseCold(warm, seen, FRESH_MS);

      const notOk = [...cold, ...warm].filter((s) => s.status !== 200).map((s) => String(s.status));
      const coldAges = cold.filter((s) => s.status === 200).map((s) => s.ageMs);
      const row = (id: string, title: string, n: number, s: typeof c, gap: number): TestResult => ({
        id,
        title,
        status: s.ok === n ? "info" : "fail",
        detail: `${s.ok}/${n} HTTP 200; p50/p95/p99/max ${s.p50}/${s.p95}/${s.p99}/${s.max} ms; new worker ${s.newWorker}/${s.ok} (${share(s.newWorker, s.ok)} %), worker younger than ${FRESH_MS} ms ${s.fresh}/${s.ok} (${share(s.fresh, s.ok)} %)${gap ? `, idle gap ${gap} s` : ""}`,
        measurements: {
          n,
          ok: s.ok,
          p50_ms: s.p50,
          p95_ms: s.p95,
          p99_ms: s.p99,
          max_ms: s.max,
          new_worker: s.newWorker,
          new_worker_pct: share(s.newWorker, s.ok),
          fresh_isolate: s.fresh,
          fresh_isolate_pct: share(s.fresh, s.ok),
          fresh_ms_threshold: FRESH_MS,
          idle_gap_s: gap,
          region: REGION,
        },
      });
      const logRow = LOG_WAIT_S > 0 ? await edgeLogs(ctx, p.ref, tWindow, cold) : null;
      return [
        ...(logRow ? [logRow] : []),
        { ...row("EB04a", `cold: ${COLD_N} invocations after ${GAP_S} s idle, x-region ${REGION}`, COLD_N, c, GAP_S), evidence: `worker ages (ms) at request start, in order: ${coldAges.join(",")}` },
        row("EB04b", `warm control: ${WARM_N} back-to-back invocations`, WARM_N, w, 0),
        {
          id: "EB04c",
          title: "cold over warm (client-side total time)",
          status: "info",
          detail: `p50 ${c.p50} vs ${w.p50} ms (+${c.p50 - w.p50}), p95 ${c.p95} vs ${w.p95} ms, p99 ${c.p99} vs ${w.p99} ms; fresh isolate on ${share(c.fresh, c.ok)} % of cold and ${share(w.fresh, w.ok)} % of warm answers${notOk.length ? `; non-200: ${notOk.join(",")}` : ""}`,
          measurements: { p50_delta_ms: c.p50 - w.p50, p95_delta_ms: c.p95 - w.p95, p99_delta_ms: c.p99 - w.p99, cold_fresh_pct: share(c.fresh, c.ok), warm_fresh_pct: share(w.fresh, w.ok) },
        },
      ];
    } catch (e) {
      return [{ id: "EB04", title: this.title, status: "fail", detail: `threw: ${scrub(errText(e))}` }];
    }
  },
};
/**
 * EB04d (#446): function_edge_logs and function_logs rows for the series window,
 * dumped whole to PVLAB_EB_RAW_DIR (gitignored); the row reports, for each cold
 * sample slower than SLOW_MS, whether an edge-log row carries its sb-request-id
 * and the execution_time_ms that row reports, next to the client-side time.
 */
async function edgeLogs(ctx: Ctx, ref: string, t0: number, cold: Sample[]): Promise<TestResult> {
  ctx.log(`EB04d: waiting ${LOG_WAIT_S} s for log ingestion`);
  await sleep(LOG_WAIT_S * 1000);
  const since = new Date(t0 - 60_000).toISOString().slice(0, 23).replace("T", " ");
  const lctx = { ...ctx, ref };
  const raw: Record<string, unknown>[] = [];
  const errors: string[] = [];
  const counts: Record<string, number> = {};
  for (const src of ["function_edge_logs", "function_logs"]) {
    const q = `select timestamp, source, event_message, toString(log_attributes) as attrs from logs where source = '${src}' and timestamp >= toDateTime64('${since}', 6) order by timestamp asc limit 2000`;
    let lg = await logsQuery(lctx, q, 2);
    for (let i = 0; i < 4 && /Too Many|Throttl|Backend error/i.test(lg.error); i++) {
      await sleep(20_000);
      lg = await logsQuery(lctx, q, 2);
    }
    if (lg.error) errors.push(`${src}: ${scrub(lg.error)}`);
    counts[src] = lg.rows.length;
    raw.push(...(lg.rows as Record<string, unknown>[]));
  }
  const dir = process.env.PVLAB_EB_RAW_DIR;
  if (dir) await Bun.write(`${dir}/EB04-logs.json`, JSON.stringify(raw, null, 1));
  const slow = cold.map((s, i) => ({ s, i })).filter(({ s }) => s.ms > SLOW_MS);
  const lines = slow.map(({ s, i }) => {
    const hit = s.reqId ? raw.find((r) => String(r.attrs ?? "").includes(s.reqId)) : undefined;
    const exec = hit ? /execution_time_ms[^0-9]{0,6}(\d+)/.exec(String(hit.attrs ?? ""))?.[1] ?? "?" : "-";
    return `cold #${i + 1}: client ${s.ms} ms, worker age ${s.ageMs} ms, request id ${s.reqId ? "present" : "absent"}, edge-log row ${hit ? "found" : "not found"}, execution_time_ms ${exec}`;
  });
  return {
    id: "EB04d",
    title: `Edge logs for the cold series (slow = over ${SLOW_MS} ms)`,
    status: "info",
    detail: `${counts.function_edge_logs ?? 0} function_edge_logs and ${counts.function_logs ?? 0} function_logs rows; ${slow.length} slow cold sample(s)${errors.length ? `; errors: ${errors.join("; ")}` : ""}`,
    measurements: { edge_log_rows: counts.function_edge_logs ?? 0, function_log_rows: counts.function_logs ?? 0, slow_samples: slow.length, log_wait_s: LOG_WAIT_S },
    evidence: lines.join("\n") || "no cold sample over the threshold",
  };
}

export default mod;
