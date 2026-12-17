# mcp-scoped-access RUNLOG

Chronological record of what was run. Org slugs, project refs, client ids and
keys are not recorded here. The redacted artifact and its facts are in
`out/2026-12-17/` (`run-2026-12-17T00-03-17-749Z.json` plus the `.facts.md`
beside it); the raw run stays in the gitignored `evidence/`.

Terms. "Lab token" is the `SUPABASE_ACCESS_TOKEN` personal access token of the
lab account. "Team lab org" is the Team-plan organization the lab uses for
throwaway work (the module reads its slug from `PVLAB_ORG_PRO`; the variable
name is historical). Sources for the claims under test are the docs and blog
saved under `docs/research/raw/2026-12-15-lw16/` (read 2026-12-15); the arm
plan is `mcp-partner-token.md` there, section 3.1.

## 2026-12-17 - M00 and M09 (n = 1; vantage: operator workstation, local; no project created)

Run `20261217-080317` (UTC 2026-12-17 00:03): 3 pass, 0 fail, 4 info. Both
modules are read-only. Prior art swept first: `rg` over every
`experiments/*/RUNLOG.md` for the OAuth, MCP and scoped-access identifiers
(scoped-pats SP01 measured the PAT-creation surface only; nothing measured the
OAuth-app surface or the MCP server's metadata).

### M00a - OAuth-app management surface (measured, pass)

- The v0 (129 paths), v1 (118 paths) and v2 (67 paths) OpenAPI documents hold
  0 operations that list, create, update or delete an OAuth app. v0 was served
  to the ordinary lab token (HTTP 200). The v1 and v2 documents also answer
  200 without a token.
- The only scoped-access field in any schema is `project_refs` on
  `OAuthTokenResponse_Output`: the grant's project list comes back with the
  token, and there is no operation to set it.
- `/v1/oauth/authorize` takes `organization_slug`, `project_ref` and `resource`
  next to the usual authorization-code parameters.
- Path drift against the 116-path v1 list recorded on 2026-12-15: +2, -0. The
  new paths are `/v1/projects/{ref}/oauth/token` (marked Beta, an RFC 8693
  token exchange of a Vercel Integrations OIDC token) and
  `/v1/projects/{ref}/analytics/metrics`. Neither is an app-management route.

### M00b - dashboard-internal routes with a PAT (info)

`GET /platform/oauth/apps` answers 401 to the lab token. The two guessed `/v1`
OAuth-app routes (an org-scoped and a top-level `oauth/apps`) answer 404.
v0 organization, entitlement and member routes answered 401 to this token.
GET only; nothing was created.

### M00c - scope inventories (info)

The OpenAPI `securitySchemes` scope list has 26 entries and includes
`database_token_access:read` and `database_token_access:write`. The MCP
server's protected-resource metadata advertises 13 scopes and neither of
those two. Reading: the partner-token scopes exist in the Management API's
scope list and the MCP server does not offer them. This is
metadata only; no token was requested with either scope.

### M00d - organization entitlements (info)

4 organizations readable by the lab token, 64 entitlement keys each, identical
key sets across all four (same count as the 2026-09-08 audit-integrity
measurement). No key name matches a scoped-access, project-selection or
OAuth-permission feature, so the toggles are not gated by an entitlement that
this API shows. A feature flag or a per-organization setting outside
`/entitlements` is not excluded.

### M00e - roles in the Team lab org (info)

1 Owner and 1 Administrator. No Developer or Read-only member, so the
role-cap arms (M05, M06) cannot run without a second member.

### M09 - default-connection metadata (measured, pass)

- M09a: the authorization-server metadata advertises a `registration_endpoint`
  (dynamic client registration), and no metadata key offers project selection
  or member permissions. Metadata only: what a dynamically registered client
  sees on the consent screen and can reach after consent is not read here.
- M09b: `GET /mcp` without a token answers 401 with a `resource_metadata`
  challenge, with or without `?project_ref=`. The protected-resource document
  fetched for a made-up `project_ref` carries that value into its `resource`
  field before any authentication: the URL pin is reflected, not validated
  against an existing project at that step. (Whether the later token step
  enforces the pin is M01's question and is not measured.)

### Verdict

M00 (are the two toggles reachable through the API at all, or gated by an
entitlement): unresolved from the API side. There is no app-management
operation in any spec, the dashboard routes refuse a PAT, and no entitlement
key is shaped like the feature. What decides it is one look at the OAuth Apps
tab of the Team lab org. The vendor sources disagree on the release stage:
the launch blog says public alpha and the test-scoped-access page says
private beta.

### Not measured (owner-gated, see README)

M01-M08 and M10: they need an OAuth app with the two settings, a consent
click, and (M05, M06) members in the Developer and Read-only roles. Nothing
here tested whether MCP enforces project selection, branch parentage, the
read-only mode, role caps, revocation or elicitation.

### Cost and cleanup

No project, token or app was created. Nothing to sweep.
