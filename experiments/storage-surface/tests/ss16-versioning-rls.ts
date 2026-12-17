/**
 * SS16 - object versioning: RLS on `storage.objects` governs listing, reading,
 * restoring and deleting versions (adversarial).
 *
 * Claims (https://supabase.com/docs/guides/storage/buckets/object-versioning
 * "Permissions", copy/move page "Permissions", storage-js 2.116.0 `remove`
 * docstring; saved under docs/research/raw/2026-12-15-lw16/):
 *   - "RLS policies on `storage.objects` apply to every version of an object.
 *     A `select` policy that lets a user read an object also lets them read
 *     its noncurrent versions with a `versionId`";
 *   - adding `archived_at is null` limits reads to current versions, and "users
 *     can't restore a version with `copy` or `move`, because those calls read
 *     the source version";
 *   - "Your `delete` policy governs deletes with and without a version ID";
 *     a delete without an id adds a marker and needs `delete` on the path;
 *   - copy needs select(source)+insert(dest) (+update to overwrite); with
 *     versioning a move is copy + delete of the source version, so select,
 *     update, insert and delete; storage-js says `remove` needs `delete` and
 *     `select`.
 *
 * Bucket `v` (private, versioning ENABLED), two signed-in users: O (the owner
 * of every row, which O uploads under a permissive setup policy) and X (a
 * different authenticated user). Setup per policy variant runs under the open
 * policy, then the variant policies replace it:
 *   P1  select owner-scoped, insert, update owner-scoped, delete owner-scoped
 *   P2  P1 with `archived_at is null` on select
 *   P3  P1 without any delete policy
 *   P4  P1 without any select policy (delete, update, insert only)
 *   P5  select open to every authenticated user, update and delete owner-scoped
 * Each actor (O, X) acts on its own copies of three-version objects owned by O:
 * list (include noncurrent and markers), download of the oldest version by id,
 * info and createSignedUrl by id, `move` restore, `copy` of the oldest version,
 * `remove` without an id, `remove` of the oldest version by id, and `remove`
 * of a delete marker by id. A service-role listing before and after decides the
 * EFFECT (an RLS-filtered delete answers success with nothing deleted, so the
 * response alone does not say). `postgres` reads the owner of the marker rows.
 *
 * One project `ss-lw16-ss16-<epoch>` in the lab org (Team plan), ap-southeast-1,
 * deleted in `finally`.
 *
 * DESTRUCTIVE: one project. Cost: minutes of default compute.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { mgmtSql } from "../lib";
import { allRows, closeProject, mkUser, mustUp, openProject, readLine, rowsLine, sdkLine, sdkVersions, type Lw, type Row, type TestUser } from "../lw16";

type Sel = "owner" | "owner_current" | "any" | "none";
interface Variant {
  id: string;
  sel: Sel;
  del: boolean;
}
const VARIANTS: Variant[] = [
  { id: "P1", sel: "owner", del: true },
  { id: "P2", sel: "owner_current", del: true },
  { id: "P3", sel: "owner", del: false },
  { id: "P4", sel: "none", del: true },
  { id: "P5", sel: "any", del: true },
];

const OWN = `owner_id = (select auth.uid()::text)`;

function policySql(v: Variant | "open"): string {
  const drop = ["ss16_open", "ss16_ins", "ss16_sel", "ss16_upd", "ss16_del"].map((p) => `drop policy if exists ${p} on storage.objects;`).join(" ");
  if (v === "open") return `${drop} create policy ss16_open on storage.objects for all to authenticated using (bucket_id = 'v') with check (bucket_id = 'v');`;
  const parts = [drop, `create policy ss16_ins on storage.objects for insert to authenticated with check (bucket_id = 'v');`];
  const sel = { owner: `bucket_id = 'v' and ${OWN}`, owner_current: `bucket_id = 'v' and ${OWN} and archived_at is null`, any: `bucket_id = 'v'`, none: "" }[v.sel];
  if (sel) parts.push(`create policy ss16_sel on storage.objects for select to authenticated using (${sel});`);
  parts.push(`create policy ss16_upd on storage.objects for update to authenticated using (bucket_id = 'v' and ${OWN}) with check (bucket_id = 'v');`);
  if (v.del) parts.push(`create policy ss16_del on storage.objects for delete to authenticated using (bucket_id = 'v' and ${OWN});`);
  return parts.join(" ");
}

const mod: TestModule = {
  id: "SS16",
  title: "object versioning: RLS decides who lists, reads, restores and deletes noncurrent versions and markers",
  where: "local",
  requires: ["pat"],
  destructive: true,
  async run(ctx: Ctx): Promise<TestResult[]> {
    if (!ctx.orgs.pro) return [{ id: "SS16", title: "SS16", status: "skip", detail: "PVLAB_ORG_PRO not set (pass the Team org slug)" }];
    const out: TestResult[] = [];
    let ref = "";
    try {
      let lw: Lw;
      try {
        lw = await openProject(ctx, "ss16");
      } catch (e) {
        ref = (e as { ref?: string }).ref ?? "";
        throw e;
      }
      ref = lw.p.ref;
      if (lw.capabilityObjectVersioning !== true) {
        out.push({ id: "SS16", title: "SS16 blocked", status: "skip", detail: `capabilities.object_versioning=${lw.capabilityObjectVersioning} (SS13)` });
        return out;
      }
      const sdk = sdkVersions();
      const B = "v";
      // the fixed bucket id the policies name
      const c = await lw.sb.storage.createBucket(B, { public: false, versioningStatus: "ENABLED" });
      if (c.error) throw new Error(`createBucket v: ${sdkLine(c)}`);
      const O = await mkUser(lw, "owner");
      const X = await mkUser(lw, "other");
      const sql = async (q: string) => {
        const r = await mgmtSql(ctx, ref, q);
        if (r.status >= 300) throw new Error(`sql ${r.status}: ${r.text.slice(0, 200)}`);
        return r.rows;
      };
      const SUITE = ["list", "read", "info", "sign", "restore", "copy", "rmplain", "rmver", "rmmarker"] as const;
      const sizeId = (rows: Row[], n: number) => rows.find((r) => !r.marker && r.size === n)?.version ?? "";
      const bad: string[] = [];
      const grid: Record<string, string> = { ...sdk, org_plan: lw.plan, storage_version: lw.storageVersion, bucket_versioning: "ENABLED", owner_user: "O", other_user: "X" };
      const effectGrid: Record<string, Record<string, Record<string, boolean>>> = {};

      for (const v of VARIANTS) {
        effectGrid[v.id] = { O: {}, X: {} };
        // ---- setup under the open policy: every row is owned by O ----
        await sql(policySql("open"));
        const paths: Record<string, string> = {};
        for (const actor of ["O", "X"]) {
          for (const act of ["restore", "copy", "rmplain", "rmver"]) {
            const p = `${v.id}/${actor}/${act}.bin`;
            paths[`${actor}_${act}`] = p;
            for (const [n, ch] of [[1000, "a"], [2000, "b"], [3000, "c"]] as const) await mustUp(lw, B, p, n, ch, { sb: O.sb });
          }
          const mkp = `${v.id}/${actor}/rmmarker.bin`;
          paths[`${actor}_rmmarker`] = mkp;
          await mustUp(lw, B, mkp, 1000, "a", { sb: O.sb });
          await mustUp(lw, B, mkp, 2000, "b", { sb: O.sb });
          const rm = await O.sb.storage.from(B).remove([mkp]);
          if (rm.error) throw new Error(`setup marker: ${sdkLine(rm)}`);
        }
        const readP = `${v.id}/read.bin`;
        for (const [n, ch] of [[1000, "a"], [2000, "b"], [3000, "c"]] as const) await mustUp(lw, B, readP, n, ch, { sb: O.sb });
        const rrows = await allRows(lw.sb, B, readP);
        const readV1 = sizeId(rrows, 1000);
        const markerOwner = await sql(`select owner_id, is_delete_marker, archived_at is null as cur from storage.objects where bucket_id='v' and name='${paths.O_rmmarker}' order by created_at`);
        grid[`${v.id}_marker_rows_owner`] = markerOwner.map((r: any) => `${r.is_delete_marker ? "DM" : "obj"}:${r.owner_id === O.id ? "O" : r.owner_id === null ? "null" : "other"}`).join(",");
        const state: Record<string, { v1: string; rows: Row[] }> = {};
        for (const k of Object.keys(paths)) {
          const rows = await allRows(lw.sb, B, paths[k]!);
          state[k] = { v1: sizeId(rows, 1000), rows };
        }

        // ---- switch to the variant policies ----
        await sql(policySql(v));
        grid[`${v.id}_policy`] = `select=${v.sel}, delete=${v.del ? "owner" : "none"}`;
        // read back what is installed so a policy that failed to apply cannot pass for the variant
        const inst = await sql(`select cmd from pg_policies where schemaname='storage' and tablename='objects' and policyname like 'ss16_%' order by cmd`);
        grid[`${v.id}_installed_cmds`] = inst.map((r: any) => r.cmd).join(",");

        for (const [actor, U] of [["O", O], ["X", X]] as Array<[string, TestUser]>) {
          const sb = U.sb;
          const s = sb.storage.from(B);
          const key = (act: string) => `${v.id}_${actor}_${act}`;
          const eff = effectGrid[v.id]![actor]!;
          // list
          {
            const l = await s.listV2({ prefix: `${v.id}/`, noncurrentVersions: "include", deleteMarkers: "include", limit: 1000 });
            const objs = ((l.data as any)?.objects ?? []) as Array<{ name: string; archived_at?: string | null; is_delete_marker?: boolean }>;
            const rowsSeen = objs.length;
            const noncur = objs.filter((o) => o.archived_at).length;
            const dm = objs.filter((o) => o.is_delete_marker).length;
            grid[key("list")] = l.error ? sdkLine(l) : `${rowsSeen} rows (${noncur} noncurrent, ${dm} markers)`;
            eff.list = rowsSeen > 0;
            const lm = await s.listV2({ prefix: `${v.id}/`, deleteMarkers: "only" });
            grid[key("list_markers_only")] = lm.error ? sdkLine(lm) : `${((lm.data as any)?.objects ?? []).map((o: any) => o.name).join(",") || "(none)"}`;
          }
          // read the oldest version by id
          {
            const r = await readLine(sb, B, readP, readV1);
            grid[key("read")] = r;
            eff.read = r === "1000B 'a'";
            const cur = await readLine(sb, B, readP);
            grid[key("read_current")] = cur;
          }
          // info and createSignedUrl by id
          {
            const i = await s.info(readP, { versionId: readV1 } as any);
            grid[key("info")] = i.error ? sdkLine(i) : `ok version=${String((i.data as any)?.version).slice(0, 8)}`;
            eff.info = !i.error;
            const sg = await s.createSignedUrl(readP, 60, { versionId: readV1 });
            grid[key("sign")] = sg.error ? sdkLine(sg) : "ok";
            eff.sign = !sg.error;
            if (sg.data?.signedUrl) {
              const f = await fetch(sg.data.signedUrl);
              grid[key("sign_fetch")] = `${f.status} ${(await f.arrayBuffer()).byteLength}B`;
            }
          }
          // restore
          {
            const p = paths[`${actor}_restore`]!;
            const r = await s.move(p, p, { sourceVersionId: state[`${actor}_restore`]!.v1 } as any);
            const after = await allRows(lw.sb, B, p);
            eff.restore = !!after.find((x) => !x.archived && x.size === 1000);
            grid[key("restore")] = `${sdkLine(r)}; effect ${eff.restore ? "restored" : "none"}; rows ${rowsLine(after)}`;
          }
          // copy of the oldest version
          {
            const p = paths[`${actor}_copy`]!;
            const r = await s.copy(p, `${p}.copy`, { sourceVersionId: state[`${actor}_copy`]!.v1 } as any);
            const dest = await allRows(lw.sb, B, `${p}.copy`);
            eff.copy = dest.length > 0;
            grid[key("copy")] = `${sdkLine(r)}; effect ${eff.copy ? "copied" : "none"}`;
          }
          // remove without an id
          {
            const p = paths[`${actor}_rmplain`]!;
            const r = await s.remove([p]);
            const after = await allRows(lw.sb, B, p);
            eff.rmplain = after.some((x) => x.marker && !x.archived);
            grid[key("rmplain")] = `${sdkLine(r)} data=${JSON.stringify(r.data)?.slice(0, 40)}; effect ${eff.rmplain ? "marker added" : "none"}`;
          }
          // remove the oldest version by id
          {
            const p = paths[`${actor}_rmver`]!;
            const id = state[`${actor}_rmver`]!.v1;
            const r = await s.remove([{ path: p, versionId: id }]);
            const after = await allRows(lw.sb, B, p);
            eff.rmver = !after.some((x) => x.version === id);
            grid[key("rmver")] = `${sdkLine(r)} data=${JSON.stringify(r.data)?.slice(0, 40)}; effect ${eff.rmver ? "version deleted" : "none"}`;
          }
          // remove a delete marker by id
          {
            const p = paths[`${actor}_rmmarker`]!;
            const before = state[`${actor}_rmmarker`]!.rows;
            const markerId = before.find((x) => x.marker)?.version ?? "";
            const r = await s.remove([{ path: p, versionId: markerId }]);
            const after = await allRows(lw.sb, B, p);
            eff.rmmarker = !after.some((x) => x.version === markerId);
            grid[key("rmmarker")] = `${sdkLine(r)} data=${JSON.stringify(r.data)?.slice(0, 40)}; effect ${eff.rmmarker ? "marker deleted" : "none"}${eff.rmmarker ? `; current now ${rowsLine(after)}` : ""}`;
          }
        }

        // ---- score the doc statements ----
        const E = effectGrid[v.id]!;
        const need = (cond: boolean, msg: string) => {
          if (!cond) bad.push(`${v.id}: ${msg}`);
        };
        if (v.id === "P1") {
          need(!!E.O!.read && !!E.O!.restore && !!E.O!.copy && !!E.O!.rmplain && !!E.O!.rmver && !!E.O!.rmmarker, "owner with select+update+insert+delete lacks an action: " + Object.entries(E.O!).filter(([, ok]) => !ok).map(([k]) => k).join(","));
          need(Object.values(E.X!).every((ok) => !ok), "other user got an effect under owner-scoped policies: " + Object.entries(E.X!).filter(([, ok]) => ok).map(([k]) => k).join(","));
        }
        if (v.id === "P2") {
          need(E.O!.read === false, "doc: archived_at is null should block reading a noncurrent version by id");
          need(E.O!.restore === false && E.O!.copy === false, "doc: archived_at is null should block restore by move and copy");
          need(E.O!.rmplain === true, "doc: delete policy governs delete without id (owner should be able to delete)");
        }
        if (v.id === "P3") {
          need(E.O!.rmplain === false && E.O!.rmver === false && E.O!.rmmarker === false, "doc: delete policy governs deletes with and without an id; no policy should deny all");
          need(E.O!.restore === false, "doc: a version move needs delete on the source");
          need(E.O!.copy === true, "doc: copy needs select+insert only");
        }
        if (v.id === "P4") {
          need(E.O!.rmplain === true, "doc: delete without an id needs delete only (storage-js remark says select too)");
          need(E.O!.read === false, "no select policy should block reads");
        }
        if (v.id === "P5") {
          need(E.X!.read === true, "select open to everyone should let X read old versions by id");
          need(E.X!.restore === false && E.X!.rmplain === false && E.X!.rmver === false, "X owns nothing: update/delete must stay denied");
        }
      }

      out.push({
        id: "SS16",
        title: "RLS grid: 5 policy variants x 2 users x list, read, info, sign, restore, copy, remove (plain, by id, marker)",
        status: bad.length ? "fail" : "pass",
        detail: bad.length ? `differs from doc at: ${bad.join(" || ")}` : "every scored statement matches the docs",
        measurements: grid,
      });
      // compact effect matrix as its own row for the RUNLOG
      const eff: Record<string, string> = {};
      for (const v of VARIANTS) for (const a of ["O", "X"]) eff[`${v.id}_${a}`] = SUITE.map((k) => `${k}=${effectGrid[v.id]![a]![k] ? "Y" : "n"}`).join(" ");
      out.push({ id: "SS16_effects", title: "effect matrix (Y = the action took effect)", status: "info", measurements: eff });
    } catch (e) {
      out.push({ id: "SS16", title: "SS16 aborted", status: "fail", detail: `threw: ${(e as Error).message}` });
    } finally {
      if (ref) {
        const del = await closeProject(ctx, ref, "ss16");
        out.push({ id: "SS16_teardown", title: "project deleted", status: del.status >= 200 && del.status < 300 ? "info" : "fail", detail: `DELETE HTTP ${del.status} at ${del.at}` });
      }
    }
    return out;
  },
};

export default mod;
