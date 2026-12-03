/**
 * Pure helpers: counting, summarising, classifying. No Docker, no network, so
 * they are unit-tested (measure.test.ts) and the modules stay about the probe.
 */

/** Number of non-overlapping occurrences of `needle` in `hay`. */
export function countOccurrences(hay: string, needle: string): number {
  if (!needle) return 0;
  let n = 0;
  let i = hay.indexOf(needle);
  while (i !== -1) {
    n++;
    i = hay.indexOf(needle, i + needle.length);
  }
  return n;
}

export function median(xs: number[]): number {
  if (xs.length === 0) return Number.NaN;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? (s[m] as number) : ((s[m - 1] as number) + (s[m] as number)) / 2;
}

/** "min-max" for a flat measurement cell, or the single value when all agree. */
export function range(xs: number[], digits = 0): string {
  if (xs.length === 0) return "(none)";
  const f = (x: number) => (digits ? x.toFixed(digits) : String(Math.round(x)));
  const lo = Math.min(...xs);
  const hi = Math.max(...xs);
  return lo === hi ? f(lo) : `${f(lo)}-${f(hi)}`;
}

/** Whole-number rate per second; null when the window is empty. */
export function perSecond(count: number, ms: number): number | null {
  return ms > 0 ? Math.round((count * 1000) / ms) : null;
}

/** Quantity per item to `digits` decimals (default 1); null when there are no items. */
export function perItem(bytes: number, items: number, digits = 1): number | null {
  const f = 10 ** digits;
  return items > 0 ? Math.round((bytes / items) * f) / f : null;
}

/**
 * Did a counter keep growing? True when the last sample exceeds the first by
 * at least `minGrowth`. A series that is flat from the start is "stopped".
 */
export function stillGrowing(series: number[], minGrowth = 1): boolean {
  if (series.length < 2) return false;
  return (series[series.length - 1] as number) - (series[0] as number) >= minGrowth;
}

/**
 * The index of the first sample after which the counter never changes again,
 * or -1 when it is still changing at the last sample. Used to say when a loop
 * stopped ("flat from sample N on"), not merely that the tail was flat.
 */
export function flatFrom(series: number[]): number {
  if (series.length < 2) return -1;
  const last = series[series.length - 1] as number;
  let i = series.length - 1;
  while (i > 0 && series[i - 1] === last) i--;
  return i === series.length - 1 ? -1 : i;
}

export interface Reply {
  /** `response` (HTTP answer), `client_timeout` (the client gave up) or `error` (transport). */
  kind: "response" | "client_timeout" | "error";
  status?: number;
  body?: string;
  ms: number;
}

/** The `code` member of a PostgREST error body, or "" when it is not JSON or has none. */
export function bodyCode(body: string | undefined): string {
  if (!body) return "";
  try {
    const j = JSON.parse(body) as { code?: unknown };
    return typeof j.code === "string" ? j.code : "";
  } catch {
    return "";
  }
}

/** One flat cell for a reply: "HTTP 500 code 40001 after 12 ms" or "client timeout after 5001 ms". */
export function replyCell(r: Reply): string {
  if (r.kind === "client_timeout") return `client timeout after ${Math.round(r.ms)} ms`;
  if (r.kind === "error") return `transport error after ${Math.round(r.ms)} ms`;
  const code = bodyCode(r.body);
  return `HTTP ${r.status}${code ? ` code ${code}` : ""} after ${Math.round(r.ms)} ms`;
}

/** Deviations list to a pass/fail detail line. */
export function verdict(deviations: string[], ok: string): { status: "pass" | "fail"; detail: string } {
  return deviations.length
    ? { status: "fail", detail: `deviations from the source-derived expectation: ${deviations.join("; ")}` }
    : { status: "pass", detail: ok };
}

/** The pg_settings boot values the modules quote as "stock defaults". */
export const STOCK_LOG_SETTINGS = ["log_line_prefix", "log_statement", "log_min_messages", "log_min_error_statement", "log_error_verbosity"] as const;

/** Versions named `hasql-transaction-<version>` in a binary's text, in order of first appearance. */
export function hasqlTransactionVersions(text: string): string[] {
  const found: string[] = [];
  for (const m of text.matchAll(/hasql-transaction-(\d+(?:\.\d+)+)/g)) {
    const v = m[1] as string;
    if (!found.includes(v)) found.push(v);
  }
  return found;
}
