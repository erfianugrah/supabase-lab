/**
 * M00 - surface check for the two scoped-access settings on OAuth apps
 * ("Who approves access?" = "Each member, for themselves"; "Which projects can
 * it reach?" = "Let them choose"). Read-only, no project, nothing created.
 * Management API only. The settings themselves live in the dashboard's OAuth
 * Apps tab, so this module can only show that no PAT-reachable API exposes
 * them; whether the toggles render on an app is an operator observation.
 *
 * The question: can the settings be seen, or any OAuth app read or changed,
 * through an API the lab PAT can call? Doc claims under test:
 *   - blog 2026-12-08: "Any app built on Supabase OAuth can turn them on today
 *     in public alpha"; test page: "Scoped access is in private beta"
 *     (docs/research/raw/2026-12-15-lw16, src-blog-scoped-access-for-supabase-mcp.txt,
 *     src-oauth-test-scoped-access.md). The settings are in the dashboard.
 *   - byo-oauth (2026-08-17): OAuth app registration is dashboard-only.
 *
 *   M00a  the v0, v1 and v2 OpenAPI documents (fetched with the PAT and
 *         without): path counts; every path/operation that looks like OAuth
 *         app management; the request/response schemas of the OAuth routes
 *         scanned for scoped-access fields.
 *   M00b  the dashboard-internal OAuth app routes and the advertised dynamic
 *         client registration endpoint, GET only (nothing is registered),
 *         with a `/v1/organizations` control so a dead token cannot read as a
 *         refusal; plus the v0 routes with an ordinary PAT.
 *   M00c  scope inventories: v1 securitySchemes.oauth2.scopes, the
 *         Management API and MCP protected-resource metadata, the
 *         authorization-server metadata.
 *   M00d  organization entitlements for every org the PAT sees: key count,
 *         key-set hash, any key shaped like an LW16 feature; plan class by
 *         the two keys audit-integrity used (never the org slug).
 *   M00e  the members of the Team-plan lab org (role counts only): which
 *         roles exist for the member-permission arms M05-M07.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pick, req, scrub } from "../lib/http.js";

const API = "https://api.supabase.com";
const MCP = "https://mcp.supabase.com";
const OAUTH_SHAPE = /oauth|authorize|partner|mcp|\/apps?\b|client|consent|grant/i;
const SCOPED_FIELDS = /project_refs|project_ref|member|scoped|partial|database_token|selection|per_member/i;

interface Op {
  method: string;
  path: string;
  operationId: string;
  schemas: string;
}

async function fetchSpec(ver: string, pat?: string) {
  const r = await req("GET", `${API}/api/${ver}-json`, { token: pat });
  const doc = r.json as { paths?: Record<string, Record<string, unknown>>; components?: { schemas?: Record<string, unknown>; securitySchemes?: Record<string, unknown> } } | undefined;
  return { r, doc };
}

function ops(doc: { paths?: Record<string, Record<string, unknown>> } | undefined): Op[] {
  const out: Op[] = [];
  for (const [path, item] of Object.entries(doc?.paths ?? {})) {
    for (const [method, raw] of Object.entries(item)) {
      const o = raw as { operationId?: string; responses?: unknown; requestBody?: unknown };
      if (!o || typeof o !== "object" || !o.responses) continue;
      out.push({ method: method.toUpperCase(), path, operationId: o.operationId ?? "", schemas: JSON.stringify([o.requestBody, o.responses]) });
    }
  }
  return out;
}

const mod: TestModule = {
  id: "M00",
  title: "Scoped OAuth app settings: Management API surface and published metadata (read-only, no project)",
  where: "local",
  requires: ["pat"],
  async run(ctx: Ctx): Promise<TestResult[]> {
    const pat = ctx.pat ?? "";
    const out: TestResult[] = [];

    // ---------- M00a ----------
    const m: Record<string, number | string> = {};
    const lines: string[] = [];
    const specs: Record<string, Awaited<ReturnType<typeof fetchSpec>>> = {};
    for (const ver of ["v0", "v1", "v2"]) {
      const withPat = await fetchSpec(ver, pat);
      const noAuth = await fetchSpec(ver);
      specs[ver] = withPat;
      const all = ops(withPat.doc);
      const paths = Object.keys(withPat.doc?.paths ?? {});
      m[`${ver}_spec_status_pat`] = withPat.r.status;
      m[`${ver}_spec_status_noauth`] = noAuth.r.status;
      m[`${ver}_paths`] = paths.length;
      m[`${ver}_operations`] = all.length;
      const hits = all.filter((o) => OAUTH_SHAPE.test(o.path) || OAUTH_SHAPE.test(o.operationId));
      m[`${ver}_oauth_shaped_ops`] = hits.length;
      lines.push(`${ver}: ${hits.map((o) => `${o.method} ${o.path}`).join("; ") || "(none)"}`);
    }
    // Path drift against the /v1 path list saved on 2026-12-15 (116 paths).
    const baselineFile = resolve(import.meta.dir, "../../../docs/research/raw/2026-12-15-lw16/src-mgmt-api-v1-paths.txt");
    let baseline: string[] = [];
    try {
      baseline = readFileSync(baselineFile, "utf8").split("\n").map((x) => x.trim()).filter(Boolean);
    } catch {
      /* baseline absent: drift not computed */
    }
    const nowPaths = Object.keys(specs.v1.doc?.paths ?? {});
    const added = baseline.length ? nowPaths.filter((x) => !baseline.includes(x)).sort() : [];
    const removed = baseline.length ? baseline.filter((x) => !nowPaths.includes(x)).sort() : [];
    m.v1_paths_baseline_2026_12_15 = baseline.length || "baseline file absent";
    m.v1_paths_added_since_baseline = added.join(",") || "none";
    m.v1_paths_removed_since_baseline = removed.join(",") || "none";
    // OAuth app management = list/create/update/delete of an app (not token routes).
    const appMgmt = Object.entries(specs).flatMap(([v, s]) =>
      ops(s.doc).filter((o) => /oauth\/apps?|oauth-apps?|\/apps?\b|\/applications?\b/i.test(o.path) && !/project-claim/.test(o.path)).map((o) => `${v} ${o.method} ${o.path}`),
    );
    m.app_management_ops = appMgmt.length;
    // Scoped-access fields in the OAuth routes' request/response schemas.
    const v1 = specs.v1.doc;
    const schemaNames = ["OAuthTokenBody", "OAuthTokenResponse_Output", "OAuthRevokeTokenBody"];
    const fields = schemaNames.map((n) => {
      const props = Object.keys(((v1?.components?.schemas?.[n] as { properties?: object } | undefined)?.properties ?? {}) as object);
      return `${n}: ${props.join(",")}`;
    });
    const scopedFieldHits = schemaNames.flatMap((n) =>
      Object.keys(((v1?.components?.schemas?.[n] as { properties?: object } | undefined)?.properties ?? {}) as object).filter((k) => SCOPED_FIELDS.test(k)).map((k) => `${n}.${k}`),
    );
    const authz = (v1?.paths?.["/v1/oauth/authorize"]?.get as { parameters?: { name: string }[] } | undefined)?.parameters?.map((p) => p.name) ?? [];
    m.scoped_field_hits = scopedFieldHits.join(",") || "none";
    m.authorize_params = authz.join(",");
    out.push({
      id: "M00a",
      title: "M00a: no OAuth app list/create/update route in the v0, v1 or v2 OpenAPI documents; scoped-access fields appear only on the token response",
      status: Object.values(specs).some((s) => s.r.status !== 200) ? "fail" : appMgmt.length === 0 ? "pass" : "fail",
      detail:
        appMgmt.length === 0
          ? `0 app-management operations across v0/v1/v2. Only token-side fields: ${scopedFieldHits.join(", ") || "none"}. v0 document served to an ordinary PAT: ${m.v0_spec_status_pat}. /v1 path drift against the 116-path list of 2026-12-15: +${added.length} (${added.join(", ") || "none"}), -${removed.length}`
          : `app-management operations found: ${appMgmt.join("; ")}`,
      measurements: m,
      evidence: `${lines.join("\n")}\n${fields.join("\n")}\nauthorize query params: ${authz.join(",")}`,
    });

    // ---------- M00b ----------
    const orgs = await req("GET", `${API}/v1/organizations`, { token: pat });
    const orgList = Array.isArray(orgs.json) ? (orgs.json as { slug: string }[]) : [];
    const slug = ctx.orgs.pro ?? orgList[0]?.slug ?? "";
    const probes: [string, string, string][] = [
      ["platform_oauth_apps", "GET", `${API}/platform/organizations/${slug}/oauth/apps`],
      ["platform_oauth_apps_register", "GET", `${API}/platform/oauth/apps/register`],
      ["v1_org_oauth_apps", "GET", `${API}/v1/organizations/${slug}/oauth/apps`],
      ["v1_oauth_apps", "GET", `${API}/v1/oauth/apps`],
      ["v0_organizations", "GET", `${API}/v0/organizations`],
      ["v0_org_entitlements", "GET", `${API}/v0/organizations/${slug}/entitlements`],
      ["v0_org_members", "GET", `${API}/v0/organizations/${slug}/members`],
    ];
    const mb: Record<string, number | string> = { control_v1_organizations: orgs.status };
    const ev: string[] = [];
    for (const [k, method, url] of probes) {
      const r = await req(method, url, { token: pat });
      mb[`${k}_status`] = r.status;
      ev.push(`${k}: ${r.status} ${scrub(r.text, 120)} | ${pick(r.headers)}`);
    }
    out.push({
      id: "M00b",
      title: "M00b: dashboard-internal OAuth app routes and v0 routes with an ordinary PAT (GET only, nothing created)",
      status: orgs.status !== 200 ? "skip" : "info",
      detail:
        orgs.status !== 200
          ? `control GET /v1/organizations HTTP ${orgs.status}; probes uninterpretable`
          : `platform oauth/apps ${mb.platform_oauth_apps_status}, v1 oauth/apps ${mb.v1_org_oauth_apps_status}, v0 organizations ${mb.v0_organizations_status}`,
      measurements: mb,
      evidence: ev.join("\n"),
    });

    // ---------- M00c ----------
    const ss = specs.v1.doc?.components?.securitySchemes as { oauth2?: { flows?: { authorizationCode?: { scopes?: Record<string, string> } } } } | undefined;
    const specScopes = Object.keys(ss?.oauth2?.flows?.authorizationCode?.scopes ?? {}).sort();
    const prmApi = await req("GET", `${API}/.well-known/oauth-protected-resource`);
    const asMeta = await req("GET", `${API}/.well-known/oauth-authorization-server`);
    const prmMcp = await req("GET", `${MCP}/.well-known/oauth-protected-resource/mcp`);
    const sc = (r: { json?: unknown }) => (((r.json as { scopes_supported?: string[] } | undefined)?.scopes_supported ?? []) as string[]).slice().sort();
    const apiScopes = sc(prmApi);
    const asScopes = sc(asMeta);
    const mcpScopes = sc(prmMcp);
    const diff = (a: string[], b: string[]) => a.filter((x) => !b.includes(x));
    const xScopes = [...new Set(Object.values(specs.v1.doc?.paths ?? {}).flatMap((p) => Object.values(p).map((o) => (o as Record<string, unknown>)?.["x-oauth-scope"] as string | undefined)).filter(Boolean))].sort() as string[];
    out.push({
      id: "M00c",
      title: "M00c: OAuth scope inventories (OpenAPI securitySchemes, protected-resource and authorization-server metadata)",
      status: apiScopes.length && mcpScopes.length ? "info" : "fail",
      detail: `database_token_access:read/write declared in the Management API scope list: ${specScopes.includes("database_token_access:read")}; advertised by the MCP server: ${mcpScopes.some((s) => s.startsWith("database_token_access"))}`,
      measurements: {
        openapi_securityScheme_scopes: specScopes.length,
        mgmt_api_prm_scopes: apiScopes.length,
        as_metadata_scopes: asScopes.length,
        mcp_prm_scopes: mcpScopes.length,
        x_oauth_scope_values_in_v1_ops: xScopes.length,
        in_openapi_not_in_mgmt_prm: diff(specScopes, apiScopes).join(",") || "none",
        in_mgmt_prm_not_mcp: diff(apiScopes, mcpScopes).join(","),
        in_mcp_not_in_mgmt_prm: diff(mcpScopes, apiScopes).join(",") || "none",
        as_registration_endpoint: String((asMeta.json as { registration_endpoint?: string } | undefined)?.registration_endpoint ?? "absent"),
        as_grant_types: ((asMeta.json as { grant_types_supported?: string[] } | undefined)?.grant_types_supported ?? []).join(","),
        as_metadata_status: asMeta.status,
        mcp_prm_status: prmMcp.status,
      },
      evidence: `securityScheme scopes: ${specScopes.join(",")}\nx-oauth-scope values on v1 operations: ${xScopes.join(",")}\nMCP prm scopes: ${mcpScopes.join(",")}`,
    });

    // ---------- M00d ----------
    const md: Record<string, number | string> = {};
    const keySets: string[] = [];
    let i = 0;
    for (const o of orgList) {
      const r = await req("GET", `${API}/v1/organizations/${o.slug}/entitlements`, { token: pat });
      const ents = ((r.json as { entitlements?: { feature: { key: string }; hasAccess?: boolean; config?: { value?: number } }[] } | undefined)?.entitlements ?? []);
      const keys = ents.map((e) => e.feature.key).sort();
      const audit = ents.find((e) => e.feature.key === "security.audit_logs_days");
      const scoped = ents.find((e) => e.feature.key === "project_scoped_roles");
      const cls = audit?.hasAccess ? "team-class" : scoped?.hasAccess ? "other" : "free/pro-class";
      const lw16 = keys.filter((k) => /oauth|mcp|partner|scope|token|jit|database_access|trusted|app\b/i.test(k));
      const h = new Bun.CryptoHasher("sha256").update(keys.join(",")).digest("hex").slice(0, 12);
      keySets.push(h);
      md[`org${i}_http`] = r.status;
      md[`org${i}_keys`] = keys.length;
      md[`org${i}_class`] = cls;
      md[`org${i}_keyset_sha12`] = h;
      md[`org${i}_lw16_shaped_keys`] = lw16.join(",") || "none";
      i++;
    }
    md.identical_keysets = new Set(keySets).size === 1 ? "yes" : "no";
    out.push({
      id: "M00d",
      title: "M00d: organization entitlements, drift against the 2026-09-08 audit-integrity count (64 keys per org)",
      status: orgList.length ? "info" : "skip",
      detail: `orgs read: ${orgList.length}; keys per org: ${[...new Set(Object.entries(md).filter(([k]) => /^org\d+_keys$/.test(k)).map(([, v]) => v))].join(",")}; identical key sets: ${md.identical_keysets}`,
      measurements: md,
    });

    // ---------- M00e ----------
    const mem = slug ? await req("GET", `${API}/v1/organizations/${slug}/members`, { token: pat }) : undefined;
    const roles: Record<string, number> = {};
    for (const x of (Array.isArray(mem?.json) ? (mem?.json as { role_name?: string }[]) : [])) roles[x.role_name ?? "?"] = (roles[x.role_name ?? "?"] ?? 0) + 1;
    out.push({
      id: "M00e",
      title: "M00e: member roles in the Team-plan lab org (counts only)",
      status: mem ? "info" : "skip",
      detail: slug ? `roles: ${JSON.stringify(roles)}; Developer present: ${"Developer" in roles}; Read-only present: ${"Read-only" in roles}` : "no org slug (set PVLAB_ORG_PRO)",
      measurements: { http: mem?.status ?? 0, ...Object.fromEntries(Object.entries(roles).map(([k, v]) => [`role_${k}`, v])) },
    });
    return out;
  },
};
export default mod;
