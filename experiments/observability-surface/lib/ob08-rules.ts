/**
 * OB08: the two error-rate rules as pure functions, so the module can say which
 * rule a measured window crosses and the unit test can pin the thresholds.
 *
 * Detection check (docs/guides/observability/detecting, "Measure API and Auth
 * server errors", read 2026-10-23): per source, last complete UTC hour against
 * the preceding complete hour. Finding when server errors >= 20, rate >= 1%
 * and rate >= 2x the preceding rate (preceding rate 0: count and 1% only).
 * Both windows need >= 100 responses, and a window with no valid status is
 * unable to assess.
 *
 * Health Check Advisors (OB02, measured 2026-10-10): at least 5 failing 5xx
 * requests in each of two consecutive clock-aligned five-minute buckets.
 */

export interface HourCounts {
  events: number;
  responses: number;
  server_errors: number;
  access_failures: number;
  unknown_status: number;
}

export type Outcome = "finding" | "clear" | "unable to assess";

export interface Verdict {
  outcome: Outcome;
  /** which condition decided it, e.g. "count 10 < 20" */
  reason: string;
  rate: number;
  prevRate: number;
}

export const DETECT = { minErrors: 20, minRatePct: 1, ratio: 2, minResponses: 100 } as const;

const pct = (n: number, d: number) => (d > 0 ? (100 * n) / d : 0);

export function detectionVerdict(cur: HourCounts | undefined, prev: HourCounts | undefined): Verdict {
  const rate = cur ? pct(cur.server_errors, cur.responses) : 0;
  const prevRate = prev ? pct(prev.server_errors, prev.responses) : 0;
  const v = (outcome: Outcome, reason: string): Verdict => ({ outcome, reason, rate, prevRate });
  if (!cur) return v("unable to assess", "no source row in current hour");
  if (!prev) return v("unable to assess", "no source row in preceding hour");
  if (cur.responses === 0) return v("unable to assess", "no valid status in current hour");
  if (prev.responses === 0) return v("unable to assess", "no valid status in preceding hour");
  if (cur.responses < DETECT.minResponses) return v("unable to assess", `current responses ${cur.responses} < ${DETECT.minResponses}`);
  if (prev.responses < DETECT.minResponses) return v("unable to assess", `preceding responses ${prev.responses} < ${DETECT.minResponses}`);
  if (cur.server_errors < DETECT.minErrors) return v("clear", `count ${cur.server_errors} < ${DETECT.minErrors}`);
  if (rate < DETECT.minRatePct) return v("clear", `rate ${rate.toFixed(2)}% < ${DETECT.minRatePct}%`);
  if (prevRate > 0 && rate < DETECT.ratio * prevRate) return v("clear", `rate ${rate.toFixed(2)}% < ${DETECT.ratio}x preceding ${prevRate.toFixed(2)}%`);
  return v("finding", `count ${cur.server_errors}, rate ${rate.toFixed(2)}%, preceding ${prevRate.toFixed(2)}%`);
}

export const BUCKET_MS = 300_000;

/** Failing-request count per clock-aligned five-minute bucket, keyed by bucket start (ms). */
export function bucketCounts(failTimesMs: number[]): Map<number, number> {
  const m = new Map<number, number>();
  for (const t of failTimesMs) {
    const b = Math.floor(t / BUCKET_MS) * BUCKET_MS;
    m.set(b, (m.get(b) ?? 0) + 1);
  }
  return m;
}

/** OB02's measured advisor rule: >= 5 failing in each of two consecutive buckets. Returns the second bucket's start, or -1. */
export function advisorPredicts(failTimesMs: number[], perBucket = 5): number {
  const m = bucketCounts(failTimesMs);
  const keys = [...m.keys()].sort((a, b) => a - b);
  for (const k of keys) {
    if ((m.get(k) ?? 0) >= perBucket && (m.get(k + BUCKET_MS) ?? 0) >= perBucket) return k + BUCKET_MS;
  }
  return -1;
}
