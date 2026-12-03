/**
 * Trial drivers shared by the modules: one looping request observed from
 * outside, and one bounded request with its log cost. A trial starts a fresh
 * PostgREST container, so a loop left by an earlier trial cannot leak into it,
 * and ends by killing that container, which closes its connections and ends
 * any loop running in a backend (RS01 shows that nothing else does).
 */
import { apiBackends, attemptsNow, call, cpuPct, resetAttempts, sleep, snap, walBytes, type Backend, type Snap, type Stack, API_NAME, PG_NAME } from "./rig";
import type { Reply } from "./measure";

/** Seconds to wait after the PostgREST container is gone: stats flush at backend exit, docker flushes the log. */
export const SETTLE_MS = 2500;

export interface LoopOpts {
  path: string;
  method?: "GET" | "POST";
  body?: string;
  /** The client gives up after this long. */
  abortMs: number;
  /** Observe for this long after the client gave up (0 = not at all). */
  tailMs: number;
  sampleMs?: number;
  apiEnv?: Record<string, string>;
  /** Send an unrelated request while the loop runs, to see whether it is served. */
  probePing?: boolean;
  /** Sample container CPU once while the loop runs. */
  cpu?: boolean;
  /** Stop observing the tail early if the loop made this many attempts (disk guard). */
  maxAttempts?: number;
}

export interface Deltas {
  attempts: number;
  rollbacks: number;
  errLines: number;
  logBytes: number;
  /** False when the docker log was rotated between the two reads (the later read is smaller): the two log figures are not valid. */
  logValid: boolean;
  mxid: number;
  walBytes: number;
}

export interface LoopResult {
  reply: Reply;
  /** The counter when the client gave up. */
  attemptsAtAbort: number;
  /** Counter samples in the tail, one per sampleMs. */
  series: number[];
  tailAttempts: number;
  tailMs: number;
  backends: Backend[];
  pingDuring?: Reply;
  pgCpu?: number;
  apiCpu?: number;
  before: Snap;
  after: Snap;
  d: Deltas;
}

export function deltas(before: Snap, after: Snap, wal: number): Deltas {
  return {
    attempts: after.attempts - before.attempts,
    rollbacks: after.rollbacks - before.rollbacks,
    errLines: after.errLines - before.errLines,
    logBytes: after.logBytes - before.logBytes,
    logValid: after.logBytes >= before.logBytes,
    mxid: after.mxid - before.mxid,
    walBytes: wal,
  };
}

/** A log figure for a flat cell, or the reason it is absent. */
export function logCell(d: Deltas, v: number): number | string {
  return d.logValid ? v : "not counted (docker log rotated at its size cap)";
}

/** "2 backends: active, idle in transaction (aborted)" for a flat cell. */
export function backendCell(b: Backend[]): string {
  if (b.length === 0) return "no request backend";
  const states = b.map((x) => x.state).sort();
  return `${b.length} backend${b.length === 1 ? "" : "s"}: ${states.join(", ")}`;
}

/** One request that may loop, the client giving up at abortMs, the tail observed, then everything stopped and counted. */
export async function runLoop(s: Stack, o: LoopOpts): Promise<LoopResult> {
  await s.startApi(o.apiEnv);
  await resetAttempts(s);
  await sleep(500);
  const before = await snap(s);
  const reply = await call(o.path, { method: o.method, body: o.body, timeoutMs: o.abortMs });
  const attemptsAtAbort = await attemptsNow(s);
  const series: number[] = [];
  let pingDuring: Reply | undefined;
  let pgCpu: number | undefined;
  let apiCpu: number | undefined;
  const tailStart = performance.now();
  const every = o.sampleMs ?? 1000;
  while (performance.now() - tailStart < o.tailMs) {
    await sleep(every);
    const a = await attemptsNow(s);
    series.push(a);
    if (series.length === 2 && o.probePing) pingDuring = await call("/rpc/rs_ping", { timeoutMs: 5000 });
    if (series.length === 2 && o.cpu) {
      pgCpu = await cpuPct(PG_NAME);
      apiCpu = await cpuPct(API_NAME);
    }
    if (o.maxAttempts && a - before.attempts > o.maxAttempts) break;
  }
  const observed = performance.now() - tailStart;
  const backends = await apiBackends(s);
  await s.stopApi();
  await sleep(SETTLE_MS);
  const after = await snap(s);
  const wal = await walBytes(s, before.lsn, after.lsn);
  const last = series.length ? (series[series.length - 1] as number) : attemptsAtAbort;
  return {
    reply,
    attemptsAtAbort,
    series,
    tailAttempts: last - attemptsAtAbort,
    tailMs: Math.round(observed),
    backends,
    pingDuring,
    pgCpu,
    apiCpu,
    before,
    after,
    d: deltas(before, after, wal),
  };
}

export interface BoundedResult {
  reply: Reply;
  before: Snap;
  after: Snap;
  d: Deltas;
}

/** One request expected to finish: counters before and after, with the API already running. */
export async function runBounded(s: Stack, path: string, body: string, timeoutMs: number): Promise<BoundedResult> {
  await resetAttempts(s);
  await sleep(300);
  const before = await snap(s);
  const reply = await call(path, { body, timeoutMs });
  await sleep(1500);
  const after = await snap(s);
  const wal = await walBytes(s, before.lsn, after.lsn);
  return { reply, before, after, d: deltas(before, after, wal) };
}
