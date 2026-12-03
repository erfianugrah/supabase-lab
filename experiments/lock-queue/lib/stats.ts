/**
 * Pure aggregation for lock-queue: per-request records in, phase summaries,
 * per-second rows and recovery figures out. No I/O, so everything here is
 * unit-tested (stats.test.ts) and the modules only choose the windows.
 *
 * Times are milliseconds since the run's t0. A request is "sent" when the
 * generator fired it (arrival time of an open-loop schedule) and "ended" when
 * its answer, error or client timeout was recorded. Latency is end - sent, so
 * a wait for a free client connection counts: that is what a caller of the
 * service sees.
 */

export type Kind = "rest" | "pool";

export interface Rec {
  kind: Kind;
  sent: number;
  end: number;
  ok: boolean;
  /** "200", "503 PGRST003", "pg 57014", "timeout", "unfinished", ... */
  status: string;
}

export const lat = (r: Rec): number => r.end - r.sent;

/** Nearest-rank percentile of an ascending array; NaN for an empty one. */
export function pct(sortedAsc: number[], p: number): number {
  if (!sortedAsc.length) return Number.NaN;
  const rank = Math.ceil((p / 100) * sortedAsc.length);
  return sortedAsc[Math.min(sortedAsc.length - 1, Math.max(0, rank - 1))]!;
}

/** Requests of one kind SENT in [from, to). */
export function sentIn(recs: Rec[], kind: Kind, from: number, to: number): Rec[] {
  return recs.filter((r) => r.kind === kind && r.sent >= from && r.sent < to);
}

/** "200:120 503 PGRST003:15", most frequent first, ties by text. */
export function statusCounts(rs: Rec[]): string {
  const m = new Map<string, number>();
  for (const r of rs) m.set(r.status, (m.get(r.status) ?? 0) + 1);
  return (
    [...m.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([k, v]) => `${k}:${v}`)
      .join(" ") || "(none)"
  );
}

export interface Summary {
  n: number;
  ok: number;
  p50: number;
  p95: number;
  max: number;
  statuses: string;
}

export function summarize(rs: Rec[]): Summary {
  const l = rs.map(lat).sort((a, b) => a - b);
  return {
    n: rs.length,
    ok: rs.filter((r) => r.ok).length,
    p50: pct(l, 50),
    p95: pct(l, 95),
    max: l.length ? l[l.length - 1]! : Number.NaN,
    statuses: statusCounts(rs),
  };
}

/** Whole milliseconds for a cell; "n/a" for NaN. */
export const ms = (v: number): number | string => (Number.isFinite(v) ? Math.round(v) : "n/a");

/** One decimal, in seconds, from milliseconds. */
export const sec = (v: number): number | string => (Number.isFinite(v) ? Math.round(v / 100) / 10 : "n/a");

/** Latency floor of "slow", ms. The control arms (no lock) of the first run on this host had worst requests of 1010, 701 and 644 ms at host load 15 to 40. */
export const SLOW_FLOOR_MS = 1500;

/**
 * A request is "slow" above this: 3x the baseline p95, at least the baseline
 * p95 + 100 ms, and at least SLOW_FLOOR_MS. The first run of LQ02 to LQ04
 * used 3x / +100 ms only; on a busy host a quiet baseline of a few ms made
 * 100 ms "slow" and the control arms were reported as not recovered.
 */
export function slowThreshold(baseP95: number): number {
  const b = Number.isFinite(baseP95) ? baseP95 : 0;
  return Math.max(3 * b, b + 100, SLOW_FLOOR_MS);
}

export interface Recovery {
  /** Requests of this kind sent at or after tEnd that were errors or slow. */
  badSentAfter: number;
  /** Send time of the last such request minus tEnd, seconds; 0 when none. */
  lastBadSentS: number;
  /** End time of the last bad request that ended after tEnd, minus tEnd, seconds; 0 when none. */
  lastBadEndS: number;
  /** Bad requests sent in the final tailMs of the run: the run ended before recovery. */
  badInTail: number;
  /** Requests sent at or after tEnd that failed (any latency). */
  errSentAfter: number;
  /** Send time of the last such failed request minus tEnd, seconds; 0 when none. */
  lastErrSentS: number;
  /** Failed requests sent in the final tailMs of the run. */
  errInTail: number;
}

/**
 * How long after the migration ended (tEnd) the kind kept answering badly.
 * `bad` is an error or a latency above thr. lastBadSentS is the clean
 * measure: a request sent after tEnd that is still slow or failed means the
 * stack had not recovered when it was sent. The err* fields count failures
 * only, so they do not depend on any latency threshold.
 */
export function recovery(recs: Rec[], kind: Kind, tEnd: number, thr: number, runEnd: number, tailMs = 10_000): Recovery {
  const bad = (r: Rec) => !r.ok || lat(r) > thr;
  const all = recs.filter((r) => r.kind === kind);
  const mine = all.filter(bad);
  const after = mine.filter((r) => r.sent >= tEnd);
  const lastSent = after.length ? Math.max(...after.map((r) => r.sent)) : tEnd;
  const ended = mine.filter((r) => r.end > tEnd);
  const lastEnd = ended.length ? Math.max(...ended.map((r) => r.end)) : tEnd;
  const errs = all.filter((r) => !r.ok && r.sent >= tEnd);
  const lastErr = errs.length ? Math.max(...errs.map((r) => r.sent)) : tEnd;
  const r1 = (ms_: number) => Math.round((ms_ / 1000) * 10) / 10;
  return {
    badSentAfter: after.length,
    lastBadSentS: r1(lastSent - tEnd),
    lastBadEndS: r1(lastEnd - tEnd),
    badInTail: mine.filter((r) => r.sent >= runEnd - tailMs).length,
    errSentAfter: errs.length,
    lastErrSentS: r1(lastErr - tEnd),
    errInTail: all.filter((r) => !r.ok && r.sent >= runEnd - tailMs).length,
  };
}

export interface SecRow {
  /** Second offset from `origin` (can be negative). */
  s: number;
  sent: number;
  /** Requests that ENDED in this second as ok / not ok. */
  okEnd: number;
  errEnd: number;
  /** p95 latency of the requests SENT in this second (NaN when none). */
  p95: number;
}

/** One row per second from origin+fromS to origin+toS (exclusive). */
export function perSecond(recs: Rec[], kind: Kind, origin: number, fromS: number, toS: number): SecRow[] {
  const rows: SecRow[] = [];
  const mine = recs.filter((r) => r.kind === kind);
  for (let s = fromS; s < toS; s++) {
    const a = origin + s * 1000;
    const b = a + 1000;
    const sent = mine.filter((r) => r.sent >= a && r.sent < b);
    const ended = mine.filter((r) => r.end >= a && r.end < b);
    rows.push({
      s,
      sent: sent.length,
      okEnd: ended.filter((r) => r.ok).length,
      errEnd: ended.filter((r) => !r.ok).length,
      p95: pct(sent.map(lat).sort((x, y) => x - y), 95),
    });
  }
  return rows;
}

/** Compact "t: sent/ok/err/p95" lines for an evidence field. */
export function renderSeries(label: string, rows: SecRow[]): string {
  const head = `${label} (s from the migration start: sent / ended ok / ended not ok / p95 ms of those sent)`;
  return [head, ...rows.map((r) => `${String(r.s).padStart(4)}: ${r.sent} / ${r.okEnd} / ${r.errEnd} / ${Number.isFinite(r.p95) ? Math.round(r.p95) : "-"}`)].join("\n");
}

/** Largest value of a numeric field across samples; 0 when there are none. */
export function maxOf<T>(xs: T[], f: (x: T) => number | undefined): number {
  let m = 0;
  for (const x of xs) {
    const v = f(x);
    if (v !== undefined && Number.isFinite(v) && v > m) m = v;
  }
  return m;
}

/** "a / b / c" for a per-repetition cell. */
export const triple = (xs: (number | string)[]): string => xs.join(" / ");
