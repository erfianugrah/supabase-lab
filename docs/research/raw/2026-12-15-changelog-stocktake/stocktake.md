# Changelog stock-take, 2026-10-01 to 2026-12-15 (non-Launch-Week-16)

Desk pass, read-only. Compares Supabase changelog entries, GitHub discussion
announcements and the published Management API specs against facts recorded in
`AGENTS.md` and `experiments/*/RUNLOG.md`. Every platform claim below is a doc
claim until an arm measures it. Saved sources sit beside this file as `src-*`.
`AGENTS.md` line numbers are as of 2026-12-15.

Classes: (a) contradicts or invalidates a recorded lab fact or recorded method;
(b) new behaviour the lab never measured; (c) no lab bearing.

## Coverage

- Changelog: `https://supabase.com/changelog.md` lists 251 entries; 31 are dated
  2026-10-01 to 2026-12-14 (`src-changelog-2026-10-onward.md`). The same 31 appear
  as 31 `Changelog`-category GitHub discussions (`src-gh-discussions-since-2026-10-01.txt`, Changelog category only; community titles and author handles were deliberately not saved).
- 11 of the 31 are already covered by `docs/research/2026-12-15-lw16-test-plan.md`
  (Realtime Replay GA, Terraform provider beta, DB token access for Trusted
  Partners, scoped access for OAuth apps/MCP, Storage Versioning, Correlated Logs,
  CLI v3, and the four SDK entries Go, Flutter, Swift, Kotlin) and were not analysed.
- 20 analysed: 15 read as full per-entry bodies (`src-cl-<slug>.md`), 5 read as the
  changelog.md summary paragraph only (docs search, Knowledge Base, three .NET SDK
  entries; all class c, which a summary is enough to say).
- Full bodies of the Flutter, Swift and Kotlin entries were fetched but not analysed
  (covered by the LW16 plan).
- GitHub discussions: REST list paged (141 pages, newest 8 fetched), 719 discussions
  created since 2026-10-01 across all categories; the 93 in Changelog / General /
  Contribute had titles read (not saved); 4 bodies saved and read (`src-gh-disc-*.md`). Staff
  announcements in General (Declarative Schemas 2.0, Middleware, Compute alpha, MCP
  server for your app, "check your project with a coding agent", Kotlin adoption)
  were title-read only and are not analysed here; the lab has Select-2026 research
  docs for several (`docs/research/2026-10-23-*.md`).
- Blog RSS (`src-rss.xml`): 34 posts since 2026-10-01 listed; read: post-quantum
  (full), enterprise-managed MCP auth (first 60 lines), branch config copy (via its
  discussion body). The rest are title-only.
- Management API specs: v1 (116 paths, 174 operations) and v2 (66 paths) fetched and
  diffed against the lab's recorded counts. Status page JSON fetched.
- One read-only TLS probe set run from this machine (`src-tls-probe-edge-2026-12-15.txt`).
- No project created, nothing mutated, no commit.

## (a) Contradicts a recorded lab fact or method

| # | Change (source) | Lab fact it touches | Verdict |
|---|---|---|---|
| A1 | CBC-mode TLS 1.2 ciphers removed from project HTTP APIs, "November 10, 2026 at the earliest" (https://supabase.com/changelog/cbc-tls-ciphers-deprecated, discussion #51553). Management API, direct Postgres and poolers are named as not affected. | `AGENTS.md:3187-3199` (tls-surface, validated 2026-10-02): `<ref>.supabase.co`, `<ref>.functions.supabase.co`, the custom domain and `api.supabase.com` accept 10 TLS 1.2 suites, four CBC; `<ref>.storage.supabase.co` accepts 20, 12 CBC with SHA-1 CBC and static RSA. RUNLOG TL02 (155-suite scan) and TL05 (CBC-only client). | Stale on the HTTP edge after the removal date. My handshake probes today: `supabase.co` refuses `ECDHE-RSA-AES128-SHA256` and `ECDHE-RSA-AES256-SHA384` and accepts the GCM and ChaCha suites; `api.supabase.com` still accepts all four CBC suites (consistent with the changelog). The apex is not a project host, so this is direction only. `.storage.supabase.co` is not named in the changelog: unknown. |
| A2 | Management API `/deploy` skips functions whose source is unchanged; version bumps only on source change or `?forceBundle=true`; new `source_sha256` (https://supabase.com/changelog/edge-functions-skip-unchanged-deploys, 2026-12-14; spec has `forceBundle` and `source_sha256`). | Methods that redeploy identical source to force a fresh boot or re-read: K10 (`AGENTS.md:3330-3337`, `experiments/governed-starter-kit/tests/k10-first-call.ts`, arms A/B/C `supabase functions deploy --use-api` of unchanged files, 2026-10-26); ER03 key-set re-read "until a redeploy (by 5 s)" (`AGENTS.md:4276-4279`, `experiments/edge-runtime-auth/tests/er03-bun-named-keys.ts:232`, same `src` deployed twice). | Both arms would now return early without bundling or a new version, so the redeploy no longer proves a re-read or produces a cold boot. Their recorded results (3 of 3 first-call 502 after redeploy; secret name seen only after redeploy) were measured before the change and stay valid as history, but the method needs `forceBundle=true` or a source nonce to repeat. |
| A3 | Management API v2 spec now carries `/v2/projects/{ref}/private-link/associations` (GET list, POST create, two DELETE), permissions `project_admin_read` / `project_admin_write` (`src-mgmt-api-v2-paths.txt`, https://api.supabase.com/api/v2-json). | `AGENTS.md:303-312` "PrivateLink association API is NOT in the published /v1 Management API spec ... undocumented /platform routes reject PATs"; `AGENTS.md:321-324` and `docs/research/2026-12-15-lw16-test-plan.md` TP05 row (checked `/v1` only); lexicanum `reference/supabase-aws-privatelink.mdx:118,123-124,138,147` ("dashboard-only", "no API route that accepts a PAT"). | The "not published" and "dashboard-only" wording is stale for v2. The v1 statement is still true. Whether v2 accepts a PAT is unmeasured. Not dated: the lab's last v2 count was 65 paths on 2026-10-28 (`experiments/dr-reverify/RUNLOG.md:95`); v2 is now 66, so a path was added after that, which one is not identifiable without the old copy. |
| A4 | New branches inherit parent config (Postgres, pooler, Data API, Storage, Auth, Realtime, network restrictions, SSL enforcement) and deployed Edge Functions; secrets are never copied (discussion #51814, 2026-10-15; blog https://supabase.com/blog/how-a-new-branch-gets-its-config-migrations-and-functions). | `AGENTS.md:2838-2840` (github-branching GB04, 2026-09-23/29): a new function "flagged: only functions declared in `config.toml` deploy to branches"; `AGENTS.md:5106-5130` branching-nogit BN01: a no-git branch is `ACTIVE_HEALTHY` in 1-2 s and the parent's schema arrives after 43-53 s. | GB04's function rule predates the change and is probably stale for the inherited-function path; BN01's timeline may have moved. Secrets rule (GB07, `AGENTS.md:2857`) is consistent with the change. Unmeasured after 2026-10-15. |
| A5 | `supabase init` creates `config.jsonc`, not `config.toml`, from CLI 3.4.0 (2026-11-24) (https://supabase.com/changelog/supabase-cli-config-jsonc-default). | Lab helpers read `supabase/config.toml` right after `init`: `experiments/cli-surface/lib/cli.ts:196-214`, `experiments/governed-starter-kit/lib/local-stack.ts:53-56`, `experiments/governed-starter-kit/tests/k08-hotfix-sync.ts:183`. `AGENTS.md:5613-5636` records CLI 2.120.0 `init` output. | These helpers break on CLI >= 3.4.0 unless `config convert --to toml` follows `init`. The LW16 plan's CL24 (K08 on CLI 3.6.0) hits this first. |
| A6 | OrioleDB Public Beta (https://supabase.com/changelog/orioledb-public-beta, 2026-10-01): scheduled backups, pause/restore, read replicas, resize and upgrades supported; PITR and restore-to-new-project not; new projects run beta18 on 17.11. | `AGENTS.md:5061-5064` and `experiments/orioledb/RUNLOG.md:357-362` (OR09, 2026-10-10): OrioleDB project `walg_enabled` false, `daily_backups_listed` 0. `AGENTS.md:5072-5077` (OR12, 2026-10-23): create without `release_channel` or with `ga` is HTTP 400, `beta` 400, only `preview` works; project read `OrioleDB beta 19`. | The backup claim conflicts with OR09 (measured on the alpha `public beta 14` image). The channel rule and beta19 vs beta18 may have moved. The v1 spec still types `release_channel` and `postgres_engine` as deprecated (`src-mgmt-api-v1.json`, read 2026-12-15). Existing alpha projects "do not change" per the changelog, so OR09's own result may still hold for them. |
| A7 | Status page moved to incident.io (https://supabase.com/changelog/status-page-migration, 2026-10-08). | `AGENTS.md:4281-4290` and `experiments/lifecycle-ops/RUNLOG.md:49-60` LO01 component keys `created_at id name page_id position status updated_at`. | Minor. Fetched today (`src-status-components.json`): 189 components, 18 regions, same 5 non-region names, `unresolved.json` still 404, but components now carry a `description` key (all null for regions) and ids are ULIDs. Incident history starts 2026-10-22. The gate in `lifecycle-ops/lib/gate.ts` is unaffected unless it rejects unknown keys. |

## (b) New behaviour the lab has never measured

- B1 PostgREST on the Data API: ES256 JWT verification about nine times faster
  (-89% in PostgREST benchmarks), shipped as Supabase's v17.1 development release,
  "upgrade your project to get it" (https://supabase.com/changelog/data-api-faster-jwt-verification,
  2026-11-27). Lab hosted runs are on PostgREST 14.18 (`AGENTS.md:463-470`, 14.5 at
  `AGENTS.md:414`). The lab already source-read the fork's v17.1/v17.2 for the
  function fuzzy set (`AGENTS.md:807-810`) but never ran a hosted project on it. Every
  PostgREST-version-bound fact (DC16 pool series `AGENTS.md:606`, LV04/LV05
  `AGENTS.md:3989`, DC22 PGRST202 flood `AGENTS.md:801`) is tied to 14.18.
- B2 Unchanged-source redeploy behaviour, `source_sha256`, `forceBundle`, and the
  unpinned-vendor-import caveat (`npm:@supabase/server` is not rebundled). The
  EF05c/EF11b races post a different source each deploy (`tests/ef05-parallel-deploys-land.ts:179-198`,
  `tests/ef11-metadata-races.ts:116-132`), so the lab's "one version bump per 201"
  is for changed source only (`experiments/edge-function-limits/RUNLOG.md:340-342,446-450`).
  TF02 (`experiments/terraform-edge-functions/RUNLOG.md:96-110`) saw listing and
  `.version` lag at width 24; skip-unchanged adds a new path there.
- B3 Branch merge needs Production Branches read-write on a scoped PAT since
  2026-11-12 (https://supabase.com/changelog/branch-merge-requires-production-write).
  The spec says `v1-merge-a-branch` needs `branching_production_write`. All lab
  merges used the `sbp_fc` lab token (`experiments/branching-nogit/RUNLOG.md:109`,
  `AGENTS.md:5106`), so none exercised a development-only token. The spec now has
  `x-fga-permissions` on 168 of 174 operations, 73 distinct names; the lab recorded
  164 of 170 and 73 (`AGENTS.md:5449-5460`, SP02): four operations added since
  2026-10-10 (the path list differs by one path from 2026-10-28; the four are not
  identified).
- B4 `no-access` organisation role on invites for Team and Enterprise (https://supabase.com/changelog/no-access-org-role,
  2026-10-05). The v2 spec text for `POST /v2/organizations/{slug}/members/invitations`
  says "Must be on an Enterprise plan to use the read-only or no-access roles"
  while the endpoint's `x-allowed-plans` is Team and Enterprise. The lab measured only
  the invitation DELETE (`AGENTS.md:3487-3503`, platform-facts F08b) and never the
  POST or the role PATCH.
- B5 Custom OIDC issuers from the Dashboard (https://supabase.com/changelog/custom-oidc-third-party-auth):
  issuer URL must be `https`, no query, fragment or credentials; custom issuers
  registered through the API now list and delete in the Dashboard. The lab measured
  the API shapes (`AGENTS.md:881-890`, TPA01-TPA08) but not URL validation.
- B6 Multigres private alpha limits (https://supabase.com/changelog/multigres-private-alpha):
  no PITR, no logical replication so no Realtime, no vertical resize, create-time
  only and one-way, not under the SLA, selected Pro/Team/Enterprise orgs. The lab's
  Multigres facts are local-only and "not measured: the invite-only private alpha"
  (`AGENTS.md:5815-5880`). Cannot be armed without an invite; record as a desk
  update only. The create-project body's `high_availability` is "[Experimental]" in
  the v1 spec.
- B7 Postgres tzdata fix in 15.19.0.003 / 17.11.0.003 for America/Vancouver (2026-03-08),
  Africa/Casablanca (2026-09-20) and America/Edmonton (2026-11-01)
  (https://supabase.com/changelog/tzdata-local-time-vancouver-edmonton-casablanca).
  No lab fact on tzdata; `experiments/pg-minor-17-11` compared 17.6.1.178 to
  17.11.0.004 on other behaviours (`AGENTS.md:5559-5604`) and not time zones.
- B8 Post-quantum posture (https://supabase.com/blog/post-quantum-cryptography-and-your-supabase-project,
  2026-12-04). Says the project API edge negotiates `X25519MLKEM768` and that direct
  Postgres and the poolers are "evaluating" it. The lab already measured dedicated
  PgBouncer at `X25519MLKEM768`, Supavisor `X25519`, Postgres ECDH P-256
  (`experiments/tls-surface/RUNLOG.md:141-143`, 2026-10-02), so the blog's table is
  behind the lab's recorded measurement; re-read the groups with A1's re-probe. My
  probe today: `supabase.co` and `api.supabase.com` both negotiate `X25519MLKEM768` on TLS 1.3.
- B9 `@supabase/server` 1.10.0 (2026-12-01) adds `via` and `middleware` to
  `X-Client-Info` (`src-gh-server-releases.md`); the lab pins 1.9.1
  (`AGENTS.md:4185`, ER01/ER03). The deprecated Hono/H3/Elysia/NestJS adapters (removal
  announced for 2026-12-01) are not used by the lab (only `withSupabase`).

## (c) No lab bearing

Unified Logs saved views; backup sign-in options (account password, MFA recovery
codes); docs search and Knowledge Base beta; .NET SDK official support, DI package and
OpenTelemetry; supabase-server adapter deprecation (lab uses `withSupabase` only);
scoped PATs GA (consistent with SP01/SP06: `whoami` fails on scoped tokens,
`AGENTS.md:5449-5475`); Enterprise-managed auth for MCP with Claude as issuer (needs
SSO and a Claude org the lab lacks); Select-2026 blog posts for which lab research
docs exist; Realtime/Storage/SDK items already in the LW16 plan. Out of window and
not analysed: Logs usage-based pricing and Postgres 15.19/17.11 minor (both 2026-09-25;
the lab has `experiments/logs-volume` and `experiments/pg-minor-17-11`).

Two community discussions (author association NONE, not staff, so claims unverified):
#53343 says a Dashboard password reset leaves a SCRAM verifier in `pg_stat_statements`
readable by `postgres` and `dashboard_user`; #53131 lists what Auth restore into a new
project does and does not carry. #53343 is checkable on a throwaway project
(no lab fact touches it: `rg pg_stat_statements` finds only query-stats uses) and is
folded into arm below only as an optional extra.

## Proposed arms

Plan for every arm: Team lab org unless stated; each ends with the project or
branch deleted the same day.

### TL17 (tls-surface) - CBC removal, groups per path
- Claim and source: four CBC TLS 1.2 suites gone from `<ref>.supabase.co` and custom
  domains from 2026-11-10; Management API, pooler and direct Postgres unchanged
  (https://supabase.com/changelog/cbc-tls-ciphers-deprecated); PQ groups
  (https://supabase.com/blog/post-quantum-cryptography-and-your-supabase-project).
- Setup: the existing tls-surface module on one Micro Team project, with and without
  a custom domain if the lab has one; `make probe`.
- Steps: TL02 (155 suites) and TL05 (CBC-only client) on `<ref>.supabase.co`,
  `<ref>.functions.supabase.co`, `<ref>.storage.supabase.co`, custom host,
  `api.supabase.com`; TL10/TL11 for groups per path; `make diff` against the
  2026-10-02 run.
- Signal: pass = the four ECDHE CBC columns flip accepted to refused on the project
  API names, TL05 fails with a handshake alert, `api.supabase.com` and 6543/5432 CBC
  counts unchanged (6, 12, 22 recorded). Record whether `.storage.supabase.co` kept its
  12 CBC. Groups: PgBouncer and edge `X25519MLKEM768`, Supavisor `X25519`.
- Cost and cleanup: one Micro for about 30 min; destroy via the experiment's
  `make destroy`. Update `AGENTS.md:3187-3199` from the diff.

### EF15 (edge-function-limits) - unchanged-source deploys, with K10 and ER03 repeats
- Claim and source: unchanged source returns early, no new version, `source_sha256`
  stable, `forceBundle=true` forces a rebuild, unpinned vendor imports keep the old
  dependency version (https://supabase.com/changelog/edge-functions-skip-unchanged-deploys;
  spec `POST /v1/projects/{ref}/functions/deploy`).
- Setup: one Team Micro project, one function deployed through `deployViaApi`
  (`experiments/edge-function-limits/lib/ef.ts`), body returning a boot id.
- Steps: (1) deploy source S twice, record status, `version`, `source_sha256`,
  `ezbr_sha256`, `updated_at`, wall time, boot id before and after; (2) deploy S with
  `forceBundle=true`: version bump and new boot id; (3) change one byte: bump; (4) CLI
  and API deploy of the same source: `source_sha256` equal, `ezbr_sha256` differs;
  (5) K10 arm A repeated twice, once plain and once with forceBundle; (6) ER03's key
  re-read with a plain redeploy vs forceBundle; (7) 4 concurrent identical-source deploys:
  statuses and version.
- Signal: version unchanged and wall time lower on (1); first-call 502 reappears in
  K10 only with forceBundle; ER03 plain redeploy fails to surface the second key name,
  forceBundle does. Any of these differing from the docs is the finding.
- Cost and cleanup: Micro, under one hour; delete project.

### PL09 (privatelink-aws) - v2 association API with a PAT
- Claim and source: `/v2/projects/{ref}/private-link/associations` is published,
  permission `project_admin_read` / `project_admin_write` (https://api.supabase.com/api/v2-json).
- Setup: lab Team project in a PrivateLink-eligible region with the org flag the
  module already uses; PAT only, no AWS account needed for the read.
- Steps: `GET` list with the lab PAT; if the org holds the entitlement, `POST` with a
  placeholder AWS account id and `DELETE`, else stop at the GET status and body.
- Signal: the status and error body against the recorded 401 `JWT could not be
  decoded` on the `/platform` route; also the same for the TP05 negative sweep, which
  should read v1 and v2.
- Cost and cleanup: none if GET only; a POST creates an association: delete it.

### DC23 (data-api-capacity) - PostgREST version and ES256 cost
- Claim and source: Supabase PostgREST v17.1, ES256 verify about 9x faster
  (https://supabase.com/changelog/data-api-faster-jwt-verification).
- Setup: one new Team Micro project, one RPC `select 1`, an Edge Function client in the
  project's region (as DC08) to avoid the WAN.
- Steps: read the PostgREST version from the postgrest log (`Starting PostgREST`) on the
  new project; read it on an old-image project if one exists (else record n/a); 5 x 2000
  sequential calls with a real user ES256 bearer vs the publishable key only;
  repeat after the dashboard upgrade if the version reads below 17.1.
- Signal: primary = version string (pass 17.1 or later). Secondary = in-region p50
  difference between the two bearer shapes; expect it below network noise, so a flat
  result is not evidence against the 89%. If the version is 17.x, rerun DC16's pool
  series and DC22's PGRST202 flood on it, since both are 14.18 facts.
- Cost and cleanup: Micro for 1 h; delete project.

### GB08 (github-branching) / BN04 (branching-nogit) - branch inheritance
- Claim and source: branches inherit settings and deployed functions, not secrets
  (discussion #51814).
- Setup: Team Micro parent with non-default settings: auth `site_url` and rate limit,
  storage file size limit, pooler pool size, a network restriction, one Edge Function
  with one secret.
- Steps: `POST /v1/projects/{ref}/branches` with no `git_branch`; poll status; read
  `config/auth`, `config/database/postgres`, `config/database/pooler`, storage config,
  network restrictions, function list and secrets list from the branch ref; time to
  first schema table (BN01 saw 43-53 s).
- Signal: per-field equality with the parent (pass = all equal), function present,
  secret absent. If a GitHub repo is available, repeat GB04's undeclared-function
  case. 
- Cost and cleanup: one branch (hourly billing) for under an hour; delete the branch
  and the parent.

### CL26 (cli-surface) and K11 (governed-starter-kit) - config.jsonc
- Claim and source: CLI >= 3.4.0 `init` writes `config.jsonc`; `config convert --to toml`
  from 3.3.0 (https://supabase.com/changelog/supabase-cli-config-jsonc-default).
- Setup: local only, CLI 3.6.0 (the LW16 plan's version), no hosted project.
- Steps: `supabase init` in a temp dir; list files; run `initLocalProject`
  (`cli-surface/lib/cli.ts`) and `local-stack.ts` unchanged; then with a `config convert
  --to toml` after init.
- Signal: pass = helper throws on missing `config.toml` in the first run and works in
  the second; record exact error text. Fix the helpers before CL24 runs.
- Cost: none.

### OR15 (orioledb) - Public Beta path
- Claim and source: https://supabase.com/changelog/orioledb-public-beta.
- Setup: Team org, one `small` project created with `postgres_engine: "17-oriole"`
  and no `release_channel`, one heap control.
- Steps: record create status; `orioledb_version()`, `version()`, arch;
  `GET /database/backups` `walg_enabled` and listing; `PATCH /billing/addons` PITR
  (expect 400); resize one step; pause then restore; read-replica create if the org
  allows; restore-to-new-project (expect refused); `CREATE INDEX` HNSW.
- Signal: create without `release_channel` succeeds (OR12 saw 400); `walg_enabled`
  true and a daily backup listed (OR09 saw false and 0); beta number against the
  changelog's beta18 (OR12 saw 19). Any mismatch updates `AGENTS.md:5061-5077`.
- Cost and cleanup: two small projects plus a replica for about 2 h; delete all,
  and delete the replica first.

### F08h (platform-facts) - `no-access` invite on Team
- Claim and source: https://supabase.com/changelog/no-access-org-role vs the v2 spec
  text "Must be on an Enterprise plan".
- Setup: Team lab org, a lab-controlled email alias, PAT scoped to the org with
  `members_write`.
- Steps: `GET /v2/organizations/{slug}/roles` for the role names; `POST
  /v2/organizations/{slug}/members/invitations` with `no-access`; with `read-only`;
  `GET /v1/organizations/{slug}/members` after; delete both invitations.
- Signal: 2xx vs 402 `payment_required` per role; whether the roles list contains
  `no-access`. Cost: none; cleanup: delete the invitations.

### SP11 (scoped-pats) - merge permission
- Claim and source: merge needs Production Branches read-write
  (https://supabase.com/changelog/branch-merge-requires-production-write); spec
  `v1-merge-a-branch` = `branching_production_write`.
- Setup: needs two dashboard-created scoped tokens (Development Branches read-write
  only; Production Branches read-write), a hand-off the lab already has for
  `PVLAB_SCOPED_PAT_<ROLE>` (`AGENTS.md:5453-5457`). Team parent plus one branch.
- Steps: with the dev-only token create, push, reset, delete a branch (expect 2xx) and
  merge (expect 403 with `missing_permissions`); the production token merges; a classic
  token merges; MCP `merge_branch` with the dev-only token.
- Signal: the exact `missing_permissions` array and whether the branch's migration
  history applies on success. Cost: one branch hour; delete it.

### PG06 (pg-minor-17-11) - tzdata
- Claim and source: https://supabase.com/changelog/tzdata-local-time-vancouver-edmonton-casablanca.
- Setup: local Docker, `supabase/postgres` 17.6.1.178 and 17.11.0.004 (already pulled
  for PG01-PG05).
- Steps: `select ts at time zone 'America/Vancouver'` around 2026-03-08, `Africa/Casablanca`
  around 2026-09-20, `America/Edmonton` around 2026-11-01 on both images; compare
  offsets with an independent tz source (system `zdump`).
- Signal: old image differs from `zdump` on at least one zone, new image agrees on all
  three. Cost: none.

### LO01b (lifecycle-ops) - status page shape
- Re-run LO01 read-only (no project). Already read today: keys now include
  `description`; 189 components; `unresolved.json` 404. Pass = gate fixtures updated
  with the new key and the unit tests still green. Cost: none.

### TPA09 (third-party-auth) - issuer URL validation via the API (optional)
- Claim and source: Dashboard rejects non-https, query, fragment, credentials
  (https://supabase.com/changelog/custom-oidc-third-party-auth).
- Setup: one Micro project; `POST /config/auth/third-party-auth {oidc_issuer_url}`.
- Steps: the five invalid shapes and one valid; then delete each.
- Signal: 400 vs 201 per shape. Cost: none beyond the project; delete same day.

### ER04 (edge-runtime-auth) - @supabase/server 1.10.0 (low priority)
- Re-run ER01 (80 cells) with 1.10.0 pinned and diff against the 1.9.1 run
  (`AGENTS.md:4185`). Pass = zero differing cells. Cost: one Micro, delete after.

## Not armed

Multigres hosted (invite only); Enterprise-managed MCP auth (needs SSO plus a Claude
org); .NET SDK; scoped PAT GA (already measured); #53343 pg_stat_statements claim
(community, optional extra on any new project: reset the password in the Dashboard and
read `pg_stat_statements` for a `SCRAM-SHA-256` query text).
- OpenAPI v1/v2 JSON and RSS copies: ~/.local/state/agent-work/lw16-raw-bulk/ (local only), regenerable from https://api.supabase.com/api/v1-json, /api/v2-json and https://supabase.com/rss.xml
