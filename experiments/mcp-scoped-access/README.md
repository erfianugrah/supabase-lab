# mcp-scoped-access

Launch Week 16 (2026-12-08): scoped access for OAuth apps as the Supabase MCP
server enforces it. Two settings on a static OAuth app, "Who approves access?"
= "Each member, for themselves" (member permissions) and "Which projects can it
reach?" = "Let them choose" (project selection), and what the MCP server does
with the grant. Sources (all saved under
`docs/research/raw/2026-12-15-lw16/`): blog
https://supabase.com/blog/scoped-access-for-supabase-mcp, docs
https://supabase.com/docs/guides/integrations/build-a-supabase-oauth-integration/mcp-scoped-access,
https://supabase.com/docs/guides/integrations/build-a-supabase-oauth-integration/scoped-access,
https://supabase.com/docs/guides/integrations/build-a-supabase-oauth-integration/test-scoped-access.
The arm plan is `docs/research/raw/2026-12-15-lw16/mcp-partner-token.md`
(section 3.1); test-id prefix `M`.

Self-provisioning, no OpenTofu state. Today's modules are read-only and need no
project. Needs `SUPABASE_ACCESS_TOKEN` (the lab PAT, injected with `sx`) and
`PVLAB_ORG_PRO` (slug of the Team-plan lab org, M00e only).

```
sx SUPABASE_ACCESS_TOKEN -- env PVLAB_ORG_PRO=<team-org-slug> make surface
```

## Modules

| id | needs | claim |
|---|---|---|
| M00 | PAT | a-e: no OAuth app list/create/update route in the v0, v1 or v2 OpenAPI documents; the dashboard-internal routes refuse a PAT; scope inventories (OpenAPI securitySchemes, protected-resource and authorization-server metadata); organization entitlements for LW16-shaped keys; member roles of the Team-plan lab org |
| M09 | none | read-only half of the default-connection control: the dynamic-client-registration endpoint is advertised and no metadata field offers project selection or member permissions |

## Results so far

Run 2026-12-17 (3 pass, 0 fail, 4 info; `RUNLOG.md`, redacted copy in
`out/2026-12-17/`): the v0, v1 and v2 OpenAPI documents hold no OAuth-app
list, create or update operation (the only scoped-access field is
`project_refs` on the token response), the dashboard-internal route refuses a
PAT, the 64 entitlement keys are identical across the lab's four orgs and none
is shaped like the feature, and the Team lab org has no Developer or Read-only
member. Whether the two toggles are reachable on the lab org is unresolved from
the API side: it needs one look at the OAuth Apps tab. The blog calls the
feature public alpha and the test-scoped-access page calls it private beta.
M09: the MCP server advertises dynamic client registration and no metadata
field offers project selection; an unauthenticated `GET /mcp` answers 401 with
a `resource_metadata` challenge.

## Arms with no module (owner-gated, not run)

| id | blocked on |
|---|---|
| M01 project boundary, account mode | a staging OAuth app with project selection on (dashboard), two projects, one consent click by the org owner |
| M02 project mode and branch parentage | same app as M01, plus one branch on each project |
| M03 `project_ref` is tool exposure only | an OAuth app (any), authorized for all projects; consent click |
| M04 read-only enforcement path | an OAuth app with `database:read` only; consent click |
| M05 role cap | the same app and three members (Owner, Developer, Read-only); the Team-plan lab org has Owner and Administrator only (M00e) |
| M06 live role change and removal | a Developer member and the operator clicking the role change in the dashboard (no member-role route in the PAT-reachable API: M00a) |
| M07 app revoke | consent for Owner and Developer, then the operator revokes the app in Organization settings |
| M08 elicitation re-run | a staging OAuth token; the K07 harness in `governed-starter-kit` for the PAT half |
| M10 scoped PAT as limiter | a dashboard-created scoped PAT (`PVLAB_SCOPED_PAT_*`, as scoped-pats) |

M09's other half (what the default Claude Code login can reach) needs one
interactive login through the default flow on the lab org.
