/**
 * Pure helpers for EB01d (response header facts, runtime probe) and EB04
 * (cold start versus warm). No network.
 */
import { pct } from "./load.js";

/** Headers every HTTP response may carry: not "non-standard", names only are of no interest. */
const STANDARD = new Set([
  "accept-ranges", "access-control-allow-origin", "access-control-allow-headers", "access-control-allow-methods",
  "access-control-expose-headers", "age", "alt-svc", "cache-control", "connection", "content-encoding", "content-length",
  "content-type", "date", "etag", "expires", "keep-alive", "last-modified", "strict-transport-security", "transfer-encoding",
  "vary", "via",
]);
/** Names whose value is per request or secret-like: the name is recorded, the value only as presence. */
const PRESENCE_ONLY = /(^|-)(id|ids|token|key|cookie|auth|authorization|ray|trace|signature)(-|$)|set-cookie|execution/;

export interface HeaderFacts {
  /** Sorted, comma-joined names of every response header. */
  names: string;
  /** Names that are neither in the standard list nor presence-only, with values (80 chars max). */
  values: Record<string, string>;
  /** Presence-only headers (names of non-standard headers whose value is not stored). */
  presenceOnly: string[];
}

/** Names plus selected values of one response's headers; never stores ids, tokens or keys. */
export function headerFacts(h: Headers): HeaderFacts {
  const names = [...h.keys()].map((k) => k.toLowerCase()).sort();
  const values: Record<string, string> = {};
  const presenceOnly: string[] = [];
  for (const n of names) {
    if (STANDARD.has(n)) continue;
    if (PRESENCE_ONLY.test(n)) presenceOnly.push(n);
    else values[n] = (h.get(n) ?? "").slice(0, 80);
  }
  return { names: names.join(","), values, presenceOnly };
}

export interface ProbeBody {
  wid: string;
  ageMs: number;
  denoVersion: string;
  tsVersion: string;
  envNames: string;
}

/** Parse the eb-probe body; null when it is not that function's JSON. */
export function parseProbe(text: string): ProbeBody | null {
  try {
    const j = JSON.parse(text) as { wid?: unknown; age_ms?: unknown; runtime?: { deno?: unknown; typescript?: unknown }; env_names?: unknown };
    if (typeof j.wid !== "string" || typeof j.age_ms !== "number") return null;
    return {
      wid: j.wid,
      ageMs: j.age_ms,
      denoVersion: String(j.runtime?.deno ?? ""),
      tsVersion: String(j.runtime?.typescript ?? ""),
      envNames: Array.isArray(j.env_names) ? j.env_names.join(",") : "",
    };
  } catch {
    return null;
  }
}

export interface ColdSample {
  status: number;
  ms: number;
  wid: string;
  ageMs: number;
}

export interface ColdSummary {
  n: number;
  ok: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  /** Answers whose worker id had not been seen in any earlier answer of this module. */
  newWorker: number;
  /** Answers whose worker was younger than `freshMs` when the request arrived. */
  fresh: number;
}

/**
 * Latency percentiles over the 200 answers, and how many of them ran on a
 * worker first seen in this module (`seen` is updated) or younger than freshMs.
 * Percentiles are nearest-rank on the sorted sample: with n = 30 the p99 is
 * the maximum.
 */
export function summariseCold(samples: ColdSample[], seen: Set<string>, freshMs: number): ColdSummary {
  const ok = samples.filter((s) => s.status === 200);
  const ms = ok.map((s) => s.ms);
  let newWorker = 0;
  let fresh = 0;
  for (const s of ok) {
    if (s.wid && !seen.has(s.wid)) newWorker++;
    if (s.wid) seen.add(s.wid);
    if (s.ageMs >= 0 && s.ageMs < freshMs) fresh++;
  }
  return { n: samples.length, ok: ok.length, p50: pct(ms, 0.5), p95: pct(ms, 0.95), p99: pct(ms, 0.99), max: ms.length ? Math.max(...ms) : -1, newWorker, fresh };
}

export const share = (k: number, n: number): string => (n ? `${((100 * k) / n).toFixed(1)}` : "n/a");
