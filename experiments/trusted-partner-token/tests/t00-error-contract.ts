/**
 * T00 - the error contract of `POST /partners/database-access/projects/{ref}`
 * for a caller that is NOT a Trusted Partner, plus the entitlement re-read; and
 * T01-T03 (proxy arms, lib/proxy.ts) on the same throwaway project.
 *
 * Doc claims (docs/research/raw/2026-12-15-lw16/src-docs-partner-token.md,
 * error table): 400 `Invalid project ref`; 401 `Invalid access token` / `JWT
 * could not be decoded`; 403 `Database role setup requires an OAuth access
 * token` (a PAT), `OAuth app is not a Trusted Partner app`, `Forbidden`; 404
 * `Not Found`; 409 branch / `Postgres 17 or later is required`. Error bodies
 * carry `message` and no code. The route is absent from the public OpenAPI
 * documents (checked here against v0, v1 and v2).
 *
 * Every call here uses the lab's ordinary PAT, a made-up token, or no token:
 * no partner token and no OAuth token exist in this run, so the 409 rows and
 * the success path are unreachable and are recorded as blocked, not guessed.
 *
 * State check: SSL enforcement, the JIT-access setting, the role list and the
 * `jit` / partner roles are read before and after the refused calls; a refused
 * call must change none of them.
 *
 * Lifecycle: one project in the Team-plan lab org (`ctx.orgs.pro`), one branch
 * of it (deleted first), one attempt to create a Postgres 15 project (deleted
 * if the API creates one). All deleted in `finally`, then the org is swept for
 * leftovers with the name prefix. `PVLAB_TPT_FIXTURE_REF` adopts an existing
 * project for development re-runs and is never deleted by this module.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types.js";
import { API, createProject, deleteProject, mg, sql, sweep, waitReady } from "../lib/fixture.js";
import { pick, req, scrub, sleep } from "../lib/http.js";
import { runProxy } from "../lib/proxy.js";

const ROUTE = (ref: string) => `${API}/partners/database-access/projects/${ref}`;
const rand20 = () => Array.from({ length: 20 }, () => "abcdefghijklmnopqrstuvwxyz"[Math.floor(Math.random() * 26)]).join("");

interface Probe {
  id: string;
  label: string;
  method: string;
  url: string;
  token?: string;
  body?: unknown;
  /** The doc's expectation as `status message`; "" when the doc has no row. */
  doc: string;
}

async function stateRead(ctx: Ctx, ref: string): Promise<Record<string, string>> {
  const ssl = await mg(ctx, "GET", `/projects/${ref}/ssl-enforcement`);
  const jit = await mg(ctx, "GET", `/projects/${ref}/jit-access`);
  const roles = await sql(ctx, ref, "select string_agg(rolname || ':' || rolcanlogin::text, ',' order by rolname) from pg_roles where rolname ~ '(partner|jit|_user$)' or rolname like 'cli_login%'");
  const roleCount = await sql(ctx, ref, "select count(*)::int from pg_roles");
  return {
    ssl_enforcement: `${ssl.status} ${scrub(ssl.text, 120)}`,
    jit_access: `${jit.status} ${scrub(jit.text, 160)}`,
    partner_or_jit_roles: roles.ok ? String(Object.values(roles.rows[0] ?? {})[0]) : `err ${roles.error}`,
    role_count: roleCount.ok ? String(Object.values(roleCount.rows[0] ?? {})[0]) : `err ${roleCount.error}`,
  };
}

const mod: TestModule = {
  id: "T00",
  title: "Partner database-access setup route: error contract for a non-partner caller (+ proxy T01-T03 on the same project)",
  where: "local",
  requires: ["pat"],
  destructive: true,
  async run(ctx: Ctx): Promise<TestResult[]> {
    const out: TestResult[] = [];
    const org = ctx.orgs.pro ?? "";
    const adopt = process.env.PVLAB_TPT_FIXTURE_REF ?? "";
    if (!org && !adopt) return [{ id: "T00", title: "T00", status: "skip", detail: "PVLAB_ORG_PRO (Team-plan lab org slug) not set" }];
    const life: Record<string, string | number> = {};

    // ---------- T00a: route absent from every public spec; scopes declared ----------
    const present: string[] = [];
    let specStatus = "";
    for (const v of ["v0", "v1", "v2"]) {
      const s = await req("GET", `${API}/api/${v}-json`, { token: ctx.pat });
      specStatus += `${v}:${s.status} `;
      const paths = Object.keys((s.json as { paths?: object } | undefined)?.paths ?? {});
      if (paths.some((p) => /partners?\/|database-access/.test(p))) present.push(v);
    }
    out.push({
      id: "T00a",
      title: "T00a: /partners/database-access is not in the v0, v1 or v2 OpenAPI documents",
      status: present.length === 0 ? "pass" : "fail",
      detail: present.length === 0 ? `no path matching partners/ or database-access in any document (${specStatus.trim()})` : `present in: ${present.join(",")}`,
      measurements: { spec_status: specStatus.trim(), versions_with_route: present.join(",") || "none" },
    });

    // ---------- T00b: entitlements ----------
    if (org) {
      const e = await mg(ctx, "GET", `/organizations/${org}/entitlements`);
      const keys = ((e.json as { entitlements?: { feature: { key: string } }[] } | undefined)?.entitlements ?? []).map((x) => x.feature.key);
      const shaped = keys.filter((k) => /oauth|mcp|partner|scope|token|jit|database_access|trusted/i.test(k));
      out.push({
        id: "T00b",
        title: "T00b: Team-plan lab org entitlements, re-read for LW16 partner / scoped-access keys",
        status: e.status === 200 ? "info" : "fail",
        detail: `HTTP ${e.status}; ${keys.length} keys (64 on 2026-09-08 and on 2026-12-16 per M00d); keys shaped like an LW16 feature: ${shaped.join(", ") || "none"} (auth.custom_oauth.max_providers and project_scoped_roles predate LW16)`,
        measurements: { http: e.status, keys: keys.length, lw16_shaped: shaped.join(",") || "none" },
      });
    }

    // ---------- fixture ----------
    let ref = adopt;
    let created = false;
    let branchRef = "";
    let branchId = "";
    let pg15Ref = "";
    try {
      if (!ref) {
        const c = await createProject(ctx, org, "t00");
        life.project_create_http = c.status;
        life.project_created_at = c.at;
        if (!c.ref) return [...out, { id: "T00", title: "T00", status: "fail", detail: `project create HTTP ${c.status}: ${scrub(c.text, 160)}` }];
        ref = c.ref;
        created = true;
      }
      const ready = await waitReady(ctx, ref);
      life.project_ready_s = ready.s;
      if (!ready.ok) return [...out, { id: "T00", title: "T00", status: "fail", detail: `project not ready after ${ready.s} s: ${ready.last}`, measurements: life }];
      // readiness is not a ready database: retry the first query
      let ver = await sql(ctx, ref, "select current_setting('server_version') as v, version() as full");
      for (let i = 0; i < 6 && !ver.ok; i++) {
        await sleep(10_000);
        ver = await sql(ctx, ref, "select current_setting('server_version') as v, version() as full");
      }
      const pgVersion = String(ver.rows[0]?.v ?? "unread");
      const proj = await mg(ctx, "GET", `/projects/${ref}`);
      const pj = proj.json as { database?: { version?: string; postgres_engine?: string; release_channel?: string }; region?: string } | undefined;
      life.postgres_server_version = pgVersion;
      life.database_version = pj?.database?.version ?? "";
      life.postgres_engine = pj?.database?.postgres_engine ?? "";
      life.release_channel = pj?.database?.release_channel ?? "";
      life.region = pj?.region ?? "";

      // ---------- branch (parent has been used) ----------
      const ent = await mg(ctx, "GET", `/organizations/${org}/entitlements`);
      const bl = ((ent.json as { entitlements?: { feature: { key: string }; config?: { value?: number } }[] } | undefined)?.entitlements ?? []).find((x) => x.feature.key === "branching_limit");
      life.branching_limit = bl ? JSON.stringify(bl.config ?? {}) : "absent";
      const bc = await mg(ctx, "POST", `/projects/${ref}/branches`, { branch_name: "tpt-lw16-b", region: "ap-southeast-1", with_data: false }, 180_000);
      life.branch_create_http = bc.status;
      life.branch_created_at = new Date().toISOString();
      const bj = bc.json as { id?: string; project_ref?: string } | undefined;
      branchRef = bj?.project_ref ?? "";
      branchId = bj?.id ?? "";
      if (!branchRef) life.branch_create_body = scrub(bc.text, 160);

      // ---------- before state ----------
      const before = await stateRead(ctx, ref);

      // ---------- probes ----------
      const GARBAGE = "pvlab-garbage-token-not-a-credential";
      const JWTISH = [{ alg: "HS256", typ: "JWT" }, { sub: "pvlab-fake", role: "authenticated" }].map((o) => Buffer.from(JSON.stringify(o)).toString("base64url")).join(".") + ".not-a-signature"; // built at runtime: a JWT-shaped string that is not a credential
      const probes: Probe[] = [
        { id: "T00c", label: "PAT, real project (setup route, no body)", method: "POST", url: ROUTE(ref), token: ctx.pat, doc: "403 Database role setup requires an OAuth access token" },
        { id: "T00d", label: "PAT, real project, empty JSON body", method: "POST", url: ROUTE(ref), token: ctx.pat, body: {}, doc: "403 Database role setup requires an OAuth access token" },
        { id: "T00e", label: "PAT, well-formed ref that does not exist", method: "POST", url: ROUTE(rand20()), token: ctx.pat, doc: "404 Not Found" },
        { id: "T00f", label: "PAT, malformed ref (too short)", method: "POST", url: ROUTE("abc"), token: ctx.pat, doc: "400 Invalid project ref" },
        { id: "T00g", label: "PAT, malformed ref (upper case, 20 chars)", method: "POST", url: ROUTE("ABCDEFGHIJKLMNOPQRST"), token: ctx.pat, doc: "400 Invalid project ref" },
        { id: "T00h", label: "garbage bearer, real project", method: "POST", url: ROUTE(ref), token: GARBAGE, doc: "401 Invalid access token" },
        { id: "T00i", label: "JWT-shaped garbage bearer, real project", method: "POST", url: ROUTE(ref), token: JWTISH, doc: "401 JWT could not be decoded" },
        { id: "T00j", label: "no Authorization header, real project", method: "POST", url: ROUTE(ref), doc: "401" },
        { id: "T00k", label: "GET on the route with a PAT", method: "GET", url: ROUTE(ref), token: ctx.pat, doc: "" },
        { id: "T00l", label: "DELETE on the route with a PAT", method: "DELETE", url: ROUTE(ref), token: ctx.pat, doc: "" },
        { id: "T00m", label: "PAT, `/v1/partners/...` spelling", method: "POST", url: `${API}/v1/partners/database-access/projects/${ref}`, token: ctx.pat, doc: "" },
      ];
      if (branchRef) probes.push({ id: "T00n", label: "PAT, branch ref (doc 409 applies to a partner caller; the PAT check should answer first)", method: "POST", url: ROUTE(branchRef), token: ctx.pat, doc: "403 Database role setup requires an OAuth access token" });

      for (const p of probes) {
        const r = await req(p.method, p.url, { token: p.token, body: p.body });
        const msg = String((r.json as { message?: string } | undefined)?.message ?? "");
        const got = `${r.status} ${msg || scrub(r.text, 80)}`;
        const keys = r.json && typeof r.json === "object" ? Object.keys(r.json as object).sort().join(",") : "(not json)";
        let status: TestResult["status"] = "info";
        if (p.doc) status = got.toLowerCase().startsWith(p.doc.toLowerCase()) ? "pass" : "fail";
        out.push({
          id: p.id,
          title: `${p.id}: ${p.label}`,
          status,
          detail: `got ${got}${p.doc ? ` | doc ${p.doc}${status === "fail" ? " (DIFFERS)" : ""}` : ""}`,
          measurements: { http: r.status, message: msg || scrub(r.text, 80), body_keys: keys, doc_expectation: p.doc || "no doc row" },
          evidence: `${pick(r.headers)}\nbody: ${scrub(r.text, 200).split(ref).join("<ref>")}`,
        });
        await sleep(400);
      }

      // ---------- after state ----------
      const after = await stateRead(ctx, ref);
      const changed = Object.keys(before).filter((k) => before[k] !== after[k]);
      out.push({
        id: "T00o",
        title: "T00o: the refused calls left SSL enforcement, JIT access, role list and role count unchanged",
        status: changed.length === 0 ? "pass" : "fail",
        detail: changed.length === 0 ? `unchanged: ${Object.entries(after).map(([k, v]) => `${k}=${v.slice(0, 60)}`).join("; ")}` : `changed: ${changed.map((k) => `${k}: ${before[k]} -> ${after[k]}`).join("; ")}`,
        measurements: { before_ssl: before.ssl_enforcement.slice(0, 90), after_ssl: after.ssl_enforcement.slice(0, 90), before_roles: before.role_count, after_roles: after.role_count },
      });

      // ---------- T00p: Postgres < 17 ----------
      const old = await createProject(ctx, org, "t00pg15", { postgres_engine: "15", release_channel: "ga" });
      life.pg15_create_http = old.status;
      life.pg15_created_at = old.at;
      pg15Ref = old.ref;
      let pg15Detail = `create with postgres_engine "15": HTTP ${old.status} ${old.ref ? "(a project was created)" : scrub(old.text, 200)}`;
      let pg15Meas: Record<string, number | string> = { create_http: old.status };
      if (old.ref) {
        const r15 = await waitReady(ctx, old.ref, 600);
        const g = await mg(ctx, "GET", `/projects/${old.ref}`);
        const d = (g.json as { database?: { version?: string; postgres_engine?: string } } | undefined)?.database;
        const route = await req("POST", ROUTE(old.ref), { token: ctx.pat });
        pg15Detail += `; ready ${r15.ok} after ${r15.s} s; database ${d?.version ?? "?"} engine ${d?.postgres_engine ?? "?"}; setup route with PAT: ${route.status} ${scrub(String((route.json as { message?: string } | undefined)?.message ?? route.text), 80)}`;
        pg15Meas = { ...pg15Meas, database_version: d?.version ?? "", postgres_engine: d?.postgres_engine ?? "", route_status: route.status };
      }
      out.push({
        id: "T00p",
        title: "T00p: a Postgres < 17 project (the doc's 409 `Postgres 17 or later is required` row) is not reachable",
        status: "info",
        detail: `${pg15Detail}. The 409 row needs an OAuth partner token to reach the version check; with a PAT the PAT check answers first.`,
        measurements: pg15Meas,
      });

      // ---------- T01-T03 proxy ----------
      out.push(...(await runProxy(ctx, ref)));
    } catch (e) {
      out.push({ id: "T00", title: "T00 scenario threw", status: "fail", detail: e instanceof Error ? e.message : String(e) });
    } finally {
      life.teardown_started_at = new Date().toISOString();
      if (branchId || branchRef) life.branch_delete_http = (await mg(ctx, "DELETE", `/branches/${branchRef || branchId}`)).status;
      if (branchRef) {
        // the branch must be gone before the parent can be deleted
        for (let i = 0; i < 30; i++) {
          const l = await mg(ctx, "GET", `/projects/${ref}/branches`);
          const still = Array.isArray(l.json) && (l.json as { project_ref?: string }[]).some((b) => b.project_ref === branchRef);
          if (!still) break;
          await sleep(10_000);
        }
      }
      if (pg15Ref) life.pg15_delete_http = await deleteProject(ctx, pg15Ref);
      if (created && ref) {
        life.project_delete_http = await deleteProject(ctx, ref);
        life.project_deleted_at = new Date().toISOString();
      }
      if (org && !adopt) {
        const sw = await sweep(ctx, org);
        life.sweep_found = sw.found;
        life.sweep_deleted = sw.deleted.join(",") || "";
        life.sweep_remaining = sw.remaining;
      }
      out.push({ id: "T00z", title: "T00z: project lifecycle and leftover sweep", status: "info", detail: JSON.stringify(life), measurements: life as Record<string, number | string> });
    }
    return out;
  },
};
export default mod;
