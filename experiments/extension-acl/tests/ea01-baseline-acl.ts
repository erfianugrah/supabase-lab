/**
 * EA01 - the baseline ACL of the tables an extension creates in `public`,
 * measured on the public supabase/postgres image for Postgres 17.11 in local
 * Docker (no managed project).
 *
 * Question: when the `postgres` role runs `create extension postgis schema
 * public`, who owns `spatial_ref_sys`, what do `anon`, `authenticated` and
 * `service_role` hold on it, where do those grants come from, and what does the
 * `postgres` role's own control table look like next to it?
 *
 *   EA01a  image inventory: server version, roles, supautils, default ACLs
 *   EA01b  `create extension postgis schema public` as postgres: extension row,
 *          owner / ACL / RLS of the three relations the advisor findings name
 *   EA01c  control: a plain table the postgres role creates in public, and what
 *          the postgres role can do to its ACL and RLS that it cannot do to EA01b's
 *   EA01d  after the Data API opt-in `alter default privileges for role postgres
 *          ... revoke` statements (the ones the public rollout notice gives),
 *          drop and re-create postgis in public: does the extension table
 *          still get the anon grant?
 *
 * Recorded earlier and re-measured here (the card gave these as a pre-run
 * measurement on the same image tag): owner supabase_admin; relacl lists
 * postgres, anon, authenticated and service_role at arwdDxtm granted by
 * supabase_admin and PUBLIC at r.
 *
 * Not measured here: a hosted project (EA06 is the module for that and is not
 * run); an image other than 17.11.0.018; PostGIS versions other than 3.3.7.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { grantorsOf, parseAcl, privsOf } from "../lib/acl";
import { REL_SQL, rolePrivs } from "../lib/probes";
import { DB_REF, DB_TAG, outcome, skipReason, withRig, type Sess } from "../lib/rig";

const ID = "EA01";

/** The two statements of the public rollout notice that the data-api-defaults DD01c module applied. */
const OPT_IN = [
  "alter default privileges for role postgres in schema public revoke select, insert, update, delete on tables from anon, authenticated, service_role",
  "alter default privileges for role postgres in schema public revoke usage, select on sequences from anon, authenticated, service_role",
];

async function defaultAcls(s: Sess): Promise<Record<string, string>> {
  const r = await s.q(
    `select defaclrole::regrole::text as role, defaclobjtype::text as t, defaclacl::text as acl
       from pg_default_acl where defaclnamespace = 'public'::regnamespace and defaclrole::regrole::text in ('supabase_admin', 'postgres')
       order by 1, 2`,
  );
  const m: Record<string, string> = {};
  const kind: Record<string, string> = { r: "tables", S: "sequences", f: "functions" };
  for (const row of r.rows) m[`default_acl_${row.role}_in_public_${kind[String(row.t)] ?? row.t}`] = String(row.acl);
  return m;
}

async function relations(s: Sess): Promise<{ m: Record<string, string>; rows: Record<string, unknown>[] }> {
  const r = await s.q(REL_SQL);
  const m: Record<string, string> = {};
  for (const row of r.rows) {
    const k = `${row.schema}_${row.relname}`;
    m[`${k}_kind`] = String(row.kind) === "r" ? "table" : String(row.kind) === "v" ? "view" : String(row.kind);
    m[`${k}_owner`] = String(row.owner);
    m[`${k}_relacl`] = String(row.acl);
    m[`${k}_rls_enabled`] = String(row.rls);
    m[`${k}_anon_privs`] = privsOf(String(row.acl), "anon");
    m[`${k}_grantors`] = grantorsOf(String(row.acl)).join(",");
  }
  return { m, rows: r.rows };
}

const mod: TestModule = {
  id: ID,
  title: "Baseline ACL of an extension's tables created in public",
  where: "local",
  requires: [],
  destructive: true,
  async run(_ctx: Ctx): Promise<TestResult[]> {
    const why = await skipReason();
    if (why) return [{ id: ID, title: this.title, status: "skip", detail: why }];
    const out: TestResult[] = [];
    try {
      await withRig({}, async (rig) => {
        // ---- EA01a ----
        const a = await rig.as("postgres", async (s) => {
          const m: Record<string, string> = { db_image_tag: DB_TAG, db_image_ref: DB_REF.split("@")[1] ?? "" };
          m.server_version = await s.one("select current_setting('server_version')");
          const roles = await s.q(
            "select rolname, rolsuper, rolcreaterole, rolbypassrls from pg_roles where rolname in ('postgres','supabase_admin') order by 1",
          );
          for (const r of roles.rows) m[`role_${r.rolname}_super_createrole_bypassrls`] = [r.rolsuper, r.rolcreaterole, r.rolbypassrls].map((x) => (x ? "t" : "f")).join("/");
          m.postgres_is_member_of_supabase_admin = String(await s.one("select pg_has_role('postgres','supabase_admin','member')"));
          m.postgres_is_member_of_supabase_privileged_role = String(await s.one("select pg_has_role('postgres','supabase_privileged_role','member')"));
          m.supautils_privileged_extensions_superuser = await s.one("show supautils.privileged_extensions_superuser");
          m.postgis_in_privileged_extensions = String(await s.one("select position('postgis' in current_setting('supautils.privileged_extensions')) > 0"));
          m.postgis_default_version = await s.one("select default_version from pg_available_extensions where name = 'postgis'");
          m.schema_extensions_owner = await s.one("select nspowner::regrole::text from pg_namespace where nspname = 'extensions'");
          m.schema_public_acl = await s.one("select nspacl::text from pg_namespace where nspname = 'public'");
          m.schema_extensions_acl = await s.one("select nspacl::text from pg_namespace where nspname = 'extensions'");
          Object.assign(m, await defaultAcls(s));
          const ext = await s.q("select extname, extversion from pg_extension order by 1");
          m.preinstalled_extensions = ext.rows.map((r) => `${r.extname} ${r.extversion}`).join("; ");
          return m;
        });
        out.push({
          id: "EA01a",
          title: "EA01a: image inventory and default ACLs",
          status: "info",
          detail: `${a.server_version}, ${DB_TAG}`,
          measurements: a,
        });

        // ---- EA01b ----
        const b = await rig.as("postgres", async (s) => {
          const m: Record<string, string> = {};
          const create = await s.q("create extension postgis schema public");
          m.create_extension_postgis_schema_public = outcome(create);
          if (!create.ok) return { m, ok: false, evidence: create.err ?? "" };
          const ext = (await s.q("select extversion, extowner::regrole::text as owner, extnamespace::regnamespace::text as ns, extrelocatable as reloc from pg_extension where extname = 'postgis'")).rows[0] ?? {};
          m.extension_version = String(ext.extversion);
          m.extension_owner = String(ext.owner);
          m.extension_schema = String(ext.ns);
          m.extension_relocatable = String(ext.reloc);
          const rel = await relations(s);
          Object.assign(m, rel.m);
          Object.assign(m, await rolePrivs(s, "public.spatial_ref_sys", "srs_"));
          m.spatial_ref_sys_rows = String(await s.one("select count(*) from public.spatial_ref_sys"));
          m.spatial_ref_sys_srid_check = await s.one(
            "select pg_get_constraintdef(oid) from pg_constraint where conrelid = 'public.spatial_ref_sys'::regclass and contype = 'c' order by 1 limit 1",
          );
          const fn = (await s.q(
            `select bool_or(prosecdef) as secdef, bool_or(has_function_privilege('anon', oid, 'execute')) as anon_exec, count(*)::int as n
               from pg_proc where pronamespace = 'public'::regnamespace and proname = 'st_estimatedextent'`,
          )).rows[0] ?? {};
          m.st_estimatedextent_overloads = String(fn.n);
          m.st_estimatedextent_security_definer = String(fn.secdef);
          m.st_estimatedextent_anon_can_execute = String(fn.anon_exec);
          const ent = parseAcl(String(rel.rows.find((r) => r.relname === "spatial_ref_sys")?.acl ?? ""));
          m.spatial_ref_sys_acl_entries = ent.map((e) => `${e.grantee}=${e.privs}`).join(" ");
          const sr = rel.rows.find((r) => r.relname === "spatial_ref_sys");
          const ok =
            String(sr?.owner) === "supabase_admin" &&
            privsOf(String(sr?.acl), "anon") === "arwdDxtm" &&
            privsOf(String(sr?.acl), "authenticated") === "arwdDxtm" &&
            privsOf(String(sr?.acl), "service_role") === "arwdDxtm" &&
            privsOf(String(sr?.acl), "PUBLIC") === "r" &&
            sr?.rls === false &&
            grantorsOf(String(sr?.acl)).join(",") === "supabase_admin";
          return { m, ok, evidence: JSON.stringify(rel.rows, null, 1) };
        });
        out.push({
          id: "EA01b",
          title: "EA01b: create extension postgis schema public as postgres: owner, ACL, RLS",
          status: b.ok ? "pass" : "fail",
          detail: `owner ${b.m.public_spatial_ref_sys_owner}, anon ${b.m.public_spatial_ref_sys_anon_privs}, rls ${b.m.public_spatial_ref_sys_rls_enabled}`,
          measurements: b.m,
          evidence: b.evidence,
        });

        // ---- EA01c: control table created by the postgres role ----
        const c = await rig.as("postgres", async (s) => {
          const m: Record<string, string> = {};
          await s.q("drop table if exists public.ea01_control");
          const mk = await s.q("create table public.ea01_control (id int primary key, note text)");
          m.create_control_table = outcome(mk);
          const row = (await s.q("select relowner::regrole::text as owner, relacl::text as acl, relrowsecurity as rls from pg_class where oid = 'public.ea01_control'::regclass")).rows[0] ?? {};
          m.control_owner = String(row.owner);
          m.control_relacl = String(row.acl);
          m.control_anon_privs = privsOf(String(row.acl), "anon");
          m.control_grantors = grantorsOf(String(row.acl)).join(",");
          const rls = await s.q("alter table public.ea01_control enable row level security");
          m.control_postgres_enable_rls = outcome(rls);
          const rv = await s.q("revoke all on table public.ea01_control from anon, authenticated, public");
          m.control_postgres_revoke_all = outcome(rv);
          m.control_revoke_notices = rv.notices.length ? rv.notices.join(" | ") : "(none)";
          m.control_anon_privs_after_revoke = (await s.one("select coalesce((select relacl::text from pg_class where oid = 'public.ea01_control'::regclass), 'null')")).includes("anon=") ? "still listed" : "anon entry gone";
          await s.q("drop table public.ea01_control");
          const ok = m.control_owner === "postgres" && m.control_anon_privs === "arwdDxtm" && rls.ok && rv.ok && rv.notices.length === 0 && m.control_anon_privs_after_revoke === "anon entry gone";
          return { m, ok };
        });
        out.push({
          id: "EA01c",
          title: "EA01c: control, a table owned by postgres in public: same anon grant, but postgres can enable RLS and revoke it",
          status: c.ok ? "pass" : "fail",
          detail: `owner ${c.m.control_owner}, anon ${c.m.control_anon_privs}, enable RLS ${c.m.control_postgres_enable_rls}, revoke ${c.m.control_postgres_revoke_all}`,
          measurements: c.m,
        });

        // ---- EA01d: after the opt-in default-privilege revoke for role postgres ----
        const d = await rig.as("postgres", async (s) => {
          const m: Record<string, string> = {};
          m.drop_extension_postgis = outcome(await s.q("drop extension postgis cascade"));
          for (const [i, stmt] of OPT_IN.entries()) m[`opt_in_statement_${i + 1}`] = outcome(await s.q(stmt));
          Object.assign(m, await defaultAcls(s));
          m.recreate_postgis_schema_public = outcome(await s.q("create extension postgis schema public"));
          const rel = await relations(s);
          const sr = rel.rows.find((r) => r.relname === "spatial_ref_sys");
          m.spatial_ref_sys_relacl_after_opt_in = String(sr?.acl);
          m.spatial_ref_sys_anon_privs_after_opt_in = privsOf(String(sr?.acl), "anon");
          m.spatial_ref_sys_owner = String(sr?.owner);
          Object.assign(m, await rolePrivs(s, "public.spatial_ref_sys", "srs_after_opt_in_"));
          await s.q("create table public.ea01_control2 (id int primary key)");
          const cacl = String((await s.q("select relacl::text as acl from pg_class where oid = 'public.ea01_control2'::regclass")).rows[0]?.acl);
          m.new_postgres_table_relacl_after_opt_in = cacl;
          m.new_postgres_table_anon_privs_after_opt_in = privsOf(cacl, "anon");
          await s.q("drop table public.ea01_control2");
          // The expectation: the opt-in names role postgres, so supabase_admin's default privileges are untouched.
          const ok = m.spatial_ref_sys_anon_privs_after_opt_in === "arwdDxtm" && m.new_postgres_table_anon_privs_after_opt_in === "Dxtm";
          return { m, ok };
        });
        out.push({
          id: "EA01d",
          title: "EA01d: after the Data API opt-in revoke for role postgres, postgis in public still gets the anon grant",
          status: d.ok ? "pass" : "fail",
          detail: `spatial_ref_sys anon ${d.m.spatial_ref_sys_anon_privs_after_opt_in}; new postgres table anon ${d.m.new_postgres_table_anon_privs_after_opt_in}`,
          measurements: d.m,
        });
      });
    } catch (e) {
      out.push({ id: ID, title: this.title, status: "fail", detail: `threw: ${(e as Error).message}` });
    }
    return out;
  },
};

export default mod;
