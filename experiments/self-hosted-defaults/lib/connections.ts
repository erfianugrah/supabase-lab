/**
 * Pure helpers for SD13 (Studio's Database Connections page): the SQL the page
 * sends, how its answers are read, how test sessions are seeded and judged.
 * The module is tests/sd13-db-connections.ts, the browser half is
 * browser/connections.ts.
 */

export type SignalKind = "cancel" | "terminate";
export const SIGNALS: SignalKind[] = ["cancel", "terminate"];

/** Owners of the seeded sessions, in the order the report lists them. `supabase_admin` is the superuser. */
export const ROLES = ["postgres", "authenticator", "supabase_admin"] as const;
export type Role = (typeof ROLES)[number];

export const keyOf = (role: Role, kind: SignalKind): string => `${role}_${kind}`;
/** application_name of a seeded session, so the page row and pg_stat_activity can be matched to it. */
export const appName = (role: Role, kind: SignalKind): string => `sd13-${role}-${kind}`;

export const normaliseSql = (s: string): string => s.replace(/\s+/g, " ").trim();

/**
 * The statement Studio sends for the row actions, from
 * packages/pg-meta/src/sql/studio/sql-editor/abort-query.ts at the pinned
 * commit (`getCancelQuerySQL` / `getTerminateSessionSQL`): the pid, guarded by
 * the row's backend_start so a reused pid cannot match another session.
 * `literal()` quotes a string with single quotes; the test compares this text
 * with what the page sent, whitespace-normalised, on every run.
 */
export function studioSignalSql(kind: SignalKind, pid: number, backendStart?: string): string {
  const fn = kind === "cancel" ? "pg_cancel_backend(pid) as cancelled" : "pg_terminate_backend(pid) as terminated";
  const guard = backendStart ? `\nand backend_start = '${backendStart.replace(/'/g, "''")}'::timestamptz` : "";
  return `\nselect ${fn}\nfrom pg_stat_activity\nwhere pid = ${Math.trunc(pid)}${guard}\n`;
}

export type SqlKind = "activity" | "cancel" | "terminate" | "other";

/** What a request body sent to Studio's pg-meta proxy is, by the function or view it names. */
export function classifySql(sql: string): SqlKind {
  if (/\bpg_cancel_backend\s*\(/.test(sql)) return "cancel";
  if (/\bpg_terminate_backend\s*\(/.test(sql)) return "terminate";
  if (/\bpg_stat_activity\b/.test(sql) && /\bpg_blocking_pids\s*\(/.test(sql)) return "activity";
  return "other";
}

export interface SignalResult {
  /** The call returned rows rather than an error. */
  ok: boolean;
  /** The function's boolean, or null when there was no row or no answer. */
  value: boolean | null;
  error: string;
}

/**
 * The answer to a pg_cancel_backend / pg_terminate_backend statement through
 * Studio's pg-meta proxy: HTTP 200 and `[{"cancelled":true}]`, or a 4xx/5xx
 * with an error object or string. An empty array is "no such session".
 */
export function parseSignalResponse(status: number, body: string): SignalResult {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    json = undefined;
  }
  if (status >= 200 && status < 300 && Array.isArray(json)) {
    const row = json[0] as Record<string, unknown> | undefined;
    const v = row ? (Object.values(row)[0] as unknown) : undefined;
    return { ok: true, value: typeof v === "boolean" ? v : null, error: row ? "" : "no matching session" };
  }
  const o = json as { error?: unknown; message?: unknown } | undefined;
  const err = typeof o?.error === "string" ? o.error : typeof (o?.error as { message?: unknown } | undefined)?.message === "string" ? String((o!.error as { message: string }).message) : typeof o?.message === "string" ? o.message : body;
  return { ok: false, value: null, error: err.replace(/\s+/g, " ").trim().slice(0, 240) || `HTTP ${status}` };
}

/**
 * argv of `docker exec` that starts one seeded session in the database
 * container and returns at once. The session runs two sleeps from a script on
 * stdin: a cancel ends the first and the second starts in the SAME backend
 * (psql goes on after an error when reading a script), a terminate ends the
 * backend. PGPASSWORD is named without a value so docker takes it from its own
 * environment, not from argv.
 */
export function seedArgs(container: string, role: Role, app: string): string[] {
  const script = "printf 'set statement_timeout = 0;\\nselect pg_sleep(900);\\nselect pg_sleep(900);\\n' | psql -q -h 127.0.0.1 -d postgres -U " + role;
  return ["docker", "exec", "-d", "-e", "PGPASSWORD", "-e", `PGAPPNAME=${app}`, container, "sh", "-c", script];
}

export interface SessionRow {
  pid: number;
  queryStart: string;
}

export type Effect = "cancelled" | "terminated" | "unchanged" | "unknown";

/**
 * What a signal did to a seeded session, from its row before and after. Cancel
 * leaves the backend and moves on to the second sleep (a later query_start);
 * terminate removes it. A session that vanished after a cancel is reported as
 * `terminated`, not `cancelled`: the seed script did not survive.
 */
export function effectOf(before: SessionRow | null, after: SessionRow | null): Effect {
  if (!before) return "unknown";
  if (!after) return "terminated";
  return after.queryStart !== before.queryStart ? "cancelled" : "unchanged";
}

export interface CapturedRequest {
  sql: string;
  status: number;
  body: string;
}

/** The captured request that signalled `pid` (not a digit run inside a backend_start literal). */
export function findSignalRequest(requests: CapturedRequest[], kind: SignalKind, pid: number): CapturedRequest | undefined {
  const at = new RegExp(`where pid = ${Math.trunc(pid)}(?!\\d)`);
  return requests.find((q) => classifySql(q.sql) === kind && at.test(q.sql));
}

export interface TargetUi {
  found: boolean;
  /** State of the row menu items; "absent" when the menu or the item was not there. */
  cancel: "enabled" | "disabled" | "absent";
  terminate: "enabled" | "disabled" | "absent";
  /** The action the driver clicked, if the item was enabled. */
  clicked: SignalKind | null;
  note: string;
}

export interface DriverOutput {
  version: string;
  page: { url: string; reached: boolean; title: string; h1: string | null; bodyStart: string; note: string };
  /** Seeded pids visible with no query string (the page's default role filter). */
  defaultVisible: number[];
  /** Seeded pids visible with `roles=` naming all three owners. */
  rolesVisible: number[];
  targets: Record<string, TargetUi>;
  requests: CapturedRequest[];
  shot: string;
}

/** The driver prints one `RESULT:<json>` line; anything before it is Playwright or Chromium noise. */
export function parseDriverOutput(stdout: string): DriverOutput | null {
  const line = stdout.split("\n").find((l) => l.startsWith("RESULT:"));
  if (!line) return null;
  try {
    const j = JSON.parse(line.slice(7)) as Partial<DriverOutput>;
    if (!j.page || !j.targets) return null;
    return {
      version: String(j.version ?? ""),
      page: j.page,
      defaultVisible: j.defaultVisible ?? [],
      rolesVisible: j.rolesVisible ?? [],
      targets: j.targets,
      requests: j.requests ?? [],
      shot: String(j.shot ?? ""),
    };
  } catch {
    return null;
  }
}
