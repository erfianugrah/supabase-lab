/**
 * LQ04 - a safer migration shape: a short lock_timeout with a retry loop,
 * against one shot with no timeout, under the same steady read load as LQ02.
 *
 * Situation: long readers (a 6 s `select count(*), pg_sleep(6) from lq_items`
 * on a loop with a 2 s gap, so the table has an ACCESS SHARE holder 75% of
 * the time) and a migration that needs ACCESS EXCLUSIVE for a metadata-only
 * ADD COLUMN. The migration starts while a long reader has run for 1, 3.5 or
 * 5 s (repetitions 1, 2, 3: 5, 2.5 and 1 s still to go). Every arm sees the
 * same three phases.
 *
 * Arms:
 *   oneshot       begin; alter; commit with no lock_timeout
 *   retry-250ms   up to 40 attempts; each `begin; set local lock_timeout 250ms; alter; commit`,
 *                 750 ms pause after a 55P03
 *   retry-1000ms  the same with a 1000 ms timeout and a 1000 ms pause
 *
 * Read per arm: whether and when the migration committed, attempts, the wait
 * of each attempt (a failed attempt is a stretch in which readers queue
 * behind it), and the readers' latency, errors and slow-or-failed count
 * between the first attempt and the commit (`blocked` window in lib/arm.ts).
 *
 * Also LQ04-set-leak: whether `SET lock_timeout` sent through PgBouncer in
 * transaction mode stays on the server connection the next client gets, with
 * `SET LOCAL` inside a transaction as the control. Pool size 1 so both
 * clients share one server connection.
 *
 * Not measured: other lock modes or DDL, a migration that needs a table
 * rewrite, retry loops with jitter, a long reader that never ends within the
 * attempt budget, a hosted project.
 */
import { Client } from "pg";
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { REPS, armEvidence, armMeasurements, runLoadArm, scaled, sleep, windowsOf, type ArmData } from "../lib/arm";
import { startBlocker } from "../lib/pgops";
import { PGB_DEFAULTS, Stack, defaultOpts, removeNetwork, skipReason, type Stack as StackT } from "../lib/stack";
import { triple } from "../lib/stats";
import type { Load } from "../lib/load";

const ID = "LQ04";

interface Arm {
  id: string;
  lockTimeoutMs: number;
  pauseMs: number;
}

const ARMS: Arm[] = [
  { id: "oneshot", lockTimeoutMs: 0, pauseMs: 0 },
  { id: "retry-250ms", lockTimeoutMs: 250, pauseMs: 750 },
  { id: "retry-1000ms", lockTimeoutMs: 1000, pauseMs: 1000 },
];

const SLEEP_S = 6;
const GAP_S = 2;
/** seconds the current long reader has run when the migration starts, by repetition */
const ELAPSED_S = [1, 3.5, 5];
const MAX_ATTEMPTS = 40;
const MIGRATION_AT_S = 12;
const TAIL_S = scaled(20);

/** A loop of long readers until `stop` is set; first one starts now. */
async function longReaders(s: StackT, load: Load, stop: { v: boolean }): Promise<void> {
  const c = await s.pg("postgres");
  try {
    while (!stop.v) {
      load.mark(`long_start_${Math.round(load.t())}`);
      await c.query("select count(*), pg_sleep($1) from public.lq_items", [SLEEP_S]);
      const until = performance.now() + GAP_S * 1000;
      while (!stop.v && performance.now() < until) await sleep(50);
    }
  } catch {
    /* connection closed at teardown */
  } finally {
    await c.end().catch(() => {});
  }
}

interface Attempt {
  startMs: number;
  endMs: number;
  outcome: string;
}

async function migrate(s: StackT, load: Load, a: Arm, col: string): Promise<Attempt[]> {
  const out: Attempt[] = [];
  const c = await s.pg("postgres");
  try {
    for (let i = 0; i < (a.lockTimeoutMs ? MAX_ATTEMPTS : 1); i++) {
      await c.query("begin");
      if (a.lockTimeoutMs) await c.query(`set local lock_timeout = '${a.lockTimeoutMs}ms'`);
      const startMs = load.t();
      try {
        await c.query(`alter table public.lq_items add column ${col} int`);
        const endMs = load.t();
        await c.query("commit");
        out.push({ startMs, endMs, outcome: "committed" });
        return out;
      } catch (e) {
        const endMs = load.t();
        await c.query("rollback").catch(() => {});
        out.push({ startMs, endMs, outcome: `ERR ${(e as { code?: string }).code ?? "?"}` });
        await sleep(a.pauseMs);
      }
    }
    return out;
  } finally {
    await c.end().catch(() => {});
  }
}

async function runArm(a: Arm, rep: number): Promise<ArmData> {
  const elapsed = ELAPSED_S[(rep - 1) % ELAPSED_S.length]!;
  const stack = defaultOpts();
  let attempts: Attempt[] = [];
  const stop = { v: false };
  return runLoadArm({
    stack,
    baseS: scaled(MIGRATION_AT_S) - Math.ceil(elapsed),
    tailS: TAIL_S,
    scenario: async ({ stack: s, load, until }) => {
      const blockerAt = load.t();
      const lr = longReaders(s, load, stop);
      await until(blockerAt + elapsed * 1000);
      attempts = await migrate(s, load, a, `c${rep}`);
      stop.v = true;
      await lr;
      const first = attempts[0]!;
      const last = attempts[attempts.length - 1]!;
      const waits = attempts.map((x) => Math.round(x.endMs - x.startMs));
      return {
        blockerAt,
        alterStart: first.startMs,
        alterEnd: last.endMs,
        alterOutcome: last.outcome === "committed" ? "committed" : `gave up: ${last.outcome}`,
        extra: {
          rep_elapsed_s_of_long_reader_at_start: elapsed,
          attempts: attempts.length,
          attempt_outcomes: attempts.map((x) => x.outcome).join(", "),
          attempt_waits_ms: waits.join(", "),
          time_to_commit_s: Math.round((last.endMs - first.startMs) / 100) / 10,
        },
      };
    },
  });
}

function check(a: Arm, d: ArmData, m: Record<string, number | string>): string[] {
  const dev: string[] = [];
  if (m.alter_outcome !== "committed") dev.push(`migration did not commit (${m.alter_outcome})`);
  const w = windowsOf(d);
  if (a.lockTimeoutMs === 0) {
    const remaining = SLEEP_S - Number(m.rep_elapsed_s_of_long_reader_at_start);
    const wall = (w.alterEnd - w.alterStart) / 1000;
    if (Math.abs(wall - remaining) > 1) dev.push(`one-shot waited ${wall.toFixed(1)} s, expected about ${remaining} s (the long reader's remainder)`);
  } else {
    const waits = String(m.attempt_waits_ms).split(", ").map(Number);
    const worstFailed = Math.max(0, ...waits.slice(0, -1));
    if (worstFailed > a.lockTimeoutMs + 500) dev.push(`a failed attempt waited ${worstFailed} ms against lock_timeout ${a.lockTimeoutMs}`);
  }
  return dev;
}

async function leakTest(): Promise<TestResult> {
  const o = defaultOpts(["pg", "pgb"]);
  o.pgb = { ...PGB_DEFAULTS, poolSize: 1 };
  const s = new Stack(o);
  const m: Record<string, number | string> = {};
  const dev: string[] = [];
  try {
    await s.up();
    const conn = async () => {
      const c = new Client({ host: "127.0.0.1", port: s.p.pgb, user: "app_reader", password: process.env.PVLAB_LOCAL_DB_PASSWORD ?? "", database: "lqdb", connectionTimeoutMillis: 5000 });
      c.on("error", () => {});
      await c.connect();
      return c;
    };
    const sess: string[] = [];
    const loc: string[] = [];
    for (let r = 0; r < REPS; r++) {
      const a = await conn();
      await a.query("set lock_timeout = '1234ms'");
      await a.end();
      await sleep(100);
      const b = await conn();
      sess.push(String((await b.query("show lock_timeout")).rows[0]?.lock_timeout));
      await b.query("reset lock_timeout");
      await b.end();
      await sleep(100);
      const a2 = await conn();
      await a2.query("begin");
      await a2.query("set local lock_timeout = '1234ms'");
      await a2.query("commit");
      await a2.end();
      await sleep(100);
      const b2 = await conn();
      loc.push(String((await b2.query("show lock_timeout")).rows[0]?.lock_timeout));
      await b2.end();
      await sleep(100);
    }
    m.next_client_sees_after_session_set_per_rep = triple(sess);
    m.next_client_sees_after_set_local_per_rep = triple(loc);
    m.pgbouncer_default_pool_size = 1;
    if (!sess.every((x) => x === "1234ms")) dev.push("SET lock_timeout did not carry to the next client on every repetition");
    if (!loc.every((x) => x === "0")) dev.push("SET LOCAL carried to the next client");
  } finally {
    await s.down();
  }
  return {
    id: `${ID}-set-leak`,
    title: "SET lock_timeout through PgBouncer in transaction mode: does the next client inherit it",
    status: dev.length ? "fail" : "pass",
    detail: dev.length ? dev.join("; ") : "session-level SET carried to the next client of the same server connection; SET LOCAL did not",
    measurements: m,
  };
}

const mod: TestModule = {
  id: ID,
  title: "safe-migration recipe: short lock_timeout with retry versus one shot",
  where: "local",
  requires: [],
  destructive: true,
  async run(_ctx: Ctx): Promise<TestResult[]> {
    const why = await skipReason();
    if (why) return [{ id: ID, title: this.title, status: "skip", detail: why }];
    const out: TestResult[] = [];
    const only = (process.env.LQ04_ARMS ?? "").split(",").filter(Boolean);
    try {
      for (const a of ARMS) {
        if (only.length && !only.includes(a.id)) continue;
        for (let rep = 1; rep <= REPS; rep++) {
          const id = `${ID}-${a.id}-r${rep}`;
          try {
            const d = await runArm(a, rep);
            const m = armMeasurements(d);
            const dev = check(a, d, m);
            out.push({
              id,
              title: `migration shape ${a.id}, repetition ${rep} of ${REPS}`,
              status: dev.length ? "fail" : "pass",
              detail: dev.length ? `deviations: ${dev.join("; ")}` : `committed after ${m.attempts} attempt(s) in ${m.time_to_commit_s} s`,
              measurements: m,
              evidence: armEvidence(d, 5, 15),
            });
          } catch (e) {
            out.push({ id, title: `migration shape ${a.id}, repetition ${rep}`, status: "fail", detail: `threw: ${(e as Error).message}` });
          }
        }
      }
      if (!only.length || only.includes("set-leak")) {
        try {
          out.push(await leakTest());
        } catch (e) {
          out.push({ id: `${ID}-set-leak`, title: "SET lock_timeout through PgBouncer", status: "fail", detail: `threw: ${(e as Error).message}` });
        }
      }
    } finally {
      await removeNetwork();
    }
    return out;
  },
};

export default mod;
