/**
 * SS14 - object versioning: what an upload to an existing path and a delete
 * without a version id do, per bucket status.
 *
 * Claim (https://supabase.com/docs/guides/storage/buckets/object-versioning,
 * "Writes and deletes by status", saved in
 * docs/research/raw/2026-12-15-lw16/src-object-versioning.md):
 *   DISABLED   upload overwrites; delete removes the object
 *   ENABLED    upload keeps the current version as noncurrent; delete adds a
 *              delete marker and keeps the current version as noncurrent
 *   SUSPENDED  upload keeps the current version if it was written while
 *              versioning was on, otherwise overwrites it; delete adds a
 *              marker, keeping the current version if written while on,
 *              otherwise replacing it
 * plus the caution: "A path can have only one version with `is_versioned` set
 * to `false`", with the doc's v1/v2/v3 example (version 3 replaces version 1).
 *
 * Payloads are byte-length coded (1000 B 'a', 2000 B 'b', ...) so a read says
 * which version it returned. State is read through `listV2` with
 * `exactMatch`, `noncurrentVersions: 'include'`, `deleteMarkers: 'include'`.
 * Row notation: `cur`/`nc` current/noncurrent, `DM` delete marker, `v1`/`v0`
 * is_versioned.
 *
 *   SS14a  the doc's three-step example, then SUSPENDED overwrite and delete,
 *          then ENABLED again over a marker, then ENABLED delete
 *   SS14b  the 3 x 2 matrix on fresh buckets (DISABLED; ENABLED; SUSPENDED with
 *          a current written while ENABLED; SUSPENDED with a current written
 *          while SUSPENDED), upload and delete each
 *   SS14c  reading a path whose current version is a delete marker: info,
 *          download, createSignedUrl, listV2 default / markers only /
 *          noncurrent only, list v1, exists; non-upsert upload over a marker
 *          and over an object
 *
 * One project `ss-lw16-ss14-<epoch>` in the lab org (Team plan), ap-southeast-1,
 * deleted in `finally`. Not settled: concurrent writers, folder-level deletes.
 *
 * DESTRUCTIVE: one project. Cost: minutes of default compute.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { allRows, closeProject, idsLine, matchesExpected, mkBucket, mustUp, openProject, readLine, rowsLine, sdkLine, sdkVersions, setStatus, up, type Lw } from "../lw16";

const mod: TestModule = {
  id: "SS14",
  title: "object versioning: upload and delete per bucket status, the one-unversioned-version-per-path caution",
  where: "local",
  requires: ["pat"],
  destructive: true,
  async run(ctx: Ctx): Promise<TestResult[]> {
    if (!ctx.orgs.pro) return [{ id: "SS14", title: "SS14", status: "skip", detail: "PVLAB_ORG_PRO not set (pass the Team org slug)" }];
    const out: TestResult[] = [];
    let ref = "";
    try {
      let lw: Lw;
      try {
        lw = await openProject(ctx, "ss14");
      } catch (e) {
        ref = (e as { ref?: string }).ref ?? "";
        throw e;
      }
      ref = lw.p.ref;
      if (lw.capabilityObjectVersioning !== true) {
        out.push({ id: "SS14", title: "SS14 blocked", status: "skip", detail: `capabilities.object_versioning=${lw.capabilityObjectVersioning} on this project (SS13)` });
        return out;
      }
      const sdk = sdkVersions();
      const P = "public/avatar1.png";
      const step = async (m: Record<string, string>, bucket: string, path: string, label: string, expected: string | null) => {
        const rows = await allRows(lw.sb, bucket, path);
        const line = rowsLine(rows);
        m[label] = line;
        m[`${label}__ids`] = idsLine(rows);
        const ok = expected === null ? null : matchesExpected(line, expected);
        if (expected !== null) m[`${label}__expected`] = expected;
        return ok;
      };

      // ---- SS14a: the doc example, extended ----
      {
        const m: Record<string, string> = { ...sdk, org_plan: lw.plan, storage_version: lw.storageVersion };
        const bad: string[] = [];
        const rec = async (label: string, expected: string | null) => {
          const ok = await step(m, b, P, label, expected);
          if (ok === false) bad.push(label);
        };
        const b = await mkBucket(lw, "ex", "DISABLED");
        await mustUp(lw, b, P, 1000, "a");
        await rec("s1_disabled_upload_v1", "cur:1000B:v0");
        await setStatus(lw, b, "ENABLED");
        await mustUp(lw, b, P, 2000, "b");
        await rec("s2_enabled_upload_v2", "cur:2000B:v1 | nc:1000B:v0");
        await setStatus(lw, b, "SUSPENDED");
        await mustUp(lw, b, P, 3000, "c");
        await rec("s3_suspended_upload_v3_replaces_v1", "cur:3000B:v0 | nc:2000B:v1");
        await mustUp(lw, b, P, 4000, "d");
        await rec("s4_suspended_upload_over_unversioned_current", "cur:4000B:v0 | nc:2000B:v1");
        const d1 = await lw.sb.storage.from(b).remove([P]);
        m.s5_remove_result = sdkLine(d1);
        await rec("s5_suspended_delete_over_unversioned_current", "cur:DM:v? | nc:2000B:v1");
        await setStatus(lw, b, "ENABLED");
        await mustUp(lw, b, P, 5000, "e");
        await rec("s6_enabled_upload_over_marker", "cur:5000B:v1 | nc:DM:v? | nc:2000B:v1");
        const d2 = await lw.sb.storage.from(b).remove([P]);
        m.s7_remove_result = sdkLine(d2);
        await rec("s7_enabled_delete", "cur:DM:v1 | nc:5000B:v1 | nc:DM:v? | nc:2000B:v1");
        // a second delete while the current version is already a marker
        const d3 = await lw.sb.storage.from(b).remove([P]);
        m.s8_remove_result = sdkLine(d3);
        await rec("s8_enabled_delete_when_current_is_marker", null);
        out.push({
          id: "SS14a",
          title: "doc example (DISABLED v1, ENABLED v2, SUSPENDED v3) and extension through SUSPENDED overwrite/delete and ENABLED over a marker",
          status: bad.length ? "fail" : "pass",
          detail: bad.length ? `differs from doc at: ${bad.join(", ")}` : "every scored step matches the docs; s8 recorded unscored",
          measurements: m,
        });
      }

      // ---- SS14b: matrix ----
      {
        const m: Record<string, string> = {};
        const bad: string[] = [];
        const rec = async (b: string, label: string, expected: string | null) => {
          const ok = await step(m, b, P, label, expected);
          if (ok === false) bad.push(label);
        };
        // DISABLED
        {
          const b = await mkBucket(lw, "dis", "DISABLED");
          await mustUp(lw, b, P, 1000, "a");
          await mustUp(lw, b, P, 2000, "b");
          await rec(b, "DISABLED_upload_twice", "cur:2000B:v0");
          const d = await lw.sb.storage.from(b).remove([P]);
          m.DISABLED_delete_result = sdkLine(d);
          await rec(b, "DISABLED_delete", "(none)");
        }
        // ENABLED
        {
          const b = await mkBucket(lw, "ena", "ENABLED");
          await mustUp(lw, b, P, 1000, "a");
          await mustUp(lw, b, P, 2000, "b");
          await rec(b, "ENABLED_upload_twice", "cur:2000B:v1 | nc:1000B:v1");
          await lw.sb.storage.from(b).remove([P]);
          await rec(b, "ENABLED_delete", "cur:DM:v? | nc:2000B:v1 | nc:1000B:v1");
        }
        // SUSPENDED, current written while ENABLED
        {
          const b = await mkBucket(lw, "sus1", "ENABLED");
          await mustUp(lw, b, P, 1000, "a");
          await setStatus(lw, b, "SUSPENDED");
          await mustUp(lw, b, P, 2000, "b");
          await rec(b, "SUSPENDED_current_versioned_upload", "cur:2000B:v0 | nc:1000B:v1");
          const b2 = await mkBucket(lw, "sus2", "ENABLED");
          await mustUp(lw, b2, P, 1000, "a");
          await setStatus(lw, b2, "SUSPENDED");
          await lw.sb.storage.from(b2).remove([P]);
          await rec(b2, "SUSPENDED_current_versioned_delete", "cur:DM:v? | nc:1000B:v1");
        }
        // SUSPENDED, current written while SUSPENDED
        {
          const b = await mkBucket(lw, "sus3", "SUSPENDED");
          await mustUp(lw, b, P, 1000, "a");
          await mustUp(lw, b, P, 2000, "b");
          await rec(b, "SUSPENDED_current_unversioned_upload_twice", "cur:2000B:v0");
          await lw.sb.storage.from(b).remove([P]);
          await rec(b, "SUSPENDED_current_unversioned_delete", "cur:DM:v?");
        }
        out.push({
          id: "SS14b",
          title: "docs table by status: DISABLED, ENABLED, SUSPENDED with a versioned current, SUSPENDED with an unversioned current (upload and delete each)",
          status: bad.length ? "fail" : "pass",
          detail: bad.length ? `differs from doc at: ${bad.join(", ")}` : "all 8 scored cells match the docs table",
          measurements: m,
        });
      }

      // ---- SS14c: reading through a delete marker, non-upsert uploads ----
      {
        const m: Record<string, string> = {};
        const b = await mkBucket(lw, "dm", "ENABLED");
        const Q = "dir/gone.bin";
        await mustUp(lw, b, Q, 1000, "a");
        await mustUp(lw, b, Q, 2000, "b");
        const live = await mkBucket(lw, "dmlive", "ENABLED");
        await mustUp(lw, live, "dir/stay.bin", 1000, "z");
        // non-upsert upload over an existing object (ENABLED)
        const nu = await up(lw, b, Q, 500, "n", { upsert: false });
        m.upload_no_upsert_over_object = sdkLine(nu);
        await lw.sb.storage.from(b).remove([Q]);
        m.rows_after_delete = rowsLine(await allRows(lw.sb, b, Q));
        const s = lw.sb.storage.from(b);
        m.info = sdkLine(await s.info(Q));
        m.download = await readLine(lw.sb, b, Q);
        m.createSignedUrl = sdkLine(await s.createSignedUrl(Q, 60));
        m.exists = JSON.stringify(await s.exists(Q));
        m.exists_never_existed_control = JSON.stringify(await s.exists("dir/never-existed.bin"));
        const sig = await s.createSignedUrl(Q, 60);
        if (sig.data?.signedUrl) {
          const r = await fetch(sig.data.signedUrl);
          m.signed_url_fetch = `${r.status} ${(await r.text()).replace(/\s+/g, " ").slice(0, 120)}`;
        }
        const names = (x: { data: { objects: { name: string; is_delete_marker?: boolean; archived_at?: string | null }[] } | null }) =>
          (x.data?.objects ?? []).map((o) => `${o.name}${o.is_delete_marker ? "[DM]" : ""}${o.archived_at ? "[nc]" : ""}`).join(",") || "(none)";
        m.listV2_default = names((await s.listV2({ prefix: "dir/" })) as any);
        m.listV2_markers_only = names((await s.listV2({ prefix: "dir/", deleteMarkers: "only" })) as any);
        m.listV2_noncurrent_only = names((await s.listV2({ prefix: "dir/", noncurrentVersions: "only" })) as any);
        m.listV2_include_both = names((await s.listV2({ prefix: "dir/", noncurrentVersions: "include", deleteMarkers: "include" })) as any);
        const l1 = await s.list("dir");
        m.list_v1_default = (l1.data ?? []).map((o: any) => o.name).join(",") || (l1.error ? sdkLine(l1) : "(none)");
        const l2 = await (s as any).list("dir", { deleteMarkers: "only" });
        m.list_v1_markers_only = (l2.data ?? []).map((o: any) => `${o.name}${o.is_delete_marker ? "[DM]" : ""}`).join(",") || (l2.error ? sdkLine(l2) : "(none)");
        // non-upsert upload over a marker
        const nm = await up(lw, b, Q, 700, "m", { upsert: false });
        m.upload_no_upsert_over_marker = sdkLine(nm);
        m.rows_after_no_upsert_over_marker = rowsLine(await allRows(lw.sb, b, Q));
        out.push({ id: "SS14c", title: "path whose current version is a delete marker: reads, listings and non-upsert uploads", status: "info", detail: `download: ${m.download}; listV2 default: ${m.listV2_default}; markers only: ${m.listV2_markers_only}`, measurements: m });
      }
    } catch (e) {
      out.push({ id: "SS14", title: "SS14 aborted", status: "fail", detail: `threw: ${(e as Error).message}` });
    } finally {
      if (ref) {
        const del = await closeProject(ctx, ref, "ss14");
        out.push({ id: "SS14_teardown", title: "project deleted", status: del.status >= 200 && del.status < 300 ? "info" : "fail", detail: `DELETE HTTP ${del.status} at ${del.at}` });
      }
    }
    return out;
  },
};

export default mod;
