/**
 * The two Postgres-side actors every module uses, both over DIRECT
 * connections (never through PgBouncer, so the pooler is never part of the
 * actor):
 *
 *   blocker  one statement, `select count(*), pg_sleep(H) from lq_items`:
 *            holds ACCESS SHARE on the table for H seconds and then ends on
 *            its own. The statement form of "a long SELECT".
 *   alter    `begin; [set local lock_timeout]; alter table lq_items add
 *            column ...; commit` as the postgres role. ADD COLUMN with no
 *            default takes ACCESS EXCLUSIVE and does no table rewrite, so the
 *            time it holds the lock once granted is milliseconds: any long
 *            reader-visible stall is the wait for the lock.
 */
import type { Load } from "./load";
import type { Stack } from "./stack";

export interface Blocker {
  done: Promise<void>;
}

/** Start a blocker now; marks `blocker_start` / `blocker_end` on the load clock. */
export async function startBlocker(s: Stack, load: Load, holdMs: number): Promise<Blocker> {
  const c = await s.pg("postgres");
  const done = (async () => {
    load.mark("blocker_start");
    try {
      await c.query("select count(*), pg_sleep($1) from public.lq_items", [holdMs / 1000]);
    } finally {
      load.mark("blocker_end");
      await c.end().catch(() => {});
    }
  })();
  // Give the statement time to reach the server and take its lock before the caller goes on.
  await new Promise((r) => setTimeout(r, 300));
  return { done };
}

export interface AlterOpts {
  /** set local lock_timeout, ms; 0 = none (Postgres default). */
  lockTimeoutMs?: number;
  /** column name; must be new on this stack */
  col: string;
}

export interface AlterOut {
  outcome: string;
  startMs: number;
  endMs: number;
}

/** Run one migration transaction; marks `alter_start` / `alter_end` on the load clock. */
export async function runAlter(s: Stack, load: Load, o: AlterOpts): Promise<AlterOut> {
  const c = await s.pg("postgres");
  try {
    await c.query("begin");
    if (o.lockTimeoutMs) await c.query(`set local lock_timeout = '${o.lockTimeoutMs}ms'`);
    const startMs = load.mark(`alter_start_${o.col}`);
    try {
      await c.query(`alter table public.lq_items add column ${o.col} int`);
      const endMs = load.mark(`alter_end_${o.col}`);
      await c.query("commit");
      return { outcome: "committed", startMs, endMs };
    } catch (e) {
      const endMs = load.mark(`alter_end_${o.col}`);
      const pe = e as { code?: string; message?: string };
      await c.query("rollback").catch(() => {});
      return { outcome: `ERR ${pe.code ?? "?"}: ${pe.message ?? ""}`, startMs, endMs };
    }
  } finally {
    await c.end().catch(() => {});
  }
}
