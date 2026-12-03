/**
 * Shared probes for extension-acl: what `spatial_ref_sys` looks like in the
 * catalog and what anon (and authenticated) can do to it over the two Data API
 * write paths, PostgREST and pg_graphql.
 *
 * The rows use SRIDs 990367 to 990376. PostGIS's own check constraint accepts
 * 1 to 998999; the EPSG range is below 100000, so these never collide with an
 * authority row. Four are INSERTed by the probes (990367 to 990370). Six are
 * seeded as supabase_admin before the probes and are the targets of every PATCH
 * and DELETE, so those requests are meaningful when the INSERT before them was
 * refused (a refused INSERT leaves nothing to update, and a 0-row UPDATE would
 * pass a trigger or a policy without exercising it). Every probe deletes all of
 * them as supabase_admin and reports how many were left.
 *
 * One request touches an authority row (SRID 4326): a PATCH that sets
 * `auth_name` to the value it already holds, so the row is written and its
 * content does not change. It is the only way to separate "UPDATE is granted"
 * from "UPDATE works on a row the extension shipped", and it is read back.
 */
import { gqlFieldExists } from "./acl";
import type { Rig, Sess } from "./rig";

export const SRID = {
  rest: 990367,
  restAuth: 990368,
  gqlSql: 990369,
  gqlHttp: 990370,
  seedRestPatch: 990371,
  seedRestDelete: 990372,
  seedAuthDelete: 990373,
  seedGqlUpdate: 990374,
  seedGqlDelete: 990375,
  seedGqlHttpDelete: 990376,
} as const;
export const OWN_SRIDS = Object.values(SRID);
export const AUTHORITY_SRID = 4326;

const rowBody = (srid: number) => ({ srid, auth_name: "lab367", auth_srid: 1, srtext: "x", proj4text: "x" });

const gIns = (srid: number) =>
  `mutation { insertIntospatial_ref_sysCollection(objects: [{srid: ${srid}, auth_name: "lab367", auth_srid: 1, srtext: "x", proj4text: "x"}]) { affectedCount } }`;
const gUpd = (srid: number) =>
  `mutation { updatespatial_ref_sysCollection(set: {auth_name: "lab367b"}, filter: {srid: {eq: ${srid}}}) { affectedCount } }`;
const gDel = (srid: number) => `mutation { deleteFromspatial_ref_sysCollection(filter: {srid: {eq: ${srid}}}) { affectedCount } }`;
const gSel = (srid: number) => `{ spatial_ref_sysCollection(filter: {srid: {eq: ${srid}}}) { edges { node { srid } } } }`;

/** Catalog rows for the three PostGIS relations that the advisor findings name. */
export const REL_SQL = `select c.relnamespace::regnamespace::text as schema, c.relname, c.relkind::text as kind,
    c.relowner::regrole::text as owner, c.relacl::text as acl, c.relrowsecurity as rls
  from pg_class c
  where c.relname in ('spatial_ref_sys', 'geometry_columns', 'geography_columns')
    and c.relnamespace <> 'pg_catalog'::regnamespace
  order by 1, 2`;

/** has_table_privilege for the four Data API roles on one table, as flat cells. */
export async function rolePrivs(s: Sess, qualified: string, prefix: string): Promise<Record<string, string>> {
  const m: Record<string, string> = {};
  for (const role of ["anon", "authenticated", "service_role"]) {
    const r = await s.q(
      `select has_table_privilege($1, $2::regclass, 'select') as sel, has_table_privilege($1, $2::regclass, 'insert') as ins,
              has_table_privilege($1, $2::regclass, 'update') as upd, has_table_privilege($1, $2::regclass, 'delete') as del,
              has_table_privilege($1, $2::regclass, 'truncate') as trunc`,
      [role, qualified],
    );
    const row = r.rows[0] ?? {};
    m[`${prefix}${role}_select_insert_update_delete_truncate`] = ["sel", "ins", "upd", "del", "trunc"].map((k) => (row[k] ? "t" : "f")).join("/");
  }
  return m;
}

/** Delete this module's rows as supabase_admin; returns how many of them are still there afterwards. */
export async function cleanup(rig: Rig, qualified: string): Promise<number> {
  return rig.as("supabase_admin", async (s) => {
    await s.q(`delete from ${qualified} where srid in (${OWN_SRIDS.join(",")})`);
    const left = await s.q(`select count(*)::int as n from ${qualified} where srid in (${OWN_SRIDS.join(",")})`);
    return Number(left.rows[0]?.n ?? -1);
  });
}

export interface WriteProbeOpts {
  /** Schema the table is in; used for the cleanup statement. */
  schema: "public" | "extensions";
  /** PostgREST profile header value for the table's schema; omit for the default (first exposed) schema. */
  profile?: string;
}

/**
 * Write the table as anon and authenticated over PostgREST and pg_graphql, read the
 * result back, and clean up. Keys are prefixed with `prefix`. The caller waits for
 * PostgREST's schema cache first when the table has just been created or moved.
 */
export async function writeProbes(rig: Rig, prefix: string, o: WriteProbeOpts): Promise<Record<string, string>> {
  const m: Record<string, string> = {};
  const qualified = `${o.schema}.spatial_ref_sys`;
  const rd: Record<string, string> = o.profile ? { "Accept-Profile": o.profile } : {};
  const wr: Record<string, string> = o.profile ? { "Content-Profile": o.profile, Prefer: "return=representation" } : { Prefer: "return=representation" };

  // Seed the rows that PATCH and DELETE will target, as supabase_admin (a superuser: no ACL, RLS or trigger on the table stops it).
  const seeds = [SRID.seedRestPatch, SRID.seedRestDelete, SRID.seedAuthDelete, SRID.seedGqlUpdate, SRID.seedGqlDelete, SRID.seedGqlHttpDelete];
  const seeded = await rig.as("supabase_admin", (s) =>
    s.q(`insert into ${qualified} (srid, auth_name, auth_srid, srtext, proj4text) select n, 'lab367', 1, 'x', 'x' from unnest(array[${seeds.join(",")}]) as n`),
  );
  m[`${prefix}seed_rows_inserted_as_supabase_admin`] = seeded.ok ? `${seeds.length}` : `ERR ${seeded.code}: ${seeded.err}`;

  // ---- PostgREST, anon ----
  m[`${prefix}rest_anon_get`] = (await rig.http("GET", "/spatial_ref_sys?select=srid&limit=1", { role: "anon", headers: rd })).cell;
  m[`${prefix}rest_anon_post`] = (await rig.http("POST", "/spatial_ref_sys", { role: "anon", headers: wr, body: rowBody(SRID.rest) })).cell;
  m[`${prefix}rest_anon_patch_seeded_row`] = (
    await rig.http("PATCH", `/spatial_ref_sys?srid=eq.${SRID.seedRestPatch}`, { role: "anon", headers: wr, body: { auth_name: "lab367b" } })
  ).cell;
  const before = await rig.http("GET", `/spatial_ref_sys?select=auth_name&srid=eq.${AUTHORITY_SRID}`, { role: "anon", headers: rd });
  const patchAuth = await rig.http("PATCH", `/spatial_ref_sys?srid=eq.${AUTHORITY_SRID}`, {
    role: "anon",
    headers: wr,
    body: { auth_name: "EPSG" },
  });
  const after = await rig.http("GET", `/spatial_ref_sys?select=auth_name&srid=eq.${AUTHORITY_SRID}`, { role: "anon", headers: rd });
  m[`${prefix}rest_anon_patch_authority_row_4326_same_value`] = patchAuth.cell;
  m[`${prefix}authority_row_4326_auth_name_before_after`] = `${before.text.slice(0, 40)} -> ${after.text.slice(0, 40)}`;
  m[`${prefix}rest_anon_delete_seeded_row`] = (
    await rig.http("DELETE", `/spatial_ref_sys?srid=eq.${SRID.seedRestDelete}`, { role: "anon", headers: wr })
  ).cell;

  // ---- PostgREST, authenticated ----
  m[`${prefix}rest_authenticated_post`] = (
    await rig.http("POST", "/spatial_ref_sys", { role: "authenticated", headers: wr, body: rowBody(SRID.restAuth) })
  ).cell;
  m[`${prefix}rest_authenticated_delete_seeded_row`] = (
    await rig.http("DELETE", `/spatial_ref_sys?srid=eq.${SRID.seedAuthDelete}`, { role: "authenticated", headers: wr })
  ).cell;

  // ---- pg_graphql through SQL: set role anon; select graphql.resolve(...) ----
  const sel = await rig.gqlSql("anon", gSel(SRID.gqlSql));
  m[`${prefix}gql_sql_anon_collection_field_resolves`] = gqlFieldExists(sel.raw) ? "yes" : `no (${sel.cell})`;
  m[`${prefix}gql_sql_anon_insert`] = (await rig.gqlSql("anon", gIns(SRID.gqlSql))).cell;
  m[`${prefix}gql_sql_anon_read_back_inserted_row`] = (await rig.gqlSql("anon", gSel(SRID.gqlSql))).cell;
  m[`${prefix}gql_sql_anon_update_seeded_row`] = (await rig.gqlSql("anon", gUpd(SRID.seedGqlUpdate))).cell;
  m[`${prefix}gql_sql_anon_delete_seeded_row`] = (await rig.gqlSql("anon", gDel(SRID.seedGqlDelete))).cell;

  // ---- pg_graphql through the Data API: POST /rpc/graphql on the graphql_public profile ----
  m[`${prefix}gql_http_anon_insert`] = (await rig.gqlHttp("anon", gIns(SRID.gqlHttp))).cell;
  m[`${prefix}gql_http_anon_delete_seeded_row`] = (await rig.gqlHttp("anon", gDel(SRID.seedGqlHttpDelete))).cell;

  m[`${prefix}own_rows_left_after_cleanup`] = String(await cleanup(rig, qualified));
  return m;
}

/** True when a measurement cell records a write that took effect (a 2xx status or a positive affectedCount). */
export function wrote(cell: string | undefined): boolean {
  if (!cell) return false;
  if (/affectedCount=/.test(cell)) return /affectedCount=[1-9]/.test(cell);
  return /^2\d\d\b/.test(cell) && !/rows=0\b/.test(cell) && !/\berror:/.test(cell);
}

/** The eleven write requests of writeProbes; a cell that passes `wrote` means that request took effect. */
export const WRITE_KEYS = [
  "rest_anon_post",
  "rest_anon_patch_seeded_row",
  "rest_anon_patch_authority_row_4326_same_value",
  "rest_anon_delete_seeded_row",
  "rest_authenticated_post",
  "rest_authenticated_delete_seeded_row",
  "gql_sql_anon_insert",
  "gql_sql_anon_update_seeded_row",
  "gql_sql_anon_delete_seeded_row",
  "gql_http_anon_insert",
  "gql_http_anon_delete_seeded_row",
];
export const REST_KEYS = WRITE_KEYS.filter((k) => k.startsWith("rest_"));
export const GQL_KEYS = WRITE_KEYS.filter((k) => k.startsWith("gql_"));

/** How many of the keys took effect in a writeProbes result recorded under `prefix`. */
export function effective(m: Record<string, string>, prefix = "", keys: string[] = WRITE_KEYS): number {
  return keys.filter((k) => wrote(m[prefix + k])).length;
}
