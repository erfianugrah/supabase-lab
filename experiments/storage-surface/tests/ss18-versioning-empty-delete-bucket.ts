/**
 * SS18 - object versioning: deleting and emptying a bucket that holds
 * versions (adversarial: does a version survive a bucket delete, and does a SQL
 * delete orphan the bytes of a noncurrent version).
 *
 * Claims (docs/research/raw/2026-12-15-lw16/src-object-versioning.md "Empty or
 * delete a bucket"; src-storage-delete-objects.md; blog "Emptying a bucket
 * deletes every version for good"):
 *   - `deleteBucket` "fails with `ResourceNotEmpty` while the bucket has any
 *     noncurrent version or delete marker, even if listing the bucket returns
 *     no current objects";
 *   - `emptyBucket` "deletes every object in the bucket, including all
 *     noncurrent versions and delete markers", "runs in the background and can
 *     take up to an hour", "adds no delete markers", unrecoverable; the
 *     200,000-object limit "counts every version and delete marker" (NOT
 *     tested: it needs more than 200,000 rows).
 * Prior art cited, not re-measured: SS01b/SS01c (2026-10-10) the SQL delete
 * guard and that a SQL-deleted row's backing file survives (a row re-inserted
 * with the original `version` serves the bytes again), on unversioned buckets.
 *
 *   SS18a  bucket with a path whose current version is a delete marker (the
 *          default listing is empty): deleteBucket; controls: an unversioned
 *          bucket holding a current object, a versioned bucket with nothing
 *   SS18b  emptyBucket on that bucket: response, then every 5 s (30 s after the
 *          first two minutes) the REST all-versions listing, the
 *          `storage.objects` row count (postgres) and an S3 ListObjectsV2, with
 *          marker and version counts, until zero or 70 minutes; deleteBucket;
 *          recreate the same name and look for rows or readable old ids
 *   SS18c  the same on 300 keys x 3 versions + a marker each (1,200 rows): does
 *          deleteBucket right after emptyBucket answer ResourceNotEmpty, time
 *          to zero, row counts over time, markers added or not
 *   SS18d  SQL: DELETE of a noncurrent row and of a current row as postgres
 *          (guard `storage.allow_delete_query`), the row re-inserted with its
 *          original `version`: are the bytes of that version served again; the
 *          control re-inserts a row whose version was deleted through the API;
 *          DELETE FROM storage.buckets on a versioned bucket holding rows
 *
 * One project `ss-lw16-ss18-<epoch>` in the lab org (Team plan), ap-southeast-1,
 * deleted in `finally`. Runs up to about 80 minutes; start it detached.
 *
 * DESTRUCTIVE: one project. Cost: compute hours only.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { mgmtSql, pgSession, ensureCanaryDeps, s3cfg } from "../lib";
import { allRows, closeProject, mkBucket, mustUp, openProject, rowsLine, sdkLine, sdkVersions, sleep, type Lw, type Row } from "../lw16";

const CANARY = new URL("../canary/", import.meta.url).pathname;

async function s3list(lw: Lw, bucket: string, prefix = ""): Promise<{ ok: boolean; n: number; text: string }> {
  const proc = Bun.spawn(["bun", "s3ver.ts"], { cwd: CANARY, stdin: new Blob([JSON.stringify({ cfg: s3cfg(lw.p, "api"), op: { cmd: "ListObjectsV2", bucket, prefix } })]), stdout: "pipe", stderr: "pipe" });
  const o = await new Response(proc.stdout).text();
  await proc.exited;
  try {
    const j = JSON.parse(o.trim().split("\n").at(-1) ?? "{}");
    return j.ok ? { ok: true, n: (j.keys as string[]).length, text: `${(j.keys as string[]).length} keys` } : { ok: false, n: -1, text: `${j.status} ${j.code}` };
  } catch {
    return { ok: false, n: -1, text: "unparsed" };
  }
}

async function countRows(ctx: Ctx, ref: string, bucket: string): Promise<{ total: number; markers: number; noncurrent: number }> {
  const r = await mgmtSql(ctx, ref, `select count(*)::int as total, count(*) filter (where is_delete_marker)::int as markers, count(*) filter (where archived_at is not null)::int as noncurrent from storage.objects where bucket_id = '${bucket}'`);
  const x = r.rows[0] ?? {};
  return { total: Number(x.total ?? -1), markers: Number(x.markers ?? -1), noncurrent: Number(x.noncurrent ?? -1) };
}

async function restCount(lw: Lw, bucket: string): Promise<{ n: number; markers: number; noncurrent: number }> {
  let n = 0;
  let markers = 0;
  let noncurrent = 0;
  let cursor: string | undefined;
  for (let i = 0; i < 50; i++) {
    const { data, error } = await lw.sb.storage.from(bucket).listV2({ noncurrentVersions: "include", deleteMarkers: "include", limit: 1000, cursor });
    if (error || !data) return { n: -1, markers: -1, noncurrent: -1 };
    for (const o of data.objects) {
      n++;
      if (o.is_delete_marker) markers++;
      if (o.archived_at) noncurrent++;
    }
    if (!data.hasNext || !data.nextCursor) break;
    cursor = data.nextCursor;
  }
  return { n, markers, noncurrent };
}

const mod: TestModule = {
  id: "SS18",
  title: "object versioning: deleteBucket and emptyBucket with versions and markers; SQL deletes of versions",
  where: "local",
  requires: ["pat"],
  destructive: true,
  async run(ctx: Ctx): Promise<TestResult[]> {
    if (!ctx.orgs.pro) return [{ id: "SS18", title: "SS18", status: "skip", detail: "PVLAB_ORG_PRO not set (pass the Team org slug)" }];
    const out: TestResult[] = [];
    let ref = "";
    try {
      let lw: Lw;
      try {
        lw = await openProject(ctx, "ss18");
      } catch (e) {
        ref = (e as { ref?: string }).ref ?? "";
        throw e;
      }
      ref = lw.p.ref;
      if (lw.capabilityObjectVersioning !== true) {
        out.push({ id: "SS18", title: "SS18 blocked", status: "skip", detail: `capabilities.object_versioning=${lw.capabilityObjectVersioning} (SS13)` });
        return out;
      }
      await ensureCanaryDeps();
      const sdk = sdkVersions();
      const sizeId = (rows: Row[], n: number) => rows.find((r) => !r.marker && r.size === n)?.version ?? "";

      /** Poll REST, SQL and S3 until zero rows (or `maxMs`); returns the trace and the seconds to zero per view. */
      const drain = async (bucket: string, maxMs: number) => {
        const t0 = Date.now();
        const trace: string[] = [];
        const zero: Record<string, number> = {};
        let maxMarkers = 0;
        let last = { rest: -1, sql: -1, s3: -1 };
        for (;;) {
          const el = Date.now() - t0;
          const [rc, sc, s3c] = await Promise.all([restCount(lw, bucket), countRows(ctx, ref, bucket), s3list(lw, bucket)]);
          last = { rest: rc.n, sql: sc.total, s3: s3c.n };
          maxMarkers = Math.max(maxMarkers, sc.markers);
          const t = Math.round(el / 1000);
          trace.push(`${t}s rest=${rc.n}(${rc.noncurrent}nc,${rc.markers}dm) sql=${sc.total}(${sc.noncurrent}nc,${sc.markers}dm) s3=${s3c.text}`);
          if (zero.rest === undefined && rc.n === 0) zero.rest = t;
          if (zero.sql === undefined && sc.total === 0) zero.sql = t;
          if (zero.s3 === undefined && s3c.n === 0) zero.s3 = t;
          if (zero.rest !== undefined && zero.sql !== undefined && zero.s3 !== undefined) break;
          if (el > maxMs) break;
          await sleep(el < 120_000 ? 5000 : 30_000);
        }
        return { trace, zero, maxMarkers, last, seconds: Math.round((Date.now() - t0) / 1000) };
      };
      const putBlob = async (bucket: string, key: string, size: number, ch: string) => mustUp(lw, bucket, key, size, ch);

      // ---- SS18a: deleteBucket refusals ----
      let e1 = "";
      let e1v1 = "";
      {
        const m: Record<string, string> = { ...sdk, org_plan: lw.plan, storage_version: lw.storageVersion };
        e1 = await mkBucket(lw, "e1", "ENABLED");
        await putBlob(e1, "a/gone.bin", 1000, "a");
        await putBlob(e1, "a/gone.bin", 2000, "b");
        e1v1 = sizeId(await allRows(lw.sb, e1, "a/gone.bin"), 1000);
        await lw.sb.storage.from(e1).remove(["a/gone.bin"]);
        m.rows = rowsLine(await allRows(lw.sb, e1, "a/gone.bin"));
        const dl = await lw.sb.storage.from(e1).listV2({});
        m.listV2_default_objects = String((dl.data as any)?.objects?.length ?? sdkLine(dl));
        const l1 = await lw.sb.storage.from(e1).list();
        m.list_v1_default_entries = String(l1.data?.length ?? sdkLine(l1));
        const d1 = await lw.sb.storage.deleteBucket(e1);
        m.deleteBucket_marker_only_bucket = sdkLine(d1) + ` data=${JSON.stringify(d1.data)?.slice(0, 80)}`;
        const raw1 = await fetch(`${lw.rest}/bucket/${e1}`, { method: "DELETE", headers: lw.svc });
        m.deleteBucket_raw = `${raw1.status} ${(await raw1.text()).slice(0, 200)}`;
        m.bucket_still_there = String(!(await lw.sb.storage.getBucket(e1)).error);
        // controls
        const u = await mkBucket(lw, "ctlu", "DISABLED");
        await putBlob(u, "x.bin", 1000, "u");
        const du = await lw.sb.storage.deleteBucket(u);
        m.control_unversioned_with_current_object = sdkLine(du);
        const ve = await mkBucket(lw, "ctle", "ENABLED");
        const dve = await lw.sb.storage.deleteBucket(ve);
        m.control_versioned_empty = sdkLine(dve);
        const vn = await mkBucket(lw, "ctln", "ENABLED");
        await putBlob(vn, "x.bin", 1000, "n");
        await putBlob(vn, "x.bin", 2000, "o");
        const dvn = await lw.sb.storage.deleteBucket(vn);
        m.control_versioned_current_plus_noncurrent = sdkLine(dvn);
        const refused = !d1.error ? "accepted" : String((d1.error as any).message ?? d1.error);
        out.push({
          id: "SS18a",
          title: "deleteBucket while the bucket holds only noncurrent versions and a delete marker (default listing empty)",
          status: /ResourceNotEmpty/i.test(JSON.stringify(d1.error ?? {}) + (m.deleteBucket_raw ?? "")) ? "pass" : "fail",
          detail: `deleteBucket: ${refused}; raw: ${m.deleteBucket_raw?.slice(0, 120)}`,
          measurements: m,
        });
      }

      // ---- SS18b: emptyBucket on the small bucket, then delete and recreate ----
      {
        const m: Record<string, string> = {};
        const before = await countRows(ctx, ref, e1);
        m.rows_before = JSON.stringify(before);
        const em = await lw.sb.storage.emptyBucket(e1);
        m.emptyBucket_response = sdkLine(em) + ` data=${JSON.stringify(em.data)?.slice(0, 100)}`;
        const dr = await drain(e1, 70 * 60_000);
        m.trace = dr.trace.slice(0, 40).join(" ; ") + (dr.trace.length > 40 ? ` ; ... (${dr.trace.length} samples)` : "");
        m.seconds_to_zero_rest = String(dr.zero.rest ?? "not within 70 min");
        m.seconds_to_zero_sql = String(dr.zero.sql ?? "not within 70 min");
        m.seconds_to_zero_s3 = String(dr.zero.s3 ?? "not within 70 min");
        m.max_markers_seen_in_sql_during_drain = String(dr.maxMarkers);
        m.markers_added_by_emptyBucket = String(dr.maxMarkers > before.markers);
        const del = await lw.sb.storage.deleteBucket(e1);
        m.deleteBucket_after_empty = sdkLine(del);
        const re = await lw.sb.storage.createBucket(e1, { public: false, versioningStatus: "ENABLED" });
        m.recreate_same_name = sdkLine(re);
        const after = await countRows(ctx, ref, e1);
        m.rows_in_recreated_bucket_sql = JSON.stringify(after);
        m.rows_in_recreated_bucket_rest = JSON.stringify(await restCount(lw, e1));
        m.download_old_version_id_in_recreated_bucket = await (async () => {
          const r = await lw.sb.storage.from(e1).download("a/gone.bin", { versionId: e1v1 });
          return r.error ? sdkLine(r) : `${(await r.data.arrayBuffer()).byteLength}B (bytes served)`;
        })();
        m.download_current_in_recreated_bucket = await (async () => {
          const r = await lw.sb.storage.from(e1).download("a/gone.bin");
          return r.error ? sdkLine(r) : `${(await r.data.arrayBuffer()).byteLength}B (bytes served)`;
        })();
        out.push({
          id: "SS18b",
          title: "emptyBucket on a bucket with versions and a marker: time to zero in REST, SQL and S3 views; markers added; delete, recreate, resurrection",
          status: "info",
          detail: `to zero: rest ${m.seconds_to_zero_rest}s, sql ${m.seconds_to_zero_sql}s, s3 ${m.seconds_to_zero_s3}s; markers added: ${m.markers_added_by_emptyBucket}; recreated bucket rows ${m.rows_in_recreated_bucket_sql}`,
          measurements: m,
        });
      }

      // ---- SS18c: a 1,200-row bucket ----
      {
        const m: Record<string, string> = {};
        const e2 = await mkBucket(lw, "e2", "ENABLED");
        const keys = Array.from({ length: 300 }, (_, i) => `k/${String(i).padStart(4, "0")}.bin`);
        const t0 = Date.now();
        let next = 0;
        const worker = async () => {
          for (;;) {
            const i = next++;
            if (i >= keys.length) return;
            const k = keys[i]!;
            await putBlob(e2, k, 1000, "a");
            await putBlob(e2, k, 2000, "b");
            await putBlob(e2, k, 3000, "c");
            const r = await lw.sb.storage.from(e2).remove([k]);
            if (r.error) throw new Error(`seed remove ${k}: ${sdkLine(r)}`);
          }
        };
        await Promise.all(Array.from({ length: 12 }, worker));
        m.seed_seconds = String(Math.round((Date.now() - t0) / 1000));
        const before = await countRows(ctx, ref, e2);
        m.rows_before = JSON.stringify(before);
        const em = await lw.sb.storage.emptyBucket(e2);
        m.emptyBucket_response = sdkLine(em) + ` data=${JSON.stringify(em.data)?.slice(0, 100)}`;
        const eAt = Date.now();
        const dEarly = await lw.sb.storage.deleteBucket(e2);
        m.deleteBucket_right_after_emptyBucket_response = `${sdkLine(dEarly)} (after ${Date.now() - eAt} ms)`;
        const dr = await drain(e2, 70 * 60_000);
        m.trace = dr.trace.slice(0, 40).join(" ; ") + (dr.trace.length > 40 ? ` ; ... (${dr.trace.length} samples)` : "");
        m.seconds_to_zero_rest = String(dr.zero.rest ?? "not within 70 min");
        m.seconds_to_zero_sql = String(dr.zero.sql ?? "not within 70 min");
        m.seconds_to_zero_s3 = String(dr.zero.s3 ?? "not within 70 min");
        m.markers_before = String(before.markers);
        m.max_markers_seen_during_drain = String(dr.maxMarkers);
        m.markers_added_by_emptyBucket = String(dr.maxMarkers > before.markers);
        const del = await lw.sb.storage.deleteBucket(e2);
        m.deleteBucket_after_zero = sdkLine(del);
        out.push({
          id: "SS18c",
          title: "emptyBucket on 300 keys x 3 versions + marker (1,200 rows): response, deleteBucket during the background delete, time to zero",
          status: "info",
          detail: `rows ${before.total}; to zero: rest ${m.seconds_to_zero_rest}s, sql ${m.seconds_to_zero_sql}s, s3 ${m.seconds_to_zero_s3}s; early deleteBucket: ${m.deleteBucket_right_after_emptyBucket_response}`,
          measurements: m,
        });
      }

      // ---- SS18d: SQL deletes of versions and the orphan probe ----
      {
        const m: Record<string, string> = {};
        const b = await mkBucket(lw, "sq", "ENABLED");
        const P = "q/o.bin";
        for (const [n, ch] of [[1000, "a"], [2000, "b"], [3000, "c"], [4000, "d"]] as const) await putBlob(b, P, n, ch);
        const rows0 = await allRows(lw.sb, b, P);
        const id = (n: number) => sizeId(rows0, n);
        const c = await pgSession(ctx, lw.p);
        try {
          const rowOf = async (version: string) => (await c.query("select to_jsonb(o) - 'path_tokens' as j from storage.objects o where bucket_id=$1 and name=$2 and version=$3", [b, P, version])).rows[0]?.j as Record<string, unknown> | undefined;
          const reinsert = async (row: Record<string, unknown>) =>
            (
              await c.query(
                "insert into storage.objects (id,bucket_id,name,owner,created_at,updated_at,last_accessed_at,metadata,version,owner_id,user_metadata,archived_at,is_delete_marker,is_versioned) select id,bucket_id,name,owner,created_at,updated_at,last_accessed_at,metadata,version,owner_id,user_metadata,archived_at,is_delete_marker,is_versioned from jsonb_populate_record(null::storage.objects, $1::jsonb)",
                [JSON.stringify(row)],
              )
            ).rowCount ?? 0;
          const sqlDelete = async (version: string, guard: boolean) => {
            if (guard) await c.query("set storage.allow_delete_query = 'true'");
            try {
              return (await c.query("delete from storage.objects where bucket_id=$1 and name=$2 and version=$3", [b, P, version])).rowCount ?? 0;
            } catch (e) {
              return `ERR ${(e as Error).message.slice(0, 120)}`;
            } finally {
              if (guard) await c.query("reset storage.allow_delete_query");
            }
          };
          const probe = async (versionId: string) => {
            const r = await lw.sb.storage.from(b).download(P, { versionId });
            return r.error ? sdkLine(r) : `${(await r.data.arrayBuffer()).byteLength}B bytes served`;
          };
          const v1 = id(1000);
          const v2 = id(2000);
          const v3 = id(3000);
          const v4 = id(4000);
          const r1 = await rowOf(v1);
          const r3 = await rowOf(v3);
          const r4 = await rowOf(v4);
          // noncurrent v1: guard on, delete, re-insert with the original version
          m.sql_delete_noncurrent_without_guard = String(await sqlDelete(v1, false));
          m.sql_delete_noncurrent_with_guard = String(await sqlDelete(v1, true));
          m.read_v1_after_sql_delete = await probe(v1);
          if (r1) m.reinsert_v1_rows = String(await reinsert(r1));
          m.read_v1_after_reinsert_original_version = await probe(v1);
          // control: delete v2 through the API, re-insert its row
          const r2 = await rowOf(v2);
          const api = await lw.sb.storage.from(b).remove([{ path: P, versionId: v2 }]);
          m.control_api_delete_v2 = sdkLine(api);
          if (r2) m.control_reinsert_v2_rows = String(await reinsert(r2));
          m.control_read_v2_after_api_delete_and_reinsert = await probe(v2);
          // current v4: SQL delete, the object at the path
          m.sql_delete_current_with_guard = String(await sqlDelete(v4, true));
          m.rows_after_sql_delete_current = rowsLine(await allRows(lw.sb, b, P));
          m.read_current_after_sql_delete_of_current = await (async () => {
            const r = await lw.sb.storage.from(b).download(P);
            return r.error ? sdkLine(r) : `${(await r.data.arrayBuffer()).byteLength}B`;
          })();
          if (r4) m.reinsert_v4_rows = String(await reinsert(r4));
          m.read_v4_after_reinsert = await probe(v4);
          // v3: marker state; delete the whole bucket row by SQL while versions exist
          m.bucket_sql_delete_without_guard = await c.query("delete from storage.buckets where id=$1", [b]).then((r) => String(r.rowCount), (e: Error) => `ERR ${e.message.slice(0, 120)}`);
          await c.query("set storage.allow_delete_query = 'true'");
          m.bucket_sql_delete_with_guard = await c.query("delete from storage.buckets where id=$1", [b]).then((r) => String(r.rowCount), (e: Error) => `ERR ${e.message.slice(0, 160)}`);
          await c.query("reset storage.allow_delete_query");
          void r3;
          m.bucket_still_exists_after_sql = String(!(await lw.sb.storage.getBucket(b)).error);
        } finally {
          await c.end().catch(() => {});
        }
        out.push({ id: "SS18d", title: "SQL deletes of a noncurrent and the current version, re-insert with the original version id, a bucket-row delete with versions present", status: "info", detail: `read v1 after SQL delete: ${m.read_v1_after_sql_delete}; after re-insert: ${m.read_v1_after_reinsert_original_version}; control v2 after API delete + re-insert: ${m.control_read_v2_after_api_delete_and_reinsert}`, measurements: m });
      }
    } catch (e) {
      out.push({ id: "SS18", title: "SS18 aborted", status: "fail", detail: `threw: ${(e as Error).message}` });
    } finally {
      if (ref) {
        const del = await closeProject(ctx, ref, "ss18");
        out.push({ id: "SS18_teardown", title: "project deleted", status: del.status >= 200 && del.status < 300 ? "info" : "fail", detail: `DELETE HTTP ${del.status} at ${del.at}` });
      }
    }
    return out;
  },
};

export default mod;
