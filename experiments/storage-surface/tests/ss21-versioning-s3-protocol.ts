/**
 * SS21 - S3 protocol on a versioned bucket (alpha caveat).
 *
 * Claims (docs/research/raw/2026-12-15-lw16/src-object-versioning.md,
 * "Limitations", and src-storage-delete-objects.md):
 *   - "The S3 protocol doesn't currently support versioning semantics. S3
 *     support for versioning is in development." (object-versioning page);
 *   - with versioning on, `aws s3 sync --delete` "adds a delete marker for each
 *     object and keeps every version, so storage usage stays the same"
 *     (delete-objects page).
 *
 * What S3 calls do to a versioned bucket's REST-visible state: each S3 call is
 * followed by a service-role `listV2` of all versions and markers. Payloads
 * are byte-length coded. Calls: GetBucketVersioning (versioned and DISABLED
 * bucket), PutBucketVersioning, PutObject over an existing key, DeleteObject
 * with and without VersionId, GetObject/HeadObject with VersionId,
 * ListObjectVersions, ListObjectsV2 with a marker current, CopyObject over an
 * existing key and with `?versionId=` on the source, a one-part multipart
 * overwrite, DeleteObjects, and the AWS CLI's `aws s3 sync --delete` of an
 * empty directory (AWS CLI version recorded).
 *
 * Credentials: the session-token form of Storage S3 auth (key id = project
 * ref, secret = anon key, session token = service JWT), set only in the
 * child's environment. Prior art cited, not re-measured: SS03/SS11 (2026-10-12,
 * 2026-10-23) show S3 and REST share one object model; SS02 (2026-10-10) the S3
 * key matrix.
 *
 * One project `ss-lw16-ss21-<epoch>` in the lab org (Team plan), ap-southeast-1,
 * deleted in `finally`.
 *
 * DESTRUCTIVE: one project. Cost: minutes of default compute.
 */
import { mkdirSync, mkdtempSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { ensureCanaryDeps, s3cfg } from "../lib";
import { allRows, closeProject, mkBucket, mustUp, openProject, rowsLine, sdkVersions, type Lw, type Row } from "../lw16";

const CANARY = new URL("../canary/", import.meta.url).pathname;

async function s3(lw: Lw, op: Record<string, unknown>): Promise<Record<string, any>> {
  const proc = Bun.spawn(["bun", "s3ver.ts"], { cwd: CANARY, stdin: new Blob([JSON.stringify({ cfg: s3cfg(lw.p, "api"), op })]), stdout: "pipe", stderr: "pipe" });
  const [o, e] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  const code = await proc.exited;
  const last = o.trim().split("\n").at(-1) ?? "";
  if (code !== 0 || !last) throw new Error(`s3ver.ts exited ${code}: ${e.slice(-300)}`);
  return JSON.parse(last);
}

const brief = (r: Record<string, any>) => {
  if (!r.ok) return `ERR ${r.status} ${r.code}: ${String(r.message).slice(0, 110)}`;
  const bits = [`${r.status}`];
  if (r.versionId) bits.push(`VersionId=${String(r.versionId).slice(0, 8)}`);
  if (r.deleteMarker !== null && r.deleteMarker !== undefined) bits.push(`DeleteMarker=${r.deleteMarker}`);
  if (r.bytes !== undefined) bits.push(`${r.bytes}B '${r.first}'`);
  if (r.Status !== undefined) bits.push(`Status=${r.Status}`);
  if (r.keys) bits.push(`keys=[${(r.keys as string[]).join(",")}]`);
  if (r.versions) bits.push(`versions=${(r.versions as any[]).length} markers=${(r.deleteMarkers as any[]).length}`);
  if (r.deleted) bits.push(`deleted=${JSON.stringify(r.deleted).slice(0, 100)}`);
  if (r.errors?.length) bits.push(`errors=${JSON.stringify(r.errors).slice(0, 100)}`);
  return bits.join(" ");
};

async function exec(cmd: string[], env: Record<string, string>, cwd?: string) {
  const p = Bun.spawn(cmd, { cwd, env: { ...process.env, ...env }, stdout: "pipe", stderr: "pipe" });
  const [o, e] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  return { code: await p.exited, out: o, err: e };
}

const mod: TestModule = {
  id: "SS21",
  title: "object versioning vs the S3 protocol: what S3 calls do to versions and markers, aws s3 sync --delete",
  where: "local",
  requires: ["pat"],
  destructive: true,
  async run(ctx: Ctx): Promise<TestResult[]> {
    if (!ctx.orgs.pro) return [{ id: "SS21", title: "SS21", status: "skip", detail: "PVLAB_ORG_PRO not set (pass the Team org slug)" }];
    const out: TestResult[] = [];
    let ref = "";
    const tmp = mkdtempSync(join(tmpdir(), "ss-lw16-ss21-"));
    try {
      let lw: Lw;
      try {
        lw = await openProject(ctx, "ss21");
      } catch (e) {
        ref = (e as { ref?: string }).ref ?? "";
        throw e;
      }
      ref = lw.p.ref;
      if (lw.capabilityObjectVersioning !== true) {
        out.push({ id: "SS21", title: "SS21 blocked", status: "skip", detail: `capabilities.object_versioning=${lw.capabilityObjectVersioning} (SS13)` });
        return out;
      }
      await ensureCanaryDeps();
      const sdk = sdkVersions();
      const aws = await exec(["aws", "--version"], {});
      const B = await mkBucket(lw, "s3v", "ENABLED");
      const D = await mkBucket(lw, "s3d", "DISABLED");
      const K = "k/one.bin";
      const rest = async (bucket = B, key = K) => allRows(lw.sb, bucket, key);
      const sizeId = (rows: Row[], n: number) => rows.find((r) => !r.marker && r.size === n)?.version ?? "";

      const m: Record<string, string> = { ...sdk, org_plan: lw.plan, storage_version: lw.storageVersion, aws_cli: aws.out.trim().split(" ")[0] ?? "?" };
      const step = async (label: string, op: Record<string, unknown>, key = K, bucket = B, showRows = true) => {
        const r = await s3(lw, { bucket, key, ...op });
        m[`${label}`] = brief(r);
        if (showRows) m[`${label}__rest_rows`] = rowsLine(await rest(bucket, key));
        return r;
      };

      // bucket-level calls
      await step("S3_GetBucketVersioning_versioned_bucket", { cmd: "GetBucketVersioning" }, K, B, false);
      await step("S3_GetBucketVersioning_disabled_bucket", { cmd: "GetBucketVersioning" }, K, D, false);
      // PutBucketVersioning changes the status, so it runs on its own bucket P: B must stay ENABLED for every write below (a first run flipped B to SUSPENDED here and measured the wrong state)
      const P = await mkBucket(lw, "s3p", "ENABLED");
      await step("S3_PutBucketVersioning_Suspended_on_versioned_bucket", { cmd: "PutBucketVersioning", status: "Suspended" }, K, P, false);
      m.REST_bucket_status_after_PutBucketVersioning = String(((await lw.sb.storage.getBucket(P)).data as any)?.versioning_status);
      await step("S3_PutBucketVersioning_Enabled_on_disabled_bucket", { cmd: "PutBucketVersioning", status: "Enabled" }, K, D, false);
      m.REST_disabled_bucket_status_after_PutBucketVersioning = String(((await lw.sb.storage.getBucket(D)).data as any)?.versioning_status);
      m.REST_main_bucket_status_before_writes = String(((await lw.sb.storage.getBucket(B)).data as any)?.versioning_status);

      // writes
      await mustUp(lw, B, K, 1000, "a");
      m.after_REST_put_v1 = rowsLine(await rest());
      const p2 = await step("S3_PutObject_2000B_over_existing", { cmd: "PutObject", body: "b".repeat(2000) });
      const p3 = await step("S3_PutObject_3000B_over_existing", { cmd: "PutObject", body: "c".repeat(3000) });
      const rows3 = await rest();
      const v1 = sizeId(rows3, 1000);
      const v2 = sizeId(rows3, 2000);
      m.S3_put_responses_carry_a_VersionId = String(!!p2.versionId || !!p3.versionId);
      await step("S3_GetObject_VersionId_of_noncurrent_v1_(REST_id)", { cmd: "GetObject", versionId: v1 }, K, B, false);
      await step("S3_HeadObject_VersionId_of_noncurrent_v2_(REST_id)", { cmd: "HeadObject", versionId: v2 }, K, B, false);
      await step("S3_GetObject_no_versionId", { cmd: "GetObject" }, K, B, false);
      await step("S3_ListObjectVersions", { cmd: "ListObjectVersions", prefix: "k/" }, K, B, false);
      await step("S3_ListObjectsV2_all_versions_present", { cmd: "ListObjectsV2", prefix: "k/" }, K, B, false);

      // copy and multipart overwrite
      await mustUp(lw, B, "k/src.bin", 1000, "s");
      await mustUp(lw, B, "k/src.bin", 2000, "t");
      const srcRows = await rest(B, "k/src.bin");
      const srcOld = sizeId(srcRows, 1000);
      await step("S3_CopyObject_over_existing_key", { cmd: "CopyObject", copySource: `${B}/k/src.bin` });
      await step("S3_CopyObject_source_with_versionId_of_noncurrent_1000B", { cmd: "CopyObject", key: "k/copy-old.bin", copySource: `${B}/k/src.bin?versionId=${srcOld}` }, "k/copy-old.bin");
      await step("S3_Multipart_one_part_overwrite_4000B", { cmd: "Multipart", multipartBody: "m".repeat(4000) });

      // deletes
      const dRows0 = await rest();
      const oldId = dRows0.find((r) => r.archived && !r.marker)?.version ?? "";
      await step("S3_DeleteObject_no_versionId", { cmd: "DeleteObject" });
      await step("S3_GetObject_after_S3_delete", { cmd: "GetObject" }, K, B, false);
      await step("S3_ListObjectsV2_after_S3_delete_(marker_current)", { cmd: "ListObjectsV2", prefix: "k/" }, K, B, false);
      await step("S3_ListObjectVersions_after_S3_delete", { cmd: "ListObjectVersions", prefix: "k/" }, K, B, false);
      await step("S3_DeleteObject_with_VersionId_of_a_noncurrent_version", { cmd: "DeleteObject", versionId: oldId });
      m.S3_DeleteObject_VersionId_target = `noncurrent ${oldId.slice(0, 8)} of ${dRows0.length} rows`;
      const dm = (await rest()).find((r) => r.marker && !r.archived)?.version ?? "";
      await step("S3_DeleteObject_with_VersionId_of_the_marker", { cmd: "DeleteObject", versionId: dm });
      await step("S3_GetObject_after_marker_removed", { cmd: "GetObject" }, K, B, false);

      // batch deletes, the CLI
      for (let i = 0; i < 3; i++) {
        await mustUp(lw, B, `sync/f${i}.bin`, 1000, "x");
        await mustUp(lw, B, `sync/f${i}.bin`, 2000, "y");
      }
      const batch = await s3(lw, { cmd: "DeleteObjects", bucket: B, objects: [0, 1].map((i) => ({ Key: `sync/f${i}.bin` })) });
      m.S3_DeleteObjects_batch_2_keys = brief(batch);
      m.sync_f0_after_DeleteObjects = rowsLine(await rest(B, "sync/f0.bin"));
      // fresh keys for the CLI: the DeleteObjects call above already put markers on sync/f0 and f1, so sync would only touch f2
      for (let i = 0; i < 3; i++) {
        await mustUp(lw, B, `syn/g${i}.bin`, 1000, "x");
        await mustUp(lw, B, `syn/g${i}.bin`, 2000, "y");
      }
      const cfg = s3cfg(lw.p, "api");
      const env = { AWS_ACCESS_KEY_ID: cfg.ref, AWS_SECRET_ACCESS_KEY: cfg.anon, AWS_SESSION_TOKEN: cfg.token, AWS_DEFAULT_REGION: cfg.region, AWS_EC2_METADATA_DISABLED: "true", AWS_PAGER: "" };
      const emptyDir = join(tmp, "empty");
      mkdirSync(emptyDir, { recursive: true });
      const sync = await exec(["aws", "s3", "sync", emptyDir, `s3://${B}/syn/`, "--delete", "--endpoint-url", cfg.endpoint], env);
      m.aws_s3_sync_delete_exit = String(sync.code);
      m.aws_s3_sync_delete_output = (sync.out + sync.err).replace(/\s+/g, " ").slice(0, 300);
      for (let i = 0; i < 3; i++) m[`syn_g${i}_after_sync_delete`] = rowsLine(await rest(B, `syn/g${i}.bin`));
      const afterSyncList = await s3(lw, { cmd: "ListObjectsV2", bucket: B, prefix: "syn/" });
      m.S3_ListObjectsV2_after_sync_delete = brief(afterSyncList);
      const cnt = await (async () => {
        const rows = [] as Row[];
        for (let i = 0; i < 3; i++) rows.push(...(await rest(B, `syn/g${i}.bin`)));
        return { markers: rows.filter((r) => r.marker).length, versions: rows.filter((r) => !r.marker).length };
      })();
      m.sync_rows_total = `${cnt.markers} markers, ${cnt.versions} object versions over 3 keys (each key had 2 versions before the sync)`;

      m.REST_main_bucket_status_at_end = String(((await lw.sb.storage.getBucket(B)).data as any)?.versioning_status);
      const syncKeeps = cnt.versions === 6 && cnt.markers >= 3;
      const stayedEnabled = m.REST_main_bucket_status_before_writes === "ENABLED" && m.REST_main_bucket_status_at_end === "ENABLED";
      out.push({
        id: "SS21",
        title: "S3 calls on a versioned bucket: effect on REST versions and markers; aws s3 sync --delete",
        status: !stayedEnabled || !syncKeeps ? "fail" : "pass",
        detail: `${stayedEnabled ? "" : "BUCKET NOT ENABLED THROUGHOUT; "}PutObject over existing key -> ${String(m["S3_PutObject_2000B_over_existing__rest_rows"] ?? "").split(" | ").length} REST rows; DeleteObject -> ${String(m["S3_DeleteObject_no_versionId__rest_rows"] ?? "").split(" | ")[0]}; sync --delete keeps all versions and adds markers: ${syncKeeps}`,
        measurements: m,
      });
    } catch (e) {
      out.push({ id: "SS21", title: "SS21 aborted", status: "fail", detail: `threw: ${(e as Error).message}` });
    } finally {
      try {
        rmdirSync(join(tmp, "empty"));
        rmdirSync(tmp);
      } catch {
        /* leave an empty temp dir */
      }
      if (ref) {
        const del = await closeProject(ctx, ref, "ss21");
        out.push({ id: "SS21_teardown", title: "project deleted", status: del.status >= 200 && del.status < 300 ? "info" : "fail", detail: `DELETE HTTP ${del.status} at ${del.at}` });
      }
    }
    return out;
  },
};

export default mod;
