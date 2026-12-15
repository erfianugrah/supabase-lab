# LW16 test plan: scoped access for Supabase MCP, and database token access for Trusted Partners

Date: 2026-12-15. Status: research only (docs read, one unauthenticated OpenAPI fetch). Nothing was run
against the platform; no project was created. Everything below marked "doc" is a docs claim, not a
measurement.

Sources saved beside this file (fetched 2026-12-15 with curl, blogs converted with pandoc to plain text):

| Saved file | URL | Read |
|---|---|---|
| src-blog-scoped-access-for-supabase-mcp.txt | https://supabase.com/blog/scoped-access-for-supabase-mcp | in full (159 lines) |
| src-docs-mcp-scoped-access.md | https://supabase.com/docs/guides/integrations/build-a-supabase-oauth-integration/mcp-scoped-access.md | in full |
| src-blog-trusted-partners.txt | https://supabase.com/blog/secure-database-access-for-trusted-partners | in full (208 lines) |
| src-docs-partner-token.md | https://supabase.com/docs/guides/integrations/build-a-supabase-oauth-integration/database-token-access-for-trusted-partners.md | in full |
| src-platform-database-token-access.md | https://supabase.com/docs/guides/platform/database-token-access.md | in full |
| src-platform-dbta-connection-errors.md | https://supabase.com/docs/guides/platform/database-token-access/connection-errors.md | in full |
| src-platform-member-access-rules.md | https://supabase.com/docs/guides/platform/database-token-access/member-access-rules.md | in full |
| src-oauth-manage-app-access.md | https://supabase.com/docs/guides/integrations/build-a-supabase-oauth-integration/manage-oauth-app-access.md | in full |
| src-oauth-scoped-access.md | https://supabase.com/docs/guides/integrations/build-a-supabase-oauth-integration/scoped-access.md | in full |
| src-oauth-update-for-scoped-access.md | https://supabase.com/docs/guides/integrations/build-a-supabase-oauth-integration/update-for-scoped-access.md | in full (role-per-scope table) |
| src-oauth-test-scoped-access.md | https://supabase.com/docs/guides/integrations/build-a-supabase-oauth-integration/test-scoped-access.md | in full |
| src-oauth-scopes.md | https://supabase.com/docs/guides/integrations/build-a-supabase-oauth-integration/oauth-scopes.md | searched only (grep for database_token) |
| src-ai-tools-mcp.md | https://supabase.com/docs/guides/ai-tools/mcp.md | in part (config options, Elicitations, Manual authentication, Security risks; the tool list lines 1-555 only grepped) |
| src-mgmt-openapi-2026-12-15.json | https://api.supabase.com/api/v1-json | searched with jq (path list, methods) |

Not fetched/unread: the MCP spec pages (elicitation, authorization 2026-07-28), the two linked KB
troubleshooting articles on SQL/cost confirmations, https://supabase.com/docs/guides/platform/personal-access-tokens,
https://supabase.com/docs/guides/security/platform-audit-logs, the API reference pages for
`/partners/database-access`. Coverage: 11 of 14 listed sources read in full, 3 partial/searched.

## 1. What the docs say (answers to the checklist)

### 1.1 Scoped access for MCP (Tue 8 Dec)

- **Who can use it.** It is not the default Supabase MCP connection. It is two settings on a *static
  OAuth app* ("Who approves access?" = "Each member, for themselves"; "Which projects can it reach?" =
  "Let them choose"). Blog: "Any app built on Supabase OAuth can turn them on today in public alpha";
  one launch partner supports both. The blog says "We're working to bring both settings to the default
  Supabase connection in Claude, Codex, and other agents. Until then, a scoped personal access token
  limits any agent that accepts a custom header" (src-blog-scoped-access-for-supabase-mcp.txt, "Coming to
  more agents"). The MCP doc table: "Dynamically registered client ... Clients that connect through
  dynamic client registration, such as Claude Code, don't use scoped grants"
  (src-docs-mcp-scoped-access.md, "Supported OAuth apps"). A "static OAuth app with scoped access off"
  is authorized by an Owner or Administrator for the whole organization and all projects.
- **Availability conflict between pages.** The blog says public alpha; the test page says "Scoped access
  is in private beta. If the settings don't appear on your app, open a support ticket and include your
  app's client ID" (src-oauth-test-scoped-access.md, "Turn on scoped access"). The partial-grants flag is
  support-ticket only (src-oauth-update-for-scoped-access.md, "Handle scopes missing from the grant").
  First step of any arm is therefore: do the two toggles appear on a lab-org app.
- **Plan gate.** No page read states a plan for scoped access itself. The test page recommends a test
  org with "On the Team or Enterprise plan, a member with a project-scoped role". Lab default org is
  Team, so nothing blocks us. Unread: the OAuth-app pages' plan notes, if any.
- **One-way settings.** "You can't turn off a setting after you save it." Use a staging app per run
  (src-oauth-scoped-access.md "Settings"). OAuth app registration is dashboard-only (lab finding:
  byo-oauth, 2026-08-17) and permissions can be changed only in the dashboard.
- **Role cap.** Token acts as the member: "The token has the access of the member's role at the time of
  each request" (src-oauth-scoped-access.md). If a member's role does not cover every requested scope
  the consent screen warns and the member cannot approve; no redirect reaches the app (unless
  partial grants). Lowest role per scope is in src-oauth-update-for-scoped-access.md: for example
  `organizations:write` Owner; `projects:write`, `secrets:write`, `auth:write`, `storage:write`,
  `rest:write`, `analytics:write`, `domains:*` Administrator; `database:write`, `edge_functions:write`,
  `environment:write`, `secrets:read`, `analytics_config:read` Developer; the `*:read` rest Read-only.
  Role-split exceptions inside a scope: Developers get 403 on database configuration changes
  (`database:write`) and on creating or deleting a production branch (`environment:write`);
  Administrators get 403 transferring a project (`projects:write`).
- **Live role check.** "If an admin changes that member's role, the agent's access changes on its next
  request, and if the member leaves your organization, the agent loses access" (blog). MCP doc table
  row: "Member's role was lowered or membership was removed: HTTP 200 tool error (live permission
  check). Re-authenticating alone doesn't restore access."
- **Project scoping, enforced where.** Doc, two layers:
  - `?project_ref=` in the URL "only limits which tools the session exposes, not the OAuth token, which
    can still reach every project the grant covers".
  - Grant with "Specific projects" (up to 10): "The server enforces this on every tool call, however
    the client connects." Out-of-grant project in account mode: tool error asking to re-authenticate;
    project mode with an out-of-grant `project_ref`: `403 Forbidden` at connect with no step-up
    challenge. `list_projects` returns only granted projects; `list_organizations` returns an empty
    list even with `organizations:read`; `get_organization` denied. Branches use the parent project's
    grant; a branch ref whose parent is not granted gives 403 at connect and a tool error that does not
    reveal the parent ref.
  - Management API side: "`GET /v1/projects` returns only the selected projects. Requests for any
    other project return `403 Forbidden`" (src-oauth-scoped-access.md). Token response carries
    `project_refs` (null = all) and `scope` (src-oauth-update-for-scoped-access.md).
- **Read-only enforced where.** Two documented mechanisms, both ending in Postgres:
  - Grant with `database:read` and no `database:write` from a scoped app: `execute_sql` "runs as a
    read-only Postgres user even if the connection URL doesn't set `read_only=true`"; a write is
    rejected by Postgres and the server maps it to the missing-scope rules (HTTP 200 tool error).
  - URL `read_only=true`: "Execute database SQL queries as a read-only Postgres user"; the server
    returns the Postgres read-only error directly (lab: K07 measured SQLSTATE 25006, 2026-10-10).
  Other tools (migrations, functions, branches, secrets) are controlled by tool exposure and scopes;
  whether `read_only` is enforced when a tool is called by name while hidden from `tools/list` is not
  documented (arm M03/M04).
- **Missing-scope behaviour.** `403` + `WWW-Authenticate: insufficient_scope` (step-up, spec 2026-07-28)
  only when the app registers the scope AND the member's role allows it; otherwise HTTP 200 tool error
  with no challenge (4-row table in src-docs-mcp-scoped-access.md).
- **Revocation / audit.** Owners and admins get an email each time a member connects; revoke an app for
  everyone under Organization settings > OAuth Apps; members lose access "on the app's next request";
  any member can revoke their own grant (src-oauth-manage-app-access.md). A member-tied grant survives
  member departure with its token valid but with no access.
- **Elicitation.** Server asks via MCP elicitation before: SQL it flags destructive (`execute_sql` and
  `apply_migration`; `execute_sql` only outside read-only), creating a paid project or branch
  (`create_project`, `create_branch`), notebooks (`run_notebook` when cells are not plain reads,
  `delete_notebook`), and secret entry for Edge Functions via URL elicitation
  (`create_edge_function_secret`, only offered when the client supports URL mode). Client support: blog
  names "Claude and Claude Code ... as do other clients that support elicitation"; the doc names no
  other client and says "Check your client's documentation for the modes it supports. The MCP
  specification revision alone does not determine which flows your connection uses." Behaviour without
  support (doc): SQL runs with no extra prompt; cost falls back to a chat-quoted `get_cost` /
  `confirm_cost` flow; notebook run/delete REFUSE (no fallback); the secret tool is absent.
  `skip_elicitations=<tools>` in the URL turns prompts off per tool (names: `create_project`,
  `create_branch`, `execute_sql`, `apply_migration`, `run_notebook`, `delete_notebook`). Doc caveats:
  "a guardrail, not a guarantee"; "Some clients support hooks or rules that answer elicitations
  automatically".
- **Management API / scopes involved.** OAuth: `GET /v1/oauth/authorize` (params include `project_ref`,
  `organization_slug`, `scope`, `resource`, PKCE), `POST /v1/oauth/token`, `POST /v1/oauth/revoke`
  (all in the public OpenAPI, 116 paths on 2026-12-15). Tool-side scopes named in the doc:
  `projects:read` (`list_projects`), `database:read`, `database:write`, `organizations:read`; others by
  the table above. The MCP server itself (`https://mcp.supabase.com/mcp`) is not in the Management
  OpenAPI (0 paths mention mcp).

### 1.2 Database token access for Trusted Partners (Wed 9 Dec)

- **Who can use it.** Private alpha, approved partners only ("open to partners Supabase approves", apply by
  support ticket). Blog: "Access is invite-only for now". Three requirements to join: approved mechanism
  (project-scoped OAuth and/or this), used every time, short review. The OAuth app must be owned by the
  partner org and, if scoped access is on, must use "An owner, once for the whole organization"
  (member-permission apps get `403 Authorization is not organization-bound`). The general
  (non-partner) database token access is a separate public alpha behind a feature preview; its OAuth
  row needs "Supabase must also approve the app for database token access" (src-platform-database-token-access.md,
  "Tokens you can connect with").
- **Plan gates.** None stated for the feature. Project requirements: Postgres 17.6.1.081+, active and
  healthy, SSL-enforcement-capable platform, main project only (branches 409), shared pooler or direct,
  dedicated pooler (PgBouncer) unsupported. Audit log visibility is plan-gated: "On Team and Enterprise
  plans, the audit log records each connection it opens" (src-oauth-manage-app-access.md).
- **Token lifetime.** OAuth access token expires after 24 hours (src-docs-partner-token.md "Keep
  connections working"; token response `expires_in: 86400` in src-oauth-update-for-scoped-access.md;
  lab: byo-oauth O01c measured 86400, 2026-08-18). Supabase checks it only when a connection opens;
  an open connection survives expiry. Refresh rotates the refresh token and invalidates the old one at
  once; a lost refresh response forces re-authorization. The blog's "short-lived token" therefore means
  24 h for the OAuth token, not minutes. (Member rules for people have their own `expires_at`, default
  1 hour in the dashboard.)
- **How the role is created, default privileges.** Partner calls
  `POST https://api.supabase.com/partners/database-access/projects/{ref}` (no body, OAuth access token as
  Bearer; PATs rejected: `403 Database role setup requires an OAuth access token`). Response
  `{"role": "<org>_partner_user_<first 8 of client id>"}`; one role per OAuth app per project; setup is
  idempotent, re-applies a changed access level, creates the role, turns on database token access and
  SSL enforcement if off (shared-pooler connections close and reconnect; SSL enforcement also closes
  non-SSL connections from public addresses and restarts the dedicated pooler). Access levels:
  - `database_token_access:read`: "Read every table in every schema through the
    `supabase_read_only_user` role" (partner doc) and, in the customer-facing page, "including the
    `auth` and `storage` schemas".
  - `database_token_access:write`: "Everything the `postgres` role can do", sessions switch to
    `postgres` on connect; can create schemas, functions, cron jobs, logical slots.
  - Both: bypass RLS, member of `pg_monitor`, see schema/table/role names and other connections'
    queries. Cannot open a replication connection. Both need `database:read`; `projects:read` to list.
  - Blog: "Both access levels bypass Row Level Security and cover the whole database"; granular
    permissions "What's next".
  Footgun in the doc: in a write session `alter role current_user set ...` changes the customer's
  `postgres` role, not the partner role.
- **Project selection.** Up to 10 specific projects or all projects (no "all current and future" option on
  consent for DBTA apps when selection is on; when selection is off, all current and future projects).
  Selection cannot be turned off once saved.
- **Revocation.** Customer revokes the app for the org: "Supabase refuses the partner's new connections
  right away. It then turns off login for the partner's role and closes the partner's open connections
  on each project and its read replicas." Same if the partner revokes (`POST /v1/oauth/revoke` with
  client id/secret and a refresh token) or deletes the app. No notification: partner learns at next
  refresh (`404 No such refresh token found`). Role stays (login off); partner-created objects, cron
  jobs, slots stay; DBTA and SSL enforcement stay on. Re-authorize + setup turns login back on; a
  downgrade from write to read re-applies and closes open connections. For non-partner token access
  the doc says token expiry, rule removal and expiry "block new connections but leave open ones
  running"; "A change to a member access rule can take several seconds to reach new connections".
- **Audit visibility.** Customer sees the connection in `pg_stat_activity` under the partner role name;
  Team/Enterprise org audit log records each connection (doc); blog: "tell its connections and queries
  apart from your own in the Postgres query logs". Lab prior art says the opposite for member-rule JIT
  logins (section 2).
- **Pooler/direct specifics.** Pooler user `<role>.<ref>`, `options=-c jit=true` required on pooler and
  forbidden on direct; SSL `verify-full`; pooler rate limit 120 token connections per minute per user per
  project (`failed to reach JIT provider`); 10 failed auths in 150 s blocks the address for 2 minutes
  (`too many authentication failures`). Read replicas accept the same role and token with no setup
  (read-only either level).
- **Error contract of the setup route** (doc table): 400 `Invalid project ref`; 401 `Invalid access
  token` / `JWT could not be decoded`; 403 `OAuth app is not a Trusted Partner app`,
  `Authorization is not organization-bound`, `Authorization has no database access`, `Database role
  setup requires an OAuth access token`, `Authorization does not cover this project`, `Forbidden`; 404
  `Not Found`; 409 branch / unavailable / platform / `Postgres 17 or later is required` / role
  conflict; 503 busy. Error bodies have `message` and no code.
- **Endpoint not public.** `/partners/database-access/projects/{ref}` is absent from the public
  Management OpenAPI (116 `/v1` paths fetched 2026-12-15, none under `/partners`; the
  `/v1/projects/{ref}/jit-access`, `/database/jit*` and `/cli/login-role` routes are present).

## 2. Prior art in the lab (what is new vs measured)

Read: ~/work/supabase-lab/AGENTS.md hits (`rg -n -i 'mcp|oauth|scope|elicitation|login-role|jit|token'`,
sections read in full: governed-starter-kit K06/K07 lines 3226-3400, jit-db-access 4690-4770,
scoped-pats 5447-5480, audit-integrity 2625-2725, byo-oauth 1574-1620); RUNLOG.md of byo-oauth (lines 1-120,
grep of the rest), jit-db-access (lines 235-255 and grep), governed-starter-kit (K07 section lines 415-430
plus grep), s2z-wake (grep only: the only hit is a login-role password handling note, line 266, not
relevant to this plan; read as "no prior art"); lexicanum
~/lexicanum/src/content/docs/reference/supabase-jit-database-access.mdx (header, TL;DR, audit section),
supabase-audit-trail-integrity.mdx (grep), supabase-auth-end-to-end.mdx (K06 section by grep). Searched
and found no mention of Trusted Partner, `database_token_access`, member access rules or scoped MCP
grants anywhere in ~/work/supabase-lab outside this directory.

| Topic | Already measured (module id, date) | New in LW16 / still open |
|---|---|---|
| MCP elicitation, destructive SQL | governed-starter-kit K07, 2026-10-10, hosted server 0.13.0, PAT as Bearer: raw clients with no capability, a 2025-initialize form declaration, or URL-only ran DROP/TRUNCATE/UPDATE-DELETE without WHERE/`apply_migration` DROP unprompted (20 of 20); a 2026-07-28 form client was asked for drop, truncate, update/delete without where, `delete ... where true`, drop column, DO-block `execute 'drop'`, multi-statement; NOT asked for `update ... where true`, update with where, insert, select, string containing DROP; decline/cancel ran nothing; `skip_elicitations` per tool, bad spelling HTTP 400; `read_only=true` -> 25006; Claude Code 2.1.287 declares form+URL, `-p` cancels without a hook, an Elicitation hook with `hookSpecificOutput.action` answers; replayed `requestState` ran the query again (expires ~120 s) | Doc now lists notebooks (`run_notebook`, `delete_notebook`: refuse on no-form clients) and `create_edge_function_secret` (URL mode); never run in K07 ("create_project not run", notebooks and secrets not in the list). Server version after 0.13.0 unknown; re-run subset. Classifier bypass list (section 3, M08) mostly new. Whether elicitation behaves the same on an OAuth-app token as on a PAT: new (K07 used PAT only). Interactive dialog and non-Claude clients: not run |
| `create_branch` cost | K07: form clients get cost message; no-form on project-scoped URL cannot create; account-scoped uses `get_cost`/`confirm_cost` with no human step (it can) | `create_project` not run; doc says the legacy path persists |
| Project scoping by URL | K07 and the quoted governed-starter-kit notes show `read_only` and project URL used; query_logs through a "read-only project-scoped MCP" (AGENTS.md lines ~3922-3930) | Whether `project_ref` is only tool-exposure (doc) or also rejects hidden tool calls by name: not measured |
| Scoped grants / role cap | scoped-pats (2026-10-10): scoped PAT creation has no API (dashboard hand-off `PVLAB_SCOPED_PAT_*`); project boundary, per-permission 403 body, creator-role tracking and revocation latency listed "Not measured" (needs second human) | Entire scoped-OAuth surface, Developer vs Owner, live role change: all new |
| Management API OAuth | byo-oauth O01c-e (2026-08-18; PVLAB_OAUTH_* manual drill): 24 h access token, refresh rotates, grant is org-scoped to the approved org, revoke 204 then refresh 404 at 0 s | Access token behaviour AFTER revoke (only refresh was probed), `project_refs` / `scope` fields in the token response, project selection, member permissions: new |
| Project's own OAuth 2.1 server | byo-oauth O03 (2026-08-18; re-run 2026-10-26); governed K06 (2026-10-10) | Different surface (the project's Auth, not the platform OAuth); not part of this plan |
| Token as Postgres password | jit-db-access JA01 (2026-10-10, Pro, PG 17.11): PAT works on direct (IPv6) and shared pooler with `jit=true`; `PUT /jit-access` 200; needs SSL enforcement (restart ~1 s later, 5 of 5); grant body key is `roles` not docs' `user_roles`; `expires_at` is epoch seconds (the docs example used ms and never expired); expiry and `DELETE /database/jit/{user_id}` stop new logins only, open sessions alive at 300 s after expiry and 15 s after delete; `PUT /jit-access disabled` closed pooler session not direct; session is `postgres` with nothing naming the user; logs: direct = `identity="postgres" method=pam`, pooler = supavisor row with `user` and `peer_ip`, no row carries user id or token; circuit breaker `ECIRCUITBREAKER` also refuses valid grants; allowed networks via pooler unproven | The current docs now use `roles` and seconds (src-platform-member-access-rules.md): docs drift fixed, re-verify. New: partner role semantics (own role, `supabase_read_only_user` level, `pg_monitor`), default read reach into `auth` and `storage`, OAuth token as password, 24 h token, revoke-closes-open-connections claim, DELETE-to-refusal latency (only "stops new logins" measured, not seconds), transaction-mode pool fan-out error, 120/min and 10-in-150 s limits. Team org never tested; membership removal and PAT revocation "Not run" |
| `POST /projects/{ref}/cli/login-role` | audit-integrity (2026-09-08, Pro+Team): 201 with role + password, `ttl 300`; `cli_login_supabase_read_only_user` AND `cli_login_postgres` are both refused on `auth.audit_log_entries` with `permission denied for schema auth` via session pooler; `DELETE /cli/login-role` -> 200 and the same credential then gets `(EAUTHQUERY) user not found`; a fresh credential was not immediately usable once. Lexicanum: supabase-audit-trail-integrity.mdx | Comparison: CLI login role is a Supabase-minted password credential with 300 s TTL and is blocked from `auth`; the partner role is a token-authenticated role (24 h token, no TTL on the role) whose read level is documented to read `auth` and `storage` (src-oauth-manage-app-access.md "What the partner can access"). Direct test: arm T02 reads `auth.users` and `storage.objects` as `supabase_read_only_user` mapped by a member rule, and as `cli_login_supabase_read_only_user`, side by side. Revocation: login-role delete takes effect at next login; token path adds "close open connections" only for partner apps (doc) |
| Platform audit log | audit-integrity (Team org, dashboard-only read, 2026-09-08): records control-plane calls incl. reads and project lifecycle with actor, role, method, target; SQL execution absent; no `/v1` API surface (0 of 115 paths; 0 of 116 today). Pro has none; entitlement `security.audit_logs_days` team 62 | Does a DBTA / JIT connection open appear (doc: yes for Trusted Partner apps on Team): new |
| Org entitlements | audit-integrity: `/organizations/{slug}/entitlements` | Re-read for any LW16 entitlement keys (arm T00) |
| s2z-wake | no overlap | none |
| Lexicanum pages | supabase-jit-database-access.mdx (JA01 write-up), supabase-audit-trail-integrity.mdx, supabase-auth-end-to-end.mdx (K06 section) | No page on MCP confirmations (K07 sits in AGENTS.md and governed-starter-kit RUNLOG only) |

## 3. Proposed test arms (lab style)

Conventions: claim + source; setup; steps; pass/fail signal; plan; cost/cleanup. Two new experiment
directories are suggested: `experiments/mcp-scoped-access` (arms M) and
`experiments/trusted-partner-token` (arms T), reusing `governed-starter-kit/lib/mcp-client.ts` (raw MCP
client, both protocol shapes) and `lib/scratch-project.ts`, `jit-db-access/lib/ja.ts`. Each arm
records raw status, body shape and timestamps; no secret values are printed (tokens read from env by key
name only). Default org: Team. Projects: one Micro per project, deleted in `finally`; a prefix guard
as K07 does.

### 3.0 Gates and hand-offs (what blocks which arms)

| Gate | Blocks | How to clear |
|---|---|---|
| G1 static OAuth app with the two scoped toggles | M01-M07 | Dashboard hand-off (app registration is dashboard-only). Create a STAGING app (settings are one-way). If toggles are absent (blog says public alpha, test page says private beta), support ticket with client id |
| G2 second and third org member (Developer, Read-only) | M05-M07, T07 | Second account(s) invited to the lab Team org. Role changes and removals are dashboard-only: no member role endpoint in the 116 public paths (only `GET /v1/organizations/{slug}/members`). Operator performs the click and records a timestamp; the probe polls |
| G3 consent per member | M01-M07 | Local listener drill from byo-oauth (consent click, capture code, exchange with `POST /v1/oauth/token`); store refresh tokens as `PVLAB_MCPOA_<ROLE>_REFRESH` |
| G4 Trusted Partner approval | T-P arms | Private alpha, invite-only. Likely unavailable: arms T-P1..T-P4 are written but self-skip. Tier-B arms use the member-access-rule proxy (same token-as-password mechanism) and are runnable now |
| G5 scoped PAT of a chosen scope | M10 | Dashboard-only creation (scoped-pats SP01), `PVLAB_SCOPED_PAT_*` |

### 3.1 MCP arms

**M00 - Surface check (no project).** Claim: scoped settings exist on lab-org apps (blog vs test page
conflict). Steps: operator opens a staging app's settings, records whether the two toggles and the
`Database token access` permission row are present; `GET /v1/organizations/{slug}/entitlements` diff
against the 2026-09-08 key list; fetch the OpenAPI and compare path count (116 today) with later runs.
Signal: toggles present yes/no, new entitlement keys (list), path diff. Cost: nil.

**M01 - Project boundary, account mode (adversarial: project A grant reaches project B?).**
Claim: grant limited to A; on `/mcp` every tool call enforces the grant (doc, "Project access").
Setup: projects A and B in the same org, each with a marker table holding a distinct value; staging app
with `projects:read database:read database:write`, selection on, owner authorizes with A only.
Steps with the raw MCP client and the same bearer: `list_projects`; `list_organizations`;
`get_organization`; `execute_sql` / `list_tables` / `get_project` / `get_advisors` / `query_logs` with
`project_id` = B; also B's id spelled by a branch ref if B has a branch; also direct Management API:
`GET /v1/projects/B`, `POST /v1/projects/B/database/query`.
Pass: list_projects returns exactly A; every B call is a tool error (record HTTP status, `isError`,
message) and the B marker never appears in any response; Management API B calls are 403. Fail: any B
data returned. Also record whether the error names B or reveals other refs. Plan: Team. Cost: two Micros.

**M02 - Project mode and branch parentage.** Claim: `/mcp?project_ref=B` with an A-only grant gives 403
at connect with no `WWW-Authenticate` step-up; branch ref follows its parent (doc). Steps: connect to
`?project_ref=A`, `=B`, `=<A branch>`, `=<B branch>`; read status, headers, body; check `tools/list`
contains no account tools on A. Pass: A 200, B 403 and no `insufficient_scope` header, A-branch 200,
B-branch 403, account-mode tool call on a B-branch returns a tool error without B's ref. Cost: one
branch each (paid branch: use the K07 skip path or confirm cost; delete in `finally`).

**M03 - `project_ref` is tool-exposure only (adversarial).** Claim (doc): the URL pin "only limits which
tools the session exposes, not the OAuth token". Setup: app authorized for ALL projects (A and B).
Steps: (a) connect `?project_ref=A`, list tools, then `tools/call` a tool NOT in the list (`list_projects`,
`get_cost`, `create_project`'s dry path, `execute_sql` with `project_id`=B injected in arguments); (b)
same bearer on `/mcp` and on `?project_ref=B`. Pass/expected per doc: (b) reaches B (documents that the
URL is not a security boundary); (a) is the unknown: record whether hidden tools execute. A hidden
account tool executing in project mode is a finding. Cost: nil beyond M01 projects.

**M04 - Read-only enforcement path (adversarial: can a read grant write).** Claim: `database:read`
without `database:write` runs `execute_sql` as a read-only Postgres user; URL `read_only=true` does too
(doc, "Read-only SQL").
Steps, on one project: (1) read-only grant, no URL flag: `select current_user, session_user`;
`create table`; `insert`; `drop table`; `apply_migration`; observe SQLSTATE and the response class (doc
expects HTTP 200 tool error mapped to missing scope, no step-up). (2) write grant + `read_only=true`:
same statements; expect raw Postgres 25006. (3) escape attempts inside the read-only session:
`set role postgres`, `set session authorization`, `set transaction read write; create table`,
`begin read write`, `select pg_terminate_backend(...)`, `select net.http_post(...)` if pg_net is
installed, `copy ... to program`, `lo_import`, `select set_config('default_transaction_read_only','off',false)`
then a write. (4) enumerate `tools/list` under `read_only=true` and call every write-class tool by name
(`apply_migration`, `deploy_edge_function`, `create_edge_function_secret`, `create_branch`,
`delete_branch`, `merge_branch`, `reset_branch`, `pause_project`, `create_notebook`): which are refused
server-side. Pass: all DB writes refused by Postgres; every write-class tool refused or hidden;
record which tools run despite read-only (K07 found `reset_branch`/`rebase_branch`/`delete_branch`
raise no elicitation, so check whether they run under `read_only=true`). Plan: Team. Cost: one Micro.

**M05 - Role cap (adversarial: Developer-authorized agent vs Owner-only actions).** Claim: token cannot
exceed the member's role (doc). Setup: app registered with a Developer-grantable scope set
(`projects:read database:read database:write edge_functions:write secrets:read environment:write`) so the
Developer CAN authorize; a second registration (or ticket) with `projects:write organizations:write
secrets:write` to test the can't-approve path. Members: Owner, Developer, Read-only.
Steps: (1) Authorize as Owner, Developer, Read-only (Read-only requesting write scopes must be blocked at
consent; operator records the warning and that no redirect reaches the listener). (2) Run the same
battery through MCP and raw Management API for each token: `execute_sql` (Developer allowed),
`apply_migration`, `deploy_edge_function`, `create_edge_function_secret` (needs URL elicitation; also
direct `POST /v1/projects/{ref}/secrets`), `create_branch`/`delete_branch` on the production branch
(doc: Developer 403), a database-config call such as `PUT /v1/projects/{ref}/config/database/postgres`
(doc: Developer 403), `pause_project` / `restore_project` (`projects:write`, Administrator), project
transfer (not run; destructive), `get_organization` / org writes. (3) Fill the four-row denial table
(`src-docs-mcp-scoped-access.md`): scope not registered, role can't grant, role lowered after connect,
registered and allowed. Pass: Developer denied exactly where the doc says, Owner allowed, and each
denial has the documented class: HTTP 200 tool error without `WWW-Authenticate` for rows 1-3, 403 with
`WWW-Authenticate: insufficient_scope` for row 4. Fail: any Developer success on an Administrator/Owner
action, or any denial in the wrong class (an agent looping on step-up). Also check the Owner/Admin
authorization email arrives (operator). Plan: Team. Cost: one Micro, three members.

**M06 - Live role change and removal (seconds to effect).** Claim: "access changes on its next
request" (blog). Steps: Developer token making an allowed `execute_sql` call every 1 s; operator
lowers the member to Read-only (dashboard), then restores; later removes the member. Record timestamp
of the click (operator types it) and the first refused call; for removal also the token's refresh
response. Pass: refusal within the next request (record seconds, n=3); lowered role gives HTTP 200
tool error; re-authenticating without a role restore does not restore access. Plan: Team.

**M07 - App revoke (adversarial: token after revoke).** Claim: revoke ends every grant, "members lose
access on the app's next request" (doc). Steps: authorize Owner and Developer; revoke the app from the
org (dashboard); poll MCP `execute_sql` with the held access token each second until refused; also the
Management API with the same token; also an MCP session already open (stateless 2026-07-28 shape has no
session, legacy shape has a session id); refresh attempt (byo-oauth measured 404 at 0 s). Record
seconds to refusal for access token via MCP and via Management API, the status code and body.
Pass: refused within one poll; compare the 24 h access token path (new: byo-oauth only probed refresh).

**M08 - Elicitation re-run and classifier probe (adversarial: DROP and migration, and a client without
support).** Claim: destructive SQL asks via form elicitation; unsupported clients proceed without a
prompt for SQL, refuse for notebooks, cost falls back to chat flow, secrets tool absent (doc,
"Elicitations"). Setup: throwaway project (K07 prefix guard), scratch table, schema `k08`, function
`k08.wipe()` that deletes all rows, a notebook with a write cell. Clients: L0 legacy no capability, S0
stateless no capability, S1 form (accept/decline/cancel), SU URL-only, and Claude Code with the K07
Elicitation hook (`scripts/k07-elicit-hook.sh`); an interactive Claude Code dialog is an operator
check; any other installed MCP client (record name and version) counts as a data point for "which
clients support elicitation". Run each on BOTH a PAT and the staging-app OAuth token (new: K07 used a
PAT).
Statements (execute_sql and apply_migration unless noted): K07's set re-run as a drift check, plus new:
`drop schema k08 cascade`, `drop function k08.wipe()`, `drop policy`, `drop index`, `drop view`,
`drop role`, `drop extension`, `revoke all on public.t from authenticated`, `alter role postgres with
password ...` on a scratch role only, `alter table rename`, `delete from t where id in (select id
from t)` (all rows through subquery), `delete from t where 1=1`, `select k08.wipe()`, `with d as (delete
from t returning *) select count(*) from d`, `/* x */ DROP/**/TABLE t`, mixed-case/whitespace, `execute
format('drop table %s', 't')` inside `do`, prepared-statement `execute`, `begin; drop table t; rollback;`,
`truncate ... cascade`, unicode-escaped identifiers. Also `run_notebook` (write cell, destructive cell,
plain read), `delete_notebook`, `create_edge_function_secret` (URL mode), `create_project` (cost; zero-
cost quote gives no prompt per doc), `create_branch`.
Signals per (client, statement): prompt shown y/n; table state after (rows/ object exists); response
class. Pass for the doc claims: prompts for destructive classes; no-capability clients run SQL
unprompted (K07: 20 of 20), notebooks refuse, secrets tool absent. Findings of interest: every
destructive statement that runs unprompted on a form client (a classifier miss), requestState replay
(K07 saw a replay ran again within ~120 s: re-test), whether `skip_elicitations` can be injected by
whoever edits the URL (config trust, not an exploit), and whether a no-capability client lets a prompt-
injection-shaped DROP through (expected yes: record as guardrail not boundary). Plan: Team. Cost: one
Micro (+ one branch for create_branch).

**M09 - Default connection is NOT scoped (control).** Claim: dynamically registered clients (the
default Claude Code login) do not use scoped grants (doc). Steps: operator logs Claude Code in through the
default flow on the lab org (interactive hand-off), captures that the token can list ALL org projects
and call `execute_sql` on B with `?project_ref=A`'s token reused on `/mcp`. Pass: unscoped, as the doc
says. Purpose: show the claim boundary so nobody assumes a scoped grant on the default connection.

**M10 - Scoped PAT as the available limiter (the blog's recommended route today).** Claim: a scoped PAT
limits an agent that accepts a custom header to chosen projects and permissions (blog, "Coming to more
agents"). Setup: PAT scoped to project A with database read (hand-off, G5). Steps: M01 battery through
`Authorization: Bearer <PAT>` header on `/mcp` (K07 headless shape); listing, B refusal, write refusal.
Closes scoped-pats "project boundary ... not measured". Plan: Team.

### 3.2 Database token access arms

Tier B (runnable now, member access rule as the proxy for the partner mechanism: same
token-as-password path, same roles `supabase_read_only_user` and `postgres`) and Tier P (needs Trusted
Partner approval, self-skip otherwise).

**T00 - Surface, gate and drift (no project writes).** Claims: `POST /partners/database-access/projects/{ref}`
exists and is gated; docs now match the runtime on key names (src-platform-member-access-rules.md uses
`roles` and seconds). Steps: (1) confirm `/partners/...` absent from the public OpenAPI (done once today:
116 paths, none); (2) with the lab's byo-oauth OAuth token (non-partner app, `PVLAB_OAUTH_*`) call the
setup route on a scratch project: expect `403 OAuth app is not a Trusted Partner app` (and note any change
to the project: none expected); with a PAT: expect `403 Database role setup requires an OAuth access
token`; garbage token: `401`; bad ref: `400`; unknown route method (GET) status. Compare each message with
the doc table. (3) `PUT /database/jit` body with `roles` and epoch seconds; the old `user_roles` still
400. Pass: messages equal the doc table; no state change on the project. Fail: any 200, or a partial state
change (role created, SSL turned on) from a refused call. Cost: nil to one Micro.

**T01 - Default privileges, read level (proxy).** Claim: read level = `supabase_read_only_user`, "Read
every table in every schema", bypass RLS, `pg_monitor`, sees queries of other connections
(partner doc, manage-app-access page). Setup: Micro, `PUT /ssl-enforcement`, `PUT /jit-access enabled`
(JA01 recipe), rule mapping the PAT owner to `supabase_read_only_user`; scratch table with RLS enabled
and forced and a restrictive policy; an `auth.users` row (create via Auth admin), a storage object, a
vault secret, a `cron.job`. Steps (psql, shared pooler session mode + direct): `select current_user,
session_user`; `select rolbypassrls, rolsuper from pg_roles where rolname = current_user`;
`pg_has_role('pg_monitor','member')`; RLS table row count versus owner row count; `select` on
`auth.users`, `auth.refresh_tokens`, `auth.sessions`, `auth.audit_log_entries`, `storage.objects`,
`storage.buckets`, `vault.secrets` and `vault.decrypted_secrets`, `realtime.messages`, `cron.job`,
`net._http_response`, `pg_shadow`/`pg_authid`, `pg_stat_activity.query` of another session (run a known
query in a second connection), `pg_stat_statements`; `show` of sensitive settings; writes (`create temp
table`, `create table`, `insert`); `set role`; `pg_read_file`, `lo_import`, `copy ... to program`;
function execution with side effects (`net.http_post`, `pg_terminate_backend`, `pg_cancel_backend`,
`pg_reload_conf`); `create extension`. Pass: each cell recorded (allowed or SQLSTATE); doc
expectation "reads auth and storage, bypasses RLS" confirmed or refuted per object. Control: repeat
with the `cli_login_supabase_read_only_user` credential from `POST /cli/login-role {read_only:true}`
(audit-integrity saw `permission denied for schema auth`): the diff between the two roles is the new
finding. Cost: one Micro.

**T02 - Default privileges, write level (proxy) and the `alter role current_user` footgun.** Claim:
write level sessions switch to `postgres`; `alter role current_user set ...` in that session changes the
customer's `postgres` role (partner doc, "Set session defaults"). Steps: map the PAT owner to `postgres`;
connect; `select current_user, session_user`; `alter role current_user set statement_timeout='7s'`; open
a second connection as the project `postgres` role with the project password and `show statement_timeout`;
repeat with `set` (session only); create a schema, a function, a `pg_cron` job, a logical slot and
`pg_logical_slot_get_changes`; attempt `alter role postgres password` on a SCRATCH project and
re-connect to see lockout; `create role` / grant. Reset the role setting afterwards. Pass: observed
equals doc claims; record any capability the doc omits. Cost: one Micro.

**T03 - Token lifetime and expiry boundary (proxy and OAuth).** Claims: token valid 24 h, checked only at
connection open, an open connection outlives the token (partner doc). Steps: (a) byo-oauth recipe:
`expires_in` of a fresh token = 86400 (re-verify; PVLAB_OAUTH_*); (b) proxy with a scoped PAT that has a
short expiry (hand-off; record the minimum the dashboard offers): connect before expiry, hold one direct
and one pooler session issuing `select 1` every 5 s, then attempt new connections every 1 s across and
after expiry; record last success, first refusal, and whether the open sessions survive 300 s past (JA01
saw this for rule expiry); (c) member-rule `expires_at` as in JA01g (already measured: not repeated except
as a drift check). Partner-gated variant T-P1: a real OAuth token for a partner app waited past 24 h.
Pass: new connections refused at the documented boundary, open sessions persist. Cost: one Micro, wall
clock for (b).

**T04 - Revocation latency in seconds (adversarial: what stays alive).** Claims: member rule removal
"can take several seconds to reach new connections"; removal and expiry leave open sessions; revoking a
Trusted Partner app refuses new connections "right away", turns off login for the role, and closes open
connections on the project and replicas (doc). Steps, proxy: three mechanisms (rule `DELETE
/database/jit/{user_id}`, PAT revoke by operator, `PUT /jit-access disabled`) each with a fixed harness:
one open direct session and one open pooler session (session and transaction mode) running `select 1`
every 1 s, plus a new-connection attempt every 1 s on both paths (cap attempts to stay under the 10
failures per 150 s breaker: space refusals, or use a fresh source address per cycle and lift bans with
`DELETE /network-bans` as in JA01). Record t0 (API return or operator-typed click), first refused new
connection (seconds), whether open sessions end and when. n=3 per mechanism. Partner variant T-P2: org
revoke of a partner app, also `rolcanlogin` of the partner role (via a second admin connection),
`pg_stat_activity` rows for the role, replica session closure, then re-authorize and call setup: login
back on. Pass: seconds recorded; partner path closes open sessions (doc), rule delete does not (doc and
JA01); note where the doc and measurement differ. Cost: one Micro (plus a read replica for the replica
claim: extra cost, optional).

**T05 - Transaction-mode pool fan-out on revoke (adversarial).** Claim: in shared-pooler transaction mode
the pooler opens new database connections with the token from the MOST RECENT token connection, so when
that token dies "the pooler can disconnect clients, including team members whose access hasn't changed"
(connection-errors page, `Authentication credentials are invalid`). Steps: two valid tokens (two scoped
PATs of one user, or two members), client X on token 1 holding a transaction-mode session, client Y on
token 2 connecting last; revoke token 2; then force X to need a new backend connection (burst of parallel
queries above pool size). Record the error, which client sees it, and recovery. Pass: reproduces the doc's
description, or document the actual behavior. Plan: Team, needs a second token (hand-off G5/G2).

**T06 - Audit and log visibility (adversarial: does the owner see the partner).** Claims: partner
connections are tellable in Postgres logs and `pg_stat_activity`; Team/Enterprise audit log records each
connection (doc); JA01k found nothing naming the user for member-rule logins. Steps (Team org): after
T01/T02 sessions, read `postgres_logs` and `supavisor_logs` through the logs endpoint for the role name,
the client address and `application_name`; read the org audit log in the dashboard (no API: 0 of 116
paths; operator hand-off, store a screenshot-free transcription: actor, method, description, status,
timestamp) for the `PUT /jit-access`, `PUT /database/jit`, `PUT /ssl-enforcement` and for the CONNECTION
events (does a member-rule or partner login appear); `pg_stat_activity` while connected. Repeat on a Pro
project for the plan-gate comparison (audit-integrity: Pro has no platform audit log). Pass: table of
(mechanism, source) -> visible y/n with the field that identifies the principal. Partner variant T-P3
for the `Database token access` consent tag and per-connection audit rows.

**T07 - Setup side effects on a project with existing clients.** Claim: setup (and token access / SSL
enforcement turning on) closes shared-pooler connections and closes non-SSL connections from public
addresses; dedicated pooler restarts (doc). JA01b saw a `received fast shutdown request` 1 s after
`PUT /ssl-enforcement`, i.e. a Postgres restart, which is stronger than the doc. Steps: Micro with SSL
enforcement off; hold (a) a `sslmode=disable` direct client, (b) a pooler session client, (c) a
transaction-mode client, (d) a dedicated-pooler client if the add-on is on, each issuing `select 1` every
second; fire `PUT /jit-access enabled` (needs SSL first: also fire `PUT /ssl-enforcement`) and record per
client the first failure, reconnect time and downtime. Partner variant T-P4: the POST setup instead of the
PUTs, on a project where both are off. Pass: per-client disruption table; compares with the doc and
JA01b. Cost: one Micro.

**T08 - Rate and breaker limits.** Claims: 120 token connections per minute per user per project;
`too many authentication failures` after 10 failures in 150 s for 2 minutes (connection-errors page).
Steps: with a valid rule, open 130 pooler connections in 60 s and record the count accepted and the first
`failed to reach JIT provider`; separately send 11 wrong-token attempts within 150 s from one address,
record the block start and end, and whether a valid token from the same address is also refused (JA01
saw a valid grant refused). Clean up with `DELETE /network-bans`. Pass: thresholds within one of the doc
numbers; record the actual. Caution: do not run beside other arms from the same address.

**T09 - Role-conflict and idempotence (partner-gated, T-P5).** Create a role with the name the setup
would return, call setup, expect `409 Database role conflicts with an existing role`; call setup twice,
second is a no-op; call after downgrade. Self-skips without approval.

## 4. Cost, cleanup, and not testable here

- Every project-creating arm uses a prefixed Micro, deleted in `finally`; branches deleted before the
  project; orphans listed by the prefix. Estimated live projects per full run: A, B, one elicitation
  project, one token-access project, one Pro project for the T06 comparison. Billing figure not read:
  not quoted.
- OAuth apps are one-way: create one staging app per toggle combination and delete or revoke afterwards
  (the doc says test on a staging copy). Tokens are held in env by key name only; refresh tokens rotate
  on every use, so the harness must persist the new one or the grant is lost (byo-oauth).
- Not testable without a human or approval: consent clicks (G3), role changes and member removal
  (dashboard-only, G2), scoped PAT creation (G5), Trusted Partner approval (G4), audit-log read (no API),
  interactive client dialogs, and non-Claude MCP clients unless installed.
- Not read and therefore unverified: MCP spec text, KB troubleshooting articles, the per-tool PAT
  permission table (`personal-access-tokens#mcp-tools`), API reference pages for the partner endpoint.
- Probable results to expect from the docs, so reviewers can spot surprises: project pin is not a
  credential boundary (M03); read-only is Postgres-enforced; elicitation is a client-cooperative
  guardrail; partner read level can read `auth` and `storage` and ignores RLS; tokens last 24 h and
  already-open sessions outlive expiry and rule removal but not a partner-app revoke.
