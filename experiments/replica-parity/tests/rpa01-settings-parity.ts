/**
 * RPA01 - does a read replica load the same instance-sized Postgres settings as
 * its primary, and do `postgres-config` overrides reach it?
 *
 * Claim under test (unverified): a replica ran default planner and memory
 * settings while its primary had sized ones. Two questions, both read with
 * `pg_settings` over a session connection to each node:
 *
 *   RPA01a  Small primary + same-region replica (pitr_7, as every RR module)
 *   RPA01b  both nodes' full `pg_settings` (name, setting, unit, source,
 *           sourcefile, context): parameters whose value differs, split into the
 *           pre-registered node-specific set (`NODE_SPECIFIC`) and the rest;
 *           same value with a different `source`; the seven named parameters
 *           (effective_cache_size, work_mem, random_page_cost, shared_buffers,
 *           maintenance_work_mem, max_connections, max_worker_processes) and
 *           the hot-standby floor parameters on each node, side by side
 *   RPA01c  `PUT config/database/postgres` with work_mem, effective_cache_size
 *           and maintenance_work_mem (user-context, no restart per the
 *           custom-config page): the value on each node every 10 s until it
 *           matches, postmaster start before and after. RR08g/i/k already
 *           measured this for max_standby_streaming_delay and
 *           hot_standby_feedback (6 of 6 changes on both nodes within the first
 *           10 s poll, no restart) and RR02d once read the old value on the
 *           replica; this module asks it for sizing parameters
 *   RPA01d  `random_page_cost` is not a key of the published
 *           UpdatePostgresConfigBody (OpenAPI document, read 2026-12-03): one
 *           PUT with it, recorded verbatim, so the refusal or the silent
 *           acceptance is a row, not an assumption
 *   RPA01e  opt-in arm `restart` (PVLAB_RPA1_ARMS=dump,propagate,restart):
 *           max_worker_processes +2 with restart_database true. Postmaster
 *           context: the custom-config page says both nodes restart. Records
 *           the PUT, each node's value and postmaster start, project status,
 *           and whether the replica serves again. The deferred-restart variant
 *           (`restart_database: false`) is NOT run: the same page says a node
 *           restarting alone afterwards can fail the replica
 *   RPA01p  teardown: replica removed, project deleted (reused projects kept)
 *
 * A difference is a measurement, never a pass or a fail of the platform: the
 * module's status is `pass` when both nodes were read, `info` for what they
 * showed, and `fail` only when a read or a call did not complete.
 *
 * DESTRUCTIVE and BILLABLE: Small primary, Small replica, pitr_7 for about
 * 30 to 45 minutes (see README for the estimate). Env: PVLAB_ORG_PRO (or the
 * role in PVLAB_RPA_ORG_ROLE), PVLAB_RPA_REGION (ap-southeast-1),
 * PVLAB_RPA1_ARMS, PVLAB_PEER_RPA_PRIMARY, PVLAB_RPA_KEEP=1.
 */
import { mgmt } from "../../../harness/src/mgmt";
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { forRef } from "../../replica-routing/lib/rr";
import { closePair, openPair, redactor, type Pair } from "../lib/pair";
import {
  HOT_STANDBY_FLOOR,
  NAMED_GUCS,
  diffSettings,
  errText,
  gucColumns,
  readSettings,
  settingBytes,
  sleep,
  sourceDiffs,
  specBytes,
  type SettingRow,
} from "../lib/rpa";

const REGION = process.env.PVLAB_RPA_REGION ?? "ap-southeast-1";
const ORG_ROLE = process.env.PVLAB_RPA_ORG_ROLE ?? "pro";
const ARMS = new Set((process.env.PVLAB_RPA1_ARMS ?? "dump,propagate").split(",").map((s) => s.trim()).filter(Boolean));
const SIZING = { work_mem: "13MB", effective_cache_size: "1537MB", maintenance_work_mem: "97MB" } as const;
const MATCH_MAX_MS = 6 * 60_000;
const RESTART_MAX_MS = 12 * 60_000;
const MAX_DIFF_LINES = 80;

const num = (rows: SettingRow[], name: string): number => Number(rows.find((r) => r.name === name)?.setting ?? Number.NaN);

const mod: TestModule = {
  id: "RPA01",
  title: "Replica vs primary pg_settings (sizing parameters) and whether postgres-config overrides reach the replica",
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
      return [{ id: "RPA01", title: this.title, status: "skip", detail: `PVLAB_ORG_${ORG_ROLE.toUpperCase()} and PVLAB_PEER_RPA_PRIMARY both unset` }];
    }
    const keep = process.env.PVLAB_RPA_KEEP === "1";
    let pair: Pair | null = null;

    try {
      pair = await openPair(
        ctx,
        { tag: "RPA01", orgRole: ORG_ROLE, region: REGION, size: "small", pitr: true, diskGb: 0, replica: true, replicaMaxMs: 30 * 60_000, allowReuse: true },
        push,
        (r, rid) => {
          ref = r;
          replicaId = rid;
        },
      );
      if (!pair || !pair.replica) return out;
      const { primary, replica, dbPass } = pair;
      const pctx = forRef(ctx, pair.ref);

      /* ---- RPA01b: the full comparison ---- */
      if (ARMS.has("dump")) {
        try {
          const [p, r] = await Promise.all([readSettings(primary, dbPass), readSettings(replica, dbPass)]);
          const diffs = diffSettings(p.rows, r.rows);
          const other = diffs.filter((d) => !d.expected);
          const srcOnly = sourceDiffs(p.rows, r.rows);
          const floor = HOT_STANDBY_FLOOR.map((n) => `${n} ${num(r.rows, n) >= num(p.rows, n) ? "replica>=primary" : "REPLICA BELOW PRIMARY"}`);
          push({
            id: "RPA01b",
            title: "pg_settings on both nodes: differing values, differing sources, the named parameters, the hot-standby floor",
            status: p.recovery === false && r.recovery === true ? "info" : "fail",
            detail:
              `primary in_recovery=${p.recovery}, replica in_recovery=${r.recovery}; ${p.rows.length} / ${r.rows.length} parameters; ` +
              `${diffs.length} differ (${diffs.length - other.length} node-specific by the pre-registered list, ${other.length} other); ${srcOnly.length} same value, different source; ` +
              `sourcefile readable on primary ${p.rows.some((x) => x.sourcefile !== "")}, replica ${r.rows.some((x) => x.sourcefile !== "")}`,
            measurements: {
              ...gucColumns(p.rows, r.rows, NAMED_GUCS),
              settings_primary: p.rows.length,
              settings_replica: r.rows.length,
              differing_total: diffs.length,
              differing_node_specific: diffs.length - other.length,
              differing_other: other.length,
              differing_other_names: other.map((d) => d.name).slice(0, 40).join(","),
              same_value_different_source: srcOnly.length,
              hot_standby_floor: floor.join("; "),
              postmaster_primary: p.postmaster,
              postmaster_replica: r.postmaster,
            },
            evidence: [
              `-- differing values (${diffs.length}), expected = node-specific by NODE_SPECIFIC`,
              ...diffs.slice(0, MAX_DIFF_LINES).map((d) => `${d.expected ? "[node] " : "[OTHER]"} ${d.name}: primary ${d.primary} | replica ${d.replica}`),
              `-- same value, different source (${srcOnly.length})`,
              ...srcOnly.slice(0, MAX_DIFF_LINES).map((d) => `${d.name}: primary ${d.primary} | replica ${d.replica}`),
            ].join("\n"),
          });
        } catch (e) {
          push({ id: "RPA01b", title: "pg_settings on both nodes", status: "fail", detail: errText(e) });
        }
      }

      /* ---- RPA01c / RPA01d: overrides ---- */
      const before = await mgmt(pctx, "GET", `/projects/${pair.ref}/config/database/postgres`);
      const current = (before.json ?? {}) as Record<string, unknown>;

      /** PUT merged over the current overrides (as the CLI does), then read both nodes every 10 s until `done` holds on each. */
      const putAndWatch = async (
        id: string,
        title: string,
        changes: Record<string, string | number | boolean>,
        done: (rows: SettingRow[]) => boolean,
        maxMs: number,
      ) => {
        const pmBefore = {
          primary: await readSettings(primary, dbPass).then((x) => x.postmaster).catch(() => 0),
          replica: await readSettings(replica, dbPass).then((x) => x.postmaster).catch(() => 0),
        };
        const t0 = Date.now();
        const put = await mgmt(pctx, "PUT", `/projects/${pair!.ref}/config/database/postgres`, { ...current, ...changes });
        const after = await mgmt(pctx, "GET", `/projects/${pair!.ref}/config/database/postgres`);
        const matched: Record<string, number | string> = { primary: "never", replica: "never" };
        const last: Record<string, { rows: SettingRow[]; postmaster: number }> = {};
        const trail: string[] = [];
        while (put.status < 300 && Date.now() - t0 < maxMs && (matched.primary === "never" || matched.replica === "never")) {
          await sleep(10_000);
          for (const [lbl, e] of [["primary", primary], ["replica", replica]] as const) {
            if (matched[lbl] !== "never") continue;
            try {
              const x = await readSettings(e, dbPass);
              last[lbl] = x;
              if (done(x.rows)) matched[lbl] = Math.round((Date.now() - t0) / 1000);
            } catch (err) {
              trail.push(`+${Math.round((Date.now() - t0) / 1000)}s ${lbl} read error ${errText(err).slice(0, 80)}`);
            }
          }
        }
        const status = String(((await mgmt(pctx, "GET", `/projects/${pair!.ref}`)).json as { status?: string } | undefined)?.status ?? "?");
        const restarted = (l: "primary" | "replica") => {
          const b = pmBefore[l];
          const a = last[l]?.postmaster ?? 0;
          return a && b ? (a !== b ? "yes" : "no") : "unknown";
        };
        const asked = Object.entries(changes).map(([k, v]) => `${k}=${v}`).join(" ");
        const cols: Record<string, string | number> = {
          put_http: put.status,
          put_body: asked,
          config_after_put: Object.keys(changes).map((k) => `${k}=${String((after.json as Record<string, unknown> | undefined)?.[k] ?? "(unset)")}`).join(" "),
          primary_matched_after_s: matched.primary!,
          replica_matched_after_s: matched.replica!,
          primary_restarted: restarted("primary"),
          replica_restarted: restarted("replica"),
          project_status: status,
          ...gucColumns(last.primary?.rows ?? [], last.replica?.rows ?? [], Object.keys(changes)),
        };
        push({
          id,
          title,
          status: put.status < 300 && matched.primary !== "never" && matched.replica !== "never" ? "pass" : "fail",
          detail: `PUT HTTP ${put.status}${put.status < 300 ? "" : ` ${put.text.slice(0, 200)}`}; ${asked}; matched on primary after ${matched.primary} s (restarted ${restarted("primary")}), on replica after ${matched.replica} s (restarted ${restarted("replica")}); project ${status}`,
          measurements: cols,
          evidence: trail.join("\n"),
        });
      };

      if (ARMS.has("propagate")) {
        const wantBytes = Object.fromEntries(Object.entries(SIZING).map(([k, v]) => [k, specBytes(v)]));
        await putAndWatch(
          "RPA01c",
          "PUT config/database/postgres work_mem, effective_cache_size, maintenance_work_mem; read back on both nodes",
          SIZING,
          (rows) => Object.entries(wantBytes).every(([k, b]) => {
            const row = rows.find((r) => r.name === k);
            return !!row && settingBytes(row.setting, row.unit) === b;
          }),
          MATCH_MAX_MS,
        );
        // Not a key of the published body: record what the platform does with it.
        const rpc = await mgmt(pctx, "PUT", `/projects/${pair.ref}/config/database/postgres`, { ...current, random_page_cost: "1.1" });
        const rpcAfter = await Promise.all([readSettings(primary, dbPass), readSettings(replica, dbPass)]).catch(() => null);
        push({
          id: "RPA01d",
          title: "PUT config/database/postgres random_page_cost=1.1 (not a key of UpdatePostgresConfigBody in the OpenAPI document)",
          status: "info",
          detail: `PUT HTTP ${rpc.status} ${rpc.text.slice(0, 200)}; random_page_cost afterwards primary ${rpcAfter ? rpcAfter[0].rows.find((r) => r.name === "random_page_cost")?.setting : "unread"}, replica ${rpcAfter ? rpcAfter[1].rows.find((r) => r.name === "random_page_cost")?.setting : "unread"}`,
          measurements: { put_http: rpc.status, ...(rpcAfter ? gucColumns(rpcAfter[0].rows, rpcAfter[1].rows, ["random_page_cost"]) : {}) },
        });
      }

      if (ARMS.has("restart")) {
        const cur = await readSettings(replica, dbPass).then((x) => num(x.rows, "max_worker_processes")).catch(() => Number.NaN);
        if (!Number.isFinite(cur)) push({ id: "RPA01e", title: "max_worker_processes restart arm", status: "fail", detail: "could not read max_worker_processes on the replica" });
        else {
          const target = cur + 2;
          await putAndWatch(
            "RPA01e",
            `PUT config/database/postgres max_worker_processes=${target} restart_database=true; both nodes, restarts, project status`,
            { max_worker_processes: target, restart_database: true },
            (rows) => num(rows, "max_worker_processes") === target,
            RESTART_MAX_MS,
          );
        }
      }

      // A reused project gets its previous overrides back; a created one is deleted below.
      if (pair.reused && (ARMS.has("propagate") || ARMS.has("restart"))) {
        const back = await mgmt(pctx, "PUT", `/projects/${pair.ref}/config/database/postgres`, current);
        push({ id: "RPA01r", title: "reused project: previous overrides restored", status: back.status < 300 ? "info" : "fail", detail: `PUT HTTP ${back.status}` });
      }
    } catch (e) {
      push({ id: "RPA01x", title: "module error", status: "fail", detail: errText(e) });
    } finally {
      const summary = await closePair(ctx, ref, replicaId, pair?.createdReplica ?? false, pair?.reused ?? false, keep).catch((e) => `teardown error ${errText(e)}`);
      push({ id: "RPA01p", title: "teardown", status: "info", detail: summary });
    }
    return out;
  },
};

export default mod;
