/**
 * RS01 - what PostgREST does with an RPC that raises SQLSTATE 40001 itself.
 *
 * The claim under test (unverified when this module was written):
 * PostgREST treats 40001 as transient and retries the transaction, so a
 * function that raises 40001 as a business "try again" signal loops. The
 * source says the retry is in hasql-transaction's `inRetryingTransaction`
 * (an unbounded `fix` loop that retries SQLSTATE 40001; the 12.2.12, 13.0.8 and
 * 14.18 binaries carry hasql-transaction 1.0.1.4) and that PostgREST v16.0
 * calls `transactionNoRetry` instead. This module measures it per version.
 *
 * Per PostgREST version, on one fresh Postgres:
 *
 *   a   POST rs_raise_40001 (raises on every entry). The client gives up after
 *       5 s; the counter (a sequence, not rolled back) is read at that moment
 *       and for 8 s after, then PostgREST is killed. n = RS_TRIALS (3). Counts
 *       cross-checked three ways: the sequence, `ERROR:  try again` lines in
 *       the server log, and pg_stat_database.xact_rollback. An unrelated
 *       request during the loop.
 *   b   POST rs_flaky with k = 5 and k = 100 (fails the first k entries, then
 *       succeeds): the status and latency the client sees, and the entries.
 *   c   GET rs_get_raise_40001 (STABLE, read-only transaction, no counter):
 *       counted from the log and xact_rollback.
 *   d   what ends a loop: a raw TCP socket closed by the client; terminating
 *       the Postgres backend; statement_timeout (anon: 3 s) as a bound.
 *   f   pool of 2 connections, two looping requests whose clients are gone,
 *       then an unrelated request with a 3 s pool acquisition timeout.
 *   e   (platform version only, 1 run) the loop observed for 120 s with the
 *       client waiting the whole time, server logging at `fatal` so the loop
 *       does not fill the Docker host.
 *
 * Pass band: the source-derived expectation per version (retry up to 14.x, no
 * retry from 16.0). A deviation is recorded in `detail`, not retried.
 *
 * Not measured: the managed API gateway in front of PostgREST (a request that
 * never answers is cut there; data-api-capacity DC12 has its timeouts), a
 * hosted project, GET with a read-write function, other isolation levels.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { PLATFORM_VERSION, selectVersions, type VersionSpec } from "../lib/versions";
import { API_NAME, apiBackends, attemptsNow, call, callRaw, docker, resetAttempts, skipReason, sleep, terminateApiBackends, withStack, type Stack } from "../lib/rig";
import { backendCell, logCell, runBounded, runLoop } from "../lib/trial";
import { bodyCode, flatFrom, perSecond, range, replyCell, stillGrowing, verdict } from "../lib/measure";

const ID = "RS01";
const TRIALS = Number(process.env.RS_TRIALS ?? "3");

async function runVersion(spec: VersionSpec): Promise<TestResult> {
  const m: Record<string, string | number> = {};
  const dev: string[] = [];
  const expect = (label: string, cond: boolean) => {
    if (!cond) dev.push(label);
  };

  await withStack(spec, async (s: Stack) => {
    m.postgrest_reports = (await docker(["run", "--rm", "--memory", "256m", spec.ref, "postgrest", "--version"])).out.trim();
    m.source_expectation = spec.retriesOn40001 ? "retries 40001 (calls transaction)" : "does not retry 40001 (calls transactionNoRetry)";

    // ---- a: an RPC that always raises 40001
    const ats: number[] = [];
    const tails: number[] = [];
    for (let i = 1; i <= TRIALS; i++) {
      const r = await runLoop(s, { path: "/rpc/rs_raise_40001", abortMs: 5000, tailMs: 8000, probePing: true, cpu: i === 1, maxAttempts: 60_000 });
      m[`a${i}_client`] = replyCell(r.reply);
      m[`a${i}_attempts_when_client_ended`] = r.attemptsAtAbort;
      m[`a${i}_attempts_in_tail`] = r.tailAttempts;
      m[`a${i}_tail_observed_ms`] = r.tailMs;
      m[`a${i}_loop_still_running_at_end_of_tail`] = stillGrowing(r.series, 1) ? "yes" : "no";
      m[`a${i}_request_backends_at_end_of_tail`] = backendCell(r.backends);
      m[`a${i}_attempts_total_by_sequence`] = r.d.attempts;
      m[`a${i}_error_lines_in_log`] = logCell(r.d, r.d.errLines);
      m[`a${i}_xact_rollback_delta`] = r.d.rollbacks;
      if (r.pingDuring) m[`a${i}_unrelated_request_2s_into_the_tail`] = replyCell(r.pingDuring);
      if (r.pgCpu !== undefined && spec.retriesOn40001) m[`a${i}_cpu_pct_postgres_and_postgrest_2s_into_the_tail`] = `${r.pgCpu} and ${r.apiCpu}`;
      ats.push(r.attemptsAtAbort);
      tails.push(r.tailAttempts);
      if (spec.retriesOn40001) {
        expect(`a${i}: the client did not get an answer in 5 s`, r.reply.kind === "client_timeout");
        expect(`a${i}: the counter kept rising after the client gave up`, r.tailAttempts >= 50);
        expect(`a${i}: attempts exceed 50 in 5 s`, r.attemptsAtAbort >= 50);
      } else {
        expect(`a${i}: HTTP 500 with code 40001`, r.reply.kind === "response" && r.reply.status === 500 && bodyCode(r.reply.body) === "40001");
        expect(`a${i}: exactly one entry`, r.d.attempts === 1 && r.tailAttempts === 0);
      }
      if (spec.retriesOn40001) {
        const rate = perSecond(r.attemptsAtAbort, 5000);
        if (rate !== null) m[`a${i}_attempts_per_s_first_5s`] = rate;
        const flat = flatFrom(r.series);
        if (flat >= 0) m[`a${i}_tail_flat_from_sample`] = flat;
      }
    }
    m.a_attempts_when_client_ended_range = range(ats);
    m.a_attempts_in_tail_range = range(tails);

    // ---- b: bounded failures, the client's view of the retry
    for (const k of [5, 100]) {
      await s.startApi();
      const r = await runBounded(s, "/rpc/rs_flaky", JSON.stringify({ k }), 30_000);
      m[`b_k${k}_client`] = replyCell(r.reply);
      m[`b_k${k}_entries_by_sequence`] = r.d.attempts;
      m[`b_k${k}_error_lines_in_log`] = logCell(r.d, r.d.errLines);
      if (spec.retriesOn40001) {
        expect(`b k=${k}: HTTP 200`, r.reply.kind === "response" && r.reply.status === 200);
        expect(`b k=${k}: ${k + 1} entries`, r.d.attempts === k + 1);
      } else {
        expect(`b k=${k}: HTTP 500 code 40001`, r.reply.kind === "response" && r.reply.status === 500 && bodyCode(r.reply.body) === "40001");
        expect(`b k=${k}: one entry`, r.d.attempts === 1);
      }
    }

    // ---- c: GET of a STABLE function (read-only transaction); no counter, so log lines and rollbacks count
    {
      const r = await runLoop(s, { path: "/rpc/rs_get_raise_40001", method: "GET", abortMs: 3000, tailMs: 0 });
      m.c_get_client = replyCell(r.reply);
      m.c_get_error_lines_in_log = logCell(r.d, r.d.errLines);
      m.c_get_xact_rollback_delta = r.d.rollbacks;
      if (spec.retriesOn40001) expect("c: GET loops (more than 50 rollbacks in 3 s)", r.d.rollbacks > 50);
      else expect("c: GET fails once (one rollback)", r.d.rollbacks === 1);
    }

    // ---- d: what ends a loop
    if (spec.retriesOn40001) {
      // d1: the client closes a raw TCP socket after 2 s
      await s.startApi();
      await resetAttempts(s);
      await sleep(300);
      const raw = await callRaw("/rpc/rs_raise_40001", 2000);
      const n0 = await attemptsNow(s);
      await sleep(3000);
      const n1 = await attemptsNow(s);
      m.d1_raw_socket_closed_by_client_at_2s_attempts_then = n0;
      m.d1_raw_socket_attempts_in_next_3s = n1 - n0;
      m.d1_raw_socket_response_bytes_received = raw.received;
      expect("d1: loop continues after a raw socket close", n1 - n0 >= 50);
      // d2: terminate the backend
      const killed = await terminateApiBackends(s);
      const t0 = await attemptsNow(s);
      await sleep(2000);
      const t1 = await attemptsNow(s);
      m.d2_backends_terminated = killed;
      m.d2_attempts_in_2s_after_terminate = t1 - t0;
      m.d2_request_backends_after = backendCell(await apiBackends(s));
      expect("d2: terminating the backend ends the loop", t1 - t0 <= 5 && killed >= 1);
      // d3: a new request after the termination (is the API serving?)
      const ping = await call("/rpc/rs_ping", { timeoutMs: 5000 });
      m.d3_unrelated_request_after_terminate = replyCell(ping);
      // d4: PostgREST killed
      await s.stopApi();
      await sleep(1500);
      const k0 = await attemptsNow(s);
      await sleep(1500);
      const k1 = await attemptsNow(s);
      m.d4_attempts_in_1500ms_after_postgrest_killed = k1 - k0;
      m.d4_request_backends_after = backendCell(await apiBackends(s));
    } else {
      m.d_note = "no loop to end on this version (the request fails at the first 40001)";
    }

    // ---- f: pool of 2, two looping requests whose clients are gone, then an unrelated request
    const fcells: string[] = [];
    for (let i = 1; i <= TRIALS; i++) {
      await s.startApi({ PGRST_DB_POOL: "2", PGRST_DB_POOL_ACQUISITION_TIMEOUT: "3" });
      await resetAttempts(s);
      const loops = await Promise.all([call("/rpc/rs_raise_40001", { timeoutMs: 1000 }), call("/rpc/rs_raise_40001", { timeoutMs: 1000 })]);
      await sleep(1500);
      const ping = await call("/rpc/rs_ping", { timeoutMs: 15_000 });
      const cell = replyCell(ping);
      fcells.push(cell);
      m[`f${i}_two_requests`] = loops.map(replyCell).join(" | ");
      m[`f${i}_unrelated_request_with_pool_2`] = cell;
      m[`f${i}_request_backends`] = backendCell(await apiBackends(s));
      if (spec.retriesOn40001) expect(`f${i}: the unrelated request was refused while two dead-client loops hold the pool`, ping.kind === "response" && ping.status !== 200);
      else expect(`f${i}: the unrelated request was served`, ping.kind === "response" && ping.status === 200);
    }

    // ---- e: long observation, server logging at fatal so the loop does not fill the Docker host.
    //   e_gone: the client gives up at 5 s; the counter is read at 30, 60, 90 and 120 s from the start, every retrying version.
    //   e_wait: the client waits the whole time (120 s, answer window 125 s); platform version only, one run.
    if (spec.retriesOn40001) {
      await s.setServer({ log_min_messages: "fatal" });
      await s.startApi();
      await resetAttempts(s);
      await sleep(300);
      const t0 = performance.now();
      const gone = await call("/rpc/rs_raise_40001", { timeoutMs: 5000 });
      m.e_gone_client = replyCell(gone);
      for (const at of [30, 60, 90, 120]) {
        const wait = at * 1000 - (performance.now() - t0);
        if (wait > 0) await sleep(wait);
        m[`e_gone_attempts_at_${at}s`] = await attemptsNow(s);
      }
      m.e_gone_backends_at_120s = backendCell(await apiBackends(s));
      expect("e_gone: the counter was still rising between 90 s and 120 s, 115 s after the client left", (m.e_gone_attempts_at_120s as number) > (m.e_gone_attempts_at_90s as number));
      if (spec.v === PLATFORM_VERSION || process.env.RS_LONG === "all") {
        await s.startApi();
        await resetAttempts(s);
        await sleep(300);
        const total = 120_000;
        const pending = call("/rpc/rs_raise_40001", { timeoutMs: total + 5000 });
        const w0 = performance.now();
        for (const at of [30, 60, 90, 120]) {
          const wait = at * 1000 - (performance.now() - w0);
          if (wait > 0) await sleep(wait);
          m[`e_wait_attempts_at_${at}s`] = await attemptsNow(s);
        }
        m.e_wait_backends_at_120s = backendCell(await apiBackends(s));
        m.e_wait_client_at_125s = replyCell(await pending);
        expect("e_wait: the counter was still rising between 90 s and 120 s", (m.e_wait_attempts_at_120s as number) > (m.e_wait_attempts_at_90s as number));
        expect("e_wait: no answer within 120 s", String(m.e_wait_client_at_125s).startsWith("client timeout"));
      }
      await s.stopApi();
      await s.resetServer(["log_min_messages"]);
    }
  });

  const v = verdict(
    dev,
    spec.retriesOn40001
      ? "the request transaction is retried on 40001 without a bound: no answer, the loop outlives the client"
      : "40001 raised by the function reaches the client as HTTP 500 with code 40001 after one entry",
  );
  return {
    id: `${ID}-v${spec.v}`,
    title: `RPC raising 40001 behind PostgREST ${spec.v}`,
    status: v.status,
    detail: v.detail,
    measurements: m,
  };
}

const mod: TestModule = {
  id: ID,
  title: "RPC that raises 40001: retry behaviour per PostgREST version",
  where: "local",
  requires: [],
  destructive: true,
  // A hang (a promise that never settles) abandons this module only and still writes the artifact.
  timeoutMs: 5_400_000,
  async run(_ctx: Ctx): Promise<TestResult[]> {
    const why = await skipReason();
    if (why) return [{ id: ID, title: this.title, status: "skip", detail: why }];
    const out: TestResult[] = [];
    for (const spec of selectVersions()) {
      try {
        out.push(await runVersion(spec));
      } catch (e) {
        await docker(["rm", "-f", API_NAME]);
        out.push({ id: `${ID}-v${spec.v}`, title: this.title, status: "fail", detail: `threw: ${(e as Error).message}` });
      }
    }
    return out;
  },
};

export default mod;
