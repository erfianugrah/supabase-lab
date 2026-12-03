/**
 * RPA02 - how big is a replica's volume next to its primary's, and what
 * happens when the primary's data plus the WAL the replica must replay does not
 * fit it?
 *
 * Claims under test (unverified): a replica's default volume is about 8 to 10
 * GB, and its initialisation failed with "No space left on device" after about
 * 3 GB of WAL replay. Recorded elsewhere: the billing page says a replica's disk
 * is 1.25x the primary's "to account for WAL archives" and prices a replica's
 * 10 GB beside the primary's 8 GB (docs, read 2026-12-03); RR09 run 1 and RR10
 * saw two replicas added after about 4 GB never serve, and both replicas that
 * followed a large write log `No space left on device` while their primaries
 * had 24 GB disks, with the replicas' volume sizes "not measured".
 *
 * A replica's own filesystem is read from the node_exporter text on its host
 * (`/customer/v1/privileged/metrics`, the endpoint RR09 read its disk counters
 * from), the primary's from the same endpoint on the project host and from
 * `config/disk` + `config/disk/util`.
 *
 *   RPA02a-c  Small primary at the DEFAULT disk + same-region replica (pitr_7)
 *   RPA02d    volumes: primary config/disk size_gb, primary and replica
 *             filesystem size and free space, their ratio, whether
 *             `config/disk` answers for the replica's identifier, whether the
 *             replica is listed as a project
 *   RPA02e    POST config/disk to PVLAB_RPA2_DISK_GB (24) WITH the replica
 *             attached; the replica's filesystem every 60 s for
 *             PVLAB_RPA2_FOLLOW_MIN (10): does it follow the primary
 *   RPA02f    replica removed, a new replica created AFTER the grow (a disk
 *             change is limited by a cooldown, so this is the only grow of the
 *             run): its filesystem against the grown primary's
 *   RPA02g    load PVLAB_RPA2_GB (4) GB of ~1 KB rows on the primary through one
 *             session while both filesystems are sampled every 30 s; then the
 *             replica's row count, `pg_stat_replication` lag, the lowest free
 *             space seen on the replica, and any `No space left` line the logs
 *             endpoint returns for the replica
 *   RPA02h    opt-in phase `late` (PVLAB_RPA2_PHASES=size,grow,load,late): the
 *             replica is removed after the load and created again, which is the
 *             RR09-run-1 / RR10 shape; its volume, whether it serves within
 *             PVLAB_RPA2_SERVE_MIN (60), and the same log lines
 *   RPA02p    teardown
 *
 * To make "data plus WAL exceeds the replica volume" true, set
 * PVLAB_RPA2_GB above the replica volume RPA02d/f measured (a second run: the
 * load is sized before the volume is known). The disk cooldown means one grow
 * per project; PVLAB_RPA2_DISK_GB must leave room for the load on the primary.
 *
 * DESTRUCTIVE and BILLABLE: Small primary, one or two Small replicas in turn,
 * pitr_7, a grown disk; 60 to 150 minutes depending on phases (README).
 */
import { mgmt } from "../../../harness/src/mgmt";
import { logsQuery, sql } from "../../../harness/src/platform";
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { connectSession, forRef, poolerConfig } from "../../replica-routing/lib/rr";
import { closePair, growDisk, openPair, redactor, removeReplica, setupReplica, waitReplicaServing, type Pair } from "../lib/pair";
import { diskLine, diskView, errText, gib, ratio, readVolume, sleep, type VolumeReading } from "../lib/rpa";

const REGION = process.env.PVLAB_RPA_REGION ?? "ap-southeast-1";
const ORG_ROLE = process.env.PVLAB_RPA_ORG_ROLE ?? "pro";
const PHASES = new Set((process.env.PVLAB_RPA2_PHASES ?? "size,grow,load").split(",").map((s) => s.trim()).filter(Boolean));
const DISK_GB = Number(process.env.PVLAB_RPA2_DISK_GB ?? 24);
const LOAD_GB = Number(process.env.PVLAB_RPA2_GB ?? 4);
const FOLLOW_MIN = Number(process.env.PVLAB_RPA2_FOLLOW_MIN ?? 10);
const CATCHUP_MIN = Number(process.env.PVLAB_RPA2_CATCHUP_MIN ?? 10);
const SERVE_MIN = Number(process.env.PVLAB_RPA2_SERVE_MIN ?? 60);
const SAMPLE_MS = 30_000;
const LOAD_CHUNK = 250_000;
/** ~1 KB rows (30 x md5 = 960 characters, inline), so ROWS_PER_GB rows are close to one GB of heap (RR09: 4,000,000 rows read 3.81 GiB). */
const ROWS_PER_GB = 1_050_000;

interface VolPoint {
  tS: number;
  primaryAvail: number;
  replicaAvail: number;
  replicaHttp: number;
}

const mod: TestModule = {
  id: "RPA02",
  title: "Replica volume vs primary disk (default, after a grow, created after a grow) and a load that outgrows it",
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
    if (!ctx.orgs[ORG_ROLE]) return [{ id: "RPA02", title: this.title, status: "skip", detail: `PVLAB_ORG_${ORG_ROLE.toUpperCase()} not set (RPA02 never reuses a primary: it controls the disk)` }];
    const keep = process.env.PVLAB_RPA_KEEP === "1";
    let pair: Pair | null = null;
    const t00 = Date.now();

    const get = async (path: string) => mgmt(forRef(ctx, ref), "GET", path);
    const vol = (host: string, svc: string): Promise<VolumeReading> => readVolume(host, svc);
    const both = async (p: Pair) => ({ p: await vol(`${p.ref}.supabase.co`, p.keys.service), r: await vol(`${p.replicaId}.supabase.co`, p.keys.service) });

    /** Remove the current replica and wait until its pooler entry is gone. */
    const dropReplica = async (p: Pair): Promise<string> => {
      const st = await removeReplica(p.pctx, p.ref, p.replicaId);
      for (let i = 0; i < 24; i++) {
        const e = (await poolerConfig(p.pctx, p.ref).catch(() => [])).find((x) => x.database_type === "READ_REPLICA");
        if (!e) return `remove ${st}, entry gone after ${i * 15}s`;
        await sleep(15_000);
      }
      return `remove ${st}, entry still listed after 360s`;
    };

    /** A fresh replica on the same primary: setup, wait for a session connection. */
    const addReplica = async (p: Pair, id: string, maxMs: number): Promise<boolean> => {
      const s = await setupReplica(p.pctx, p.ref, REGION);
      const w = s.status < 300 ? await waitReplicaServing(p.pctx, p.ref, p.dbPass, s.atMs, maxMs) : { servedS: "never" as const, lastErr: "setup refused", entry: undefined };
      if (w.entry) {
        p.replica = w.entry;
        p.replicaId = w.entry.identifier;
        replicaId = w.entry.identifier;
      }
      push({
        id,
        title: `read-replicas/setup ${REGION}`,
        status: w.entry ? "pass" : "fail",
        detail: `setup ${s.attempts[s.attempts.length - 1] ?? "none"}; first session connection after ${w.servedS}s${w.entry ? "" : `; ${w.lastErr}`}`,
        measurements: { setup_http: s.status, served_after_s: w.servedS },
        evidence: s.attempts.join("\n"),
      });
      return !!w.entry;
    };

    /** The lines the logs endpoint holds about disk exhaustion, for the primary's ref and the replica's identifier. */
    const enospcLines = async (p: Pair): Promise<string> => {
      const q = "select timestamp, event_message from logs where source = 'postgres_logs' and (event_message like '%No space left%' or event_message like '%could not extend%' or event_message like '%PANIC%') order by timestamp asc limit 20";
      const parts: string[] = [];
      for (const [lbl, r] of [["primary-ref", p.ref], ["replica-id", p.replicaId]] as const) {
        if (!r) continue;
        const res = await logsQuery(forRef(ctx, r), q, 3).catch((e) => ({ status: 0, rows: [], error: errText(e) }));
        parts.push(`${lbl}: HTTP ${res.status} ${res.rows.length} rows${res.error ? ` ${res.error}` : ""}${res.rows.length ? ` | ${res.rows.map((x) => String(x.event_message ?? "").slice(0, 120)).join(" | ")}` : ""}`);
      }
      return parts.join("\n");
    };

    try {
      pair = await openPair(
        ctx,
        { tag: "RPA02", orgRole: ORG_ROLE, region: REGION, size: "small", pitr: true, diskGb: 0, replica: true, replicaMaxMs: 30 * 60_000, allowReuse: false },
        push,
        (r, rid) => {
          ref = r;
          replicaId = rid;
        },
      );
      if (!pair || !pair.replica) return out;

      /* ---- RPA02d: default volumes ---- */
      if (PHASES.has("size")) {
        const dPrimary = await diskView(get, pair.ref);
        const dReplica = await diskView(get, pair.replicaId);
        const v = await both(pair);
        const listed = await mgmt(pair.pctx, "GET", "/projects");
        const rows = Array.isArray(listed.json) ? (listed.json as { id?: string; ref?: string }[]) : [];
        const asProject = rows.some((x) => x.id === pair!.replicaId || x.ref === pair!.replicaId);
        push({
          id: "RPA02d",
          title: "default disk: primary config/disk and filesystem, replica filesystem, config/disk for the replica's identifier, replica listed as a project",
          status: v.p.sizeBytes > 0 && v.r.sizeBytes > 0 ? "info" : "fail",
          detail: `primary ${diskLine(dPrimary)}; replica via config/disk: ${diskLine(dReplica)}; filesystems from metrics: primary ${gib(v.p.sizeBytes)} GiB (mount ${v.p.mount || "?"}, HTTP ${v.p.http}), replica ${gib(v.r.sizeBytes)} GiB (mount ${v.r.mount || "?"}, HTTP ${v.r.http}); replica listed in GET /projects: ${asProject}`,
          measurements: {
            primary_disk_gb: dPrimary.sizeGb,
            primary_fs_gib: gib(v.p.sizeBytes),
            replica_fs_gib: gib(v.r.sizeBytes),
            replica_over_primary_fs: ratio(v.r.sizeBytes, v.p.sizeBytes),
            replica_free_gib: gib(v.r.availBytes),
            replica_config_disk_http: dReplica.configHttp,
            replica_config_disk_gb: dReplica.sizeGb,
            replica_util_http: dReplica.utilHttp,
            replica_metrics_http: v.r.http,
            replica_listed_as_project: asProject ? "yes" : "no",
            docs_claim_replica_over_primary: 1.25,
          },
          evidence: `primary mounts: ${v.p.all}\nreplica mounts: ${v.r.all}`,
        });
      }

      /* ---- RPA02e: grow with the replica attached ---- */
      if (PHASES.has("grow")) {
        const before = await both(pair);
        const grow = await growDisk(pair.pctx, pair.ref, DISK_GB);
        const trail: string[] = [];
        let followed: number | "never" = "never";
        const t0 = Date.now();
        while (Date.now() - t0 < FOLLOW_MIN * 60_000) {
          const v = await both(pair);
          trail.push(`+${Math.round((Date.now() - t0) / 1000)}s primary fs ${gib(v.p.sizeBytes)} GiB, replica fs ${gib(v.r.sizeBytes)} GiB (metrics HTTP ${v.r.http})`);
          if (followed === "never" && v.r.sizeBytes > before.r.sizeBytes * 1.1) followed = Math.round((Date.now() - t0) / 1000);
          await sleep(60_000);
        }
        const after = await both(pair);
        push({
          id: "RPA02e",
          title: `POST config/disk to ${DISK_GB} GB with the replica attached; replica filesystem for ${FOLLOW_MIN} min`,
          status: grow.http < 300 ? "info" : "fail",
          detail: `POST ${grow.http}, primary filesystem read grown ${grow.grownS === "never" ? "never" : `${grow.grownS}s after`}; replica fs ${gib(before.r.sizeBytes)} -> ${gib(after.r.sizeBytes)} GiB; replica grew past 10% after ${followed} s`,
          measurements: {
            disk_post_http: grow.http,
            primary_grown_s: grow.grownS,
            replica_fs_gib_before: gib(before.r.sizeBytes),
            replica_fs_gib_after: gib(after.r.sizeBytes),
            replica_followed_after_s: followed,
            primary_fs_gib_after: gib(after.p.sizeBytes),
          },
          evidence: trail.join("\n"),
        });
        if (grow.http >= 300 || grow.grownS === "never") return out;

        /* ---- RPA02f: a replica created after the grow ---- */
        const dropped = await dropReplica(pair);
        const ok = await addReplica(pair, "RPA02f", 30 * 60_000);
        if (ok) {
          const v = await both(pair);
          push({
            id: "RPA02f2",
            title: "replica created after the grow: filesystem against the grown primary's",
            status: "info",
            detail: `${dropped}; primary ${gib(v.p.sizeBytes)} GiB, new replica ${gib(v.r.sizeBytes)} GiB (ratio ${ratio(v.r.sizeBytes, v.p.sizeBytes)}); the replica kept through the grow read ${gib(after.r.sizeBytes)} GiB`,
            measurements: {
              primary_fs_gib: gib(v.p.sizeBytes),
              new_replica_fs_gib: gib(v.r.sizeBytes),
              new_replica_over_primary_fs: ratio(v.r.sizeBytes, v.p.sizeBytes),
              attached_replica_fs_gib: gib(after.r.sizeBytes),
              replica_metrics_http: v.r.http,
            },
          });
        } else return out;
      }

      /* ---- RPA02g: the load ---- */
      if (PHASES.has("load") && pair.replica) {
        const rows = Math.round(LOAD_GB * ROWS_PER_GB);
        const points: VolPoint[] = [];
        let stop = false;
        const t0 = Date.now();
        const sampler = (async () => {
          while (!stop) {
            const v = await both(pair!).catch(() => null);
            if (v) points.push({ tS: Math.round((Date.now() - t0) / 1000), primaryAvail: v.p.availBytes, replicaAvail: v.r.availBytes, replicaHttp: v.r.http });
            await sleep(SAMPLE_MS);
          }
        })();
        let loadMsg = "";
        let relGb = Number.NaN;
        try {
          const c = await connectSession(pair.primary, pair.dbPass, 12, 10_000);
          await c.query("set statement_timeout = 0");
          await c.query("create table if not exists public.rpa2_fill (id bigint primary key, pad text not null)");
          for (let lo = 1; lo <= rows; lo += LOAD_CHUNK) {
            const hi = Math.min(rows, lo + LOAD_CHUNK - 1);
            await c.query(`insert into public.rpa2_fill select g, repeat(md5(g::text), 30) from generate_series(${lo}, ${hi}) g`);
          }
          const r = await c.query<{ gb: string }>("select (pg_total_relation_size('public.rpa2_fill') / 1073741824.0)::text as gb");
          relGb = Math.round(Number(r.rows[0]?.gb ?? Number.NaN) * 100) / 100;
          loadMsg = `${rows} rows, ${relGb} GiB total relation size, ${Math.round((Date.now() - t0) / 1000)} s`;
          await c.end().catch(() => {});
        } catch (e) {
          loadMsg = `load error ${errText(e)}`;
        }
        // catch-up: replica row count, bounded
        let replicaRows: number | string = "unreadable";
        const tc = Date.now();
        while (Date.now() - tc < CATCHUP_MIN * 60_000) {
          try {
            const rc = await connectSession(pair.replica, pair.dbPass, 1, 0);
            await rc.query("set statement_timeout = 0");
            const n = await rc.query<{ n: string }>("select count(*)::text as n from public.rpa2_fill");
            await rc.end().catch(() => {});
            replicaRows = Number(n.rows[0]?.n ?? 0);
            if (replicaRows >= rows) break;
          } catch (e) {
            replicaRows = `unreadable: ${errText(e).slice(0, 80)}`;
          }
          await sleep(20_000);
        }
        stop = true;
        await sampler;
        const stat = await sql(pair.pctx, "select state, sent_lsn::text, replay_lsn::text, pg_wal_lsn_diff(sent_lsn, replay_lsn)::bigint as behind_bytes from pg_stat_replication");
        const minReplica = points.filter((p) => p.replicaAvail >= 0).reduce((m, p) => Math.min(m, p.replicaAvail), Number.POSITIVE_INFINITY);
        const minPrimary = points.filter((p) => p.primaryAvail >= 0).reduce((m, p) => Math.min(m, p.primaryAvail), Number.POSITIVE_INFINITY);
        const metricsFailed = points.filter((p) => p.replicaHttp !== 200).length;
        const logs = await enospcLines(pair);
        const enospc = /No space left/.test(logs);
        push({
          id: "RPA02g",
          title: `load ${LOAD_GB} GB of ~1 KB rows on the primary; both filesystems every ${SAMPLE_MS / 1000} s; replica row count and ENOSPC lines`,
          status: loadMsg.startsWith("load error") ? "fail" : "info",
          detail: `${loadMsg}; replica rows ${replicaRows} of ${rows} after up to ${CATCHUP_MIN} min; lowest free space primary ${Number.isFinite(minPrimary) ? gib(minPrimary) : "?"} GiB, replica ${Number.isFinite(minReplica) ? gib(minReplica) : "?"} GiB over ${points.length} samples (${metricsFailed} replica metrics reads not HTTP 200); ENOSPC line in logs: ${enospc}`,
          measurements: {
            load_gb_requested: LOAD_GB,
            rows,
            relation_gib: relGb,
            replica_rows: typeof replicaRows === "number" ? replicaRows : replicaRows.slice(0, 60),
            replica_min_free_gib: Number.isFinite(minReplica) ? gib(minReplica) : "unread",
            primary_min_free_gib: Number.isFinite(minPrimary) ? gib(minPrimary) : "unread",
            replica_metrics_not_200: metricsFailed,
            enospc_in_logs: enospc ? "yes" : "no",
            pg_stat_replication_http: stat.status,
            replica_behind_bytes: String(stat.rows[0]?.behind_bytes ?? "none"),
          },
          evidence: [
            `pg_stat_replication: HTTP ${stat.status} ${JSON.stringify(stat.rows).slice(0, 300)}${stat.error}`,
            "-- samples (s, primary free GiB, replica free GiB, replica metrics HTTP)",
            ...points.map((p) => `${p.tS} ${gib(p.primaryAvail)} ${gib(p.replicaAvail)} ${p.replicaHttp}`),
            "-- logs endpoint",
            logs,
          ].join("\n"),
        });
      }

      /* ---- RPA02h: a replica added after the load ---- */
      if (PHASES.has("late") && pair.replica) {
        const dropped = await dropReplica(pair);
        const t1 = Date.now();
        const s = await setupReplica(pair.pctx, pair.ref, REGION);
        const trail: string[] = [`${dropped}`, ...s.attempts.map((a) => `setup ${a}`)];
        let served: number | "never" = "never";
        let lastId = "";
        while (s.status < 300 && Date.now() - t1 < SERVE_MIN * 60_000 && served === "never") {
          const e = (await poolerConfig(pair.pctx, pair.ref).catch(() => [])).find((x) => x.database_type === "READ_REPLICA");
          const v = e ? await vol(`${e.identifier}.supabase.co`, pair.keys.service) : undefined;
          if (e) {
            lastId = e.identifier;
            replicaId = e.identifier;
          }
          let up = false;
          if (e) {
            try {
              const c = await connectSession(e, pair.dbPass, 1, 0);
              await c.end().catch(() => {});
              up = true;
            } catch {
              up = false;
            }
          }
          trail.push(`+${Math.round((Date.now() - t1) / 1000)}s pooler entry ${e ? "present" : "absent"}, session ${up ? "up" : "down"}, replica fs avail ${v ? gib(v.availBytes) : "?"} GiB (metrics HTTP ${v?.http ?? "-"})`);
          if (up) served = Math.round((Date.now() - t1) / 1000);
          else await sleep(30_000);
        }
        pair.replicaId = lastId || pair.replicaId;
        const logs = await enospcLines(pair);
        push({
          id: "RPA02h",
          title: `replica created AFTER the load: serving within ${SERVE_MIN} min, filesystem trail, ENOSPC lines`,
          status: s.status < 300 ? "info" : "fail",
          detail: `setup HTTP ${s.status}; first session connection ${served === "never" ? `never within ${SERVE_MIN} min` : `after ${served} s`}; ENOSPC line in logs: ${/No space left/.test(logs)}`,
          measurements: { setup_http: s.status, served_after_s: served, enospc_in_logs: /No space left/.test(logs) ? "yes" : "no" },
          evidence: `${trail.join("\n")}\n-- logs endpoint\n${logs}`,
        });
      }
    } catch (e) {
      push({ id: "RPA02x", title: "module error", status: "fail", detail: errText(e) });
    } finally {
      const summary = await closePair(ctx, ref, replicaId, pair?.createdReplica ?? false, false, keep).catch((e) => `teardown error ${errText(e)}`);
      push({ id: "RPA02p", title: "teardown", status: "info", detail: `${summary}; module ran ${Math.round((Date.now() - t00) / 60_000)} min` });
    }
    return out;
  },
};

export default mod;
