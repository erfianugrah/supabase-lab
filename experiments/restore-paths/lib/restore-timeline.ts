/**
 * One timeline for a restore: the project status (Management API) and the Data
 * API read (`rest_read`) sampled on the same clock through the whole restore
 * window, then summarised the same way.
 *
 * Why this exists (#232). `statusTimeline` in rp.ts breaks out of its loop at
 * the first ACTIVE_HEALTHY read after the first non-healthy one, so it answers
 * "when did status first come back" and cannot see a later dip. RP08 R27 cycle 2
 * read `RESTORING -> ACTIVE_HEALTHY` within 10 s of the 201 and stopped there
 * while `rest_read` then failed for 385 s. RP10 did not use it at all: it
 * waited a fixed 60 s after the 201 and took the first ACTIVE_HEALTHY, so the
 * 2026-11-18 runs have no status series (RUNLOG). Here nothing stops on a
 * healthy read: sampling runs until both sources have been quiet for a settle
 * period after the last bad sample (`restoreSettled`) or a maximum is reached
 * (`awaitRestoreSettled`), and the result is a series, not the first change.
 *
 * Resolution is the poll interval: status is read every `statusEveryMs`
 * (10 s by default, the cadence rp.ts already uses against api.supabase.com,
 * which answers aggressive polling with a Cloudflare interstitial), `rest_read`
 * every `probeEveryMs` (1 s). A non-healthy run is counted from its first bad
 * sample to the next good one, so a figure carries up to one poll interval of
 * error either way. A host sleep inside the window shows as a gap in the
 * series; the runner stamps `host_suspended_s` on the result when one occurred.
 */
import { mgmt } from "../../../harness/src/mgmt";
import type { Probe } from "../../../harness/src/sampler";
import type { Ctx } from "../../../harness/src/types";

export const HEALTHY = "ACTIVE_HEALTHY";
export const STATUS_EVERY_MS = 10_000;
export const PROBE_EVERY_MS = 1000;
/** Quiet time, after the last bad sample of either source, before the window is called over. */
export const SETTLE_MS = 60_000;

export type Source = "status" | "rest_read";

export interface TimelineSample {
  /** Date.now() when the call started. */
  atMs: number;
  source: Source;
  /** status: the project status as read; rest_read: "up", or the failure text. */
  state: string;
  /** status: anything but ACTIVE_HEALTHY; rest_read: not a 200 with the row. */
  bad: boolean;
}

export const statusSample = (atMs: number, status: string): TimelineSample => ({ atMs, source: "status", state: status, bad: status !== HEALTHY });
export const readSample = (atMs: number, ok: boolean, error?: string): TimelineSample => ({
  atMs,
  source: "rest_read",
  state: ok ? "up" : (error ?? "down").slice(0, 80),
  bad: !ok,
});

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const rel = (atMs: number, originMs: number) => Math.round((atMs - originMs) / 1000);
const chrono = (xs: TimelineSample[]) => [...xs].sort((a, b) => a.atMs - b.atMs);

export interface SeriesSummary {
  samples: number;
  /** Seconds from the origin to the first bad sample, or "never". */
  firstBadS: number | "never";
  lastBadS: number | "never";
  /** First good sample after the first bad one. */
  backGoodS: number | "never";
  /** Sum over runs of bad samples: first bad sample to the next good one (the last sample if the run is still open). */
  badTotalS: number;
  /** Consecutive-distinct states in order: the statuses seen, healthy ones included. */
  seen: string[];
  /** Distinct states of the bad samples, first-seen order. */
  modes: string[];
}

/** Summarise one source of a timeline; seconds are from `originMs` (the accepted restore request). */
export function summariseSeries(all: TimelineSample[], source: Source, originMs: number): SeriesSummary {
  const xs = chrono(all.filter((x) => x.source === source));
  let firstBad: number | "never" = "never";
  let lastBad: number | "never" = "never";
  let back: number | "never" = "never";
  let totalMs = 0;
  let runStart: number | null = null;
  const seen: string[] = [];
  const modes: string[] = [];
  for (const x of xs) {
    if (seen[seen.length - 1] !== x.state) seen.push(x.state);
    if (x.bad) {
      if (firstBad === "never") firstBad = rel(x.atMs, originMs);
      lastBad = rel(x.atMs, originMs);
      if (!modes.includes(x.state)) modes.push(x.state);
      if (runStart === null) runStart = x.atMs;
    } else {
      if (runStart !== null) {
        totalMs += x.atMs - runStart;
        runStart = null;
        if (back === "never") back = rel(x.atMs, originMs);
      }
    }
  }
  if (runStart !== null && xs.length) totalMs += xs[xs.length - 1]!.atMs - runStart;
  return { samples: xs.length, firstBadS: firstBad, lastBadS: lastBad, backGoodS: back, badTotalS: Math.round(totalMs / 1000), seen, modes };
}

/**
 * Both sources on one clock: one line per change of the (status, rest_read)
 * pair, `t+<s>s status=<status> rest_read=<up|down>`. Samples inside the same
 * rounded second are applied together, so two loops that started a few ms
 * apart do not print a half-known first line. `-` is a source with no sample yet.
 */
export function mergedTransitions(all: TimelineSample[], originMs: number): string[] {
  const xs = chrono(all);
  const lines: string[] = [];
  let status = "-";
  let rest = "-";
  let prev = "";
  for (let i = 0; i < xs.length; i++) {
    const x = xs[i]!;
    if (x.source === "status") status = x.state;
    else rest = x.bad ? "down" : "up";
    const next = xs[i + 1];
    if (next && rel(next.atMs, originMs) === rel(x.atMs, originMs)) continue;
    const line = `status=${status} rest_read=${rest}`;
    if (line !== prev) {
      lines.push(`t+${rel(x.atMs, originMs)}s ${line}`);
      prev = line;
    }
  }
  return lines;
}

/**
 * Is the restore window over? True once some sample at or after `originMs` was
 * bad (a restore that was never observed has not settled: a null result is
 * earned by waiting, not assumed), the last bad sample of either source is at
 * least `settleMs` old, and both sources have a good sample after it (a status
 * that stopped being read cannot be called recovered).
 */
export function restoreSettled(all: TimelineSample[], o: { originMs: number; nowMs: number; settleMs: number }): boolean {
  let lastBad = -Infinity;
  for (const x of all) if (x.bad && x.atMs >= o.originMs && x.atMs > lastBad) lastBad = x.atMs;
  if (lastBad === -Infinity) return false;
  if (o.nowMs - lastBad < o.settleMs) return false;
  const goodAfter = (s: Source) => all.some((x) => x.source === s && !x.bad && x.atMs > lastBad);
  return goodAfter("status") && goodAfter("rest_read");
}

const capped = (xs: string[], sep: string, n: number) => xs.join(sep).slice(0, n);

/** Scalar report columns for one restore window (`measurements` carries no series). */
export function timelineMeasurements(
  all: TimelineSample[],
  originMs: number,
  o: { statusPollS: number; statusUnread: number },
): Record<string, number | string> {
  const s = summariseSeries(all, "status", originMs);
  const r = summariseSeries(all, "rest_read", originMs);
  const lastStatus = chrono(all.filter((x) => x.source === "status")).pop();
  return {
    status_poll_s: o.statusPollS,
    status_polls: s.samples,
    status_unread: o.statusUnread,
    status_first_nonhealthy_s: s.firstBadS,
    status_last_nonhealthy_s: s.lastBadS,
    status_nonhealthy_s: s.badTotalS,
    status_back_healthy_s: s.backGoodS,
    statuses_seen: capped(s.seen, " -> ", 300),
    status_final: lastStatus?.state ?? "none",
    rest_read_polls: r.samples,
    rest_read_first_fail_s: r.firstBadS,
    rest_read_last_fail_s: r.lastBadS,
    rest_read_failed_s: r.badTotalS,
    rest_read_modes: r.modes.length ? capped(r.modes, " | ", 300) : "none",
    timeline: capped(mergedTransitions(all, originMs), " | ", 400),
  };
}

/** The project status string, or null when it could not be read (throttled, non-200, a throw). */
export async function readProjectStatus(ctx: Ctx, ref: string): Promise<string | null> {
  const p = await mgmt(ctx, "GET", `/projects/${ref}`, undefined, 15_000).catch(() => undefined);
  if (!p || p.throttled || p.status !== 200) return null;
  return String((p.json as { status?: string } | undefined)?.status ?? "?");
}

export interface TimelineRecorder {
  /** Live array, in completion order; `stop()` returns it sorted. */
  readonly samples: TimelineSample[];
  unreadStatus(): number;
  stop(): Promise<TimelineSample[]>;
}

/**
 * Sample the project status and a Data API probe on one clock until `stop()`.
 * An unreadable status (null) is counted, not recorded: it says nothing about
 * the project, and recording it as non-healthy would invent an outage. A probe
 * that throws is a failed sample carrying the error text.
 */
export function recordTimeline(o: {
  readStatus: () => Promise<string | null>;
  readProbe: Probe;
  statusEveryMs?: number;
  probeEveryMs?: number;
}): TimelineRecorder {
  const samples: TimelineSample[] = [];
  let running = true;
  let unread = 0;
  // Sleep in slices so stop() does not wait out a 10 s status interval.
  const nap = async (ms: number) => {
    for (let left = ms; left > 0 && running; left -= 200) await sleep(Math.min(200, left));
  };
  const loop = async (everyMs: number, once: () => Promise<void>) => {
    while (running) {
      await once();
      await nap(everyMs);
    }
  };
  const statusLoop = loop(o.statusEveryMs ?? STATUS_EVERY_MS, async () => {
    const atMs = Date.now();
    const st = await o.readStatus().catch(() => null);
    if (st === null) unread += 1;
    else samples.push(statusSample(atMs, st));
  });
  const probeLoop = loop(o.probeEveryMs ?? PROBE_EVERY_MS, async () => {
    const atMs = Date.now();
    try {
      const r = await o.readProbe.run();
      samples.push(readSample(atMs, r.ok, r.error));
    } catch (e) {
      samples.push(readSample(atMs, false, e instanceof Error ? e.message : String(e)));
    }
  });
  return {
    samples,
    unreadStatus: () => unread,
    async stop() {
      running = false;
      await Promise.all([statusLoop, probeLoop]);
      return chrono(samples);
    },
  };
}

/**
 * Wait, polling `restoreSettled` once a second, until the window is over or
 * `maxMs` has passed since `originMs`. "max_wait" means the window never
 * settled: no outage was seen, or one was still going (the series says which).
 */
export async function awaitRestoreSettled(
  rec: { samples: TimelineSample[] },
  o: { originMs: number; settleMs: number; maxMs: number; pollMs?: number; now?: () => number; sleep?: (ms: number) => Promise<void> },
): Promise<"settled" | "max_wait"> {
  const now = o.now ?? Date.now;
  const nap = o.sleep ?? sleep;
  const pollMs = o.pollMs ?? 1000;
  while (now() - o.originMs < o.maxMs) {
    if (restoreSettled(rec.samples, { originMs: o.originMs, nowMs: now(), settleMs: o.settleMs })) return "settled";
    await nap(pollMs);
  }
  return restoreSettled(rec.samples, { originMs: o.originMs, nowMs: now(), settleMs: o.settleMs }) ? "settled" : "max_wait";
}
