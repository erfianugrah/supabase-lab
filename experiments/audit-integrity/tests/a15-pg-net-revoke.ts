/**
 * A15 - can the project owner take outbound HTTP away from a role by REVOKE?
 *
 * The governed-starter-kit RUNLOG (2026-10-07, one attempt) saw a REVOKE on
 * the `net` functions run as `postgres` finish as a no-op with a warning: the
 * functions belong to `supabase_admin` and the docs say `net` grants USAGE to
 * PUBLIC. If that holds, "revoke privileges on net" and a SECURITY DEFINER
 * allowlist wrapper restrict nothing, and dropping the extension is the only
 * off switch. This module measures it with a plain role, before and after.
 *
 *   A15a  defaults: owner of net.http_get, schema/function privileges of a
 *         fresh NOLOGIN role and of anon/authenticated, and a real call
 *         (SET ROLE, then net.http_get) that gets a response row
 *   A15b  REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA net FROM PUBLIC and
 *         REVOKE USAGE ON SCHEMA net FROM PUBLIC as postgres: did the ACLs
 *         change, and can the plain role still call net.http_get?
 *
 * Target is example.com (IANA reserved for documentation); the request content
 * carries no project data.
 *
 * DESTRUCTIVE: installs and drops pg_net, creates and drops a role.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types.js";
import { nonce, sqlRows, sqlTry } from "../lib/audit.js";

const ROLE = "a15_plain";
const URL_BASE = "https://example.com/";

async function privs(ctx: Ctx): Promise<Record<string, unknown>> {
  const rows = await sqlRows(
    ctx,
    `select
       (select pg_get_userbyid(p.proowner) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'net' and p.proname = 'http_get' limit 1) as fn_owner,
       (select pg_get_userbyid(nspowner) from pg_namespace where nspname = 'net') as schema_owner,
       (select p.proacl::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'net' and p.proname = 'http_get' limit 1) as fn_acl,
       (select nspacl::text from pg_namespace where nspname = 'net') as schema_acl,
       has_schema_privilege('${ROLE}', 'net', 'usage') as plain_usage,
       (select bool_or(has_function_privilege('${ROLE}', p.oid, 'execute')) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'net' and p.proname = 'http_get') as plain_exec,
       (select bool_or(has_function_privilege('authenticated', p.oid, 'execute')) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'net' and p.proname = 'http_get') as authenticated_exec,
       (select bool_or(has_function_privilege('anon', p.oid, 'execute')) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'net' and p.proname = 'http_get') as anon_exec`,
  );
  return (rows[0] ?? {}) as Record<string, unknown>;
}

/** Call net.http_get as the plain role and wait for its response row. */
async function callAs(ctx: Ctx): Promise<{ ok: boolean; error: string; id: string; httpStatus: string }> {
  const call = await sqlTry(ctx, `set role ${ROLE};\nselect net.http_get('${URL_BASE}?a15=${nonce()}') as id;`);
  if (!call.ok) return { ok: false, error: call.error, id: "", httpStatus: "" };
  const id = String((call.rows[0] as { id?: unknown } | undefined)?.id ?? "");
  let httpStatus = "no response row";
  for (let i = 0; i < 12 && id; i++) {
    await new Promise((r) => setTimeout(r, 5000));
    const r = await sqlTry(ctx, `select status_code, error_msg from net._http_response where id = ${Number(id)}`);
    const row = r.rows[0] as { status_code?: number; error_msg?: string } | undefined;
    if (row) {
      httpStatus = row.status_code ? String(row.status_code) : `error: ${String(row.error_msg ?? "?").slice(0, 80)}`;
      break;
    }
  }
  return { ok: true, error: "", id, httpStatus };
}

const mod: TestModule = {
  id: "A15",
  title: "pg_net: does REVOKE as postgres take outbound HTTP away from a role",
  where: "local",
  requires: ["pat"],
  destructive: true,
  async run(ctx: Ctx): Promise<TestResult[]> {
    const out: TestResult[] = [];
    try {
      const install = await sqlTry(ctx, "create extension if not exists pg_net");
      const ver = await sqlRows(ctx, "select extversion from pg_extension where extname = 'pg_net'").catch(() => []);
      await sqlTry(ctx, `do $$ begin if not exists (select 1 from pg_roles where rolname = '${ROLE}') then create role ${ROLE} nologin; end if; end $$;`);
      await sqlTry(ctx, `grant ${ROLE} to postgres`);

      const before = await privs(ctx);
      const callBefore = await callAs(ctx);
      out.push({
        id: "A15a",
        title: "defaults: who owns net.*, who can call it, and a real call from a plain role",
        status: "info",
        detail: `pg_net ${String((ver[0] as { extversion?: string })?.extversion ?? "?")} installed=${install.ok}. http_get owner=${String(before.fn_owner)}, schema owner=${String(before.schema_owner)}; schema ACL ${String(before.schema_acl)}; http_get ACL ${String(before.fn_acl)}. Fresh NOLOGIN role: usage=${String(before.plain_usage)}, execute=${String(before.plain_exec)}; authenticated execute=${String(before.authenticated_exec)}, anon execute=${String(before.anon_exec)}. SET ROLE ${ROLE}; net.http_get -> ${callBefore.ok ? `request id ${callBefore.id}, response ${callBefore.httpStatus}` : `refused: ${callBefore.error}`}.`,
        measurements: {
          fn_owner: String(before.fn_owner),
          plain_exec_default: String(before.plain_exec),
          authenticated_exec_default: String(before.authenticated_exec),
          anon_exec_default: String(before.anon_exec),
          plain_call_default: callBefore.ok ? "allowed" : "refused",
          plain_call_response: callBefore.httpStatus || "n/a",
        },
        evidence: `schema_acl=${String(before.schema_acl)}\nfn_acl=${String(before.fn_acl)}`,
      });

      const revFn = await sqlTry(ctx, "revoke execute on all functions in schema net from public");
      const revSchema = await sqlTry(ctx, "revoke usage on schema net from public");
      const revRole = await sqlTry(ctx, `revoke execute on all functions in schema net from ${ROLE}`);
      const after = await privs(ctx);
      const callAfter = await callAs(ctx);
      const aclMoved = String(before.fn_acl) !== String(after.fn_acl) || String(before.schema_acl) !== String(after.schema_acl);
      out.push({
        id: "A15b",
        title: "REVOKE as postgres: did the ACLs move, and can the plain role still call out",
        status: callAfter.ok ? "info" : "pass",
        detail: `revoke execute on all functions in schema net from public -> HTTP ${revFn.status}${revFn.error ? ` ${revFn.error}` : ""}; revoke usage on schema net from public -> HTTP ${revSchema.status}${revSchema.error ? ` ${revSchema.error}` : ""}; revoke from ${ROLE} -> HTTP ${revRole.status}. ACLs ${aclMoved ? "CHANGED" : "unchanged"}: schema ${String(after.schema_acl)}, http_get ${String(after.fn_acl)}. Plain role now: usage=${String(after.plain_usage)}, execute=${String(after.plain_exec)}; authenticated execute=${String(after.authenticated_exec)}. SET ROLE ${ROLE}; net.http_get -> ${callAfter.ok ? `STILL ALLOWED, request id ${callAfter.id}, response ${callAfter.httpStatus}` : `refused: ${callAfter.error}`}. The Management API endpoint does not return NOTICE/WARNING text, so a "no privileges were revoked" warning shows up here only as unchanged ACLs.`,
        measurements: {
          revoke_fn_status: revFn.status,
          revoke_schema_status: revSchema.status,
          acl_changed: String(aclMoved),
          plain_exec_after: String(after.plain_exec),
          authenticated_exec_after: String(after.authenticated_exec),
          plain_call_after: callAfter.ok ? "allowed" : "refused",
          plain_call_response_after: callAfter.httpStatus || "n/a",
        },
        evidence: `schema_acl=${String(after.schema_acl)}\nfn_acl=${String(after.fn_acl)}`,
      });
    } catch (e) {
      out.push({ id: "A15err", title: "A15 aborted", status: "fail", detail: e instanceof Error ? e.message : String(e) });
    } finally {
      await sqlTry(ctx, `revoke ${ROLE} from postgres`);
      await sqlTry(ctx, `drop owned by ${ROLE}`);
      await sqlTry(ctx, `drop role if exists ${ROLE}`);
      await sqlTry(ctx, "drop extension if exists pg_net");
      out.push({ id: "A15z", title: "cleanup", status: "pass", detail: "role dropped, pg_net dropped (ACL changes go with the extension)." });
    }
    return out;
  },
};
export default mod;
