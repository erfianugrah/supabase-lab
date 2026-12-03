/**
 * EA02 - can anon (and authenticated) write `public.spatial_ref_sys` through
 * the two Data API write paths, with PostGIS created in `public` by the
 * `postgres` role?
 *
 * Rig: supabase/postgres 17.11.0.018 and PostgREST v14.18 in local Docker, the
 * default exposure (`PGRST_DB_SCHEMAS=public,graphql_public`), JWTs signed with
 * a throwaway secret for the roles anon and authenticated. pg_graphql is
 * created as `postgres` first (the image does not ship it enabled).
 *
 *   EA02a  PostgREST POST / PATCH / DELETE as anon, one PATCH that rewrites an
 *          authority row (SRID 4326) with the value it already holds, the same
 *          POST / DELETE as authenticated; pg_graphql insert / update / delete
 *          through `set role anon; select graphql.resolve(...)` and through
 *          POST /rpc/graphql on the graphql_public profile
 *   EA02b  negative control in the same rig: a postgres-owned table with the
 *          anon grant revoked answers the same POST with 401 / 42501, so the
 *          2xx answers above are not an artefact of the rig
 *   EA02c  the table's own counters (pg_stat_user_tables) after the writes
 *
 * Every row the module writes (SRIDs 990367 to 990370) is deleted as
 * supabase_admin; the count of rows left is recorded.
 *
 * Not measured: the hosted gateway in front of PostgREST (the /rest/v1 and
 * /graphql/v1 URLs); the platform's own PostgREST configuration; rows written
 * with other column values; request logging on the platform.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { gqlFieldExists } from "../lib/acl";
import { AUTHORITY_SRID, WRITE_KEYS, wrote, writeProbes } from "../lib/probes";
import { DB_TAG, REST_TAG, outcome, skipReason, sleep, withRig } from "../lib/rig";

const ID = "EA02";

const mod: TestModule = {
  id: ID,
  title: "anon write paths to public.spatial_ref_sys: PostgREST and pg_graphql",
  where: "local",
  requires: [],
  destructive: true,
  async run(_ctx: Ctx): Promise<TestResult[]> {
    const why = await skipReason();
    if (why) return [{ id: ID, title: this.title, status: "skip", detail: why }];
    const out: TestResult[] = [];
    try {
      await withRig({ rest: true }, async (rig) => {
        const setup: Record<string, string> = { db_image_tag: DB_TAG, postgrest_tag: REST_TAG };
        Object.assign(setup, await rig.facts());
        setup.pg_graphql_version = await rig.installGraphql();
        await rig.as("postgres", async (s) => {
          setup.create_postgis_schema_public = outcome(await s.q("create extension postgis schema public"));
          setup.create_control_table = outcome(await s.q("create table public.ea02_locked (id int primary key)"));
          setup.revoke_control_from_anon = outcome(await s.q("revoke all on table public.ea02_locked from anon, authenticated, public"));
        });
        // PostgREST reloads its schema cache after DDL, asynchronously.
        const seen = await rig.httpUntil(
          () => rig.http("GET", "/spatial_ref_sys?select=srid&limit=1", { role: "anon" }),
          (r) => r.status !== 404,
        );
        setup.postgrest_sees_spatial_ref_sys_after = `${seen.cell}`;
        const seenC = await rig.httpUntil(
          () => rig.http("POST", "/ea02_locked", { role: "anon", body: { id: 1 } }),
          (r) => r.status !== 404,
        );
        setup.postgrest_sees_control_table_after = `${seenC.cell}`;
        // The pg_graphql schema is rebuilt on DDL; resolve the field once to confirm it exists before the probes.
        const field = await rig.gqlSql("anon", `{ spatial_ref_sysCollection(first: 1) { edges { node { srid } } } }`);
        setup.gql_field_spatial_ref_sysCollection_resolves_as_anon = gqlFieldExists(field.raw) ? "yes" : `no (${field.cell})`;

        const stat = async (waitMs: number) => {
          await sleep(waitMs);
          return rig.as("supabase_admin", async (s) => {
            const r = await s.q("select n_tup_ins, n_tup_upd, n_tup_del from pg_stat_user_tables where relid = 'public.spatial_ref_sys'::regclass");
            const row = r.rows[0] ?? {};
            return { ins: Number(row.n_tup_ins), upd: Number(row.n_tup_upd), del: Number(row.n_tup_del) };
          });
        };
        const before = await stat(3000);

        // ---- EA02a ----
        const m = await writeProbes(rig, "", { schema: "public" });
        const keys = WRITE_KEYS;
        const worked = keys.filter((k) => wrote(m[k]));
        const unchanged = (m.authority_row_4326_auth_name_before_after ?? "").split(" -> ").every((x, _i, a) => x === a[0]);
        out.push({
          id: "EA02a",
          title: "EA02a: anon and authenticated write public.spatial_ref_sys over PostgREST and pg_graphql",
          status: worked.length === keys.length && unchanged && m.own_rows_left_after_cleanup === "0" ? "pass" : "fail",
          detail: `${worked.length} of ${keys.length} write requests took effect; authority row ${AUTHORITY_SRID} unchanged: ${unchanged}; rows left ${m.own_rows_left_after_cleanup}`,
          measurements: { ...setup, ...m, write_requests_that_took_effect: `${worked.length} of ${keys.length}` },
        });

        // ---- EA02b ----
        const lockedPost = await rig.http("POST", "/ea02_locked", { role: "anon", body: { id: 2 } });
        const lockedGet = await rig.http("GET", "/ea02_locked?select=id&limit=1", { role: "anon" });
        out.push({
          id: "EA02b",
          title: "EA02b: control, a postgres-owned table with the anon grant revoked answers the same POST with 42501",
          status: lockedPost.status >= 400 && lockedPost.shape.code === "42501" ? "pass" : "fail",
          detail: `POST ${lockedPost.cell}`,
          measurements: { rest_anon_post_locked_table: lockedPost.cell, rest_anon_get_locked_table: lockedGet.cell },
        });

        // ---- EA02c ----
        // Counters of a backend that has gone idle are flushed late, so read twice: 3 s and 15 s after the writes.
        const at3 = await stat(3000);
        const at15 = await stat(12_000);
        const d3 = { ins: at3.ins - before.ins, upd: at3.upd - before.upd, del: at3.del - before.del };
        const d15 = { ins: at15.ins - before.ins, upd: at15.upd - before.upd, del: at15.del - before.del };
        out.push({
          id: "EA02c",
          title: "EA02c: pg_stat_user_tables counters on spatial_ref_sys after the writes of EA02a, read at 3 s and 15 s",
          status: d15.ins === 10 && d15.upd === 3 && d15.del === 10 ? "pass" : "fail",
          detail: `at 3 s +${d3.ins}/+${d3.upd}/+${d3.del}, at 15 s +${d15.ins}/+${d15.upd}/+${d15.del} (ins/upd/del); issued 10/3/10`,
          measurements: {
            n_tup_ins_upd_del_before: `${before.ins}/${before.upd}/${before.del}`,
            n_tup_ins_upd_del_delta_at_3s: `${d3.ins}/${d3.upd}/${d3.del}`,
            n_tup_ins_upd_del_delta_at_15s: `${d15.ins}/${d15.upd}/${d15.del}`,
            writes_issued_insert_update_delete: "10/3/10: inserts are four API requests (REST anon, REST authenticated, GraphQL SQL, GraphQL HTTP) and six seed rows as supabase_admin; updates are REST seeded row, REST row 4326, GraphQL seeded row; deletes are four API requests (REST anon, REST authenticated, GraphQL SQL, GraphQL HTTP) and six cleanup rows as supabase_admin",
          },
        });
      });
    } catch (e) {
      out.push({ id: ID, title: this.title, status: "fail", detail: `threw: ${(e as Error).message}` });
    }
    return out;
  },
};

export default mod;
