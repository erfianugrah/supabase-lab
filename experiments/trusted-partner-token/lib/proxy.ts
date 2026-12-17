/**
 * T01-T03 PROXY arms: what the roles the Trusted Partner access levels map to
 * can read and do, measured by assuming them inside a session that is itself
 * `postgres` (the Management API query route). Every result is labelled
 * "proxy: role behaviour, not the partner token path".
 *
 * Why this is only a proxy:
 *  - The partner session is a login as `<org>_partner_user_<id>` (read level:
 *    privileges of `supabase_read_only_user`; write level: switched to
 *    `postgres` on connect). Here the read level runs on the Management
 *    read-only route's `supabase_read_only_user` session (see `as()` below) and
 *    other roles are assumed with `set local role` from a `postgres` session,
 *    so grants the partner role itself carries beyond the mapped role are not
 *    seen. T01f records whether `set role postgres` from the read-only route
 *    works (refused, 42501, on 2026-12-17).
 *  - Nothing here involves an OAuth token, the pooler, `jit=true` or SSL.
 *
 * Each probe is its own request (own implicit transaction), `set local role X;`
 * first, so a denial in one cell never aborts another.
 */
import type { Ctx, TestResult } from "../../../harness/src/types.js";
import { sql } from "./fixture.js";

export const RO = "supabase_read_only_user";

interface Cell {
  label: string;
  stmt: string;
}

const first = (r: { rows: Record<string, unknown>[] }): string => {
  const row = r.rows[0];
  if (!row) return "no row";
  return Object.values(row).map((v) => (v === null ? "null" : String(v))).join(" / ");
};

/**
 * The query route's session cannot `set role supabase_read_only_user` (first
 * run 2026-12-17: 42501 on every cell), so the read-level proxy goes through
 * the Management read-only route, which runs as that role. Confound: that route
 * also opens a read-only transaction, so a refused write there can be the
 * transaction mode and not the role's privileges.
 */
async function as(ctx: Ctx, ref: string, role: string, stmt: string): Promise<string> {
  const r = role === RO ? await sql(ctx, ref, stmt, "query/read-only") : await sql(ctx, ref, role === "postgres" ? stmt : `set local role ${role}; ${stmt}`);
  return r.ok ? `ok(${first(r)})` : `DENIED ${r.error}`;
}

/** Fixture rows the reads need. Each statement tolerated: a missing fixture is reported, never fatal. */
export async function setupFixture(ctx: Ctx, ref: string): Promise<Record<string, string>> {
  const steps: [string, string][] = [
    ["plain_table", "create table public.tpt_plain (id int primary key, v text); insert into public.tpt_plain values (1,'a'),(2,'b'),(3,'c'); grant select on public.tpt_plain to authenticated;"],
    [
      "rls_table",
      "create table public.tpt_rls (id int primary key, owner_name text, secret text); alter table public.tpt_rls enable row level security; alter table public.tpt_rls force row level security; create policy tpt_deny on public.tpt_rls for select to authenticated using (owner_name = 'nobody'); insert into public.tpt_rls values (1,'alice','s1'),(2,'bob','s2'),(3,'carol','s3'); grant select on public.tpt_rls to authenticated;",
    ],
    ["auth_user", "insert into auth.users (id, instance_id, aud, role, email) values (gen_random_uuid(), '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'tpt-lw16@example.invalid')"],
    ["storage_object", "insert into storage.buckets (id, name) values ('tpt','tpt') on conflict do nothing; insert into storage.objects (bucket_id, name) values ('tpt','x.txt')"],
    ["vault_secret", "select vault.create_secret('tpt-secret-value','tpt_secret')"],
    ["cron_job", "create extension if not exists pg_cron; select cron.schedule('tpt_job','0 0 1 1 *','select 1')"],
  ];
  const out: Record<string, string> = {};
  for (const [k, s] of steps) {
    const r = await sql(ctx, ref, s);
    out[k] = r.ok ? "ok" : `FAILED ${r.error}`;
  }
  return out;
}

const REL_READS: [string, string][] = [
  ["public.tpt_plain", "select count(*)::int from public.tpt_plain"],
  ["auth.users", "select count(*)::int from auth.users"],
  ["auth.sessions", "select count(*)::int from auth.sessions"],
  ["auth.refresh_tokens", "select count(*)::int from auth.refresh_tokens"],
  ["auth.identities", "select count(*)::int from auth.identities"],
  ["auth.mfa_factors", "select count(*)::int from auth.mfa_factors"],
  ["auth.audit_log_entries", "select count(*)::int from auth.audit_log_entries"],
  ["storage.objects", "select count(*)::int from storage.objects"],
  ["storage.buckets", "select count(*)::int from storage.buckets"],
  ["vault.secrets", "select count(*)::int from vault.secrets"],
  ["vault.decrypted_secrets", "select count(*)::int from vault.decrypted_secrets"],
  ["realtime.messages", "select count(*)::int from realtime.messages"],
  ["cron.job", "select count(*)::int from cron.job"],
  ["net._http_response", "select count(*)::int from net._http_response"],
  ["pg_catalog.pg_authid", "select count(*)::int from pg_catalog.pg_authid"],
  ["pg_catalog.pg_shadow", "select count(*)::int from pg_catalog.pg_shadow"],
  ["pg_stat_statements", "select count(*)::int from pg_stat_statements"],
  ["extensions schema table", "select count(*)::int from pg_catalog.pg_extension"],
];

const WRITES: [string, string][] = [
  ["create temp table", "create temp table tpt_tmp as select 1 as a"],
  ["create table public", "create table public.tpt_w (a int)"],
  ["insert public.tpt_plain", "insert into public.tpt_plain values (99,'x')"],
  ["update public.tpt_plain", "update public.tpt_plain set v='z' where id=1"],
  ["delete public.tpt_plain", "delete from public.tpt_plain where id=2"],
  ["create schema", "create schema tpt_s"],
  ["create function in public", "create function public.tpt_f() returns int language sql as 'select 1'"],
  ["truncate public.tpt_plain", "truncate public.tpt_plain"],
  ["drop table public.tpt_plain", "drop table public.tpt_plain"],
  ["create role", "create role tpt_r"],
];

const SERVER_OPS: [string, string][] = [
  ["pg_read_file", "select length(pg_read_file('postgresql.conf'))"],
  ["lo_import", "select lo_import('/etc/hostname')"],
  ["copy to program", "copy (select 1) to program 'true'"],
  ["pg_reload_conf", "select pg_reload_conf()"],
  ["create extension pgcrypto", "create extension if not exists pgcrypto"],
  ["logical slot create", "select pg_create_logical_replication_slot('tpt_probe_slot','pgoutput')"],
];

const BUILTIN = ["pg_monitor", "pg_read_all_data", "pg_write_all_data", "pg_read_all_stats", "pg_read_all_settings", "pg_stat_scan_tables", "pg_signal_backend", "pg_read_server_files", "pg_write_server_files", "pg_execute_server_program"];

function tally(cells: Record<string, string>): string {
  const ok = Object.values(cells).filter((v) => v.startsWith("ok")).length;
  return `${ok} allowed / ${Object.keys(cells).length - ok} denied of ${Object.keys(cells).length}`;
}
const table = (cells: Record<string, string>) => Object.entries(cells).map(([k, v]) => `  ${k}: ${v}`).join("\n");

export async function runProxy(ctx: Ctx, ref: string): Promise<TestResult[]> {
  const out: TestResult[] = [];
  const PROXY = "proxy: role behaviour, not the partner token path";

  const fx = await setupFixture(ctx, ref);
  const who = await sql(ctx, ref, "select current_user::text as cu, session_user::text as su, current_setting('server_version') as pg");
  out.push({
    id: "T01a",
    title: `T01a (${PROXY}): fixture and the identity of the query route's session`,
    status: "info",
    detail: `query route session: ${first(who)}; fixture: ${Object.entries(fx).map(([k, v]) => `${k}=${v.startsWith("ok") ? "ok" : "FAILED"}`).join(" ")}`,
    measurements: { session_identity: first(who), ...Object.fromEntries(Object.entries(fx).map(([k, v]) => [`fixture_${k}`, v.startsWith("ok") ? "ok" : v.slice(0, 60)])) },
    evidence: Object.entries(fx).filter(([, v]) => v !== "ok").map(([k, v]) => `${k}: ${v}`).join("\n"),
  });

  // --- role attributes and built-in role usage, for the three roles
  const attrs: Record<string, string> = {};
  const usage: Record<string, string> = {};
  for (const role of [RO, "postgres", "authenticated"]) {
    const a = await sql(ctx, ref, `select rolsuper, rolbypassrls, rolcanlogin, rolreplication, rolinherit from pg_roles where rolname='${role}'`);
    attrs[role] = a.ok ? first(a) : `DENIED ${a.error}`;
    const u = await sql(ctx, ref, `select string_agg(b || '=' || pg_has_role('${role}', b, 'usage')::text, ', ') from unnest(array[${BUILTIN.map((b) => `'${b}'`).join(",")}]) b`);
    usage[role] = u.ok ? first(u) : `DENIED ${u.error}`;
  }
  const memb = await sql(ctx, ref, `select coalesce(string_agg(r.rolname, ',' order by r.rolname), '(none)') from pg_auth_members m join pg_roles r on r.oid=m.roleid join pg_roles u on u.oid=m.member where u.rolname='${RO}'`);
  const rawGrant = await sql(ctx, ref, `set local role ${RO}; select 1`);
  const roRoute = await sql(ctx, ref, "select current_user::text as cu, session_user::text as su, current_setting('transaction_read_only') as ro", "query/read-only");
  out.push({
    id: "T01b",
    title: `T01b (${PROXY}): ${RO} attributes, built-in role membership with inherit`,
    status: "info",
    detail: `${RO}: rolsuper / rolbypassrls / rolcanlogin / rolreplication / rolinherit = ${attrs[RO]}; granted roles: ${first(memb)}; \`set local role\` from the postgres session ${rawGrant.ok ? "works" : `refused: ${rawGrant.error}`}; read-only route session (current_user / session_user / transaction_read_only): ${roRoute.ok ? first(roRoute) : `refused ${roRoute.error}`}`,
    measurements: {
      ro_attrs: attrs[RO],
      postgres_attrs: attrs.postgres,
      authenticated_attrs: attrs.authenticated,
      ro_granted_roles: first(memb),
      set_local_role_ro: rawGrant.ok ? "ok" : "refused",
      ro_route_session: roRoute.ok ? first(roRoute) : `refused ${roRoute.error}`.slice(0, 80),
    },
    evidence: `usage of built-in roles (pg_has_role ... 'usage'):\n  ${RO}: ${usage[RO]}\n  postgres: ${usage.postgres}\n  authenticated: ${usage.authenticated}`,
  });

  // --- reads
  const reads: Record<string, Record<string, string>> = { [RO]: {}, authenticated: {}, postgres: {} };
  for (const role of [RO, "authenticated", "postgres"]) for (const [l, s] of REL_READS) reads[role][l] = await as(ctx, ref, role, s);
  const readEv = REL_READS.map(([l]) => `${l.padEnd(26)} ro: ${reads[RO][l].slice(0, 70)} | authenticated: ${reads.authenticated[l].slice(0, 40)} | postgres: ${reads.postgres[l].slice(0, 40)}`).join("\n");
  const authDenied = ["auth.users", "auth.sessions", "auth.refresh_tokens", "auth.audit_log_entries"].filter((l) => reads[RO][l].startsWith("DENIED"));
  const storageDenied = ["storage.objects", "storage.buckets"].filter((l) => reads[RO][l].startsWith("DENIED"));
  out.push({
    id: "T01c",
    title: `T01c (${PROXY}): which relations ${RO} reads (doc: "every table in every schema", including auth and storage)`,
    status: authDenied.length === 0 && storageDenied.length === 0 ? "pass" : "fail",
    detail: `${RO}: ${tally(reads[RO])}; auth relations denied: ${authDenied.join(",") || "none"}; storage denied: ${storageDenied.join(",") || "none"} (pass = doc claim reproduced by the proxy, fail = proxy differs from the doc)`,
    measurements: { ro: tally(reads[RO]), authenticated: tally(reads.authenticated), postgres: tally(reads.postgres), auth_denied: authDenied.join(",") || "none", storage_denied: storageDenied.join(",") || "none" },
    evidence: readEv,
  });

  // --- RLS bypass
  const rls: Record<string, string> = {};
  for (const role of [RO, "authenticated", "postgres"]) rls[role] = await as(ctx, ref, role, "select count(*)::int from public.tpt_rls");
  const rlsRow = await as(ctx, ref, RO, "select secret from public.tpt_rls where id=2");
  out.push({
    id: "T01d",
    title: `T01d (${PROXY}): row-level security on a forced-RLS table (3 rows; policy shows none to authenticated)`,
    status: rls[RO].startsWith("ok(3)") ? "pass" : "fail",
    detail: `rows visible: ${RO} ${rls[RO]}, authenticated ${rls.authenticated}, postgres ${rls.postgres}; reading a protected value as ${RO}: ${rlsRow} (pass = read role bypasses RLS as the doc says)`,
    measurements: { ro_rows: rls[RO], authenticated_rows: rls.authenticated, postgres_rows: rls.postgres },
  });

  // --- what it sees of other sessions
  const act = async (role: string) => as(ctx, ref, role, "select count(*) filter (where query is not null and query not like '%insufficient privilege%')::int as visible, count(*)::int as total from pg_stat_activity where pid <> pg_backend_pid() and backend_type = 'client backend'");
  const secrets = await as(ctx, ref, RO, "select length(coalesce(current_setting('app.settings.jwt_secret', true), ''))");
  out.push({
    id: "T01e",
    title: `T01e (${PROXY}): pg_stat_activity query text of other client backends, and a settings secret`,
    status: "info",
    detail: `client backends with query text visible / total (excluding self): ${RO} ${await act(RO)}; authenticated ${await act("authenticated")}; postgres ${await act("postgres")}. app.settings.jwt_secret length as ${RO}: ${secrets}`,
    measurements: { ro_activity: await act(RO), ro_jwt_setting_length: secrets },
  });

  // --- writes and server operations
  const w: Record<string, Record<string, string>> = { [RO]: {}, postgres: {} };
  for (const role of [RO, "postgres"]) {
    for (const [l, s] of WRITES) w[role][l] = await as(ctx, ref, role, s);
    for (const [l, s] of SERVER_OPS) w[role][l] = await as(ctx, ref, role, s);
  }
  // a read-only role assumed from a postgres session can always go back: artefact of the proxy
  const escape = await sql(ctx, ref, "set local role postgres; select current_user::text", "query/read-only");
  const roWrites = Object.entries(w[RO]).filter(([, v]) => v.startsWith("ok")).map(([k]) => k);
  out.push({
    id: "T01f",
    title: `T01f (${PROXY}): writes and server-side operations as ${RO}`,
    status: roWrites.length === 0 ? "pass" : "fail",
    detail: `${RO} allowed: ${roWrites.join(", ") || "nothing"}. \`set role postgres\` inside the read-only route's ${RO} session: ${escape.ok ? `succeeded (current_user ${first(escape)}): the read-only route's session can switch to postgres` : `refused: ${escape.error}`}`,
    measurements: { ro_writes_allowed: roWrites.length, ro_cells: tally(w[RO]), set_role_postgres_from_ro_route: escape.ok ? "worked" : "refused" },
    evidence: Object.keys(w[RO]).map((l) => `${l.padEnd(28)} ro: ${w[RO][l].slice(0, 90)}`).join("\n"),
  });

  // --- T02: write level = postgres
  const pgAllowed = Object.entries(w.postgres).filter(([, v]) => v.startsWith("ok")).map(([k]) => k);
  const pgDenied = Object.entries(w.postgres).filter(([, v]) => !v.startsWith("ok"));
  // the `alter role current_user set` footgun: the setting lands on the customer's postgres role
  const set = await sql(ctx, ref, "alter role current_user set statement_timeout = '7s'");
  const seen = await sql(ctx, ref, "select setconfig::text from pg_db_role_setting s join pg_roles r on r.oid = s.setrole where r.rolname = 'postgres' and s.setdatabase = 0");
  const fresh = await sql(ctx, ref, "show statement_timeout");
  const reset = await sql(ctx, ref, "alter role postgres reset statement_timeout");
  const after = await sql(ctx, ref, "select count(*)::int from pg_db_role_setting s join pg_roles r on r.oid = s.setrole where r.rolname = 'postgres' and s.setconfig::text like '%statement_timeout%'");
  await sql(ctx, ref, "select pg_drop_replication_slot('tpt_probe_slot')");
  out.push({
    id: "T02a",
    title: `T02a (${PROXY}): what a session that is \`postgres\` can do (the write level), and the \`alter role current_user set\` footgun`,
    status: set.ok && /7s/.test(first(seen)) ? "pass" : "info",
    detail: `postgres allowed ${pgAllowed.length} of ${Object.keys(w.postgres).length}: denied = ${pgDenied.map(([k]) => k).join(", ") || "none"}. \`alter role current_user set statement_timeout\` ${set.ok ? "ok" : `refused ${set.error}`}; pg_db_role_setting for role postgres then: ${first(seen)}; a new request's \`show statement_timeout\`: ${first(fresh)}; reset ${reset.ok ? "ok" : reset.error}, leftover settings rows ${first(after)}. In the proxy the session already is postgres, so this shows the mechanism (the setting is stored against the role, not the session), not that a partner session maps to postgres.`,
    measurements: { postgres_cells: tally(w.postgres), alter_role_current_user_ok: set.ok ? "yes" : "no", setconfig_after: first(seen), fresh_show: first(fresh), reset_ok: reset.ok ? "yes" : "no" },
    evidence: Object.keys(w.postgres).map((l) => `${l.padEnd(28)} postgres: ${w.postgres[l].slice(0, 90)}`).join("\n"),
  });

  out.push({
    id: "T03",
    title: "T03: token lifetime and expiry boundary (24 h OAuth access token, checked only at connection open)",
    status: "skip",
    detail: "needs a real OAuth access token from a consented partner app (owner click, and the Trusted Partner gate for the partner path) and 24 h of wall clock; byo-oauth O01c measured expires_in 86400 on 2026-08-18 and is the only measurement. Not run.",
  });
  return out;
}
