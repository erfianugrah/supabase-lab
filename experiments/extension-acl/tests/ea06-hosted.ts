/**
 * EA06 - the EA01 to EA04 measurements on a hosted project. NOT RUN in the
 * 2026-12-03 round: it self-skips unless it is given a throwaway project and an
 * explicit opt-in, because it installs and drops PostGIS and writes rows to
 * `spatial_ref_sys`.
 *
 * Needs: PVLAB_REF (a throwaway project), SUPABASE_ACCESS_TOKEN (a PAT for its
 * organisation), SUPABASE_ANON_KEY (the project's anon key), and
 * PVLAB_EXTENSION_ACL_HOSTED=1. Run it on a project nobody else uses and with
 * no PostGIS installed: step b creates the extension in `public`, step d drops
 * it, and neither step checks what depends on it.
 *
 * All SQL goes through POST /v1/projects/:ref/database/query (the role that
 * endpoint runs as is recorded in EA06a, not assumed); the writes go through
 * the project's own `https://<ref>.supabase.co/rest/v1` and `/graphql/v1`.
 *
 *   EA06a  who the SQL endpoint is, the pg_graphql and PostGIS versions, the
 *          default privileges for supabase_admin and postgres in public
 *   EA06b  create extension postgis schema public: owner, relacl, RLS; REVOKE
 *          as that role, then the relacl again
 *   EA06c  anon writes over REST and GraphQL on public.spatial_ref_sys, then
 *          cleanup of the written rows
 *   EA06d  drop the extension, create it in schema extensions: relacl, and the
 *          anon writes again over both paths
 *
 * Not in scope here, on purpose: the support route that relocates PostGIS
 * (EA04b); it needs the platform. After EA06d the module drops the extension.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { sql } from "../../../harness/src/platform";
import { grantorsOf, privsOf } from "../lib/acl";
import { wrote } from "../lib/probes";

const ID = "EA06";
const OWN = [990367, 990368, 990369, 990370];

export function hostedSkipReason(ctx: Ctx, env: Record<string, string | undefined> = process.env): string | undefined {
  if (!ctx.ref) return "PVLAB_REF is not set (a throwaway project is required: this module installs and drops PostGIS)";
  if (!ctx.pat) return "SUPABASE_ACCESS_TOKEN is not set";
  if (!ctx.anonKey) return "SUPABASE_ANON_KEY is not set";
  if (env.PVLAB_EXTENSION_ACL_HOSTED !== "1") return "PVLAB_EXTENSION_ACL_HOSTED=1 is not set (explicit opt-in: the module installs and drops PostGIS in the project)";
  return undefined;
}

async function rest(ctx: Ctx, method: string, path: string, body?: unknown, profile?: string): Promise<string> {
  const headers: Record<string, string> = { apikey: ctx.anonKey ?? "", Authorization: `Bearer ${ctx.anonKey ?? ""}`, Prefer: "return=representation" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (profile) {
    headers["Accept-Profile"] = profile;
    headers["Content-Profile"] = profile;
  }
  try {
    const r = await fetch(`https://${ctx.apiHost}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
    const text = await r.text();
    let extra = "";
    try {
      const j = JSON.parse(text) as unknown;
      if (Array.isArray(j)) extra = ` rows=${j.length}`;
      else if (j && typeof j === "object") {
        const o = j as { code?: string; message?: string; data?: Record<string, { affectedCount?: number } | null>; errors?: { message?: string }[] };
        if (o.errors?.length) extra = ` error: ${o.errors[0]?.message}`;
        else if (o.data) extra = ` affectedCount=${Object.values(o.data)[0]?.affectedCount ?? "?"}`;
        else extra = ` ${o.code ?? ""} ${o.message ?? ""}`.trimEnd();
      }
    } catch {
      extra = ` ${text.slice(0, 80)}`;
    }
    return `${r.status}${extra}`;
  } catch (e) {
    return `no response: ${(e as Error).message}`;
  }
}

const row = (srid: number) => ({ srid, auth_name: "lab367", auth_srid: 1, srtext: "x", proj4text: "x" });
const gIns = (srid: number) =>
  `mutation { insertIntospatial_ref_sysCollection(objects: [{srid: ${srid}, auth_name: "lab367", auth_srid: 1, srtext: "x", proj4text: "x"}]) { affectedCount } }`;
const gDel = (srid: number) => `mutation { deleteFromspatial_ref_sysCollection(filter: {srid: {eq: ${srid}}}) { affectedCount } }`;

async function writes(ctx: Ctx, prefix: string, schema: string, profile?: string): Promise<Record<string, string>> {
  const m: Record<string, string> = {};
  m[`${prefix}rest_anon_post`] = await rest(ctx, "POST", "/rest/v1/spatial_ref_sys", row(OWN[0] ?? 0), profile);
  m[`${prefix}rest_anon_delete_own_row`] = await rest(ctx, "DELETE", `/rest/v1/spatial_ref_sys?srid=eq.${OWN[0]}`, undefined, profile);
  const g = async (q: string) => rest(ctx, "POST", "/graphql/v1", { query: q });
  m[`${prefix}graphql_anon_insert`] = await g(gIns(OWN[1] ?? 0));
  m[`${prefix}graphql_anon_delete`] = await g(gDel(OWN[1] ?? 0));
  const left = await sql(ctx, `delete from ${schema}.spatial_ref_sys where srid in (${OWN.join(",")}) returning srid`);
  m[`${prefix}rows_removed_by_cleanup`] = left.status < 300 ? String(left.rows.length) : `ERR HTTP ${left.status} ${left.error}`;
  return m;
}

const mod: TestModule = {
  id: ID,
  title: "Hosted project: PostGIS ACL and anon write paths (self-skips without a throwaway project)",
  where: "local",
  requires: ["pat", "anon-key"],
  destructive: true,
  async run(ctx: Ctx): Promise<TestResult[]> {
    const why = hostedSkipReason(ctx);
    if (why) return [{ id: ID, title: this.title, status: "skip", detail: why }];
    const out: TestResult[] = [];
    try {
      // ---- EA06a ----
      const a: Record<string, string> = {};
      const who = await sql(ctx, "select current_user as u, session_user as su, current_setting('server_version') as v");
      a.sql_endpoint_current_user = String(who.rows[0]?.u);
      a.sql_endpoint_session_user = String(who.rows[0]?.su);
      a.server_version = String(who.rows[0]?.v);
      const ver = await sql(ctx, "select name, default_version, installed_version from pg_available_extensions where name in ('postgis', 'pg_graphql') order by 1");
      for (const r of ver.rows) a[`${r.name}_default_installed`] = `${r.default_version} / ${r.installed_version ?? "not installed"}`;
      const dacl = await sql(ctx, "select defaclrole::regrole::text as r, defaclacl::text as acl from pg_default_acl where defaclnamespace = 'public'::regnamespace and defaclobjtype = 'r' order by 1");
      for (const r of dacl.rows) a[`default_acl_${r.r}_in_public_tables`] = String(r.acl);
      const pre = await sql(ctx, "select extnamespace::regnamespace::text as ns from pg_extension where extname = 'postgis'");
      a.postgis_already_installed = pre.rows.length ? `yes, in ${pre.rows[0]?.ns}` : "no";
      out.push({ id: "EA06a", title: "EA06a: SQL endpoint role, versions, default privileges", status: "info", detail: `${a.sql_endpoint_current_user}, ${a.server_version}`, measurements: a });
      if (pre.rows.length) {
        out.push({ id: "EA06b", title: "EA06b: skipped", status: "skip", detail: "postgis is already installed in this project; the module does not touch an existing installation" });
        return out;
      }

      // ---- EA06b + EA06c ----
      const b: Record<string, string> = {};
      const cr = await sql(ctx, "create extension postgis schema public");
      b.create_extension_postgis_schema_public = cr.status < 300 ? "ok" : `ERR HTTP ${cr.status} ${cr.error}`;
      const rel = await sql(ctx, "select relowner::regrole::text as owner, relacl::text as acl, relrowsecurity as rls from pg_class where oid = to_regclass('public.spatial_ref_sys')");
      const acl = String(rel.rows[0]?.acl);
      b.spatial_ref_sys_owner = String(rel.rows[0]?.owner);
      b.spatial_ref_sys_relacl = acl;
      b.spatial_ref_sys_anon_privs = privsOf(acl, "anon");
      b.spatial_ref_sys_grantors = grantorsOf(acl).join(",");
      b.spatial_ref_sys_rls_enabled = String(rel.rows[0]?.rls);
      const rv = await sql(ctx, "revoke all on table public.spatial_ref_sys from anon, authenticated, public");
      b.revoke_all_from_anon_authenticated_public = rv.status < 300 ? "ok (no notice is visible through this endpoint)" : `ERR HTTP ${rv.status} ${rv.error}`;
      const rel2 = await sql(ctx, "select relacl::text as acl from pg_class where oid = to_regclass('public.spatial_ref_sys')");
      b.anon_privs_after_revoke = privsOf(String(rel2.rows[0]?.acl), "anon");
      out.push({ id: "EA06b", title: "EA06b: create extension postgis schema public: owner, ACL, RLS; REVOKE", status: "info", detail: `owner ${b.spatial_ref_sys_owner}, anon ${b.spatial_ref_sys_anon_privs}, after REVOKE ${b.anon_privs_after_revoke}`, measurements: b });

      await new Promise((r) => setTimeout(r, 5000)); // PostgREST schema cache
      const c = await writes(ctx, "", "public");
      const anyWrite = ["rest_anon_post", "graphql_anon_insert"].some((k) => wrote(c[k]));
      out.push({ id: "EA06c", title: "EA06c: anon writes to public.spatial_ref_sys over the project's REST and GraphQL endpoints", status: "info", detail: `REST POST ${c.rest_anon_post}; GraphQL insert ${c.graphql_anon_insert}; any write took effect: ${anyWrite}`, measurements: c });

      // ---- EA06d ----
      const d: Record<string, string> = {};
      const dr = await sql(ctx, "drop extension postgis cascade");
      d.drop_extension_postgis_cascade = dr.status < 300 ? "ok" : `ERR HTTP ${dr.status} ${dr.error}`;
      const c2 = await sql(ctx, "create extension postgis schema extensions");
      d.create_extension_postgis_schema_extensions = c2.status < 300 ? "ok" : `ERR HTTP ${c2.status} ${c2.error}`;
      const rel3 = await sql(ctx, "select relowner::regrole::text as owner, relacl::text as acl from pg_class where oid = to_regclass('extensions.spatial_ref_sys')");
      d.spatial_ref_sys_owner = String(rel3.rows[0]?.owner);
      d.spatial_ref_sys_relacl = String(rel3.rows[0]?.acl);
      d.spatial_ref_sys_anon_privs = privsOf(String(rel3.rows[0]?.acl), "anon");
      await new Promise((r) => setTimeout(r, 5000));
      Object.assign(d, await writes(ctx, "", "extensions", "extensions"));
      out.push({ id: "EA06d", title: "EA06d: postgis created in schema extensions: ACL and anon writes", status: "info", detail: `anon ${d.spatial_ref_sys_anon_privs}; REST POST ${d.rest_anon_post}; GraphQL insert ${d.graphql_anon_insert}`, measurements: d });
      await sql(ctx, "drop extension if exists postgis cascade");
    } catch (e) {
      out.push({ id: ID, title: this.title, status: "fail", detail: `threw: ${(e as Error).message}` });
      try {
        await sql(ctx, "drop extension if exists postgis cascade");
      } catch {
        /* the project is throwaway; report only */
      }
    }
    return out;
  },
};

export default mod;
