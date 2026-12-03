/**
 * LQ02 - the queue-behind effect: while an ALTER TABLE waits for its ACCESS
 * EXCLUSIVE lock, readers that arrive afterwards queue behind it, although
 * the lock the reader holding the table is also compatible with them.
 *
 * What the documents say (read 2026-12-03): the PostgreSQL 17 explicit-locking
 * page says ACCESS SHARE "Conflicts with the ACCESS EXCLUSIVE lock mode only"
 * and that "Only an ACCESS EXCLUSIVE lock blocks a SELECT". That page has no
 * sentence about a queue of waiting requests. The lock manager README
 * (src/backend/storage/lmgr/README, REL_17_STABLE) says a request that cannot
 * be granted joins the wait queue, normally at its end, and "conflicting
 * requests are granted in order of arrival". Reading those together: a long
 * reader holding ACCESS SHARE does not block other readers, but an ALTER
 * that queues for ACCESS EXCLUSIVE behind it blocks every reader that comes
 * after the ALTER until the ALTER is granted or gives up. That reading is
 * what this module measures.
 *
 * Stack: Postgres 17, PgBouncer (transaction mode, pool 10 per login role),
 * PostgREST (pool 20, acquisition timeout 10 s) - see lib/stack.ts. Load:
 * 20 req/s through PostgREST (anon role) and 10 req/s through PgBouncer as a
 * second role (own pool), both single-row primary-key reads of lq_items, open
 * loop, client timeout 60 s ("patient clients": no client gives up).
 *
 * Timeline per run (seconds, SCALE 1): load alone 12; a blocker holds ACCESS
 * SHARE (`select count(*), pg_sleep(25) from lq_items`) from 12; the ALTER
 * starts at 17 and the blocker ends at 37, so the ALTER waits 20 s unless a
 * lock_timeout ends it earlier; 30 s of load after the migration ends.
 *
 * Arms (each repeated LQ_REPS times, a fresh stack each time):
 *   control      no blocker, no migration (same windows, for noise)
 *   hold20       ALTER with no lock_timeout, waits 20 s for the blocker
 *   lt2s         ALTER with set local lock_timeout 2 s (fails at 2 s; the
 *                blocker keeps running to 37 s)
 *   hold20-st3   as hold20, with statement_timeout 3 s on the roles anon and
 *                app_reader (anon's 3 s is the hosted default recorded by
 *                data-api-capacity DC03a; app_reader's is set here)
 *
 * Not measured: PostgREST and PgBouncer timeouts other than the ones above,
 * writes through PostgREST, a hosted project, Supavisor.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { REPS, armEvidence, armMeasurements, runLoadArm, scaled, windowsOf, type ArmData } from "../lib/arm";
import { startBlocker, runAlter } from "../lib/pgops";
import { defaultOpts, removeNetwork, skipReason } from "../lib/stack";
import { sentIn, summarize } from "../lib/stats";

const ID = "LQ02";

interface Arm {
  id: string;
  lockTimeoutMs: number;
  holdAfterS: number;
  readerStatementTimeoutMs?: number;
  control?: boolean;
}

const ARMS: Arm[] = [
  { id: "control", lockTimeoutMs: 0, holdAfterS: 20, control: true },
  { id: "hold20", lockTimeoutMs: 0, holdAfterS: 20 },
  { id: "lt2s", lockTimeoutMs: 2000, holdAfterS: 20 },
  { id: "hold20-st3", lockTimeoutMs: 0, holdAfterS: 20, readerStatementTimeoutMs: 3000 },
];

const BASE_S = scaled(12);
const BLOCKER_ONLY_S = scaled(5);
const TAIL_S = scaled(30);

async function runArm(a: Arm, rep: number): Promise<ArmData> {
  const stack = defaultOpts();
  stack.readerStatementTimeoutMs = a.readerStatementTimeoutMs;
  const hold = scaled(a.holdAfterS);
  return runLoadArm({
    stack,
    baseS: BASE_S,
    tailS: TAIL_S,
    scenario: async ({ stack: s, load, until }) => {
      const blockerAt = load.t();
      if (a.control) {
        const alterStart = blockerAt + BLOCKER_ONLY_S * 1000;
        const alterEnd = alterStart + hold * 1000;
        await until(alterEnd);
        return { blockerAt, alterStart, alterEnd, alterOutcome: "none (control)" };
      }
      const b = await startBlocker(s, load, (BLOCKER_ONLY_S + hold) * 1000);
      await until(blockerAt + BLOCKER_ONLY_S * 1000);
      const r = await runAlter(s, load, { lockTimeoutMs: a.lockTimeoutMs, col: `c${rep}` });
      await b.done;
      return { blockerAt, alterStart: r.startMs, alterEnd: r.endMs, alterOutcome: r.outcome };
    },
  });
}

/** Expectations stated before the run; a miss is a recorded finding, not a retry. */
function check(a: Arm, d: ArmData, m: Record<string, number | string>): string[] {
  const dev: string[] = [];
  const w = windowsOf(d);
  const bo = (k: "rest" | "pool") => summarize(sentIn(d.recs, k, w.blockerAt, w.alterStart));
  if (bo("rest").ok !== bo("rest").n || bo("pool").ok !== bo("pool").n) dev.push("a reader failed while the blocker alone held ACCESS SHARE");
  if (a.control) {
    if (Number(m.rest_bad_sent_after_end) + Number(m.pool_bad_sent_after_end) > 0) dev.push("control: bad requests after the idle window");
    return dev;
  }
  const out = String(m.alter_outcome);
  if (a.lockTimeoutMs === 0 && !out.startsWith("committed")) dev.push(`no lock_timeout: ALTER did not commit (${out})`);
  if (a.lockTimeoutMs > 0 && !out.includes("55P03")) dev.push(`lock_timeout ${a.lockTimeoutMs} ms: ALTER did not fail with 55P03 (${out})`);
  const baseRate = Number(m.rest_sent_total) > 0 ? 20 : 0;
  if (baseRate && Number(m.rest_ok_ended_per_s_in_block) > 0.5 * baseRate && a.lockTimeoutMs === 0) dev.push("rest: more than half the arrival rate still answered 200 per second while the ALTER waited");
  return dev;
}

const mod: TestModule = {
  id: ID,
  title: "queue behind a waiting ACCESS EXCLUSIVE: PostgREST, PgBouncer pools, recovery",
  where: "local",
  requires: [],
  destructive: true,
  async run(_ctx: Ctx): Promise<TestResult[]> {
    const why = await skipReason();
    if (why) return [{ id: ID, title: this.title, status: "skip", detail: why }];
    const out: TestResult[] = [];
    const only = (process.env.LQ02_ARMS ?? "").split(",").filter(Boolean);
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
              title: `queue behind ALTER, arm ${a.id}, repetition ${rep} of ${REPS}`,
              status: dev.length ? "fail" : "pass",
              detail: dev.length ? `deviations from the stated expectations: ${dev.join("; ")}` : `ALTER ${m.alter_outcome}; expectations held`,
              measurements: m,
              evidence: armEvidence(d),
            });
          } catch (e) {
            out.push({ id, title: `queue behind ALTER, arm ${a.id}, repetition ${rep}`, status: "fail", detail: `threw: ${(e as Error).message}` });
          }
        }
      }
    } finally {
      await removeNetwork();
    }
    return out;
  },
};

export default mod;
