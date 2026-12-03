/**
 * RS03 - does a retried RPC that takes row locks before raising 40001 grow
 * pg_multixact, and by how much per attempt.
 *
 * A MultiXactId is created when a row is locked by more than one transaction
 * (several FOR SHARE or FOR KEY SHARE lockers, or a locker next to an
 * updater). A transaction that locks a row nobody else holds uses its own
 * xid and needs none. So the module runs the same RPC with and without a
 * second locker, rather than assuming one:
 *
 *   A  share_alone       rs_share_raise (FOR SHARE on 10 rows, then raises
 *                        40001), one request, nobody else locking
 *   B  share_held        the same, while a separate session holds FOR SHARE
 *                        on the same 10 rows in an open transaction
 *   B2 keyshare_held     rs_keyshare_raise (FOR KEY SHARE) against a session
 *                        holding FOR KEY SHARE
 *   C  share_two_loops   two simultaneous requests of rs_share_raise, nobody
 *                        else
 *   D  control           the holder session only, no request: what the
 *                        counters do on their own in the same window
 *   E  bounded           (retrying versions) rs_share_flaky with k = 20000
 *                        against a FOR SHARE holder: the request ends by
 *                        itself, so entries and MultiXactIds are exact and the
 *                        SLRU directories have grown enough to see
 *
 * Each arm: the client gives up after 6 s (E: runs to its answer), PostgREST
 * is killed, 2.5 s later the counters are read. n = RS_TRIALS (3). Server
 * logging is set to `fatal` first so the loops do not fill the Docker host
 * (RS02 measures the log); it changes no locking.
 *
 * Counters: MultiXactIds created = the rise of mxid_age(datminmxid) for the
 * postgres database; directory sizes = `du -sb` of pg_multixact/offsets and
 * pg_multixact/members inside the container; entries = the sequence.
 *
 * Computed, not measured: any days-to-limit figure (the measured rate against
 * autovacuum_multixact_freeze_max_age, RS00 reads it). Not measured: what the
 * limit does when reached, vacuum's effect on the directories, a hosted
 * project, another row count per call.
 */
import type { Client } from "pg";
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { selectVersions, type VersionSpec } from "../lib/versions";
import { API_NAME, call, docker, multixactBytes, resetAttempts, skipReason, sleep, snap, walBytes, withStack, type Stack } from "../lib/rig";
import { SETTLE_MS } from "../lib/trial";
import { perItem, range, replyCell } from "../lib/measure";

const ID = "RS03";
const TRIALS = Number(process.env.RS_TRIALS ?? "3");
const WINDOW_MS = 6000;
const FREEZE_MAX = 400_000_000;

interface Arm {
  tag: string;
  path?: string;
  body?: string;
  holder?: "share" | "key share";
  loops: number;
  /** Client gives up after this long. */
  timeoutMs: number;
  retriesOnly?: boolean;
}

const ARMS: Arm[] = [
  { tag: "A_share_alone", path: "/rpc/rs_share_raise", loops: 1, timeoutMs: WINDOW_MS },
  { tag: "B_share_held", path: "/rpc/rs_share_raise", holder: "share", loops: 1, timeoutMs: WINDOW_MS },
  { tag: "B2_keyshare_held", path: "/rpc/rs_keyshare_raise", holder: "key share", loops: 1, timeoutMs: WINDOW_MS },
  { tag: "C_share_two_loops", path: "/rpc/rs_share_raise", loops: 2, timeoutMs: WINDOW_MS },
  { tag: "D_control_holder_only", holder: "share", loops: 0, timeoutMs: WINDOW_MS },
  { tag: "E_bounded_k20000_held", path: "/rpc/rs_share_flaky", body: JSON.stringify({ k: 20000 }), holder: "share", loops: 1, timeoutMs: 240_000, retriesOnly: true },
];

async function holdLocks(s: Stack, mode: "share" | "key share"): Promise<Client> {
  const c = await s.client("postgres");
  await c.query("begin");
  await c.query(`select 1 from public.rs_rows where id between 1 and 10 for ${mode}`);
  return c;
}

async function runArm(s: Stack, a: Arm, m: Record<string, string | number>, i: number): Promise<{ attempts: number; mxid: number }> {
  await s.startApi();
  await resetAttempts(s);
  const holder = a.holder ? await holdLocks(s, a.holder) : undefined;
  await sleep(300);
  const before = await snap(s);
  const dirBefore = await multixactBytes();
  const t0 = performance.now();
  let cell = "(no request)";
  // A rate per second only means something when every request was still running when the client gave up.
  let windowed = true;
  if (a.path) {
    const replies = await Promise.all(Array.from({ length: a.loops }, () => call(a.path as string, { body: a.body, timeoutMs: a.timeoutMs })));
    cell = replies.map(replyCell).join(" | ");
    windowed = replies.every((r) => r.kind === "client_timeout");
  } else {
    await sleep(a.timeoutMs);
  }
  const elapsed = performance.now() - t0;
  await s.stopApi();
  await sleep(SETTLE_MS);
  if (holder) {
    await holder.query("rollback").catch(() => {});
    await holder.end().catch(() => {});
  }
  const after = await snap(s);
  const dirAfter = await multixactBytes();
  const wal = await walBytes(s, before.lsn, after.lsn);
  const attempts = after.attempts - before.attempts;
  const mxid = after.mxid - before.mxid;
  const k = `${a.tag}_${i}`;
  m[`${k}_client`] = cell;
  m[`${k}_entries`] = attempts;
  m[`${k}_multixacts_created`] = mxid;
  const per = perItem(mxid, attempts, 3);
  if (per !== null) m[`${k}_multixacts_per_entry`] = per;
  m[`${k}_offsets_dir_bytes_before_after`] = `${dirBefore.offsets} -> ${dirAfter.offsets}`;
  m[`${k}_members_dir_bytes_before_after`] = `${dirBefore.members} -> ${dirAfter.members}`;
  const walPer = perItem(wal, attempts);
  if (walPer !== null) m[`${k}_wal_bytes_per_entry`] = walPer;
  if (a.timeoutMs === WINDOW_MS && windowed && elapsed > 0) m[`${k}_multixacts_per_s`] = Math.round((mxid * 1000) / elapsed);
  return { attempts, mxid };
}

async function runVersion(spec: VersionSpec): Promise<TestResult> {
  const m: Record<string, string | number> = {};
  await withStack(spec, async (s: Stack) => {
    m.postgrest_reports = (await docker(["run", "--rm", "--memory", "256m", spec.ref, "postgrest", "--version"])).out.trim();
    await s.setServer({ log_min_messages: "fatal" });
    for (const a of ARMS) {
      if (a.retriesOnly && !spec.retriesOn40001) continue;
      const entries: number[] = [];
      const mx: number[] = [];
      const trials = a.tag.startsWith("E_") ? Math.min(TRIALS, 2) : TRIALS;
      for (let i = 1; i <= trials; i++) {
        const r = await runArm(s, a, m, i);
        entries.push(r.attempts);
        mx.push(r.mxid);
      }
      m[`${a.tag}_entries_range`] = range(entries);
      m[`${a.tag}_multixacts_created_range`] = range(mx);
      const totalEntries = entries.reduce((x, y) => x + y, 0);
      const totalMx = mx.reduce((x, y) => x + y, 0);
      const per = perItem(totalMx, totalEntries, 3);
      if (per !== null) m[`${a.tag}_multixacts_per_entry_all_trials`] = per;
    }
    // Computed: days until autovacuum_multixact_freeze_max_age at the measured per-second rates of arms B and B2 (held locker).
    const rates = ["B_share_held", "B2_keyshare_held"]
      .flatMap((tag) => Array.from({ length: TRIALS }, (_, i) => m[`${tag}_${i + 1}_multixacts_per_s`]))
      .filter((x): x is number => typeof x === "number" && x > 0);
    if (rates.length) {
      const lo = Math.min(...rates);
      const hi = Math.max(...rates);
      m.computed_days_to_freeze_max_age_at_B_B2_rates = `${(FREEZE_MAX / hi / 86400).toFixed(1)}-${(FREEZE_MAX / lo / 86400).toFixed(1)} days (${FREEZE_MAX} MultiXactIds at ${lo}-${hi} per second)`;
    }
    await s.resetServer(["log_min_messages"]);
  });
  return { id: `${ID}-v${spec.v}`, title: `pg_multixact growth, PostgREST ${spec.v}`, status: "info", detail: "MultiXactIds created per entry, with and without a second locker", measurements: m };
}

const mod: TestModule = {
  id: ID,
  title: "pg_multixact growth of a retried RPC that locks rows before raising 40001",
  where: "local",
  requires: [],
  destructive: true,
  // A hang (a promise that never settles) abandons this module only and still writes the artifact.
  timeoutMs: 3_600_000,
  async run(_ctx: Ctx): Promise<TestResult[]> {
    const why = await skipReason();
    if (why) return [{ id: ID, title: this.title, status: "skip", detail: why }];
    const out: TestResult[] = [];
    // Default: the platform version and the newest. RS_VERSIONS widens it.
    for (const spec of selectVersions(process.env.RS_VERSIONS ?? "14.18,16.6")) {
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
