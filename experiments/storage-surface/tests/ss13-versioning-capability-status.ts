/**
 * SS13 - object versioning: capability flag and the status machine.
 *
 * Claims (https://supabase.com/docs/guides/storage/buckets/object-versioning,
 * "Versioning status", read 2026-12-15 and saved in
 * docs/research/raw/2026-12-15-lw16/src-object-versioning.md): a bucket is
 * DISABLED (default) -> ENABLED <-> SUSPENDED; it never returns to DISABLED and
 * cannot go DISABLED -> SUSPENDED; `createBucket` accepts DISABLED or ENABLED,
 * `updateBucket` accepts ENABLED or SUSPENDED and the SDK requires `public`.
 * Management API: `GET /v1/projects/{ref}/config/storage` carries
 * `capabilities.object_versioning`, and the published PATCH body has no
 * versioning toggle.
 *
 * One throwaway project `ss-lw16-ss13-<epoch>` in the lab org (Team plan),
 * ap-southeast-1, deleted in `finally`.
 *
 *   SS13a  capability flag, storage server version, the versioning columns and
 *          the `enforce_versioning_status_transition` trigger on a fresh project
 *   SS13b  createBucket with each status (and an invalid and a lower-case one),
 *          raw REST and supabase-js
 *   SS13c  every ordered pair of statuses through raw `PUT /bucket/{id}` and
 *          through `updateBucket`; omitting `public`; a PUT with no status
 *   SS13d  `PATCH /config/storage` with versioning-shaped keys
 *
 * Not settled: other plans (the Free and Pro orgs are not used: lab policy is
 * the Team org), whether the capability flag differs by plan or region.
 *
 * DESTRUCTIVE: one project, deleted in finally. Cost: minutes of default compute.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { mgmtRetry, mgmtSql } from "../lib";
import { closeProject, openProject, raw, rawLine, sdkLine, sdkVersions, type Lw } from "../lw16";

type St = "DISABLED" | "ENABLED" | "SUSPENDED";
const STATUSES: St[] = ["DISABLED", "ENABLED", "SUSPENDED"];

// Doc: DISABLED -> ENABLED, ENABLED -> SUSPENDED, SUSPENDED -> ENABLED. Same-status writes are not addressed in the docs.
const DOC_ALLOWED: Record<St, St[]> = { DISABLED: ["ENABLED"], ENABLED: ["SUSPENDED"], SUSPENDED: ["ENABLED"] };

let n = 0;
const bname = (t: string) => `b${Date.now().toString(36)}${n++}${t}`.toLowerCase();

async function bucketStatus(lw: Lw, id: string): Promise<string> {
  const r = await raw(lw, "GET", `/bucket/${id}`);
  return r.json?.versioning_status ?? `(no field; HTTP ${r.status})`;
}

/** A bucket in `st`, reached by the documented path (create DISABLED/ENABLED, then ENABLED -> SUSPENDED). */
async function bucketIn(lw: Lw, st: St): Promise<string> {
  const id = bname(st.slice(0, 1));
  const create = await raw(lw, "POST", "/bucket", { body: { id, name: id, public: false, ...(st === "DISABLED" ? {} : { versioning_status: "ENABLED" }) } });
  if (create.status !== 200) throw new Error(`setup create ${st}: ${rawLine(create)}`);
  if (st === "SUSPENDED") {
    const u = await raw(lw, "PUT", `/bucket/${id}`, { body: { public: false, versioning_status: "SUSPENDED" } });
    if (u.status !== 200) throw new Error(`setup suspend: ${rawLine(u)}`);
  }
  return id;
}

const mod: TestModule = {
  id: "SS13",
  title: "object versioning: capability flag and the DISABLED/ENABLED/SUSPENDED status machine",
  where: "local",
  requires: ["pat"],
  destructive: true,
  async run(ctx: Ctx): Promise<TestResult[]> {
    if (!ctx.orgs.pro) return [{ id: "SS13", title: "SS13", status: "skip", detail: "PVLAB_ORG_PRO not set (pass the Team org slug)" }];
    const out: TestResult[] = [];
    let ref = "";
    try {
      let lw: Lw;
      try {
        lw = await openProject(ctx, "ss13");
      } catch (e) {
        ref = (e as { ref?: string }).ref ?? "";
        throw e;
      }
      ref = lw.p.ref;
      const sdk = sdkVersions();

      // ---- SS13a ----
      {
        const m: Record<string, string | number> = { ...sdk, org_plan: lw.plan, storage_version: lw.storageVersion, region: "ap-southeast-1" };
        m.capabilities = JSON.stringify(lw.capabilities);
        m.capability_object_versioning = String(lw.capabilityObjectVersioning);
        const cols = await lw_sql(ctx, ref, `select table_name||'.'||column_name as c from information_schema.columns where table_schema='storage' and table_name in ('buckets','objects') and (column_name like '%version%' or column_name in ('archived_at','is_delete_marker','is_versioned')) order by 1`);
        m.version_columns = cols.map((r) => r.c).join(",") || "(none)";
        const trg = await lw_sql(ctx, ref, `select tgrelid::regclass||'.'||tgname as t from pg_trigger where tgrelid in ('storage.buckets'::regclass,'storage.objects'::regclass) and not tgisinternal order by 1`);
        m.triggers = trg.map((r) => r.t).join(",") || "(none)";
        const mig = await lw_sql(ctx, ref, `select count(*)::int as n from storage.migrations`);
        m.migrations = mig[0]?.n ?? "?";
        out.push({
          id: "SS13a",
          title: "capability flag, storage version, versioning columns and triggers on a fresh project",
          status: "info",
          detail: `capabilities.object_versioning=${lw.capabilityObjectVersioning}; plan ${lw.plan}; storage ${lw.storageVersion}`,
          measurements: m,
        });
      }

      // ---- SS13b: create with each status ----
      {
        const m: Record<string, string> = {};
        const cases: Array<[string, unknown]> = [
          ["omitted", undefined],
          ["DISABLED", "DISABLED"],
          ["ENABLED", "ENABLED"],
          ["SUSPENDED", "SUSPENDED"],
          ["INVALID", "FOO"],
          ["lowercase_enabled", "enabled"],
          ["null", null],
        ];
        for (const [label, v] of cases) {
          const id = bname("c");
          const body: Record<string, unknown> = { id, name: id, public: false };
          if (v !== undefined) body.versioning_status = v;
          const r = await raw(lw, "POST", "/bucket", { body });
          m[`raw_${label}`] = `${rawLine(r)} -> stored ${r.status === 200 ? await bucketStatus(lw, id) : "-"}`;
        }
        for (const st of ["DISABLED", "ENABLED", "SUSPENDED"]) {
          const id = bname("s");
          const res = await lw.sb.storage.createBucket(id, { public: false, versioningStatus: st as any });
          m[`sdk_${st}`] = `${sdkLine(res)} -> stored ${res.error ? "-" : await bucketStatus(lw, id)}`;
        }
        // getBucket / listBuckets expose the field?
        const idl = await bucketIn(lw, "ENABLED");
        const g = await lw.sb.storage.getBucket(idl);
        m.sdk_getBucket_field = JSON.stringify({ versioning_status: (g.data as any)?.versioning_status });
        const l = await raw(lw, "GET", "/bucket");
        m.listBuckets_has_field = String((l.json as any[] | undefined)?.some((b) => "versioning_status" in b));
        out.push({
          id: "SS13b",
          title: "createBucket with each versioning status (raw REST and supabase-js)",
          status: "info",
          detail: `omitted -> ${(m.raw_omitted ?? "").split(" -> stored ")[1]}; SUSPENDED -> ${(m.raw_SUSPENDED ?? "").split(" ")[0]}; invalid -> ${(m.raw_INVALID ?? "").split(" ")[0]}`,
          measurements: m,
        });
      }

      // ---- SS13c: every ordered pair ----
      {
        const m: Record<string, string> = {};
        const mism: string[] = [];
        for (const from of STATUSES) {
          for (const to of STATUSES) {
            for (const via of ["raw", "sdk"] as const) {
              const id = await bucketIn(lw, from);
              let line: string;
              let ok: boolean;
              if (via === "raw") {
                const r = await raw(lw, "PUT", `/bucket/${id}`, { body: { public: false, versioning_status: to } });
                ok = r.status === 200;
                line = rawLine(r);
              } else {
                const res = await lw.sb.storage.updateBucket(id, { public: false, versioningStatus: to as any });
                ok = !res.error;
                line = sdkLine(res);
              }
              const after = await bucketStatus(lw, id);
              m[`${via}_${from}_to_${to}`] = `${ok ? "accepted" : "refused"}: ${line} -> now ${after}`;
              const docOk = DOC_ALLOWED[from].includes(to);
              // same-status writes: not in the docs table, recorded but not scored
              if (from !== to && docOk !== ok) mism.push(`${via} ${from}->${to}: doc ${docOk ? "allows" : "forbids"}, got ${ok ? "accepted" : "refused"}`);
            }
          }
        }
        out.push({
          id: "SS13c",
          title: "all 9 ordered status pairs through PUT /bucket/{id} and updateBucket (6 off-diagonal pairs scored against the doc table; 3 same-status writes recorded)",
          status: mism.length ? "fail" : "pass",
          detail: mism.length ? `mismatches: ${mism.join("; ")}` : "every off-diagonal pair matches the docs table",
          measurements: m,
        });

        // omit `public`; PUT with no status on a versioned bucket; DISABLED through updateBucket
        const e: Record<string, string> = {};
        {
          const id = await bucketIn(lw, "DISABLED");
          const r = await raw(lw, "PUT", `/bucket/${id}`, { body: { versioning_status: "ENABLED" } });
          e.raw_omit_public_enable = `${rawLine(r)} -> now ${await bucketStatus(lw, id)}`;
          const id2 = await bucketIn(lw, "DISABLED");
          const res = await lw.sb.storage.updateBucket(id2, { versioningStatus: "ENABLED" } as any);
          e.sdk_omit_public_enable = `${sdkLine(res)} -> now ${await bucketStatus(lw, id2)}`;
          const id3 = await bucketIn(lw, "ENABLED");
          const r3 = await raw(lw, "PUT", `/bucket/${id3}`, { body: { public: true } });
          e.raw_public_only_on_enabled = `${rawLine(r3)} -> now ${await bucketStatus(lw, id3)}`;
          const id4 = await bucketIn(lw, "SUSPENDED");
          const r4 = await raw(lw, "PUT", `/bucket/${id4}`, { body: { public: true, file_size_limit: 1000 } });
          e.raw_public_only_on_suspended = `${rawLine(r4)} -> now ${await bucketStatus(lw, id4)}`;
          const id5 = await bucketIn(lw, "ENABLED");
          const r5 = await raw(lw, "PUT", `/bucket/${id5}`, { body: { public: false, versioning_status: "FOO" } });
          e.raw_invalid_status = `${rawLine(r5)} -> now ${await bucketStatus(lw, id5)}`;
        }
        out.push({ id: "SS13c2", title: "updateBucket edges: `public` omitted, a PUT with no versioning field, an invalid status", status: "info", measurements: e });
      }

      // ---- SS13d: no project-level toggle ----
      {
        const m: Record<string, string> = {};
        const before = await mgmtRetry(ctx, "GET", `/projects/${ref}/config/storage`);
        const feat = (before.json as any)?.features ?? {};
        m.features_keys_read = Object.keys(feat).join(",");
        m.capabilities_before = JSON.stringify((before.json as any)?.capabilities ?? {});
        const tries: Array<[string, unknown]> = [
          ["features.objectVersioning", { features: { objectVersioning: { enabled: true } } }],
          ["features.versioning", { features: { versioning: { enabled: true } } }],
          ["top_level_objectVersioning", { objectVersioning: true }],
        ];
        for (const [label, body] of tries) {
          const r = await mgmtRetry(ctx, "PATCH", `/projects/${ref}/config/storage`, body);
          m[`patch_${label}`] = `${r.status} ${rawText(r.text)}`;
        }
        const after = await mgmtRetry(ctx, "GET", `/projects/${ref}/config/storage`);
        m.capabilities_after = JSON.stringify((after.json as any)?.capabilities ?? {});
        m.features_after = JSON.stringify((after.json as any)?.features ?? {});
        out.push({ id: "SS13d", title: "PATCH /config/storage with versioning-shaped keys: is there a project-level toggle", status: "info", measurements: m });
      }
    } catch (e) {
      out.push({ id: "SS13", title: "SS13 aborted", status: "fail", detail: `threw: ${(e as Error).message}` });
    } finally {
      if (ref) {
        const del = await closeProject(ctx, ref, "ss13");
        out.push({ id: "SS13_teardown", title: "project deleted", status: del.status >= 200 && del.status < 300 ? "info" : "fail", detail: `DELETE HTTP ${del.status} at ${del.at}` });
      }
    }
    return out;
  },
};

const rawText = (t: string) => t.replace(/\s+/g, " ").slice(0, 200);

async function lw_sql(ctx: Ctx, ref: string, q: string): Promise<any[]> {
  return (await mgmtSql(ctx, ref, q)).rows;
}

export default mod;
