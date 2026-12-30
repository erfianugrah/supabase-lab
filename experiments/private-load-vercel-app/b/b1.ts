// B1: unexposed schema loaded by a narrow LOGIN role; what the Data API and the loader can reach.
import { pgClient, errOf, secret, sql, req, signIn, log, sleep, redact, mgmt } from "./lib";
const k = secret("keys.json"); const { rolepw } = secret("users.json"); const { ref } = secret("project.json");
log(`| B1 | exposed schemas | ${(await mgmt("GET", `/projects/${ref}/postgrest`)).json.db_schema} |`);
const l = await pgClient("loader", rolepw.loader, 5432);
await l.query("insert into ingest.events (body) select 'row-'||g from generate_series(1,1000) g");
log(`| B1 | loader bulk insert over session pooler 5432 | count=${(await l.query("select count(*)::int n from ingest.events")).rows[0].n} |`);
const probe = async (label: string, q: string) => { try { const r = await l.query(q); log(`| B1 | loader: ${label} | ok ${r.rows.length} rows ${JSON.stringify(r.rows).slice(0, 700)} |`); } catch (e) { log(`| B1 | loader: ${label} | ERROR ${errOf(e)} |`); } };
await probe("select public.notes", "select * from public.notes");
await probe("select via definer view in public", "select count(*) from public.v_ingest_definer");
await probe("select auth.users", "select * from auth.users");
await probe("select storage.objects", "select * from storage.objects");
await probe("create table in public", "create table public.x_loader(i int)");
await probe("set role authenticated", "set role authenticated");
await probe("relations outside ingest with SELECT", "select n.nspname||'.'||c.relname as rel from pg_class c join pg_namespace n on n.oid=c.relnamespace where c.relkind in ('r','v','m','p','f') and n.nspname not in ('ingest','pg_catalog','information_schema') and has_schema_privilege(n.oid,'usage') and has_table_privilege(c.oid,'select') order by 1");
await probe("non-catalog functions it can execute (by schema, definer)", "select n.nspname s, p.prosecdef definer, count(*)::int n from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname not in ('pg_catalog','information_schema') and has_schema_privilege(n.oid,'usage') and has_function_privilege(p.oid,'execute') group by 1,2 order by 1,2");
await probe("call public.rpc_ingest_definer", "select count(*) from public.rpc_ingest_definer()");
await l.end();
const jwt = await signIn("u1");
const who: [string, Record<string, string>][] = [["publishable", { apikey: k.pub }], ["user JWT", { apikey: k.pub, authorization: `Bearer ${jwt}` }], ["secret key", { apikey: k.sec }]];
const targets: [string, string, Record<string, string>][] = [
  ["Accept-Profile ingest", "/rest/v1/events?select=id&limit=3", { "accept-profile": "ingest" }],
  ["definer view", "/rest/v1/v_ingest_definer?select=id&limit=3", {}],
  ["invoker view", "/rest/v1/v_ingest_invoker?select=id&limit=3", {}],
  ["rpc invoker", "/rest/v1/rpc/rpc_ingest_invoker?select=id&limit=3", {}],
  ["rpc definer", "/rest/v1/rpc/rpc_ingest_definer?select=id&limit=3", {}],
];
const run = async (phase: string) => {
  for (const [t, path, th] of targets) for (const [w, h] of who) {
    const r = await req(path, { ...h, ...th });
    log(`| B1 | ${phase} | ${t} | ${w} | ${r.status} ${Array.isArray(r.json) ? `${r.json.length} rows` : redact(r.text).slice(0, 220)} |`);
  }
};
await run("API roles have no grant on ingest");
await sql("grant usage on schema ingest to anon, authenticated, service_role; grant select on ingest.events to anon, authenticated, service_role; notify pgrst, 'reload schema'");
await sleep(8000);
await run("API roles granted usage+select on ingest (still unexposed)");
await sql("revoke all on ingest.events from anon, authenticated, service_role; revoke usage on schema ingest from anon, authenticated, service_role; notify pgrst, 'reload schema'");
