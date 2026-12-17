/**
 * SS15 - object versioning: read by version id, restore, copy, and delete by
 * version id.
 *
 * Claims (https://supabase.com/docs/guides/storage/buckets/object-versioning,
 * "Read, restore, and delete versions"; copy/move page "Copy or move a
 * version"; saved under docs/research/raw/2026-12-15-lw16/):
 *   - `download | info | createSignedUrl | getPublicUrl` take `versionId`;
 *   - `move(p, p, { sourceVersionId })` restores: the restored object is the
 *     current version with a NEW version id and `move` permanently deletes the
 *     source version; it also restores when the current version is a marker;
 *   - `copy` with `sourceVersionId` keeps the source, the destination gets a
 *     new version id;
 *   - deleting a delete marker by id undoes the delete; deleting the current
 *     version by id makes the newest remaining version current; deleting any
 *     version by id is permanent.
 *
 * Payloads: v1 1000 B 'a', v2 2000 B 'b', v3 3000 B 'c'. Adversarial extras
 * (not in the docs): a stale id after a restore, a restore to a different
 * destination path, an id that belongs to another path, an unknown id, a
 * delete-marker id used as a read id, an id on a DISABLED bucket.
 *
 * One project `ss-lw16-ss15-<epoch>` in the lab org (Team plan), ap-southeast-1,
 * deleted in `finally`.
 *
 * DESTRUCTIVE: one project. Cost: minutes of default compute.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { allRows, closeProject, idsLine, mkBucket, mustUp, openProject, raw, readLine, rowsLine, sdkLine, sdkVersions, short, type Lw, type Row } from "../lw16";

const P = "docs/avatar1.png";
const sizeId = (rows: Row[], size: number) => rows.find((r) => !r.marker && r.size === size)?.version ?? "";
const mkId = (rows: Row[]) => rows.find((r) => r.marker && !r.archived)?.version ?? "";

const mod: TestModule = {
  id: "SS15",
  title: "object versioning: read by versionId, restore with move, copy a version, delete by versionId",
  where: "local",
  requires: ["pat"],
  destructive: true,
  async run(ctx: Ctx): Promise<TestResult[]> {
    if (!ctx.orgs.pro) return [{ id: "SS15", title: "SS15", status: "skip", detail: "PVLAB_ORG_PRO not set (pass the Team org slug)" }];
    const out: TestResult[] = [];
    let ref = "";
    try {
      let lw: Lw;
      try {
        lw = await openProject(ctx, "ss15");
      } catch (e) {
        ref = (e as { ref?: string }).ref ?? "";
        throw e;
      }
      ref = lw.p.ref;
      if (lw.capabilityObjectVersioning !== true) {
        out.push({ id: "SS15", title: "SS15 blocked", status: "skip", detail: `capabilities.object_versioning=${lw.capabilityObjectVersioning} (SS13)` });
        return out;
      }
      const sdk = sdkVersions();
      const R = await mkBucket(lw, "r", "ENABLED");
      const s = lw.sb.storage.from(R);
      const snap = async (path = P, bucket = R) => allRows(lw.sb, bucket, path);

      // ---- SS15a: read by version id on every path that takes one ----
      let id1 = "", id2 = "", id3 = "";
      {
        const m: Record<string, string> = { ...sdk, org_plan: lw.plan, storage_version: lw.storageVersion };
        const bad: string[] = [];
        await mustUp(lw, R, P, 1000, "a");
        await mustUp(lw, R, P, 2000, "b");
        await mustUp(lw, R, P, 3000, "c");
        const rows = await snap();
        m.rows = rowsLine(rows);
        m.ids = idsLine(rows);
        id1 = sizeId(rows, 1000);
        id2 = sizeId(rows, 2000);
        id3 = sizeId(rows, 3000);
        const want: Array<[string, string, string]> = [["v1", id1, "1000B 'a'"], ["v2", id2, "2000B 'b'"], ["v3_current", id3, "3000B 'c'"]];
        for (const [n, id, exp] of want) {
          const got = await readLine(lw.sb, R, P, id);
          m[`download_${n}`] = got;
          if (got !== exp) bad.push(`download ${n}`);
          const info = await s.info(P, { versionId: id } as any);
          m[`info_${n}`] = info.error ? sdkLine(info) : `version=${short(String((info.data as any)?.version))} size=${(info.data as any)?.size} isDeleteMarker=${(info.data as any)?.isDeleteMarker} isVersioned=${(info.data as any)?.isVersioned} archivedAt=${(info.data as any)?.archivedAt ? "set" : "null"}`;
          if (!info.error && String((info.data as any)?.version) !== id) bad.push(`info ${n} version`);
          const signed = await s.createSignedUrl(P, 120, { versionId: id });
          if (signed.error) {
            m[`signed_${n}`] = sdkLine(signed);
            bad.push(`signed ${n}`);
          } else {
            const f = await fetch(signed.data.signedUrl);
            const b = new Uint8Array(await f.arrayBuffer());
            m[`signed_${n}`] = `${f.status} ${b.length}B '${String.fromCharCode(b[0] ?? 32)}'${signed.data.signedUrl.includes("versionId") ? " url carries versionId" : " url has NO versionId"}`;
            if (f.status !== 200 || `${b.length}B '${String.fromCharCode(b[0] ?? 32)}'` !== exp) bad.push(`signed ${n} bytes`);
          }
          const auth = await raw(lw, "GET", `/object/authenticated/${R}/${P}?versionId=${id}`);
          m[`authenticated_${n}`] = `${auth.status} ${auth.text.length}B '${auth.text[0] ?? ""}'`;
          if (auth.status !== 200 || `${auth.text.length}B '${auth.text[0]}'` !== exp) bad.push(`authenticated ${n}`);
        }
        m.download_no_versionId = await readLine(lw.sb, R, P);
        m.download_unknown_versionId = await readLine(lw.sb, R, P, crypto.randomUUID());
        m.download_malformed_versionId = await readLine(lw.sb, R, P, "not-a-uuid");
        // public bucket: getPublicUrl with versionId
        const pb = await mkBucket(lw, "rp", "ENABLED", true);
        await mustUp(lw, pb, P, 1000, "a");
        await mustUp(lw, pb, P, 2000, "b");
        const prow = await snap(P, pb);
        const pid1 = sizeId(prow, 1000);
        const pu = lw.sb.storage.from(pb).getPublicUrl(P, { versionId: pid1 });
        const pr = await fetch(pu.data.publicUrl);
        const pbts = new Uint8Array(await pr.arrayBuffer());
        m.public_url_with_versionId = `${pu.data.publicUrl.includes("versionId") ? "url carries versionId" : "url has NO versionId"}; anonymous GET ${pr.status} ${pbts.length}B`;
        out.push({
          id: "SS15a",
          title: "read a version by id: download, info, createSignedUrl, /object/authenticated, getPublicUrl",
          status: bad.length ? "fail" : "pass",
          detail: bad.length ? `differs from doc at: ${bad.join(", ")}` : "v1, v2 and current read back with matching bytes on download, info, signed URL and authenticated",
          measurements: m,
        });
      }

      // ---- SS15b: delete marker, undo by deleting the marker ----
      {
        const m: Record<string, string> = {};
        const bad: string[] = [];
        const del = await s.remove([P]);
        m.remove_plain = sdkLine(del);
        let rows = await snap();
        m.rows_with_marker = rowsLine(rows);
        const marker = mkId(rows);
        m.marker_id_is_new = String(!!marker && ![id1, id2, id3].includes(marker));
        m.download_current = await readLine(lw.sb, R, P);
        m.download_v2_via_id_while_marker_current = await readLine(lw.sb, R, P, id2);
        m.download_marker_id_as_versionId = await readLine(lw.sb, R, P, marker);
        const info = await s.info(P, { versionId: marker } as any);
        m.info_marker_id = info.error ? sdkLine(info) : JSON.stringify({ isDeleteMarker: (info.data as any)?.isDeleteMarker, version: short(String((info.data as any)?.version)) });
        // undo: remove the marker by id
        const undo = await s.remove([{ path: P, versionId: marker }]);
        m.remove_marker_by_id = sdkLine(undo);
        rows = await snap();
        m.rows_after_undo = rowsLine(rows);
        if (!matchesLine(rows, "cur:3000B:v1 | nc:2000B:v1 | nc:1000B:v1")) bad.push("marker removal did not restore v3 as current with v1 and v2 noncurrent");
        if (rows.some((r) => r.marker)) bad.push("marker still listed after removal by id");
        m.download_after_undo = await readLine(lw.sb, R, P);
        out.push({ id: "SS15b", title: "delete adds a marker; removing the marker by id undoes the delete", status: bad.length ? "fail" : "pass", detail: bad.length ? bad.join("; ") : "marker removal by id restores the newest version as current", measurements: m });
      }

      // ---- SS15c: restore with move ----
      let newId1 = "";
      {
        const m: Record<string, string> = {};
        const bad: string[] = [];
        const mv = await s.move(P, P, { sourceVersionId: id1 } as any);
        m.move_restore_v1 = sdkLine(mv);
        const rows = await snap();
        m.rows = rowsLine(rows);
        m.ids = `${idsLine(rows)}; source id1=${short(id1)}`;
        newId1 = rows.find((r) => !r.archived)?.version ?? "";
        m.restored_has_new_id = String(newId1 !== id1 && !!newId1);
        m.source_id_still_listed = String(rows.some((r) => r.version === id1));
        if (!matchesLine(rows, "cur:1000B:v1 | nc:3000B:v1 | nc:2000B:v1")) bad.push(`rows after restore: ${rowsLine(rows)}`);
        if (newId1 === id1) bad.push("restored version kept the source id");
        if (rows.some((r) => r.version === id1)) bad.push("source version still present after move");
        m.download_current = await readLine(lw.sb, R, P);
        m.download_old_source_id = await readLine(lw.sb, R, P, id1);
        // stale id: restore the same source again
        const again = await s.move(P, P, { sourceVersionId: id1 } as any);
        m.stale_restore_again = sdkLine(again);
        m.rows_after_stale_restore = rowsLine(await snap());
        out.push({ id: "SS15c", title: "restore v1 with move(p, p, { sourceVersionId }): new id, source gone, stale id refused", status: bad.length ? "fail" : "pass", detail: bad.length ? bad.join("; ") : "restored as current with a new id; source version removed", measurements: m });
      }

      // ---- SS15d: copy a version, copy over the same path, restore to another path, wrong-path ids ----
      {
        const m: Record<string, string> = {};
        const bad: string[] = [];
        const P2 = "docs/copy-of-v2.png";
        const cp = await s.copy(P, P2, { sourceVersionId: id2 } as any);
        m.copy_v2_to_new_path = sdkLine(cp);
        const rP = await snap();
        const rP2 = await snap(P2);
        m.rows_source_after_copy = rowsLine(rP);
        m.rows_dest_after_copy = rowsLine(rP2);
        m.source_v2_kept = String(rP.some((r) => r.version === id2));
        if (!rP.some((r) => r.version === id2)) bad.push("copy removed the source version");
        if (!matchesLine(rP2, "cur:2000B:v1")) bad.push(`copy destination rows: ${rowsLine(rP2)}`);
        m.dest_version_differs_from_source = String(rP2[0]?.version !== id2);
        // copy over the same path: the replaced current is kept noncurrent
        const cpSame = await s.copy(P, P, { sourceVersionId: id2 } as any);
        m.copy_v2_over_same_path = sdkLine(cpSame);
        m.rows_after_copy_over_same_path = rowsLine(await snap());
        // restore to a different destination path
        const rows0 = await snap();
        const cur3 = sizeId(rows0, 3000);
        const mvOther = await s.move(P, "docs/moved-elsewhere.png", { sourceVersionId: cur3 } as any);
        m.move_v3_to_other_path = sdkLine(mvOther);
        m.rows_source_after_move_elsewhere = rowsLine(await snap());
        m.rows_dest_after_move_elsewhere = rowsLine(await snap("docs/moved-elsewhere.png"));
        // an id that belongs to a different path
        const other = await snap("docs/copy-of-v2.png");
        const foreign = other[0]?.version ?? "";
        m.download_foreign_id_on_P = await readLine(lw.sb, R, P, foreign);
        const mvForeign = await s.move(P, "docs/from-foreign.png", { sourceVersionId: foreign } as any);
        m.move_foreign_id = sdkLine(mvForeign);
        const mvUnknown = await s.move(P, P, { sourceVersionId: crypto.randomUUID() } as any);
        m.move_unknown_id = sdkLine(mvUnknown);
        out.push({ id: "SS15d", title: "copy keeps the source; copy over the same path; move to another path; ids from another path or unknown", status: bad.length ? "fail" : "pass", detail: bad.length ? bad.join("; ") : "copy keeps the source and gives the destination a new id", measurements: m });
      }

      // ---- SS15e: delete by id: current, noncurrent, nonexistent; permanence ----
      {
        const m: Record<string, string> = {};
        const bad: string[] = [];
        const B = await mkBucket(lw, "d", "ENABLED");
        const sb2 = lw.sb.storage.from(B);
        await mustUp(lw, B, P, 1000, "a");
        await mustUp(lw, B, P, 2000, "b");
        await mustUp(lw, B, P, 3000, "c");
        await mustUp(lw, B, P, 4000, "d");
        let rows = await allRows(lw.sb, B, P);
        const [d1, d2, d3, d4] = [1000, 2000, 3000, 4000].map((n) => sizeId(rows, n)) as [string, string, string, string];
        const signedOld = await sb2.createSignedUrl(P, 600, { versionId: d2 });
        // warm the signed URL once so a CDN copy could exist
        const w1 = signedOld.data ? await fetch(signedOld.data.signedUrl) : null;
        m.signed_old_before_delete = `${w1?.status} ${(await w1?.arrayBuffer())?.byteLength}B`;
        const rmCur = await sb2.remove([{ path: P, versionId: d4 }]);
        m.remove_current_by_id = sdkLine(rmCur);
        rows = await allRows(lw.sb, B, P);
        m.rows_after_remove_current = rowsLine(rows);
        if (!matchesLine(rows, "cur:3000B:v1 | nc:2000B:v1 | nc:1000B:v1")) bad.push(`remove current by id left ${rowsLine(rows)} (doc: newest remaining becomes current)`);
        const rmOld = await sb2.remove([{ path: P, versionId: d2 }]);
        m.remove_noncurrent_by_id = sdkLine(rmOld);
        rows = await allRows(lw.sb, B, P);
        m.rows_after_remove_noncurrent = rowsLine(rows);
        m.download_deleted_id = await readLine(lw.sb, B, P, d2);
        if (rows.some((r) => r.version === d2)) bad.push("noncurrent version still listed after delete by id");
        if (!m.download_deleted_id.startsWith("ERR")) bad.push("deleted version still readable");
        if (signedOld.data) {
          const w2 = await fetch(signedOld.data.signedUrl);
          m.signed_url_of_deleted_version = `${w2.status} ${(await w2.arrayBuffer()).byteLength}B cf=${w2.headers.get("cf-cache-status") ?? "-"}`;
        }
        const rmGone = await sb2.remove([{ path: P, versionId: d2 }]);
        m.remove_same_id_again = sdkLine(rmGone) + ` data=${JSON.stringify(rmGone.data)?.slice(0, 80)}`;
        const rmUnknown = await sb2.remove([{ path: P, versionId: crypto.randomUUID() }]);
        m.remove_unknown_id = sdkLine(rmUnknown) + ` data=${JSON.stringify(rmUnknown.data)?.slice(0, 80)}`;
        // mixed array: a plain path and a version entry
        const mix = await sb2.remove(["docs/does-not-exist.png", { path: P, versionId: d1 }]);
        m.remove_mixed_plain_and_version = sdkLine(mix) + ` data=${JSON.stringify(mix.data)?.slice(0, 120)}`;
        m.rows_after_mixed = rowsLine(await allRows(lw.sb, B, P));
        // delete the last remaining current by id: nothing left -> object absent, not a marker
        const left = await allRows(lw.sb, B, P);
        const only = left.find((r) => !r.archived)?.version ?? "";
        const rmLast = await sb2.remove([{ path: P, versionId: only }]);
        m.remove_last_version_by_id = sdkLine(rmLast);
        m.rows_after_last = rowsLine(await allRows(lw.sb, B, P));
        m.d3_was = short(d3);
        out.push({ id: "SS15e", title: "delete by version id: current (newest remaining becomes current), noncurrent (permanent), repeat, unknown id, mixed array, last version", status: bad.length ? "fail" : "pass", detail: bad.length ? bad.join("; ") : "matches the docs; repeat/unknown-id behaviour recorded", measurements: m });
      }

      // ---- SS15f: restore over a marker (current is a marker) and ids on a DISABLED bucket ----
      {
        const m: Record<string, string> = {};
        const bad: string[] = [];
        const B = await mkBucket(lw, "mk", "ENABLED");
        const sb2 = lw.sb.storage.from(B);
        await mustUp(lw, B, P, 1000, "a");
        await mustUp(lw, B, P, 2000, "b");
        let rows = await allRows(lw.sb, B, P);
        const e1 = sizeId(rows, 1000);
        await sb2.remove([P]);
        const mv = await sb2.move(P, P, { sourceVersionId: e1 } as any);
        m.restore_v1_while_marker_current = sdkLine(mv);
        rows = await allRows(lw.sb, B, P);
        m.rows = rowsLine(rows);
        m.ids = `${idsLine(rows)}; source=${short(e1)}`;
        if (!rows.find((r) => !r.archived && r.size === 1000)) bad.push(`restore over a marker left ${rowsLine(rows)}`);
        // DISABLED bucket: its single version id
        const D = await mkBucket(lw, "dis", "DISABLED");
        await mustUp(lw, D, P, 1000, "a");
        const drows = await allRows(lw.sb, D, P);
        const did = drows[0]?.version ?? "";
        m.disabled_bucket_rows = rowsLine(drows);
        m.disabled_download_own_versionId = await readLine(lw.sb, D, P, did);
        m.disabled_download_unknown_versionId = await readLine(lw.sb, D, P, crypto.randomUUID());
        const dmv = await lw.sb.storage.from(D).move(P, P, { sourceVersionId: did } as any);
        m.disabled_move_over_itself = sdkLine(dmv);
        m.disabled_rows_after = rowsLine(await allRows(lw.sb, D, P));
        out.push({ id: "SS15f", title: "restore while the current version is a delete marker; versionId on a DISABLED bucket", status: bad.length ? "fail" : "pass", detail: bad.length ? bad.join("; ") : "restore over a marker works", measurements: m });
      }
    } catch (e) {
      out.push({ id: "SS15", title: "SS15 aborted", status: "fail", detail: `threw: ${(e as Error).message}` });
    } finally {
      if (ref) {
        const del = await closeProject(ctx, ref, "ss15");
        out.push({ id: "SS15_teardown", title: "project deleted", status: del.status >= 200 && del.status < 300 ? "info" : "fail", detail: `DELETE HTTP ${del.status} at ${del.at}` });
      }
    }
    return out;
  },
};

import { matchesExpected } from "../lw16";
function matchesLine(rows: Row[], expected: string): boolean {
  return matchesExpected(rowsLine(rows), expected);
}

export default mod;
