/**
 * EA07 - what the Supabase advisor's lint SQL (splinter) says about PostGIS's
 * objects in each of the three states, run locally against the rig.
 *
 * Why: the lab records (security-lockdown S22d, 2026-09) that the security
 * advisor did not name objects of a pg_tle-installed extension, and the
 * public Supabase docs and an open upstream issue say it does flag
 * `public.spatial_ref_sys`. Both can hold if the lints differ in whether they
 * skip extension members; this module reads each lint's result on a table the
 * extension owns.
 *
 * Source: a local copy of splinter.sql (github.com/supabase/splinter,
 * Apache-2.0), named by EXTENSION_ACL_SPLINTER_SQL; the module never fetches
 * it. Read the file before pointing the variable at it: it must be the lint
 * set only (the copy used on 2026-12-03 holds `set local`, one DO block that
 * calls `set_config(..., true)`, and SELECTs). It is run as supabase_admin over
 * the simple-query protocol with `pgrst.db_schemas` set to the default
 * exposure (`public, graphql_public`), which the 0013 lint reads. A local run
 * of the lint SQL is not the hosted advisor: the hosted endpoint's session
 * settings and splinter version are not measured here.
 *
 *   state 1  postgis in public (as created by postgres), plus a postgres-owned
 *            table in public with RLS off as the positive control
 *   state 2  postgis dropped and re-created in schema extensions
 *   state 3  postgis relocated to extensions by the support route (anon keeps
 *            the write grant, EA04b)
 *
 * Self-skips when the variable is unset or the file is missing.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { outcome, skipReason, withRig, type Sess } from "../lib/rig";

const ID = "EA07";
const PG_RELS = ["spatial_ref_sys", "geometry_columns", "geography_columns", "st_estimatedextent", "ea07_control"];

function splinterSql(): { sql: string; sha256: string; provenance: string } | string {
  const f = process.env.EXTENSION_ACL_SPLINTER_SQL ?? "";
  if (!f) return "EXTENSION_ACL_SPLINTER_SQL is not set (path to a reviewed local copy of splinter.sql)";
  if (!existsSync(f)) return `no file at EXTENSION_ACL_SPLINTER_SQL (${f})`;
  const sql = readFileSync(f, "utf8");
  const provenance = sql.split("\n").find((l) => l.startsWith("--"))?.slice(0, 120) ?? "(no header comment)";
  return { sql, sha256: createHash("sha256").update(sql).digest("hex"), provenance };
}

interface Lint {
  name: string;
  level: string;
  detail: string;
  metadata: Record<string, unknown>;
}

async function runLints(s: Sess, sql: string): Promise<{ all: Lint[]; err?: string }> {
  await s.q("select set_config('pgrst.db_schemas', 'public, graphql_public', false)");
  const t = await s.q(sql);
  if (!t.ok) return { all: [], err: `${t.code}: ${t.err}` };
  return { all: t.rows.map((r) => ({ name: String(r.name), level: String(r.level), detail: String(r.detail), metadata: (r.metadata ?? {}) as Record<string, unknown> })) };
}

const about = (l: Lint) => PG_RELS.includes(String(l.metadata.name ?? "")) || /spatial_ref_sys|postgis|ea07_control/.test(l.detail);

function cells(prefix: string, r: { all: Lint[]; err?: string }): Record<string, string> {
  const m: Record<string, string> = {};
  if (r.err) {
    m[`${prefix}splinter_run`] = `ERR ${r.err}`;
    return m;
  }
  m[`${prefix}lints_returned`] = String(r.all.length);
  m[`${prefix}lint_names_returned`] = [...new Set(r.all.map((l) => l.name))].sort().join(", ") || "(none)";
  const mine = r.all.filter(about);
  m[`${prefix}lints_naming_postgis_objects_or_the_control`] = mine.length ? mine.map((l) => `${l.name} [${l.level}] ${l.detail.replace(/\s+/g, " ").slice(0, 110)}`).join(" || ") : "(none)";
  m[`${prefix}lint_names_naming_postgis_objects`] = [...new Set(mine.filter((l) => !/ea07_control/.test(l.detail)).map((l) => l.name))].sort().join(", ") || "(none)";
  m[`${prefix}lint_names_naming_the_control_table`] = [...new Set(mine.filter((l) => /ea07_control/.test(l.detail)).map((l) => l.name))].sort().join(", ") || "(none)";
  return m;
}

const mod: TestModule = {
  id: ID,
  title: "Advisor lint SQL (splinter) on PostGIS's objects: public, extensions, relocated",
  where: "local",
  requires: [],
  destructive: true,
  async run(_ctx: Ctx): Promise<TestResult[]> {
    const why = await skipReason();
    if (why) return [{ id: ID, title: this.title, status: "skip", detail: why }];
    const sp = splinterSql();
    if (typeof sp === "string") return [{ id: ID, title: this.title, status: "skip", detail: `splinter.sql unavailable: ${sp}` }];
    try {
      return await withRig({}, async (rig) => {
        const out: TestResult[] = [];
        const meta: Record<string, string> = { splinter_sql_first_comment_line: sp.provenance, splinter_sql_sha256: sp.sha256, splinter_sql_bytes: String(sp.sql.length) };

        // ---- state 1: postgis in public + control ----
        const m1 = await rig.as("supabase_admin", async (s) => {
          const m: Record<string, string> = {};
          m.create_postgis_schema_public = outcome(await s.q("create extension postgis schema public"));
          m.create_control_table_rls_off = outcome(await s.q("create table public.ea07_control (id int primary key)"));
          Object.assign(m, cells("public_", await runLints(s, sp.sql)));
          return m;
        });
        // ---- state 2: drop and re-create in extensions (as postgres, like EA04a) ----
        await rig.as("postgres", async (s) => {
          await s.q("drop extension postgis cascade");
          m1.create_postgis_schema_extensions = outcome(await s.q("create extension postgis schema extensions"));
        });
        const m2 = await rig.as("supabase_admin", async (s) => cells("recreated_in_extensions_", await runLints(s, sp.sql)));
        // ---- state 3: relocated by the support route ----
        await rig.as("postgres", (s) => s.q("drop extension postgis cascade"));
        await rig.as("postgres", (s) => s.q("create extension postgis schema public"));
        const m3 = await rig.as("supabase_admin", async (s) => {
          const m: Record<string, string> = {};
          await s.q("begin");
          await s.q("update pg_extension set extrelocatable = true where extname = 'postgis'");
          m.relocate_set_schema = outcome(await s.q("alter extension postgis set schema extensions"));
          await s.q("alter extension postgis update");
          await s.q("update pg_extension set extrelocatable = false where extname = 'postgis'");
          m.relocate_commit = outcome(await s.q("commit"));
          m.anon_insert_privilege_on_extensions_spatial_ref_sys = String((await s.q("select has_table_privilege('anon', 'extensions.spatial_ref_sys'::regclass, 'insert') as v")).rows[0]?.v);
          Object.assign(m, cells("relocated_", await runLints(s, sp.sql)));
          return m;
        });

        const all = { ...meta, ...m1, ...m2, ...m3 };
        const flaggedPublic = (m1.public_lint_names_naming_postgis_objects ?? "").includes("rls_disabled_in_public");
        const controlFlagged = (m1.public_lint_names_naming_the_control_table ?? "").includes("rls_disabled_in_public");
        out.push({
          id: "EA07a",
          title: "EA07a: which lints name PostGIS's objects in each state (splinter run locally)",
          status: m1.public_splinter_run || m2.recreated_in_extensions_splinter_run || m3.relocated_splinter_run ? "fail" : "info",
          detail: `public: ${m1.public_lint_names_naming_postgis_objects}; extensions: ${m2.recreated_in_extensions_lint_names_naming_postgis_objects}; relocated: ${m3.relocated_lint_names_naming_postgis_objects}; 0013 on spatial_ref_sys in public: ${flaggedPublic}, on the control: ${controlFlagged}`,
          measurements: all,
        });
        return out;
      });
    } catch (e) {
      return [{ id: ID, title: this.title, status: "fail", detail: `threw: ${(e as Error).message}` }];
    }
  },
};

export default mod;
