import { pgClient, secret, log } from "./lib";
const l = await pgClient("loader", secret("users.json").rolepw.loader, 5432);
const rel = await l.query("select n.nspname||'.'||c.relname as rel from pg_class c join pg_namespace n on n.oid=c.relnamespace where c.relkind in ('r','v','m','p','f') and n.nspname not in ('ingest','pg_catalog','information_schema') and has_schema_privilege(n.oid,'usage') and has_table_privilege(c.oid,'select') order by 1");
log(`| B1 | loader: non-catalog relations outside ingest with usage+SELECT | ${rel.rows.map((r: any) => r.rel).join(", ")} |`);
const fn = await l.query("select n.nspname||'.'||p.proname||case when p.prosecdef then ' (definer)' else '' end f from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname not in ('pg_catalog','information_schema') and has_schema_privilege(n.oid,'usage') and has_function_privilege(p.oid,'execute') order by 1");
log(`| B1 | loader: non-catalog functions executable | ${fn.rows.map((r: any) => r.f).join(", ")} |`);
await l.end();
