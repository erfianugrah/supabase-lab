/**
 * LQ01 - lock_timeout semantics across a multi-statement migration.
 *
 * Docs claim under test (PostgreSQL 17, runtime-config-client, read
 * 2026-12-03): lock_timeout "Abort any statement that waits longer than the
 * specified amount of time while attempting to acquire a lock ... The time
 * limit applies separately to each lock acquisition attempt." Its reading
 * for a migration: a lock_timeout of T bounds each statement's wait, not the
 * migration's. The same page says of statement_timeout: "If multiple SQL
 * statements appear in a single simple-query message, the timeout is applied
 * to each statement separately."
 *
 * Why it matters: an ALTER TABLE holds its ACCESS EXCLUSIVE lock until the
 * transaction ends. In a transaction of K ALTERs on K tables, the first
 * table's lock is held while statements 2..K wait for theirs, and readers of
 * the first table are blocked all that time. So the time readers of table 1
 * can be blocked is about K x T, not T, even though no timeout ever fires.
 *
 * Setup per arm (direct connections to Postgres 17, no pooler, no load): K
 * tables lq_t1..lq_tK; K blockers, each an open transaction that read its
 * table (ACCESS SHARE); K probe sessions, one per table, each running `select
 * count(*)` on its table every 20 ms and recording the latency (a probe
 * blocked behind an ALTER shows the blocking as latency). The migration is
 * K ALTER TABLE ... ADD COLUMN statements in one transaction.
 *
 * Release patterns:
 *   stagger  blocker i commits at 0.85 x T x i after the migration starts, so
 *            statement i waits 0.85 T (< T) and nothing times out; the
 *            migration commits at about 0.85 K T
 *   last     as stagger for blockers 1..K-1, but blocker K is never released
 *            during the migration: statement K waits and times out at T
 *
 * Variants (how the timeout is set):
 *   session     SET lock_timeout (session level), then statements sent one by one
 *   local       BEGIN; SET LOCAL lock_timeout; statements one by one
 *   stmt        SET statement_timeout only (no lock_timeout), statements one by one
 *   multi-lock  SET lock_timeout, then ONE simple-query message "begin; alter; ...; commit"
 *   multi-stmt  SET statement_timeout, then ONE simple-query message likewise
 *   lt-lt-st / lt-st-lt  K=1, blocker never released: lock_timeout 1 s with statement_timeout 3 s,
 *            and statement_timeout 1 s with lock_timeout 3 s (which one fires, with which SQLSTATE)
 *
 * Not measured: row-level locks, DDL other than ADD COLUMN, lock waits inside
 * one statement on more than one object, the hosted platform's roles and
 * their timeouts, any pooler (LQ04 covers SET through PgBouncer).
 */
import type { Client } from "pg";
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { REPS, sleep } from "../lib/arm";
import { Stack, defaultOpts, removeNetwork, skipReason } from "../lib/stack";
import { triple } from "../lib/stats";

const ID = "LQ01";
const FACTOR = 0.85;

type Variant = "session" | "local" | "stmt" | "multi-lock" | "multi-stmt" | "lt-lt-st" | "lt-st-lt";
type Pattern = "stagger" | "last";

interface Cell {
  variant: Variant;
  pattern: Pattern;
  K: number;
  /** the timeout T, ms (the shorter one for the two lt-vs-st cells) */
  T: number;
}

function cells(): Cell[] {
  const out: Cell[] = [];
  for (const variant of ["session", "local", "stmt"] as Variant[])
    for (const K of [1, 2, 3]) for (const T of [1000, 2000]) out.push({ variant, pattern: "stagger", K, T });
  for (const variant of ["multi-lock", "multi-stmt"] as Variant[]) for (const K of [2, 3]) out.push({ variant, pattern: "stagger", K, T: 1000 });
  for (const variant of ["local", "stmt"] as Variant[])
    for (const K of [2, 3]) for (const T of [1000, 2000]) out.push({ variant, pattern: "last", K, T });
  out.push({ variant: "lt-lt-st", pattern: "last", K: 1, T: 1000 });
  out.push({ variant: "lt-st-lt", pattern: "last", K: 1, T: 1000 });
  return out;
}

const cellId = (c: Cell) => `${ID}-${c.variant}-${c.pattern}-K${c.K}-T${c.T}`;

interface ArmOut {
  outcome: string;
  wallMs: number;
  stmtEndMs: number[];
  maxBlockMs: number[];
  lockTimeoutAfter: string;
}

const alterSql = (i: number) => `alter table lq_t${i} add column m int`;

async function runCell(s: Stack, c: Cell): Promise<ArmOut> {
  const { K, T } = c;
  const adm = await s.pg("postgres");
  for (let i = 1; i <= K; i++) {
    await adm.query(`drop table if exists lq_t${i}`);
    await adm.query(`create table lq_t${i} as select g as id from generate_series(1, 100) g`);
  }
  // K blockers: an open transaction that has read its table.
  const blockers: Client[] = [];
  for (let i = 1; i <= K; i++) {
    const b = await s.pg("postgres");
    await b.query("begin");
    await b.query(`select 1 from lq_t${i} limit 1`);
    blockers.push(b);
  }
  // K probes: one session per table, latency of `select count(*)` every 20 ms.
  const probes: Client[] = [];
  const lat: { t: number; ms: number }[][] = [];
  let probing = true;
  const loops: Promise<void>[] = [];
  for (let i = 1; i <= K; i++) {
    const p = await s.pg("postgres");
    probes.push(p);
    lat.push([]);
  }
  const mig = await s.pg("postgres");
  const t0 = performance.now();
  for (let i = 0; i < K; i++) {
    loops.push(
      (async () => {
        const p = probes[i]!;
        while (probing) {
          const a = performance.now();
          try {
            await p.query(`select count(*) from lq_t${i + 1}`);
          } catch {
            /* a probe is never expected to fail; a failure shows as a gap */
          }
          lat[i]!.push({ t: a - t0, ms: performance.now() - a });
          await sleep(20);
        }
      })(),
    );
  }
  await sleep(150); // probes running before the migration starts
  const mStart = performance.now();
  const release = async (i: number) => {
    await blockers[i]!.query("commit").catch(() => {});
  };
  const timers: ReturnType<typeof setTimeout>[] = [];
  for (let i = 1; i <= K; i++) {
    if (c.pattern === "last" && i === K) continue;
    timers.push(setTimeout(() => void release(i - 1), FACTOR * T * i));
  }

  const stmtEnd: number[] = [];
  let outcome = "committed";
  let lockTimeoutAfter = "";
  const tOf = () => performance.now() - mStart;
  try {
    if (c.variant === "session") {
      await mig.query(`set lock_timeout = '${T}ms'`);
      await mig.query("begin");
      for (let i = 1; i <= K; i++) {
        await mig.query(alterSql(i));
        stmtEnd.push(tOf());
      }
      await mig.query("commit");
    } else if (c.variant === "local") {
      await mig.query("begin");
      await mig.query(`set local lock_timeout = '${T}ms'`);
      for (let i = 1; i <= K; i++) {
        await mig.query(alterSql(i));
        stmtEnd.push(tOf());
      }
      await mig.query("commit");
    } else if (c.variant === "stmt") {
      await mig.query(`set statement_timeout = '${T}ms'`);
      await mig.query("begin");
      for (let i = 1; i <= K; i++) {
        await mig.query(alterSql(i));
        stmtEnd.push(tOf());
      }
      await mig.query("commit");
    } else if (c.variant === "multi-lock" || c.variant === "multi-stmt") {
      await mig.query(c.variant === "multi-lock" ? `set lock_timeout = '${T}ms'` : `set statement_timeout = '${T}ms'`);
      const msg = `begin; ${Array.from({ length: K }, (_, i) => alterSql(i + 1)).join("; ")}; commit`;
      await mig.query(msg);
      stmtEnd.push(tOf());
    } else if (c.variant === "lt-lt-st") {
      await mig.query(`set lock_timeout = '${T}ms'`);
      await mig.query(`set statement_timeout = '${3 * T}ms'`);
      await mig.query("begin");
      await mig.query(alterSql(1));
      stmtEnd.push(tOf());
      await mig.query("commit");
    } else {
      await mig.query(`set statement_timeout = '${T}ms'`);
      await mig.query(`set lock_timeout = '${3 * T}ms'`);
      await mig.query("begin");
      await mig.query(alterSql(1));
      stmtEnd.push(tOf());
      await mig.query("commit");
    }
  } catch (e) {
    const pe = e as { code?: string };
    outcome = `ERR ${pe.code ?? "?"}`;
    await mig.query("rollback").catch(() => {});
  }
  const wallMs = tOf();
  try {
    lockTimeoutAfter = String((await mig.query("show lock_timeout")).rows[0]?.lock_timeout);
  } catch {
    lockTimeoutAfter = "n/a";
  }
  await sleep(150);
  probing = false;
  await Promise.all(loops);
  for (const t of timers) clearTimeout(t);
  for (const b of blockers) {
    await b.query("rollback").catch(() => {});
    await b.end().catch(() => {});
  }
  for (const p of probes) await p.end().catch(() => {});
  await mig.end().catch(() => {});
  await adm.end().catch(() => {});
  return {
    outcome,
    wallMs,
    stmtEndMs: stmtEnd,
    maxBlockMs: lat.map((xs) => xs.reduce((m, x) => Math.max(m, x.ms), 0)),
    lockTimeoutAfter,
  };
}

const r0 = (v: number) => Math.round(v);

function judge(c: Cell, reps: ArmOut[]): string[] {
  const dev: string[] = [];
  const stmtCode = c.variant === "stmt" || c.variant === "multi-stmt" || c.variant === "lt-st-lt" ? "57014" : "55P03";
  for (const [n, r] of reps.entries()) {
    const tag = `rep ${n + 1}`;
    if (c.pattern === "stagger") {
      if (r.outcome !== "committed") dev.push(`${tag}: outcome ${r.outcome}, expected committed`);
      const expect = FACTOR * c.K * c.T;
      if (r.wallMs < 0.9 * expect || r.wallMs > expect + 700) dev.push(`${tag}: wall ${r0(r.wallMs)} ms outside ${r0(0.9 * expect)} to ${r0(expect + 700)}`);
      if (c.K >= 2 && !(r.maxBlockMs[0]! > c.T)) dev.push(`${tag}: reader of table 1 blocked ${r0(r.maxBlockMs[0]!)} ms, expected more than T = ${c.T}`);
    } else {
      if (!r.outcome.includes(stmtCode)) dev.push(`${tag}: outcome ${r.outcome}, expected ${stmtCode}`);
      const lo = FACTOR * (c.K - 1) * c.T + 0.8 * c.T;
      const hi = FACTOR * (c.K - 1) * c.T + c.T + 700;
      if (c.variant !== "lt-lt-st" && c.variant !== "lt-st-lt" && (r.wallMs < lo || r.wallMs > hi)) dev.push(`${tag}: wall ${r0(r.wallMs)} ms outside ${r0(lo)} to ${r0(hi)}`);
    }
  }
  return dev;
}

const mod: TestModule = {
  id: ID,
  title: "lock_timeout per lock wait across a multi-statement migration",
  where: "local",
  requires: [],
  destructive: true,
  async run(_ctx: Ctx): Promise<TestResult[]> {
    const why = await skipReason();
    if (why) return [{ id: ID, title: this.title, status: "skip", detail: why }];
    const out: TestResult[] = [];
    const s = new Stack(defaultOpts(["pg"]));
    try {
      await s.up();
      const ver = await (async () => {
        const c = await s.pg("postgres");
        try {
          return String((await c.query("show server_version")).rows[0]?.server_version);
        } finally {
          await c.end();
        }
      })();
      const only = (process.env.LQ01_VARIANTS ?? "").split(",").filter(Boolean);
      for (const c of cells()) {
        if (only.length && !only.includes(c.variant)) continue;
        const reps: ArmOut[] = [];
        try {
          for (let r = 0; r < REPS; r++) reps.push(await runCell(s, c));
        } catch (e) {
          out.push({ id: cellId(c), title: cellId(c), status: "fail", detail: `threw: ${(e as Error).message}` });
          continue;
        }
        const dev = judge(c, reps);
        const m: Record<string, number | string> = {
          server_version: ver,
          variant: c.variant,
          pattern: c.pattern,
          K_statements: c.K,
          T_ms: c.T,
          repetitions: reps.length,
          outcome_per_rep: triple(reps.map((r) => r.outcome)),
          migration_wall_ms_per_rep: triple(reps.map((r) => r0(r.wallMs))),
          statement_end_ms_per_rep: reps.map((r) => `[${r.stmtEndMs.map(r0).join(",")}]`).join(" "),
          max_reader_block_table1_ms_per_rep: triple(reps.map((r) => r0(r.maxBlockMs[0]!))),
          max_reader_block_last_table_ms_per_rep: triple(reps.map((r) => r0(r.maxBlockMs[c.K - 1]!))),
          lock_timeout_after_commit_per_rep: triple(reps.map((r) => r.lockTimeoutAfter)),
          derived_expected_wall_ms: r0(c.pattern === "stagger" ? FACTOR * c.K * c.T : FACTOR * (c.K - 1) * c.T + c.T),
          blocker_release_factor: FACTOR,
        };
        out.push({
          id: cellId(c),
          title: `${c.variant}, ${c.pattern}, K=${c.K}, T=${c.T} ms`,
          status: dev.length ? "fail" : "pass",
          detail: dev.length ? `deviations: ${dev.join("; ")}` : `outcome ${reps[0]!.outcome}; readers of table 1 blocked up to ${r0(Math.max(...reps.map((r) => r.maxBlockMs[0]!)))} ms`,
          measurements: m,
        });
      }
    } finally {
      await s.down();
      await removeNetwork();
    }
    return out;
  },
};

export default mod;
