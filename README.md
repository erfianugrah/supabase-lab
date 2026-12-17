# supabase-lab

OpenTofu reference environments for Supabase platform features, validated end-to-end on disposable infrastructure. Each experiment is one OpenTofu state under `experiments/<name>/` - build, run the test suite, `make destroy` the same day. Where platform behaviour diverges from the docs (undocumented endpoints, auth-model gaps, multi-pass applies), the code comments and `RUNLOG.md` capture what was actually measured.

Current experiments (the committed ones; see `AGENTS.md` for per-experiment key
facts):

- `cross-project-auth` - can one project's identity be trusted by another, so a
  tenant's token survives being moved between projects.
- `tenant-consolidation` - many per-customer projects merged INTO one shared
  multi-tenant project, and the collisions that produces.
- `tenant-promotion` - the same road backwards: one tenant moved OUT of a shared
  project into its own, whether a client follows without re-authenticating, and
  what it takes to retire the identity left behind.
- `session-carry` - existing sessions across a move between two projects:
  whether one signing key can serve both (the same material can, under a
  different kid, but a kid is unique across projects, so the target still
  refuses source tokens), what the held access and refresh tokens do at the
  target, and the auth table (`auth.mfa_amr_claims`) that a copy of users,
  identities, sessions, refresh_tokens and mfa_factors misses for aal2
  sessions.
- `key-rotation` - what happens to a trusting project when the issuer rotates
  its signing key. Ported mechanism, run live 2026-08-25: the consumer-cache
  window reproduced; the revoked-key case (R03) still needs a dedicated run.
- `http-tier-lockdown` - restricting the HTTP tier.
- `privatelink-aws` - PrivateLink (VPC Lattice) to a Supabase project in
  ap-southeast-1 (demo region; region is one var - `aws_region` in
  experiment.tfvars - and both sides take it, since PrivateLink is
  same-region only): endpoint + SG (5432 AND 6543), Route53 PHZ for
  verify-full, in-VPC runner, CLI migration paths, network-restriction
  closure, restart behaviour.
- `identity-transfer` - an OAuth identity comes back with a new subject for
  an existing person (the Apple Developer team-transfer shape): linked by
  verified email, a new user, or the same user after a rewrite of the
  identity row. Driven through the Keycloak provider slot from a
  lab-controlled issuer worker, against a managed project (IT01-IT03) or a
  throwaway GoTrue in Docker (ITL1-ITL3, `make local-up`) for the questions
  that are about the Auth server's code rather than the platform's config
  surface: which stored copies of the subject and email a sign-in rewrites,
  where a `transfer_sub`-shaped claim lands, and which account-resolution
  decision arms the Before User Created hook.
- `edge-resilience` - what a client can do about platform incidents that
  are not theirs to fix: 26 measured modules (W01-W13, W15-W27; W14 was a
  manual drill) across JWT skew, edge cache/failover (Cloudflare worker),
  warm-standby replication and cutover, storage, realtime, edge functions,
  and pg_cron. `make battery` runs them unattended. See its
  FAILURE-MATRIX.md + RUNLOG.md.
- `platform-downtime` - what a platform operation (restart, resize,
  upgrade, pause) costs a client, per connection path, in measured
  seconds.
- `checkpointer-reset` - local-only rig (no OpenTofu): `supabase/postgres`
  vs vanilla `postgres` at the same 17.x line, clean vs unclean restart,
  and whether `pg_stat_checkpointer.stats_reset` survives. Its RUNLOG.md
  has the SIGKILL-during-checkpoint table across 17.4, 17.11 and 18.6
  (version-dependent).
- `redundant-writes` - local-only rig (no OpenTofu): what an upsert or UPDATE
  of unchanged rows writes (row versions, WAL, full-page images, dead tuples,
  VACUUM) on PG 15, PG 17 and the supabase CLI's Postgres image, how much each
  guard removes (`IS DISTINCT FROM` on DO UPDATE, pre-filtered batch, guarded
  MERGE, `suppress_redundant_updates_trigger()`), and `count(*)` vs
  `reltuples` vs `n_live_tup` across a stats reset, a crash and a load.
- `platform-facts` - not a behaviour test; harvests per-project facts
  (pg_settings, extensions, versions) for reference.
- `residency-facts` - the data-residency doc's claims as measured modules:
  the region catalogue endpoint, smart-group rejection in `region`,
  Cloudflare edge PoP, edge-function execution pinning, the storage CDN
  cache matrix (including a cached-private-object policy-bypass finding),
  realtime.messages partitioning, and the log-drain API surface.
- `pooler-semantics` - Supavisor session-vs-transaction mode behaviour,
  error codes, and capacity signatures. No OpenTofu state of its own: S01/S02
  run against `medium-serverless`'s project through that Makefile
  (`EXPERIMENT=pooler-semantics`). First run 2026-09-30: all nine features
  pass on every mode with ONE client per mode, which is the probe's shape, not
  a licence - see medium-serverless MS10 for the same pooler under 20 clients.
- `pdf-corpus-graph` - PDF corpus ingestion + entity graph experiment.
- `stripe-sync-schema` - does the Stripe Sync Engine's projected Postgres
  schema stay in sync with the Stripe API surface.
- `vault-root-key` - two projects; the migration-guide item about vault
  secrets and the project root key.
- `image-transformations` - Storage image transformation billing and runtime
  surface: which URL surfaces transform, docs-vs-runtime limits, edge cache
  and overwrite invalidation, signed-URL tampering, RLS on the render path,
  the rate ceiling, and the (dashboard-gated) billing counter.
- `instance-sizing` - compute-size gating across org classes: Nano rejected
  three ways on paid orgs, accepted on free orgs; smart region selection;
  the legacy paused-project one-way door; the free-org pause lifecycle.
- `sfp-platforms` - what a `platform`-plan (SfP) org actually unlocks vs Pro,
  measured: nano is the create default (correcting instance-sizing I01's
  "Nano absent" reading, which measured the upgrade catalogue), pausing is
  enforced, migrations are not gated, restore points 400, the OAuth BYO
  bridge 404 (S05 probed `POST /projects/{ref}/claim` and `/transfer`, which
  are not documented routes, so the 404 is not a platform finding; the
  documented claim-token route returned a token in s2z-wake).
  Self-provisioning modules, no OpenTofu state.
- `byo-oauth` - the Management API OAuth2 surface: authorize behaviour,
  the full token lifecycle (24 h tokens, refresh rotation, org-scoped
  grants, instant revocation), the contract-gated claim flow, and the
  project's own OAuth IdP with `client_id` in RLS.
- `rate-limits` - the Management API throttle surface: headers, 120/min,
  JSON 429 with retry-after, and the budget being cumulative across a
  user's PATs.
- `auth-refresh-race` - the supabase_flutter stale-refresh-token sign-out:
  reproduced the pre-fix defect (gotrue 2.21.0 destroys a valid session on
  `refresh_token_already_used`), confirmed the fix boundary (gotrue 2.22.0 /
  supabase_flutter 2.15.0), mapped the remaining deliberate sign-out paths on
  >= 2.15.0, and measured the GoTrue reuse semantics (parent tolerance,
  grandparent cutoff, config-propagation gap).
- `usage-metering` - per-project cost attribution: the estimator against a
  live org, exact per-key gateway metering, the control-plane store,
  idempotent rollups, and invoice-PDF reconciliation.
- `bu-attribution` - the platform facts behind per-business-unit cost
  attribution inside one `platform`-plan org: create returns the ref
  synchronously, the org-scoped
  listing is the sweep source (paginated), names are mutable, deleted refs
  leave the listings, branches are unlisted and link to their parent only
  through the parent's `/branches`. Self-provisioning, no OpenTofu state.
  Plan: docs/plans/2026-10-02-bu-attribution.md.
- `compute-disk` - everything about compute sizing and disk across plans:
  per-size pg limits (D01), disk semantics + modification quota (D02/D03),
  the autoscale config surface (D04/D07), the free-org autoscale/read-only
  lifecycle (D05/D06/D06b), the dashboard-only IOPS gate (D08),
  upgrade/downgrade timing + sampled downtime (D09), the paid-plan fill -
  autoscale, read-only, disk-full and recovery on Pro (D10), the grow
  steps from a 2 GB volume (D11), the spend cap against a manual disk grow
  past the 8 GB baseline (D12), and a live IOPS and throughput raise under
  sampled connections, where a size change also starts the D03 four-hour
  quota (D13). Root reference: COMPUTE-DISK.md.
- `rls-policy-cost` - the cost of an RLS policy: whether `(select auth.uid())`
  hoists (InitPlan, access-control-neutral), what an index does to that win,
  and how a joined table inside an EXISTS policy behaves. Synthetic fixtures
  only, run through the session pooler.
- `rls-wire-claims` - keeping per-user RLS while dropping PostgREST/GoTrue by
  setting `request.jwt.claims` over the wire; validates the lexicanum
  `rls-without-supabase-auth` reference.
- `iap-lockdown` - how far a managed project's HTTP surfaces lock down, and
  putting an Identity-Aware Proxy over the Data API. The per-surface x lever
  inventory (L01-L09: realtime private_only, key revocation, storage + signed
  URLs, EF verify_jwt, grant/RLS write-policy holes, the pre-request filter
  that does NOT fire on hosted), then third-party auth AS the IAP with RLS
  keyed on the issuer claim - a self-minted ES256 issuer (JWKS from an Edge
  Function) for browserless testing, plus the Cloudflare Access / Worker proxy
  path. Cloudflare pieces are OpenTofu (gated on `enable_cloudflare`).
- `edge-function-limits` - the ceilings that get reported as one "Edge
  Functions limit", measured one at a time (2026-09-02): functions per
  project as an entitlement (free 100 / pro 1000 / team 2000), function size
  by bundling path (API 8 MB refused with `413 request entity too large`,
  local CLI bundling lands 8 MB and refuses 24 MB with the same 413), the
  four secrets limits at their exact boundaries, silent loss under parallel
  deploys (24x 201 with 10 landed; 8 CLI processes x 3 functions exit 0 with
  9/24 functions landed; no 429 on any deploy response or in any process
  output), 409 as the same-slug race signature, the runtime
  restrictions (HTML->text/plain on GET only, port 25 hangs while 587 was
  reachable, static files via API deploy 201 with the asset missing), and
  546 WORKER_RESOURCE_LIMIT for both CPU and memory. Second wave the same
  day: both log limits bite exactly (10,000 chars + a truncation marker; first
  100 of 150 events), an active stream is cut at 395 s (docs 400 s), the
  recursive cap did not bite at ~110k nested calls/min (27 x 429
  RATE_LIMIT_EXCEEDED across ~59.6k chains, ~119k nested calls), and ten
  delete-during-deploy rounds plus
  five 4-wide same-slug rounds showed no corruption. Pure triage classifier
  under `lib/`, unit tested on the verbatim strings. Re-run 2026-10-19 on
  CLI 2.121.0: explicit `--use-docker` lands 8 MB with Docker up, and with
  Docker unreachable falls back to the API path (413 at 8 MB) like the
  default, so the flag does not fail closed; under 5 MB that fallback exits
  0 and lands. Write-up:
  https://erfi.dev/reference/supabase-edge-function-limits/
- `edge-burst` - whether a non-recursive burst against one Edge Function
  draws 429 `RATE_LIMIT_EXCEEDED` (the error-codes page, read 2026-11-04,
  attributes that code to recursive or nested calls). 2026-11-04, ap-northeast-1, Team org, one
  self-provisioned Micro per run: open-loop steps from 25 to 2,400 req/s
  against a no-op function and from 25 to 800 req/s against a function
  making one supabase-js `rpc()`, plus 1,000-request bursts through 450 and
  150 lanes, from one client. No 429 of any kind; the highest step without a
  client flag was 1,200 req/s (no-op). Open-loop generator with an
  in-flight cap under `lib/load.ts`, unit tested.
- `self-hosted-auth` - a GoTrue you run yourself against a managed project's
  Postgres (session pooler, `postgres` role, `search_path=auth`): it shares
  the auth schema, its HS256 tokens (legacy `jwt_secret`) are accepted by
  managed Auth and PostgREST, refresh tokens redeem across both sides, and
  with the platform's ES256 public key supplied as a verify-only JWK the trust
  is mutual. Measured 2026-09-02: `supabase_auth_admin` is reserved; the
  managed PostgREST rejects an HS256 token that carries any kid (`401
  PGRST301`) while the managed GoTrue accepts the same token; revoking the
  legacy HS256 signing key kills the self-hosted tokens in 3-6 s and the
  legacy anon/service_role API keys with them; with its own ES256 key, the
  public half published from an Edge Function and registered as third-party
  auth, the self-hosted GoTrue's tokens survive that revoke. Write-up:
  https://erfi.dev/reference/supabase-auth-end-to-end/
- `security-lockdown` - the broader security surface beyond the IAP: the
  Management API security advisor (catches every seeded exposure), network
  restrictions gating only the DB/pooler socket (REST keeps answering), the
  auth-hardening levers, and the honest Data API answer - the managed PostgREST
  off and your own PostgREST (v16.2) serving the same Postgres through the
  session pooler, fronted by a `db-pre-request` IP filter and an nginx
  `limit_req` rate limiter. Also the PostgREST connection-role separation,
  Vault, pg_net egress, pgaudit/PITR, and the socket lock. Review gap-plugging
  (S13-S15, 2026-08-31): column-level grants close the column a row UPDATE
  policy leaves open (write to a withheld column -> 401/42501); the Auth
  switch-on levers a customer can turn on (before-user-created hook, CAPTCHA,
  configurable rate limits) are present and settable; and Storage/Realtime
  answer with the Data API off, so a db-pre-request (a PostgREST control) never
  reaches them.
- `github-branching` - two projects connected to one GitHub repository, each
  with its own working directory (`apps/a`, `apps/b`). Measured 2026-09-23:
  with "Supabase changes only" off each project created a preview for all five
  pull request shapes; with it on, only for those changing its own
  `<workdir>/supabase/` (GB01 tested migrations only; GB04 the other kinds). Every connected project posts check-runs named
  `Supabase Preview` to every pull request commit (`skipped` from every
  project, and only `skipped` from one that does not branch), so the docs'
  wait-by-check-name workflow for app A read project B's run on both an A-only
  and a two-app pull request. Per project, the Management API branch list
  ended on `MIGRATIONS_FAILED` for a broken migration and `FUNCTIONS_DEPLOYED`
  for a valid one, but read `FUNCTIONS_DEPLOYED` on both at the first 15 s
  sample, before `CREATING_PROJECT`. With changes-only on, each of the four
  file kinds tried under `<workdir>/supabase/` (seed, config comment, new
  function, a non-CLI file) triggered; a migration pushed to a pull request
  that opened without Supabase changes needed a close and reopen to preview;
  a pushed `seed.sql` change did not re-seed; and merging an A-only pull
  request still started a production action run on B. Measured 2026-09-29
  (GB07, project A): an Edge Function secret set on the parent, not referenced
  in `config.toml`, reached none of the three previews that returned a
  reading; a dotenvx-encrypted `.env.preview`, with its private key set on the
  parent, reached the preview's function; a `.env.preview` built the same way
  but encrypted to a key the parent does not hold failed the run at `clone`
  while the branch `status` read `MIGRATIONS_FAILED`; and an `env()` reference
  with no value anywhere deployed with every step `EXITED` and the secret
  absent.

- `wrappers-delete-scope` - what one dashboard Wrappers Delete or Edit removes,
  replaying the SQL Studio's own pg-meta generates (pinned commit). Measured
  2026-09-23 on five BigQuery connections: created in the dashboard, each owns
  its foreign data wrapper and a Delete removes one; set up in SQL on one shared
  wrapper, a Delete on any row removes all five servers, their foreign tables
  and views built on them (Vault secrets left behind), and an Edit leaves only
  the edited connection. `drop foreign table` + `drop server` without cascade
  removes exactly one, and RESTRICT refuses each over-reach.
- `medium-serverless` - one Medium project in ap-southeast-2 on a Team org,
  probed from an IPv4-only vantage as a serverless client would see it: the
  IPv4 add-on switch (a DNS gap longer than ten minutes from this resolver),
  a network restriction per Postgres path (Supavisor refuses by name, the
  direct and dedicated-pooler paths drop to a client timeout), role-level
  `statement_timeout` and `idle_in_transaction_session_timeout` through both
  poolers (a dead client's backend is closed by the pooler itself; a hung one
  needs the role timeout), which client strings reach which log source
  (object paths and failing SQL literals do, a Realtime topic did not), Prisma
  6.19 on each pooled path (Supavisor transaction mode needs `pgbouncer=true`
  or breaks; the dedicated PgBouncer does not, and the flag costs about five
  times the latency on either), the dedicated pooler's CPU cost under equal
  load, the client ramp to the published 600 on both poolers, a same-region
  read replica, and a Medium to Large resize per path. Measured 2026-09-30;
  see its RUNLOG.
- `tls-surface` - one micro project, every TLS surface it exposes, from an
  IPv4-only vantage: protocol versions, a one-handshake-per-suite cipher
  enumeration, certificates, SNI/ALPN/HTTP/3/HSTS and port 80 on each HTTPS
  name (project API, Storage, legacy functions host, Management API, custom
  domain); a CBC-only client on every service route; protocols, suites, chain
  and the libpq sslmode matrix on Supavisor, direct 5432 and the dedicated
  PgBouncer; SSL enforcement on and off (each switch restarts Postgres); and
  outbound TLS from pg_net and an Edge Function. Built to be re-run and
  compared with `make diff`. Measured 2026-10-02; see its RUNLOG.
- `static-hosting` - can a project stand in for Cloudflare Pages or Netlify?
  A real Astro build (Tailwind, a self-hosted font, a React island; `site/`)
  deployed to a public Storage bucket and to an Edge Function and loaded in
  headless Chromium next to a local static-server control, plus a
  per-file-type content-type matrix and the Storage site mechanics (index
  documents, 404s, cache, overwrite visibility). Then the one documented
  exception - a custom domain, which renders HTML from a function but only
  under `/functions/v1/<slug>/` - and, as a contrast, a Cloudflare Worker in
  front. Measured 2026-10-06; see its RUNLOG.
- `governed-starter-kit` - a starter kit for internal apps built on Supabase
  by teams that are not database specialists, with the guardrails owned by a
  platform team: department tenancy from `app_metadata`, RLS and column
  grants on every table, an in-app agent that runs as the signed-in user,
  a decision webhook, a coding agent building and deploying an app on a
  scoped MCP server, self-service project provisioning, and a reversible
  troubleshooting segment. Two Team-org projects, rebuilt with `make up`.
  Measured 2026-10-05 to 2026-10-07; see its README and RUNLOG. K06 deploys
  the Select 2026 MCP server block (Supabase Middleware 1.0) and checks OAuth
  discovery, per-user RLS and `client_id` RLS end to end; K07 measures the
  hosted MCP server's confirmations (destructive SQL, paid branches,
  `skip_elicitations`) by client capability, including Claude Code with an
  Elicitation hook. Both provision their own project (`make mcp-probe`);
  measured 2026-10-10.
- `data-api-defaults` - what a project created through `POST /v1/projects`
  does with the Data API defaults that changed in 2026: default table
  privileges in `public` (and the 42501 grant hint after the opt-in revoke),
  pg_graphql absent by default and refused introspection, the `GET /rest/v1/`
  OpenAPI spec per key type and its Management API replacement, `CREATE
  EXTENSION ... VERSION` ignored with a warning, and the realtime-schema
  lockdown as `postgres`. One Pro project per run (DD01-DD04, DD99). Measured
  2026-10-10; see its RUNLOG.
- `advisor-coverage` - the built-in security and performance advisors
  against a community single-file SQL audit (supabase-audit, fetched pinned
  by commit) on 36 seeded schema issues: which side catches each, and an
  anon request through the Data API wherever they disagree on an exposure.
  One Pro project per run (AV01-AV03, AV99). Measured 2026-10-23, two runs;
  see its RUNLOG.
- `data-api-capacity` - the Data API (PostgREST) connection pool and
  capacity: pool size with `db_pool` unset per compute size, what a client
  sees behind a full pool (504 PGRST003, resends), what a `/postgrest` PATCH
  restarts, statement timeouts per role, throughput under request rate on
  Small and 4XL, what the `pgrst_db_pool_*` series on the metrics endpoint
  count and how often they change, connections left after a statement-timeout
  burst, `db_pool` size once requests queue, and a 4XL under a mixed load from
  in-region Edge Function clients (DC01-DC08, DC99). Self-provisioning, one
  Pro project per run. Measured 2026-10-22/23; see its
  RUNLOG and https://erfi.dev/reference/supabase-data-api-capacity/.
- `pgnet-under-load` - hosted `pg_net` (0.20.4) with slow, hung and
  unreliable receivers: the `timeout_milliseconds` default (5000) and the
  absent `max_timeout_ms` ceiling, head-of-line blocking between batches of
  200, timeouts under database CPU saturation attributed across a Cloudflare
  Worker and two Edge Functions, why the timeout `error_msg` phase split
  does not locate a timeout, and delivery of 1,000 messages through raw
  `pg_net`, a retry job and `pgmq` (NL01-NL05, NL99). Self-provisioning,
  Micro and Large Pro projects plus a workers.dev receiver. Measured
  2026-10-26; see its RUNLOG.
- `hyperdrive-direct` - Cloudflare Hyperdrive against the direct connection:
  reaching the IPv6-only host without the IPv4 add-on and named prepared
  statements (H01, Micro, 2026-10-05), and Hyperdrive and the Data API sharing
  `max_connections` on Small: usable slots, the origin connection limit,
  which side fails first and with what error, and recovery (H02, two runs),
  then when idle origin connections close and why the Data API answers 503
  PGRST002 when Hyperdrive fills the slots (H03, three runs), 2026-10-23.
  Self-provisioning with wrangler; see its RUNLOG.
- `realtime-surface` - Realtime behaviour from changelog and blog claims:
  Postgres Changes AND filters, operators, `select` and DELETE; loss during a
  disconnect and a heartbeat canary; Broadcast Replay limits; binary Broadcast
  across three send paths and two client versions. Self-provisioning (Pro
  org), RT01-RT04, n = 1 per row. Measured 2026-10-10; see its RUNLOG.
- `auth-providers` - custom OIDC provider quota, PKCE, `email_optional` and
  audience; passkeys with a CDP virtual authenticator; a per-method sign-in
  canary; SAML SSO without a third-party IdP (AU01-AU04). Self-provisioning,
  Pro org. Measured 2026-10-10; see its RUNLOG.
- `observability-surface` - what the observability surface does when probed
  from outside: supabase-js trace propagation by release and packaging, the
  Health Check Advisors' firing rule (inferred: a failing-request count of
  about 5 in each of two five-minute buckets, not the stated 10% share; bucket
  alignment and other volumes not run) with detection,
  cache and clearing times, a 36-minute log-ingestion canary, `supabase
  notebooks` pull and push, and a log-drain sink that is ready but blocked on
  an organization-level API gate. Self-provisioning, no OpenTofu state.
  Measured 2026-10-10; see its RUNLOG.
- `logs-volume` - log rows and size per client action by source (REST read
  and write, bulk vs single insert, Edge Functions with 0 / 1 / 10 console
  lines, `getUser` vs `getClaims`, cached public Storage reads, Realtime
  broadcast, an idle project), and what `log_statement`,
  `log_min_duration_statement` and `pgaudit.log` add per statement depending
  on the role they are set on and the connection path, and what
  `RAISE NOTICE` / `RAISE LOG` add at defaults. Self-provisioning, Pro org,
  LV01-LV02. Measured 2026-10-15; see its RUNLOG.
- `edge-runtime-auth` - `@supabase/server` auth modes (`none`, `user`,
  `secret`, `publishable`, `['user','secret']`) against 14 credential
  presentations on an Edge Function and on the Workers runtime (workerd in a
  container, and the same Worker deployed to Cloudflare Workers), plus an Edge
  Function canary: redeploy version drift, whether `supabase-js`
  `functions.invoke` retries a 503, and p50/p95 over a 600 s window against an
  RPC twin. Self-provisioning, no OpenTofu state. Measured 2026-10-10; see its
  RUNLOG.
- `lifecycle-ops` - the status page as a per-region change gate, create
  through a region-fallback wrapper with an abandoned and re-sent POST, and an
  n = 5 restart envelope over REST, Auth, Storage, pooler and direct
  (LO01, LO03-LO05). Self-provisioning, no OpenTofu state. Measured 2026-10-10; see
  its RUNLOG.
- `restore-paths` - restore paths on Pro and Free: which exist through the
  Management API, PITR restore per-path outage, which database password and
  whether Storage survive, and Free pause and unpause timing (RP01-RP03).
  Self-provisioning. Measured 2026-10-10; see its RUNLOG.
- `pooler-checkout` - Supavisor transaction-pool exhaustion
  (`ECHECKOUTTIMEOUT`), fallback to session, direct and dedicated poolers,
  node-postgres, postgres.js and Prisma behaviour under a TCP reset, and an
  `aws-0` host lint. Self-provisioning, Micro. Measured 2026-10-10; see its
  RUNLOG. PC08 (2026-11-04, one adopted Small project, ap-northeast-1)
  runs pgjdbc with HikariCP in Docker through direct, Supavisor session,
  Supavisor transaction and the dedicated PgBouncer: default server-side
  prepare fails on Supavisor transaction mode at 12 and 40 connections
  (fewer not tested), including rows returned for the wrong id with no
  error, and `prepareThreshold=0` runs clean; it also covers Hikari pools
  larger than the session pool (refused at fill; workers time out after
  30 s) and 40 connections on a transaction pool (queued; FATAL after 60 s
  on Supavisor, 80 s on the dedicated pooler).
- `jit-db-access` - temporary token-based database access: grant a role with
  an expiry through the Management API, log in with the PAT as the Postgres
  password through the shared pooler and the direct path, and measure expiry
  (epoch seconds enforced; the docs' millisecond example does not expire),
  revocation (new logins stop, open sessions survive), `allowed_networks` on
  the pooler path, and what postgres_logs and supavisor_logs record.
  Self-provisioning, no OpenTofu state. Measured 2026-10-10; see its RUNLOG.
- `client-retries` - what the supabase-js PostgREST retry policy does on the
  wire (statuses, methods, `Retry-After`, opt-out names per version, timeouts)
  and two client policies that the built-in retries lack: a deadline plus one
  hedged GET, and refresh-then-retry on a 401. Self-provisioning (CR01, CR02);
  CR03 and CR04 need no project. Measured 2026-10-10; see its RUNLOG.
- `hostname-path` - a custom hostname on a Pro project: OAuth callback, `iss`
  and SDK URL hosts (HP02-HP05), resolution through six paths and a local
  NXDOMAIN-on-`supabase.co` rig with an app on the custom hostname
  (HP06-HP07), and phase-split latency (HP08). Self-provisioning; needs
  Cloudflare DNS and Docker. Measured 2026-10-10; see its RUNLOG.
- `storage-surface` - the Storage direct-SQL delete guard and orphaned
  objects, list v1 against cursor v2 at depth, and S3-endpoint handling of
  special-character keys with the AWS SDK v3 (SS01, SS02, measured
  2026-10-10); then 2 GiB multipart and TUS upload and resume, the range
  matrix per read path and host, conditionals, checksums, CORS, error bodies,
  CDN cold and warm reads, SSE headers, a managed against self-hosted diff at
  Storage 1.74.0 and 1.80.2, and a region and key-surface read (SS03-SS07,
  measured 2026-10-12). Self-provisioning; the self-hosted rows need Docker.
  See its RUNLOG.
- `client-keyed-objects` - one envelope-encrypted reference app (AES-256-GCM
  per 8 MiB chunk, data key wrapped by an external key service, Postgres
  catalogue under RLS) with the same migrations and client on two managed
  regions and a self-hosted stack: ranged reads over ciphertext, tamper
  refusal, a ciphertext-only scan, key service down, user-token multipart
  resume, a browser client, and error-shape parity (CK01-CK13).
  Self-provisioning; needs Docker. Measured 2026-10-12; see its RUNLOG.
- `cipherstash-eql` - CipherStash EQL v3 searchable ciphertext in a Supabase
  catalogue table: the installer as the non-superuser `postgres` role, the
  grants a reading role needs once an EQL index exists (measured for
  `authenticated` and a SELECT-only role), equality through PostgREST under
  RLS, and a data key held in a storage-only encrypted column. A local
  Docker rig (supabase/postgres 17.11 plus PostgREST 14.17) and one managed
  Pro-org project gave the same results with ciphertext from an in-memory
  fake key source; a second part with real ZeroKMS keys runs CipherStash's
  supabase-js wrapper on managed projects: filters, ranges and ordering under
  RLS, latency, ZeroKMS outages, what the gateway logs keep, federation and
  lock context (ZK01-ZK07, ZK06b, ZK07b). Measured 2026-10-19; see its RUNLOG.
- `pipelines` - Supabase Pipelines (public alpha): what a PAT can reach
  (nothing of the managed service), and replication behaviour of the
  open-source engine against a Pro project with a local DuckLake destination:
  initial copy, lag against batch wait, RLS, DDL propagation, duplicates after
  a forced restart, and retained WAL and slot invalidation while stopped
  (PL01-PL08, PL99). Run: `make -C experiments/pipelines run`. Measured
  2026-10-10; see its RUNLOG.
- `orioledb` - hosted OrioleDB against heap: redundant-writes counters, bloat
  after repeated UPDATEs, a pgbench pair, per-table access methods, what
  refuses or crashes on an OrioleDB table, PITR, logical replication and
  Realtime. Live, about five small projects in a Pro org. Measured 2026-10-10;
  OR11 (the S3-mode settings on a hosted project) 2026-10-21. See its RUNLOG.
- `wal-on-s3` - OrioleDB's experimental S3 mode on a local Docker rig
  (OrioleDB beta19, RustFS): bucket contents at a checkpoint, restores after
  losing the instance, eviction and cold reads, commit rate with S3 on and
  off (WS01). Docker only. Measured 2026-10-21; see its RUNLOG.
- `branching-nogit` - branching without git: a change written to a git-less
  branch through the SQL route reaches `GET /diff` but not the parent on `POST
  /merge`; the same objects through the migrations route do (BN01-BN03).
  Self-provisioning, Pro org. Measured 2026-10-10; see its RUNLOG.
- `replica-routing` - where the API load balancer sends a GET with a
  cross-region read replica, read-your-writes after a write, and
  `max_standby_streaming_delay` cancellation of a long replica query (RR01).
  Self-provisioning, Pro org. Measured 2026-10-10; see its RUNLOG.
- `scoped-pats` - what a scoped personal access token can create, read and
  write through the Management API: creation surface, a per-permission matrix
  from the OpenAPI `x-fga-permissions`, the SQL read-only boundary, CLI
  `whoami`, and the per-route rate-limit header. Token-dependent modules
  self-skip until `PVLAB_SCOPED_PAT_*` are supplied. Measured 2026-10-10 with
  the full-access lab token standing in (no narrow-scope token was available);
  see its RUNLOG.
- `free-email-templates` - whether new free-plan projects can edit auth email
  templates through the Management API, on default SMTP and on dummy custom
  SMTP, with a Pro-org control (FE01, FE02). Self-provisioning. Measured
  2026-10-10; see its RUNLOG.
- `mgmt-api-faults` - a fault-injecting proxy in front of api.supabase.com:
  retries on 5xx and 429, partial apply and orphaned state, and duplicate
  POSTs, for the supabase CLI, the OpenTofu provider and the harness client
  (MF01-MF05). Measured 2026-10-10; see its RUNLOG.
- `pg-minor-17-11` - the 17.6 to 17.11 and 15.14 to 15.19 minor on four
  extension behaviours the changelog flags (pgcrypto legacy ciphers,
  non-built-in operator estimators, btree_gist NaN, ltree), measured on the
  public images in local Docker. Measured 2026-10-10; see its RUNLOG.
- `cli-surface` - Supabase CLI 2.120.0: pg-delta against migra by catalog
  fingerprint, a declarative sync round trip, `config pull`, `pull` and linked
  diff on a throwaway project, and the experimental native stack in a
  container with no Docker (one stack, three worktrees, drift).
  Self-provisioning. Measured 2026-10-10; see its RUNLOG.
- `self-hosted-defaults` - a local rig on a pinned supabase/supabase `docker/`
  checkout that asserts the 2026 defaults against a running stack: the Envoy
  gateway (no Kong, no 8443, with a Kong-override control), `sb_` keys through
  Envoy and the role PostgREST sees, Postgres 17 with `pg_graphql` off, Studio
  and postgres-meta as `postgres`, logs only via `docker-compose.logs.yml`,
  and `API_EXTERNAL_URL` with `/auth/v1` and SAML at `/auth/v1/sso/saml/*`
  (SD01-SD08). No project, no PAT, no cloud spend. Measured 2026-10-10; see
  its RUNLOG.
- `multigres` - Multigres OSS failover: kill the primary under a write load
  (postgres crash, cell loss, hung primary, lagging standby), count
  acknowledged-but-lost commits against a client-side commit log, plus the
  pooler feature matrix through the gateway. Local Docker, no cloud resources.
  Measured 2026-10-10; see its RUNLOG.
- `terraform-edge-functions` - the OpenTofu `supabase_edge_function` and
  `supabase_edge_function_secrets` resources with 24 functions at
  `-parallelism=24`: tofu reports 25 created, the API lists 3 to 5, the rest
  answer 200 but are not listed; updates land with exit 1, at
  `-parallelism=1` too; a width-24 destroy leaves the listed functions in
  place and empties state. Create and destroy at `-parallelism=1` are clean.
  Measured 2026-10-10; see its RUNLOG.
- `sqlite-edge-compare` - Turso (libSQL), Cloudflare D1 and Supabase Postgres
  (Hyperdrive with and without caching, and PostgREST) on eight workloads from
  one probe Worker, all in Sydney: database-per-tenant create to first query,
  point reads, job-state writes and the per-invocation query ceiling, write
  contention up to 64 writers, an event log, full-text and vector search,
  transaction semantics (D1 has `batch()`, no `BEGIN`) and a Turso embedded
  replica (TD01-TD08). Self-provisioning, Pro org plus Turso and Cloudflare
  accounts. Measured 2026-10-15; see its README (by use case) and RUNLOG.
- `compute-surface` - Supabase Compute (private alpha): CS00 records the
  enrollment gate on the published v2 compute routes (list, get, upload
  slot, deploy, delete), the org entitlement keys and the CLI's
  experimental `supabase compute` command, without deploying anything.
  Self-provisioning, one Micro project, Pro org. Measured 2026-10-23: gate
  closed (`404 compute_not_enabled` on every route); see its RUNLOG.
- `collation-drift` - collation version mismatch after a C library or ICU
  change in local Docker: warning text, index consequences, REFRESH
  COLLATION VERSION without REINDEX, a replica on a newer image, amd64 vs
  arm64 (CD01-CD06). Measured 2026-12-03; see its RUNLOG.
- `lock-table` - SQLSTATE 53200 failure points of CREATE, DROP SCHEMA
  CASCADE, ownership changes, single-transaction restore and pg_dump against
  table count, and predicate-lock exhaustion under SERIALIZABLE, on the
  supabase/postgres images in local Docker (LT01-LT03; LT04 hosted scaffold,
  not applied). Measured 2026-12-03; see its RUNLOG.
- `multixact-slru` - MultiXact creation and SLRU pressure from FK inserts
  into a hot parent row, buffer sizes, mitigations and client counts, stock
  and supabase/postgres 17.11 and 15.19 in local Docker (MX00-MX06; MX05
  hosted scaffold, not applied). Measured 2026-12-03; see its RUNLOG.
- `hnsw-plan-shapes` - which query shapes use an HNSW index, tenant filters
  and iterative scan, partial indexes, pg_stat_statements entries for
  literal embeddings, idx_scan resets and build time against
  maintenance_work_mem, in local Docker (HP00-HP04). Measured 2026-12-03;
  see its RUNLOG.
- `lock-queue` - lock_timeout per statement, readers queued behind a waiting
  ACCESS EXCLUSIVE through PostgREST and PgBouncer, pooler recovery and a
  retry-loop migration recipe, in local Docker (LQ01-LQ04). Measured
  2026-12-03; see its RUNLOG.
- `extension-acl` - anon write access to extension-owned tables (PostGIS
  spatial_ref_sys) through PostgREST and pg_graphql on the supabase/postgres
  image, what the postgres role can and cannot revoke, relocation routes and
  an image-wide survey (EA01-EA05, EA07; EA06 hosted, not run). Measured
  2026-12-03; see its RUNLOG.
- `replica-parity` - hosted read replicas: settings parity with the primary,
  replica volume size, hot_standby_feedback with a long query, disk after
  promotion (RPA01-RPA04). RPA01-RPA03 run once on 2026-12-04 (RPA03 arm B
  measured nothing); RPA04 not run (the OpenAPI document read 2026-12-03 lists
  no route that promotes a replica); see its RUNLOG, and
  its README for the cost and the run commands.
- `pitr-after-restore` - which PITR targets stay selectable after an
  in-place restore, and what a second restore keeps (PAR01-PAR02). PAR01 run
  once on 2026-12-04; PAR02 not run; see its RUNLOG and README.
- `rpc-serialization-retry` - a function that raises SQLSTATE 40001 behind
  PostgREST 12.2.12, 13.0.8, 14.18, 16.0 and 16.6: retry loop, what ends it,
  log bytes per attempt, MultiXact growth with a second locker, other codes
  and genuine conflicts, in local Docker (RS00-RS04). Measured 2026-12-03;
  see its RUNLOG.

## Ad-hoc platform probes (no experiment dir)

Small Management API probes that never graduated to an experiment. Full
write-ups publish to lexicanum (erfi.dev).

- **Branching: clearing a persistent branch's git link** (2026-08-21) -
  `PATCH /v1/branches/{id}` with `{"git_branch":""}` detaches a persistent
  branch from its git branch without delete/recreate (empty string clears;
  `null` is silently treated as field-absent). A/B: linked push -> `Supabase
  Preview` check run `in_progress` + branch redeploys; unlinked push -> check
  run `skipped`, branch untouched. Reversible by setting the name back; the
  CLI path is `supabase branches update <name> --git-branch ""`. Adjacent:
  `DELETE` on a persistent branch 400s - PATCH `persistent:false` first.
  Guide: https://erfi.dev/guides/supabase-branch-detach-git-link/

- **logs.all -> logs Management API migration dry-run** (2026-08-22;
  `logs.all` removed 2026-09-23) - probed on a standing project. Old
  `logs.all` still serves BigQuery dialect today (rejects ClickHouse
  `count()`); new `logs` is ClickHouse-only and GET-only (POST 404s). The
  official migration guide's example is WRONG: `WHERE source_name =
  'edge_logs'` fails with `Field "source_name" does not exist` - the real
  column is `source` (the OpenAPI description says `source`; the changelog
  example says `source_name`). Working minimal migration:
  `SELECT timestamp, event_message FROM logs WHERE source = 'edge_logs'
  ORDER BY timestamp DESC LIMIT 3`. Also measured: `log_attributes['key']`
  map access replaces BigQuery `unnest(metadata)` (which now errors);
  `SELECT *` fails (explicit columns required); `timestamp` changes from
  microsecond int to ISO string; dialect/parse failures return HTTP 200 in
  the `{result,error}` envelope (`Backend error! Retry your query.`);
  no deprecation/sunset header on `logs.all`; `x-ratelimit-limit: 10`.
  Sources seen: edge_logs, postgres_logs, pgbouncer_logs, storage_logs,
  realtime_logs. Lab callers until 2026-10-10 were edge-resilience W27, security-lockdown
  S18 and data-api-reenable DA02L; all three were ported to the unified `logs`
  endpoint that day and `logsAllQuery` is deleted (the s2z-wake surface list
  keeps its `logs.all` readings as pre-2026-09-23 history).
  Full write-up: https://erfi.dev/guides/supabase-management-api-logs-endpoint/

## Setup (once)

```sh
aws configure sso            # or export AWS creds - none configured on a fresh box
make secrets-decrypt         # writes secrets.tfvars from secrets.enc.tfvars
```

On a fresh machine, restore the age private key to `~/.config/sops/age/keys.txt`
(mode 600) before the decrypt, or point `SOPS_AGE_KEY_FILE` at it; `make` then
works non-interactively. Without the key the decrypt just fails; `.sops.yaml` carries
only the public recipient. To give someone else access, add their age public key
as a second recipient in `.sops.yaml` and re-run `make secrets-encrypt`.

`secrets.tfvars` holds: Supabase PAT, org id, AWS account id, DB password,
break-glass CIDR, and optionally the AWS access key pair. Edit +
`make secrets-encrypt` to update the committed copy.

AWS auth works two ways. Fill `aws_access_key_id` / `aws_secret_access_key`
in `secrets.tfvars` and the provider uses them directly - highest precedence
in the AWS chain, so a stale key pair exported in your shell cannot break the
run. Leave them empty and everything falls back to the ambient chain
(`aws configure sso`, a named profile, or env vars). The Makefile exports the
same values for its own `aws` CLI calls. `suite.sh` (`make suite`) unsets
`AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` and uses the ambient chain, so
its `aws` and SSM calls can disagree with tofu when the two differ.

`make suite` passes the DB password, PAT and anon key to the runner inside
the SSM `send-command` payload - nothing secret is baked into the instance,
but SSM keeps command parameters in its command history (retention not
checked). Only the anon key dies with the project: the PAT and `db_password`
come from the repo-wide `secrets.tfvars`, which other experiments share, so a
copy in that history stays valid after `make destroy`
(work-supabase-lab#422). Use Parameter Store SecureString or Secrets Manager
with an instance-role read if you lift this pattern into an environment that
outlives the test.

## Running an experiment (privatelink-aws)

```sh
cd experiments/privatelink-aws
tofu init
make phase1          # project only; the association is a dashboard click (or -var send_association=true with a session JWT)
make wait-ready      # polls association status (needs a dashboard session JWT - PATs get 401; or just watch the dashboard)
make arns            # RAM share + resource config ARNs -> arns.tfvars
make phase2          # VPC, endpoint, PHZ, runner
make suite           # typed harness, both vantages: connectivity, TLS modes,
                     # latency/pgbench, Data API, CLI migration paths, ceiling,
                     # Lambda; merges into evidence/<ts>/REPORT.md
make destroy         # when done - NAT + endpoint are the hourly costs
make suite-clean     # remove the suite artifact bucket (not tofu-tracked)
```

`./suite.sh --destructive` adds the tests that mutate or interrupt the
environment (association delete, network-ACL change, Data API disable,
Realtime private-only, restart paths, read replica). They are deferred to the
end so the read-only battery always produces results first.

Suite evidence lands locally in `experiments/privatelink-aws/evidence/<ts>/`
(gitignored): `REPORT.md` plus the raw JSON artifacts from both vantages. The
harness compiles to a single binary that is staged to the runner over an S3
presigned URL, so nothing test-related is baked into the AMI. For interactive
work, `make ssm` gives a shell on the runner where `pvlab --where runner` can
be re-run by hand.

See `experiments/privatelink-aws/RUNLOG.md` for what each run established
and the measured numbers.

## Cost note

NAT gateway + VPC endpoint + t3.micro is roughly $2.50/day (an estimate from list prices, not a bill). The lab is
designed to be applied and destroyed within a day. The Supabase project is
deleted with `make destroy` (it is a tofu resource).
