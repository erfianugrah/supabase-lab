/**
 * RS04 - contrast: what separates a 40001 the retry is for from one that
 * loops, and what stops the loop.
 *
 * Per PostgREST version, one fresh Postgres:
 *
 *   codes     POST an RPC that raises with each SQLSTATE below (a counter
 *             entry before the raise): the client's status and body code, and
 *             the entries. A code that is retried shows no answer inside the
 *             client's 2.5 s and a counter that keeps rising; anything else
 *             answers once. 40001 (the one code hasql-transaction 1.0.1.4
 *             retries, per its source), 40P01 (retried from hasql-transaction
 *             1.1 per its changelog, so not by these binaries), 40000 (same
 *             class, not retried),
 *             P0001 (RAISE's default), PT402 (PostgREST's PT + HTTP status),
 *             PGRST (custom error, JSON message and detail), 23505, 55P03,
 *             57014; and rs_wrap_catch, which raises 40001 inside a nested
 *             block, catches it and re-raises PT409.
 *   skew      a genuine SERIALIZABLE conflict (write skew) between two
 *             simultaneous requests, each sleeping 1 s between its read and its
 *             write; the entries show how many attempts the loser made.
 *   rr        a genuine REPEATABLE READ conflict: a request updates a row an
 *             open transaction in another session updated and then commits
 *             (SQLSTATE 40001, "could not serialize access due to concurrent
 *             update").
 *
 * The function-level `SET default_transaction_isolation` is what puts skew and
 * rr at those levels; each 200 body carries `current_setting('transaction_isolation')`
 * so a version that ignored it shows. n = RS_TRIALS (3).
 *
 * Pass band: source-derived. Retrying versions loop on a function-raised 40001
 * only and absorb a genuine conflict (both requests 200); from 16.0 each of
 * those is one HTTP 500 with code 40001 and the entries show one attempt.
 *
 * Not measured: 40001 raised at COMMIT by anything other than SSI, deadlocks
 * between real sessions (40P01 is raised by the function here, not detected),
 * PostgREST's mapping of every SQLSTATE to a status (only the codes above).
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { selectVersions, type VersionSpec } from "../lib/versions";
import { API_NAME, attemptsNow, call, docker, resetAttempts, skipReason, sleep, withStack, type Stack } from "../lib/rig";
import { bodyCode, replyCell, verdict, type Reply } from "../lib/measure";

const ID = "RS04";
const TRIALS = Number(process.env.RS_TRIALS ?? "3");

interface CodeArm {
  tag: string;
  path: string;
  body: string;
  /**
   * The retrying versions' hasql-transaction (1.0.1.4 in the 12.2.12, 13.0.8 and 14.18 binaries) retries this SQLSTATE:
   * 40001 only; the 40P01 retry arrived in hasql-transaction 1.1.
   */
  retriedBySource: boolean;
}

const rsRaise = (code: string): CodeArm => ({ tag: code, path: "/rpc/rs_raise", body: JSON.stringify({ code }), retriedBySource: code === "40001" });

const CODES: CodeArm[] = [
  rsRaise("40001"),
  rsRaise("40P01"),
  rsRaise("40000"),
  rsRaise("P0001"),
  rsRaise("PT402"),
  { tag: "PGRST", path: "/rpc/rs_raise_pgrst", body: "{}", retriedBySource: false },
  rsRaise("23505"),
  rsRaise("55P03"),
  rsRaise("57014"),
  { tag: "wrap_catch_to_PT409", path: "/rpc/rs_wrap_catch", body: "{}", retriedBySource: false },
];

const isoOf = (r: Reply): string => {
  if (r.kind !== "response" || r.status !== 200) return "";
  try {
    return String(JSON.parse(r.body ?? '""')).split(":").pop() ?? "";
  } catch {
    return "";
  }
};

async function runVersion(spec: VersionSpec): Promise<TestResult> {
  const m: Record<string, string | number> = {};
  const dev: string[] = [];
  const expect = (label: string, cond: boolean) => {
    if (!cond) dev.push(label);
  };

  await withStack(spec, async (s: Stack) => {
    m.postgrest_reports = (await docker(["run", "--rm", "--memory", "256m", spec.ref, "postgrest", "--version"])).out.trim();

    // ---- codes. A trial that left a loop kills PostgREST (the loop dies with its container) and the next one starts it again.
    let apiUp = false;
    for (const a of CODES) {
      const looping = spec.retriesOn40001 && a.retriedBySource;
      for (let i = 1; i <= TRIALS; i++) {
        if (!apiUp) {
          await s.startApi();
          apiUp = true;
        }
        await resetAttempts(s);
        const r = await call(a.path, { body: a.body, timeoutMs: looping ? 2500 : 6000 });
        const entries = await attemptsNow(s);
        const k = `${a.tag}_${i}`;
        m[`${k}_client`] = replyCell(r);
        m[`${k}_entries`] = entries;
        if (looping) {
          expect(`${a.tag} #${i}: no answer within 2.5 s`, r.kind === "client_timeout");
          expect(`${a.tag} #${i}: entries above 50`, entries >= 50);
        } else {
          expect(`${a.tag} #${i}: answered, once`, r.kind === "response" && entries === 1);
        }
        if (r.kind !== "response") {
          await s.stopApi();
          apiUp = false;
        }
      }
    }
    await s.stopApi();

    // ---- skew: genuine SERIALIZABLE conflict between two simultaneous requests
    await s.startApi();
    for (let i = 1; i <= TRIALS; i++) {
      const c = await s.ctl();
      await c.query("update public.rs_acct set bal = 50");
      await resetAttempts(s);
      await sleep(200);
      const [r1, r2] = await Promise.all([
        call("/rpc/rs_skew", { body: JSON.stringify({ p_id: 1, p_nap: 1.0 }), timeoutMs: 30_000 }),
        call("/rpc/rs_skew", { body: JSON.stringify({ p_id: 2, p_nap: 1.0 }), timeoutMs: 30_000 }),
      ]);
      const entries = await attemptsNow(s);
      const k = `skew_${i}`;
      m[`${k}_requests`] = `${replyCell(r1)} | ${replyCell(r2)}`;
      m[`${k}_entries`] = entries;
      const iso = [r1, r2].map(isoOf).filter(Boolean);
      m[`${k}_isolation_seen_in_200_bodies`] = iso.length ? iso.join(",") : "(no 200 body)";
      const ok200 = [r1, r2].filter((r) => r.kind === "response" && r.status === 200).length;
      const e500 = [r1, r2].filter((r) => r.kind === "response" && r.status === 500 && bodyCode(r.body) === "40001").length;
      if (spec.retriesOn40001) {
        expect(`skew #${i}: both requests 200`, ok200 === 2);
        expect(`skew #${i}: at least 3 entries (the loser ran again)`, entries >= 3);
      } else {
        expect(`skew #${i}: one 200 and one 500 code 40001`, ok200 === 1 && e500 === 1);
        expect(`skew #${i}: 2 entries`, entries === 2);
      }
    }

    // ---- rr: genuine REPEATABLE READ concurrent-update conflict
    for (let i = 1; i <= TRIALS; i++) {
      const c = await s.ctl();
      await c.query("update public.rs_acct set bal = 50");
      await resetAttempts(s);
      const holder = await s.client("postgres");
      try {
        await holder.query("begin");
        await holder.query("update public.rs_acct set bal = bal + 10 where id = 1");
        const pending = call("/rpc/rs_rr_update", { body: JSON.stringify({ p_id: 1 }), timeoutMs: 30_000 });
        await sleep(1500);
        await holder.query("commit");
        const r = await pending;
        const entries = await attemptsNow(s);
        const k = `rr_${i}`;
        m[`${k}_request`] = replyCell(r);
        m[`${k}_entries`] = entries;
        m[`${k}_isolation_seen_in_200_body`] = isoOf(r) || "(no 200 body)";
        if (spec.retriesOn40001) {
          expect(`rr #${i}: HTTP 200`, r.kind === "response" && r.status === 200);
          expect(`rr #${i}: 2 entries`, entries === 2);
        } else {
          expect(`rr #${i}: HTTP 500 code 40001`, r.kind === "response" && r.status === 500 && bodyCode(r.body) === "40001");
          expect(`rr #${i}: 1 entry`, entries === 1);
        }
      } finally {
        await holder.end().catch(() => {});
      }
    }
  });

  const v = verdict(
    dev,
    spec.retriesOn40001
      ? "a function-raised 40001 loops; every other code, 40P01 included, answers once; a genuine conflict is absorbed (both requests 200)"
      : "no code loops; a genuine conflict reaches the client as HTTP 500 with code 40001",
  );
  return { id: `${ID}-v${spec.v}`, title: `Genuine conflicts and other SQLSTATEs, PostgREST ${spec.v}`, status: v.status, detail: v.detail, measurements: m };
}

const mod: TestModule = {
  id: ID,
  title: "Contrast: genuine 40001 vs RAISE 40001 vs other codes",
  where: "local",
  requires: [],
  destructive: true,
  // A hang (a promise that never settles) abandons this module only and still writes the artifact.
  timeoutMs: 3_600_000,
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
