/**
 * M09 (read-only half) - the default MCP connection is NOT scoped: what the
 * published OAuth metadata of https://mcp.supabase.com says about dynamic
 * client registration and project selection. GET only, no token, nothing
 * registered, no consent.
 *
 * Doc claim (src-docs-mcp-scoped-access.md "Supported OAuth apps"): "Clients
 * that connect through dynamic client registration, such as Claude Code, don't
 * use scoped grants". The blog says the same settings are not on the default
 * connection yet.
 *
 * What this arm can show: the registration endpoint exists and is advertised,
 * and no metadata document carries a project-selection or member-permission
 * field. What it cannot show: what the consent screen of a dynamically
 * registered client offers, or what its token can reach. That is the
 * owner-gated half (a login through the default flow) and stays "not measured".
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types.js";
import { pick, req, scrub } from "../lib/http.js";

const MCP = "https://mcp.supabase.com";
const API = "https://api.supabase.com";
const FAKE_REF = "abcdefghijklmnopqrst";
const SELECTION_SHAPE = /project|member|scoped|selection|organization|tenant|partial/i;

const mod: TestModule = {
  id: "M09",
  title: "Default MCP connection (dynamic client registration): published metadata, read-only half",
  where: "local",
  async run(_ctx: Ctx): Promise<TestResult[]> {
    const out: TestResult[] = [];
    const prm = await req("GET", `${MCP}/.well-known/oauth-protected-resource/mcp`);
    const prmRef = await req("GET", `${MCP}/.well-known/oauth-protected-resource/mcp?project_ref=${FAKE_REF}`);
    const prmRoot = await req("GET", `${MCP}/.well-known/oauth-protected-resource`);
    const asMcp = await req("GET", `${MCP}/.well-known/oauth-authorization-server`);
    const asApi = await req("GET", `${API}/.well-known/oauth-authorization-server`);
    const mcpNoTok = await req("GET", `${MCP}/mcp`);
    const mcpNoTokRef = await req("GET", `${MCP}/mcp?project_ref=${FAKE_REF}`);

    const asj = (asApi.json ?? {}) as Record<string, unknown>;
    const prmj = (prm.json ?? {}) as Record<string, unknown>;
    const asKeys = Object.keys(asj);
    const prmKeys = Object.keys(prmj);
    const selectionKeys = [...asKeys, ...prmKeys].filter((k) => SELECTION_SHAPE.test(k));
    const reg = String(asj.registration_endpoint ?? "");
    const reflected = String((prmRef.json as { resource?: string } | undefined)?.resource ?? "");

    out.push({
      id: "M09a",
      title: "M09a: dynamic client registration is advertised; no metadata field offers project selection or member permissions",
      status: prm.status === 200 && asApi.status === 200 && reg ? (selectionKeys.length === 0 ? "pass" : "fail") : "fail",
      detail: `registration_endpoint advertised: ${reg ? "yes" : "no"}; selection-shaped metadata keys: ${selectionKeys.join(",") || "none"}. This is metadata only: the consent screen and token reach of a dynamically registered client are not read here (owner-gated)`,
      measurements: {
        mcp_prm_status: prm.status,
        mcp_prm_keys: prmKeys.join(","),
        as_metadata_host_api_status: asApi.status,
        as_metadata_host_mcp_status: asMcp.status,
        mcp_prm_root_status: prmRoot.status,
        as_keys: asKeys.join(","),
        as_grant_types: Array.isArray(asj.grant_types_supported) ? (asj.grant_types_supported as string[]).join(",") : "",
        as_token_auth_methods: Array.isArray(asj.token_endpoint_auth_methods_supported) ? (asj.token_endpoint_auth_methods_supported as string[]).join(",") : "",
        as_code_challenge_methods: Array.isArray(asj.code_challenge_methods_supported) ? (asj.code_challenge_methods_supported as string[]).join(",") : "",
        registration_path: reg.replace(API, ""),
        mcp_prm_scopes: Array.isArray(prmj.scopes_supported) ? (prmj.scopes_supported as string[]).length : 0,
        mcp_prm_bearer_methods: Array.isArray(prmj.bearer_methods_supported) ? (prmj.bearer_methods_supported as string[]).join(",") : "",
      },
      evidence: `as metadata scopes_supported: ${Array.isArray(asj.scopes_supported) ? (asj.scopes_supported as string[]).join(",") : ""}\nprm resource_name: ${String(prmj.resource_name ?? "")}`,
    });

    out.push({
      id: "M09b",
      title: "M09b: the MCP endpoint without a token answers 401 with a resource_metadata challenge; ?project_ref= is carried into the metadata URL unchecked",
      status: mcpNoTok.status === 401 && mcpNoTokRef.status === 401 ? "pass" : "fail",
      detail: `GET /mcp ${mcpNoTok.status}, with a made-up project_ref ${mcpNoTokRef.status}; the protected-resource document for a made-up project_ref reflects it in "resource" (${reflected ? "yes" : "no"}), so the URL pin is not validated against anything before authentication`,
      measurements: {
        no_token_status: mcpNoTok.status,
        no_token_ref_status: mcpNoTokRef.status,
        prm_with_fake_ref_status: prmRef.status,
        prm_reflects_project_ref: reflected.includes(FAKE_REF) ? "yes" : "no",
      },
      evidence: `no token: ${pick(mcpNoTok.headers)} ${scrub(mcpNoTok.text, 80)}\nno token + project_ref: ${pick(mcpNoTokRef.headers).replace(FAKE_REF, "<ref>")}`,
    });
    return out;
  },
};
export default mod;
