/**
 * RPA04 - what disk does a promoted replica have?
 *
 * Claim under test (unverified): on promotion a replica is right-sized to about
 * 1.25x the database size. Two numbers that sound alike are kept apart: the
 * billing page's "a replica's disk is 1.25x the PRIMARY'S DISK" (docs, read
 * 2026-12-03) and the claim's 1.25x the DATABASE size. The module records
 * both ratios.
 *
 * There is no promotion path to drive. The public OpenAPI document (read
 * 2026-12-03) has `read-replicas/setup` and `read-replicas/remove` and nothing
 * that promotes; the Postgres project status enum carries `PROMOTING` but no
 * route names it; the docs mirror has no promotion page for read replicas; a
 * GitHub code search of supabase/supabase for four promotion route spellings
 * returned nothing (a search, not proof of absence). So this module is an
 * OBSERVER with an operator step, and an optional hook:
 *
 *   RPA04a-c  Small primary + same-region replica (pitr_7); PVLAB_RPA4_GB
 *             (1) GB of ~1 KB rows loaded AFTER the replica serves (RR09 runs 2
 *             and 3 shape; a replica added after a load never served in RR09
 *             run 1 and RR10)
 *   RPA04d    baseline: primary `config/disk` and filesystem, replica
 *             filesystem (node_exporter text on the replica host), database
 *             size, row counts on both nodes, whether `GET /projects/<replica
 *             identifier>` answers, whether the replica is listed in `GET
 *             /projects`
 *   RPA04e    the operator step. The log says which identifier to promote.
 *             If PVLAB_ENDPOINT_RPA_PROMOTE_URL is set it is POSTed with `{ref}`
 *             and `{replica}` substituted (PAT as Bearer), verbatim result
 *             recorded. Then, every 30 s for PVLAB_RPA4_WAIT_MIN (90), the
 *             promotion signature: the replica entry gone from the primary's
 *             pooler config, `pg_is_in_recovery()` false on the old replica
 *             entry, or the identifier appearing as a project
 *   RPA04f    after the signature plus 120 s: the promoted node's `config/disk`
 *             and `config/disk/util`, filesystem, database size (Management API
 *             SQL as the promoted project), the project row (status, name),
 *             both ratios, and the primary's status
 *   RPA04p    teardown: the promoted project is deleted (it is a standalone,
 *             billable project now), then the primary
 *
 * If nothing promotes within the wait, RPA04e is `info` "not promoted" and the
 * module ends after teardown; that is a result about the lab's access, not
 * about the platform.
 *
 * DESTRUCTIVE and BILLABLE: Small primary, Small replica, pitr_7, and after a
 * promotion a second Small project, for the wait plus about 30 minutes (README).
 * The wait is real money: PVLAB_RPA4_WAIT_MIN bounds it.
 */
import { mgmt } from "../../../harness/src/mgmt";
import { sql } from "../../../harness/src/platform";
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { connectSession, forRef, poolerConfig } from "../../replica-routing/lib/rr";
import { closePair, openPair, redactor, type Pair } from "../lib/pair";
import { diskLine, diskView, errText, gib, ratio, readVolume, sleep } from "../lib/rpa";

const REGION = process.env.PVLAB_RPA_REGION ?? "ap-southeast-1";
const ORG_ROLE = process.env.PVLAB_RPA_ORG_ROLE ?? "pro";
const LOAD_GB = Number(process.env.PVLAB_RPA4_GB ?? 1);
const WAIT_MIN = Number(process.env.PVLAB_RPA4_WAIT_MIN ?? 90);
const SETTLE_S = 120;
const LOAD_CHUNK = 250_000;
const ROWS_PER_GB = 1_050_000;

const mod: TestModule = {
  id: "RPA04",
  title: "Disk size of a promoted read replica against its database size and the primary's disk (observer with an operator step)",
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
      return [{ id: "RPA04", title: this.title, status: "skip", detail: `PVLAB_ORG_${ORG_ROLE.toUpperCase()} and PVLAB_PEER_RPA_PRIMARY both unset` }];
    }
    const keep = process.env.PVLAB_RPA_KEEP === "1";
    const promoteUrl = ctx.endpoints.rpa_promote_url ?? "";
    let pair: Pair | null = null;
    let promotedDeleted = "not promoted";

    try {
      pair = await openPair(
        ctx,
        { tag: "RPA04", orgRole: ORG_ROLE, region: REGION, size: "small", pitr: true, diskGb: 0, replica: true, replicaMaxMs: 30 * 60_000, allowReuse: true },
        push,
        (r, rid) => {
          ref = r;
          replicaId = rid;
        },
      );
      if (!pair || !pair.replica) return out;
      const p: Pair = pair;
      const get = (path: string) => mgmt(forRef(ctx, p.ref), "GET", path);

      /* ---- load AFTER the replica serves ---- */
      const rows = Math.round(LOAD_GB * ROWS_PER_GB);
      try {
        const c = await connectSession(p.primary, p.dbPass, 12, 10_000);
        await c.query("set statement_timeout = 0");
        await c.query("create table if not exists public.rpa4_fill (id bigint primary key, pad text not null)");
        for (let lo = 1; lo <= rows; lo += LOAD_CHUNK) {
          await c.query(`insert into public.rpa4_fill select g, repeat(md5(g::text), 30) from generate_series(${lo}, ${Math.min(rows, lo + LOAD_CHUNK - 1)}) g on conflict do nothing`);
        }
        await c.end().catch(() => {});
      } catch (e) {
        push({ id: "RPA04c", title: `load ${LOAD_GB} GB after the replica serves`, status: "fail", detail: errText(e) });
        return out;
      }

      /* ---- RPA04d: baseline ---- */
      const count = async (e: Pair["primary"]): Promise<number | string> => {
        for (let i = 0; i < 30; i++) {
          try {
            const c = await connectSession(e, p.dbPass, 1, 0);
            await c.query("set statement_timeout = 0");
            const r = await c.query<{ n: string }>("select count(*)::text as n from public.rpa4_fill");
            await c.end().catch(() => {});
            if (Number(r.rows[0]?.n) >= rows || e === p.primary) return Number(r.rows[0]?.n);
          } catch {
            /* retry */
          }
          await sleep(20_000);
        }
        return "unreadable or behind after 10 min";
      };
      const dbBytes = async (c: Ctx): Promise<number> => {
        const r = await sql(c, "select pg_database_size(current_database())::text as b");
        return r.status === 201 ? Number(r.rows[0]?.b ?? Number.NaN) : Number.NaN;
      };
      const nPrimary = await count(p.primary);
      const nReplica = await count(p.replica!);
      const dPrimary = await diskView(get, p.ref);
      const v = { p: await readVolume(`${p.ref}.supabase.co`, p.keys.service), r: await readVolume(`${p.replicaId}.supabase.co`, p.keys.service) };
      const asProject = await mgmt(p.pctx, "GET", `/projects/${p.replicaId}`).catch(() => null);
      const dbBefore = await dbBytes(p.pctx);
      push({
        id: "RPA04d",
        title: "baseline before promotion: database size, primary disk, replica filesystem, row counts, replica as a project",
        status: "info",
        detail: `database ${gib(dbBefore)} GiB; primary ${diskLine(dPrimary)}; replica fs ${gib(v.r.sizeBytes)} GiB free ${gib(v.r.availBytes)} (metrics HTTP ${v.r.http}); rows primary ${nPrimary}, replica ${nReplica}; GET /projects/<replica identifier> HTTP ${asProject?.status ?? 0}`,
        measurements: {
          database_gib: gib(dbBefore),
          primary_disk_gb: dPrimary.sizeGb,
          primary_fs_gib: gib(v.p.sizeBytes),
          replica_fs_gib_before: gib(v.r.sizeBytes),
          replica_over_primary_fs_before: ratio(v.r.sizeBytes, v.p.sizeBytes),
          replica_as_project_http_before: asProject?.status ?? 0,
        },
      });

      /* ---- RPA04e: the operator step ---- */
      let hook = "no PVLAB_ENDPOINT_RPA_PROMOTE_URL set";
      if (promoteUrl) {
        const url = promoteUrl.replaceAll("{ref}", p.ref).replaceAll("{replica}", p.replicaId);
        const res = await fetch(url, { method: "POST", headers: { Authorization: `Bearer ${ctx.pat}` }, signal: AbortSignal.timeout(60_000) }).catch((e: unknown) => ({ status: 0, text: async () => errText(e) }));
        hook = `POST ${san(url)} -> HTTP ${res.status} ${(await res.text()).slice(0, 200)}`;
      }
      ctx.log(`RPA04e: PROMOTE the replica with identifier ${p.replicaId} now (Dashboard or support); waiting up to ${WAIT_MIN} min. ${hook}`);
      const t0 = Date.now();
      let signature = "";
      const trail: string[] = [];
      while (Date.now() - t0 < WAIT_MIN * 60_000 && !signature) {
        await sleep(30_000);
        const entry = (await poolerConfig(p.pctx, p.ref).catch(() => [])).find((x) => x.database_type === "READ_REPLICA");
        let rec = "unreadable";
        try {
          const c = await connectSession(p.replica!, p.dbPass, 1, 0);
          rec = String((await c.query<{ r: boolean }>("select pg_is_in_recovery() as r")).rows[0]?.r);
          await c.end().catch(() => {});
        } catch {
          rec = "unreachable";
        }
        const listed = await mgmt(p.pctx, "GET", "/projects").then((r) => (Array.isArray(r.json) ? (r.json as { id?: string; ref?: string }[]).some((x) => x.id === p.replicaId || x.ref === p.replicaId) : false)).catch(() => false);
        trail.push(`+${Math.round((Date.now() - t0) / 1000)}s pooler replica entry ${entry ? "present" : "gone"}, in_recovery ${rec}, listed as project ${listed}`);
        if (!entry) signature = "replica entry gone from the primary's pooler config";
        else if (rec === "false") signature = "pg_is_in_recovery() false on the old replica entry";
        else if (listed) signature = "replica identifier listed in GET /projects";
      }
      push({
        id: "RPA04e",
        title: "operator step: promote the replica; promotion signature watched every 30 s",
        status: "info",
        detail: signature ? `promotion seen after ${Math.round((Date.now() - t0) / 1000)} s: ${signature}; hook: ${hook}` : `not promoted within ${WAIT_MIN} min; hook: ${hook}`,
        measurements: { promoted: signature ? "yes" : "no", signature: signature || "none", hook_used: promoteUrl ? "yes" : "no" },
        evidence: trail.join("\n"),
      });
      if (!signature) return out;

      /* ---- RPA04f: after promotion ---- */
      await sleep(SETTLE_S * 1000);
      const rctx = forRef(ctx, p.replicaId);
      const dRep = await diskView((path) => mgmt(rctx, "GET", path), p.replicaId);
      const vAfter = await readVolume(`${p.replicaId}.supabase.co`, p.keys.service);
      const dbAfter = await dbBytes(rctx);
      const row = await mgmt(p.pctx, "GET", `/projects/${p.replicaId}`).catch(() => null);
      const prim = await mgmt(p.pctx, "GET", `/projects/${p.ref}`).catch(() => null);
      const rj = (row?.json ?? {}) as { status?: string };
      const gbDisk = dRep.sizeGb > 0 ? dRep.sizeGb : Number.NaN;
      push({
        id: "RPA04f",
        title: "promoted node: config/disk, filesystem, database size, both ratios",
        status: "info",
        detail: `promoted ${diskLine(dRep)}; filesystem ${gib(vAfter.sizeBytes)} GiB (metrics HTTP ${vAfter.http}); database ${gib(dbAfter)} GiB; project row HTTP ${row?.status ?? 0} status ${rj.status ?? "?"}; primary status ${String(((prim?.json ?? {}) as { status?: string }).status ?? "?")}`,
        measurements: {
          promoted_disk_gb: dRep.sizeGb,
          promoted_fs_gib: gib(vAfter.sizeBytes),
          promoted_database_gib: gib(dbAfter),
          promoted_disk_over_database: ratio(gbDisk, dbAfter / 1024 ** 3),
          promoted_fs_over_database: ratio(vAfter.sizeBytes, dbAfter),
          promoted_over_primary_disk: ratio(gbDisk, dPrimary.sizeGb),
          promoted_fs_over_replica_fs_before: ratio(vAfter.sizeBytes, v.r.sizeBytes),
          claim_over_database: 1.25,
          docs_claim_replica_over_primary_disk: 1.25,
          promoted_config_disk_http: dRep.configHttp,
          promoted_project_status: rj.status ?? "?",
        },
      });
      // The promoted node is a standalone project now: delete it before the primary.
      const del = await mgmt(p.pctx, "DELETE", `/projects/${p.replicaId}`).catch(() => null);
      promotedDeleted = `promoted project delete ${del?.status ?? 0}`;
    } catch (e) {
      push({ id: "RPA04x", title: "module error", status: "fail", detail: errText(e) });
    } finally {
      const summary = await closePair(ctx, ref, replicaId, pair?.createdReplica ?? false, pair?.reused ?? false, keep).catch((e) => `teardown error ${errText(e)}`);
      push({ id: "RPA04p", title: "teardown", status: "info", detail: `${promotedDeleted}; ${summary}` });
    }
    return out;
  },
};

export default mod;
