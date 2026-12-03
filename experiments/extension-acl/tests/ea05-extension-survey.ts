/**
 * EA05 - which other extensions in the image create relations that anon can
 * write when the extension is created in `public`.
 *
 * Every extension in `pg_available_extensions` of supabase/postgres 17.11.0.018
 * (except the ones the image already has installed) is created, one at a time,
 * as the `postgres` role with `create extension "<name>" schema public cascade`.
 * For each one that installs, every table, partitioned table, view,
 * materialized view and foreign table that belongs to it (or to an extension
 * its CASCADE pulled in) is read from pg_depend (deptype 'e') with: schema, owner,
 * RLS flag, and has_table_privilege for anon on SELECT / INSERT / UPDATE /
 * DELETE, plus anon's USAGE on the relation's schema. Then every extension the
 * step added is dropped (CASCADE) and the baseline is checked again before the
 * next one.
 *
 * "Anon-writable" here is a catalog reading: the relation is a table (relkind r
 * or p), RLS is off, and anon holds INSERT, UPDATE or DELETE. Whether the Data
 * API reaches it is a second question: PostgREST needs the schema in its exposed
 * list (public by default), pg_graphql needs USAGE on the schema (EA02, EA04).
 * This module reads the catalog only and sends no request.
 *
 * Some extensions will not install as `postgres` in this rig (not preloaded,
 * fixed-schema, missing a library); each failure is recorded with its SQLSTATE
 * and first message line, and is not retried.
 *
 * Not measured: an extension version other than the default; extensions the
 * hosted platform offers that this image does not carry; behaviour on a hosted
 * project (EA06); relations an extension creates later (at first use, from a
 * background worker, or on update).
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { skipReason, withRig, type Sess } from "../lib/rig";

const ID = "EA05";

const MEMBERS_SQL = `select e.extname, c.relnamespace::regnamespace::text as schema, c.relname, c.relkind::text as kind,
    c.relowner::regrole::text as owner, c.relrowsecurity as rls,
    has_table_privilege('anon', c.oid, 'select') as sel, has_table_privilege('anon', c.oid, 'insert') as ins,
    has_table_privilege('anon', c.oid, 'update') as upd, has_table_privilege('anon', c.oid, 'delete') as del,
    has_schema_privilege('anon', c.relnamespace, 'usage') as schema_usage
  from pg_depend d
  join pg_extension e on e.oid = d.refobjid
  join pg_class c on c.oid = d.objid
  where d.refclassid = 'pg_extension'::regclass and d.classid = 'pg_class'::regclass and d.deptype = 'e'
    and c.relkind in ('r', 'p', 'v', 'm', 'f') and e.extname = any($1::text[])
  order by e.extname, 2, 3`;

interface Member {
  extname: string;
  schema: string;
  relname: string;
  kind: string;
  owner: string;
  rls: boolean;
  sel: boolean;
  ins: boolean;
  upd: boolean;
  del: boolean;
  schema_usage: boolean;
}

const KIND: Record<string, string> = { r: "table", p: "partitioned table", v: "view", m: "materialized view", f: "foreign table" };
const privs = (m: Member) => `${m.sel ? "r" : "-"}${m.ins ? "a" : "-"}${m.upd ? "w" : "-"}${m.del ? "d" : "-"}`;
const isWritableTable = (m: Member) => (m.kind === "r" || m.kind === "p") && !m.rls && (m.ins || m.upd || m.del);

async function installed(s: Sess): Promise<string[]> {
  return (await s.q("select extname from pg_extension order by 1")).rows.map((r) => String(r.extname));
}

const mod: TestModule = {
  id: ID,
  title: "Survey: relations anon can write after each image extension is created in public",
  where: "local",
  requires: [],
  destructive: true,
  async run(_ctx: Ctx): Promise<TestResult[]> {
    const why = await skipReason();
    if (why) return [{ id: ID, title: this.title, status: "skip", detail: why }];
    try {
      return await withRig({ rest: true, txEnd: "rollback" }, async (rig) => {
        const gqlVersion = await rig.installGraphql();
        const s = await rig.session("postgres");
        try {
          await s.q("set statement_timeout = '90s'");
          await s.q("set lock_timeout = '15s'");
          const baseline = await installed(s);
          const avail = (await s.q("select name, default_version from pg_available_extensions order by 1")).rows.map((r) => ({ name: String(r.name), version: String(r.default_version) }));
          const todo = avail.filter((a) => !baseline.includes(a.name));
          const baseRel = Number((await s.q("select count(*)::int as n from pg_class where relnamespace = 'public'::regnamespace and relkind in ('r','p','v','m','f')")).rows[0]?.n);

          const failed: string[] = [];
          const byExt: { name: string; version: string; added: string[]; members: Member[] }[] = [];
          const dirty: string[] = [];
          for (const a of todo) {
            const t = await s.q(`create extension "${a.name}" schema public cascade`);
            if (!t.ok) {
              failed.push(`${a.name} [${t.code}] ${(t.err ?? "").split("\n")[0]?.slice(0, 110)}`);
              // a failed statement leaves nothing behind, but make sure of that below
            } else {
              const now = await installed(s);
              const added = now.filter((n) => !baseline.includes(n));
              const mem = await s.q(MEMBERS_SQL, [added]);
              byExt.push({ name: a.name, version: a.version, added, members: mem.rows as unknown as Member[] });
            }
            // return to baseline: drop whatever this step installed
            for (const n of (await installed(s)).filter((x) => !baseline.includes(x))) {
              const d = await s.q(`drop extension if exists "${n}" cascade`);
              if (!d.ok) dirty.push(`${a.name}: drop ${n} [${d.code}] ${(d.err ?? "").slice(0, 80)}`);
            }
            const rel = Number((await s.q("select count(*)::int as n from pg_class where relnamespace = 'public'::regnamespace and relkind in ('r','p','v','m','f')")).rows[0]?.n);
            if (rel !== baseRel) dirty.push(`${a.name}: ${rel - baseRel} relations left in public after cleanup`);
          }

          const withMembers = byExt.filter((e) => e.members.length > 0);
          // A CASCADE step reports the relations of the extensions it pulled in too; attribute each relation to the
          // extension that owns it (m.extname) and count it once.
          const unique = new Map<string, Member>();
          for (const e of byExt) for (const m of e.members) unique.set(`${m.extname}|${m.schema}.${m.relname}`, m);
          const members = [...unique.values()];
          const writable = members.filter(isWritableTable).map((m) => ({ ext: m.extname, m }));
          const writablePublic = writable.filter((w) => w.m.schema === "public");
          const writableOther = writable.filter((w) => w.m.schema !== "public" && w.m.schema_usage);
          const writableNoUsage = writable.filter((w) => w.m.schema !== "public" && !w.m.schema_usage);

          const meas: Record<string, string | number> = {
            image_extensions_available: avail.length,
            already_installed_in_image: baseline.join(", "),
            attempted_create_extension_schema_public_cascade: todo.length,
            created_ok: byExt.length,
            create_failed: failed.length,
            created_ok_with_member_relations: withMembers.length,
            created_ok_without_member_relations: byExt.length - withMembers.length,
            distinct_relations_owned_by_an_extension: members.length,
            extensions_owning_at_least_one_relation: [...new Set(members.map((m) => m.extname))].length,
            tables_with_rls_off_and_anon_insert_update_or_delete: writable.length,
            of_which_in_schema_public: writablePublic.length,
            of_which_in_other_schema_where_anon_has_usage: writableOther.length,
            of_which_in_other_schema_where_anon_has_no_usage: writableNoUsage.length,
            extensions_with_a_table_anon_can_write_in_public: [...new Set(writablePublic.map((w) => w.ext))].join(", ") || "(none)",
            tables_anon_can_write_in_public: writablePublic.map((w) => `${w.ext}: ${w.m.schema}.${w.m.relname} (owner ${w.m.owner}, anon ${privs(w.m)})`).join("; ") || "(none)",
            tables_anon_can_write_in_other_schema_with_usage: writableOther.map((w) => `${w.ext}: ${w.m.schema}.${w.m.relname} (owner ${w.m.owner}, anon ${privs(w.m)})`).join("; ") || "(none)",
            owners_of_anon_writable_tables: [...new Set(writable.map((w) => w.m.owner))].join(", ") || "(none)",
            views_in_public_with_anon_select: members.filter((m) => m.schema === "public" && (m.kind === "v" || m.kind === "m") && m.sel).length,
            cleanup_problems: dirty.length ? dirty.join(" | ").slice(0, 400) : "(none)",
            failed_extensions: failed.length ? failed.map((f) => f.split(" ")[0]).join(", ") : "(none)",
          };
          for (const e of withMembers) {
            const w = e.members.filter(isWritableTable).length;
            meas[`ext_${e.name}`] = `${e.version}; installs ${e.added.join("+")}; ${e.members.length} relations, ${w} anon-writable table(s)`;
          }

          // ---- EA05b: Data API reach of the anon-writable tables, one extension at a time ----
          const gqlProbe = async (q: string): Promise<string> => {
            await s.q("set role anon");
            const t = await s.q("select graphql.resolve($1)::text as r", [q]);
            await s.q("reset role");
            if (!t.ok) return `ERR ${t.code}: ${(t.err ?? "").slice(0, 80)}`;
            const raw = JSON.parse(String(t.rows[0]?.r)) as { errors?: { message?: string }[] };
            return raw.errors?.length ? `error: ${raw.errors[0]?.message}` : "resolves";
          };
          const reach: Record<string, string> = { pg_graphql_version: gqlVersion, postgrest_tx_end: "rollback (every PostgREST request below is rolled back after it runs)" };
          for (const ext of [...new Set(writable.map((w) => w.ext))]) {
            const cr = await s.q(`create extension "${ext}" schema public cascade`);
            if (!cr.ok) {
              reach[`${ext}_create`] = `ERR ${cr.code}: ${cr.err}`;
              continue;
            }
            for (const w of writable.filter((x) => x.ext === ext)) {
              const m = w.m;
              const key = `${m.schema}.${m.relname}`;
              const inPublic = m.schema === "public";
              if (inPublic) await rig.httpUntil(() => rig.http("GET", `/${m.relname}?limit=1`, { role: "anon" }), (r) => r.status !== 404, 15_000);
              const read: Record<string, string> = inPublic ? {} : { "Accept-Profile": m.schema };
              const write: Record<string, string> = inPublic ? { Prefer: "return=minimal" } : { "Content-Profile": m.schema, Prefer: "return=minimal" };
              reach[`${key}_rest_anon_get`] = (await rig.http("GET", `/${m.relname}?limit=1`, { role: "anon", headers: read })).cell;
              reach[`${key}_rest_anon_post_empty_object`] = (await rig.http("POST", `/${m.relname}`, { role: "anon", headers: write, body: {} })).cell;
              reach[`${key}_graphql_collection_field`] = await gqlProbe(`{ ${m.relname}Collection(first: 1) { edges { cursor } } }`);
              reach[`${key}_graphql_insert_field_with_no_objects`] = await gqlProbe(`mutation { insertInto${m.relname}Collection(objects: []) { affectedCount } }`);
            }
            for (const n of (await installed(s)).filter((x) => !baseline.includes(x))) await s.q(`drop extension if exists "${n}" cascade`);
          }

          const lines: string[] = ["extension | schema.relation | kind | owner | rls | anon(select,insert,update,delete) | anon USAGE on schema"];
          for (const m of members) lines.push(`${m.extname} | ${m.schema}.${m.relname} | ${KIND[m.kind] ?? m.kind} | ${m.owner} | ${m.rls ? "on" : "off"} | ${privs(m)} | ${m.schema_usage}`);
          lines.push("", "create extension failures (sqlstate, first line):", ...failed);
          if (dirty.length) lines.push("", "cleanup problems:", ...dirty);

          return [
            {
              id: "EA05b",
              title: "EA05b: Data API reach of the anon-writable tables (PostgREST with rollback, pg_graphql field probes)",
              status: "info" as const,
              detail: `${writable.length} tables probed over REST and GraphQL`,
              measurements: reach,
            },
            {
              id: ID,
              title: this.title,
              status: "info" as const,
              detail: `${byExt.length} of ${todo.length} extensions created; ${writable.length} anon-writable tables (${writablePublic.length} in public) from ${[...new Set(writable.map((w) => w.ext))].length} extension(s)`,
              measurements: meas,
              evidence: lines.join("\n"),
            },
          ];
        } finally {
          await s.end();
        }
      });
    } catch (e) {
      return [{ id: ID, title: this.title, status: "fail", detail: `threw: ${(e as Error).message}` }];
    }
  },
};

export default mod;
