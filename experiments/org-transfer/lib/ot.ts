/**
 * Pure helpers for org-transfer: summarising probe samples into outage
 * windows, and diffing two project fingerprints taken either side of a
 * transfer. Kept free of I/O so they are unit tested (ot.test.ts); the module
 * in tests/ does the calls.
 */
import { createHash } from "node:crypto";

export interface Sample {
  /** Epoch ms when the probe was sent. */
  t: number;
  ok: boolean;
  /** Short reason for a failure (HTTP status or error text). */
  why?: string;
}

export interface OutageSummary {
  samples: number;
  failures: number;
  /** Longest run of consecutive failures, ms from its first failed send to the next successful send (or the last sample). */
  longestOutageMs: number;
  /** Failures inside [fromMs, toMs] (the transfer call window plus a margin), counted separately. */
  failuresInWindow: number;
  /** Distinct failure reasons, most frequent first, at most five. */
  reasons: string[];
}

export function summarise(samples: Sample[], fromMs = -Infinity, toMs = Infinity): OutageSummary {
  const s = [...samples].sort((a, b) => a.t - b.t);
  let failures = 0;
  let inWindow = 0;
  let longest = 0;
  let runStart: number | null = null;
  const reasons = new Map<string, number>();
  for (const x of s) {
    if (!x.ok) {
      failures++;
      if (x.t >= fromMs && x.t <= toMs) inWindow++;
      const r = x.why ?? "?";
      reasons.set(r, (reasons.get(r) ?? 0) + 1);
      if (runStart === null) runStart = x.t;
    } else if (runStart !== null) {
      longest = Math.max(longest, x.t - runStart);
      runStart = null;
    }
  }
  if (runStart !== null && s.length) longest = Math.max(longest, (s[s.length - 1]?.t ?? runStart) - runStart);
  return {
    samples: s.length,
    failures,
    longestOutageMs: longest,
    failuresInWindow: inWindow,
    reasons: [...reasons.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([r, n]) => `${r} x${n}`),
  };
}

export type Fingerprint = Record<string, string>;

/**
 * Keys whose value differs between two fingerprints, plus keys present on
 * only one side. `expect` lists keys that are supposed to change (the org);
 * they are reported separately so "only the org moved" is one comparison.
 */
export function diff(
  before: Fingerprint,
  after: Fingerprint,
  expect: string[] = [],
): { changed: string[]; expectedChanged: string[]; missing: string[] } {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  const changed: string[] = [];
  const expectedChanged: string[] = [];
  const missing: string[] = [];
  for (const k of [...keys].sort()) {
    if (!(k in before) || !(k in after)) {
      missing.push(k);
      continue;
    }
    if (before[k] !== after[k]) (expect.includes(k) ? expectedChanged : changed).push(k);
  }
  return { changed, expectedChanged, missing };
}

/** Short stable digest of a secret-bearing value, so fingerprints never carry keys or hostnames verbatim. */
export function digest(v: string): string {
  if (!v) return "";
  return createHash("sha256").update(v).digest("hex").slice(0, 12);
}
