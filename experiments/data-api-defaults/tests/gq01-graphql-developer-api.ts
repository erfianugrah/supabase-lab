/**
 * GQ01 - GraphQL as a developer API (lab plan docs/research/2026-12-15-lw16-test-plan.md, Batch 1).
 *
 * Claim: after `create extension pg_graphql` on a new project, a table with RLS
 * queried through /graphql/v1 as two signed-in users returns only each user's
 * rows; anon gets none; insert/update/delete obey the same policies; a table
 * with no grant is absent from the schema; collection paging (first/after) and
 * one nested relation work; REST and GraphQL return the same rows per user.
 * Plus: what introspection returns after enabling the extension, and the
 * opt-in.
 *
 * Prior art, not repeated: DD02 (2026-10-10, same project shape) measured the
 * absent / enabled / opt-in / explicit-false introspection states for anon;
 * governed-starter-kit K12 (2026-12-15) measured the RLS read half over a
 * revoked table. GQ01 adds mutations, paging, a nested relation, the
 * REST/GraphQL comparison with paging, role-dependent schema contents, and the
 * introspection read as a signed-in user.
 *
 * Self-provisioning, like DD01-DD06, but it deletes its own project in a
 * `finally` (the id "GQ01" sorts after DD99, so DD99 would run first). Run:
 *   PVLAB_DD_PREFIX=gq-lw16- make run ONLY=GQ01   (PVLAB_ORG_PRO and PVLAB_ORG_SLUGS set)
 *
 * Fixture (all in `public`, created as postgres through the Management API):
 *   gq_note     RLS owner = auth.uid(); anon SELECT only, authenticated all
 *   gq_comment  FK to gq_note; authenticated only (no anon grant)
 *   gq_nogrant  RLS on, every privilege revoked from anon and authenticated
 *   gq_nopk     no primary key; authenticated SELECT
 *   gq_default  no explicit grant or revoke: whatever the project default gives
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types.js";
import {
  brief,
  currentProject,
  dataApi,
  ensureProject,
  pollApi,
  skipWithoutPro,
  sql,
  teardownProject,
  type DdProject,
} from "../lib/project.js";

interface Gql {
  status: number;
  data: Record<string, any> | null;
  errors: string[];
  raw: string;
}

/** One GraphQL POST with an explicit apikey and optional user JWT. */
async function gql(p: DdProject, token: string | null, query: string): Promise<Gql> {
  const headers: Record<string, string> = { apikey: p.keys.publishable };
  if (token) headers.Authorization = `Bearer ${token}`;
  const r = await dataApi(p.host, "/graphql/v1", null, { method: "POST", body: { query }, headers });
  const j = (r.json ?? {}) as { data?: Record<string, any> | null; errors?: { message?: string }[] };
  return { status: r.status, data: j.data ?? null, errors: (j.errors ?? []).map((e) => e.message ?? ""), raw: r.body };
}

async function rest(p: DdProject, token: string | null, path: string, init: { method?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = { apikey: p.keys.publishable };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (init.method && init.method !== "GET") headers.Prefer = "return=representation";
  return dataApi(p.host, `/rest/v1/${path}`, null, { method: init.method, body: init.body, headers });
}

async function makeUser(p: DdProject, email: string, password: string): Promise<{ id: string; jwt: string }> {
  const c = await dataApi(p.host, "/auth/v1/admin/users", p.keys.service, {
    method: "POST",
    body: { email, password, email_confirm: true },
  });
  const id = (c.json as { id?: string } | undefined)?.id ?? "";
  if (c.status >= 300 || !id) throw new Error(`create user: HTTP ${c.status} ${c.body.slice(0, 120)}`);
  const s = await dataApi(p.host, "/auth/v1/token?grant_type=password", p.keys.publishable, {
    mode: "apikey",
    method: "POST",
    body: { email, password },
  });
  const jwt = (s.json as { access_token?: string } | undefined)?.access_token ?? "";
  if (s.status !== 200 || !jwt) throw new Error(`sign-in: HTTP ${s.status}`);
  return { id, jwt };
}

const ids = (g: Gql, field: string): string[] =>
  ((g.data?.[field]?.edges ?? []) as { node: { id: string } }[]).map((e) => e.node.id).sort();
const unknownField = (g: Gql, field: string) => g.errors.some((m) => m.includes(`Unknown field "${field}"`));
const typeNames = (g: Gql): string[] => ((g.data?.__schema?.types ?? []) as { name: string }[]).map((t) => t.name);
const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

const mod: TestModule = {
  id: "GQ01",
  title: "GraphQL as a developer API: RLS, mutations, absent tables, paging, relation, REST parity, introspection",
  where: "local",
  requires: ["pat", "org"],
  destructive: true,
  async run(ctx: Ctx): Promise<TestResult[]> {
    const skip = skipWithoutPro(ctx, "GQ01");
    if (skip) return skip;
    const R: TestResult[] = [];
    const add = (id: string, title: string, pass: boolean, detail: string, measurements: Record<string, string | number | boolean> = {}) =>
      R.push({ id, title: `${id}: ${title}`, status: pass ? "pass" : "fail", detail: brief(currentProject(), detail, 400), measurements: Object.fromEntries(Object.entries(measurements).map(([k, v]) => [k, typeof v === "boolean" ? String(v) : v])) });
    try {
      let p: DdProject;
      try {
        p = await ensureProject(ctx);
      } catch (e) {
        return [{ id: "GQ01", title: "GQ01", status: "fail", detail: `provision: ${e instanceof Error ? e.message : String(e)}` }];
      }
      const meta = await sql(ctx, p.ref, "select now()::text as now");
      const row0 = await sql(ctx, p.ref, "select count(*)::int as n from pg_extension where extname = 'pg_graphql'");

      // ---- GQ01a: default state, then enable ----
      const origC = await sql(ctx, p.ref, "select obj_description('public'::regnamespace) as c");
      const origComment = origC.rows?.[0]?.c == null ? null : String(origC.rows[0].c);
      const before = await gql(p, null, "{ __typename }");
      const create = await sql(ctx, p.ref, "create extension pg_graphql");
      const ver = await sql(ctx, p.ref, "select extversion from pg_extension where extname = 'pg_graphql'");
      const defAcl = await sql(
        ctx,
        p.ref,
        `select defaclobjtype::text as t, defaclacl::text as acl from pg_default_acl
         where defaclnamespace = 'public'::regnamespace and defaclrole = 'postgres'::regrole`,
      );
      const enabledSchema = await gql(p, null, "{ __schema { queryType { name } } }");
      const enabledTypename = await gql(p, null, "{ __typename }");
      add("GQ01a", "extension absent on a fresh project, then enabled", (row0.rows?.[0]?.n ?? 1) === 0 && create.status < 300, `before: ${before.status} ${before.errors[0] ?? "ok"}; create HTTP ${create.status}; version ${ver.rows?.[0]?.extversion}`, {
        project_created_probe_time: String(meta.rows?.[0]?.now ?? ""),
        pg_version: p.pgVersion,
        extversion: String(ver.rows?.[0]?.extversion ?? "absent"),
        before_enable_answer: `${before.status} ${before.errors[0] ?? "ok"}`,
        public_schema_comment_default: String(origComment),
        enabled_default_schema_answer_anon: `${enabledSchema.status} ${enabledSchema.errors[0] ?? "data"}`,
        enabled_default_typename_answer_anon: `${enabledTypename.status} ${enabledTypename.data?.__typename ?? enabledTypename.errors[0]}`,
        default_acl_public_postgres: JSON.stringify(defAcl.rows ?? []),
      });

      // ---- fixture ----
      const pw = `Gq${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}!1`;
      const alice = await makeUser(p, "gq-alice@example.com", pw);
      const bob = await makeUser(p, "gq-bob@example.com", pw);
      const setup = await sql(
        ctx,
        p.ref,
        `create table public.gq_note(id uuid primary key default gen_random_uuid(), owner uuid not null default auth.uid(), title text not null, n int not null default 0);
         create table public.gq_comment(id uuid primary key default gen_random_uuid(), note_id uuid not null references public.gq_note(id) on delete cascade, owner uuid not null default auth.uid(), body text not null);
         create table public.gq_nogrant(id uuid primary key default gen_random_uuid(), v text);
         create table public.gq_nopk(id uuid, v text);
         create table public.gq_default(id uuid primary key default gen_random_uuid(), v text);
         alter table public.gq_note enable row level security;
         alter table public.gq_comment enable row level security;
         alter table public.gq_nogrant enable row level security;
         alter table public.gq_nopk enable row level security;
         revoke all on public.gq_note, public.gq_comment, public.gq_nogrant, public.gq_nopk from anon, authenticated;
         grant select on public.gq_note to anon;
         grant select, insert, update, delete on public.gq_note, public.gq_comment to authenticated;
         grant select on public.gq_nopk to authenticated;
         create policy gq_note_own on public.gq_note for all to authenticated using (owner = (select auth.uid())) with check (owner = (select auth.uid()));
         create policy gq_comment_own on public.gq_comment for all to authenticated using (owner = (select auth.uid())) with check (owner = (select auth.uid()));
         create policy gq_nopk_all on public.gq_nopk for select to authenticated using (true);
         insert into public.gq_note(owner, title, n) select '${alice.id}', 'a-' || g, g from generate_series(1, 5) g;
         insert into public.gq_note(owner, title, n) select '${bob.id}', 'b-' || lpad(g::text, 2, '0'), g from generate_series(1, 35) g;`,
      );
      if (setup.status >= 300) throw new Error(`fixture: ${setup.error}`);
      const acl = await sql(
        ctx,
        p.ref,
        `select c.relname,
           has_table_privilege('anon', c.oid, 'select') as anon_select,
           has_table_privilege('authenticated', c.oid, 'select') as auth_select
         from pg_class c where c.relnamespace = 'public'::regnamespace and c.relname = 'gq_default'`,
      );
      const dflt = acl.rows?.[0] ?? {};
      const aliceIds = ((await sql(ctx, p.ref, `select id from public.gq_note where owner = '${alice.id}' order by id`)).rows ?? []).map((r) => String(r.id));
      const bobIds = ((await sql(ctx, p.ref, `select id from public.gq_note where owner = '${bob.id}' order by id`)).rows ?? []).map((r) => String(r.id));

      // wait for the schema to include the new collection
      const ready = await pollApi(
        async () => {
          const r = await dataApi(p.host, "/graphql/v1", null, {
            method: "POST",
            body: { query: "{ gq_noteCollection(first: 1) { edges { node { id } } } }" },
            headers: { apikey: p.keys.publishable, Authorization: `Bearer ${alice.jwt}` },
          });
          return r;
        },
        (r) => !!(r.json as { data?: { gq_noteCollection?: unknown } } | undefined)?.data?.gq_noteCollection,
        60_000,
      );
      add("GQ01b", "fixture served by /graphql/v1 after DDL", ready.ok, `gq_noteCollection served after ${ready.s}s`, {
        seconds_until_collection_served: ready.s,
        gq_default_anon_select: Boolean(dflt.anon_select),
        gq_default_authenticated_select: Boolean(dflt.auth_select),
      });

      // ---- GQ01c: RLS reads, anon none ----
      const Q = "{ gq_noteCollection(first: 100) { edges { node { id } } } }";
      const aliceR = await gql(p, alice.jwt, Q);
      const bobR = await gql(p, bob.jwt, "{ gq_noteCollection(first: 5) { edges { node { id } } } }");
      const anonR = await gql(p, null, Q); // publishable key only: role anon
      const anonRows = ids(anonR, "gq_noteCollection").length;
      add(
        "GQ01c",
        "two signed-in users see only their own rows; anon sees none",
        same(ids(aliceR, "gq_noteCollection"), aliceIds) && ids(bobR, "gq_noteCollection").every((x) => bobIds.includes(x)) && anonR.status === 200 && anonRows === 0 && !!anonR.data?.gq_noteCollection,
        `alice ${ids(aliceR, "gq_noteCollection").length} rows (own 5); bob ${ids(bobR, "gq_noteCollection").length} rows of own (first: 5); anon HTTP ${anonR.status}, ${anonRows} rows, errors [${anonR.errors.join("; ")}]`,
        {
          alice_rows: ids(aliceR, "gq_noteCollection").length,
          alice_expected_own: aliceIds.length,
          bob_first5_rows: ids(bobR, "gq_noteCollection").length,
          anon_status: anonR.status,
          anon_rows: anonRows,
          anon_collection_field_present: !!anonR.data?.gq_noteCollection,
        },
      );

      // ---- GQ01d: schema content per role (absent tables) ----
      const probeAbsent = async (label: string, token: string | null, field: string) => {
        const g = await gql(p, token, `{ ${field}(first: 1) { edges { node { id } } } }`);
        return { label, field, absent: unknownField(g, field), msg: g.errors[0] ?? `ok rows=${ids(g, field).length}`, status: g.status };
      };
      const checks = [
        await probeAbsent("authenticated", alice.jwt, "gq_nograntCollection"),
        await probeAbsent("anon", null, "gq_nograntCollection"),
        await probeAbsent("authenticated", alice.jwt, "gq_nopkCollection"),
        await probeAbsent("anon", null, "gq_commentCollection"),
        await probeAbsent("authenticated", alice.jwt, "gq_commentCollection"),
        await probeAbsent("anon", null, "gq_defaultCollection"),
        await probeAbsent("authenticated", alice.jwt, "gq_defaultCollection"),
      ];
      const byKey = Object.fromEntries(checks.map((c) => [`${c.label}_${c.field}`, c]));
      const absentOk =
        byKey["authenticated_gq_nograntCollection"]!.absent &&
        byKey["anon_gq_nograntCollection"]!.absent &&
        byKey["authenticated_gq_nopkCollection"]!.absent &&
        byKey["anon_gq_commentCollection"]!.absent &&
        !byKey["authenticated_gq_commentCollection"]!.absent;
      add("GQ01d", "tables without a grant (or a primary key) are absent for that role", absentOk, checks.map((c) => `${c.label}/${c.field}: ${c.absent ? "absent" : "present"} (${c.msg})`).join("; "), {
        ...Object.fromEntries(checks.map((c) => [`${c.label}_${c.field}`, c.absent ? "absent" : `present: ${c.msg}`])),
      });

      // ---- GQ01e: mutations under RLS ----
      const m: Record<string, string> = {};
      const ins = await gql(
        p,
        alice.jwt,
        `mutation { insertIntogq_noteCollection(objects: [{title: "a-new-1", n: 11}, {title: "a-new-2", n: 12}]) { affectedCount records { id owner title } } }`,
      );
      const insRecs = (ins.data?.insertIntogq_noteCollection?.records ?? []) as { id: string; owner: string }[];
      m.insert_own = `affected ${ins.data?.insertIntogq_noteCollection?.affectedCount ?? "-"}; owner defaulted to caller: ${insRecs.every((r) => r.owner === alice.id)}${ins.errors[0] ? "; err " + ins.errors[0] : ""}`;
      const spoof = await gql(p, alice.jwt, `mutation { insertIntogq_noteCollection(objects: [{title: "spoof", owner: "${bob.id}"}]) { affectedCount } }`);
      m.insert_other_owner_gql = spoof.errors[0] ?? `no error: ${spoof.raw.slice(0, 120)}`;
      const spoofRest = await rest(p, alice.jwt, "gq_note", { method: "POST", body: { title: "spoof", owner: bob.id } });
      m.insert_other_owner_rest = `HTTP ${spoofRest.status} ${spoofRest.body.slice(0, 160)}`;
      const bobRow = bobIds[0]!;
      const updOther = await gql(p, alice.jwt, `mutation { updategq_noteCollection(set: {n: 999}, filter: {id: {eq: "${bobRow}"}}, atMost: 1) { affectedCount } }`);
      const delOther = await gql(p, alice.jwt, `mutation { deleteFromgq_noteCollection(filter: {id: {eq: "${bobRow}"}}, atMost: 1) { affectedCount } }`);
      const bobAfter = await sql(ctx, p.ref, `select n from public.gq_note where id = '${bobRow}'`);
      m.update_other = `affected ${updOther.data?.updategq_noteCollection?.affectedCount ?? "-"}${updOther.errors[0] ? "; err " + updOther.errors[0] : ""}`;
      m.delete_other = `affected ${delOther.data?.deleteFromgq_noteCollection?.affectedCount ?? "-"}${delOther.errors[0] ? "; err " + delOther.errors[0] : ""}`;
      m.victim_row_after = `row present: ${(bobAfter.rows ?? []).length === 1}, n=${bobAfter.rows?.[0]?.n}`;
      const own = insRecs[0]?.id ?? "";
      const updOwn = await gql(p, alice.jwt, `mutation { updategq_noteCollection(set: {n: 77}, filter: {id: {eq: "${own}"}}, atMost: 1) { affectedCount records { n } } }`);
      m.update_own = `affected ${updOwn.data?.updategq_noteCollection?.affectedCount ?? "-"}, n=${updOwn.data?.updategq_noteCollection?.records?.[0]?.n}`;
      const many = await gql(p, alice.jwt, `mutation { updategq_noteCollection(set: {n: 5}, filter: {n: {gte: 11}}) { affectedCount } }`);
      m.update_two_rows_default_atMost = many.errors[0] ?? `no error, affected ${many.data?.updategq_noteCollection?.affectedCount}`;
      const delOwn = await gql(p, alice.jwt, `mutation { deleteFromgq_noteCollection(filter: {id: {eq: "${own}"}}, atMost: 1) { affectedCount } }`);
      m.delete_own = `affected ${delOwn.data?.deleteFromgq_noteCollection?.affectedCount ?? "-"}`;
      const anonIns = await gql(p, null, `mutation { insertIntogq_noteCollection(objects: [{title: "anon"}]) { affectedCount } }`);
      const anonDel = await gql(p, null, `mutation { deleteFromgq_noteCollection(filter: {n: {gte: 0}}, atMost: 100) { affectedCount } }`);
      m.anon_insert = anonIns.errors[0] ?? `no error: ${anonIns.raw.slice(0, 120)}`;
      m.anon_delete = anonDel.errors[0] ?? `no error: ${anonDel.raw.slice(0, 120)}`;
      const anonInsAbsent = unknownField(anonIns, "insertIntogq_noteCollection");
      const mutOk =
        ins.data?.insertIntogq_noteCollection?.affectedCount === 2 &&
        insRecs.every((r) => r.owner === alice.id) &&
        spoof.errors.length > 0 &&
        spoofRest.status >= 400 &&
        updOther.data?.updategq_noteCollection?.affectedCount === 0 &&
        delOther.data?.deleteFromgq_noteCollection?.affectedCount === 0 &&
        (bobAfter.rows ?? []).length === 1 &&
        updOwn.data?.updategq_noteCollection?.affectedCount === 1 &&
        delOwn.data?.deleteFromgq_noteCollection?.affectedCount === 1 &&
        anonInsAbsent;
      add("GQ01e", "insert/update/delete obey the table's RLS policies and grants", mutOk, Object.entries(m).map(([k, v]) => `${k}: ${v}`).join(" | "), m);

      // ---- GQ01f: paging first/after ----
      const pageQ = (after: string | null) =>
        `{ gq_noteCollection(first: 2, ${after ? `after: "${after}", ` : ""}orderBy: [{title: AscNullsLast}]) { edges { cursor node { id title } } pageInfo { hasNextPage endCursor } } }`;
      // alice now owns a-1..a-5 (the two a-new rows were deleted/changed above; re-read from SQL for the expected set)
      const aliceNow = ((await sql(ctx, p.ref, `select id, title from public.gq_note where owner = '${alice.id}' order by title`)).rows ?? []) as { id: string; title: string }[];
      const seen: string[] = [];
      const flags: boolean[] = [];
      let cur: string | null = null;
      let pages = 0;
      for (; pages < 10; pages++) {
        const g = await gql(p, alice.jwt, pageQ(cur));
        const c = g.data?.gq_noteCollection;
        if (!c) {
          seen.push(`ERR ${g.errors[0]}`);
          break;
        }
        for (const e of c.edges as { node: { title: string } }[]) seen.push(e.node.title);
        flags.push(c.pageInfo.hasNextPage);
        if (!c.pageInfo.hasNextPage) {
          pages++;
          break;
        }
        cur = c.pageInfo.endCursor;
      }
      const expectTitles = aliceNow.map((r) => r.title);
      add("GQ01f", "first/after paging walks the collection once, in order", same(seen, expectTitles), `${pages} pages of 2; titles ${seen.join(",")}; hasNextPage per page ${flags.join(",")}`, {
        pages,
        titles_seen: seen.join(","),
        has_next_page_flags: flags.join(","),
        expected_rows: expectTitles.length,
      });

      // ---- GQ01g: nested relation, one-to-many and many-to-one, RLS inside the nesting ----
      const aNote = aliceNow[0]!.id;
      await sql(
        ctx,
        p.ref,
        `insert into public.gq_comment(note_id, owner, body) values ('${aNote}', '${alice.id}', 'from-alice'), ('${aNote}', '${bob.id}', 'from-bob');`,
      );
      // introspection on for field names (the many-to-one field name is not documented for inflection off)
      await sql(ctx, p.ref, `comment on schema public is e'@graphql({"introspection": true})'`);
      const intro = await pollApi(
        () => dataApi(p.host, "/graphql/v1", null, { method: "POST", body: { query: "{ __schema { queryType { name } } }" }, headers: { apikey: p.keys.publishable, Authorization: `Bearer ${alice.jwt}` } }),
        (r) => !!(r.json as { data?: { __schema?: unknown } } | undefined)?.data?.__schema,
        60_000,
      );
      const cType = await gql(p, alice.jwt, `{ __type(name: "gq_comment") { fields { name type { name kind ofType { name } } } } }`);
      const fields = ((cType.data?.__type?.fields ?? []) as { name: string; type: { name: string | null; ofType?: { name: string | null } | null } }[]);
      const toNote = fields.find((f) => (f.type.name ?? f.type.ofType?.name) === "gq_note")?.name ?? "";
      const nType = await gql(p, alice.jwt, `{ __type(name: "gq_note") { fields { name } } }`);
      const nFields = ((nType.data?.__type?.fields ?? []) as { name: string }[]).map((f) => f.name);
      const oneToMany = await gql(
        p,
        alice.jwt,
        `{ gq_noteCollection(filter: {id: {eq: "${aNote}"}}) { edges { node { title gq_commentCollection { edges { node { body } } } } } } }`,
      );
      const bodies = ((oneToMany.data?.gq_noteCollection?.edges?.[0]?.node?.gq_commentCollection?.edges ?? []) as { node: { body: string } }[]).map((e) => e.node.body);
      const manyToOne = toNote
        ? await gql(p, alice.jwt, `{ gq_commentCollection { edges { node { body ${toNote} { title } } } } }`)
        : null;
      const m2o = ((manyToOne?.data?.gq_commentCollection?.edges ?? []) as { node: Record<string, any> }[]).map((e) => `${e.node.body}->${e.node[toNote]?.title}`);
      add(
        "GQ01g",
        "nested relation resolves one-to-many and many-to-one, with RLS applied to the nested rows",
        same(bodies, ["from-alice"]) && m2o.length === 1 && m2o[0] === `from-alice->${aliceNow[0]!.title}`,
        `one-to-many bodies seen by alice [${bodies.join(",")}] (bob's comment on the same note is hidden); many-to-one field "${toNote}" -> [${m2o.join(",")}]`,
        {
          introspection_enabled_after_s: intro.s,
          comment_to_note_field: toNote,
          note_to_comment_field: nFields.filter((f) => f.includes("comment")).join(","),
          one_to_many_bodies: bodies.join(","),
          many_to_one_rows: m2o.join(","),
          bob_comment_on_alices_note_inserted_by_sql: true,
        },
      );

      // ---- GQ01h: REST and GraphQL return the same rows per user ----
      const restRows = async (jwt: string | null) => {
        const r = await rest(p, jwt, "gq_note?select=id&order=id.asc");
        return { status: r.status, ids: ((r.json ?? []) as { id: string }[]).map((x) => x.id).sort() };
      };
      const gqlAll = async (jwt: string | null, first: number | null) => {
        const out: string[] = [];
        let after: string | null = null;
        let pageCount = 0;
        do {
          const args = [first ? `first: ${first}` : "", after ? `after: "${after}"` : ""].filter(Boolean).join(", ");
          const g: Gql = await gql(p, jwt, `{ gq_noteCollection${args ? `(${args})` : ""} { edges { node { id } } pageInfo { hasNextPage endCursor } } }`);
          const c = g.data?.gq_noteCollection;
          if (!c) return { ids: out, pages: pageCount, err: g.errors[0] };
          out.push(...(c.edges as { node: { id: string } }[]).map((e) => e.node.id));
          after = c.pageInfo.hasNextPage ? c.pageInfo.endCursor : null;
          pageCount++;
        } while (after && pageCount < 20);
        return { ids: out.sort(), pages: pageCount, err: "" };
      };
      const [rA, rB, rN] = [await restRows(alice.jwt), await restRows(bob.jwt), await restRows(null)];
      const gA = await gqlAll(alice.jwt, 100);
      const gB = await gqlAll(bob.jwt, null);
      const gN = await gqlAll(null, 100);
      add(
        "GQ01h",
        "REST and GraphQL return the same rows for the same user",
        same(rA.ids, gA.ids) && same(rB.ids, gB.ids) && rN.ids.length === 0 && gN.ids.length === 0,
        `alice REST ${rA.ids.length} / GraphQL ${gA.ids.length}; bob REST ${rB.ids.length} / GraphQL (paged, no first) ${gB.ids.length} in ${gB.pages} pages${gB.err ? ` (err ${gB.err})` : ""}; anon REST HTTP ${rN.status} ${rN.ids.length} / GraphQL ${gN.ids.length}`,
        { alice_rest: rA.ids.length, alice_gql: gA.ids.length, bob_rest: rB.ids.length, bob_gql_paged: gB.ids.length, bob_gql_pages: gB.pages, bob_gql_err: gB.err || "none", alice_gql_err: gA.err || "none", anon_rest_status: rN.status, anon_rest: rN.ids.length, anon_gql: gN.ids.length },
      );

      // ---- GQ01i: page-size cap ----
      const noFirst = await gql(p, bob.jwt, "{ gq_noteCollection { edges { node { id } } pageInfo { hasNextPage } } }");
      const first100 = await gql(p, bob.jwt, "{ gq_noteCollection(first: 100) { edges { node { id } } pageInfo { hasNextPage } } }");
      const n0 = ids(noFirst, "gq_noteCollection").length;
      const n100 = ids(first100, "gq_noteCollection").length;
      add("GQ01i", "collection page size without and with a larger `first` (docs: default 30)", n0 === 30, `bob owns 35 rows: no first -> ${n0} (hasNextPage ${noFirst.data?.gq_noteCollection?.pageInfo?.hasNextPage}); first: 100 -> ${n100} (hasNextPage ${first100.data?.gq_noteCollection?.pageInfo?.hasNextPage}); REST returned ${rB.ids.length}`, {
        no_first_rows: n0,
        first_100_rows: n100,
        first_100_has_next: Boolean(first100.data?.gq_noteCollection?.pageInfo?.hasNextPage),
        rest_rows: rB.ids.length,
      });

      // ---- GQ01j: introspection (project created after 2026-06-29) ----
      // Back to the project's own default comment (no @graphql directive), measure, then opt in, then per-role schema contents.
      await sql(ctx, p.ref, `comment on schema public is ${origComment === null ? "null" : `$dd$${origComment}$dd$`}`);
      const IQ = "{ __schema { queryType { name } } }";
      const off = await pollApi(
        () => dataApi(p.host, "/graphql/v1", null, { method: "POST", body: { query: IQ }, headers: { apikey: p.keys.publishable, Authorization: `Bearer ${alice.jwt}` } }),
        (r) => ((r.json as { errors?: { message?: string }[] } | undefined)?.errors ?? []).some((e) => (e.message ?? "").includes('Unknown field "__schema"')),
        60_000,
      );
      const offAnon = await gql(p, null, IQ);
      const offType = await gql(p, alice.jwt, '{ __type(name: "gq_note") { name } }');
      const offMixed = await gql(p, alice.jwt, "{ __schema { queryType { name } } gq_noteCollection(first: 1) { edges { node { id } } } }");
      await sql(ctx, p.ref, `comment on schema public is e'@graphql({"introspection": true})'`);
      const on = await pollApi(
        () => dataApi(p.host, "/graphql/v1", null, { method: "POST", body: { query: IQ }, headers: { apikey: p.keys.publishable, Authorization: `Bearer ${alice.jwt}` } }),
        (r) => !!(r.json as { data?: { __schema?: unknown } } | undefined)?.data?.__schema,
        60_000,
      );
      const typesQ = "{ __schema { types { name } } }";
      const tAnon = typeNames(await gql(p, null, typesQ));
      const tAuth = typeNames(await gql(p, alice.jwt, typesQ));
      const has = (t: string[], n: string) => t.includes(n);
      add(
        "GQ01j",
        "after create extension introspection is refused by default; the schema comment turns it on; the schema it returns depends on the role",
        off.ok && on.ok && !has(tAnon, "gq_comment") && has(tAuth, "gq_comment") && !has(tAuth, "gq_nogrant") && !has(tAuth, "gq_nopk") && has(tAnon, "gq_note") && !!offMixed.data?.gq_noteCollection,
        `default (no directive on the schema comment): as authenticated __schema -> ${off.last.status} ${((off.last.json as { errors?: { message?: string }[] })?.errors ?? [])[0]?.message}; anon ${offAnon.errors[0]}; __type ${offType.errors[0]}; mixed query: introspection error [${offMixed.errors.join("; ")}] with data ${offMixed.data ? "resolved" : "null"}. opt-in: __schema served after ${on.s}s. types: anon ${tAnon.length}, authenticated ${tAuth.length}`,
        {
          default_authenticated_schema_answer: `${off.last.status} ${((off.last.json as { errors?: { message?: string }[] })?.errors ?? [])[0]?.message}`,
          default_anon_schema_answer: `${offAnon.status} ${offAnon.errors[0] ?? "data"}`,
          default_type_answer: `${offType.status} ${offType.errors[0] ?? "data"}`,
          default_mixed_query_errors: offMixed.errors.join(" | "),
          default_mixed_query_data_resolved: Boolean(offMixed.data?.gq_noteCollection),
          optin_seconds_to_serve: on.s,
          types_anon: tAnon.length,
          types_authenticated: tAuth.length,
          anon_has_gq_note: has(tAnon, "gq_note"),
          anon_has_gq_comment: has(tAnon, "gq_comment"),
          authenticated_has_gq_comment: has(tAuth, "gq_comment"),
          authenticated_has_gq_nogrant: has(tAuth, "gq_nogrant"),
          authenticated_has_gq_nopk: has(tAuth, "gq_nopk"),
          authenticated_has_gq_default: has(tAuth, "gq_default"),
          anon_has_gq_default: has(tAnon, "gq_default"),
        },
      );
    } catch (e) {
      R.push({ id: "GQ01", title: "GQ01", status: "fail", detail: `test threw: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300) });
    } finally {
      const t = await teardownProject(ctx);
      R.push({
        id: "GQ01z",
        title: "GQ01z: throwaway project deleted and gone from the listing",
        status: t.deleteStatus >= 200 && t.deleteStatus < 300 && t.goneS >= 0 ? "pass" : "fail",
        detail: `DELETE ${t.deleteStatus}; absent from GET /projects after ${t.goneS}s`,
        measurements: { delete_status: t.deleteStatus, gone_from_listing_s: t.goneS },
      });
    }
    return R;
  },
};
export default mod;
