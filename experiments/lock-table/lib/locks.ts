/**
 * Pure helpers for lock-table: the capacity formulas, error classification and
 * the search that finds the largest N an operation survives. Nothing here talks
 * to a server (locks.test.ts covers it); lib/ops.ts is the part that does.
 */

/** The settings the lock-table size depends on (values as `pg_settings.setting` strings or numbers). */
export interface SizeSettings {
  max_connections: number;
  autovacuum_max_workers: number;
  max_worker_processes: number;
  max_wal_senders: number;
  max_prepared_transactions: number;
}

/**
 * MaxBackends as Postgres 15 and 17 compute it at startup: max_connections +
 * autovacuum_max_workers + 1 (the launcher) + max_worker_processes +
 * max_wal_senders. RECALLED from the source (InitializeMaxBackends), not read
 * in this session; LT02-cal compares the number it yields with the measured
 * capacity.
 */
export function maxBackends(s: SizeSettings): number {
  return s.max_connections + s.autovacuum_max_workers + 1 + s.max_worker_processes + s.max_wal_senders;
}

/** max_locks_per_transaction * (MaxBackends + max_prepared_transactions): the size Postgres allocates the lock table for (recalled, see maxBackends). */
export function nominalSlots(perXact: number, s: SizeSettings): number {
  return perXact * (maxBackends(s) + s.max_prepared_transactions);
}

/** The formula the PostgreSQL 15 docs print for runtime-config-locks: perXact * (max_connections + max_prepared_transactions). */
export function docsSlots(perXact: number, s: Pick<SizeSettings, "max_connections" | "max_prepared_transactions">): number {
  return perXact * (s.max_connections + s.max_prepared_transactions);
}

export type LockErrorKind = "lock_table" | "predicate_table" | "other_53200" | "other";

/**
 * Which shared table ran out. SQLSTATE 53200 is "out_of_memory"; the HINT names the
 * setting. A 53200 with a hint about max_connections (the serializable-transaction
 * pool) is a different failure from the two lock tables, so it is kept apart.
 */
export function classifyError(e: { code?: string; message?: string; hint?: string } | null | undefined): LockErrorKind {
  if (!e || e.code !== "53200") return "other";
  const h = e.hint ?? "";
  if (/max_pred_locks_per_transaction/.test(h)) return "predicate_table";
  if (/max_locks_per_transaction/.test(h)) return "lock_table";
  return "other_53200";
}

/** Text a client tool printed (pg_dump, psql, pg_restore): did it hit the lock table? */
export function textHitsLockTable(out: string): boolean {
  return /out of shared memory/i.test(out) && /max_locks_per_transaction/.test(out);
}

export interface Probe {
  n: number;
  ok: boolean;
  ms: number;
}

export interface SearchResult {
  /** Largest n that passed (0 when even the smallest failed). */
  maxOk: number;
  /** Smallest n that failed, null when nothing failed up to the cap. */
  minFail: number | null;
  capped: boolean;
  probes: Probe[];
}

const floorTo = (n: number, step: number) => Math.floor(n / step) * step;
const ceilTo = (n: number, step: number) => Math.ceil(n / step) * step;

/**
 * Bisect between a passing `lo` and a failing `hi` until they are `step` apart.
 * `ok(n)` must be monotone: if n passes, every smaller n passes.
 */
export async function bisect(
  lo: number,
  hi: number,
  step: number,
  ok: (n: number) => Promise<boolean>,
  probes: Probe[] = [],
): Promise<SearchResult> {
  while (hi - lo > step) {
    const mid = lo + Math.max(step, floorTo((hi - lo) / 2, step));
    if (mid <= lo || mid >= hi) break;
    const t0 = Date.now();
    const r = await ok(mid);
    probes.push({ n: mid, ok: r, ms: Date.now() - t0 });
    if (r) lo = mid;
    else hi = mid;
  }
  return { maxOk: lo, minFail: hi, capped: false, probes };
}

/**
 * Find the largest n (a multiple of `step`) the operation survives: start at
 * `predict`, widen geometrically until the pass/fail edge is bracketed (or the
 * cap passes), then bisect. A cap that still passes is reported as
 * `capped: true, minFail: null`.
 */
export async function searchMax(o: {
  predict: number;
  step: number;
  cap: number;
  ok: (n: number) => Promise<boolean>;
}): Promise<SearchResult> {
  const { step, cap, ok } = o;
  const probes: Probe[] = [];
  const run = async (n: number): Promise<boolean> => {
    const t0 = Date.now();
    const r = await ok(n);
    probes.push({ n, ok: r, ms: Date.now() - t0 });
    return r;
  };
  let n = Math.min(cap, Math.max(step, floorTo(o.predict, step)));
  let lo = 0;
  let hi: number | null = null;
  if (await run(n)) {
    lo = n;
    for (;;) {
      if (lo >= cap) return { maxOk: lo, minFail: null, capped: true, probes };
      n = Math.min(cap, Math.max(lo + step, ceilTo(lo * 1.3, step)));
      if (await run(n)) lo = n;
      else {
        hi = n;
        break;
      }
    }
  } else {
    hi = n;
    for (;;) {
      n = floorTo(hi * 0.7, step);
      if (n < step) {
        lo = 0;
        break;
      }
      if (await run(n)) {
        lo = n;
        break;
      }
      hi = n;
    }
  }
  const r = await bisect(lo, hi, step, ok, probes);
  return { ...r, probes };
}

/** n tables as full blocks plus a remainder: [full, rem]. */
export function blockPlan(n: number, block: number): { full: number; rem: number } {
  return { full: Math.floor(n / block), rem: n % block };
}

/** Schema and role names of fixture block k (1-based), zero-padded so they sort. */
export const blockSchema = (k: number) => `b${String(k).padStart(4, "0")}`;
export const blockRole = (k: number, prefix = "lt_o_") => `${prefix}${String(k).padStart(4, "0")}`;

/** "1,853" for a table count in prose. */
export function fmt(n: number): string {
  return n.toLocaleString("en-US");
}

/** Compact probe trail for a measurement cell: "1500:ok 2250:FAIL ...". */
export function trail(probes: Probe[]): string {
  return probes.map((p) => `${p.n}:${p.ok ? "ok" : "FAIL"}`).join(" ");
}

/**
 * The largest n within `window` of `start` that passes, by bisection, assuming
 * monotone behaviour. null when the window does not bracket the edge (the
 * smallest n fails, or the largest still passes).
 */
export async function edgeNear(
  ok: (n: number) => Promise<boolean>,
  start: number,
  window: number,
): Promise<{ maxOk: number | null; probes: Probe[] }> {
  const probes: Probe[] = [];
  const run = async (n: number) => {
    const t0 = Date.now();
    const r = await ok(n);
    probes.push({ n, ok: r, ms: Date.now() - t0 });
    return r;
  };
  const lo = Math.max(0, start - window);
  const hi = start + window + 1;
  if (!(await run(lo))) return { maxOk: null, probes };
  if (await run(hi)) return { maxOk: null, probes };
  const r = await bisect(lo, hi, 1, ok, probes);
  return { maxOk: r.maxOk, probes };
}

/** Config selection: an empty list selects everything; a token selects the id it equals, or every id with its prefix when it ends in `*`. */
export function selected(list: string | undefined, id: string): boolean {
  if (!list || list.trim() === "") return true;
  return list.split(",").some((raw) => {
    const s = raw.trim();
    if (s === "") return false;
    return s.endsWith("*") ? id.startsWith(s.slice(0, -1)) : id === s;
  });
}
