/**
 * SS17 - object versioning on a PUBLIC bucket: anonymous reads of noncurrent
 * versions, and what the CDN keeps serving after a version is deleted
 * (adversarial).
 *
 * The docs say RLS applies to every version ("A user who can read a file can
 * also read its earlier versions") but a public bucket serves
 * `/object/public/...` without RLS, and no page read says what that does for
 * `getPublicUrl(path, { versionId })`, for an object whose current version is a
 * delete marker, or for a CDN copy of a version deleted by id (gap noted in
 * docs/research/raw/2026-12-15-lw16/storage-realtime.md, "Not said anywhere
 * read"). Prior art cited, not re-measured: SS09d (2026-10-22) a cached signed
 * URL kept serving a deleted object for the measured window, SS09b/SS11a (2026-10-22,
 * 2026-10-23) an overwrite stays stale on the public URL for up to 56 s.
 *
 *   SS17a  public bucket `pub`, versioning ENABLED: v1 (1000 B 'a', the
 *          "secret"), overwrite v2 (2000 B 'b'), then a plain delete (marker).
 *          Anonymous GETs (anon key only, no session): current public URL,
 *          `getPublicUrl(path, { versionId: v1 })` and the v2 id, each twice
 *          for cf-cache-status; an unknown id; the marker id; an id of another
 *          path; the same ids on a PRIVATE versioned control bucket through
 *          `/object/public`; anonymous `/object/authenticated` with a
 *          versionId; anonymous `listV2` and `info` (can a stranger learn ids)
 *   SS17b  CDN after delete by id: the v1 URL warmed to HIT (at most 12 reads),
 *          the version deleted with `remove([{ path, versionId }])`, the URL
 *          polled every 5 s for 120 s; in parallel the plain current URL warmed,
 *          a plain delete (marker), polled the same way
 *
 * One project `ss-lw16-ss17-<epoch>` in the lab org (Team plan), ap-southeast-1,
 * deleted in `finally`. One vantage (this machine), one PoP. Not settled: other
 * regions, eviction past 120 s.
 *
 * DESTRUCTIVE: one project. Cost: minutes of default compute, under 1 MB egress.
 */
import { createClient } from "@supabase/supabase-js";
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { allRows, closeProject, mkBucket, mustUp, openProject, rowsLine, sdkLine, sdkVersions, sleep, type Lw } from "../lw16";

interface Rd {
  status: number;
  cf: string;
  bytes: number;
  first: string;
}
const line = (r: Rd) => `${r.status} cf=${r.cf || "-"} ${r.bytes}B${r.first ? ` '${r.first}'` : ""}`;

async function get(url: string, headers: Record<string, string> = {}): Promise<Rd> {
  try {
    const r = await fetch(url, { headers, signal: AbortSignal.timeout(30_000) });
    const b = new Uint8Array(await r.arrayBuffer());
    return { status: r.status, cf: r.headers.get("cf-cache-status") ?? "", bytes: b.length, first: r.status === 200 ? String.fromCharCode(b[0] ?? 32) : "" };
  } catch (e) {
    return { status: 0, cf: `err ${(e as Error).name}`, bytes: 0, first: "" };
  }
}

const mod: TestModule = {
  id: "SS17",
  title: "object versioning on a public bucket: anonymous reads of old versions and CDN after delete by id",
  where: "local",
  requires: ["pat"],
  destructive: true,
  async run(ctx: Ctx): Promise<TestResult[]> {
    if (!ctx.orgs.pro) return [{ id: "SS17", title: "SS17", status: "skip", detail: "PVLAB_ORG_PRO not set (pass the Team org slug)" }];
    const out: TestResult[] = [];
    let ref = "";
    try {
      let lw: Lw;
      try {
        lw = await openProject(ctx, "ss17");
      } catch (e) {
        ref = (e as { ref?: string }).ref ?? "";
        throw e;
      }
      ref = lw.p.ref;
      if (lw.capabilityObjectVersioning !== true) {
        out.push({ id: "SS17", title: "SS17 blocked", status: "skip", detail: `capabilities.object_versioning=${lw.capabilityObjectVersioning} (SS13)` });
        return out;
      }
      const sdk = sdkVersions();
      const anonH = { apikey: lw.p.anon, Authorization: `Bearer ${lw.p.anon}` };
      const pubBucket = await mkBucket(lw, "pub", "ENABLED", true);
      const privBucket = await mkBucket(lw, "priv", "ENABLED", false);
      const pubUrl = (b: string, p: string, vid?: string) => `${lw.rest}/object/public/${b}/${p}${vid ? `?versionId=${vid}` : ""}`;
      const sizeId = (rows: Awaited<ReturnType<typeof allRows>>, n: number) => rows.find((r) => !r.marker && r.size === n)?.version ?? "";

      // ---- SS17a ----
      const S = "s/secret.bin";
      let v1 = "";
      let v2 = "";
      let markerId = "";
      {
        const m: Record<string, string> = { ...sdk, org_plan: lw.plan, storage_version: lw.storageVersion };
        for (const b of [pubBucket, privBucket]) {
          await mustUp(lw, b, S, 1000, "a");
          await mustUp(lw, b, S, 2000, "b");
        }
        const other = "s/other.bin";
        await mustUp(lw, pubBucket, other, 1000, "o");
        await mustUp(lw, pubBucket, other, 2000, "p");
        let rows = await allRows(lw.sb, pubBucket, S);
        v1 = sizeId(rows, 1000);
        v2 = sizeId(rows, 2000);
        const otherV1 = sizeId(await allRows(lw.sb, pubBucket, other), 1000);
        const privRows = await allRows(lw.sb, privBucket, S);
        const privV1 = sizeId(privRows, 1000);
        m.rows_before_delete = rowsLine(rows);
        // current and old versions, anonymous, twice
        const sdkUrl = (vid?: string) => lw.sb.storage.from(pubBucket).getPublicUrl(S, vid ? { versionId: vid } : undefined).data.publicUrl;
        m.getPublicUrl_v1_has_versionId = String(sdkUrl(v1).includes(`versionId=${v1}`));
        for (const [label, url] of [["current", sdkUrl()], ["v1_noncurrent", sdkUrl(v1)], ["v2_current_by_id", sdkUrl(v2)]] as const) {
          m[`anon_${label}_read1`] = line(await get(url));
          await sleep(1500);
          m[`anon_${label}_read2`] = line(await get(url));
        }
        m.anon_unknown_id = line(await get(pubUrl(pubBucket, S, crypto.randomUUID())));
        m.anon_other_path_id = line(await get(pubUrl(pubBucket, S, otherV1)));
        m.anon_malformed_id = line(await get(pubUrl(pubBucket, S, "not-a-uuid")));
        // private versioned control through /object/public
        m.private_bucket_public_route_current = line(await get(pubUrl(privBucket, S)));
        m.private_bucket_public_route_v1 = line(await get(pubUrl(privBucket, S, privV1)));
        // anonymous authenticated route and listings
        m.anon_object_authenticated_v1 = line(await get(`${lw.rest}/object/authenticated/${pubBucket}/${S}?versionId=${v1}`, anonH));
        const anonSb = createClient(lw.p.apiBase, lw.p.anon, { auth: { persistSession: false, autoRefreshToken: false } });
        const l = await anonSb.storage.from(pubBucket).listV2({ prefix: "s/", noncurrentVersions: "include", deleteMarkers: "include" });
        m.anon_listV2_include_all = l.error ? sdkLine(l) : `${(l.data as any).objects.length} rows`;
        const inf = await anonSb.storage.from(pubBucket).info(S);
        m.anon_info_current = inf.error ? sdkLine(inf) : `ok version=${String((inf.data as any)?.version).slice(0, 8)}`;
        const infV1 = await anonSb.storage.from(pubBucket).info(S, { versionId: v1 } as any);
        m.anon_info_v1 = infV1.error ? sdkLine(infV1) : `ok size=${(infV1.data as any)?.size}`;
        const rawInfo = await get(`${lw.rest}/object/info/public/${pubBucket}/${S}`);
        m.anon_object_info_public_route = line(rawInfo);
        // plain delete -> marker; then the old versions through the public route
        const del = await lw.sb.storage.from(pubBucket).remove([S]);
        m.plain_delete = sdkLine(del);
        rows = await allRows(lw.sb, pubBucket, S);
        markerId = rows.find((r) => r.marker && !r.archived)?.version ?? "";
        m.rows_after_marker = rowsLine(rows);
        await sleep(2000);
        m.anon_current_after_marker_1 = line(await get(sdkUrl()));
        m.anon_v2_by_id_after_marker = line(await get(sdkUrl(v2)));
        m.anon_v1_by_id_after_marker = line(await get(sdkUrl(v1)));
        m.anon_marker_id = line(await get(sdkUrl(markerId)));
        const v1Served = String(m.anon_v1_by_id_after_marker).startsWith("200 ");
        const currServed = String(m.anon_current_after_marker_1).startsWith("200 ");
        out.push({
          id: "SS17a",
          title: "public versioned bucket: anonymous reads by versionId, with a current object and after a plain delete",
          status: "info",
          detail: `anonymous GET of a noncurrent version by id: ${String(m.anon_v1_noncurrent_read1).split(" ")[0]}; after plain delete current URL ${String(m.anon_current_after_marker_1).split(" ")[0]}, v1 by id ${String(m.anon_v1_by_id_after_marker).split(" ")[0]}${v1Served && !currServed ? " (deleted object still readable by id)" : ""}`,
          measurements: m,
        });
      }

      // ---- SS17b: CDN after delete by id and after a plain delete ----
      {
        const m: Record<string, string> = {};
        const warm = async (url: string) => {
          const seq: string[] = [];
          for (let i = 0; i < 12; i++) {
            const r = await get(url);
            seq.push(`${r.status}/${r.cf || "-"}`);
            if (r.cf === "HIT") break;
            await sleep(1500);
          }
          return seq.join(" ");
        };
        // fresh objects so earlier reads do not interfere
        const A = "t/by-id.bin";
        const Bp = "t/plain.bin";
        for (const p of [A, Bp]) {
          await mustUp(lw, pubBucket, p, 1000, "a");
          await mustUp(lw, pubBucket, p, 2000, "b");
        }
        const aV1 = sizeId(await allRows(lw.sb, pubBucket, A), 1000);
        const urlA = lw.sb.storage.from(pubBucket).getPublicUrl(A, { versionId: aV1 }).data.publicUrl;
        const urlB = lw.sb.storage.from(pubBucket).getPublicUrl(Bp).data.publicUrl;
        const [wa, wb] = await Promise.all([warm(urlA), warm(urlB)]);
        m.warm_by_id = wa;
        m.warm_plain = wb;
        const [dA, dB] = await Promise.all([lw.sb.storage.from(pubBucket).remove([{ path: A, versionId: aV1 }]), lw.sb.storage.from(pubBucket).remove([Bp])]);
        m.delete_by_id = sdkLine(dA) + ` data=${JSON.stringify(dA.data)?.slice(0, 60)}`;
        m.delete_plain = sdkLine(dB);
        m.rows_after_by_id = rowsLine(await allRows(lw.sb, pubBucket, A));
        m.rows_after_plain = rowsLine(await allRows(lw.sb, pubBucket, Bp));
        const at = Date.now();
        const trA: string[] = [];
        const trB: string[] = [];
        let goneA = -1;
        let goneB = -1;
        while (Date.now() - at < 120_000) {
          const [ra, rb] = await Promise.all([get(urlA), get(urlB)]);
          const t = Math.round((Date.now() - at) / 1000);
          trA.push(`${t}s:${ra.status}/${ra.cf || "-"}/${ra.bytes}`);
          trB.push(`${t}s:${rb.status}/${rb.cf || "-"}/${rb.bytes}`);
          if (goneA < 0 && ra.status !== 200) goneA = t;
          if (goneB < 0 && rb.status !== 200) goneB = t;
          await sleep(5000);
        }
        m.trace_deleted_by_id = trA.join(" ");
        m.trace_plain_delete_marker = trB.join(" ");
        m.first_not_200_after_delete_by_id_s = String(goneA);
        m.first_not_200_after_plain_delete_s = String(goneB);
        out.push({ id: "SS17b", title: "CDN after delete: warmed public URL of a version deleted by id, and of a current object given a marker (polled 120 s)", status: "info", detail: `first non-200: delete by id ${goneA}s, plain delete ${goneB}s (-1 = still 200 at 120 s)`, measurements: m });
      }
    } catch (e) {
      out.push({ id: "SS17", title: "SS17 aborted", status: "fail", detail: `threw: ${(e as Error).message}` });
    } finally {
      if (ref) {
        const del = await closeProject(ctx, ref, "ss17");
        out.push({ id: "SS17_teardown", title: "project deleted", status: del.status >= 200 && del.status < 300 ? "info" : "fail", detail: `DELETE HTTP ${del.status} at ${del.at}` });
      }
    }
    return out;
  },
};

export default mod;
