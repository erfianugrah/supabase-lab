/**
 * Pure pieces of the multixact-slru experiment: the pgbench scripts, the
 * pgbench -l log parser, exact percentiles, the spread summary and the cell
 * formatting. No docker, no network, so lib/workload.test.ts covers them.
 *
 * Workload shape (one "batch" = one transaction):
 *   - `rows` child inserts, each followed by a client-side `\sleep thinkMs`
 *     (the application's round trip between statements; 10 rows with 1 ms
 *     gives about 15-16 ms per batch with nothing contended, the baseline
 *     latency of the incident this experiment models);
 *   - the child rows reference one of `hot` parent rows (pgbench -D hot=N);
 *   - what takes the lock on the parent row is the arm: the foreign key
 *     (FOR KEY SHARE, taken by the RI trigger), an explicit
 *     SELECT ... FOR SHARE, or nothing (no foreign key);
 *   - optionally a second pgbench script updates the parent row in its own
 *     autocommit transaction (a counter or a last-seen timestamp), at
 *     `updWeight` against the batch's `batchWeight`.
 */

export type LockKind = "fk" | "share" | "nofk";
export type SavepointMode = "per_row" | "one" | "none";
export type UpdKind = "none" | "parent" | "side";

export interface WorkloadSpec {
  lock: LockKind;
  savepoints: SavepointMode;
  rows: number;
  thinkMs: number;
  upd: UpdKind;
  batchWeight: number;
  updWeight: number;
}

export const DEFAULT_SPEC: WorkloadSpec = {
  lock: "fk",
  savepoints: "none",
  rows: 10,
  thinkMs: 1,
  upd: "none",
  batchWeight: 9,
  updWeight: 1,
};

export function spec(over: Partial<WorkloadSpec>): WorkloadSpec {
  return { ...DEFAULT_SPEC, ...over };
}

/** Number of parent rows the schema creates; `-D hot=N` picks the first N. */
export const PARENT_ROWS = 16;

/**
 * Autovacuum is off on the four lab tables (storage parameter, not the
 * server setting): a pass over the 16-row parent table mid-window would clean
 * the hot row's version chain and read multixact members itself, and with a
 * 60 s naptime it would land in about half of the 30 s runs. Page-level HOT
 * pruning on access still runs. The effect of autovacuum on the hot row is
 * therefore not measured.
 */
const NOAV = "with (autovacuum_enabled = false)";

export const SETUP_SQL = [
  "drop table if exists child, child_nofk, parent_stats, parent cascade",
  `create table parent (id int primary key, hits bigint not null default 0, note text) ${NOAV}`,
  `insert into parent select g, 0, 'p' from generate_series(1, ${PARENT_ROWS}) g`,
  `create table parent_stats (id int primary key, hits bigint not null default 0) ${NOAV}`,
  `insert into parent_stats select g, 0 from generate_series(1, ${PARENT_ROWS}) g`,
  `create table child (id bigint generated always as identity primary key, parent_id int not null references parent(id), v int) ${NOAV}`,
  `create table child_nofk (id bigint generated always as identity primary key, parent_id int not null, v int) ${NOAV}`,
];

export function batchScript(s: WorkloadSpec): string {
  const table = s.lock === "fk" ? "child" : "child_nofk";
  const out: string[] = ["\\set p random(1, :hot)", "BEGIN;"];
  if (s.savepoints === "one") out.push("SAVEPOINT s0;");
  if (s.lock === "share") out.push("SELECT 1 FROM parent WHERE id = :p FOR SHARE;");
  for (let i = 1; i <= s.rows; i++) {
    if (s.savepoints === "per_row") out.push(`SAVEPOINT s${i};`);
    out.push(`INSERT INTO ${table}(parent_id, v) VALUES (:p, ${i});`);
    if (s.savepoints === "per_row") out.push(`RELEASE SAVEPOINT s${i};`);
    if (s.thinkMs > 0) out.push(`\\sleep ${s.thinkMs} ms`);
  }
  if (s.savepoints === "one") out.push("RELEASE SAVEPOINT s0;");
  out.push("COMMIT;");
  return `${out.join("\n")}\n`;
}

export function updScript(kind: Exclude<UpdKind, "none">): string {
  const table = kind === "parent" ? "parent" : "parent_stats";
  return `\\set p random(1, :hot)\nUPDATE ${table} SET hits = hits + 1 WHERE id = :p;\n`;
}

export interface ScriptFile {
  name: string;
  body: string;
  weight: number;
}

/** Script 0 is always the batch; script 1, when present, the parent update. */
export function scripts(s: WorkloadSpec): ScriptFile[] {
  const list: ScriptFile[] = [{ name: "batch.sql", body: batchScript(s), weight: s.upd === "none" ? 1 : s.batchWeight }];
  if (s.upd !== "none") list.push({ name: "upd.sql", body: updScript(s.upd), weight: s.updWeight });
  return list;
}

/** Table that receives the batch's child rows, for the row-count check. */
export function childTable(s: WorkloadSpec): string {
  return s.lock === "fk" ? "child" : "child_nofk";
}

/** Table whose `hits` sum counts the update script's transactions, or undefined. */
export function updTable(s: WorkloadSpec): string | undefined {
  return s.upd === "parent" ? "parent" : s.upd === "side" ? "parent_stats" : undefined;
}

export function describe(s: WorkloadSpec): string {
  const lock = s.lock === "fk" ? "FK insert" : s.lock === "share" ? "SELECT FOR SHARE" : "no lock";
  const sp = s.savepoints === "per_row" ? `${s.rows} savepoints` : s.savepoints === "one" ? "1 savepoint" : "no savepoint";
  const up =
    s.upd === "none"
      ? "no update"
      : `${s.upd === "parent" ? "parent" : "side-table"} update ${s.batchWeight}:${s.updWeight}`;
  return `${lock}, ${sp}, ${up}`;
}

// ---------------------------------------------------------------- pgbench -l

export interface LogRow {
  script: number;
  /** Service time in microseconds (field 3). */
  us: number;
  /** Schedule lag in microseconds (field 7, only with -R), else 0. */
  lagUs: number;
}

export interface ParsedLog {
  rows: LogRow[];
  /** Lines that were not a completed transaction (failed / skipped markers) or did not parse. */
  odd: number;
}

/**
 * pgbench -l line: `client_id transaction_no time script_no time_epoch time_us [schedule_lag]`
 * (PostgreSQL docs, pgbench "Per-Transaction Logging"; field 3 is microseconds).
 * With --max-tries the transaction field can be followed by `failed` or
 * `skipped` markers instead of a time, so a non-numeric third field is
 * counted as odd, not parsed.
 */
export function parseLog(text: string): ParsedLog {
  const rows: LogRow[] = [];
  let odd = 0;
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    const f = t.split(/\s+/);
    const us = Number(f[2]);
    const script = Number(f[3]);
    if (f.length < 6 || !Number.isFinite(us) || !Number.isFinite(script)) {
      odd++;
      continue;
    }
    const lag = f.length >= 7 ? Number(f[6]) : 0;
    rows.push({ script, us, lagUs: Number.isFinite(lag) ? lag : 0 });
  }
  return { rows, odd };
}

/** Exact nearest-rank percentile of an ascending-sorted array. p in (0, 100]. */
export function pct(sortedAsc: number[], p: number): number {
  if (!sortedAsc.length) return Number.NaN;
  const idx = Math.min(sortedAsc.length - 1, Math.max(0, Math.ceil((p / 100) * sortedAsc.length) - 1));
  return sortedAsc[idx] as number;
}

export interface Lat {
  n: number;
  p50: number;
  p95: number;
  p99: number;
  mean: number;
  max: number;
}

/** Latency summary in milliseconds for one script's rows. */
export function latency(rows: LogRow[], script: number, field: "us" | "lagUs" = "us"): Lat {
  const v = rows.filter((r) => r.script === script).map((r) => r[field] / 1000).sort((a, b) => a - b);
  const n = v.length;
  const mean = n ? v.reduce((a, b) => a + b, 0) / n : Number.NaN;
  return { n, p50: pct(v, 50), p95: pct(v, 95), p99: pct(v, 99), mean, max: n ? (v[n - 1] as number) : Number.NaN };
}

// ------------------------------------------------------------------- spread

export interface Spread {
  med: number;
  min: number;
  max: number;
  n: number;
}

export function spread(values: number[]): Spread {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  const n = v.length;
  if (!n) return { med: Number.NaN, min: Number.NaN, max: Number.NaN, n: 0 };
  const med = n % 2 ? (v[(n - 1) / 2] as number) : ((v[n / 2 - 1] as number) + (v[n / 2] as number)) / 2;
  return { med, min: v[0] as number, max: v[n - 1] as number, n };
}

export function fmt(x: number, digits = 1): string {
  if (!Number.isFinite(x)) return "n/a";
  if (Math.abs(x) >= 1000) return Math.round(x).toLocaleString("en-US");
  return x.toFixed(digits);
}

/** "median (min-max)" cell, the form every spread is written in. */
export function cellOf(values: number[], digits = 1): string {
  const s = spread(values);
  if (!s.n) return "n/a";
  return `${fmt(s.med, digits)} (${fmt(s.min, digits)}-${fmt(s.max, digits)})`;
}

/** Share of `part` in `whole` as a percentage; 0 when whole is 0. */
export function share(part: number, whole: number): number {
  return whole > 0 ? (100 * part) / whole : 0;
}

// ---------------------------------------------------------------- pgbench out

export interface PgbenchSummary {
  processed: number;
  failed: number;
  aborted: boolean;
  tps?: number;
}

export function parseSummary(out: string): PgbenchSummary {
  const processed = Number(/number of transactions actually processed: (\d+)/.exec(out)?.[1] ?? 0);
  const failed = Number(/number of failed transactions: (\d+)/.exec(out)?.[1] ?? 0);
  const tps = /tps = ([\d.]+)/.exec(out)?.[1];
  return { processed, failed, aborted: /Run was aborted|pgbench: error/.test(out), tps: tps ? Number(tps) : undefined };
}

// ------------------------------------------------------------- wait sampling

export interface WaitCount {
  /** Samples of a client backend in state `active`. */
  active: number;
  /** Samples of a client backend in `idle in transaction` (the client-side \sleep). */
  idleInTx: number;
  /** Samples taken. */
  samples: number;
  /** key = `<wait_event_type>:<wait_event>` or `CPU` (active, no wait event). */
  events: Record<string, number>;
}

export function emptyWait(): WaitCount {
  return { active: 0, idleInTx: 0, samples: 0, events: {} };
}

export function addWaitRow(w: WaitCount, row: { state: string | null; wait_event_type: string | null; wait_event: string | null }): void {
  if (row.state === "idle in transaction") w.idleInTx++;
  if (row.state !== "active") return;
  w.active++;
  const key = row.wait_event ? `${row.wait_event_type}:${row.wait_event}` : "CPU";
  w.events[key] = (w.events[key] ?? 0) + 1;
}

/** Percentage of active-backend samples whose wait event matches `re`. */
export function waitPct(w: WaitCount, re: RegExp): number {
  let n = 0;
  for (const [k, c] of Object.entries(w.events)) if (re.test(k)) n += c;
  return share(n, w.active);
}

/** "LWLock:X 41%; Lock:transactionid 30%; ..." for the top `k` active wait events. */
export function topWaits(w: WaitCount, k = 4): string {
  const e = Object.entries(w.events).sort((a, b) => b[1] - a[1]).slice(0, k);
  if (!e.length) return "none";
  return e.map(([name, c]) => `${name} ${fmt(share(c, w.active), 0)}%`).join("; ");
}
