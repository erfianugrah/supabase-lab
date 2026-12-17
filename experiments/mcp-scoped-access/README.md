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

## Owner-gated arms (modules written 2026-12-17, not run)

Each skips with the missing input named until the sitting supplies it. Nothing
secret is in the repo: the client secret, refresh tokens, project refs and
marker values live in one local store,
`~/.local/state/agent-work/mcp-scoped-access/oauth.env` (mode 0600, local only,
see `lib/oauth.ts`). A refresh rotates the refresh token; the lib writes the new
one back, so run modules one at a time.

| id | needs | claim |
|---|---|---|
| M01 | client, Owner consent with A only, A and B | account-mode MCP and the Management API cannot reach B; `list_projects` names A only; token `project_refs` is `[A]` |
| M02 | M01, plus branches for the branch row | `?project_ref=B` 403 at connect with no `insufficient_scope`; project mode on A hides account tools; A's branch follows A, B's branch 403 and the error does not name B |
| M03 | Developer consent, all projects | on `?project_ref=A`, tools absent from `tools/list` called by name (recorded); the same token reaches B on `/mcp` and `?project_ref=B` |
| M04 | Owner consent; `readgrant` consent for arm a | `database:read`-only grant refuses writes without the flag; `read_only=true` refuses writes, escape attempts and write-class tools by name |
| M05 | Owner and Developer consents (Read-only if one was approved) | same battery per role, response class per call (tool error vs 403 + WWW-Authenticate) |
| M06 | Developer consent, operator clicks | polled allowed call across lower / restore / remove; seconds to effect against typed click times |
| M07 | Owner and Developer consents, operator revoke | held access tokens via MCP and the Management API across the revoke, then refresh; kills the stored grants, run last |
| M10 | `PVLAB_SCOPED_PAT_A` (dashboard PAT, A, database read) | M01's battery with the PAT as Bearer, plus a refused write |
| M08 | not written | elicitation re-run on an OAuth token: reuse K07 (`governed-starter-kit`) with the bearer swapped |

M09's other half (what the default Claude Code login can reach) needs one
interactive login through the default flow on the lab org.

## Batch 2 sitting

Order from the 2026-12-17 checklist (card work-supabase-lab#404). Every command
runs from this directory under `sx SUPABASE_ACCESS_TOKEN -- env PVLAB_ORG_PRO=<team slug>`.

1. Owner invites a Developer and a Read-only member to the Team lab org.
2. Owner creates a STAGING OAuth app (settings are one-way): scopes
   `projects:read database:read database:write edge_functions:write secrets:read environment:write`,
   callback `http://localhost:54321/callback`. Record whether "Who approves
   access?" and "Which projects can it reach?" render. Absent: support ticket
   with the client id, M01-M07 stop. Present: "Each member, for themselves" and
   "Let them choose". Put the client id and secret into the store without
   printing them: `secretctl set dotenv:<store>#PVLAB_MCPOA_CLIENT_SECRET --from <src>`
   (and `#PVLAB_MCPOA_CLIENT_ID`).
3. `make projects-up` (A and B with marker tables), `make projects-branches` (paid).
4. Consents, each in that member's browser: `make consent ROLE=owner` (select A
   only), `make consent ROLE=dev` (all projects), `make consent ROLE=readonly
   NOSTORE=1` (expected blocked at consent: record the screen),
   optionally `make consent ROLE=readgrant` (a second app or scope set with
   `database:read` only, for M04a).
5. `make batch2` (M01-M05, M10).
6. `make m06` (Developer polled; lower, restore, remove; type UTC times).
7. Scoped PATs for M10 / T arms; dashboard reads for T06, SS19, RT13.
8. `make m07` last (revoke the app; type the UTC time).
9. `make projects-down`; delete the store's refresh tokens.
