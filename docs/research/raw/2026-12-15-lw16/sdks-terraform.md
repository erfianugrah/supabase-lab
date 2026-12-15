# LW16 "Official Supabase SDKs" - Terraform provider, Go SDK, Python/Swift/Flutter/Kotlin

Read 2026-12-15. Read-only research: no project created, no apply, no commits. Saved source text sits beside this file as `src-*` (names below). Other `src-*` files in this directory belong to sibling LW16 notes and were not read for this one.

Coverage: blog (.md) read in full; provider README, CHANGELOG (1.9.1 to 1.12.1 entries read; older entries only for resource-introduction lines), docs/index, project, settings, branch (to the import section), apikey (head), third_party_auth (head + schema grep), edge_function (grep only), network_bans, pooler, tutorial (grep only) read; `docs/resources` and `docs/data-sources` listing read from the repo tree and the registry API. `project_resource.go` and `settings_resource.go` were grepped, not read whole. `v1-json` (174 operations) enumerated, not read whole. Go repo: tree, root CHANGELOG, `client.go`, RLS walkthrough read; module READMEs and other module sources not read. Python/Swift/Flutter migration guides: heading structure and the sections quoted below read; the rest unread.

## 1. Blog: what was announced (src-blog-official-supabase-sdks.md, dated 2026-12-11)

URLs: https://supabase.com/blog/official-supabase-sdks and https://supabase.com/blog/official-supabase-sdks.md (both HTTP 200; the .html is saved as src-blog-official-supabase-sdks.html, the .md is the quoted text).

| Release | Stage | Notes from the blog |
| --- | --- | --- |
| Flutter v3 | Beta | typed `table()` queries, `supabase gen types --lang dart` needs CLI 3.0.0+; `order()` now ascending by default; v2 gets security fixes 6 months after 3.0.0 |
| Swift v3 | Alpha | Swift 6 rewrite, async/await only, Xcode 26 / Swift 6.2; typed queries need CLI 3.3.0+; `URLError`/`DecodingError` now wrapped |
| Python v3 | Alpha | one core for `Client` and `AsyncClient`, Python 3.12+, `ClientOptions` becomes kwargs of `create_client()`, immutable query builders, `update()`/`delete()` without filter raises `ValueError`; v2 stays on the `v2` branch |
| Kotlin v4 | Alpha | Supabase-owned, new Maven group `io.supabase`; 3.x sessions picked up; 3.9.0 stays on critical fixes |
| Go v0.1 | Alpha | new SDK, "database queries and Auth, including the Auth Admin API"; "Storage, Edge Functions, and Realtime come in later releases"; zero external runtime deps |
| Terraform provider | Beta | team now owns it; "repo and registry address stay the same, existing configurations keep working"; "Breaking changes wait for the next major release"; tests moving to live tests; snippet pins `~> 1.12`; "may be slow to accept contributions" |

## 2. Terraform provider

Sources: https://registry.terraform.io/providers/supabase/supabase/latest (registry API saved: src-registry-provider.json, src-registry-v2.json, src-registry-docs.json), https://github.com/supabase/terraform-provider-supabase (src-tfp-*), https://supabase.com/docs/guides/iac/terraform.md (src-docs-iac-terraform.md, 30 lines, says only "in beta", no resource list).

### Version
- Latest: v1.12.1, published 2026-12-08 (registry API `version`; `gh release list -R supabase/terraform-provider-supabase -L 8`: v1.12.1 2026-12-08, v1.12.0 2026-12-07, v1.11.1 2026-11-06, v1.11.0 2026-09-02, v1.10.1 2026-07-29, v1.10.0-alpha 2026-07-29, v1.9.1 2026-05-15, v1.9.0 2026-04-08). Registry: tier "community", 24 versions, 2,023,950 downloads (src-registry-provider.json). The tier still reads "community" after the ownership change.
- Lab recorded 1.11.0 (terraform-edge-functions RUNLOG, 2026-10-10 and 2026-10-23). Three releases since (1.11.1, 1.12.0, 1.12.1).
- Unreleased on main (repo pushed 2026-12-14): `supabase_project` replaces on `region` or `organization_id` change (#495), rejects `legacy_api_keys_enabled = false` at plan time (#490). Source: `.changes/unreleased/` fetched from main (listing in src-tfp-tree.txt).
- Built on `github.com/supabase/cli/pkg v1.2.3` (go.mod): every call goes through the generated CLI API client; the repo's AGENTS.md says a missing endpoint there means stop, not hand-written HTTP.
- 5 open issues (src-tfp-open-issues.tsv): #491 `supabase_settings.network` drift, #486 `verify_jwt` on edge function, #400 proposal `supabase_migration` resource, #362 duplicate edge-function secret names accepted at plan, #360 vault resource. `gh search issues` in that repo for privatelink, private link, log drain, organization member, member role, sso, saml, read replica returned nothing (search-index coverage not verified).

### Full resource and data source list today (registry docs API and repo `docs/` agree)
Resources (7): `supabase_apikey`, `supabase_branch`, `supabase_edge_function`, `supabase_edge_function_secrets`, `supabase_project`, `supabase_settings`, `supabase_third_party_auth`.
Data sources (4): `supabase_apikeys`, `supabase_branch`, `supabase_network_bans`, `supabase_pooler`.
Guide: tutorial. No organization resource, no member/role resource, no SSO-provider resource, no log drain, no PrivateLink, no read replica, no custom domain, no vault, no migration resource.

Lab record check: stripe-sync-schema RUNLOG (2026-08-07, CLI 2.111.0) says "seven resources and none is an integration": still seven resources.

### Per-topic answers
- PrivateLink: no resource, no data source, no `supabase_settings` category for it (settings schema: `api`, `auth`, `database`, `network`, `pooler`, `ssl_enforcement`, `storage`). Docs page https://supabase.com/docs/guides/platform/privatelink.md (src-docs-privatelink.md) describes dashboard steps only (Settings > Integrations); a keyword grep for terraform and API found only Data-API mentions.
- Network restrictions: `supabase_settings.network = jsonencode({restrictions = [...]})`. `settings_resource.go` (src-tfp-settings_resource.go.txt, lines 985-1050 at main): update splits CIDRs into `DbAllowedCidrs` (v4) and `DbAllowedCidrsV6`, rejects private ranges client-side ("Private IP provided for network restrictions"); read appends v4 then v6. Open bug #491 (2026-12-10, src-tfp-issue-491.md): `restrictions = []` refreshes to `null`, and a mixed v4/v6 list is reordered v4-first, so both plan a change on the second plan. `supabase_network_bans` is a read-only IPv4 ban list, distinct from the allow list.
- Branching: `supabase_branch` (`parent_project_ref`, `git_branch`, `persistent`, `region`; computed `database.{id,host,port,user,password,jwt_secret,status,version}`; import `<parent_ref>/<branch_uuid>`). Persistent branches came in 1.10.1; 1.12.1 fixed wait-for-healthy (#473), replace on parent change (#477), import (#479). Docs: first branch also turns branching on and creates the default Production branch; "Pro plan and above"; `database.password` and `jwt_secret` sit in state in plaintext. The branch's own project ref is `database.id`, not `id`.
- Org members / roles: nothing in the provider. API side: `GET /v1/organizations/{slug}/members` is the only member operation in the published spec (section 4), so a resource could only read.
- Project creation with region: `supabase_project` requires `organization_id` (slug), `name`, `region`; one of `database_password` or write-only `database_password_wo` plus `_wo_version` (Terraform 1.11+ per docs); optional `instance_size` (nano to 48xlarge_high_memory), `legacy_api_keys_enabled` (deprecated), `force_destroy` (1.12.0), `timeouts` create/update/delete 5m. `project_resource.go` lines 421-437 send `region_selection` of type `specific`; the spec marks the old `region` body field deprecated. Docs (1.12.1) say `region` and `organization_id` changes replace the project, but the code fix is unreleased (#495), so docs and released behaviour may differ: one plan-only test. No smart-region-group input.
- Log drains: no resource, and no drain path in the spec (section 4).
- Auth / SSO config: `supabase_settings.auth` (jsonencode of the Management API auth config; secrets are kept from prior state because the API returns hashes, so out-of-band changes to those fields are invisible by design), `supabase_third_party_auth` (new in 1.10.1: Auth0, Cognito, Clerk, Firebase, WorkOS, custom OIDC, `jwks_url`; `custom_jwks` deprecated in 1.12.0 because "Supabase stores it but doesn't use it to verify tokens"). No resource for SAML SSO providers although `/v1/projects/{ref}/config/auth/sso/providers` is in the spec.
- API keys: `supabase_apikey` (secret by default, publishable via `type`, 1.12.0) and the `supabase_apikeys` data source; keys sit in state in plaintext (tutorial).
- Provider auth: PAT via `SUPABASE_ACCESS_TOKEN`; `endpoint` / `SUPABASE_API_ENDPOINT`. docs/index: "For least privilege, create a scoped token limited to the organizations and projects Terraform manages."
- Reliability since the lab's mgmt-api-faults MF04 (provider retries GET only, not POST/PATCH/DELETE on 500): 1.12.0 retries any 429 for up to 2 minutes following `Retry-After` (#453); settings waits only for the services behind the written settings (#437). No changelog line after 1.9.x touches `supabase_edge_function`; the lab's TF01-TF06 findings (inconsistent result on update, lost listings above parallelism 1) are therefore not known fixed.

### What changed vs the lab's recorded facts
1. "TF provider (~> 1.10) has NO privatelink resource" (AGENTS.md line 321): still true at 1.12.1. The lab pin is `~> 1.10` (lock 1.11.0); the blog pins `~> 1.12`.
2. "`supabase_settings.network` restrictions JSON verified ... survives closure to a /32" (AGENTS.md 321-323, privatelink-aws T12/T12b, 2026-07-31): same code path, now with a filed drift bug (#491, 2026-12-10) for `[]` and mixed v4/v6. T12 used a single /32, which the issue does not cover.
3. "seven resources" (2026-08-07): unchanged, plus four data sources.
4. New since 1.11.0: write-only DB password, `force_destroy`, publishable key `type`, 429 retry, third_party_auth hardening, `nano` fix, ownership and Beta label, MIT licence.

## 3. Go SDK (src-go-CHANGELOG.md, src-go-tree.txt, src-go-client.go.txt, src-go-rls-walkthrough.md)
- Repo https://github.com/supabase/supabase-go, "Incubating, currently in public Alpha", MIT, pushed 2026-12-14. Module `github.com/supabase/supabase-go`, `go 1.26` floor. Latest tag v0.1.0-alpha.9 (2026-12-09; tags only, no GitHub Release objects). Multi-module: root plus `auth` (v0.1.0-alpha.8), `core` (alpha.6), `postgrest` (alpha.6). The path moved 2026-11-16; the old `.../supabase-go/supabase` import path is deprecated.
- Services: `Client.Database()` (postgrest: `postgrest.From[T]`, `Select`, `Collect`, `WithAccessTokenProvider`) and `Client.Auth()` (`GetClaims`, admin, sessions, factors, custom providers). No storage, functions or realtime path anywhere in the 369-entry tree; the blog says they come later.
- Examples dir: admin-provisioning, auth-session-service, database-standalone, premium-access-api, rls-backend, tracing-otel.
- Walkthrough pattern: verify the token with `Auth().GetClaims` (fetches `/auth/v1/.well-known/jwks.json`, caches), then query PostgREST with the user's token so RLS applies.

## 4. Management API spec now vs the lab's recorded negatives (src-mgmt-api-v1.json from https://api.supabase.com/api/v1-json, 2026-12-15; src-mgmt-api-v1-paths.txt, src-mgmt-api-v1-ops.txt)
- 116 paths, 174 operations. Lab earlier counts: 169 ops (platform-facts F05a, 2026-08-04), 115 paths / 170 ops (scoped-pats SP01, 2026-10-10).
- Whole-document enumeration (the lab's F05 method, not a noun-only probe): no operation line and no component schema name matches `privatelink|private_link|log.?drain|logdrain|sink`. `role` matches only `POST/DELETE /v1/projects/{ref}/cli/login-role`. Schema names matching `member|role|invit`: `V1OrganizationMemberResponse_Output`, `CreateRoleBody`, `CreateRoleResponse_Output`, `DeleteRolesResponse_Output`, `Invite/AcceptInviteExternalUserJitAccessBody` (JIT DB access, not org seats: the F05a near-miss).
- "PrivateLink association API is NOT in the published /v1 Management API" (AGENTS.md line 303): still true.
- Org membership: only `GET /v1/organizations/{slug}/members`; org-scoped writes remain `POST /v1/organizations` and the project-claim POST. Same as platform-facts F05a.
- New: `GET /v1/organizations/{slug}/entitlements` has a 64-key feature enum (same count as the lab's 2026-09-02 reading) that includes `security.private_link`, `log_drains`, `audit_log_drains`, `security.member_roles`, `project_scoped_roles`, `api.members.invitations`, `api.members.roles`. The gate keys exist with no matching operation in the spec. Inference only (not tested): the features are planned or served by non-public routes.
- Spec operations with no provider resource (path names read, bodies not): `custom-hostname`, `vanity-subdomain`, `read-replicas/setup|remove`, `billing/addons`, `config/auth/sso/providers`, `config/auth/signing-keys`, `database/jit`, `config/realtime`, `config/disk`, `upgrade`, `restore`.
- `POST /v1/projects` body: `region` deprecated, `region_selection` (specific or smart group), `desired_instance_size`, `high_availability`, `postgres_engine`, `release_channel`, `db_pass`, `organization_slug`/`organization_id`, `template_url`, `data_api_*`, `auth_site_url`. `/v1/projects/available-regions` exists.

## 5. Python / Swift / Flutter / Kotlin versions
- Python: PyPI default `supabase` is still 2.34.1 (`requires_python >=3.11`); v3 is pre-release only: 3.0.0a1 (2026-04-09), 3.0.0a2 (2026-12-03), 3.0.0a3 (2026-12-10; GitHub tag v3.0.0-a3); `pip install --pre supabase`; `requires_python >=3.12` for 3.0.0a3 (PyPI JSON). Sub-packages move together (`postgrest`, `supabase-auth`, `storage3`, `realtime`, `supabase-functions` all 3.0.0a3). Breaking changes (src-py-MIGRATION.md headings): spelled-out names, UPPER_CASE enums, `*Error` class names, storage `upsert` bool, kw-only options, snake_case responses and cursor `list()`, one sync/async core, client options as kwargs, frozen dataclass options, immutable PostgREST builders, `update()`/`delete()` need a filter or `all()`, writes return no rows until `select()`, `maybe_single()` raises `PGRST116`, `auth()` becomes `set_auth()`, plain `http` URLs only on loopback unless `allow_insecure_http=True`, cross-origin redirects not followed, Realtime reconnect and heartbeat changes, auth state changes are objects, `list_users()` returns a page, ids are `UUID`, timestamps `datetime`, retries (GET/HEAD on 503/520/timeouts; writes never retried), one exception hierarchy.
- Swift: v3.0.0-alpha.4 (2026-12-04) pre-release; latest stable v2.55.8 (2026-11-24). Xcode 26 / Swift 6.2, async/await only, typed `@Table` queries behind `@_spi(Experimental)`. Migration guide 571 lines (src-swift-V3_MIGRATION.md); its "silent changes" section not read.
- Flutter: `supabase_flutter` stable 2.18.5 (2026-12-11); v3 on pub.dev is `3.0.0-dev.17` to `3.0.0-dev.21` (no beta or stable tag despite "Beta" in the blog table); sibling packages `supabase_storage` and `supabase_realtime` 3.0.0-dev.18/19 (2026-12-10). The in-repo MIGRATION.md still says "v3 has not been released yet" (src-flutter-MIGRATION.md line 14).
- Kotlin: 4.0.0-alpha-1 (2026-11-25) pre-release, `io.supabase` group; 3.9.0 (2026-11-03) latest stable.

## 6. Test arms (lab style)

Lab rules applied: Team-plan lab org by default (AGENTS.md lines 27-31), `tofu` not `terraform`, plan-to-file then apply the file, one experiment = one dir = one state, delete throwaway projects and add-ons the same day, local or Free first where the claim allows. Proposed dirs `experiments/terraform-provider-12/` (prefix TP) and `experiments/go-sdk-alpha/` (prefix GO). Nothing below was run.

### TP01 - project + settings + branch + apikey round trip, no drift on second plan
- Claim + source: the provider "detects if your infrastructure configurations have changed" (docs guide iac/terraform); 1.12.1 fixes branch import, health wait and replace (CHANGELOG 1.12.1). Prior art: terraform-edge-functions (2026-10-10, provider 1.11.0) found inconsistent-result errors on edge-function updates; project, settings, branch and apikey were never driven in the lab (an rg over `experiments/` found no `supabase_branch` or `supabase_apikey` use).
- Setup: provider `supabase/supabase` pinned `= 1.12.1` (plus a second leg at the lab's locked 1.11.0 for a diff); tofu 1.13.x; Team lab org slug through the existing org variable; `supabase_project` micro, ap-southeast-1, write-only password; `supabase_settings` with `api`, `auth` (non-secret keys only), `storage`, `ssl_enforcement`; `supabase_branch` (non-persistent); `supabase_apikey` publishable and secret; data sources `supabase_apikeys` and `supabase_pooler` on the project and on `branch.database.id`.
- Steps: (1) plan-to-file, apply the file; (2) `tofu plan -detailed-exitcode` immediately (expect 0); (3) repeat after 10 min (read-back lag); (4) edit one setting, apply, re-plan; (5) change `name` (in place), then in a second run `region` (docs say replace, released code may not): plan only, do not apply the replace; (6) fresh state dir with `import` blocks for project, settings, branch, apikey, plan; (7) destroy, then list orphans with the `experiments/mgmt-api-faults/lib/reconcile.ts` pattern.
- Signal: exit code of each re-plan and the attribute paths in the plan JSON `resource_changes`; apply exit code and any "inconsistent result" text; seconds per resource; orphan count after destroy.
- Plan: Team org (this also tests the branch "Pro and above" claim on Team). Cost/cleanup: 1 micro project + 1 branch for about an hour; `tofu destroy`, then verify with `GET /v1/projects` and `GET /v1/projects/{ref}/branches`; delete same day.

### TP02 - `supabase_settings.network` drift (issue #491) and lockout safety
- Claim + source: issue #491 (2026-12-10): `[]` becomes `null`, mixed v4/v6 reorders. The lab recorded the single /32 shape as clean (privatelink-aws T12/T12b, 2026-07-31).
- Setup: reuse the TP01 project. Four configs: `[]`, one public /32, two v4 CIDRs, mixed v4+v6 with v6 first.
- Steps: apply each, plan again, record exit codes; then the closure case (restrict to the runner's own egress /32) and confirm `GET /v1/projects/{ref}/network-restrictions` plus a pooled connection from a non-listed address; always restore `0.0.0.0/0` and `::/0` before destroy.
- Signal: plan exit code and diff text per case; the API's `db_allowed_cidrs` and `db_allowed_cidrs_v6`; which cases match #491's claim.
- Plan: Team. Cost: none beyond TP01. Hazard: a wrong CIDR locks out DB access (the Management API still works); keep the runner egress in the list.

### TP03 - write-only database password and state hygiene
- Claim + source: `database_password_wo` is "never stored in Terraform state" (docs/resources/project.md, 1.12.0 #364). Whether tofu honours write-only arguments with this provider is not verified here; the docs say Terraform 1.11+.
- Steps: apply with `_wo`; `rg -c` the state file and plan JSON for the password string (count only, never print); rotate by bumping `_wo_version`, then connect with the new password through the pooler; import case: the first apply after import sends the password (docs warning), checked with a project whose password is known, and the `ignore_changes` variant.
- Signal: match count in state/plan = 0 versus the inline `database_password` control > 0; login result before and after rotation; tofu's error text if write-only is unsupported.
- Plan: Team, reuse the TP01 project. Cost: none extra.

### TP04 - re-measure the edge-function provider findings on 1.12.1 (only if TP01 is clean)
- Claim + source: terraform-edge-functions TF01-TF06 (2026-10-10 and 2026-10-23, 1.11.0): parallel deploys lost listings; every update apply exited 1 with `Provider produced inconsistent result after apply`. CHANGELOG 1.11.1 to 1.12.1 has no edge-function entry; 1.12.0 adds 429 retry up to 2 min. This is a "platform changed since" re-run (AGENTS.md lines 15-18).
- Steps: the lab's existing `tf/` at `-parallelism=1` and `=24`, one update round, destroy; provider pinned 1.12.1.
- Signal: listed count of 24 at +70 s, update exit code, 429 lines in the provider log (`TF_LOG=DEBUG` to a file outside the repo).
- Plan: Team. Cost: one micro project, delete same day.

### TP05 - published-spec negative sweep (no project, free): PrivateLink, log drain, member write, SSO resource
- Claim + source: AGENTS.md lines 303 and 321; platform-facts F05a. Today: 174 operations, none match (section 4).
- Steps: add the whole-spec enumeration to platform-facts with its control (operation count above a floor, the member GET present) and a branch flip (widen the filter to `jit` and confirm it then matches); record entitlement `hasAccess` for `security.private_link`, `log_drains`, `audit_log_drains`, `api.members.*`, `security.member_roles` per Free, Pro and Team org; diff the provider `docs/` list against the registry docs API.
- Signal: match counts; gate-key `hasAccess` per plan.
- Cost: none. Answers "org member role management via TF": absent in provider and API, recorded as a measured absence.

### TP06 - scoped PAT with the provider
- Claim + source: docs/index recommends a token scoped to the orgs and projects Terraform manages; scoped-pats SP01 (2026-10-10): token creation has no API (dashboard hand-off), SP02 predicts `missing_permissions` from `x-fga-permissions`.
- Setup: owner-minted token scoped to the TP01 project only (env-var hand-off as in scoped-pats), then one scoped to a different project.
- Steps: run TP01's plan and apply with each; record which resource calls return 403 `missing_permissions`, and whether `supabase_project` create (org level) works with a project-scoped token.
- Signal: per-resource pass/403 matrix; whether the provider surfaces the message readably.
- Cost: none beyond TP01. Gated on the owner minting the tokens.

### TP07 - third-party auth and API keys as code
- Claim + source: `supabase_third_party_auth` with `jwks_url` (docs, 1.12.0); `custom_jwks` stored but not used.
- Steps: declare a lab-hosted JWKS (reuse the third-party-auth experiment's issuer), apply, sign a JWT with `kid`, call PostgREST with it; a second leg with `custom_jwks` expects rejection per the docs; publishable and secret keys from `supabase_apikey` hit `/rest/v1` and `/auth/v1/admin` as controls.
- Signal: HTTP status per leg; replace-on-change behaviour on plan.
- Cost: reuse the TP01 project.

### GO01 - Go SDK smoke: Auth admin, password sign-in, GetClaims, RLS select
- Claim + source: blog "Your backend verifies each user's access token, then queries the database as that user, so Row Level Security applies"; src-go-rls-walkthrough.md. Lab prior art: rls-wire-claims, key-rotation, data-api-defaults.
- Setup: Go 1.26+, `github.com/supabase/supabase-go` v0.1.0-alpha.9; throwaway project in the Team org with the walkthrough's `practice_logs` table (`revoke all ... from anon, authenticated; grant select ... to authenticated`, RLS policy on `auth.uid()`); publishable key, not the legacy anon key.
- Steps: Auth admin creates two users; each signs in with email and password; `GetClaims` on a valid, a tampered and an expired token (count JWKS fetches to confirm caching); `postgrest.Collect` with `WithAccessTokenProvider`; control without a token (expect 0 rows or 401); cross-user select (expect 0 rows). Add one rotation case with the lab's key-rotation module: does the cached JWKS reject a fresh token after a signing-key rotation.
- Signal: rows per user, claim `sub`, HTTP status per negative, JWKS request count per N `GetClaims` calls.
- Plan: Team org; one micro project, delete same day. A local-stack variant (`supabase start`, per the walkthrough) costs nothing and runs first.

### GO02 - Go SDK coverage gap (Storage upload)
- Claim + source: blog "Storage, Edge Functions, and Realtime come in later releases"; the repo tree has only `auth`, `core`, `postgrest`.
- Steps: assert the module list and that `go doc` shows no storage package at the pinned tag; control: the same upload with plain `net/http` to `/storage/v1/object/...` using the user token, to show the fallback and that RLS on `storage.objects` still governs it.
- Signal: package absence at the tag; upload 200 for the owner, 400 or 403 for the other user.
- Cost: reuse the GO01 project. "Storage upload through the Go SDK" is not a valid SDK arm today.

### PY01 - Python v3 alpha under the migration guide's silent changes
- Claim + source: blog and src-py-MIGRATION.md (immutable builders, unfiltered `update()`/`delete()` raise `ValueError` before sending, writes return no rows until `select()`, `maybe_single()` raising `PGRST116`, plain `http` only on loopback).
- Steps: venv on Python 3.12+, `pip install --pre supabase` (3.0.0a3) versus `supabase==2.34.1`, against the GO01 project or a local stack; run each silent-change case on both and record the delta; count requests with a local proxy for the "no request sent" claim.
- Signal: exception class, and whether a request left the machine (proxy log); rows returned.
- Cost: reuse the GO01 project.

### Deferred (no test written)
- Swift v3 (Xcode 26), Flutter v3 (`order()` default flip) and Kotlin v4 need toolchains the lab host does not already use, and the guides document the behaviour. Run only if a setup uses them; the Flutter ordering flip is the highest-value silent change.
- PrivateLink through Terraform: nothing to test in the provider; the lab path stays `aws_vpc_endpoint` plus the dashboard association (privatelink-aws RUNLOG).

## 7. Unverified / not done
- Whether tofu 1.13.x honours write-only arguments with this provider (TP03 first step).
- Whether the registry tier changes after the ownership transfer.
- Which spec paths are new since the lab's 2026-10-10 count (no saved earlier copy was diffed).
- Provider code for `branch`, `apikey`, `third_party_auth`, `edge_function` not read.
- The provider's CI/CD example repository not read.
