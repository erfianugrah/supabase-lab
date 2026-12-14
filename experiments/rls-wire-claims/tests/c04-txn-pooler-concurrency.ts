/**
 * C04 - a tenant claim set per transaction with set_config(..., true) through
 * Supavisor transaction mode (6543), under concurrent clients that share
 * pooled backends: does a claim ever reach another client?
 *
 * C01 checked set_config(..., true) in one psql call and the bare-SET leak with
 * one client at a time. This module runs on an existing project (PVLAB_REF,
 * any plan) as a custom login role `c04_app` (no BYPASSRLS) whose only route to
 * rows is an RLS policy on `request.jwt.claims ->> 'tenant'`:
 *
 *   C04a  N clients x M iterations, each BEGIN; set_config(claims, tenant, true);
 *         read; COMMIT, followed straight away by an unclaimed read in its own
 *         transaction. Counted: reads returning another tenant's rows, unclaimed
 *         reads that saw any claim or any row, distinct backend pids.
 *   C04b  the autocommit shape: `select set_config(..., true)` and the read as
 *         two separate statements with no BEGIN, and the same two statements
 *         sent as one simple-query string.
 *   C04c  control: set_config(..., false) (session scope) in one client, then
 *         unclaimed reads from other clients; repeated until the claim shows up
 *         or the tries run out. Runs last; the role is dropped afterwards and
 *         its pooled connections terminated (not with `drop owned by`: postgres
 *         lacks the role's privileges, 42501).
 *
 * Not settled here: the session pooler, the dedicated PgBouncer, extended
 * protocol pipelining across clients, a pooler restart mid-transaction.
 */
import pg from "pg";
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types.js";
import { mgmt } from "../../../harness/src/mgmt.js";

const N = Number(process.env.PVLAB_C04_CLIENTS || 40);
const M = Number(process.env.PVLAB_C04_ITERS || 40);
const TENANTS = 8;
const ROLE = "c04_app";

async function sql(ctx: Ctx, ref: string, query: string): Promise<Record<string, unknown>[]> {
  const r = await mgmt(ctx, "POST", `/projects/${ref}/database/query`, { query });
  if (r.status >= 300) throw new Error(`sql http ${r.status}: ${r.text.slice(0, 300)}`);
  return (r.json as Record<string, unknown>[]) ?? [];
}

const claims = (t: string) => JSON.stringify({ tenant: t });

async function poolerHost(ctx: Ctx, ref: string): Promise<string> {
  const r = await mgmt(ctx, "GET", `/projects/${ref}/config/database/pooler`);
  const arr = Array.isArray(r.json) ? (r.json as Array<Record<string, unknown>>) : [];
  const e = arr.find((x) => x.database_type === "PRIMARY") ?? arr[0] ?? {};
  return String(e.db_host ?? "");
}

function client(host: string, ref: string, password: string): pg.Client {
  const c = new pg.Client({ host, port: 6543, user: `${ROLE}.${ref}`, password, database: "postgres", ssl: { rejectUnauthorized: false }, query_timeout: 30_000, connectionTimeoutMillis: 15_000 });
  c.on("error", () => {});
  return c;
}

const READ = `select coalesce(string_agg(distinct tenant, ','), '') as tenants, count(*)::int as n,
  pg_backend_pid() as pid, coalesce(current_setting('request.jwt.claims', true), '') as claim from public.c04_docs`;

const mod: TestModule = {
  id: "C04",
  title: "Tenant claim via set_config(..., true) through the transaction pooler under concurrent clients",
  where: "local",
  requires: ["pat"],
  destructive: true,
  async run(ctx: Ctx): Promise<TestResult[]> {
    const ref = ctx.ref;
    if (!ref) return [{ id: "C04", title: this.title, status: "skip", detail: "PVLAB_REF not set" }];
    const out: TestResult[] = [];
    const password = crypto.randomUUID().replace(/-/g, "");
    await sql(ctx, ref, `drop table if exists public.c04_docs; do $$ begin if exists (select 1 from pg_roles where rolname = '${ROLE}') then
        perform pg_terminate_backend(pid) from pg_stat_activity where usename = '${ROLE}'; execute 'revoke usage on schema public from ${ROLE}'; execute 'drop role ${ROLE}'; end if; end $$;`);
    // argv-secret-ok: the password goes to the Management API in a request body, not a process argv.
    await sql(ctx, ref, `create role ${ROLE} login password '${password}' nobypassrls;
      create table public.c04_docs (id serial primary key, tenant text not null);
      insert into public.c04_docs (tenant) select 't' || (g % ${TENANTS}) from generate_series(1, ${TENANTS * 5}) g;
      alter table public.c04_docs enable row level security;
      create policy c04_tenant on public.c04_docs for select to ${ROLE}
        using (tenant = (nullif(current_setting('request.jwt.claims', true), '')::json ->> 'tenant'));
      grant usage on schema public to ${ROLE}; grant select on public.c04_docs to ${ROLE};`);
    const host = await poolerHost(ctx, ref);
    const rolePresent = await sql(ctx, ref, `select rolbypassrls::text as b from pg_roles where rolname = '${ROLE}'`);
    ctx.log(`pooler ${host.replace(ref, "<ref>")}; role bypassrls ${String(rolePresent[0]?.b)}`);

    // Wait for Supavisor to accept the new role (it refused a fresh role for a while in MS04a).
    const t0 = Date.now();
    let ready = "";
    for (let i = 0; i < 30; i++) {
      const c = client(host, ref, password);
      try { await c.connect(); await c.query("select 1"); ready = `${Date.now() - t0} ms`; await c.end(); break; } catch (e) { ready = (e as Error).message.slice(0, 120); await c.end().catch(() => {}); await new Promise((r) => setTimeout(r, 3000)); }
    }
    ctx.log(`role accepted by pooler: ${ready}`);

    // ---- C04a ----
    const clients = Array.from({ length: N }, () => client(host, ref, password));
    await Promise.all(clients.map((c) => c.connect()));
    let claimedReads = 0, wrongTenant = 0, wrongCount = 0, unclaimedReads = 0, unclaimedSawClaim = 0, unclaimedSawRows = 0, errors = 0;
    const pids = new Set<number>();
    const examples: string[] = [];
    let firstErr = "";
    const peakSamples: number[] = [];
    let sampling = true;
    const sampler = (async () => {
      while (sampling) {
        try { const r = await sql(ctx, ref, `select count(*)::int as n from pg_stat_activity where usename = '${ROLE}'`); peakSamples.push(Number(r[0]?.n ?? 0)); } catch { /* best effort */ }
        await new Promise((r) => setTimeout(r, 2000));
      }
    })();
    const aStart = Date.now();
    await Promise.all(clients.map(async (c, ci) => {
      const tenant = `t${ci % TENANTS}`;
      for (let i = 0; i < M; i++) {
        try {
          await c.query("begin");
          await c.query("select set_config('request.jwt.claims', $1, true)", [claims(tenant)]);
          const r = (await c.query(READ)).rows[0];
          await c.query("commit");
          claimedReads++; pids.add(Number(r.pid));
          if (r.tenants !== tenant) { wrongTenant++; if (examples.length < 5) examples.push(`claimed ${tenant} got [${r.tenants}] pid ${r.pid}`); }
          if (r.n !== 5) wrongCount++;
          const u = (await c.query(READ)).rows[0];
          unclaimedReads++; pids.add(Number(u.pid));
          if (u.claim !== "") { unclaimedSawClaim++; if (examples.length < 5) examples.push(`unclaimed read saw claim ${u.claim} pid ${u.pid}`); }
          if (u.n !== 0) unclaimedSawRows++;
        } catch (e) { errors++; if (!firstErr) firstErr = (e as Error).message.slice(0, 160); await c.query("rollback").catch(() => {}); }
      }
    }));
    sampling = false;
    await sampler;
    const aMs = Date.now() - aStart;
    const peak = peakSamples.length ? Math.max(...peakSamples) : -1;
    const okA = wrongTenant === 0 && unclaimedSawClaim === 0 && unclaimedSawRows === 0 && claimedReads > 0;
    out.push({
      id: "C04a",
      title: "C04a: per-transaction claims under concurrent clients sharing pooled backends",
      status: okA ? "pass" : "fail",
      detail: `${N} clients x ${M} iterations in ${aMs} ms over ${pids.size} distinct backends (peak ${peak} ${ROLE} backends sampled). Claimed reads ${claimedReads}: other-tenant rows ${wrongTenant}, wrong count ${wrongCount}. Unclaimed reads ${unclaimedReads}: saw a claim ${unclaimedSawClaim}, saw rows ${unclaimedSawRows}. Errors ${errors}${firstErr ? ` (first: ${firstErr})` : ""}.${examples.length ? " Examples: " + examples.join("; ") : ""}`,
      measurements: { clients: N, iterations: M, claimed_reads: claimedReads, other_tenant_reads: wrongTenant, wrong_count_reads: wrongCount, unclaimed_reads: unclaimedReads, unclaimed_saw_claim: unclaimedSawClaim, unclaimed_saw_rows: unclaimedSawRows, distinct_backend_pids: pids.size, peak_role_backends: peak, errors, duration_ms: aMs },
    });

    // ---- C04b ----
    const c = clients[0]!;
    const sep1 = (await c.query("select set_config('request.jwt.claims', $1, true) as v", [claims("t1")])).rows[0];
    const sep2 = (await c.query(READ)).rows[0];
    const multi = (await c.query(`select set_config('request.jwt.claims', '${claims("t2")}', true); ${READ}`)) as unknown as pg.QueryResult[] | pg.QueryResult;
    const m2 = Array.isArray(multi) ? multi[1]!.rows[0] : multi.rows[0];
    out.push({
      id: "C04b",
      title: "C04b: set_config(..., true) outside an explicit transaction",
      status: "info",
      detail: `Two statements, no BEGIN: set_config returned ${sep1.v ? "the value" : "nothing"}; the next statement saw claim '${sep2.claim}' and ${sep2.n} rows. One simple-query string 'select set_config(...); read': claim '${m2.claim}', tenants [${m2.tenants}], ${m2.n} rows.`,
      measurements: { separate_statements_rows: sep2.n, separate_statements_claim_seen: sep2.claim !== "" ? "yes" : "no", one_string_rows: m2.n, one_string_tenants: String(m2.tenants) },
    });

    // ---- C04c (control) ----
    const leaker = clients[1]!;
    await leaker.query("select set_config('request.jwt.claims', $1, false)", [claims("t3")]);
    const leakPid = Number((await leaker.query("select pg_backend_pid() as p")).rows[0].p);
    let leakSeen = 0, tries = 0;
    let leakDetail = "";
    for (let round = 0; round < 10 && leakSeen === 0; round++) {
      const rs = await Promise.all(clients.slice(2).map((x) => x.query(READ).then((r) => r.rows[0]).catch(() => null)));
      for (const r of rs) { if (!r) continue; tries++; if (r.claim !== "") { leakSeen++; if (!leakDetail) leakDetail = `pid ${r.pid} (setter's pid ${leakPid}) saw ${r.claim}, ${r.n} rows`; } }
    }
    out.push({
      id: "C04c",
      title: "C04c: control - session-scope set_config(..., false) reaches other clients",
      status: "info",
      detail: `After one client ran set_config(..., false), ${leakSeen} of ${tries} unclaimed reads from ${N - 2} other clients saw the claim${leakDetail ? `; first: ${leakDetail}` : ""}.`,
      measurements: { session_scope_reads: tries, session_scope_leaked_reads: leakSeen },
    });

    await Promise.all(clients.map((x) => x.end().catch(() => {})));
    await sql(ctx, ref, `select pg_terminate_backend(pid) from pg_stat_activity where usename = '${ROLE}'`);
    await new Promise((r) => setTimeout(r, 2000));
    await sql(ctx, ref, `drop table public.c04_docs; revoke usage on schema public from ${ROLE}; drop role ${ROLE};`).catch((e) => ctx.log(`cleanup: ${(e as Error).message}`));
    return out;
  },
};
export default mod;
