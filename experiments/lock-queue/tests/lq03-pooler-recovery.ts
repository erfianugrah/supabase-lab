/**
 * LQ03 - does the pooler recover after the lock clears, without a restart?
 *
 * The report behind this module: after a long lock cleared, a pooler stayed
 * unusable until it was restarted. The question here is whether PgBouncer in
 * front of PostgREST and a second role's pool can be put in that state by the
 * lock alone, and, if not, how long the recovery takes and what stretches it.
 * "Wedged" is read off four things, none of which involves a restart: requests
 * sent after the lock cleared that are errors or slow, PgBouncer's waiting
 * clients and server states after the load stops, Postgres backends still
 * waiting for the lock, and 20 fresh requests per path at the end.
 *
 * Same stack, load and timeline as LQ02 (20 req/s PostgREST, 10 req/s through
 * PgBouncer, a blocker holding ACCESS SHARE, an ALTER with no lock_timeout
 * waiting behind it) with three differences:
 *   - the lock is held 30 s after the ALTER starts, and PgBouncer's
 *     query_wait_timeout is 10 s, so waiting clients are cut off by the pooler
 *     before the lock clears;
 *   - Postgres max_connections is 40 (default 100), so abandoned work can
 *     reach the server limit;
 *   - the clients differ per arm: patient (60 s client timeout, nothing gives
 *     up) or impatient (3 s: an HTTP request is aborted, a pool client
 *     destroys its connection with the query still running).
 *
 * Arms (LQ_REPS repetitions, a fresh stack each, nothing restarted inside an
 * arm):
 *   qwt10-patient              query_wait_timeout 10, patient clients, 90 s after the lock
 *   qwt10-impatient3s          query_wait_timeout 10, impatient clients (3 s)
 *   qwt10-impatient3s-login1   as the previous, server_login_retry 1 (default 15)
 *   qt5-patient                query_timeout 5 (PgBouncer cancels queries running over 5 s), patient clients
 *
 * Not measured: Supavisor (the hosted pooler in the reports; its code is not
 * PgBouncer's), a hosted project, connection counts above this stack's 40,
 * PgBouncer session or statement mode, a lock held for minutes.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { REPS, armEvidence, armMeasurements, runLoadArm, scaled, windowsOf, type ArmData } from "../lib/arm";
import { runAlter, startBlocker } from "../lib/pgops";
import { PGB_DEFAULTS, defaultOpts, removeNetwork, skipReason } from "../lib/stack";

const ID = "LQ03";

interface Arm {
  id: string;
  clientTimeoutMs: number;
  queryWaitTimeout: number;
  queryTimeout: number;
  serverLoginRetry: number;
  tailS: number;
}

const ARMS: Arm[] = [
  { id: "qwt10-patient", clientTimeoutMs: 60_000, queryWaitTimeout: 10, queryTimeout: 0, serverLoginRetry: 15, tailS: 90 },
  { id: "qwt10-impatient3s", clientTimeoutMs: 3000, queryWaitTimeout: 10, queryTimeout: 0, serverLoginRetry: 15, tailS: 45 },
  { id: "qwt10-impatient3s-login1", clientTimeoutMs: 3000, queryWaitTimeout: 10, queryTimeout: 0, serverLoginRetry: 1, tailS: 45 },
  { id: "qt5-patient", clientTimeoutMs: 60_000, queryWaitTimeout: 30, queryTimeout: 5, serverLoginRetry: 15, tailS: 45 },
];

const BASE_S = scaled(10);
const BLOCKER_ONLY_S = scaled(3);
const HOLD_S = scaled(30);

async function runArm(a: Arm, rep: number): Promise<ArmData> {
  const stack = defaultOpts();
  stack.maxConnections = 40;
  stack.pgb = { ...PGB_DEFAULTS, queryWaitTimeout: a.queryWaitTimeout, queryTimeout: a.queryTimeout, serverLoginRetry: a.serverLoginRetry };
  return runLoadArm({
    stack,
    load: { clientTimeoutMs: a.clientTimeoutMs },
    baseS: BASE_S,
    tailS: scaled(a.tailS),
    scenario: async ({ stack: s, load, until }) => {
      const blockerAt = load.t();
      const b = await startBlocker(s, load, (BLOCKER_ONLY_S + HOLD_S) * 1000);
      await until(blockerAt + BLOCKER_ONLY_S * 1000);
      const r = await runAlter(s, load, { col: `c${rep}` });
      await b.done;
      return { blockerAt, alterStart: r.startMs, alterEnd: r.endMs, alterOutcome: r.outcome };
    },
  });
}

/** What "recovered without a restart" means here; a miss is recorded, not retried. */
function check(d: ArmData, m: Record<string, number | string>): string[] {
  const dev: string[] = [];
  if (!String(m.alter_outcome).startsWith("committed")) dev.push(`ALTER did not commit (${m.alter_outcome})`);
  for (const kind of ["rest", "pool"] as const) {
    if (Number(m[`${kind}_errors_in_final_10s`]) > 0) dev.push(`${kind}: failed requests in the last 10 s of the run`);
    if (Number(m[`${kind}_bad_in_final_10s`]) > 0) dev.push(`${kind}: failed or over-1.5 s requests in the last 10 s of the run`);
    const fin = Number(m[`final_${kind}_ok_of_20`]);
    if (Number.isFinite(fin) && fin < 20) dev.push(`${kind}: ${fin} of 20 final requests answered`);
  }
  const lw = windowsOf(d);
  const endSamples = d.samples.filter((s) => s.t > lw.runEnd - 5000);
  if (endSamples.some((s) => (s.pg?.lock_waiting ?? 0) > 0)) dev.push("Postgres backends still waiting for a lock in the last 5 s");
  if (endSamples.some((s) => (s.auth?.cl_waiting ?? 0) > 0 || (s.reader?.cl_waiting ?? 0) > 0)) dev.push("PgBouncer clients still waiting in the last 5 s");
  return dev;
}

const mod: TestModule = {
  id: ID,
  title: "pooler recovery after a long lock, no restart",
  where: "local",
  requires: [],
  destructive: true,
  async run(_ctx: Ctx): Promise<TestResult[]> {
    const why = await skipReason();
    if (why) return [{ id: ID, title: this.title, status: "skip", detail: why }];
    const out: TestResult[] = [];
    const only = (process.env.LQ03_ARMS ?? "").split(",").filter(Boolean);
    try {
      for (const a of ARMS) {
        if (only.length && !only.includes(a.id)) continue;
        for (let rep = 1; rep <= REPS; rep++) {
          const id = `${ID}-${a.id}-r${rep}`;
          try {
            const d = await runArm(a, rep);
            const m = armMeasurements(d);
            const dev = check(d, m);
            out.push({
              id,
              title: `pooler recovery, arm ${a.id}, repetition ${rep} of ${REPS}`,
              status: dev.length ? "fail" : "pass",
              detail: dev.length
                ? `not recovered by the end of the run: ${dev.join("; ")}`
                : `recovered without a restart; last failed request sent ${m.rest_last_error_sent_s_after_end} s (PostgREST) and ${m.pool_last_error_sent_s_after_end} s (PgBouncer role) after the ALTER ended`,
              measurements: m,
              evidence: armEvidence(d, 5, 45),
            });
          } catch (e) {
            out.push({ id, title: `pooler recovery, arm ${a.id}, repetition ${rep}`, status: "fail", detail: `threw: ${(e as Error).message}` });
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
