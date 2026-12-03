/**
 * One load arm: a fresh stack, a steady read load, a scenario that takes
 * locks, and the numbers read off the per-request records and the once-a-
 * second samples. LQ02, LQ03 and LQ04 differ only in the scenario and the
 * stack options; everything that turns records into table cells is here so
 * the three report the same columns.
 *
 * Windows (all by SEND time unless a name says "ended"):
 *   base         0 to blockerAt           load only
 *   blockeronly  blockerAt to alterStart  a reader holds ACCESS SHARE, no migration yet
 *   blocked      alterStart to alterEnd   the migration waits (or runs)
 *   after        alterEnd to the end      recovery
 * An arm with no blocker or no migration still reports the same windows from
 * the times its scenario marks, so a control arm is read the same way.
 */
import { loadavg } from "node:os";
import { Client } from "pg";
import { Load, type LoadOpts } from "./load";
import { Sampler, type Sample } from "./sample";
import { Stack, pgbConfigReadback, type StackOpts } from "./stack";
import { maxOf, ms, perSecond, recovery, renderSeries, sec, sentIn, slowThreshold, statusCounts, summarize, type Kind, type Rec } from "./stats";
import { renderSamples } from "./sample";

export const sleep = (ms_: number) => new Promise<void>((r) => setTimeout(r, ms_));

export const REST_RATE = Number(process.env.LQ_REST_RATE ?? "20");
export const POOL_RATE = Number(process.env.LQ_POOL_RATE ?? "10");
/** Multiplies every phase length (smoke runs: LQ_TIME_SCALE=0.3). */
export const SCALE = Number(process.env.LQ_TIME_SCALE ?? "1");
export const REPS = Number(process.env.LQ_REPS ?? "3");

export const scaled = (s: number): number => Math.max(1, Math.round(s * SCALE));

export interface ScenarioCtx {
  stack: Stack;
  load: Load;
  /** Resolve when the load clock reaches tMs. */
  until: (tMs: number) => Promise<void>;
}

export interface ScenarioOut {
  blockerAt?: number;
  alterStart: number;
  alterEnd: number;
  alterOutcome?: string;
  /** extra measurements the scenario wants in the result */
  extra?: Record<string, number | string>;
}

export interface ArmSpec {
  stack: StackOpts;
  load?: Partial<LoadOpts>;
  /** Load-only time before the scenario starts, seconds. */
  baseS: number;
  /** Time to keep the load running after the scenario returns, seconds. */
  tailS: number;
  scenario: (c: ScenarioCtx) => Promise<ScenarioOut>;
}

export interface ArmData {
  recs: Rec[];
  samples: Sample[];
  out: ScenarioOut;
  runEnd: number;
  loadavg: [number, number];
  pgbConfig: string;
  pgbLog: string;
  startedAtIso: string;
  /** read after the load stopped, before the stack went down: see finalProbe */
  final: Record<string, number | string>;
  /** first PostgREST error message per status */
  restErrors: string;
}

const FINAL_N = 20;

/**
 * What the stack looks like once the load has stopped and nobody restarted
 * anything: 20 sequential PostgREST requests and 20 fresh PgBouncer
 * connections (role app_reader) each answering one read, PgBouncer's server
 * and client states from SHOW SERVERS / SHOW CLIENTS, and the backend count.
 */
export async function finalProbe(stack: Stack): Promise<Record<string, number | string>> {
  const m: Record<string, number | string> = {};
  if (stack.o.services.includes("rest")) {
    let ok = 0;
    for (let i = 0; i < FINAL_N; i++) {
      try {
        const r = await fetch(`${stack.restUrl}/lq_items?id=eq.${1 + i}&select=id`, { signal: AbortSignal.timeout(5000) });
        await r.text();
        if (r.status === 200) ok++;
      } catch {
        /* counted as not ok */
      }
    }
    m.final_rest_ok_of_20 = ok;
  }
  if (stack.o.services.includes("pgb")) {
    let ok = 0;
    for (let i = 0; i < FINAL_N; i++) {
      const c = new Client({ host: "127.0.0.1", port: stack.p.pgb, user: "app_reader", password: process.env.PVLAB_LOCAL_DB_PASSWORD ?? "", database: "lqdb", connectionTimeoutMillis: 5000 });
      c.on("error", () => {});
      try {
        await c.connect();
        await c.query("select id from lq_items where id = $1", [1 + i]);
        ok++;
      } catch {
        /* counted as not ok */
      } finally {
        await c.end().catch(() => {});
      }
    }
    m.final_pool_ok_of_20 = ok;
    try {
      const a = await stack.pgbAdmin();
      const count = (rows: Record<string, unknown>[], key: string) => {
        const t = new Map<string, number>();
        for (const r of rows) t.set(String(r[key]), (t.get(String(r[key])) ?? 0) + 1);
        return [...t.entries()].map(([k, v]) => `${k}:${v}`).join(" ") || "(none)";
      };
      m.final_pgb_servers = count((await a.query("show servers")).rows.filter((r: Record<string, unknown>) => r.database === "lqdb"), "state");
      m.final_pgb_clients = count((await a.query("show clients")).rows.filter((r: Record<string, unknown>) => r.database === "lqdb"), "state");
      await a.end();
    } catch (e) {
      m.final_pgb_servers = `read failed: ${(e as Error).message}`;
    }
  }
  try {
    const c = await stack.pg("postgres");
    const r = await c.query("select count(*)::int as n from pg_stat_activity where backend_type = 'client backend' and pid <> pg_backend_pid()");
    m.final_pg_backends = r.rows[0]?.n;
    await c.end();
  } catch (e) {
    m.final_pg_backends = `read failed: ${(e as Error).message}`;
  }
  return m;
}

export function defaultLoadOpts(stack: Stack, over: Partial<LoadOpts> = {}): LoadOpts {
  return {
    restUrl: stack.restUrl,
    pgbPort: stack.p.pgb,
    password: process.env.PVLAB_LOCAL_DB_PASSWORD ?? "",
    restRate: REST_RATE,
    poolRate: POOL_RATE,
    clientTimeoutMs: 60_000,
    poolClients: 20,
    maxInflight: 400,
    ...over,
  };
}

const PGB_KEYS = ["pool_mode", "default_pool_size", "query_wait_timeout", "query_timeout", "server_login_retry", "max_client_conn"];

/** Counts of PgBouncer's own log lines by reason, for the measurements. Exported for tests. */
export function pgbLogCounts(text: string): string {
  const m = new Map<string, number>();
  const bump = (k: string) => m.set(k, (m.get(k) ?? 0) + 1);
  for (const line of text.split("\n")) {
    const who = line.match(/\blqdb\/(\w+)@/)?.[1];
    const tag = who ? `[${who}] ` : "";
    const body = line
      .replace(/^.*?\b(?:LOG|WARNING|ERROR)\s+/, "")
      .replace(/^[CS]-0x[0-9a-f]+: \S+\s+/, "")
      .replace(/\(age=[^)]*\)/, "")
      .trim();
    const c = body.match(/^closing because: (.+)$/);
    if (c) bump(`${tag}closing: ${c[1]!.trim().replace(/\d+/g, "N").slice(0, 100)}`);
    else if (/^(pooler error|server login failed)/.test(body)) bump(`${tag}${body.replace(/\d+/g, "N").slice(0, 100)}`);
  }
  return [...m.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} x${v}`).join("; ") || "(none)";
}

export async function runLoadArm(spec: ArmSpec): Promise<ArmData> {
  const stack = new Stack(spec.stack);
  try {
    await stack.up();
    const pgbConfig = stack.o.services.includes("pgb") ? await pgbConfigReadback(stack, PGB_KEYS) : "(no pgbouncer)";
    const load = new Load(defaultLoadOpts(stack, spec.load));
    const sampler = new Sampler(stack, () => load.t(), { pgb: stack.o.services.includes("pgb"), pg: true, rest: stack.o.services.includes("rest") });
    const la0 = loadavg()[0]!;
    await sampler.start();
    load.start();
    const until = async (tMs: number) => {
      const d = tMs - load.t();
      if (d > 0) await sleep(d);
    };
    await until(spec.baseS * 1000);
    const out = await spec.scenario({ stack, load, until });
    await until(out.alterEnd + spec.tailS * 1000);
    const runEnd = load.t();
    const pgbLog = pgbLogCounts(await stack.logs("lab369-pgb", load.startedAtIso));
    const recs = await load.stop();
    const samples = await sampler.stop();
    const la1 = loadavg()[0]!;
    const final = await finalProbe(stack);
    return { recs, samples, out, runEnd, loadavg: [Math.round(la0 * 10) / 10, Math.round(la1 * 10) / 10], pgbConfig, pgbLog, startedAtIso: load.startedAtIso, final, restErrors: [...load.errorSamples.entries()].map(([k, v]) => `${k}: ${v}`).join(" ; ") || "(none)" };
  } finally {
    await stack.down();
  }
}

/** The sample nearest at or after t (ms since load t0), or undefined. */
export function sampleAt(samples: Sample[], t: number): Sample | undefined {
  return samples.find((s) => s.t >= t);
}

/** Largest PgBouncer cl_waiting etc. across samples whose time is in [from, to). */
function inWin(samples: Sample[], from: number, to: number): Sample[] {
  return samples.filter((s) => s.t >= from && s.t < to);
}

export interface Windows {
  blockerAt: number;
  alterStart: number;
  alterEnd: number;
  runEnd: number;
}

export function windowsOf(d: ArmData): Windows {
  const { out } = d;
  return { blockerAt: out.blockerAt ?? out.alterStart, alterStart: out.alterStart, alterEnd: out.alterEnd, runEnd: d.runEnd };
}

/** Table cells for one arm. Keys are prefixed by kind (`rest_`, `pool_`) or by source (`pgb_`, `pg_`). */
export function armMeasurements(d: ArmData): Record<string, number | string> {
  const w = windowsOf(d);
  const m: Record<string, number | string> = {};
  for (const kind of ["rest", "pool"] as Kind[]) {
    const all = d.recs.filter((r) => r.kind === kind);
    if (!all.length) continue;
    const base = summarize(sentIn(d.recs, kind, 0, w.blockerAt));
    const bo = summarize(sentIn(d.recs, kind, w.blockerAt, w.alterStart));
    const bl = summarize(sentIn(d.recs, kind, w.alterStart, w.alterEnd));
    const af = summarize(sentIn(d.recs, kind, w.alterEnd, w.runEnd));
    const thr = slowThreshold(base.p95);
    const rec = recovery(d.recs, kind, w.alterEnd, thr, w.runEnd);
    const firstErr = all.filter((r) => !r.ok && r.end >= w.alterStart).sort((a, b) => a.end - b.end)[0];
    const okEndedInBlock = all.filter((r) => r.ok && r.end >= w.alterStart && r.end < w.alterEnd).length;
    const blockS = Math.max(0.001, (w.alterEnd - w.alterStart) / 1000);
    m[`${kind}_sent_total`] = all.length;
    m[`${kind}_base_p50_ms`] = ms(base.p50);
    m[`${kind}_base_p95_ms`] = ms(base.p95);
    m[`${kind}_slow_threshold_ms`] = ms(thr);
    m[`${kind}_blockeronly_p95_ms`] = ms(bo.p95);
    m[`${kind}_blockeronly_statuses`] = bo.statuses;
    m[`${kind}_blocked_sent`] = bl.n;
    m[`${kind}_blocked_statuses`] = bl.statuses;
    m[`${kind}_blocked_p50_ms`] = ms(bl.p50);
    m[`${kind}_blocked_p95_ms`] = ms(bl.p95);
    m[`${kind}_blocked_max_ms`] = ms(bl.max);
    m[`${kind}_slow_or_failed_sent_in_block`] = sentIn(d.recs, kind, w.alterStart, w.alterEnd).filter((r) => !r.ok || r.end - r.sent > thr).length;
    m[`${kind}_max_ms_whole_run`] = ms(summarize(all).max);
    m[`${kind}_ok_ended_per_s_in_block`] = Math.round((okEndedInBlock / blockS) * 10) / 10;
    m[`${kind}_first_error_s_after_alter_start`] = firstErr ? sec(firstErr.end - w.alterStart) : "none";
    m[`${kind}_after_statuses`] = af.statuses;
    m[`${kind}_after_p95_ms`] = ms(af.p95);
    m[`${kind}_bad_sent_after_end`] = rec.badSentAfter;
    m[`${kind}_last_bad_sent_s_after_end`] = rec.lastBadSentS;
    m[`${kind}_last_bad_end_s_after_end`] = rec.lastBadEndS;
    m[`${kind}_bad_in_final_10s`] = rec.badInTail;
    m[`${kind}_errors_sent_after_end`] = rec.errSentAfter;
    m[`${kind}_last_error_sent_s_after_end`] = rec.lastErrSentS;
    m[`${kind}_errors_in_final_10s`] = rec.errInTail;
    m[`${kind}_statuses_all`] = statusCounts(all);
  }
  const blk = inWin(d.samples, w.alterStart, w.alterEnd + 1000);
  m.pgb_auth_cl_waiting_max = maxOf(blk, (s) => s.auth?.cl_waiting);
  m.pgb_reader_cl_waiting_max = maxOf(blk, (s) => s.reader?.cl_waiting);
  m.pgb_auth_sv_active_max = maxOf(blk, (s) => s.auth?.sv_active);
  m.pgb_reader_sv_active_max = maxOf(blk, (s) => s.reader?.sv_active);
  m.pgb_auth_maxwait_max_s = maxOf(blk, (s) => s.auth?.maxwait);
  m.pgb_reader_maxwait_max_s = maxOf(blk, (s) => s.reader?.maxwait);
  m.pg_lock_waiting_max = maxOf(blk, (s) => s.pg?.lock_waiting);
  m.pg_backends_max = maxOf(d.samples, (s) => s.pg?.backends);
  m.rest_pool_waiting_max = maxOf(blk, (s) => s.rest?.pool_waiting);
  for (const dt of [10, 30]) {
    const s = sampleAt(d.samples, w.alterEnd + dt * 1000);
    m[`pgb_auth_cl_waiting_end_plus_${dt}s`] = s?.auth?.cl_waiting ?? "n/a";
    m[`pgb_reader_cl_waiting_end_plus_${dt}s`] = s?.reader?.cl_waiting ?? "n/a";
    m[`pg_lock_waiting_end_plus_${dt}s`] = s?.pg?.lock_waiting ?? "n/a";
    m[`pg_backends_end_plus_${dt}s`] = s?.pg?.backends ?? "n/a";
  }
  m.alter_outcome = d.out.alterOutcome ?? "none";
  m.alter_wall_s = sec(w.alterEnd - w.alterStart);
  m.host_load1_before_after = `${d.loadavg[0]} / ${d.loadavg[1]}`;
  m.pgbouncer_config_readback = d.pgbConfig;
  m.pgbouncer_log_counts = d.pgbLog;
  Object.assign(m, d.final);
  m.rest_error_messages_first_seen = d.restErrors;
  if (d.out.extra) Object.assign(m, d.out.extra);
  return m;
}

/** Per-second series for the evidence field: both kinds and the samples around the migration. */
export function armEvidence(d: ArmData, beforeS = 5, afterS = 30): string {
  const w = windowsOf(d);
  const from = -beforeS;
  const to = Math.min(Math.round((w.alterEnd - w.alterStart) / 1000) + afterS, Math.round((w.runEnd - w.alterStart) / 1000));
  const parts: string[] = [];
  for (const kind of ["rest", "pool"] as Kind[]) {
    if (!d.recs.some((r) => r.kind === kind)) continue;
    parts.push(renderSeries(kind, perSecond(d.recs, kind, w.alterStart, from, to)));
  }
  parts.push(renderSamples(d.samples, w.alterStart, from, to));
  return parts.join("\n\n");
}
