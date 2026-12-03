/**
 * RPA03 - hot_standby_feedback on, a long replica query, and what the primary
 * does to replay.
 *
 * Recorded already (cite, do not re-run as findings): RR01l/m/n, replica query
 * held in a repeatable-read transaction, feedback off, delay 30 s: cancelled in
 * 6 of 6 trials about 30 to 32 s after the primary ran UPDATE+VACUUM or an
 * ACCESS EXCLUSIVE lock, and replay stopped for that long. RR08l: feedback on,
 * 1 to 7 s Data API reads: 0 snapshot conflicts, reads at most 250 ms stale.
 * RR08m: feedback on plus one 120 s repeatable-read replica transaction: not
 * cancelled, VACUUM left 30,000 to 210,000 dead rows per 30 s pass, replica
 * xmin 1,002 to 1,009 XIDs old. RR08n: feedback on, 0.2 s ACCESS EXCLUSIVE lock
 * under reads that ended within about 7 s: replay waited 3 to 5 s, no read
 * cancelled. The Postgres hot-standby page (read 2026-12-03) says feedback
 * prevents cleanup conflicts and that Access Exclusive locks taken on the
 * primary conflict with standby queries, cancelled after
 * max_standby_streaming_delay.
 *
 * What no module has measured: a replica query LONGER than
 * max_standby_streaming_delay holding a lock while the primary takes an ACCESS
 * EXCLUSIVE lock (or truncates) with feedback ON, and the same query idle in a
 * transaction (the page says that session is terminated, not cancelled).
 *
 * One Small pair, one table (`rpa3_items`, 1.5M rows) and a 4/s heartbeat
 * (`rpa3_hb`). Every arm: a repeatable-read replica transaction that counts the
 * table and then holds its snapshot (`pg_sleep(hold)` or idle in transaction),
 * started 10 s in. Per arm: replay stall = longest run of heartbeat ages over
 * 2,000 ms (the replica polled every 500 ms), `pg_stat_replication`
 * `replay_lag` and walsender `backend_xmin` age every second,
 * `pg_stat_database_conflicts` deltas on the replica, the transaction's outcome
 * (completed, or SQLSTATE and the second it ended), VACUUM VERBOSE's
 * not-yet-removable count.
 *
 *   A    feedback off, delay 30 s, UPDATE writer + VACUUM every 30 s, 120 s hold
 *        (the control; RR01m/n re-measured on a same-region pair)
 *   B    feedback on, delay 30 s, the same writer and VACUUM
 *   L    feedback on, delay 30 s, no writer; 0.2 s ACCESS EXCLUSIVE lock on the
 *        primary 15 s into the hold
 *   Li   as L, the replica transaction idle in transaction instead of running
 *   L10  as L with max_standby_streaming_delay 10 s
 *   T    opt-in: feedback on, delay 30 s; DELETE the last 100,000 rows then
 *        VACUUM (TRUNCATE) 15 s in (the lock a truncation takes), rows restored
 *
 * Settings go through `PUT config/database/postgres` (RR08g/i/k: no restart,
 * first read 10 s later). The status of each arm is `info`: what the primary did
 * to the replica is the measurement. `fail` is a call or read that did not
 * complete.
 *
 * DESTRUCTIVE and BILLABLE: Small primary, Small replica, pitr_7; about 45 to
 * 60 minutes (README). Env: PVLAB_RPA3_ARMS (A,B,L,Li,L10), PVLAB_RPA3_HOLD_S
 * (120), PVLAB_RPA3_ROWS (1500000), PVLAB_PEER_RPA_PRIMARY, PVLAB_RPA_KEEP=1.
 */
import { Client } from "pg";
import { mgmt } from "../../../harness/src/mgmt";
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { connectSession, forRef, round, sessionClient, type PoolerEntry } from "../../replica-routing/lib/rr";
import { parseVacuumVerbose, staleEpisodes } from "../../replica-routing/lib/rr08";
import { closePair, openPair, redactor, type Pair } from "../lib/pair";
import { errText, longestStallS, readSettings, sleep } from "../lib/rpa";

const REGION = process.env.PVLAB_RPA_REGION ?? "ap-southeast-1";
const ORG_ROLE = process.env.PVLAB_RPA_ORG_ROLE ?? "pro";
const ARMS = (process.env.PVLAB_RPA3_ARMS ?? "A,B,L,Li,L10").split(",").map((s) => s.trim()).filter(Boolean);
const HOLD_S = Number(process.env.PVLAB_RPA3_HOLD_S ?? 120);
const ROWS = Number(process.env.PVLAB_RPA3_ROWS ?? 1_500_000);
const LEAD_S = 10;
const TAIL_S = 30;
const LOCK_AT_S = 15;
const POLL_MS = 500;
const HB_MS = 250;
const UPDATE_MS = 250;
const UPDATE_BATCH = 500;
const VACUUM_EVERY_S = 30;
const STALE_MS = 2000;
const TAIL_ROWS = 100_000;

type Event = "none" | "lock" | "truncate";
interface Arm {
  id: string;
  feedback: boolean;
  delayS: number;
  writer: boolean;
  event: Event;
  hold: "sleep" | "idle";
}
const ARM_DEFS: Record<string, Arm> = {
  A: { id: "A", feedback: false, delayS: 30, writer: true, event: "none", hold: "sleep" },
  B: { id: "B", feedback: true, delayS: 30, writer: true, event: "none", hold: "sleep" },
  L: { id: "L", feedback: true, delayS: 30, writer: false, event: "lock", hold: "sleep" },
  Li: { id: "Li", feedback: true, delayS: 30, writer: false, event: "lock", hold: "idle" },
  L10: { id: "L10", feedback: true, delayS: 10, writer: false, event: "lock", hold: "sleep" },
  T: { id: "T", feedback: true, delayS: 30, writer: false, event: "truncate", hold: "sleep" },
};

const SCHEMA = `
create table if not exists public.rpa3_items (id bigint primary key, grp int not null, v bigint not null default 0, pad text not null);
create table if not exists public.rpa3_hb (id bigserial primary key, at timestamptz not null default clock_timestamp());
`;

const pgClient = (e: PoolerEntry, pw: string): Client => sessionClient(e, pw, 15_000);

interface TxnOutcome {
  completed: boolean;
  endedAfterS: number;
  sqlstate: string;
  message: string;
}

const mod: TestModule = {
  id: "RPA03",
  title: "hot_standby_feedback on with a replica query longer than max_standby_streaming_delay: replay stall, cancel time, primary VACUUM",
  where: "local",
  requires: ["pat"],
  destructive: true,
  async run(ctx: Ctx): Promise<TestResult[]> {
    const out: TestResult[] = [];
    let ref = "";
    let replicaId = "";
    const san = redactor(() => ({ ref, replicaId }));
    const push = (r: TestResult) => {
      r.detail = r.detail ? san(r.detail) : r.detail;
      r.evidence = r.evidence ? san(r.evidence) : r.evidence;
      out.push(r);
      ctx.log(`${r.id} ${r.status}${r.detail ? `: ${r.detail.slice(0, 300)}` : ""}`);
    };
    if (!ctx.orgs[ORG_ROLE] && !ctx.peers.rpa_primary) {
      return [{ id: "RPA03", title: this.title, status: "skip", detail: `PVLAB_ORG_${ORG_ROLE.toUpperCase()} and PVLAB_PEER_RPA_PRIMARY both unset` }];
    }
    const unknown = ARMS.filter((a) => !ARM_DEFS[a]);
    if (unknown.length) return [{ id: "RPA03", title: this.title, status: "fail", detail: `unknown arm(s) ${unknown.join(",")}; known: ${Object.keys(ARM_DEFS).join(",")}` }];
    const keep = process.env.PVLAB_RPA_KEEP === "1";
    let pair: Pair | null = null;

    try {
      pair = await openPair(
        ctx,
        { tag: "RPA03", orgRole: ORG_ROLE, region: REGION, size: "small", pitr: true, diskGb: 0, replica: true, replicaMaxMs: 30 * 60_000, allowReuse: true },
        push,
        (r, rid) => {
          ref = r;
          replicaId = rid;
        },
      );
      if (!pair || !pair.replica) return out;
      const p: Pair = pair;
      const primary = p.primary;
      const replica: PoolerEntry = p.replica!;
      const pctx = forRef(ctx, p.ref);

      /* ---- RPA03d: data ---- */
      try {
        const c = await connectSession(primary, p.dbPass, 12, 10_000);
        await c.query("set statement_timeout = 0");
        await c.query(SCHEMA);
        const t0 = performance.now();
        await c.query(`insert into public.rpa3_items select g, g % 1000, 0, repeat('x', 24) from generate_series(1, ${ROWS}) g on conflict do nothing`);
        await c.query("vacuum analyze public.rpa3_items");
        const r = await c.query<{ mb: string }>("select (pg_relation_size('public.rpa3_items') / 1048576.0)::text as mb");
        await c.end();
        push({ id: "RPA03d", title: "schema and seed", status: "pass", detail: `${ROWS} rows, ${round(Number(r.rows[0]?.mb ?? 0), 1)} MB heap, ${round((performance.now() - t0) / 1000, 1)} s`, measurements: { rows: ROWS, heap_mb: round(Number(r.rows[0]?.mb ?? 0), 1) } });
      } catch (e) {
        push({ id: "RPA03d", title: "schema and seed", status: "fail", detail: errText(e) });
        return out;
      }

      // The overrides before this module touches them, put back at the end on a reused project.
      const origCfg = (await mgmt(pctx, "GET", `/projects/${p.ref}/config/database/postgres`)).json as Record<string, unknown> | undefined;
      let applied = { feedback: false, delayS: 30 };
      // What the replica runs now (a reused project may not be at the defaults RR01l read).
      const s0 = await readSettings(replica, p.dbPass).catch(() => null);
      if (s0) {
        applied = {
          feedback: s0.rows.find((r) => r.name === "hot_standby_feedback")?.setting === "on",
          delayS: Number(s0.rows.find((r) => r.name === "max_standby_streaming_delay")?.setting ?? 30_000) / 1000,
        };
      }
      /** PUT the two settings merged over the current overrides, then read both nodes until they show them. */
      const applySettings = async (feedback: boolean, delayS: number): Promise<string> => {
        if (applied.feedback === feedback && applied.delayS === delayS) return "unchanged";
        const cur = (await mgmt(pctx, "GET", `/projects/${p.ref}/config/database/postgres`)).json as Record<string, unknown> | undefined;
        const t0 = Date.now();
        const put = await mgmt(pctx, "PUT", `/projects/${p.ref}/config/database/postgres`, { ...(cur ?? {}), hot_standby_feedback: feedback, max_standby_streaming_delay: `${delayS}s` });
        const ok = (rows: { name: string; setting: string }[]) =>
          rows.find((r) => r.name === "hot_standby_feedback")?.setting === (feedback ? "on" : "off") && rows.find((r) => r.name === "max_standby_streaming_delay")?.setting === String(delayS * 1000);
        const seen: Record<string, number | string> = { primary: "never", replica: "never" };
        while (put.status < 300 && Date.now() - t0 < 6 * 60_000 && (seen.primary === "never" || seen.replica === "never")) {
          await sleep(10_000);
          for (const [lbl, e] of [["primary", primary], ["replica", replica]] as const) {
            if (seen[lbl] !== "never") continue;
            const x = await readSettings(e, p.dbPass).catch(() => null);
            if (x && ok(x.rows)) seen[lbl] = Math.round((Date.now() - t0) / 1000);
          }
        }
        if (put.status < 300 && seen.primary !== "never" && seen.replica !== "never") applied = { feedback, delayS };
        return `PUT ${put.status}; feedback ${feedback ? "on" : "off"}, delay ${delayS}s; on primary after ${seen.primary} s, replica after ${seen.replica} s`;
      };

      const runArm = async (arm: Arm) => {
        const setNote = await applySettings(arm.feedback, arm.delayS);
        if (applied.feedback !== arm.feedback || applied.delayS !== arm.delayS) {
          push({ id: `RPA03${arm.id}`, title: `arm ${arm.id}`, status: "fail", detail: `settings did not reach both nodes: ${setNote}` });
          return;
        }
        const conflicts = async (): Promise<Record<string, number>> => {
          const c = pgClient(replica, p.dbPass);
          try {
            await c.connect();
            const r = await c.query<Record<string, string>>("select confl_snapshot::text, confl_lock::text, confl_bufferpin::text, confl_deadlock::text from pg_stat_database_conflicts where datname = current_database()");
            return Object.fromEntries(Object.entries(r.rows[0] ?? {}).map(([k, v]) => [k, Number(v)]));
          } catch {
            return {};
          } finally {
            await c.end().catch(() => {});
          }
        };
        const cBefore = await conflicts();
        const total = LEAD_S + HOLD_S + TAIL_S;
        const t0 = Date.now();
        const nowS = () => Math.round((Date.now() - t0) / 100) / 10;
        let stop = false;
        const stale: { t: number; staleMs: number }[] = [];
        const lagMs: number[] = [];
        const xminAge: number[] = [];
        const notRemovable: number[] = [];
        let lockWaitMs: number | string = "n/a";
        let eventNote = "none";
        let txn: TxnOutcome = { completed: false, endedAfterS: -1, sqlstate: "", message: "never started" };

        const loops: Promise<unknown>[] = [];
        // heartbeat on the primary
        loops.push((async () => {
          const c = pgClient(primary, p.dbPass);
          c.on("error", () => {});
          try {
            await c.connect();
            while (!stop) {
              await c.query("insert into public.rpa3_hb default values").catch(() => {});
              await sleep(HB_MS);
            }
          } finally {
            await c.end().catch(() => {});
          }
        })());
        // staleness poll on the replica
        loops.push((async () => {
          const c = pgClient(replica, p.dbPass);
          c.on("error", () => {});
          try {
            await c.connect();
            while (!stop) {
              const r = await c.query<{ ms: string }>("select (extract(epoch from clock_timestamp() - (select at from public.rpa3_hb order by id desc limit 1)) * 1000)::bigint::text as ms").catch(() => null);
              if (r?.rows[0]) stale.push({ t: Date.now() - t0, staleMs: Number(r.rows[0].ms) });
              await sleep(POLL_MS);
            }
          } catch {
            /* connection lost mid-arm: the series simply stops */
          } finally {
            await c.end().catch(() => {});
          }
        })());
        // walsender view on the primary
        loops.push((async () => {
          const c = pgClient(primary, p.dbPass);
          c.on("error", () => {});
          try {
            await c.connect();
            while (!stop) {
              const r = await c.query<{ lag: string | null; age: string | null }>("select (extract(epoch from replay_lag) * 1000)::bigint::text as lag, age(backend_xmin)::text as age from pg_stat_replication limit 1").catch(() => null);
              if (r?.rows[0]?.lag != null) lagMs.push(Number(r.rows[0].lag));
              if (r?.rows[0]?.age != null) xminAge.push(Number(r.rows[0].age));
              await sleep(1000);
            }
          } finally {
            await c.end().catch(() => {});
          }
        })());
        // UPDATE writer and VACUUM
        if (arm.writer) {
          loops.push((async () => {
            const c = pgClient(primary, p.dbPass);
            c.on("error", () => {});
            let verbose = "";
            c.on("notice", (m) => {
              verbose += `${m.message}\n`;
            });
            try {
              await c.connect();
              await c.query("set statement_timeout = 0");
              let at = 1;
              let lastVac = Date.now();
              while (!stop) {
                await c.query("update public.rpa3_items set v = v + 1 where id between $1 and $2", [at, at + UPDATE_BATCH - 1]).catch(() => {});
                at = at + UPDATE_BATCH > ROWS ? 1 : at + UPDATE_BATCH;
                if (Date.now() - lastVac > VACUUM_EVERY_S * 1000) {
                  verbose = "";
                  await c.query("vacuum (verbose) public.rpa3_items").catch(() => {});
                  const v = parseVacuumVerbose(verbose);
                  if (v) notRemovable.push(v.notRemovable);
                  lastVac = Date.now();
                }
                await sleep(UPDATE_MS);
              }
            } finally {
              await c.end().catch(() => {});
            }
          })());
        }
        // the lock or truncation on the primary
        if (arm.event !== "none") {
          loops.push((async () => {
            await sleep((LEAD_S + LOCK_AT_S) * 1000 - (Date.now() - t0));
            const c = pgClient(primary, p.dbPass);
            c.on("error", () => {});
            try {
              await c.connect();
              await c.query("set statement_timeout = 0");
              const ta = Date.now();
              if (arm.event === "lock") {
                await c.query("begin");
                await c.query("lock table public.rpa3_items in access exclusive mode");
                lockWaitMs = Date.now() - ta;
                await c.query("select pg_sleep(0.2)");
                await c.query("commit");
                eventNote = `ACCESS EXCLUSIVE held 0.2 s at +${nowS()} s, acquired after ${lockWaitMs} ms`;
              } else {
                await c.query(`delete from public.rpa3_items where id > ${ROWS - TAIL_ROWS}`);
                await c.query("vacuum (verbose, truncate true) public.rpa3_items");
                await c.query(`insert into public.rpa3_items select g, g % 1000, 0, repeat('x', 24) from generate_series(${ROWS - TAIL_ROWS + 1}, ${ROWS}) g on conflict do nothing`);
                eventNote = `delete of the last ${TAIL_ROWS} rows + VACUUM (TRUNCATE) at +${nowS()} s, rows restored`;
              }
            } catch (e) {
              eventNote = `event error ${errText(e)}`;
            } finally {
              await c.end().catch(() => {});
            }
          })());
        }
        // the long replica transaction
        loops.push((async () => {
          await sleep(LEAD_S * 1000);
          const c = pgClient(replica, p.dbPass);
          c.on("error", () => {});
          const tStart = Date.now();
          try {
            await c.connect();
            await c.query("begin isolation level repeatable read");
            await c.query("select count(*) from public.rpa3_items");
            if (arm.hold === "sleep") await c.query(`select pg_sleep(${HOLD_S})`);
            else await sleep(HOLD_S * 1000);
            await c.query("select count(*) from public.rpa3_items");
            await c.query("commit");
            txn = { completed: true, endedAfterS: Math.round((Date.now() - tStart) / 100) / 10, sqlstate: "", message: "" };
          } catch (e) {
            const x = e as { code?: string; message?: string };
            txn = { completed: false, endedAfterS: Math.round((Date.now() - tStart) / 100) / 10, sqlstate: String(x.code ?? ""), message: errText(e).slice(0, 160) };
          } finally {
            await c.end().catch(() => {});
          }
        })());

        await sleep(total * 1000);
        stop = true;
        await Promise.allSettled(loops);
        const cAfter = await conflicts();
        const delta = (k: string) => (cAfter[k] !== undefined && cBefore[k] !== undefined ? cAfter[k]! - cBefore[k]! : "unread");
        const episodes = staleEpisodes(stale, STALE_MS);
        const maxStale = stale.reduce((m, s) => Math.max(m, s.staleMs), 0);
        const m: Record<string, number | string> = {
          arm: arm.id,
          feedback: arm.feedback ? "on" : "off",
          max_standby_streaming_delay_s: arm.delayS,
          hold_s: HOLD_S,
          hold_mode: arm.hold === "sleep" ? "running pg_sleep" : "idle in transaction",
          txn_completed: txn.completed ? "yes" : "no",
          txn_ended_after_s: txn.endedAfterS,
          txn_sqlstate: txn.sqlstate || "none",
          confl_snapshot_delta: delta("confl_snapshot"),
          confl_lock_delta: delta("confl_lock"),
          confl_bufferpin_delta: delta("confl_bufferpin"),
          confl_deadlock_delta: delta("confl_deadlock"),
          longest_stall_s: longestStallS(stale, STALE_MS, POLL_MS),
          stale_episodes: episodes.length,
          heartbeat_age_max_ms: maxStale,
          replay_lag_max_ms: lagMs.length ? Math.max(...lagMs) : "none",
          replica_xmin_age_max: xminAge.length ? Math.max(...xminAge) : "none",
          vacuum_not_removable_max: notRemovable.length ? Math.max(...notRemovable) : "n/a",
          lock_acquired_after_ms: lockWaitMs,
        };
        push({
          id: `RPA03${arm.id}`,
          title: `arm ${arm.id}: feedback ${m.feedback}, delay ${arm.delayS}s, ${arm.writer ? "UPDATE writer + VACUUM" : arm.event}, ${m.hold_mode} for ${HOLD_S}s`,
          status: "info",
          detail:
            `replica transaction ${txn.completed ? `completed after ${txn.endedAfterS} s` : `ended after ${txn.endedAfterS} s: ${txn.sqlstate} ${txn.message}`}; ` +
            `replay stall ${m.longest_stall_s} s (heartbeat age max ${maxStale} ms, ${episodes.length} episodes); conflicts snapshot ${m.confl_snapshot_delta}, lock ${m.confl_lock_delta}; ` +
            `replay_lag max ${m.replay_lag_max_ms} ms; VACUUM not removable max ${m.vacuum_not_removable_max}; ${eventNote}; settings ${setNote}`,
          measurements: m,
          evidence: `stale episodes (start s, end s, max ms): ${episodes.map((e) => `${round(e.startT / 1000, 1)}-${round(e.endT / 1000, 1)} ${e.maxStaleMs}`).join("; ") || "none"}`,
        });
      };

      for (const id of ARMS) await runArm(ARM_DEFS[id]!);
      if (p.reused && origCfg) {
        const back = await mgmt(pctx, "PUT", `/projects/${p.ref}/config/database/postgres`, origCfg);
        push({ id: "RPA03r", title: "reused project: previous overrides restored", status: back.status < 300 ? "info" : "fail", detail: `PUT HTTP ${back.status}` });
      }
    } catch (e) {
      push({ id: "RPA03x", title: "module error", status: "fail", detail: errText(e) });
    } finally {
      const summary = await closePair(ctx, ref, replicaId, pair?.createdReplica ?? false, pair?.reused ?? false, keep).catch((e) => `teardown error ${errText(e)}`);
      push({ id: "RPA03p", title: "teardown", status: "info", detail: summary });
    }
    return out;
  },
};

export default mod;
