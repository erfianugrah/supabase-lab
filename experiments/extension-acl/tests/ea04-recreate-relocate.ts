/**
 * EA04 - the two ways PostGIS ends up in schema `extensions`, and what ACL and
 * API exposure `spatial_ref_sys` has afterwards.
 *
 * PostGIS is not relocatable (`ALTER EXTENSION postgis SET SCHEMA` is refused,
 * EA03a). The public Supabase docs describe two routes out of `public`: drop
 * and re-create the extension (the default path), or ask support to run a
 * block that flips `pg_extension.extrelocatable` for the duration of an
 * `ALTER EXTENSION ... SET SCHEMA` (the PostGIS guide in the supabase/supabase
 * repo, read 2026-12-03; doc-cited, not tested until here).
 *
 *   EA04a  drop and re-create as the postgres role: ACL, API exposure, and what
 *          the drop took with it (a user table's geometry column, a user row in
 *          spatial_ref_sys)
 *   EA04b  the support route, run as supabase_admin: the docs' block verbatim
 *          (it contains `ALTER EXTENSION postgis UPDATE TO "next"`), then the
 *          block without that step; ACL, what is kept, API exposure, and the
 *          write requests of EA02 against `extensions.spatial_ref_sys`
 *   EA04c  the same state with `extensions` added to PostgREST's exposed
 *          schemas (set as supabase_admin, in the lab's role-setting mechanism)
 *   EA04d  remedies available to postgres in the EA04b state: the REVOKE that
 *          EA03a shows is a no-op, and `revoke usage on schema extensions`
 *          (postgres owns that schema) with its side effect on a column default
 *          that calls an extensions function
 *
 * Not measured: a hosted project; the platform's real support procedure (the
 * block here is the docs' text, run by the container's superuser); the
 * dashboard's disable / enable flow (the dashboard route is assumed to be a
 * DROP EXTENSION and a CREATE EXTENSION, which is what EA04a runs); dump and
 * restore of an extension-owned table's ACL.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { grantorsOf, privsOf } from "../lib/acl";
import { cleanup, effective, GQL_KEYS, REL_SQL, REST_KEYS, rolePrivs, WRITE_KEYS, writeProbes } from "../lib/probes";
import { firstNotice, outcome, skipReason, withRig, type Rig, type Sess } from "../lib/rig";

const ID = "EA04";
const CUSTOM_SRID = 990402;

async function fixture(s: Sess): Promise<Record<string, string>> {
  const m: Record<string, string> = {};
  await s.q("drop table if exists public.ea04_places");
  m.create_user_table_with_geometry_column = outcome(await s.q("create table public.ea04_places (id int primary key, name text, geom geometry(Point, 4326))"));
  m.insert_three_user_rows = outcome(
    await s.q("insert into public.ea04_places values (1, 'a', st_setsrid(st_makepoint(1, 1), 4326)), (2, 'b', st_setsrid(st_makepoint(2, 2), 4326)), (3, 'c', st_setsrid(st_makepoint(3, 3), 4326))"),
  );
  m.insert_user_srid_row_as_postgres = outcome(
    await s.q(`insert into public.spatial_ref_sys (srid, auth_name, auth_srid, srtext, proj4text) values (${CUSTOM_SRID}, 'lab367', 1, 'x', 'x')`),
  );
  return m;
}

async function state(s: Sess, srsSchema: string, prefix: string): Promise<Record<string, string>> {
  const m: Record<string, string> = {};
  const ext = (await s.q("select extversion, extnamespace::regnamespace::text as ns, extrelocatable as reloc, extowner::regrole::text as owner from pg_extension where extname = 'postgis'")).rows[0];
  m[`${prefix}extension_schema_version_relocatable_owner`] = ext ? `${ext.ns} ${ext.extversion} relocatable=${ext.reloc} owner=${ext.owner}` : "(not installed)";
  const cols = await s.q(
    "select string_agg(attname || ':' || format_type(atttypid, atttypmod), ', ' order by attnum) as v from pg_attribute where attrelid = to_regclass('public.ea04_places') and attnum > 0 and not attisdropped",
  );
  m[`${prefix}user_table_columns`] = String(cols.rows[0]?.v ?? "(table absent)");
  const n = await s.q("select count(*)::int as n from public.ea04_places");
  m[`${prefix}user_table_rows`] = n.ok ? String(n.rows[0]?.n) : "(table absent)";
  const c = await s.q(`select count(*)::int as n from ${srsSchema}.spatial_ref_sys where srid = ${CUSTOM_SRID}`);
  m[`${prefix}user_srid_row_${CUSTOM_SRID}_present`] = c.ok ? String(c.rows[0]?.n) : `ERR ${c.err}`;
  return m;
}

async function relFacts(s: Sess, prefix: string): Promise<{ m: Record<string, string>; acl: string; owner: string; schema: string }> {
  const rel = (await s.q(REL_SQL)).rows.find((r) => r.relname === "spatial_ref_sys");
  const m: Record<string, string> = {};
  const acl = String(rel?.acl);
  m[`${prefix}spatial_ref_sys_schema`] = String(rel?.schema);
  m[`${prefix}spatial_ref_sys_owner`] = String(rel?.owner);
  m[`${prefix}spatial_ref_sys_relacl`] = acl;
  m[`${prefix}spatial_ref_sys_anon_privs`] = privsOf(acl, "anon");
  m[`${prefix}spatial_ref_sys_public_privs`] = privsOf(acl, "PUBLIC");
  m[`${prefix}spatial_ref_sys_grantors`] = grantorsOf(acl).join(",");
  m[`${prefix}spatial_ref_sys_rls_enabled`] = String(rel?.rls);
  return { m, acl, owner: String(rel?.owner), schema: String(rel?.schema) };
}

async function waitDefaultProfileGone(rig: Rig): Promise<string> {
  const r = await rig.httpUntil(() => rig.http("GET", "/spatial_ref_sys?select=srid&limit=1", { role: "anon" }), (x) => x.status === 404, 25_000);
  return r.cell;
}

const mod: TestModule = {
  id: ID,
  title: "PostGIS in schema extensions: drop and re-create vs the support route",
  where: "local",
  requires: [],
  destructive: true,
  async run(_ctx: Ctx): Promise<TestResult[]> {
    const why = await skipReason();
    if (why) return [{ id: ID, title: this.title, status: "skip", detail: why }];
    const out: TestResult[] = [];
    try {
      await withRig({ rest: true, schemas: "db" }, async (rig) => {
        const gql = await rig.installGraphql();

        // ---- EA04a: drop and re-create as postgres ----
        const a: Record<string, string> = { pg_graphql_version: gql };
        await rig.as("postgres", async (s) => {
          a.create_postgis_schema_public = outcome(await s.q("create extension postgis schema public"));
          Object.assign(a, await fixture(s));
          Object.assign(a, await state(s, "public", "before_drop_"));
          const dr = await s.q("drop extension postgis cascade");
          a.drop_extension_postgis_cascade = outcome(dr);
          a.drop_notices = dr.notices.join(" | ").slice(0, 400) || "(none)";
          a.drop_notice_count = String(dr.notices.length);
          Object.assign(a, await state(s, "public", "after_drop_"));
          a.create_postgis_schema_extensions = outcome(await s.q("create extension postgis schema extensions"));
          const rf = await relFacts(s, "recreated_");
          Object.assign(a, rf.m);
          Object.assign(a, await rolePrivs(s, "extensions.spatial_ref_sys", "recreated_srs_"));
          a.recreated_spatial_ref_sys_rows = String((await s.q("select count(*)::int as n from extensions.spatial_ref_sys")).rows[0]?.n);
          a.default_acl_supabase_admin_in_schema_extensions_tables = String(
            (await s.q("select defaclacl::text as v from pg_default_acl where defaclrole = 'supabase_admin'::regrole and defaclnamespace = 'extensions'::regnamespace and defaclobjtype = 'r'")).rows[0]?.v,
          );
        });
        a.rest_anon_get_default_profile = await waitDefaultProfileGone(rig);
        a.rest_anon_get_profile_extensions = (await rig.http("GET", "/spatial_ref_sys?select=srid&limit=1", { role: "anon", headers: { "Accept-Profile": "extensions" } })).cell;
        const wa = await writeProbes(rig, "", { schema: "extensions", profile: "extensions" });
        Object.assign(a, wa);
        a.write_requests_that_took_effect = `${effective(wa)} of ${WRITE_KEYS.length}`;
        const anonPrivA = a.recreated_spatial_ref_sys_anon_privs;
        out.push({
          id: "EA04a",
          title: "EA04a: drop and re-create postgis in extensions as postgres: no anon write grant, no API write, user data lost",
          status: anonPrivA === "none" && effective(wa) === 0 && a.recreated_spatial_ref_sys_owner === "supabase_admin" ? "pass" : "fail",
          detail: `anon ${anonPrivA}, public ${a.recreated_spatial_ref_sys_public_privs}; ${effective(wa)} of ${WRITE_KEYS.length} writes; user table columns after drop: ${a.after_drop_user_table_columns}; user SRID row after: ${a.after_drop_user_srid_row_990402_present}`,
          measurements: a,
        });

        // ---- EA04b: the support route, as supabase_admin ----
        const b: Record<string, string> = {};
        await rig.as("postgres", async (s) => {
          await s.q("drop extension postgis cascade");
          b.recreate_postgis_schema_public = outcome(await s.q("create extension postgis schema public"));
          Object.assign(b, await fixture(s));
        });
        b.rest_anon_get_before_relocation = (await rig.httpUntil(() => rig.http("GET", "/spatial_ref_sys?select=srid&limit=1", { role: "anon" }), (x) => x.status === 200)).cell;
        await rig.as("supabase_admin", async (s) => {
          // The docs' block, statement by statement, so the failing one is named and the state after it is read.
          b.docs_block_begin = outcome(await s.q("begin"));
          b.docs_block_set_extrelocatable_true = outcome(await s.q("update pg_extension set extrelocatable = true where extname = 'postgis'"));
          b.docs_block_alter_extension_set_schema_extensions = outcome(await s.q("alter extension postgis set schema extensions"));
          b.docs_block_alter_extension_update_to_next = outcome(await s.q('alter extension postgis update to "next"'));
          b.docs_block_rollback_after_failure = outcome(await s.q("rollback"));
          Object.assign(b, await state(s, "public", "after_docs_block_failed_"));
          // Without the UPDATE TO "next" step.
          b.recipe_begin = outcome(await s.q("begin"));
          b.recipe_set_extrelocatable_true = outcome(await s.q("update pg_extension set extrelocatable = true where extname = 'postgis'"));
          b.recipe_alter_extension_set_schema_extensions = outcome(await s.q("alter extension postgis set schema extensions"));
          const up = await s.q("alter extension postgis update");
          b.recipe_alter_extension_update = outcome(up);
          b.recipe_alter_extension_update_notice = firstNotice(up);
          b.recipe_set_extrelocatable_false = outcome(await s.q("update pg_extension set extrelocatable = false where extname = 'postgis'"));
          b.recipe_commit = outcome(await s.q("commit"));
        });
        await rig.as("postgres", async (s) => {
          Object.assign(b, await state(s, "extensions", "after_relocation_"));
          const rf = await relFacts(s, "relocated_");
          Object.assign(b, rf.m);
          Object.assign(b, await rolePrivs(s, "extensions.spatial_ref_sys", "relocated_srs_"));
          b.relocated_user_table_geometry_readable = outcome(await s.q("select st_astext(geom) from public.ea04_places where id = 1"));
          const v = await s.q("select extensions.postgis_version() as v");
          b.relocated_postgis_version_function = v.ok ? `ok ${String(v.rows[0]?.v)}` : outcome(v);
          b.relocated_postgis_full_version_function = outcome(await s.q("select extensions.postgis_full_version()"));
          b.relocated_functions_left_in_public = String(
            (await s.q("select count(*)::int as n from pg_proc p join pg_depend d on d.objid = p.oid and d.deptype = 'e' where p.pronamespace = 'public'::regnamespace")).rows[0]?.n,
          );
          b.anon_has_usage_on_schema_extensions = String((await s.q("select has_schema_privilege('anon', 'extensions', 'usage') as v")).rows[0]?.v);
        });
        b.rest_anon_get_default_profile = await waitDefaultProfileGone(rig);
        b.rest_anon_get_profile_extensions = (await rig.http("GET", "/spatial_ref_sys?select=srid&limit=1", { role: "anon", headers: { "Accept-Profile": "extensions" } })).cell;
        const wb = await writeProbes(rig, "", { schema: "extensions", profile: "extensions" });
        Object.assign(b, wb);
        b.write_requests_that_took_effect = `${effective(wb)} of ${WRITE_KEYS.length}`;
        b.rest_requests_that_took_effect = `${effective(wb, "", REST_KEYS)} of ${REST_KEYS.length}`;
        b.graphql_requests_that_took_effect = `${effective(wb, "", GQL_KEYS)} of ${GQL_KEYS.length}`;
        const anonPrivB = b.relocated_spatial_ref_sys_anon_privs;
        out.push({
          id: "EA04b",
          title: "EA04b: relocating postgis to extensions (support route) keeps the anon write grant; GraphQL writes work, PostgREST does not expose the schema",
          status:
            anonPrivB === "arwdDxtm" &&
            b.relocated_spatial_ref_sys_schema === "extensions" &&
            effective(wb, "", GQL_KEYS) === GQL_KEYS.length &&
            effective(wb, "", REST_KEYS) === 0
              ? "pass"
              : "fail",
          detail: `anon ${anonPrivB}; GraphQL ${b.graphql_requests_that_took_effect}, REST ${b.rest_requests_that_took_effect}; docs block step "update to next": ${(b.docs_block_alter_extension_update_to_next ?? "").slice(0, 80)}; user table rows kept: ${b.after_relocation_user_table_rows}`,
          measurements: b,
        });

        // ---- EA04c: the relocated state with `extensions` exposed to PostgREST ----
        const c: Record<string, string> = {};
        c.alter_role_authenticator_set_pgrst_db_schemas_with_extensions = outcome(
          await rig.as("supabase_admin", async (s) => {
            const t = await s.q("alter role authenticator set pgrst.db_schemas = 'public, graphql_public, extensions'");
            await s.q("select pg_notify('pgrst', 'reload config')");
            await s.q("select pg_notify('pgrst', 'reload schema')");
            return t;
          }),
        );
        const open = await rig.httpUntil(
          () => rig.http("GET", "/spatial_ref_sys?select=srid&limit=1", { role: "anon", headers: { "Accept-Profile": "extensions" } }),
          (x) => x.status === 200,
          25_000,
        );
        c.rest_anon_get_profile_extensions = open.cell;
        const wc = await writeProbes(rig, "", { schema: "extensions", profile: "extensions" });
        Object.assign(c, wc);
        c.write_requests_that_took_effect = `${effective(wc)} of ${WRITE_KEYS.length}`;
        out.push({
          id: "EA04c",
          title: "EA04c: with extensions in PostgREST's exposed schemas, the relocated table is writable over PostgREST as well",
          status: effective(wc) === WRITE_KEYS.length ? "pass" : "fail",
          detail: `${c.write_requests_that_took_effect} write requests took effect with Accept-Profile / Content-Profile extensions`,
          measurements: c,
        });
        await rig.as("supabase_admin", async (s) => {
          await s.q("alter role authenticator set pgrst.db_schemas = 'public, graphql_public'");
          await s.q("select pg_notify('pgrst', 'reload config')");
          await s.q("select pg_notify('pgrst', 'reload schema')");
        });
        await waitDefaultProfileGone(rig);

        // ---- EA04d: remedies for postgres in the relocated state ----
        const d: Record<string, string> = {};
        await rig.as("postgres", async (s) => {
          await s.q("drop table if exists public.ea04_default_user");
          d.create_table_with_default_calling_extensions_function = outcome(
            await s.q("create table public.ea04_default_user (id uuid primary key default extensions.uuid_generate_v4(), note text)"),
          );
          d.create_plpgsql_function_naming_extensions_function = outcome(
            await s.q("create or replace function public.ea04_uses_ext_plpgsql() returns uuid language plpgsql as $f$ begin return extensions.uuid_generate_v4(); end $f$"),
          );
          d.create_sql_function_naming_extensions_function = outcome(
            await s.q("create or replace function public.ea04_uses_ext_sql() returns uuid language sql as $f$ select extensions.uuid_generate_v4() $f$"),
          );
          const rv = await s.q("revoke all on table extensions.spatial_ref_sys from anon, authenticated, public");
          d.postgres_revoke_all_on_extensions_spatial_ref_sys = outcome(rv);
          d.postgres_revoke_first_notice = firstNotice(rv);
          d.anon_insert_privilege_after_revoke = String((await s.q("select has_table_privilege('anon', 'extensions.spatial_ref_sys'::regclass, 'insert') as v")).rows[0]?.v);
        });
        const probeUse = async (suffix: string) => {
          d[`anon_calls_extensions_function_directly_${suffix}`] = outcome(await rig.roleQ("anon", "select extensions.uuid_generate_v4()"));
          d[`anon_calls_plpgsql_function_naming_it_${suffix}`] = outcome(await rig.roleQ("anon", "select public.ea04_uses_ext_plpgsql()"));
          d[`anon_calls_sql_function_naming_it_${suffix}`] = outcome(await rig.roleQ("anon", "select public.ea04_uses_ext_sql()"));
          d[`anon_insert_column_default_calling_it_${suffix}`] = outcome(await rig.roleQ("anon", `insert into public.ea04_default_user (note) values ('${suffix}')`));
        };
        await probeUse("before");
        await rig.as("postgres", async (s) => {
          d.postgres_revoke_usage_on_schema_extensions_from_anon_authenticated = outcome(await s.q("revoke usage on schema extensions from anon, authenticated"));
        });
        const wd = await writeProbes(rig, "usage_revoked_", { schema: "extensions", profile: "extensions" });
        Object.assign(d, wd);
        d.write_requests_that_took_effect_while_usage_revoked = `${effective(wd, "usage_revoked_")} of ${WRITE_KEYS.length}`;
        await probeUse("while_usage_revoked");
        await rig.as("postgres", async (s) => {
          d.postgres_grant_usage_on_schema_extensions_back = outcome(await s.q("grant usage on schema extensions to anon, authenticated"));
        });
        const wd2 = await writeProbes(rig, "usage_restored_", { schema: "extensions", profile: "extensions" });
        d.graphql_requests_that_took_effect_after_usage_restored = `${effective(wd2, "usage_restored_", GQL_KEYS)} of ${GQL_KEYS.length}`;
        await probeUse("after_usage_restored");
        await rig.as("postgres", async (s) => {
          await s.q("drop table public.ea04_default_user");
          await s.q("drop function public.ea04_uses_ext_plpgsql()");
          await s.q("drop function public.ea04_uses_ext_sql()");
        });
        await cleanup(rig, "extensions.spatial_ref_sys");
        out.push({
          id: "EA04d",
          title: "EA04d: in the relocated state postgres cannot revoke the table grant, but can revoke USAGE on schema extensions, which closes pg_graphql and also breaks functions that name extensions functions",
          status:
            d.postgres_revoke_all_on_extensions_spatial_ref_sys === "ok" &&
            d.anon_insert_privilege_after_revoke === "true" &&
            effective(wd, "usage_revoked_", GQL_KEYS) === 0 &&
            (d.anon_calls_extensions_function_directly_while_usage_revoked ?? "").startsWith("ERR") &&
            (d.anon_calls_plpgsql_function_naming_it_while_usage_revoked ?? "").startsWith("ERR")
              ? "pass"
              : "fail",
          detail: `REVOKE on the table: ${d.postgres_revoke_first_notice}; with USAGE revoked ${d.write_requests_that_took_effect_while_usage_revoked} writes; anon plpgsql function naming an extensions function: ${(d.anon_calls_plpgsql_function_naming_it_while_usage_revoked ?? "").slice(0, 70)}; column default: ${d.anon_insert_column_default_calling_it_while_usage_revoked}`,
          measurements: d,
        });
      });
    } catch (e) {
      out.push({ id: ID, title: this.title, status: "fail", detail: `threw: ${(e as Error).message}` });
    }
    return out;
  },
};

export default mod;
