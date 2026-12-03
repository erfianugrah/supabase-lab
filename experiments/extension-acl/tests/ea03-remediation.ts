/**
 * EA03 - which remediation paths exist for `public.spatial_ref_sys` (PostGIS
 * created in `public` by the postgres role), and which of them need the
 * platform's own role, supabase_admin.
 *
 * Rig as EA02, except PostgREST reads its exposed schemas from the
 * `pgrst.db_schemas` setting of the authenticator role (seeded as
 * supabase_admin) so EA03b can change them from SQL.
 *
 *   EA03a  statements the postgres role can try: REVOKE (as named in the card),
 *          REVOKE GRANTED BY supabase_admin, SET ROLE supabase_admin, ALTER
 *          DEFAULT PRIVILEGES FOR ROLE supabase_admin, ENABLE ROW LEVEL SECURITY,
 *          CREATE POLICY, ALTER OWNER, ALTER EXTENSION SET SCHEMA, UPDATE
 *          pg_extension, REVOKE USAGE ON SCHEMA public; then the EA02 write
 *          requests again, to see whether any of it changed what anon can do
 *   EA03b  narrow PostgREST's exposed schemas from SQL as postgres
 *          (`alter role authenticator set pgrst.db_schemas`): PostgREST and
 *          pg_graphql writes afterwards, then restore
 *   EA03c  a trigger created by postgres on the table that rejects writes by
 *          anon and authenticated: effect on both write paths, whether postgres
 *          can drop or disable it, whether DROP FUNCTION ... CASCADE removes it
 *   EA03d  DROP EXTENSION postgis CASCADE as postgres: outcome and what the
 *          Data API answers afterwards
 *   EA03e  what supabase_admin can do that postgres could not: enable RLS (and
 *          what that does to anon reads and to a PostGIS call that reads the
 *          table), revoke the write privileges, change its own default
 *          privileges so a re-created extension no longer gets the anon grant
 *
 * Not measured: the platform's real procedure for any supabase_admin step (the
 * local rig can run them because the container's superuser is supabase_admin;
 * a hosted customer cannot); whether a hosted PostgREST reads its exposed
 * schemas from `pgrst.db_schemas`; the dashboard's data-API toggles.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { privsOf } from "../lib/acl";
import { cleanup, effective, GQL_KEYS, OWN_SRIDS, REST_KEYS, rolePrivs, WRITE_KEYS, writeProbes } from "../lib/probes";
import { firstNotice, outcome, skipReason, sleep, withRig, type Rig, type Sess } from "../lib/rig";

const ID = "EA03";
const SRS = "public.spatial_ref_sys";
const CUSTOM_SRID = 990401;

async function anonInsertPriv(s: Sess): Promise<string> {
  const r = await s.q(`select has_table_privilege('anon', '${SRS}'::regclass, 'insert') as v`);
  return r.rows[0]?.v ? "t" : "f";
}

async function waitSees(rig: Rig): Promise<string> {
  const r = await rig.httpUntil(
    () => rig.http("GET", "/spatial_ref_sys?select=srid&limit=1", { role: "anon" }),
    (x) => x.status === 200,
  );
  return r.cell;
}

/** Create postgis in public as postgres and wait for PostgREST to see it. */
async function createPostgis(rig: Rig): Promise<string> {
  const t = await rig.as("postgres", (s) => s.q("create extension postgis schema public"));
  const seen = await waitSees(rig);
  return `${outcome(t)}; PostgREST GET after: ${seen}`;
}

const mod: TestModule = {
  id: ID,
  title: "Remediation paths for public.spatial_ref_sys: what postgres can do, what needs supabase_admin",
  where: "local",
  requires: [],
  destructive: true,
  async run(_ctx: Ctx): Promise<TestResult[]> {
    const why = await skipReason();
    if (why) return [{ id: ID, title: this.title, status: "skip", detail: why }];
    const out: TestResult[] = [];
    try {
      await withRig({ rest: true, schemas: "db" }, async (rig) => {
        const setup: Record<string, string> = { pg_graphql_version: await rig.installGraphql() };
        setup.create_postgis_public = await createPostgis(rig);

        // ---- EA03a ----
        const a: Record<string, string> = { ...setup };
        const attempts: [string, string][] = [
          ["revoke_all_from_anon_authenticated_public", `revoke all on table ${SRS} from anon, authenticated, public`],
          ["revoke_insert_update_delete_truncate_from_anon_authenticated", `revoke insert, update, delete, truncate on table ${SRS} from anon, authenticated`],
          ["revoke_all_from_anon_granted_by_supabase_admin", `revoke all on table ${SRS} from anon granted by supabase_admin`],
          ["set_role_supabase_admin", "set role supabase_admin"],
          ["alter_default_privileges_for_role_supabase_admin", "alter default privileges for role supabase_admin in schema public revoke all on tables from anon, authenticated, service_role"],
          ["enable_row_level_security", `alter table ${SRS} enable row level security`],
          ["create_policy", `create policy ea03_deny on ${SRS} for all to anon using (false)`],
          ["alter_owner_to_postgres", `alter table ${SRS} owner to postgres`],
          ["alter_extension_postgis_set_schema_extensions", "alter extension postgis set schema extensions"],
          ["update_pg_extension_extrelocatable", "update pg_extension set extrelocatable = true where extname = 'postgis'"],
        ];
        const ok: boolean[] = [];
        await rig.as("postgres", async (s) => {
          for (const [k, sql] of attempts) {
            const t = await s.q(sql);
            a[`postgres_${k}`] = outcome(t);
            if (t.notices.length) a[`postgres_${k}_first_notice`] = firstNotice(t);
            if (t.notices.length > 1) a[`postgres_${k}_notice_count`] = String(t.notices.length);
            a[`anon_insert_privilege_after_${k}`] = await anonInsertPriv(s);
          }
          // REVOKE USAGE ON SCHEMA public, inside a transaction that is rolled back.
          await s.q("begin");
          const ru = await s.q("revoke usage on schema public from anon, authenticated");
          a.postgres_revoke_usage_on_schema_public = outcome(ru);
          if (ru.notices.length) a.postgres_revoke_usage_on_schema_public_first_notice = firstNotice(ru);
          a.anon_usage_on_schema_public_inside_that_transaction = ru.ok
            ? String((await s.q("select has_schema_privilege('anon', 'public', 'usage') as v")).rows[0]?.v)
            : "n/a (the statement failed)";
          await s.q("rollback");
          a.schema_public_owner = String((await s.q("select nspowner::regrole::text as v from pg_namespace where nspname = 'public'")).rows[0]?.v);
          a.database_owner = String((await s.q("select datdba::regrole::text as v from pg_database where datname = 'postgres'")).rows[0]?.v);
        });
        // expectations: the REVOKE forms succeed as no-ops, everything else is refused
        const noop = (k: string) => a[`postgres_${k}`] === "ok" && a[`anon_insert_privilege_after_${k}`] === "t";
        ok.push(noop("revoke_all_from_anon_authenticated_public"), noop("revoke_insert_update_delete_truncate_from_anon_authenticated"));
        for (const k of attempts.slice(2).map(([x]) => x)) ok.push(a[`postgres_${k}`]?.startsWith("ERR") ?? false);
        const after = await writeProbes(rig, "after_attempts_", { schema: "public" });
        Object.assign(a, after);
        a.write_requests_that_took_effect_after_attempts = `${effective(after, "after_attempts_")} of ${WRITE_KEYS.length}`;
        out.push({
          id: "EA03a",
          title: "EA03a: statements the postgres role can try on spatial_ref_sys, and the writes afterwards",
          status: ok.every(Boolean) && effective(after, "after_attempts_") === WRITE_KEYS.length ? "pass" : "fail",
          detail: `REVOKE: ${a.postgres_revoke_all_from_anon_authenticated_public} (${a.postgres_revoke_all_from_anon_authenticated_public_first_notice}); ${effective(after, "after_attempts_")} of ${WRITE_KEYS.length} writes still work`,
          measurements: a,
        });

        // ---- EA03b: narrow PostgREST's exposed schemas from SQL ----
        const b: Record<string, string> = {};
        b.alter_role_authenticator_set_pgrst_db_schemas_graphql_public = outcome(
          await rig.as("postgres", async (s) => {
            const t = await s.q("alter role authenticator set pgrst.db_schemas = 'graphql_public'");
            await s.q("select pg_notify('pgrst', 'reload config')");
            await s.q("select pg_notify('pgrst', 'reload schema')");
            return t;
          }),
        );
        const closed = await rig.httpUntil(
          () => rig.http("GET", "/spatial_ref_sys?select=srid&limit=1", { role: "anon" }),
          (r) => r.status !== 200,
          20_000,
        );
        b.rest_anon_get_after_narrowing = closed.cell;
        const narrowed = await writeProbes(rig, "", { schema: "public" });
        Object.assign(b, narrowed);
        b.write_requests_that_took_effect_while_narrowed = `${effective(narrowed)} of ${WRITE_KEYS.length}`;
        b.rest_requests_that_took_effect_while_narrowed = `${effective(narrowed, "", REST_KEYS)} of ${REST_KEYS.length}`;
        b.graphql_requests_that_took_effect_while_narrowed = `${effective(narrowed, "", GQL_KEYS)} of ${GQL_KEYS.length}`;
        b.alter_role_authenticator_set_pgrst_db_schemas_restore = outcome(
          await rig.as("postgres", async (s) => {
            const t = await s.q("alter role authenticator set pgrst.db_schemas = 'public, graphql_public'");
            await s.q("select pg_notify('pgrst', 'reload config')");
            await s.q("select pg_notify('pgrst', 'reload schema')");
            return t;
          }),
        );
        b.rest_anon_get_after_restore = (await rig.httpUntil(() => rig.http("GET", "/spatial_ref_sys?select=srid&limit=1", { role: "anon" }), (r) => r.status === 200, 20_000)).cell;
        const restOnly = effective(narrowed, "", REST_KEYS) === 0;
        const gqlStill = effective(narrowed, "", GQL_KEYS) === GQL_KEYS.length;
        out.push({
          id: "EA03b",
          title: "EA03b: narrowing PostgREST's exposed schemas from SQL closes the REST path and leaves pg_graphql open",
          status: restOnly && gqlStill && b.alter_role_authenticator_set_pgrst_db_schemas_graphql_public === "ok" ? "pass" : "fail",
          detail: `REST ${b.rest_requests_that_took_effect_while_narrowed}, GraphQL ${b.graphql_requests_that_took_effect_while_narrowed} write requests took effect while public was not exposed`,
          measurements: b,
        });

        // ---- EA03c: a trigger created by postgres ----
        const c: Record<string, string> = {};
        await rig.as("postgres", async (s) => {
          c.create_function = outcome(
            await s.q(`create function public.ea03_block_writes() returns trigger language plpgsql as $f$
              begin
                if current_user in ('anon', 'authenticated') then
                  raise exception 'ea03: writes by % are blocked', current_user using errcode = '42501';
                end if;
                return coalesce(new, old);
              end $f$`),
          );
          c.create_row_trigger = outcome(await s.q(`create trigger ea03_block_row before insert or update or delete on ${SRS} for each row execute function public.ea03_block_writes()`));
          c.create_truncate_trigger = outcome(await s.q(`create trigger ea03_block_trunc before truncate on ${SRS} for each statement execute function public.ea03_block_writes()`));
        });
        const trig = await writeProbes(rig, "", { schema: "public" });
        Object.assign(c, trig);
        c.write_requests_that_took_effect_with_trigger = `${effective(trig)} of ${WRITE_KEYS.length}`;
        c.anon_truncate_with_trigger = outcome(await rig.roleTx("anon", `truncate ${SRS}`));
        await rig.as("postgres", async (s) => {
          c.postgres_insert_with_trigger = outcome(await s.q(`insert into ${SRS} (srid, auth_name, auth_srid, srtext, proj4text) values (${OWN_SRIDS[0]}, 'lab367', 1, 'x', 'x')`));
          c.postgres_delete_with_trigger = outcome(await s.q(`delete from ${SRS} where srid = ${OWN_SRIDS[0]}`));
          c.postgres_drop_trigger = outcome(await s.q(`drop trigger ea03_block_row on ${SRS}`));
          c.postgres_disable_trigger = outcome(await s.q(`alter table ${SRS} disable trigger ea03_block_row`));
          c.postgres_disable_trigger_user = outcome(await s.q(`alter table ${SRS} disable trigger user`));
          const dc = await s.q("drop function public.ea03_block_writes() cascade");
          c.postgres_drop_function_cascade = outcome(dc);
          c.postgres_drop_function_cascade_notices = dc.notices.join(" | ") || "(none)";
          c.triggers_left_on_table = String((await s.q(`select count(*)::int as n from pg_trigger where tgrelid = '${SRS}'::regclass and not tgisinternal`)).rows[0]?.n);
        });
        await cleanup(rig, SRS);
        const afterDrop = await writeProbes(rig, "after_function_drop_", { schema: "public" });
        Object.assign(c, afterDrop);
        c.write_requests_that_took_effect_after_function_drop = `${effective(afterDrop, "after_function_drop_")} of ${WRITE_KEYS.length}`;
        out.push({
          id: "EA03c",
          title: "EA03c: a trigger created by postgres blocks anon and authenticated writes on both paths; DROP FUNCTION CASCADE removes it",
          status:
            effective(trig) === 0 &&
            (c.postgres_drop_trigger ?? "").startsWith("ERR") &&
            (c.postgres_disable_trigger ?? "").startsWith("ERR") &&
            c.postgres_drop_function_cascade === "ok" &&
            c.triggers_left_on_table === "0"
              ? "pass"
              : "fail",
          detail: `${c.write_requests_that_took_effect_with_trigger} writes with the trigger; DROP TRIGGER ${(c.postgres_drop_trigger ?? "").slice(0, 60)}; DROP FUNCTION CASCADE ${c.postgres_drop_function_cascade}, triggers left ${c.triggers_left_on_table}; ${c.write_requests_that_took_effect_after_function_drop} writes after`,
          measurements: c,
        });

        // ---- EA03d: drop the extension as postgres ----
        const d: Record<string, string> = {};
        const rowsBefore = await rig.as("postgres", async (s) => String((await s.q(`select count(*)::int as n from ${SRS}`)).rows[0]?.n));
        d.spatial_ref_sys_rows_before = rowsBefore;
        const dr = await rig.as("postgres", (s) => s.q("drop extension postgis cascade"));
        d.postgres_drop_extension_postgis_cascade = outcome(dr);
        d.drop_notices = dr.notices.join(" | ").slice(0, 300) || "(none)";
        const gone = await rig.httpUntil(
          () => rig.http("POST", "/spatial_ref_sys", { role: "anon", body: { srid: OWN_SRIDS[0], auth_name: "lab367", auth_srid: 1, srtext: "x", proj4text: "x" } }),
          (r) => r.status === 404,
          20_000,
        );
        d.rest_anon_post_after_drop = gone.cell;
        d.relations_named_spatial_ref_sys_after_drop = String(await rig.as("postgres", async (s) => (await s.q("select count(*)::int as n from pg_class where relname = 'spatial_ref_sys'")).rows[0]?.n));
        d.gql_sql_anon_collection_after_drop = (await rig.gqlSql("anon", "{ spatial_ref_sysCollection(first: 1) { edges { node { srid } } } }")).cell;
        out.push({
          id: "EA03d",
          title: "EA03d: DROP EXTENSION postgis CASCADE as postgres removes the table and closes both paths",
          status: dr.ok && gone.status === 404 && d.relations_named_spatial_ref_sys_after_drop === "0" ? "pass" : "fail",
          detail: `drop ${d.postgres_drop_extension_postgis_cascade}; REST POST after: ${d.rest_anon_post_after_drop}; GraphQL: ${d.gql_sql_anon_collection_after_drop}`,
          measurements: d,
        });

        // ---- EA03e: what supabase_admin can do ----
        const e: Record<string, string> = {};
        e.recreate_postgis_public = await createPostgis(rig);
        const astText = "select st_astext(st_transform(st_setsrid(st_makepoint(1, 1), 4326), 990401)) as v";
        await rig.as("supabase_admin", (s) => s.q(`insert into ${SRS} (srid, auth_name, auth_srid, srtext, proj4text) values (${CUSTOM_SRID}, 'lab367', 1, 'GEOGCS["lab367",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]]', '+proj=longlat +datum=WGS84 +no_defs')`));
        const pre = await rig.roleQ("anon", astText);
        e.anon_st_transform_to_custom_srid_before = pre.ok ? `ok ${String(pre.rows[0]?.v)}` : `ERR ${pre.code}: ${pre.err}`;
        await rig.as("supabase_admin", async (s) => {
          // (1) row level security with no policy
          e.supabase_admin_enable_rls = outcome(await s.q(`alter table ${SRS} enable row level security`));
        });
        await sleep(500);
        e.rest_anon_get_with_rls_no_policy = (await rig.http("GET", "/spatial_ref_sys?select=srid&limit=1", { role: "anon" })).cell;
        e.rest_anon_post_with_rls_no_policy = (await rig.http("POST", "/spatial_ref_sys", { role: "anon", headers: { Prefer: "return=representation" }, body: { srid: OWN_SRIDS[0], auth_name: "lab367", auth_srid: 1, srtext: "x", proj4text: "x" } })).cell;
        const rlsW = await writeProbes(rig, "rls_", { schema: "public" });
        Object.assign(e, rlsW);
        e.write_requests_that_took_effect_with_rls = `${effective(rlsW, "rls_")} of ${WRITE_KEYS.length}`;
        e.gql_sql_anon_insert_with_rls = rlsW.rls_gql_sql_anon_insert ?? "";
        const rlsT = await rig.roleQ("anon", astText);
        e.anon_st_transform_to_custom_srid_with_rls = rlsT.ok ? `ok ${String(rlsT.rows[0]?.v)}` : `ERR ${rlsT.code}: ${rlsT.err}`;
        await rig.as("supabase_admin", async (s) => {
          e.supabase_admin_disable_rls = outcome(await s.q(`alter table ${SRS} disable row level security`));
          // (2) revoke the write privileges
          const rv = await s.q(`revoke insert, update, delete, truncate on table ${SRS} from anon, authenticated`);
          e.supabase_admin_revoke_insert_update_delete_truncate = outcome(rv);
          e.supabase_admin_revoke_notices = rv.notices.join(" | ") || "(none)";
          Object.assign(e, await rolePrivs(s, SRS, "after_admin_revoke_"));
          e.relacl_after_admin_revoke = String((await s.q(`select relacl::text as v from pg_class where oid = '${SRS}'::regclass`)).rows[0]?.v);
        });
        await sleep(500);
        const rvW = await writeProbes(rig, "revoked_", { schema: "public" });
        Object.assign(e, rvW);
        e.write_requests_that_took_effect_after_admin_revoke = `${effective(rvW, "revoked_")} of ${WRITE_KEYS.length}`;
        const rvT = await rig.roleQ("anon", astText);
        e.anon_st_transform_to_custom_srid_after_admin_revoke = rvT.ok ? `ok ${String(rvT.rows[0]?.v)}` : `ERR ${rvT.code}: ${rvT.err}`;
        // (3) default privileges of supabase_admin, then re-create the extension as postgres
        await rig.as("supabase_admin", async (s) => {
          await s.q(`delete from ${SRS} where srid = ${CUSTOM_SRID}`);
          e.supabase_admin_alter_default_privileges_revoke_all_on_tables = outcome(
            await s.q("alter default privileges for role supabase_admin in schema public revoke all on tables from anon, authenticated, service_role"),
          );
          e.default_acl_supabase_admin_public_tables_after = String(
            (await s.q("select defaclacl::text as v from pg_default_acl where defaclrole = 'supabase_admin'::regrole and defaclnamespace = 'public'::regnamespace and defaclobjtype = 'r'")).rows[0]?.v,
          );
        });
        e.postgres_drop_extension_then_recreate_in_public = await rig.as("postgres", async (s) => {
          const dd = await s.q("drop extension postgis cascade");
          const cc = await s.q("create extension postgis schema public");
          return `drop ${outcome(dd)}; create ${outcome(cc)}`;
        });
        const newAcl = await rig.as("postgres", async (s) => String((await s.q(`select relacl::text as v from pg_class where oid = '${SRS}'::regclass`)).rows[0]?.v));
        e.spatial_ref_sys_relacl_after_default_privileges_change = newAcl;
        e.spatial_ref_sys_anon_privs_after_default_privileges_change = privsOf(newAcl, "anon");
        e.spatial_ref_sys_public_privs_after_default_privileges_change = privsOf(newAcl, "PUBLIC");
        await waitSees(rig);
        e.rest_anon_post_after_default_privileges_change = (
          await rig.http("POST", "/spatial_ref_sys", { role: "anon", headers: { Prefer: "return=representation" }, body: { srid: OWN_SRIDS[0], auth_name: "lab367", auth_srid: 1, srtext: "x", proj4text: "x" } })
        ).cell;
        await cleanup(rig, SRS);
        out.push({
          id: "EA03e",
          title: "EA03e: supabase_admin can enable RLS, revoke the write privileges and change the default privileges; postgres could do none of the three",
          status:
            e.supabase_admin_enable_rls === "ok" &&
            effective(rlsW, "rls_") === 0 &&
            effective(rvW, "revoked_") === 0 &&
            e.spatial_ref_sys_anon_privs_after_default_privileges_change === "none"
              ? "pass"
              : "fail",
          detail: `RLS on: ${e.write_requests_that_took_effect_with_rls} writes, anon read ${e.rest_anon_get_with_rls_no_policy}; revoke: ${e.write_requests_that_took_effect_after_admin_revoke} writes; default privileges changed, re-created table anon privs: ${e.spatial_ref_sys_anon_privs_after_default_privileges_change}`,
          measurements: e,
        });
      });
    } catch (err) {
      out.push({ id: ID, title: this.title, status: "fail", detail: `threw: ${(err as Error).message}` });
    }
    return out;
  },
};

export default mod;
