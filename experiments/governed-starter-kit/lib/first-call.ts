/**
 * Pure helpers for K10 (first call after a fanout-api deploy): read a value
 * out of a `toString(log_attributes)` string from the logs endpoint, and put
 * log rows into the time windows of the calls the module made, so each
 * fanout-api call is reported next to the upstream-mock requests and the
 * Boot rows that happened while it ran.
 */

export interface RawLogRow {
  timestamp?: string;
  source?: string;
  event_message?: string;
  attrs?: string;
}

export interface LogRow {
  /** epoch ms */
  t: number;
  source: string;
  /** "fanout" | "mock" | "" (another function or not attributable) */
  fn: "fanout" | "mock" | "";
  eventType: string;
  status: string;
  execMs: number | null;
  /** Boot time in ms when the message carries one ("booted (time: 41ms)"). */
  bootMs: number | null;
  msg: string;
}

/**
 * One key out of a ClickHouse Map rendered by toString(): `{'a':'1','b.c':'x'}`.
 * Also accepts double quotes. Returns '' for an absent key, like the endpoint
 * does for `log_attributes['missing']`.
 */
export function mapAttr(raw: string | undefined, key: string): string {
  if (!raw) return "";
  const esc = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = raw.match(new RegExp(`['"]${esc}['"]\\s*:\\s*(?:'((?:[^'\\\\]|\\\\.)*)'|"((?:[^"\\\\]|\\\\.)*)"|([^,}]*))`));
  if (!m) return "";
  return (m[1] ?? m[2] ?? m[3] ?? "").trim();
}

/** Logs-endpoint timestamp (ISO, UTC, with or without a zone, microseconds allowed) -> epoch ms. */
export function tsMs(ts: string | undefined): number {
  if (!ts) return NaN;
  let s = ts.trim().replace(" ", "T");
  if (!/[zZ]|[+-]\d\d:?\d\d$/.test(s)) s += "Z";
  // Date.parse handles at most milliseconds.
  s = s.replace(/(\.\d{3})\d+/, "$1");
  return Date.parse(s);
}

/**
 * Normalise one row. `fnIds` maps function id -> "fanout" | "mock"; rows
 * without a known id are attributed by the function's slug in the message or
 * attributes (function_edge_logs carries the request URL).
 */
export function normalise(r: RawLogRow, fnIds: Record<string, "fanout" | "mock">): LogRow {
  const attrs = r.attrs ?? "";
  const msg = r.event_message ?? "";
  const id = mapAttr(attrs, "function_id");
  let fn: LogRow["fn"] = fnIds[id] ?? "";
  if (!fn) {
    const hay = `${msg} ${attrs}`;
    if (hay.includes("upstream-mock")) fn = "mock";
    else if (hay.includes("fanout-api")) fn = "fanout";
  }
  const execRaw = mapAttr(attrs, "execution_time_ms");
  const exec = execRaw === "" ? NaN : Number(execRaw);
  const boot = msg.match(/booted \(time:\s*(\d+(?:\.\d+)?)\s*ms\)/i);
  return {
    t: tsMs(r.timestamp),
    source: r.source ?? "",
    fn,
    eventType: mapAttr(attrs, "event_type"),
    status: mapAttr(attrs, "response.status_code") || mapAttr(attrs, "status_code"),
    execMs: Number.isFinite(exec) ? exec : null,
    bootMs: boot ? Number(boot[1]) : null,
    msg: msg.slice(0, 160),
  };
}

export interface Window {
  label: string;
  start: number;
  end: number;
}

/** Rows whose timestamp falls in [start - before, end + after], sorted by time. */
export function inWindow(rows: LogRow[], w: Window, before = 1_000, after = 2_000): LogRow[] {
  return rows.filter((r) => r.t >= w.start - before && r.t <= w.end + after).sort((a, b) => a.t - b.t);
}

/**
 * Each row to at most one window: the one containing it, else the nearest one
 * whose padded range holds it. Back-to-back calls (first, then second) have
 * overlapping padded ranges, so a plain filter would count a row twice.
 */
export function assign(rows: LogRow[], windows: Window[], before = 1_000, after = 2_000): Map<string, LogRow[]> {
  const out = new Map<string, LogRow[]>(windows.map((w) => [w.label, []]));
  for (const r of rows) {
    let best: Window | undefined;
    let bestD = Infinity;
    for (const w of windows) {
      if (r.t < w.start - before || r.t > w.end + after) continue;
      const d = r.t < w.start ? w.start - r.t : r.t > w.end ? r.t - w.end : 0;
      if (d < bestD) {
        bestD = d;
        best = w;
      }
    }
    if (best) out.get(best.label)!.push(r);
  }
  for (const xs of out.values()) xs.sort((a, b) => a.t - b.t);
  return out;
}

export interface WindowSummary {
  mock_edge_rows: number;
  mock_edge_status: string;
  mock_exec_ms: string;
  fanout_edge_rows: number;
  fanout_edge_status: string;
  fanout_exec_ms: string;
  mock_boots: number;
  mock_boot_ms: string;
  fanout_boots: number;
  fanout_boot_ms: string;
}

const join = (xs: (string | number | null)[]) => xs.filter((x) => x !== null && x !== "").join(",");

/** Counts and value lists for one call window (strings, so they land in a report column as-is). */
export function summarise(rows: LogRow[]): WindowSummary {
  const edge = (fn: "mock" | "fanout") => rows.filter((r) => r.source === "function_edge_logs" && r.fn === fn);
  const boots = (fn: "mock" | "fanout") => rows.filter((r) => r.source === "function_logs" && r.fn === fn && (r.eventType.toLowerCase() === "boot" || r.bootMs !== null));
  const me = edge("mock");
  const fe = edge("fanout");
  const mb = boots("mock");
  const fb = boots("fanout");
  return {
    mock_edge_rows: me.length,
    mock_edge_status: join(me.map((r) => r.status)),
    mock_exec_ms: join(me.map((r) => r.execMs)),
    fanout_edge_rows: fe.length,
    fanout_edge_status: join(fe.map((r) => r.status)),
    fanout_exec_ms: join(fe.map((r) => r.execMs)),
    mock_boots: mb.length,
    mock_boot_ms: join(mb.map((r) => r.bootMs)),
    fanout_boots: fb.length,
    fanout_boot_ms: join(fb.map((r) => r.bootMs)),
  };
}
