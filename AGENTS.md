# AGENTS.md - supabase-lab

Disposable e2e validation environments for Supabase platform behaviour.
Methodology: validate empirically on throwaway infra before asserting
platform behaviour or writing it into docs
(see ~/.pi/agent/skills/validating-empirically/SKILL.md and
~/.pi/agent/skills/sa-pov/SKILL.md).

## Before adding an experiment or an arm

Run the `searching-prior-art` sweep first and write its ledger into the plan or
the RUNLOG header: this file's key-facts blocks and every
`experiments/*/RUNLOG.md` (`rg -n -i '<identifiers>'`), the published pages in
`~/lexicanum/src/content/docs`, session history, the board, vendor docs and
code, and for work questions Notion, Slack and what the customer was told. A
result already recorded here is cited by module id and date, and re-run only
when the platform changed since. 2026-11-23: edge-private-flow H4 re-ran the
S22a ground (a spoofed `cf-connecting-ip` among four forged headers -> 403, the
trigger not isolated) because this step was skipped.

A "no API route for X" claim covers every Management API spec, v0
(experimental, `https://api.supabase.com/api/v0-json`, needs an experimental
PAT) as well as v1 and v2, and is re-checked against what the asker was already
told right before it is reported. 2026-12-15: r2np-workarounds and three earlier
runs (OB06g, RP01d, dr-reverify) read only v1/v2 and missed
`POST /v0/database/{ref}/clone`.

When the question comes from a real setup, run the arm on the plans that setup
uses, source side first: a project for a customer on Team is created in the
Team org, not the Pro org (owner, 2026-12-10, after org-transfer arms used the
Pro org for a Team-to-Enterprise move; OT01 run 1 started there). Where the lab lacks the plan
(Enterprise, a second Team org), say which leg is mirrored and which is not.

Throwaway projects go in the Team-plan lab org by default (owner,
2026-12-14): modules that read `PVLAB_ORG_PRO` take the Team slug through it.
The Pro org is the owner's own plan; lab usage there eats the quota his own
projects run on, so use it only for a question that is about the Pro plan,
and say in the RUNLOG which plan a run used. Delete every throwaway project
and paid add-on the same day.

## Layout

- One experiment = one directory under `experiments/<name>/` = one OpenTofu
  state (dir-per-blast-radius, per ~/.pi/agent/skills/terraform/SKILL.md).
- Shared secrets: root `secrets.enc.tfvars` (SOPS+age, committed) ->
  `make secrets-decrypt` -> `secrets.tfvars` (gitignored). Experiment
  Makefiles wire it in with `-var-file`.
- Per-experiment non-secret config: `experiment.tfvars` (committed).
- No provisioning scripts: everything is OpenTofu resources. Shell is
  Makefile/suite orchestration (phase gating, ARN lookups, SSM, S3 staging)
  plus a few probe helpers (for example `dr-reverify/api.sh`,
  `standby-reverify/*.sh`); the tests themselves are the typed harness.
- ONE registry covers every experiment: `harness/scripts/gen-registry.ts` scans
  `experiments/*/tests` with no argument, and selection happens at run time
  (`--only`, `--where`, capability gating). Do not go back to passing one
  experiment's dir at build time: the generated registry (gitignored) is what
  the compiled binary can reach, so a per-experiment build made `dist/pvlab`
  carry whichever experiment was built last and silently could not run the
  others. Registering all of them costs nothing - a test whose project ref is
  absent self-skips with a reason. Pass `--experiment <name>` so the report
  titles itself correctly.
- About half the experiment Makefiles (44 on 2026-12-17) call the harness
  through `harness/pvlab.mk`; the rest run `bun harness/src/run.ts` directly. New
  ones use `harness/pvlab.mk`
  (`include $(ROOT)/harness/pvlab.mk`, then `@$(HARNESS_BUILD)` and
  `$(HARNESS_RUN) --where ...`): the compiled `dist/pvlab` on Linux, `bun
  harness/src/run.ts` elsewhere, because `bun run build` targets linux-x64
  and the binary dies on the macOS orchestrator with "exec format error".
  `harness/src/makefile-runner.test.ts` fails on a hardcoded `dist/pvlab`
  and on a bare `setsid` (util-linux, absent on macOS): detached batteries
  use `$(HARNESS_DETACH) nohup sh -c '...' &`.
- Tests live in `harness/` (shared contract + runner + report renderer) and
  `experiments/<name>/tests/*.ts` (the test modules). Adding a test is ONE
  file exporting a `TestModule`: `where` picks the vantage (runner vs local
  orchestrator), `requires` gates on capabilities so it self-skips with a
  reason, `destructive` defers it behind `--destructive`, and anything in
  `measurements` becomes a report column with no renderer change.
- Multi-project experiments carry their other refs in `ctx.peers`, keyed by an
  experiment-defined role, populated from `PVLAB_PEER_<ROLE>`. Reading
  `process.env.SOME_OTHER_REF` inside a test works and was how the first
  two-project experiment did it, but it puts the run's shape outside the
  context object whose whole job is to describe it, and the second and third
  experiments would each have invented their own variable name. Same for
  `ctx.orgSlugs` (`PVLAB_ORG_SLUGS`) and, since 2026-09-02, `ctx.orgs` keyed by
  role from `PVLAB_ORG_<ROLE>` (`pro`, `team`, `free`) for modules that need a
  specific plan's org rather than "every org supplied". `peers` and `orgSlugs` gate
  capabilities (`peer`, `org`); a module that needs `ctx.orgs.<role>` skips itself
  when that role is absent,
  so a missing ref is a skip with a reason rather than a probe against an
  empty string. An env var set to empty counts as absent - a Makefile
  interpolating a missing tofu output exports exactly that.
- Probe targets live in `ctx.endpoints`, keyed by an experiment-defined role and
  populated from `PVLAB_ENDPOINT_<ROLE>` - same reasoning as `peers`/`orgSlugs`,
  and the third time that lesson came up, so it is general rather than three
  named fields. `PVLAB_ENDPOINT_POOLER` also gates the `pooler` capability.
  `PVLAB_ENDPOINT_IPS` is deliberately excluded (it predates this and is parsed
  on its own).
- `harness/src/sampler.ts` samples several connection paths independently while
  an operation runs, and returns one scalar window per path. It exists because
  measuring a platform operation means separating "what operation" from "what
  paths" from "how we time it" - the old t14-restart.ts (replaced by
  t26-restart-paths.ts, b52e1f54) interleaved all three, which is why it
  measured one path at 5s resolution. Recovery requires `settleMs` of
  SUSTAINED success: a pooler queues before it refuses, so one lucky sample
  mid-outage is not recovery. A run where nothing fails deliberately burns the
  full `maxWaitMs` - a null result has to be earned by waiting, not assumed.
  Since 2026-10-23 each `probe.run()` is capped at `sampleDeadlineMs` (default
  30 s) and a sample past it fails with `probe did not answer within N ms`:
  most likely a pg probe with no `query_timeout` had pinned its path's loop
  for good, and `sampleDuring` awaits every loop. That was most likely the
  13-minute "event-loop stall" of 2026-10-23 (idle in `kevent64` = nothing
  due; no Bun fault found);
  pooler and lifecycle-ops `direct` probes now set `query_timeout` (#211,
  platform-downtime RUNLOG). Since #211 the sampler also logs a path's every
  recovery (`<path> up again`), not just the first: a path that came back a
  second time used to go silent and, inferred from the 2026-10-23 log, read
  as a hang.
- **The orchestrator Mac sleeps mid-run, and every timing across the sleep
  is wrong** (#211). `pmset -g` system sleep is 1 minute; on 2026-10-23
  sleeps of 43 to 263 s fell inside platform-downtime runs, freezing the process while the
  platform carried on: a 5 s-timeout fetch "took" 262 s, a seed loop's 180 s
  wall budget most likely ran out across a sleep, a 299 s outage window
  included a 263 s sleep. `performance.now()`
  does not advance during it and `Date.now()` does (Bun 1.3.14, macOS), so
  `harness/src/host-pause.ts` stamps a test with `host_suspended_s` when the
  two differ by over 2 s, the sampler logs `host paused N s ... suspended`
  and sets `pausedMs` per path, and `run.ts` holds `caffeinate -i -w <pid>`
  for its lifetime (`PVLAB_ALLOW_SLEEP=1` skips it; `-i` blocks idle sleep
  only, so a lid-close still sleeps). For an older artifact, `harness/scripts/sleep-overlap.ts`
  places its tests against `pmset -g log` (a module's results within 5 ms
  count as one module since 2026-10-26: `run.ts` reads `performance.now()`
  once per result after the module returns). Audit of every run artifact
  from 2026-10-19 to 2026-10-26 (#234, platform-downtime RUNLOG
  2026-10-26): 20 of 147 span a sleep; void or bounded figures are marked
  beside each figure in data-api-capacity (DC02b run 1, DC08 pool 150),
  restore-paths (RP06 R14 idle maximum, RP07 R18/R19 3 GB, R22 fill, R23
  bound wait; RP08 R29 3) and wal-on-s3 (WS01 run 1 timings);
  realtime-surface RT05 and hyperdrive-direct H03 are unaffected. Nothing
  before 2026-10-19 06:05 UTC can be checked (the log starts there).
- **A module whose promise never settles is a failed result and exit 2**
  (#236, `harness/src/settle.ts`). On 2026-10-23 `Bun.write(path, response)`
  hung on a download and pvlab exited 0 with no result and no artifact (no
  RUNLOG records that run). Mechanism, reproduced 2026-10-26 on Bun 1.3.14
  (macOS) with a module awaiting `new Promise(() => {})`, not with the
  download: when the awaited promise has no timer, socket or child behind
  it, the event loop drains, `beforeExit` fires once and the process exits 0
  with `main()` still parked at the `await`, so nothing after it runs. That
  the 2026-10-23 hang was this drain (no socket left pending) is inference
  from its exit 0 and missing artifact. The runner now races each module
  against a `beforeExit` wake: the module is recorded as `fail` ("module
  promise never settled: the event loop drained..."), the remaining modules
  run, the artifact is written and pvlab exits 2. The wake goes through
  `setTimeout(wake, 0)`: resolving a promise inside `beforeExit` did not keep
  the process alive on Bun 1.3.14. A hang that still holds a handle (a
  socket that never delivers) never drains; for that a module can declare
  `timeoutMs` on its `TestModule`, which fails it with "did not settle
  within its timeoutMs" and exits 2 explicitly (the abandoned handle would
  otherwise keep the process up). There is no default timeout, because
  modules legitimately run for hours. Exit codes: 0 = artifact written,
  measured failures and modules that threw included (both recorded as
  `fail`); 1 = no artifact: the runner itself threw, or the event loop
  drained outside any module (while building the test context or writing
  the artifact); 2 = artifact written, a module drained or timed out.
  `harness/src/settle.test.ts` tests exit 2 (drain and timeout) and the
  exit-1 drain end to end, driving `run.ts` from a copy of `src/`.
- Probe the data, not the tier: `harness/src/real-probes.ts` (#204,
  2026-10-23). `rest_read` is up only on HTTP 200 with the seeded row;
  `realtime_join` only when a Postgres Changes join is confirmed and the
  probe's own broadcast comes back (Bun's built-in WebSocket; the `ws`
  package under Bun closed after the subscription and never saw the echo).
  `seedProbeTable` creates `pvlab_probe`, its grant, policy and publication
  entry and waits for three consecutive passes. An anon `GET /rest/v1/` is
  answered with 401 by the API gateway before PostgREST or the database is
  reached, and a WebSocket handshake never touches the database: probes that
  count those as up measured the HTTP tier. The "REST/Realtime never failed"
  lines built on them in platform-downtime, lifecycle-ops (LO05),
  medium-serverless (MS02, MS07) and tls-surface (TL16) carry dated
  corrections of 2026-10-23.
- `pvlab --diff prev.json,cur.json` compares two run artifacts at the
  (test id, measurement key) level and writes `diff.md`. Offline by
  construction - dispatched before `buildCtx`, so it needs no PAT and touches no
  network. Do NOT diff the rendered reports instead: they carry timestamps, a
  lab commit and per-test durations, so every re-run diffs dirty and the one
  entitlement that moved is buried. Only `measurements` is compared; TestResult's
  own fields are run metadata.
- One Management API client for modules: `harness/src/mgmt.ts` (some lib and
  setup scripts still call api.supabase.com themselves). It does not
  use `res.json()`, because api.supabase.com answers aggressive polling with a
  Cloudflare HTML interstitial rather than a JSON 429; `classifyBody` reports
  that as `throttled` so a retryable condition stops being recorded as a test
  bug. Three experiments had their own copy of this before it moved here.
- A measured `fail` is data, not an error to retry away. The suite records
  outcomes; it never drives the external system to green.
- Test ids sort within the destructive tier, so id order IS execution order.
  Where a negative control must precede the thing it makes interpretable
  (vault-root-key V02 before V03), that ordering lives in the ids, not in the
  Makefile - do not reorder them for tidiness.
- `bun build --compile` bundles only statically-reachable code, so the test
  registry is GENERATED at build time (`harness/scripts/gen-registry.ts`).
  Never hand-edit `src/tests.generated.ts`; `bun run build` rewrites it.
  Only the compiled binary reads it. Run from source, `run.ts` scans the tree
  instead (`src/registry.ts`: `--tests <dir>` scans that dir, no `--tests`
  scans every `experiments/*/tests`), so a stale copy cannot hide a module
  (#249, `src/registry.test.ts`).

## Conventions

- `tofu`, never `terraform`. Plan-to-file then apply the file.
- Provider majors pinned (`providers.tf` in most dirs; `versions.tf` in
  terraform-provider's tf dirs, which commit no lock file); `.terraform.lock.hcl`
  committed elsewhere.
- No secrets in `.tf`/`experiment.tfvars`; sensitive vars marked `sensitive`.
- Nothing account- or engagement-specific in this repo; it is built to be public.
  Evidence gets generalised: no org names, no account IDs, no project
  refs, no internal ticket IDs, no named individuals. Also no provenance:
  do not write that someone asked for an experiment or describe their
  setup, stack or findings; state the platform question. History has been rewritten with git filter-repo more than once
  (see the 2026-09-07 identifier sweep below), on 2026-10-07, 2026-10-23,
  2026-11-13 and 2026-12-09, so commit ids cited from before a rewrite may not
  resolve. In-repo and lexicanum citations were remapped; local maps of old to
  new ids are `.git/filter-repo-<date>-commit-map` (not pushed). Four evidence
  stamps (28009bd, 60e7194, 7fe4809, 9125b00, all 2026-09-07/08) name
  commits that survived only on a pre-rewrite backup branch, deleted
  2026-10-07; they have no current equivalent.
- A module that runs gets its RUNLOG line the same day. T27 ran on 2026-08-07
  and the RUNLOG said "NOT YET RUN" until 2026-09-03, while two published
  pages cited it. Anything a page cites from gitignored `evidence/` needs a
  redacted RUNLOG line, or `make publish-evidence` into `out/<date>/`.
- Committed ciphertext is permanent: this repo is public, so anything in
  `secrets.enc.tfvars` stays downloadable at that commit forever. If a
  secret is exposed, **revoke the secret** - rotating the age key does not
  help, because the old key still decrypts the old commits. Keep live
  credentials out of the committed file when the run is over; the checked-in
  copy should decrypt to placeholders, not to a token someone has to
  discover is dead.
- AWS creds: either in `secrets.tfvars` (`aws_access_key_id` /
  `aws_secret_access_key`, encrypted at rest with everything else) or left
  empty to use the ambient chain (profile / SSO / env). Provider-block
  credentials are the highest-precedence entry in the AWS chain - verified:
  bogus keys in the provider block beat valid env vars - so filling them in
  makes a run immune to a stale `AWS_ACCESS_KEY_ID` in the shell, which
  otherwise fails every call with `InvalidClientTokenId`. The experiment
  Makefile exports the same two values for the `aws` CLI calls it shells out
  to, so tofu and the CLI share one source of truth; empty exports are
  ignored by the CLI and neutralise an inherited stale pair.
- Secrets reach recipes and their children through the environment, never
  argv: make runs each recipe line as `sh -c '<expanded line>'`, so a `$(TOK)`
  or `$(PW)` in a recipe is visible to `ps` for the whole run (2026-10-13: a
  `pgrep -fl` put the PAT and db_password into a transcript; both rotated).
  Use `<target>: export SUPABASE_ACCESS_TOKEN := $(TOK)` and read
  `$$SUPABASE_ACCESS_TOKEN`, `TF_VAR_supabase_access_token` instead of
  `-var=`, `PGPASSWORD` instead of a password in a DSN, and
  `printf 'Authorization: Bearer %s\n' "$$SUPABASE_ACCESS_TOKEN" | curl -H @-`
  for auth headers. `make -n <target>` then prints no credential (it still
  EXECUTES any line that contains `$(MAKE)`). `harness/src/makefile-secrets.test.ts`
  enforces this on every Makefile, and `harness/src/argv-secrets.test.ts`
  on every tracked non-test `.ts` under harness/ and experiments/ and every
  experiments `.mjs` (a DSN and argv pattern scan, so it covers the modules
  that spawn psql/pgbench/pg_dump/supabase/docker): build the DSN
  without the password and pass `{ ...process.env, PGPASSWORD }` (the CLI's
  `--db-url` resolves a missing password from PGPASSWORD, in libpq order), `-e NAME`
  for docker, a 0600 file for `aws ssm send-command --parameters file://`
  (privatelink-aws `suite.sh` writes it with `mktemp` and removes it on exit). A
  CLI with no env path (`projects create --db-password`, `wrangler hyperdrive
  create`) takes an `argv-secret-ok: <reason>` comment.
  `harness/src/shell-secrets.test.ts` does the same for every `experiments/` and
  `harness/` `*.sh` (`# argv-secret-ok: <reason>` for a justified exception).
- Secrets reach the runner only at invocation time, inside the SSM
  `send-command` payload (`suite.sh` reads them from `secrets.tfvars`).
  Nothing secret is baked into user_data or the AMI, and the runner holds
  no AWS credentials (gocurl in via presigned GET, artifacts out via
  presigned PUT). Caveat this lab accepts and a customer environment must
  not: SSM retains command parameters in history (~30 days, readable via
  `aws ssm list-commands` and CloudTrail), so the DB password and PAT are
  recoverable by anyone with SSM read on the account. Fine for a
  same-day-destroyed throwaway project; for real environments put the
  secret in Parameter Store SecureString / Secrets Manager and read it
  with the instance role so it never transits the payload.
- `evidence/` is gitignored - reports carry hostnames, ENI IPs, and
  project refs.
- Unencrypted `*tfvars*` are blocked by a SOPS pre-commit hook;
  `.allow-unencrypted-paths` allowlists the legitimately plaintext paths
  (`secrets.example.tfvars`, `experiments/*/experiment.tfvars`,
  `experiments/*/out/*`).
- Never commit tofu plan files (`tfplan*`): they are zip archives that
  embed tfstate including all variable values (i.e. every secret).
  `.gitignore` covers them; verify with `git status` before committing.
- Gitignored local state under `experiments/` (`terraform.tfstate` and its
  backup, `tfplan*`, `evidence/`, `secrets.tfvars`, `experiments/*/local/.env`;
  other `.env` paths are NOT ignored) is kept on
  purpose: it is how an experiment resumes from where it stopped. Do not
  delete it as cleanup, and do not commit it.

## Dashboard-driven arms (Vercel, Supabase dashboard)

Use `tools/dashboard-driver` only when no API, CLI or import path covers the step (a Marketplace
terms page, an org picker, a "Delete ..." dialog); `tools/vercel-env` measures env vars and checks
teardown, `experiments/org-transfer/ot04-app` is the probe app. The owner logs in once in the
driven Chrome (driving-browsers skill); `vault-fill --owner-approved` is only for a session where
the owner asked for it.

- Phases for the 30-minute subagent cap: each phase writes `state.json` (run id, phase, resources
  created with ids, last read-back, what blocked) into the local evidence dir before it ends; the
  next phase reads it first and re-reads live state instead of trusting it. Teardown is its own
  phase that ends with read-backs: `tools/vercel-env/teardown-check.sh --prefix <arm> --ref <ref>`.
- Evidence (screenshots, digest snapshots, watcher logs, `state.json`) stays local-only under
  `~/.local/state/agent-work/<arm>-browser/` with a `.local-only` marker; only generalised results
  go into the RUNLOG (no org slugs, installation ids, project refs, account names).
- Read a screenshot after every mutating click (`driver.mjs shot`, then view it); a text match is
  not the evidence. Check the org picker default before confirming an attach, run the driver at a
  viewport of at least 1280 px wide (at 844 px the Settings tab and "Delete Supabase" are hidden),
  and expect terms re-acceptance after an installation delete.
- Purchase stop rule: stop at the payment form or checkout hand-off, never type card details, and
  continue a paid-plan arm only after the owner adds the payment method or says go. The CLI returns a
  checkout URL for paid plans instead of completing the install; open it in the driven browser.
- Deletes: `vercel project rm <name> --confirm-name <name>` (`--yes` is refused).

## experiments/privatelink-aws - key facts (validated at runtime; see RUNLOG.md)

Platform/API:

- UPDATE 2026-12-15: the published v2 spec now has
  `GET/POST /v2/projects/{ref}/private-link/associations` and two DELETEs
  (`project_admin_read` / `project_admin_write`). Whether they accept a PAT
  is unmeasured: no GET or POST result is recorded (PL09 plan,
  docs/research/raw/2026-12-15-changelog-stocktake/stocktake.md). The
  lines below describe the earlier state.
- PrivateLink association API is NOT in the published /v1 Management API
  spec, and the undocumented `/platform` routes reject PATs
  categorically (401 "JWT could not be decoded", even owner-role sbp_
  tokens) - confirmed for the association POST, the associations GET,
  and entitlements. Association is created via the dashboard (3 clicks,
  CREATING -> READY in ~2min); restapi_object stays gated behind
  `var.send_association` (default false). Studio source
  (apps/studio/data/aws-accounts/) documents the intended shape:
  `POST /platform/projects/{ref}/privatelink/associations/aws-account`,
  statuses CREATING | READY | ASSOCIATION_ACCEPTED |
  ASSOCIATION_REQUEST_EXPIRED | CREATION_FAILED | DELETING.
- On 2026-07-31 (run 3) the PrivateLink UI was gated on a per-org
  feature flag PLUS a server-side entitlement; a fresh Team org showed
  neither until both were granted (beta). The docs have since described
  it as self-serve on Team and Enterprise (lexicanum
  supabase-aws-privatelink, read 2026-10-30); whether a fresh Team org
  still needs the grant is not re-measured.
  eu-central-2 is excluded from PrivateLink.
- supabase TF provider (supabase/supabase ~> 1.10) has NO privatelink
  resource (desk re-check 2026-12-15: still none at 1.12.1, released
  2026-12-08 after Supabase took ownership; `/v1` has no privatelink path
  but `/v2` does, see the UPDATE above; docs/research/2026-12-15-lw16-test-plan.md); `supabase_settings.network` (restrictions JSON) verified:
  shape applies clean and survives public-access closure to a /32
  (T12/T12b = full public DB lockout story).

AWS side:

- `aws_vpc_endpoint` with `vpc_endpoint_type = "Resource"` +
  `resource_configuration_arn` is the consumer side; there is NO data
  source for a shared Lattice resource configuration (ARN via
  `aws ram list-resources`, `make arns`), and RAM acceptance must
  happen before the resource is visible - chicken-and-egg, so
  `aws_ram_resource_share_accepter` was removed.
- Resource-type endpoints do NOT expose `dns_entry` (confirmed) - the
  PHZ apex A record carries the endpoint ENI IPs (TTL 60); the ENI data
  source forces a two-pass phase2 (for_each over unknown keys).
- Endpoint SG needs BOTH 5432 and 6543 inbound; the public setup
  guide's examples are 5432-only (known doc gap).

Measured (micro, ap-southeast-1; evidence/20260731-175026/REPORT.md):

- Connect p50: private-5432 37ms, private-6543 31ms. pgbench: direct
  3810 tps, private pooler 3350 tps vs public Supavisor 2258 tps.
- verify-full works via the PHZ name (endpoint cert CN+SAN =
  db.<ref>.supabase.co); against the raw endpoint IP it fails by design.
- `link --skip-pooler` is the load-bearing CLI fact (T09): default link
  targets the public shared pooler.
- SQL `PREPARE`/`EXECUTE` from a single client succeeded on 6543 through
  the endpoint, which is the dedicated PgBouncer, not Supavisor (T11; the
  probe hit `PHZ_HOST` port 6543, see `tests/t02-connectivity.ts`; the
  RUNLOG's "Supavisor" wording is wrong). It says nothing about Supavisor or
  about concurrent clients: on Supavisor transaction mode Prisma 6.19 at 20
  clients (medium-serverless MS10) and pgjdbc's default server-side prepare
  at 12 and 40 connections (pooler-checkout PC08) failed, while the
  dedicated PgBouncer carried both. The docs say the shared pooler does not
  support prepared statements in transaction mode (connecting-to-postgres,
  "Transaction mode limitations", read 2026-11-04).
- PostgREST root `/rest/v1/` answers 200 to the legacy service_role key and
  `sb_secret_` keys only; anon and the publishable key get 401 (DD04,
  2026-10-10). Anon probes need a real table. SQL-created tables get anon
  SELECT via default privileges, no RLS: a project created through
  `POST /v1/projects` on 2026-10-10 still had the legacy default ACL
  (`arwdDxtm` for anon, authenticated and service_role, DD01a; the v1 create
  body has no field for the new default, so whether the 2026-05-30 default
  applies to API-created projects is unseparated from a gradual rollout).
  After the opt-in `alter default privileges ... revoke`, a new table answers
  42501 (401 for anon, 403 for service_role) until a GRANT (DD01c). See the
  data-api-defaults block.
- Pooler client ceiling on Micro: NOT a reproducible number. PgBouncer
  queues before it refuses; isolated quiet-system probes gave first
  refusal at client 213 (run 6) and 287 (run 7), against a published 200.
  Quote the shape and the mechanism (`max_client_conn`), not an integer.
- Restart down window over the endpoint: 49/72/131s by psql probe (T14,
  which conflated the paths; T26 later measured direct 5432 at 45 s and
  pooler 6543 at 60 s, with different failure modes), 59/93s through a
  Lambda on 6543 (failure mode: `timeout expired`, not a refusal).
- Direct endpoint is IPv6-only; from an IPv4-only VPC there is no
  public-direct path (IPv4 add-on exists but is moot under PrivateLink).
- A second VPC reaches the one endpoint with no second endpoint, over a
  transit gateway (T27, 2026-08-07, n=1: 5432 and 6543 both connected,
  queries 36 ms / 21 ms) and over peering (T24). What carried it: a gateway
  attachment per VPC, routes both ways, the PHZ associated with the second
  VPC and an SG rule for its CIDR. Certificate verification was off in that
  probe, so verify-full from the second VPC is unmeasured. Cross-region
  (inter-region gateway peering into the endpoint VPC) is untested; AWS's
  resource-endpoint docs only describe on-premises access over VPN or Direct
  Connect into that VPC (read 2026-12-29). Added 2026-12-29 after a prep
  sheet called the gateway path untested because this block lacked it.

## experiments/http-tier-lockdown - key facts (validated 2026-08-02, toggle run 2026-08-07)

One project, no AWS. PrivateLink settles the DB socket; this settles what
can be done about the managed HTTP tier on `<ref>.supabase.co`.

- Data API "disable" has NO published /v1 lever. `PATCH
  /v1/projects/{ref}/postgrest` accepts `db_schema: ""` (200), but the
  result is a WEDGED PostgREST, not a disabled one: anon reads return
  `503 PGRST002 "Could not query the database for the schema cache.
  Retrying."` within 6-8s, steady for at least 120s, `/graphql/v1` 503 with
  it, and `/rest/v1/` root keeps answering 401 (gateway unaffected).
  Restore takes 1-2s. Run 2 (2026-08-07): the Dashboard toggle IS this
  lever - toggle off reads back `db_schema: ""` with the same 503/401/503
  state - so it is API- and IaC-expressible. Only the toggle's own
  `/platform/.../config/postgrest` route is PAT-unreachable, and its enable
  path writes `public` alone (lossy round-trip).
- Realtime `private_only` IS a documented lever (`PATCH
  /v1/projects/{ref}/config/realtime`, 204) and takes effect in ~9s, but it
  is an AUTHORIZATION control, not a network one: the anon WebSocket
  handshake still succeeds, and the refusal arrives in the join reply
  (`"PrivateOnly: This project only allows private channels"`). It narrows
  what a connected client may do; it does not remove the endpoint.
- Auth and Storage have no equivalent toggle.

## experiments/data-api-reenable - key facts (validated 2026-09-24; DA03 re-run 2026-10-23)

One project, no AWS. What re-enabling the Data API costs a client, and what a
client can poll. See RUNLOG.md; artifacts in `out/2026-09-24/` and
`out/2026-10-23/`.

- "Off" points PostgREST at a nonexistent schema: the platform restarts it with
  `db-schemas=pg_pgrst_no_exposed_schemas`, the schema-cache load fails, and
  PostgREST retries with backoff 1, 2, 4, 8, 16, then 32 s (capped).
  Clients get `503 PGRST002`.
- "On" restarts the PostgREST process: both enable PATCHes in the log extract
  (300 s and 900 s cycles) logged a fresh `Starting PostgREST 14.5...`, so the
  32 s retry timer does not gate recovery. A no-op PATCH restarts it too.
- Recovery does not grow with the outage: the slower data path answered 200 at
  2870 / 1320 / 952 ms after holds of 30 / 300 / 900 s (DA02), and at 1738 ms
  with 3002 tables (DA04).
  `notify pgrst, 'reload config'` after the enable did not help (DA05 run 2:
  plain 1347/1184/1004 ms, NOTIFY 1767/1342/2581 ms).
- Readiness: `GET /rest-admin/v1/ready` (service_role key) is reachable through
  the gateway - 200 healthy, bare `503` off - but turned 200 930 ms before the
  RPC path in the 30 s cycle; confirm with a data read. Management API
  `/health?services=rest` flips too, at 2 s polling from 666 ms ahead to
  1522 ms behind the slower data path.
- The Dashboard toggle calls `/platform/projects/{ref}/config/postgrest` (not
  PAT-reachable) and on enable writes `public` alone; replayed through the API
  (DA03) the extra schema and `/graphql/v1` answered `406 PGRST106` about 71 s
  later and stay that way. Its click-to-serve time has one hand-timed reading
  (http-tier-lockdown run 2, 2026-08-07, n=1: off visible ~2 s after the click, on
  within ~8 s) and no DA02-style measurement (DA06 manual drill, not run). A PAT
  gets `401 "Unsupported access token"` on the `/platform` route (probe
  2026-12-07), so a click series needs a Dashboard session.
- Harness gotchas: `PATCH /postgrest` 400s on `db_pool: null` (a fresh project
  reads null back - omit it); `postgrest_logs` is a `source` value on the unified
  `logs` table (`where source = 'postgrest_logs'`, hand probe 2026-10-10 on a
  fresh project, unrecorded, edge-resilience RUNLOG), and `logs.all` answers 410 since
  2026-09-23. DA02L was ported to `logsQuery` on 2026-10-10 and has not been
  re-run end to end since.
- `/graphql/v1` status is not a GraphQL-on signal: new projects have no
  `pg_graphql`, and the endpoint answers 200 with an errors envelope (DA01
  `200 not-ok`, 2026-09-24 and 2026-10-23). Read the body of a POSTed
  `{ __typename }` and `pg_extension` (`harness/src/graphql.ts`). DA03 installs
  the extension when absent and drops it after; re-run 2026-10-23 (n=1) it read
  `200` served before the off switch and `406 PGRST106` after the
  Studio-equivalent enable, the same after-reading as 2026-09-24 without the
  extension. privatelink-aws T22 carries the same change, not run (needs the
  AWS PrivateLink rig).

## experiments/data-api-capacity - key facts (validated 2026-10-22/23/26, Pro org; DC01-03 ap-southeast-1 Small then Large, DC04 ap-northeast-2 Small then 4XL, DC05-07 ap-northeast-2 Small, DC08 ap-northeast-2 Small then 4XL, in-region clients; DC09 and DC12 ap-southeast-1 Small; DC13 ap-southeast-1 Small to XL to 2XL, DC14 the same project at 2XL, DC15 ap-southeast-1 Small to Large to Small; DC16 ap-southeast-1 created 2XL and created Small; DC17 ap-southeast-1 Small; DC18-DC19 2026-10-27 ap-southeast-1 created Small and created 4XL; DC22 2026-11-03/04 ap-southeast-1 created Small (two runs) and created Large, Team org)

The Data API's connection pool, what a full pool looks like to a client, the
pool settings' PATCH, statement timeouts per role, throughput under request
rate, the pool metrics and pool size under load. DC01-DC03: four runs; run 4
(`out/2026-10-23/run-2026-10-23T00-37-06-485Z.json`) is the reference, runs
1-2 published for their repeats; their figures are run 4 unless a run is
named (RUNLOG.md says why runs 1-3 differ). DC04 and DC05-DC07: one run each
(`run-2026-10-23T07-13-34-754Z`, `run-2026-10-23T07-49-11-858Z`), from a Mac
in Singapore, so every latency includes the Singapore-Seoul round trip.
DC08: one run (`run-2026-10-23T09-37-44-863Z`) with clients in
ap-northeast-2 (Edge Functions). DC09 and DC12: one run
(`out/2026-10-26/run-2026-10-26T00-23-46-863Z.json`), Singapore Mac,
versions not recorded. PostgREST 14.18 and Postgres 17.11: console for
DC01-DC03, the DC04a and DC08a artifacts; not recorded for DC05-DC07 (DC04a,
same day and region, read 14.18). DC13-DC14: one run
(`out/2026-10-26/run-2026-10-26T00-24-26-283Z.json`), DC15 one run per arm;
Postgres 17.11 and PostgREST 14.18 from those artifacts. DC16: one run
per arm (`run-2026-10-26T05-48-18-228Z` created 2XL,
`run-2026-10-26T05-48-29-561Z` created Small); DC17: one run of two rounds
(`run-2026-10-26T05-48-07-761Z`), Postgres 17.11, PostgREST 14.18. The artifacts'
top-level `region` is the harness default; the project region came from
`PVLAB_DC_REGION` (recorded as `project_region_requested` in DC04a and DC05a
from the next run on).

- **Pool with `db_pool` unset: Small 30, Large 50** (mid-burst count of
  `authenticator` backends in `PgSleep`; Small 30/30 in runs 1, 2 and 4,
  Large 50/50 in runs 1 and 4). `GET /postgrest` reads `db_pool` null and
  `db_pool_acquisition_timeout` 10. `max_connections` 90 and 160.
- **A request behind a full pool waits about 6 x the acquisition timeout
  before PGRST003.** Single requests (service_role key) queued behind a held
  pool answered 504 PGRST003 after 61364 and 61972 ms at the default 10 s
  (DC01b; runs 1 and 2 the same within 1 s) and 13767 / 13752 ms at 2 s
  (DC02b); 6669-7886 ms at 1 s, 30405-32115 at 5 s, 120881-121746 at 20 s
  (DC12a-c, 8 / 8 / 4 requests). At 4 s one request answered after 25007 ms
  and the other got no answer by the client's 105001 ms timeout and left 0
  log lines (see the DC12 bullet on requests that never reach PostgREST).
  Each request answered PGRST003 is on 6 PostgREST access-log lines and, in
  60 of 61, 1 `edge_logs` row (DC12c's PATCH: 6 lines, 0 edge rows, likely
  an ingestion gap), and the sampled answers carry `x-envoy-attempt-count:
  6` (DC12): the API gateway's Envoy resends after each 504 PGRST003, GET,
  HEAD, PATCH and POST alike, with no back-off beyond the acquisition
  timeout (gaps of the timeout plus 0.0 to 1.0 s), so at 1, 5 and 20 s the
  wait is 6 x the timeout plus about 0.4-2.1 s; at 60 s Envoy's own limit of
  about 125 s ends it first (DC12d). Under a 220-request burst at pool 50
  the 70 PGRST003 answers came after 10923 to 20903 ms (median 20855),
  shorter than a lone request's wait; attempts were not counted there, so
  that is inferred from latency only. A 500 (statement timeout after a side
  effect, anon key plus an authenticated user token) was not sent again: one
  execution, one log line (DC03d).
- **Bursts that drain within that window come back as waves of 200s:** 100
  concurrent 12 s requests on a pool of 30 all answered 200 (DC01a), 140 on
  50 too (DC01d). 220 concurrent 15 s requests on 50 did not: 150 x 200 and
  70 x 504 PGRST003 (DC02c).
- **`PATCH /postgrest` always restarts PostgREST** (9 start lines for 9
  PATCHes, DC02e), a no-change PATCH included. Across the seven PATCHes in
  DC02a-c the restart landed 0.5 to 0.9 s after the PATCH; pings were
  sampled for three of them (the two DC02a PATCHes and `db_pool` 1000) and
  none failed. With 20 requests sleeping 60 s in flight it landed 55.3 s
  after, twice; all 20 completed with 200, and 5 of 267 and 5 of 265 pings
  failed (status 0, no text, 10 s client timeout), first at 1.3 s and 0.8 s,
  in one run of about 50 s that ended before the logged restart (DC02d).
  Wait for the restart before measuring: run 1 did not, and three of its
  rows look like restart overlaps (one of them, DC02b at timeout 4 s, was
  taken across a sleep of the orchestrator Mac: void; host sleep audit,
  #234). Run 4's figures spanned no sleep (its one sleep fell between
  DC02d and DC02e): unaffected.
- **The new pool is what Postgres sees**: `db_pool` 70 and 90 read back and
  measured 70 and 90 (DC02a). Bounds sent and refused with 400: `db_pool`
  1001 (`db_pool: Too big: expected number to be <=1000`), -1 (`db_pool: Too
  small: expected number to be >=0`) and acquisition timeout 61
  (`db_pool_acquisition_timeout: Too big: expected number to be <=60`); a 0
  for either was not sent (DC02c).
- **Reading, one burst per arm: `db_pool` above `max_connections` changed
  the failure.** At 1000 on Large (160) a 220-request burst gave 154 x 200
  and 66 x 503 PGRST002, whose body is PostgREST's own message ("Could not
  query the database for the schema cache. Retrying.", unrelated to the
  resends), against the control's 150 x 200 and 70 x 504 PGRST003 at pool
  50. The mid-burst Management API query read gave no row (status and error
  not recorded), so no connection count near 160 was observed. After the
  burst, 5 consecutive good pings took 6 s against a check floor of about
  4 s; no outage after the burst was measured.
- **Statement timeouts through the Data API** (DC03): anon 3 s
  (3062 / 3057 ms), authenticated 8 s, and service_role 8 s too:
  service_role's `rolconfig` is null, so it runs with `authenticator`'s login
  setting (`statement_timeout=8s,lock_timeout=8s`). A function declared
  `set statement_timeout = '30s'` ran a 12 s sleep to 200 for all three keys,
  anon included, because PostgREST applies the CALLED function's setting
  before the statement starts (DC09, corrected 2026-10-26; DC03's RUNLOG
  reading credited Postgres). `alter role authenticated set statement_timeout = '15s'` had
  no effect until `notify pgrst, 'reload config'`; then 10 s sleeps answered
  200.
- **A custom login role gets 2min, not 8 s** (DC23, 2026-12-16, Micro, PG
  17.12): a new role with no settings read `2min` (configuration-file
  default) on direct, session and transaction pooler, also when granted
  `authenticated` and after `set role authenticated`. `alter role ... set
  statement_timeout = '30s'` reached new direct and session connections
  only; connections opened before it kept `2min`, and a new
  transaction-pooler client still read `2min`. `options=-c
  statement_timeout` worked on direct only; both pooler modes ignored it in
  DC23d (in DC23e3 transaction mode showed and honoured `30s`, probably a pooled
  backend still carrying an earlier `SET`; not isolated).
  From a role at 8s (DC23e): connections opened before the ALTER kept 8s
  and failed 12 s sleeps at ~8.0 s until a `set statement_timeout` on the
  connection or a reconnect; new connections got 30s on all three paths.
- **Only the function the Data API calls can lift the timeout** (DC09, n = 3
  per arm, authenticated, 12 s sleeps): a nested function's `set 30s` under a
  plain outer failed 57014 at 8060-8066 ms; an outer `set 30s` with an inner
  `set 2s` answered 200 at about 12.1 s while the inner read `2s`; `language
  sql stable` (GET and POST /rpc) and SECURITY DEFINER with `search_path = ''`
  were lifted like plpgsql. Outside PostgREST no function setting lifted the
  caller's 8 s: pg_cron jobs (`set statement_timeout = '8s'; select f(12)`)
  and a session-pooler `set role authenticated` session failed at 8 s for the
  top-level `set 30s` function too. So Postgres arms the timer at statement
  start and PostgREST hoists the called function's value; no other path
  tried here lifted it. `alter function ... set statement_timeout` took effect once
  PostgREST's schema cache reloaded, which happened within about 0.3 s with
  no NOTIFY from the module (sender not identified); one call sent about
  0.2 s after the ALTER still failed at 8 s.
- **The Data API answered a 70 s request** (DC09g, 3 of 3 at about 70.1 s,
  function `set 120s`), against the timeouts guide's 60 s for client
  queries. The gateway's limit measured about 125 s (DC12d:
  Envoy's `upstream request timeout` 504 at 125055-125066 ms, `text/plain`,
  no PGRST003, after two 60 s pool attempts; holders still running at about
  125 s (requested sleeps 240, 480 and 150 s in DC12c, d, e) got 504;
  DC12b's 150 s holders were cancelled after the last probe answer, about 70
  s in, and got 500 57014), and the holders' `dc12_hold` queries kept
  running in Postgres after their 504 until cancelled (ordering-inferred).
  DC17 pinned the value and the owner (bullet below).
  Successful requests left no PostgREST access-log line (0 for the three
  200s, n = 3); 5xx answers that reached PostgREST did (64 of 66 in DC12).
- **`pgrst_db_pool_timeouts_total` counts attempts, not client requests**
  (DC12): +6 per client 504 PGRST003 (48 for 8, 24 for 4, 246 for 41). The
  counter resets with each PostgREST restart (0 after every PATCH). Its
  snapshot refreshed 60-61 s apart in DC12 (5 s reads), which bounds DC05's
  "at least about 40 s".
- **Some requests never reach PostgREST under a held pool** (DC12, 2 of 66:
  0 PostgREST lines, 1 edge row, Envoy's 504 after about 125 s); the timeout
  counter agrees, so not lost log lines. DC02b's 4 s probe (0 PostgREST
  lines, no answer by the client's 105001 ms timeout) fits the same pattern.
  Where they wait is not identified. A burst of 42 with the pool held
  throughout did not shorten the wait (41 x PGRST003, minimum 30.8 s, median
  of all 42 31.5 s, 6 lines each).
- Harness: bursts use `dc_sleep_xl` (function timeout 180 s) so the 8 s
  login default does not end the sleep; requests go out with `keepalive:
  false` (client-side failures before run 4: "socket closed" text on 218 of
  220 requests in run 1's DC02c, status 0 without text in run 2, an
  `ECONNRESET` from `api.supabase.com` in run 3, console only);
  `linesForUa` counts PostgREST access-log lines by User-Agent, polling until
  two reads agree. Resize waits for `max_connections` to read the target,
  then watches 300 s (run 2 "settled" at 41 s, then a Management API read
  timed out and Data API calls failed on the client; both came at sleeps
  of the orchestrator Mac, 23:48:34 to 23:52:48 UTC, #234).
- **Request rate on Small stops at about 850 to 1,020 req/s** (DC04b,
  DC07; closed-loop `oha`, one indexed point read, anon key): DC04b 825
  req/s at c=128, 925 at 256, 918 at 512, 1020 at 1024 with 12.8 %
  client-side failures; latency doubled per step from 256. One metrics
  snapshot in the 256 step read 139 waiting with 11 of 30 available (step
  median 7; the 512 step showed the same snapshot on all 12 scrapes):
  waiting counts queued plus holding, so at least 109 queued while 11 open
  connections sat idle, if the snapshot is internally consistent.
  `authenticator` backends idle, timeouts flat. Which process used the CPU
  was not measured.
- **4XL scaled to 3,158 req/s at c=512** (DC04c) with a waiting max of 1
  (10 of 70 available) in the snapshots. Above that the single Mac was the
  limit: "Network is unreachable (os error 51)" on thousands of requests
  and edge 403s from c=1024, so DC04c's top rows and DC04d's `db_pool` arms
  measure the client and the edge, not PostgREST. 4XL defaults:
  `max_connections` 480, pool 70 (`db_pool` null).
- **What the pool series count (PostgREST v14.18 source, source-read;
  Supabase's build assumed to match the tag):** `pgrst_db_pool_waiting`
  rises when a request asks the pool and falls when its session returns,
  so queued plus holding, despite its help text ("Requests waiting to
  acquire a pool connection";
  https://github.com/PostgREST/postgrest/blob/v14.18/src/PostgREST/AppState.hs).
  `pgrst_db_pool_available` is connections opened minus in use
  (https://github.com/PostgREST/postgrest/blob/v14.18/src/PostgREST/Metrics.hs).
  DC05's three snapshots agree: available 15 with 10 held (16 idle
  `authenticator` backends), 0 with 25 held (1 idle), 1 at rest (2 idle);
  in those three one idle backend was not counted (fits PostgREST's
  listener, not identified). Waiting read 25 with 25 held and 10 with 10
  held on a pool of 30 (holders only); DC07 read 31 on a pool of 15.
- **The metrics endpoint's pool series are stale snapshots** (DC05): 1 s
  scrapes for 100 s changed once (at 62 s) while `pg_stat_activity`
  changed five times; no refresh landed in 22-58 s or 81-99 s, so a fixed
  period would be at least about 40 s, with no upper bound measured.
  `cf-cache-status=DYNAMIC` with a current `date` on the first scrape, so
  the staleness is behind the edge. The new pool max after a `db_pool`
  PATCH appeared 1.4 s and 28.9 s after it (restart line 1.2 s and 1 s);
  the 1.4 s case fits a restart that refreshes the payload, not separated.
  Either fits DC04d reading each arm's previous pool.
- **Statement-timeout cancellations did not leave pooled connections
  aborted** (DC06, one run per arm): a 12.6 s `access exclusive` lock on
  the table under 20 looping anon GETs (anon timeout 3 s per DC03a) gave
  60 x 500 57014 during the lock and 9920 x 200 from 4 s to 75 s after,
  0 x 25P02, 0 `idle in transaction (aborted)` backends in any 5 s sample;
  the 2.7 s control had no errors. The pool (30) exceeded the workers, so
  no request was cancelled while queued for a connection; a whole-instance
  stall was not made.
- **Pool size made no separable difference on Small** (DC07, one step per
  cell, one indexed point read, anon key): `db_pool` 15 / 30 / 60 gave
  814 / 834 / 836 req/s at c=128, 853 / 902 / 909 at 256, 863 / 878 / 868
  at 512. The same configuration measured twice (DC04b and DC07 at pool
  30) differed by 9 to 40 req/s, and the pool 15 arm ran with the Mac's
  load1 at 8.8 to 12.9 against 3.6 to 4.9. Every answer was a 200; at 512
  the client lost 238 to 516 requests per step (success 0.985 to 0.993,
  mostly os error 51). `authenticator` backends mostly idle at every size;
  node CPU not computed. Consistent with issue #5336's small-core rows
  (https://github.com/PostgREST/postgrest/issues/5336).
- **4XL with in-region clients and a mixed workload stopped gaining near
  6,000 req/s with Postgres mostly idle** (DC08, one run,
  `run-2026-10-23T09-37-44-863Z`). Clients: Edge Function invocations
  pinned with `x-region` to ap-northeast-2 (ICN colo on every sampled
  response), because flyctl had no login and the only Fly token was
  scoped to another app, and both AWS key pairs were rejected. Mix by
  weight: point read 50, 50-row range 15, RPC lookup 15, insert 10,
  `Prefer: count=exact` over 10,000 rows 10, legacy anon key. Ramp at
  `db_pool` unset (pool 70), by requested concurrency: 3,110 req/s at p50
  19.9 ms (c=256), 3,962 at 41.9 ms, 4,806 at 125 ms, 5,844 at 230 ms,
  6,148 at 273 ms (c=3072, +5 %, the stop-rule step; nothing above it
  run); requests in flight (req/s x p50, derived) about 62, 166, 600,
  1,340, 1,680. Every answer 200/201/206; every op had the same latency
  within a step. At most 14 `authenticator` backends active in any
  in-load sample (of 71 from c=512 on); executor time at most 1,491 ms
  per second of a window longer than the load (see RUNLOG on why that
  column is a floor). Node CPU 49.6 % at c=2048 across one payload
  refresh, process not measured.
- **One pool snapshot on 4XL showed the waiting-with-free-slots pattern**
  (DC08b, c=3072, a step averaging 6,148 req/s). The tuple first scraped
  33 s into the step read 1,078 waiting with 58 of 70 available, so at
  least 1,066 requests were queued inside PostgREST at some moment between
  load start and 33 s while 58 open connections were idle.
  `authenticator` samples during that step read 0 to 7 active of 71. One
  snapshot, n = 1; it stayed at 1,078 for 25 s after the load ended. Two
  other refreshes, at c=2048 and in the pool-70 arm, read 0/70/70, at
  moments not recorded (see RUNLOG). Earlier steps' latency growth fits
  the same queue, but the edge and gateway were not instrumented.
- **`db_pool` 250 did not raise throughput, and neither 150 nor 250
  lowered p50, on 4XL at that load** (DC08c, one step each at c=3072; the
  pool-150 arm's req/s is void, #234): p50 281 and 278 ms
  against 273 and 274 ms at pool 70; p95/p99 were higher (362/490 and
  353/462 against 320/384 and 328/379), one step per arm. req/s 4,830
  (void: that arm lost about one round of clients, which fits a sleep of
  the orchestrator Mac inside DC08, #234; its in-region latencies stand)
  and 5,901, against 6,148 and 6,210. Most connections sat idle (133 to 149 idle at 150, 173 to 240 at
  250). 250 is below the requests in flight, so issue #5336's workaround
  (pool at least the concurrent requests) was not tested. `db_pool` 250
  PATCHed 200 this time (DC04d's 500 not reproduced, not investigated).
- **Edge Functions as a load generator** (DC08, harness note): in this run
  invocations failed under bursts with 546 `WORKER_RESOURCE_LIMIT`, 503
  `BOOT_ERROR` and 429 `RATE_LIMIT_EXCEEDED`, so delivered concurrency is
  below clients x workers; read throughput with req/s x p50 as the
  in-flight load, and the `gen_*` columns for what was delivered. Since
  the run the generator targets only its own project (`SUPABASE_URL`),
  not a host from the request; that version has not been run.
- **Unset pool per size, Small to 2XL** (DC13, 2026-10-26, one project
  resized Small -> XL -> 2XL, two bursts of 150 per size,
  `out/2026-10-26/run-2026-10-26T00-24-26-283Z.json`): Small 30, XL 60, 2XL
  70 (`max_connections` 90 / 240 / 380, node CPUs 2 / 4 / 8);
  `pgrst_db_pool_max` read the same at each. With DC01 and DC04 the unset
  pool is 30 / 50 / 60 / 70 / 70 for Small / Large / XL / 2XL / 4XL; 8XL
  and above not measured.
- **A set `db_pool` survives a resize and is not clamped** (DC15, one run
  per arm, `run-2026-10-26T00-24-41-341Z` custom,
  `run-2026-10-26T00-37-13-794Z` control). 45 set on Small read and measured
  45 on Large (unset there: 50). 120 set on Large read 120 and
  `pgrst_db_pool_max` 120 after the resize to Small (`max_connections` 90),
  and each burst of 150 got 84 x 200 and 66 x 503 `PGRST002` (two bursts);
  the mid-burst Management query returned no row. The control (never set)
  followed the size: 30, 50, 50, 30. After a downsize, a pool set for the
  bigger size has to be lowered by hand.
- **Statements of about 3 s against the pool on 2XL** (DC14, same artifact
  as DC13, one run per cell, legacy service_role key from this lab's Mac;
  table in RUNLOG). Waiting statements (`pg_sleep(3)`) at 40/s: pool 70
  answered all 4800 with 200 at p50 45237 ms and p95 85443 ms (23 per
  second, the pool's 70 / 3 s), pools 140 and 200 at p50 3045 ms; no
  `PGRST003` at 70. CPU-bound statements (a plpgsql loop calibrated to about
  3 s alone) on 8 vCPUs: every pool connection was active with no wait event
  at once (8 vCPUs) and node CPU read 92 to 100 % (42 % in the shortest
  window); 200s at 1.4 per second at pool 70, 0.9 to 1.4 at 140, and none at
  200, where every answer was a 504 (`PGRST003`, or uncoded with body
  `upstream request timeout` at about 125 s at the client) or a client-side
  failure. 503 `PGRST002` (105 of 480) appeared in the pool-140 CPU open
  loop with at most 144 client backends (of 380 `max_connections`) in any 3
  s sample of that row. Raising `db_pool` from 70 to 140 and 200 helped
  requests that wait and hurt requests that compute (every pool tested was
  far above the 8 vCPUs; a pool near the core count was not run); one run
  per cell; the uncoded 504s match DC12d's Envoy `upstream request timeout`
  (about 125 s) by body and time, and DC14 kept no headers (DC17 below
  measured that 504 with headers on Small).
- **The API gateway's Envoy ends a Data API request at 125 s, and the
  statement keeps running and commits** (DC17, one run of two rounds, Small,
  `run-2026-10-26T05-48-07-761Z`; single `pg_sleep` RPCs of 100 to 180 s
  sent concurrently, pool far above them). Sleeps up to 124 s answered 200
  (`x-envoy-upstream-service-time` up to 124214 ms); every sleep of 125 s or
  more (125, 126, 127, 130, 150, 180 with the legacy service_role key; the
  legacy anon key and GET /rpc at 150 s) answered 504 at 125062 to 125310 ms at the client, body
  `upstream request timeout`, `text/plain`, `server: cloudflare`,
  `x-envoy-attempt-count: 1`, no `x-envoy-upstream-service-time`, no
  `proxy-status`, no `via`; 1 `edge_logs` row each, 0 PostgREST lines.
  Cloudflare passed it through (no 524). Every 504'd POST statement's row
  (13 of 13, incl. the round-1 anon-key POST; was 12 of 12 until 2026-12-04)
  committed with its finish at the full requested time, up to
  55.2 s after the client's 504 (the GET /rpc twin writes no row; its
  backend ran to 150 s), and `postgres_logs` held a completion line for each and
  no cancel or lost-client line: a write behind a request that times out at
  the gateway is applied. The same 180 s call over the session pooler
  returned after 180098 and 180099 ms; a direct connection did not resolve
  from this Mac (`getaddrinfo ENOTFOUND`), not measured. Request-vs-idle
  timeout not separable (PostgREST sends nothing before the end).
- **Realtime's authorisation pool is set from the size a project is created
  at, and a resize keeps it** (DC16, one project per arm, created with
  `desired_instance_size` `2xlarge` and `small` in the same minute):
  `connection_pool` read 10 and 5 before any Realtime client connected, and
  `realtime_connect` held 10 and 5 around a 100-join burst, as the concepts
  table's "Authorization Pool Size" gives for 2XL and Small
  (https://supabase.com/docs/guides/realtime/concepts). DC13's project,
  created Small, read 5 at XL and 2XL. `realtime_subscription_manager_pub`
  followed the current size on DC13's resized project (4 / 7 / 7) and read 7
  at 2XL and 4 at Small in DC16, where creation and current size are the
  same. The unset Data
  API pool on the project created at 2XL was 70, as after a resize (DC13).
  Not run: XL, 4XL, 8XL at creation; setting `connection_pool` after a
  resize.
- **A 30 s lock under a fixed request rate cost a backlog that cleared on
  its own, on Small and on 4XL** (DC18, 2026-10-27, one run per arm,
  `out/2026-10-27/run-2026-10-27T03-32-49-289Z.json` Small at 500 req/s and
  `out/2026-10-27/run-2026-10-27T04-00-57-062Z.json` 4XL at 1500, `oha -q
  RATE -c 1024`, anon point reads). During the first 25 s of the lock 0 2xx
  per second, and 500s at the rate anon's 3 s statement timeout over the
  pool predicts (bodies not recorded); `pgrst_db_pool_waiting` peaked at 962
  and 1024 after the stall started. After it the client sat at its 1024 cap
  catching up what it owed while the project served 718 to 868.8 (Small)
  and 3367.2 to 4018.6 (4XL) 2xx per second, above the arrival rate; the
  first 5 s bucket within the recovery bar (2xx/s at least 0.9 x rate, p50
  at most max(2 x pre p50, pre p50 + 50 ms)) started 44.9 s (Small, p50 32 ms) and 19.8 s
  (4XL, p50 23 ms) after the lock ended, which the backlog over (drain rate
  - rate) accounts for (derived). No queue collapse (drain below the
  arrival rate) at either size; the drain-phase pool series is not
  published and `authenticator` backends were mostly not `active` while
  draining, and 4XL's drain was measured with the client at its cap. A 54.6
  s `UPDATE` of 2,000,000 rows on a table no request read slowed reads on
  Small a little and did not cut throughput (p50 34 to 43 ms against 28
  ms). Not run: 8XL and above, a cap above 1024, client retries.
- **No 503 "reset reason: overflow" up to K = 20,000 requests sent at once
  from one client** (DC19, same two runs; acquisition timeout 60, `POST
  /rpc/dc_sleep_xl` 1 s over HTTP/2, client timeout 20 s; in flight at the
  gateway not measured): Small 250 to 3000, 4XL 3000 to 20000; every answer
  a 200: 569 in the 20 s at every Small step from 1000, and on 4XL 1329 at
  3000 falling to 966 at 20000; the rest unanswered at 20 s. Envoy's
  breakers default to 1024
  (https://www.envoyproxy.io/docs/envoy/latest/api-v3/config/cluster/v3/circuit_breaker.proto);
  where the unanswered requests waited is not visible, and a slow PostgREST
  with idle pool connections was not run.
- **A missing-function 404 costs PostgREST CPU that grows with the
  functions in the exposed schema, and at 505 functions 110 such requests
  a second stalled every Data API request on Small and on Large** (DC22,
  three runs 2026-11-03/04, `out/2026-11-03/run-2026-11-03T23-23-46-930Z.json`
  Small, `out/2026-11-04/run-2026-11-04T00-21-42-484Z.json` Small,
  `out/2026-11-04/run-2026-11-04T00-21-47-402Z.json` Large; legacy anon key,
  probes at 2 req/s per key from this lab's Mac). One PGRST202 at rest took
  0 / 2 / 6 / 21 / 61 / 206 ms upstream (`x-envoy-upstream-service-time`,
  p50 of 20) with 5 / 105 / 255 / 505 / 1005 / 2005 functions in `public`
  on Small, 19 and 184 ms at 505 and 2005 on Large; a PGRST205 (missing
  table) 0 ms up to 1001 relations. PostgREST v14.18 builds a fuzzy set of
  every function in the schema for the hint on each PGRST202 and keeps a
  memoised index for tables (PR #4472), and plans before `usePool`, so
  neither 404 takes a pool connection (source-read,
  https://github.com/PostgREST/postgrest/blob/v14.18/src/PostgREST/Error.hs).
  The image recipe fetched the upstream v14.18 artifact up to tag
  v17.12.0.000-cli and Supabase's fork at 17.1 from v17.12.0.001-cli; the
  fork's v17.1 and v17.2 keep the per-request function fuzzy set
  (source-read 2026-12-04, RUNLOG DC22 note; DC22 not run on 17.x).
  A random name gets `hint: null`: the cost is paid with nothing returned.
  With 505 functions, a 110 req/s missing-function flood saturated both
  sizes within its first 15 s and held probe p50 at 14.3 to 22.9 s over
  the next 120 s for the legacy anon, `sb_secret_` and `sb_publishable_`
  keys alike, node CPU 70.6 to 81.4 % (Small), pool waiting 0
  (Small) and 503s from about 90 s in (one body: `upstream connect error
  ... delayed connect error: 111`). With 5 functions, 440 req/s of missing
  tables, missing functions or valid reads left the anon probe at p50 26
  to 30 ms (27 ms with no flood): request rate alone did not do it at
  these rates. Function names here were synthetic (`dc22_f_NNNNN`); varied
  names not measured.
- **A no-change PATCH restart did not clear that stall; disabling legacy
  API keys did** (DC22 S, same runs, 110 req/s with 505 functions). After
  the restart the probes came back for one 15 s bucket on Small (p50 39 to
  43 ms, between Cloudflare 520/521/522/525 answers and three "Starting
  PostgREST" lines) and were at 18.8 to 20.4 s in the next; on Large they
  stayed at about 26 s. `PUT /v1/projects/{ref}/api-keys/legacy?enabled=false`
  moved the refusal to the gateway (401 `{"message":"Legacy API keys are
  disabled",...}`, `sb-error-code: UNAUTHORIZED_DISABLED_LEGACY_KEY`, no
  `proxy-status: PostgREST`), and secret/publishable probes recovered 30 s
  (Small) and 75 s (Large) after the PUT while the flood went on; the
  gateway's switch took 7 s to the first anon 401 (run 1) and about 60 s
  to every request (Large). 110 req/s of gateway 401s left probes at p50
  32 to 39 ms with node CPU 1.3 to 1.4 %. After a heavier flood (2005
  functions, 440 req/s, run 1) secret/publishable probes stayed at p50
  1114 / 466 ms through the 150 s flood window of the ~200 s arm after the
  switch (pre 1049 / 435, post 971 / 403 ms), node CPU 85.1
  %: fits PostgREST working through accepted requests (440 req/s of 401s
  without a backlog not run). After legacy keys are off the metrics
  endpoint takes `sb_secret_` as the Basic password, not the legacy
  service_role key (401).
- Harness: `lib/tier.ts` `readPool` reads the pool four ways at the current
  size; DC13 and DC16 read Realtime through `lib/rt-read.ts`, which imports
  realtime-surface `lib/burst.ts` for its 100-join burst
  and opens a pooler session with the project's database password: generated
  per run for a project the run creates, `PVLAB_DC_DBPASS` for a reused one
  (`PVLAB_DC_REF`). Setting `PVLAB_DC_DBPASS` when DC13 creates the project is
  how a later RT05 run reuses it: `PVLAB_PEER_RT=<ref>` plus the same password
  in `PVLAB_RT_DBPASS` (realtime-surface does not read `PVLAB_DC_DBPASS`). `create()` now retries
  the first admin user create (a 500 on a fresh project failed a DC15 run).
  Two of the three published DC13-DC15 projects' `POST /v1/projects`
  returned a project whose `created_at` predated the request by about 4 and
  3.7 min (console only; the main project was ready 4 s after the POST); the
  third did not.

## Provisioning: ACTIVE_HEALTHY is not readiness (validated 2026-08-03)

Affects every experiment here, since they all create projects.

- The project's aggregate `status` flipping to `ACTIVE_HEALTHY` does not mean the
  services are usable. Poll `GET /v1/projects/{ref}/health?services=auth&services=rest&services=db`
  per service instead, as the Supabase-for-Platforms guide says.
- That is still not sufficient. On 2 of 2 fresh projects, all three services
  returned `ACTIVE_HEALTHY` on the FIRST health poll and the first
  `POST /auth/v1/admin/users` call nonetheless failed with
  `500 "Database error checking email"`, succeeding about ten seconds later.
  Retry the first write with backoff; do not treat its failure as a finding.
  The lexicanum pages also carry a "5 of 5 fresh projects, `500
  unexpected_failure`, 2026-08-04" row from a bash run that was never ported
  here; it is the corpus's own record, not a lab artifact, and the two do not
  contradict each other.
- New projects carry BOTH key pairs: legacy `anon` / `service_role` JWTs and the
  newer `sb_publishable_` / `sb_secret_` keys. Select by `name` OR `type` when
  reading `/api-keys?reveal=true`, or a script that assumes one shape sends a
  non-JWT as a bearer and gets `PGRST301 "Expected 3 parts in JWT; got 1"`, which
  reads like an auth finding and is not.

## experiments/cross-project-auth - key facts (validated 2026-08-03; fan-out X04-X07 2026-10-23, two runs, Micro x2, ap-southeast-1, Pro org; X08-X09 2026-10-23, three runs)

Two projects, no AWS. Can one project's identity be trusted by another, so a
tenant keeps its token across a move? See RUNLOG.md.

- Third-party-auth config shapes: `oidc_issuer_url` and `jwks_url` BOTH
  resolve, on the create response (tens to low hundreds of ms), to identical
  key material. `custom_jwks` is accepted with 201 and never resolves
  (`resolved_at` null past 92s) - reproduced on a fresh project pair, so the
  earlier hand-rolled-SFP finding was not environmental. Pick either working
  shape on grounds of which URL you prefer to hard-code, not capability.
- The response `type` is `custom` for all three shapes: it does not tell you
  which shape created an integration. Read the three fields.
- Cross-project portability holds, and is attributable: the SAME token is
  refused with `401 PGRST301` before trust exists, accepted about a second
  after the integration is created, reads a copied slice with no re-login, and
  is refused again under a second after the integration is deleted. Holding the
  token constant and varying the target's config is the stronger form of the
  foreign-key control the earlier lab ran - it also rules out the two tokens
  differing in some untracked way. An anon-bearer control, by contrast, proves
  nothing: anon is signed by a key the target trusts and is stopped by RLS.
- Trust revocation is prompt in the same way trust creation is. Neither is
  synchronous with the API call; both land well inside two seconds.
- Load-bearing for any "the tenant is now independent" claim: refresh still
  goes to the ISSUING project's `/token` endpoint. The spoke can verify, not
  mint. A refresh presented to the trusting project answers
  `400 refresh_token_not_found` - measured here by X03 (green 2026-08-17, see
  the RUNLOG), so it is reproducible, not reported.
- Fan-out read in a tenant-per-project layout (X04-X07, `out/2026-10-23/`,
  two runs plus a run 3 of the X07 hang cells). X04-X07 self-provision their
  own pair (`pvlab-xf-*`, `make fanout`, PVLAB_ORG_PRO; X99 deletes it),
  unlike X01-X03's tofu pair. One token issued by A's Auth reads RLS-filtered
  rows from A and, once B trusts A via `oidc_issuer_url`, from B (576 + 664
  rows, tenant-a only; tenant-b's token sees only tenant-b on B). The merge
  code is one file (`lib/merge.ts`) run by the client and by an Edge
  Function on A.
- Latency (n = 200 per cell per run, interleaved, warm, one vantage, page of
  50): client single-project read p50 35.9 / 34.7 ms, p95 59.7 / 84 ms;
  client two-project fan-out p50 43.6 / 43 ms, p95 179.2 / 233.3 ms. The
  median barely moves; the p95 does (the merge waits for the slower leg
  every time - reasoned from the merge code, not separated per sample).
  Edge Function on A: round trip p50 157.9 / 154 ms single, 174.1 / 176 ms
  fan-out; inside the function the leg to A's own Data API took p50 56.4 /
  54.3 ms, slower than from the client (cause not measured).
- Pagination: keyset by `(created_at, id)` with the same cursor filter on
  every leg and the cursor kept as PostgREST's text returned all 1240 rows in
  truth order (also from the function). A cursor passed through a JS `Date`
  drops microseconds and silently skipped 39 rows (rows sharing a millisecond
  with the cursor row; the count is the seed layout's, and the offline replay
  in `lib/merge.test.ts` reproduces it). Per-project OFFSET returned 664 of
  1240.
- One project unavailable (per-leg timeout 3000 ms, n = 20 per cell): DNS
  failure (a ref-shaped hostname of no project gave `ENOTFOUND`, run 2) or
  revoked trust (`401 PGRST301`) fail fast, so policy "all" errors in about
  2 ms or 30 ms from the client and policy "settled" returns A's 50 rows as
  partial at about normal read cost. A leg that never answers holds both
  policies to the timeout (p50 3001.7 ms or more), measured with an
  unanswered TCP connect (runs 1-2; that target was removed after run 2) and
  with an Edge Function path that accepts and stays silent (run 3, the
  target the committed code uses). A real restart of B (`POST .../restart`)
  failed B's leg in 22 of 82 samples from 1.8 s to 58.1 s after the call
  (run 1) and 19 of 86 from 2.8 s to 61.0 s (run 2), as HTML `521`, client
  timeouts and one `503 PGRST002`; "settled" kept every read partial, none
  failed whole. `POST .../pause` on a Pro-plan project answers `400
  "Project is not free-tier"`.
- `aud` was not checked by any of the seven cells probed (PostgREST,
  Storage, Realtime on both projects, A's `/auth/v1/user`), every request
  carrying the legacy anon JWT as `apikey`; `sb_publishable_` not run (X08,
  `out/2026-10-23/` runs 10-38/10-39/10-41, n = 1 token per row per run).
  Hub tokens with `aud`
  `"spoke-api"`, `["spoke-api"]` and `["authenticated","spoke-api"]` (set by a
  custom access token hook on A) were accepted by PostgREST, Storage and
  Realtime on BOTH projects and by A's `/auth/v1/user`, the same as the
  default `"authenticated"` control. A hook that removes `aud` makes A refuse
  to issue (`500 unexpected_failure` "output claims do not conform to the
  expected schema: ... aud is required"). The admin API's `aud` field sets
  the user's audience, and that user's password grant then answers `400
  invalid_credentials`. Separating tokens on a spoke is an RLS job (`aud` or
  `client_id`), not run here.
- Storage and Realtime on the spoke accept the hub's tokens through the
  `oidc_issuer_url` integration (first probe, every run): the gap left by
  the 2026-08-03 PostgREST-only probe is closed.
- The hub's OAuth 2.1 server (X09) enables through `PATCH
  /v1/projects/{ref}/config/auth {oauth_server_enabled: true}` (200; the
  docs' Cloud steps name only the dashboard). Discovery answers `404
  feature_disabled` right after the PATCH and 200 on the next poll, 5119 to
  5263 ms after the PATCH (live within about 5 s; the 5 s poll cannot say
  sooner).
  Its access token keeps `iss`, ES256 key and `aud "authenticated"`, adds
  `client_id` and `scope`, and `amr` reads `oauth_provider/authorization_code`.
  The spoke
  accepted it on all three surfaces, also with the hook setting
  `aud "spoke-api"` for OAuth tokens. The OAuth refresh answered 200 at the
  hub; at B it answered `404 feature_disabled` because B's OAuth server was
  off, so B's own verdict was not tested. A second authorization by a user
  who already consented returns the code from `GET
  /oauth/authorizations/{id}` with no consent step (n = 2, runs 3 and 4).

## experiments/tenant-consolidation - key facts (validated 2026-08-04)

Three projects, no AWS. The direction the corpus does not cover: many
per-customer projects merged INTO one shared multi-tenant project. See RUNLOG.md.

- Merging is not promotion run backwards. Splitting a project cannot produce a
  collision; merging two independently provisioned ones produces one for every
  namespace they both allocated from - addresses, surrogate keys, sequences.
- The auth-schema copy works many-to-one (34 non-generated columns), preserves
  the uuid AND the password, and needs no `auth.identities` rows - but it is
  not necessary. `POST /auth/v1/admin/users` accepts `password_hash` (the `$2a$`
  string straight from the source), honours a supplied `id`, and sets
  `app_metadata` at creation. The documented surface does the whole job.
- `users_email_partial_key` is `UNIQUE (email) WHERE (is_sso_user = false)` - a
  btree over the RAW column. The admin endpoint normalises case and refuses a
  variant with 422 `email_exists`; a SQL copy does not, so it lands two rows for
  one human. Which of the two a login then reaches is NOT stable: over five
  attempts per casing, both accounts were reachable from both input strings and
  the mapping changed mid-sequence. That is a cross-tenant exposure, not a
  cosmetic duplicate.
- One duplicate costs the whole customer: a single INSERT is atomic, so the
  second source contributed 0 of its 2 users.
- `primary key (tenant_id, id)` merges both sources with ids intact. The first
  write AFTER the merge still collides - the merged table's sequence starts at
  1 - and that surfaces on the first real write, not during the migration.
- Two RLS results worth carrying into any review: a FOR ALL policy with only
  `using` DOES govern writes (Postgres reuses the expression as the check, so
  the usual "omit with check and writes are open" is wrong for that shape), and
  PostgREST's default `return=representation` reports a permitted write as
  403 42501 because RETURNING is filtered by the SELECT policy. Test writes
  with `return=minimal` and count rows server-side, or the hole reads as closed.
- The management query endpoint connects as `postgres`, so it sees every row
  while a tenant sees none. Verifying data landed says nothing about isolation.

## experiments/key-rotation - key facts (ported 2026-08-04; FIRST LIVE RUN 2026-08-25)

Hub and spoke: the hub's GoTrue is the spoke's third-party auth issuer, and the
hub rotates its signing key. The port ran live 2026-08-25 (full 20-minute
window, artifacts in `out/2026-08-25/`) - two port bugs were fixed on the way
(signing keys are managed on the MANAGEMENT API at
`/v1/projects/{ref}/config/auth/signing-keys`, not the project GoTrue admin
surface, which is a hard 404; and `adminCreate` had a doubled
`/admin/admin/users` path), and the platform changed around the old findings:

- STILL TRUE - the window belongs to the CONSUMER's cache, not the issuer's
  publication. Live 2026-08-25: hub published the new kid in 241 s (~4 min,
  was ~7 in 2026-08-04 bash); the spoke's cached kid set never changed across
  116 probes / 20 min and new-key tokens were 401 throughout. R03 reused
  R02's integration (created before the rotation; R03 creates one only when
  none exists), so this run does not show that a fresh integration serves a
  stale kid set. The old-kid token was also 401 on every R02g probe, though
  that kid was in the cached set (not explained).
- CHANGED - standby-key creation is NOT time-rate-limited any more (was
  `Please wait until <ISO8601>`, 127-144 s in the unported 2026-08 bash run,
  not in the repo). The live constraint is
  one-standby-at-a-time: a second create answers `422 "already has a signing
  key in standby"`. Status vocabulary: standby | in_use | previously_used |
  revoked; `kid == id`; create body needs `{algorithm}`.
- NOT RE-CONFIRMED - "a revoked key keeps working" (the 2026-08-03/04
  finding). The 2026-08-25 run's module ordering meant the spoke never cached
  the revoked key, so its tokens 401'd for staleness reasons, not revocation
  handling. Needs a dedicated run: create the trust BEFORE rotating, revoke
  inside the cache window, no intervening promotion.
- Every probe records four fields - PostgREST error code, the spoke's cached kid
  set, the hub's published JWKS, and the token key's status at that moment. A
  sensor fails if any goes missing, because capturing only HTTP status is what
  left the original anomaly (G34) unexplained. Do not let `pgrst_code` fall back
  to the HTTP status; that conflation is the thing the four fields prevent.
  `pgrstCode` and `missingProbeFields` in `lib/rotation.ts` hold both rules;
  R02j and R03g fail when any probe lacks a field.
- R03 mints its token while the key is still active, THEN rotates and revokes.
  An earlier draft re-promoted the key it was about to revoke, which adds two
  rotations the measured protocol never had - and they perturb the consumer
  cache under test, so a non-reproduction would have been the harness's fault.
- Windows and intervals are configurable. The live ones are 20 and 15 minutes.

## experiments/tenant-promotion - key facts (validated 2026-08-04)

Two projects, no AWS. The direction consolidation runs backwards: one tenant
moved OUT of a shared project into its own, and whether a client follows it.
Ported from throwaway bash that produced the same findings; see RUNLOG.md.

- A client that reads its placement from a registry at runtime follows the move
  with ZERO password logins - the refresh token it already held mints a session
  at the destination once the auth rows are there, and the `sub` matches on both
  sides. The two controls are what make that mean anything: the other tenant is
  unaffected, and the source still serves afterwards. Promotion is a copy, not a
  cutover, so both projects answer for the tenant until the source identity is
  retired.
- Retiring it is one `DELETE /auth/v1/admin/users/{id}`, and it closes BOTH
  issuing paths at the source (password grant `invalid_credentials`, the old
  refresh token `refresh_token_not_found`) while the destination carries on. The
  tenant's ROWS stay behind. Identity retires, data does not.
- MFA survives the copy. A TOTP factor enrolled and verified at the source
  arrives (1 row; its `status` was not read), and the SAME secret produces a code that verifies
  at the destination for an `aal2` session. Without this the zero-re-login
  result would silently exclude every MFA-enrolled account.
  A session that was ALREADY aal2 is a different question: it drops to aal1
  on its first destination refresh unless `auth.mfa_amr_claims` is copied too
  (session-carry S04, 2026-09-25).
- `auth.refresh_tokens.user_id` is `character varying` while `auth.users.id` is
  `uuid`, so a subquery predicate errors instead of matching. Combined with the
  fact that inserting zero rows SUCCEEDS, that presented as a copy reporting a
  pass having moved nothing - `copyTable` now returns the dump result so a
  failed read cannot look like an empty source.
- Do not carry the source's `auth.refresh_tokens.id`. It is a bigserial, and a
  destination with any prior auth activity already holds the low ids, so the
  insert dies on `refresh_tokens_pkey`. Let the destination assign it; the token
  string is what the client presents. If you DO carry ids, the sequence resync
  is mandatory rather than belt-and-braces, and the collision it prevents
  surfaces on the tenant's NEXT refresh, not during the promotion.
- Ref-hiding does not need a proxy in the data path. The vanity-subdomain
  endpoints activate a tenant-facing hostname that contains no project ref
  (`check-availability` answers 201, not 200, and wants a bare LABEL - a dotted
  hostname is rejected before availability is evaluated).
- Emails are randomised per run: `adminCreate` 422s on a duplicate address, so a
  module with a constant address passes exactly once against a given pair.

## experiments/session-carry - key facts (validated 2026-09-25)

Two projects, no AWS. What it takes for EXISTING sessions to survive an app
moving between Supabase projects, testing "one signing key on both, copy
each user's auth rows". Findings and artifacts in RUNLOG.md; out/2026-09-25/.

- A kid cannot be on two projects while one of them holds it `in_use` (other
  key states not run). Importing a private JWK whose kid another
  project already holds answers `409 Signing key with kid "..." already
  exists`, across organizations too (S01b, S01x). Both orgs were one account.
- The same private material under a new kid does not help (02:56 run): target
  Auth refuses with `403 bad_jwt` naming the unrecognised kid (S01g), and
  target PostgREST refuses with `401 PGRST301` (S01f) even after the target
  JWKS published the new kid (S01e). Kid lookup is shown for Auth; for
  PostgREST it is inferred. With unrelated keys (02:55 run) the held access
  token also fails at the target until the client refreshes (S02a, S02b).
  Without third-party-auth trust (cross-project-auth X02, not probed here),
  only the refresh token crosses, via the row copy.
- Copy `auth.mfa_amr_claims` after `auth.sessions`. Without it the first
  target refresh of an aal2 session returns aal1 with no `amr` claim (S04a);
  with it, aal2 and `password+totp` (S04b).
- A refresh at the source after the copy leaves the client holding a token
  the target never saw (`refresh_token_not_found`, S03a). A client still on
  the pre-copy token refreshes at the target although the source revoked it,
  giving one session two live lineages (S03b, S03c).
- A project holds at most three `previously_used` signing keys (422 on the
  next import). Before importing, S01 revokes the oldest non-HS256 one on any
  project already at 3; never revoke the
  HS256 legacy secret, which signs the legacy anon/service_role keys.
- Target JWKS first listed the target's new kid 450882 ms (10 s poll step)
  after polling began, and polling began only after S01d, not at the S01c
  promotion (S01e, one run). The source issued tokens with the imported kid by
  the second 5 s poll, 5190 ms after polling began, which itself began after
  S01b, S01x and S01c (S01d). Neither figure is a promotion-to-effect latency.

## experiments/platform-downtime - key facts (validated 2026-08-04; REST/Realtime re-measured 2026-10-23, #204; D05 re-run the same day, #208)

- What a platform OPERATION costs a client, per connection path. The
  2026-08-04 windows were sampled at 500 ms, n=1, one Micro project in
  ap-southeast-1.
- **CORRECTED 2026-10-23: REST reads and Realtime subscriptions DO go down
  under a restart and a resize.** The 2026-08-04 "REST and Realtime never
  failed under any of the four operations" came from HTTP-tier probes: an anon
  `GET /rest/v1/` that the API gateway answers with 401 before PostgREST or
  the database is reached (any status below 500 counted as up), and a
  WebSocket handshake. Re-measured with a row read (`rest_read`) and a joined
  Postgres Changes channel with a delivered broadcast (`realtime_join`, both
  `harness/src/real-probes.ts`). Micro, one project, n=2 (`rest_read` /
  `realtime_join`): restart 194 and 247 s / 191 and 242 s; Micro to Small 171
  and 218 s / 168 and 214 s; Small to Micro 54 s / 67 s (n=1). Medium, two
  projects, n=1 per project (`rest_read`): Medium to Large 113 and 299 s,
  Large to Medium 217 and 101 s (#211: the 299 s is void, the orchestrator
  slept 263 s inside it; the 101 s is a lower bound, outage start slept
  through). The data paths fail about as long as Auth and
  Storage in each run; the HTTP-tier probes (kept as `rest_http`,
  `realtime_ws`) had at most one failed sample per run. Only the restriction
  flip leaves the data paths alone (0 failed samples, two runs). Artifacts
  `out/2026-10-23/`, RUNLOG section of that date.
- **The paths do not move together on the database-socket side
  (2026-08-04).** On restart: Auth 75 s (`HTTP 521`), Storage 78 s
  (`HTTP 500`), pooler 158 s; the "REST and Realtime untouched" half of that
  line is withdrawn (above). On 2026-10-23 the pooler window was the longest
  by 15 to 96 s in six of the nine valid platform-downtime operations (RUNLOG
  project labels, A Micro, B and C Medium: A pass 1 D01, D03, D04; A pass 2
  D01, D04; C D04, whose windows are lower bounds) and within 2 s of the
  longest other path in the other three (A pass 2 D03, B D03, B D04); C D03
  is void (#211); in LO05 its p50 (147 s) was below Storage's (151 s). This
  refines T14, which measured one path at 5 s resolution and reported a
  single number.
- `selfprov` (`make selfprov`, `lib/selfprov.ts`) runs the D modules on a
  throwaway `pd-` project instead of tofu state; `PD_SIZE`, `PD_ONLY`,
  `PD_PASSES`, `PD_RESIZE_UP`, `PD_RESIZE_DOWN`. `setComputeSize` retries
  `429 still processing addon changes` (any 429, at most 10 retries) every 60 s and D03/D04 report
  `addon_429_retries` (the retries sit inside the sampled window and delay
  `first_fail_s`).
- **The Auth probe is `GET /auth/v1/health` with an anon key** (`lib/setup.ts`
  `AUTH_PATH`, `lib/probes.ts`), not an authenticated operation. D01's 75 s and
  D03's 131 s are that endpoint (and so are the 2026-10-23 Auth figures above); compute-disk D09's 2026-08-19
  "0 s across four resizes" on that endpoint is withdrawn: D09 then sent no
  apikey and dropped outages still open at a phase end (compute-disk key
  facts, 2026-10-23); its 2026-10-23 re-run with the anon key saw
  144.528-254.886 s per resize, in line with the runs here. No run has probed
  an authenticated Auth call across a resize.
  Write-ups must not call these figures an "authenticated Auth path".
- **A resize cost about twice a restart on 2026-08-04** - Auth 131 s resizing
  up against 75 s restarting, pooler 207 s against 158 s (n=1). Not
  reproduced on 2026-10-23 on one Micro project: restart 247 and 192 s for
  Auth against 171 and 218 s resizing up, 191 and 54 s down. Between the two
  runs of one operation the Auth window varied by 1.3x (restart, Micro to
  Small) to 3.5x (Small to Micro), so budget from the largest observed figure
  for the operation, not from a ratio.
- Resize asymmetry was half real on 2026-08-04: on the HTTP tier growing cost
  about a third more than shrinking (Auth 131 s up, 99 s down); on the pooler
  the two were within 5 % (207 s / 196 s). Not reproduced on 2026-10-23
  (Micro, Auth 171 and 218 s up, 191 and 54 s down; pooler 189 and 216 s up,
  249 and 150 s down).
- Compute size is an ADDON mutation, `PATCH /v1/projects/{ref}/billing/addons`
  with `{addon_variant, addon_type: "compute_instance"}` - there is no resize
  endpoint. Variants `ci_micro`..`ci_48xlarge`; that enum is the API surface,
  not the entitlement. Returning to micro REMOVES the addon (the GET then
  reports null), because micro is the absence of one.
- **The pooler reports a DIFFERENT error for each operation**, so the mode says
  which operation is underway: restart `{:error, :timeout}`, restriction
  `EADDRNOTALLOWED ... allow_list`, resize up `{:error, :econnrefused}`, resize
  down `terminating connection due to administrator command`. Only the last is
  a Postgres message - Supavisor is alive through all four, and what varies is
  how the backend is unavailable.
- The pooler was down roughly TWICE as long as the HTTP tier on 2026-08-04 (n=1,
  158 s against 75-78 s); on 2026-10-23 D01 it was 1.1-1.3x (329/216 s against
  Auth 247/192 s). Its error
  (`Failed to connect to database: {:error, :timeout}`) says Supavisor is alive
  and waiting on Postgres behind it, not that the pooler died.
- **A network restriction does not touch the HTTP tier.** Locking the database
  to a CIDR that excludes you leaves REST, Auth, Storage and Realtime serving -
  they reach Postgres from inside. It DOES reach the pooler: Supavisor enforces
  the allow-list against the client address, so 6543 is covered, not only direct
  5432. It bites ~1 s after sampling starts (t0 is set before the API call
  returns, so not "after the 201") and the refusal names the
  rejected address.
- A destructive module that restores state must restore INSIDE the sampled
  operation. The first D02 restored in a `finally`, so recovery happened after
  sampling stopped and every run reported "never recovered" - it could prove a
  restriction bites and measure nothing else.
- Report time-to-bite separately from outage duration. They are different facts,
  and the first survives a run that ends before recovery.
- **Bun does not implement ws's `unexpected-response` event.** A 4xx upgrade
  arrives as `error: failed: Expected 101 status code` with no status, so a
  WebSocket probe cannot tell "answered 401" from "dead" under this runtime
  (verified against a live project: curl gets 401, ws gets the string). Do not
  add that handler back expecting it to fire.
- **D05 (2026-10-01): a database-password PATCH on a plain project does not
  restart Postgres.** `pg_postmaster_start_time()` and
  `pg_stat_checkpointer.stats_reset` were unchanged across a 7-minute window,
  and REST, Auth, Storage and Realtime stayed up (the pooler is not probed:
  its probe uses the password being changed). Integration-provisioned
  projects were not tested (a Vercel-Marketplace install needs a human
  `vercel integration accept-terms` first). **Re-run 2026-10-23 with the
  data-path probes (#208, one self-provisioned Micro, two passes):** again no
  restart (`postmaster_start` and `stats_reset` unchanged) and 0 failed
  `rest_read` (0 of 767, 0 of 154) and `realtime_join` (0 of 662, 0 of 132)
  samples; pass 2 sampled only about 83 s because one `realtime_ws` blip
  recovered and ended the sampler. Artifacts `out/2026-10-23/`.
- **A create call can hand out an instance that already ran (inferred,
  2026-10-23, #208).** Three self-provisioned projects were `ACTIVE_HEALTHY`
  about 10 s after the create call, with `postmaster_start` about 10
  minutes, about 6 hours and about 39 hours before it
  (`run-<stamp>.project.json` in platform-downtime and medium-serverless
  `out/2026-10-23/`). "Age since create" is not instance age;
  `lib/selfprov.ts` records both.
- **D01 2026-10-13: a managed `POST /restart`
  keeps `pg_stat_checkpointer.stats_reset`** (3 of 3 runs), and
  `postgres_logs` records the stop as a fast shutdown (the request line on 1
  of 3; `terminating connection due to administrator command` on 3 of 3)
  with no next-boot line on any run. On 17.x the kept stats point to a clean
  stop, but `postgres_logs` never shows the shutdown checkpoint or the boot,
  so the grace period cannot be read from the logs.

## experiments/checkpointer-reset - key facts (validated 2026-10-01, local only)

- `supabase/postgres:17.6.1.136` and `postgres:17.11-alpine` behave the same:
  an unhurried clean restart keeps `pg_stat_checkpointer.stats_reset` and the
  counters; SIGKILL resets both. Every rig restart ran on a near-idle cluster,
  so this says nothing about a slow shutdown.
- **A SIGKILL during a slow shutdown checkpoint depends on the version**
  (~2 GB dirty shared_buffers, SIGINT then SIGKILL 0.5 s later, two runs per
  case). Postmaster only, checkpointer survives and finishes: both logs read
  clean on every version, but PG 17.4 and 17.11 KEEP the stats and PG 18.6
  resets them. Every process killed (17.11): the next start logs `not
  properly shut down; automatic recovery in progress` and the stats reset.
  So on 17.x a stats reset at a restart should come with that startup line;
  a clean `was shut down at` instead points away from the stop path.
- Inside a container the postmaster cannot be killed alone under `--init`
  (tini exits with it and the namespace dies); keep the container on `sleep
  infinity` and run Postgres under `pg_ctl`. Send both signals inside one
  `docker exec` - two separate `docker.exe exec` calls add enough latency
  that the SIGKILL landed after the stop had finished.
- zsh does not word-split an unquoted `$VAR`: `kill -9 $PM $KIDS` killed only
  the postmaster in the first attempt. Run such scripts under bash.

## experiments/platform-facts - key facts

- Not a behaviour test: a dated snapshot of the platform constants that docs
  quote as bare numbers (compute prices, connection counts, plan entitlements,
  key shapes, default Postgres major). Built to be re-run and DIFFED - and
  since `pvlab --diff` exists, diffing it is one command rather than an eyeball.
- The region catalogue IS machine-readable (F04c, correcting the original F04a
  negative, which probed name-guessed paths and concluded absence):
  `GET /v1/projects/available-regions?organization_slug=<slug>` returns
  `{ recommendations, all: { smartGroup[], specific[] } }` - 17 specific + 3
  smart groups on a Team org. A bare call without the org slug answers 400,
  and `/regions`, `/platform/regions`, `/projects/regions` all still 404. The
  `recommendations` block is the platform's capacity pick - smart-group
  behaviour made visible. Lesson recorded in the F04 RUNLOG: F04a fell into
  the name-guessing trap two days before F05's enumerate-the-whole-spec method
  was written down.
- Organization membership is READ-ONLY on the stable API (F05). Enumerated from
  the published OpenAPI document rather than probed: across 169 operations there
  is exactly one membership operation, `GET /v1/organizations/{slug}/members`,
  and the only two org-scoped writes are org creation and project-claim. The
  `jit/invite` endpoints that a keyword search turns up are DATABASE access, a
  different subsystem - do not read them as membership provisioning.
- Refusal responses (F08, 2026-11-12, one run on the Pro, Team and Free orgs;
  RUNLOG 2026-11-12): the v2 invitation-delete refusal (F08b) is 402
  `error.code` `payment_required` with `error` keys `code,description,message`
  and no `error.feature`; the v1 backup-schedule refusal (F08c) is 402
  `entitlement_required` with `error.feature` `backup.schedule` and
  `error.upgrade_url`, on Team as well as Pro. Not every v1 refusal carries
  that shape (restore-point list: 400 with only `message`, "This endpoint is
  unavailable at the moment"). The Team org got past the invitation-delete
  plan check; Pro and Free did not. The v2 log-drain GET answered 200 on Pro
  and Team (GET and POST 403 on 2026-10-10, observability-surface OB04c; POST
  not re-run). F01 now also reads `api.members.invitations`,
  `auth.custom_oauth.max_providers` (unlimited on Pro and Team, 3 on Free) and
  `backup.schedule`.
- **The upgrade window was taken as not measurable on a throwaway project** (F06;
  superseded 2026-10-23 by upgrade-integrity UI01, section
  "experiments/upgrade-integrity - key facts"). A project created without
  `postgres_engine` comes up already at the latest app version - `eligible: false`,
  current == latest, no targets - and `postgres_engine` / `release_channel` on
  `POST /v1/projects` are both DEPRECATED and typed null in the OpenAPI
  document. That does not make the field inert: orioledb OR01 (2026-10-10) sent
  `postgres_engine: "17-oriole"` and it was accepted and applied. Requesting an
  older Postgres major through it was not tried here; upgrade-integrity UI01
  (2026-10-23) did, and `"15"` gave an upgradeable 15.19 project, so an
  upgrade CAN be arranged on a throwaway (see that section). Measuring a real
  client-visible upgrade window means upgrading something real; upgrade-integrity
  did that for a Micro 15 -> 17 major upgrade (POST to ACTIVE_HEALTHY 289 s,
  304 s, 305 s, 330 s over upgrade-integrity runs 1-4; UI07 2026-11-18 302 s,
  run 5 2026-12-14 351 s). The "upgrades take hours" claim stays unquantified for larger
  databases and for app-version (minor) upgrades.
- What IS free: `duration_estimate_hours` in the eligibility payload. Observed
  `1` for a patch-level app upgrade (17.6.1.141 -> 17.6.1.155) on three aged
  projects, each with one target and zero validation errors. It is a PUBLISHED
  ESTIMATE, not a measured outage - platform-downtime showed operation duration
  and client-visible window differ per path, sometimes 2x - and all three
  returning exactly 1 reads as a coarse figure. `eligible` can also come back
  `null` with no version fields; do not treat it as always-boolean. F07
  (2026-10-13): across 4 projects in the lab orgs no
  row was null (3 true, 1 false, all `ACTIVE_HEALTHY`), so what null goes
  with is still unobserved.
- F05 reads the whole spec on purpose. A previous investigation concluded an API
  "cannot do X" after probing only paths containing X's noun and was wrong,
  because the lever sat on a differently-named path. A negative is only worth
  stating across the complete operation set.
- Most results are `info` on purpose. There is no correct value for a price,
  so asserting one manufactures a failure every time the platform legitimately
  changes. Shape claims assert (F01 non-empty list, F02b/F02d, F03, F04c), and
  F05 passes or fails on its write probes.
- The entitlements payload is a FLAT LIST keyed by feature -
  `{ entitlements: [ { feature: { key, type }, hasAccess, config: { value |
  unlimited | enabled | unit | set } } ] }` (the canonical spelling; the
  platform-facts RUNLOG 2026-09-02 entry carries the same) - and the plan
  label lives on `GET /organizations/{slug}` (`plan`), not in the entitlements
  body. F01 originally dug dotted paths into a nested object and had been
  rendering every row "absent" for an unknown period until
  edge-function-limits noticed on 2026-09-02; it now looks up the features it
  reports (eleven then, fourteen since 2026-11-12) by feature key and FAILS on
  an empty list rather than recording absences as facts. In F01 evidence dated 2026-09-02 or
  later, a row that reads "absent" means the feature is genuinely not in the
  list; in earlier evidence every row reads "absent" and means nothing. 64
  features were listed on each of a Free, Pro and Team org that day.
- F03's live-token control is not optional. 404 on every scope candidate also
  describes a dead token or an outage; without the control returning 200 in the
  same run, the negative result is a `skip`, not a `pass`. F03 measures only
  the absence of a scoping endpoint on `/v1`: scoped PATs exist as a
  dashboard feature (Personal Access Tokens guide, read 2026-10-07), so never
  cite F03 as "a PAT cannot be scoped".
- Org slugs are a precondition (`make probe ORGS=a,b`), not a resource: the
  provider has no organization resource and plan changes are a billing action.

## experiments/vault-root-key - key facts

- **First runs 2026-12-14 (RUNLOG)**: `GET /pgsodium` returns a per-project
  64-hex `root_key`; applying it to another project changed the target's key
  digest and restarted Postgres (a second V03 hit "the database system is
  shutting down"; which of PUT/PATCH/POST answered 2xx was not recorded,
  `PUT /pgsodium` is read from the spec); `postgres` has no INSERT on `vault.secrets`, so neither V02's copy
  nor a plain `pg_dump` restore carries Vault secrets (or `cron.job` rows) into
  a new project. V03 fires its writes before connecting to the DB: a later
  throw does not mean nothing was applied - destroy and recreate the target
  before re-running V02.
- Test ORDER is load-bearing and comes from the planner, not the Makefile:
  ids sort within the destructive tier, so V02 ("cannot decrypt without the
  key") always precedes V03 ("apply the key"). Reverse them and there is no way
  to tell "the key mattered" from "the ciphertext was portable all along".
- V03 probes several verb/path shapes rather than calling one. The doc it
  serves says "apply that value to the target project's pgsodium config" with
  no endpoint and no method, so the open question is whether ANY surface
  exists - and one guessed 404 would answer it confidently and wrongly.
- V03 checks EFFECT, not status code. A 2xx that changes nothing is a real
  failure mode here; `custom_jwks` in cross-project-auth returns 201, echoes
  the material back, and never resolves.
- The root key value never enters a measurement, a detail string, or evidence.
  Only length, character class, and a hash. `evidence/` is gitignored, but a
  live encryption root key does not belong in a file one `git add -f` from a
  public repo.
- V04 needs the source project GONE, so it is a separate pass
  (`make probe-deleted-source`). Deletion goes through `tofu -target`, not a
  DELETE call, so state stays truthful; the dead ref is captured BEFORE the
  destroy and passed as `PVLAB_DEAD_REF`, because afterwards the tofu output is
  empty and probing an empty ref returns a meaningless 404.

## experiments/edge-resilience - key facts (validated 2026-08-16)

- What a CLIENT can do about platform incidents. Full matrix in
  experiments/edge-resilience/FAILURE-MATRIX.md; consolidated reference in
  RELIABILITY.md at the repo root. 26 modules as of 2026-09-07 (W01-W13,
  W15-W27; W14 was a manual drill), all green; the last full battery was
  25 modules, 24/25 on 2026-08-17 (W17 race, fixed and re-probed), and
  the 22/22 unattended run in ~27 min was 2026-08-16 via
  `.pi/probe-edge-resilience.sh W01,...,W24` (or
  `make battery` inside the experiment; lifecycle is `make up` /
  `make down`, not the AWS-style suite targets). W21 runs in the Pro org
  (`PVLAB_ORG_PRO`) and provisions/deletes its own project - it needs no drill
  pair and no `make up`.
- **PostgREST skew tolerance is exactly ~30s** as documented (W01): iat +30s
  accepted, +31s rejected with 401 PGRST303. Expired also PGRST303; unknown
  key PGRST301. The drill path for arbitrary-claim minting is a lab ES256
  issuer via TPA jwks_url (first-party secrets are not mintable).
- **JWKS trust lags config APIs**: ~30s cold after TPA registration (PGRST301
  until warm), instant (~300ms) for a previously-seen JWKS. jwt_exp changes
  take effect ~6.5s after acceptance. jwt_secret PATCH is a 200 NO-OP.
- **Managed->managed warm standby works** (W05): direct-host subscription
  cross-region, initial sync ~3.1-6.5s, lag 34ms-1057ms. Pooler cannot be the
  source (ENOIDENTIFIER tenant error). Sessions survive cutover via TPA-OIDC
  registration of the primary issuer on the standby - no secret copying.
- **CREATE SUBSCRIPTION must be a single-statement query** - the Management
  query endpoint wraps multi-statement strings in one transaction and
  Postgres rejects CREATE SUBSCRIPTION inside one. Dropping a subscription
  leaves its slot on the primary pinning WAL.
- **Cache proxies must strip Set-Cookie**: the gateway's CF front sets
  __cf_bm on every response and caches.default.put refuses it silently -
  a naive edge cache never caches. Cache-first serving makes an origin
  outage invisible for warm URLs (W04); cold URLs fail.
- **supabase-js 2.112.3 retried a 503, not claim rejections** (W02): 1 attempt
  on PGRST303, 4 attempts/7s through 503s (other 5xx not measured; postgrest-js
  2.118.0 retries only 520 and 503, GET/HEAD/OPTIONS, up to 3 times).
- **Cold DR floor** (W06): dump 12.4s / restore 6.4s for 10k rows via pooler.
- **Break-glass**: GET /projects/{ref}/postgrest returns jwt_secret (W07) -
  minting without GoTrue works; crown jewels, prefer TPA portability.
- **Concurrent refreshes both succeed** (W08) - naive multi-tab reuse does
  not break sessions.
- **Platform-managed schemas do not replicate** (W09/W14, supersedes the
  W09 worker-ceiling note): auth.* and storage.* stream zero changes
  managed->managed at ANY tested size (micro/small); public and custom
  schemas replicate fine (~4s). max_worker_processes is 6 on both sizes.
  Auth portability: TPA + SQL backfill + forced re-login.
- **DDL on the primary stalls ALL table replication** (W15) - even rows
  not using the new column; applying the same DDL on the standby resumes
  in ~6.1s with backfill, no subscription recreation. Migrate standby
  first.
- **Cutover trilogy** (W16/W17): sequences do not replicate (first insert
  duplicate-key; setval resync fixes); per-project auth config (W17 probed
  `jwt_exp`, `uri_allow_list`, `rate_limit_otp`) does not follow a cutover - re-apply
  via mgmt API.
- **Edge function limits** (W13/W18): 150s idle wall clock (504
  IDLE_TIMEOUT); cold start is ~1.4s only on the first invoke after
  deploy+idle - steady-state cold/warm gap is ~100-200ms (p50 284 vs
  98ms).
- **Storage render path** (W19): 400 InvalidRequest on an invalid source,
  SVG passes through unchanged, and the plain URL always serves the
  original - never a 5xx.
- **Statement/lock timeouts** (W20): verbatim 57014 at 3467ms wall, 55P03
  at 4533ms wall via the Management query endpoint (session B) + psql
  via pooler (session A).
- **1M-row initial sync** (W22): 22.7s and 12.5s (2026-08-16), 11.7s in the
  2026-08-17 battery; streaming lag ~245-276ms after sync, 2029 ms in that
  battery run.
- **pg_cron resumes across a project restart** (W23), no catch-up
  doubling.
- **Tenant routing isolation + eject cost** (W25): a poisoned routing
  row degrades only its tenant (502 while others 200); ejecting a row
  from an env-var table costs a redeploy (~10.6s) - a KV/D1 table
  ejects without one. Probes must retry toward expected status (deploy
  propagation lags a fixed settle).
- **Storage dual-write** (W26): parallel write 200/200 with 107ms skew,
  bytes equal; partial failure is not atomic (200/400 leaves the object
  on one side); sync-after closes the gap in 97ms.
- **PGRST303 through edge_logs** (W27, 2026-09-07): the gateway logs the
  PostgREST error body's `content-length` verbatim (79 = "JWT issued at
  future", 70 = "JWT expired"), the `proxy-status` header
  (`PostgREST; error=PGRST303`) and the parsed JWT payload (`issued_at`,
  `expires_at`, `role`, `subject`, `auth_user`) even on the 401, so the
  future-iat/expired split is issued_at minus the row timestamp in seconds,
  with the byte count as cross-check. On the unified
  `/analytics/endpoints/logs` (ClickHouse; `logs.all` is 410 since 2026-09-23)
  read `log_attributes['response.headers.proxy_status']`,
  `['response.headers.content_length']` and
  `['request.sb.jwt.authorization.payload.issued_at'|'expires_at']` (strings;
  an absent key reads ''). The split is measured in SQL (W27d, 2026-10-10):
  `toInt64OrNull(issued_at) - toUnixTimestamp(timestamp)` was 300 and -3900,
  `expires_at < toUnixTimestamp(timestamp)` was 0 and 1. `timestamp` is an ISO
  UTC string (it was microseconds). A 42501 row has no `transfer_encoding` or
  `content_length` key on the unified table (the 2026-09-07 read showed
  "chunked"); select it on `proxy_status`. anon -> 401 42501 (key-only or
  legacy anon JWT), authenticated -> 403 42501, matching S21. Rows landed
  17-46 s after the request in the published run (51 s in the private first
  run, 13 s on 2026-10-10, one run).
  run). DDL then probe within 1 s got 404 PGRST205
  (schema cache) - `notify pgrst, 'reload schema'` and poll first.
- **The spend cap is not a request-path circuit breaker** (W21,
  Pro-org drill): 105 renders against a 100-transform quota all
  returned 200 - no synchronous disallow at quota+5. Consequences ride
  the billing path (notification, grace period, Fair Use restrictions),
  not the API response at quota+1. Also: fresh-project storage lags
  ACTIVE_HEALTHY (TenantNotFound, then 429 SlowDown for the first
  minutes - retry, don't fail).
- **Edge failover worker** (W04/W24 semantics): origin failure = 5xx OR
  403 (CF Workers wraps TCP failures to unroutable origins as a 403
  RESPONSE) OR any non-ok under OUTAGE. Failover mode (FAILOVER_* vars)
  skips cache-first - HITs carry no x-drill-origin and would mask
  failover. The worker strips `_`-prefixed query params from the origin
  URL (PostgREST 400s on unknown params) but keeps them in the cache
  key. Flap damping = HOLD_MS holdover persisted in the Cache API
  (survives redeploys); HOLD_MS=60000 because 15000 was marginal against
  the ~11s redeploy+settle path. Cleanup deploys must clear FAILOVER_*
  vars explicitly (empty string) or the worker can stay in failover
  mode and break the cache-first drills.

## experiments/image-transformations - key facts (validated 2026-08-18)

One project, no AWS. Storage image transformation billing + runtime surface.
See RUNLOG.md. Complements edge-resilience W19/W21.

- Only the four `/render/image/*` surfaces transform; `/object/public` and
  `/object/sign` SILENTLY IGNORE appended transform params (200 + full
  original). supabase-js `createSignedUrl(path, exp, {transform})` embeds
  the transform in the token and returns a `/render/image/sign/` URL.
- Docs' 1-2500px bound is wrong at runtime: 2501 accepted, silent clamp at
  3000 and at source dims, never an error. 25MB/50MP source limits ARE
  enforced (400 at render time; the objects upload fine first).
- Signed render URLs fail closed: edited query params are ignored (the
  token's transform is what renders); expiry enforced.
- `/render/image/authenticated` enforces storage RLS - denied without a
  select policy, allowed with one (negative control included).
- No `Vary: Accept` on render responses despite content negotiation -
  first-warm fixes the format at that URL until TTL.
- Overwrite invalidation is unreliable: 4 of 5 valid trials served the
  stale variant past the poll window (up to 60s) after a confirmed x-upsert
  overwrite. Version object paths; do not rely on Smart CDN purge-on-update.
- Rate ceiling exists: ~2% 429s at 500 parallel fresh renders, ~9% at
  1000. The earlier ad-hoc 200-parallel probe was simply under it.
- Storage POST without `x-upsert: true` 400s on an existing path - check
  the mutation landed before reading the effect (an early I06 "stale
  cache" fail was exactly this harness bug).
- Billing counter remains dashboard-only (I10 needs PVLAB_PLATFORM_JWT).

## experiments/instance-sizing - key facts (validated 2026-08-17/18)

Compute-size gating across org classes; no tofu (self-provisioning, W21
pattern). I01: on a normal paid org Nano is rejected at create
(`400 Minimum instance size on paid plans is Micro`), at the addon PATCH
(`400 addon_variant: Invalid input`), and absent from `available_addons` -
the floor is Micro. I02: `region_selection {smartGroup, apac}` accepted on
a paid org (picked ap-northeast-2, 135 s). I03: a legacy free-era project
keeps its paused state after the org upgrade but CANNOT be re-paused
(`400 Project is not free-tier`) - pause follows the org's current plan,
not lineage; the subject was consumed and the module now retires (skips)
cleanly. I04: free org - nano create 201, no compute addon catalogue at
all, pause/restore lifecycle live (wake 162-204 s, data API answers
`HTTP 540 Project paused` while parked).

## experiments/sfp-platforms - key facts (validated 2026-08-24, extended 2026-08-25)

Platform-plan entitlement delta, measured on a `platform`-plan org
against the same modules run on a normal Pro org. Nano IS the default create
tier (224 MB shared_buffers, pausable), not a catalogue variant -- the earlier
I01 "Nano absent" reading measured the upgrade/resize surfaces, not the
create default, and is corrected here. The platform plan is an entitlements
tier decoupled from the "contact us" gates: 18-variant compute catalogue
(`ci_micro`..`ci_48xlarge_high_memory`) but a narrower 10-size self-service
update path. Pausing is ENFORCED (unlike Pro, which answers 400 "Project is not
free-tier"; Team pause not tested). Migrations: NOT
SfP-gated (200 on Pro too). Restore points 400, OAuth bridge 404 (S05 hit undocumented claim/transfer routes, so not a platform finding),
project_cloning declared-but-404.

Extended 2026-08-25 (gate hunt + A/B, see RUNLOG):

- Read replicas: the 400 names its gate (`"minimum size of small"`, same on
  both org classes - the nano default sits below the floor), then a
  completed-physical-backup wait; chain closed on Pro (after `pitr_7`, setup
  204). PITR enable on the platform org is its own entitlement refusal.
- `secret_jwt_template` claims REACH the exchanged token on both org classes
  (`jwt_probe()` returning `auth.jwt()`; role + custom claim as templated).
  The api-keys create response redacts `api_key` without `?reveal=true`;
  PostgREST needs a schema-cache reload before a fresh RPC resolves.
- JIT invite (`POST /database/jit/invite`, S15) is 200 on the platform org
  and 500 on Pro. The grant route is not broken on Pro: see jit-db-access
  (`PUT /jit-access`, `PUT /database/jit` -> 200). Backup schedule 402 `entitlement_required` on BOTH org classes
  (the OpenAPI 402 text says Enterprise plan).
- Disk grow to 8 GB confirmed landed. Disk gp3 IOPS floor blocks a 2->4 GB
  grow. Read-only mode (status + 15 min temporary-disable). Branches: delete
  is the top-level `DELETE /v1/branches/{id}`, not by name.

Full table: `experiments/sfp-platforms/README.md`; per-run record: RUNLOG.md;
artifacts: none committed; the raw runs stayed local under gitignored
`evidence/` and were never published (an earlier version of this line cited
`out/2026-08-25/`, which was never committed).

## experiments/byo-oauth - key facts (validated 2026-08-17/18; O03 re-run 2026-10-26, four runs, Pro org, ap-southeast-1)

The Management API OAuth2 surface (BYO-backend / Path B). O01: bogus
client_id -> `422 Unrecognized client_id` (client validation before
session validation); the lifecycle is gated on `PVLAB_OAUTH_*` from the
manual drill (app registration is dashboard-only; a localhost listener
captures the consent code) - measured: 24 h access tokens, refresh
ROTATES the refresh token, grants are org-scoped to the approved org,
revocation is instant (204, then 404 on the next refresh). A green O01e
burns the grant. O02: project-claim 404s for a normal org's credential
class; jwt-bearer validates params before gating. O03: the project's OWN
OAuth 2.1 IdP is fully headless-automatable (authorize -> GET
authorizations/{id} binds the user -> POST consent approve -> token with
client_secret_basic; PKCE required even for confidential clients) and its
tokens carry `client_id`, usable in RLS (two-client isolation measured).
The OAuth server is not live when the auth config PATCH returns 200:
discovery answered `404 feature_disabled` right after the PATCH in all four
O03 runs of 2026-10-26, and `POST /auth/v1/admin/oauth/clients` answered the
same 404 in the two runs that registered without waiting (that both wait on
Auth applying the PATCH is inferred). The first discovery 200 arrived 4322
and 4313 ms after the PATCH returned (third request, 2 s apart; the second
request still answered 404); cross-project-auth X09 saw 5119-5263 ms on 5 s
polls (second request), which cannot say sooner. The 2026-10-13 O03b
`consent=404` was most likely that registration 404 (inferred: the old code
reported registration, authorize and consent failures in the same
`consentStatus` field, and the 2026-10-13 artifacts cannot separate them).
Since 2026-10-26 O03 records each step's status and polls discovery before
registering. With the wait, O03b passed and O03c scoped as before (visible
1, hidden 1) in 2 of 2 runs; without it O03b failed at registration in 2 of
2. O03c's setup SQL now carries #128's explicit grant, but the default
grants were not revoked, so the runs do not show the grant is needed.

## experiments/rate-limits - key facts (validated 2026-08-17/18)

L01: `x-ratelimit-limit/remaining/reset` on every response; limit 120,
1:1 decrement on a scoped read; a burst trips JSON
`429 ThrottlerException` with `retry-after: 60` and recovers after the
window. L01b: the budget is CUMULATIVE across a user's PATs (each token's
remaining drops on the other's calls) - PAT sharding does not multiply
it. L01b needs `PVLAB_PAT2` in the env. L02 (2026-10-13):
no endpoint x burst shape answered the edge HTML page; all 15 cells (five
read-only GETs x serial, 20 in parallel, 150 at once) broke on the JSON 429
with `retry-after` 59-60, and each endpoint answered 2xx again at the first
read after a 65 s cooldown. `make probe ONLY=L02` (~20 min) exhausts the token's
budget about 15 times; run nothing else with that token meanwhile.

## experiments/usage-metering - key facts (validated 2026-08-17/18)

The per-project cost-attribution stack. M01: ground truth exact
(pg_database_size - TOAST compresses, use random payloads; storage
listing byte-exact), `usage.api-counts` 13/13 at ~61 s lag on 2026-08-18 (the 2026-10-13 re-run read
9 of 13 at its first poll 61 s after the last request; the module stops at the
first non-zero reading, so bucket-filling vs undercount is not separated),
metrics endpoint 300+ families via PAT. M02/M04: credential-proxy gateway
(gatekeeper) scoped keys - 200/278 families for the allowed key, 403
deny-by-default + resource scoping, and EXACT per-key event counting
(7 calls -> 7 events). Gateway live-API corrections: `POST /admin/keys`
requires `upstream_token_id`; proxy events live at
`/admin/supabase/analytics/events` (not `/admin/audit/events`); event
`key_id` is the non-secret `first4...last4` preview. M03: read-only
estimator against the live org (3 projects, $29.43/mo compute, from the
2cf4b01 commit message; no artifact). M05:
control-plane store incl. itself (self-inclusion); in-DB per-tenant
attribution via `pg_column_size` (exact for variable-width columns, an
estimate for fixed-width); PostgREST exposes only
`db-schemas` (default public). M06: idempotent rollup properties
(replay-safe flush, late-event recompute, duplicate-key rejection). M07:
invoice PDF parses to per-ref rows and reconciles against the live org
(91 lines, 32 refs; the largest project billed 592/600 h, 98.7% of the
window); gated on `PVLAB_INVOICE_PDF`.

## Harness - id collisions and the experiment filter (2026-08-18)

Module ids collide across experiments (image-transformations and
instance-sizing both use I01-I04). gen-registry stamps each module with
its experiment dir and planRun honours `--experiment` as a REAL filter -
before 2026-08-18 it was a label only, and `--only I04` ran both twins.
Always pass `--experiment <dir>` in probes.

## Harness - list files through Bun.spawnSync, not Bun.$ (2026-12-04, #373)

`bun test` in harness/ hung forever in some runs when several bun
processes ran at once under CPU load: a `Bun.$` `git ls-files` promise
stayed pending after the child had exited (bun 1.3.14, macOS arm64;
isolated repro 22/81 and 29/64 hung with `Bun.$`, 0/64 with
`Bun.spawnSync` or `Bun.spawn`). A single quiet run never hung, which is
why it looked environmental. List files through `harness/src/git-ls.ts`
(`Bun.spawnSync`) and keep a describe that runs a subprocess synchronous;
`Bun.$ mkdir` and `git rev-parse` did not hang in the same stress and are
still used (settle and registry tests, `src/run.ts`). Upstream report: #376.

## experiments/compute-disk - key facts (validated 2026-08-19; autoscale write surface re-probed 2026-09-23; paid-plan fill D10/D11 2026-10-01; D09 rewritten and re-run 2026-10-23; D13 live IOPS change 2026-11-04)

Self-provisioning (no tofu), Pro/Team/Free orgs, modules D01-D13 (D11 is a
curl replay recorded in the RUNLOG, no test file). D10 is not mapped in
`.pi/probe-compute-disk.sh`; run it directly with `PVLAB_ORG_PRO` set.
Reference: COMPUTE-DISK.md at the repo root; see the experiment's
RUNLOG.md for the per-module details and the probe script's
result-id -> module-id mapping.

- Autoscale config readable-but-empty AND unmodifiable on the public v1 API -
  on both Pro AND Team orgs, GET /config/disk/autoscale answers 200 with
  `growth_percent`/`min_increment_gb`/`max_size_gb` all null, PUT/POST/PATCH
  all 404 (D04/D07). "Unreadable" was the earlier wording and it is wrong: the route exists
  and answers.
- Disk quota enforced as `429 Database disk can only be modified once per
  four hours. Last modified at <UTC>` - contradicts the doc's "4 within
  24h" text; enforcement nondeterministic across runs (D03).
- Free org db starts with 2GB disk, not the documented 1GB; it did not
  autoscale during a fill to 726MB (D05).
- Pro starts on 2 GB as well (D10, 2026-10-01). Autoscale fires at ~90% util:
  2 -> 8 GB first (the baseline, not +50%), then 8 -> 12 GB, and it is not
  bound by the manual four-hour cooldown. Read-only at ~95% measured, with
  automatic return after the grow. A fast burst once the manual quota is
  spent hit `53100` disk full and a 7 min `57P03` outage in one run of two
  (project status `ACTIVE_HEALTHY` throughout); the other got read-only at
  95.1%. The ">1.5x import" rule did not fire as
  written (1.90x accepted). `/config/disk/util` is a five-minute sample. Gate
  D10 on fresh util samples or Postgres's own data+WAL read, never on a
  connection error: run 1 called a dropped connection read-only.
- Grow steps from 2 GB (D11): 4/5 GB `400` on the gp3 IOPS floor (message
  gives max 500/GB or 80,000), 6 GB `201`.
- Free org read-only caught at ~726MB db size, not the documented 500MB
  (D06). SELECT still answers 201 on the management query endpoint. TRUNCATE
  rejected (D06b) - recovery needs DELETE + vacuum or the override GUC.
- Disk IOPS/throughput bump accepted AND applied on Micro via POST
  /config/disk - the dashboard's "LARGE required" text is a UI gate only,
  no API enforcement (D08).
- micro->small resize settled 107s; pg_limits per size (D01): micro 60/10/10,
  small 90/10/10 (connections/wal_senders/rep_slots).
- D09 (rewritten and re-run 2026-10-23, #175; n=1 per op, local vantage,
  Pro, ap-southeast-1): every resize took `rest_read`, `auth_health` (anon
  key) and `realtime_join` down together. Longest `rest_read` outage
  231.465 s Micro -> Small, 223.28 s Small -> Large, 152.466 s Large -> Small,
  254.886 s Small -> Micro; `ACTIVE_HEALTHY` read 218/216/136/245 s after the
  PATCH, about 18 to 35 s BEFORE REST recovered, so a status poll is not a
  recovery signal (`out/2026-10-23/`). Adjacent resize PATCHes are
  rate-limited: 429 `We are still processing addon changes, please try
  again in N minute(s)`; the module now retries after N minutes and starts a phase only
  at an accepted PATCH.
  The 2026-08-19 figures (Micro -> Small 105 s / 1.0 s, Small -> Large
  61 s / 17.0 s, Large -> Small 61 s / 0 s, Small -> Micro 73 s / 0 s, Auth
  0 s) are withdrawn (sample counts and PATCH statuses from console output,
  not committed). The old module closed an outage only on a later success
  in the same phase and stopped sampling at `ACTIVE_HEALTHY`, so outages still
  open were dropped and reappeared, shortened, in the next phase; the two
  61 s ops were refused PATCHes (the module's 60 s status wait), so no Large
  resize ran on 2026-08-19 or 2026-10-13; the Auth probe sent no apikey and
  the endpoint answers `401` without one (2026-10-23). Inferred from the
  aggregates (RUNLOG 2026-10-23, assuming each refused phase opened on a
  failing sample): Micro -> Small REST was at least 26.5 s (2026-08-19) and
  22.063 to 50.313 s (2026-10-13), with the 17.0 s and 15.063 s as its tail;
  without that assumption, at least 9.5 s and 7.0 s. The 2026-08-19 Small -> Micro "0 s" was at least 9.5 s and
  still open when sampling stopped. `lib/outage.ts` attributes an outage to
  the phase it started in; `lib/outage.test.ts` reproduces the 2026-10-13
  case.

- **The autoscale cap cannot be set through the API, and the disk write hides
  that.** No write verb exists on `/config/disk/autoscale` (`PATCH`/`PUT`/
  `POST`/`DELETE` all `404` with the same "Cannot VERB" shape an unknown path
  gives). Worse, `POST /config/disk` ACCEPTS autoscale keys - inside
  `attributes`, at the top level, or as a nested `autoscale` object - answers
  `201`, and discards them: the autoscale GET still reads all-null after a 60 s
  settle. A caller gets a success code and no effect. Re-probed 2026-09-23 on a
  platform-plan org, replicating D04/D07 on Pro and Team.
- **A live gp3 IOPS and throughput raise interrupted no Postgres connection
  (direct 5432, session and transaction pooler) and did not restart
  Postgres** (D13, 2026-11-04, Pro org, ap-northeast-1, created Large, IPv4
  add-on; runs 3 and 4, n = 2, `out/2026-11-04/`). One `POST /config/disk`
  (201, empty body) took a running volume from 3000 to 4000 IOPS and 125 to
  250 MiB/s. Held and fresh connections through direct 5432, Supavisor
  session and Supavisor transaction had no failure in the 3 min after the
  POST, and `pg_postmaster_start_time` did not change. `GET /config/disk`
  read the new values 2.3 s after the POST, and the project read
  `ACTIVE_HEALTHY` at every poll to +25 min. A write load of 2049 MB heap
  plus 1974 MB WAL took 42224-43985 ms before the change and 12672-14919 ms
  in the loads from +180 s (unlogged control 2379-2480 ms); the 0 to 180 s
  window was not probed.
- **A second disk change 1501 s after the first was refused with a 429
  naming four hours, and a size change starts the same refusal** (D13; D03
  above recorded enforcement as nondeterministic). The second change,
  1501.2 s (run 3) and 1501 s (run 4) after the first, answered `429
  Database disk can only be modified once per four hours. Last modified at
  04-11-2026 10:11:05 UTC` (run 3; day-month-year, the accepted POST's time;
  no `Retry-After` among the headers recorded). The three projects created
  Large in ap-northeast-1 on 2026-11-04 started on gp3 8 GB, which allows at
  most 4,000 IOPS; 6,000 needs 12 GB, and in run 2 the size-only grow set
  the `Last modified at` time, so the IOPS POST 949.5 s later was refused.
  Not tested: the Data API path (each D13 project in the Pro org answered
  402 that day, runs 2 to 4 naming `exceed_realtime_connection_count_quota`,
  #275), an IOPS or throughput decrease, io2, other sizes and regions,
  whether the refusal ends at exactly 4 h. `CHECKPOINT` is refused to
  `postgres` (42501). Fresh direct connections over the add-on failed singly,
  three times before any disk change and twice about 20 min after an
  accepted one (#295).

## experiments/rls-policy-cost - key facts (validated 2026-08-19)

One project, no AWS. Planner/RLS-cost matrix over synthetic fixtures; see
experiments/rls-policy-cost/RUNLOG.md and sql/rls-cost.sql.

- `(select auth.uid())` IS access-control-neutral (InitPlan hoist, identical
  row digests); the assumption that it changes policy semantics is wrong, and
  deferring it with an index in place was measured defensible
  (bare 2 calls vs wrapped 1; the per-row evaluation disappeared at the index).
- A table joined INSIDE a policy's EXISTS evaluates its own RLS recursively,
  and the joined policy's wrapped form appears as an InitPlan inside the
  subplan. At demo scale Postgres decorrelates EXISTS to a hashed subplan
  (loops=1); the bare form's auth.helper cost is per subplan-scanned row, the
  wrapped form's is O(1). Plan form is a choice, not a guarantee.
- Grant target beats predicate: `TO public` on a SELECT policy exposes it to
  anon; `TO authenticated` does not. Predicate shape is secondary.
- Client-side filters compose by conjunction against RLS - drift hides rows,
  never reveals them.
- SET ROLE tests need the Supavisor SESSION pooler (port 5432), not the
  transaction pooler (6543); claims GUCs are session-scoped. The Makefile's
  pgurl target picks 5432 for this reason.
- Sequence-based function-call counting in policies: `GRANT SELECT` on the
  sequence is needed if you read `last_value` as a RELATION (`select last_value
  from seq`); the psql hint message names it explicitly.
- First-run trap: decrypted secrets.tfvars carried an UNCOMMENTED placeholder
  `supabase_access_token` on line 1, which made plan/apply fail with
  "Mismatch between input and plan variable value". The root convention
  (comment the placeholder out locally) fixes it; pdf-corpus-graph's Makefile
  comment documents the same trap.
- **Catalogue size (RC, 2026-12-14, local `supabase/postgres:17.6.1.136`, one
  run): 1,200 tables, 7,900 policies and 2,750 functions did not measurably slow
  connection or planning against a 12-table catalogue** (Large read slightly
  higher on every row) (pgbench `-C` connection
  1.181 vs 1.143 ms; first-statement planning median 0.241 vs 0.217 ms). The
  cost is backend memory: each table a connection touches stays cached, about
  33 KB per table here (40.4 MB at 1,200 tables), for the connection's life.
  Generator and driver: `scripts/catalog-gen.ts`, `scripts/catalog-measure.sh`.
  PostgREST schema cache time at this size: #401.

## experiments/rls-wire-claims - key facts (validated 2026-08-20)

One project per module, self-provisioning (no tofu), Pro org; C03 also deploys
a throwaway probe Worker + two Hyperdrive configs via wrangler (account from
`wrangler whoami` or CLOUDFLARE_ACCOUNT_ID). Validates the lexicanum
`reference/rls-without-supabase-auth` pattern. Probe:
`.pi/probe-rls-wire-claims.sh C01[,C02,C03]`.

- The pattern works: as a custom non-owner role, `set_config(
  'request.jwt.claims', ..., true)` over the wire drives per-user RLS on the
  session pooler (5432), the transaction pooler (6543), and through
  Hyperdrive's tx and multi-statement forms.
- **Managed Supabase silently no-ops `GRANT USAGE ON SCHEMA auth`** for a
  custom role (has_schema_privilege stays false; `auth.uid()` errors
  `permission denied for schema auth`). `GRANT EXECUTE ON FUNCTION auth.uid()`
  alone is not enough. Working shape: a SECURITY DEFINER wrapper owned by
  postgres (`public.claims_uid() -> auth.uid()`), granted EXECUTE to the
  custom role, policy reads `owner = public.claims_uid()`.
- GoTrue-issued JWT claims work over the wire with no PostgREST (C02);
  tampered-sub control confirms the GUC is unprivileged - the database
  enforces whatever the GUC says, so the connection credential is the
  security boundary.
- Session pooler (5432) RESETs GUCs on return (bare SET did not leak, 5
  tries). **Transaction pooler (6543) DOES leak a bare SET across
  invocations** - opposite of 5432; claims belong in a transaction, never a
  bare SET.
- Hyperdrive did NOT replay a claims-GUC query across users in this probe
  (identical SQL + param, claims A warmed n=1, claims B got 0) - the doc's
  cache-blindness worst case was not reproduced; the split-binding rule
  stays as the documented control regardless.
- Operational: Hyperdrive's create-time check hit ENOTFOUND tenant/user and
  passed on retry with the same host and username, for `claims_user` created
  seconds earlier (the local warm-up connected as `postgres.<ref>`, so it did
  not test that role). Read it as a new role or project not yet known to the
  shared pooler, not a wrong string; a persistent error is host or username.
  Retry the create for about a minute. Probe worker needs `nodejs_compat` for postgres.js. The Management
  query endpoint wraps multi-statement SQL in one transaction, so fixture
  DDL that creates a function and a policy referencing it must run in
  separate calls (function first).
- **C04 (2026-12-14, one run, Pro-org Micro, PG 17.12): per-transaction
  claims did not cross clients on Supavisor transaction mode.** 40 clients x
  40 iterations of `begin; set_config('request.jwt.claims', ..., true); read;
  commit` over 16 shared backends: 0 of 1600 reads returned another tenant's
  rows and 0 of 1600 unclaimed reads right after saw a claim. Without BEGIN
  the claim ends with its own statement (next read 0 rows, fails closed); in
  one simple-query string it holds; `set_config(..., false)` leaked to 3 of
  38 other clients' reads, on the setter's backend. `postgres` cannot `drop
  owned by` a role it created (42501): drop the objects, then the role.

## Pending / gated work

Open work lives on the task board (project work-supabase-lab); this section keeps the how-to. O01c/d/e, L01b, M02, M04 and M07 last ran green on 2026-08-18 (byo-oauth and rate-limits RUNLOGs, bf1faec, 2cf4b01).

- O01c/d/e (byo-oauth re-run, consent drill). Inputs `PVLAB_OAUTH_CLIENT_ID/SECRET/REFRESH_TOKEN` in `.pi/oauth-drill.env` (gitignored); a green O01e burns the grant - re-consent to re-run. Consent steps: experiments/byo-oauth/RUNLOG.md.
- L01b (rate-limits, second user). Input `PVLAB_PAT2` in the same file.
- M02/M04 (Gatekeeper re-runs). Inputs `GATEKEEPER_URL` + `GATEKEEPER_ADMIN_KEY` (sourced from ~/cf-stuff/workers/gatekeeper/.env by the probes).
- M07 (invoice PDF). Input `PVLAB_INVOICE_PDF=<path>`.
- compute-disk D10 on the platform-plan org. Needs the platform org's slug and token; the 2 GB Nano volume makes the fill cheap (~40 min).
- `.pi/sweep-all.sh` runs every acceptance probe in a burst-safe order.

## experiments/auth-rate-limits - key facts (AR01-AR04 2026-09-08; AR05/AR06 2026-10-26, one self-provisioned Pro-org project, ap-southeast-1, Small then Large then 2XL)

GoTrue's per-IP limits on the managed `/auth/v1/*` endpoints. AR05/AR06
measured from one Mac in Singapore (one egress IPv4, `/auth/v1/health` p50
18 to 20 ms in the AR05 `rtt` rows, 2026-10-26). RUNLOG.md has every row;
AR05/AR06 artifacts in `out/2026-10-26/` (reference AR06 run
`run-2026-10-26T00-26-19-212Z`).

- **Defaults on a fresh project** (AR06d, 2026-10-26):
  `rate_limit_token_refresh` 150, `rate_limit_otp` 30, `rate_limit_verify`
  30, `rate_limit_web3` 30, `rate_limit_anonymous_users` 30,
  `rate_limit_email_sent` 2, `rate_limit_sms_sent` 30, Sb-Forwarded-For off.
  `rate_limit_token_refresh` and `rate_limit_otp` are per 5 minutes: at
  `rate_limit_token_refresh` 60 a drained bucket refilled 6 tokens in 30 s
  (AR06a, n=4), and `rate_limit_otp` 30 gave 1 PUT pass 10 s after a drain
  (AR06b.2). `rate_limit_email_sent` 2 is per hour (AR01b, 2026-09-08),
  anonymous is per hour (docs); the `rate_limit_sms_sent` unit was not
  measured. The 2026-09-08 "150 vs 1800/hour discrepancy" was the same rate
  in two units.
- **Password and refresh grants share one bucket** (AR06a, 2 trials per
  order): draining with either grant to its first 429 (request 31) made the
  other grant 429 at once. ID-token and PKCE grants were not sent (the
  docs and the GoTrue source put them on the same limiter; `web3` has its own).
- **The burst is 30 at every limit tried (150, 10000, 100000); the limit
  only sets the refill** (AR06c, `rate_limit_token_refresh` 10000 = 33.3/s):
  open-loop grants at 25/s and 33/s for 90 s drew no 429; at 45/s the first
  429 came at 2.49 s and at 60/s at 1.10 s (fixed-bucket prediction 2.56 s
  and 1.12 s), and both passed 3029, which is 30 + 33.33/s x 89.98 s (first
  to last send). 300 concurrent grants at a full bucket passed 30 at 150
  (twice), 37 to 68 at 10000 (four bursts), 130 and 160 at 100000. So one IP
  gets about limit/300 grants per second sustained plus a one-off 30
  (derived from these rows). A spike from one NAT address larger than 30
  plus the refill over its arrival window gets 429s; raising the limit
  raises the refill and leaves the 30 unchanged. Spreading the requests out
  or Sb-Forwarded-For (AR02) are the other levers.
- **`GET /auth/v1/user` drew no 429 in 160 GETs** (AR06b, 0 x 429, n=1, and
  it did not draw on the token bucket). `PUT /auth/v1/user` is, on its own
  bucket (separate from email sign-up's), at `rate_limit_otp`'s rate:
  raising `rate_limit_otp` to 3000 raised its refill (41 vs 1 passes 10 s
  after a drain). The docs' "Sign-ups and sign-ins" row lists `/user`; read
  it as `PUT /user`, one bucket per endpoint; the rate is measured for PUT
  only. n=1.
- **Password grants per second rise with the CPU available to Auth** (AR05,
  valid grants, closed loop to c=128, limiter at 1,000,000): Small 18.9/s,
  Large 28/s, 2XL 113.7/s at saturation, no 5xx or 429. Small and Large both
  report 2 vCPUs, so the count alone does not set the rate (about 90 vs 61
  ms of Auth CPU per grant). At saturation the Auth process used 1.7 / 1.72
  / 6.89 cores of 2 / 2 / 8 with node CPU 89 to 91 %. Reading the two series
  together (inference): Auth runs on the database instance and its CPU is
  the ceiling (about 61 ms of Auth process CPU per grant on Large and 2XL,
  bcrypt included; bcrypt cost 10 read by hand from the metrics payload, not
  in the artifact). Auth's DB pool is 10 on every size and queued only once
  CPU was saturated (2XL c=16: 111/s, 21 waits). One sweep per size.
- **Auth slows when Postgres burns the CPU** (AR05 placement, Small and 2XL,
  n=1 each): with 2 x vCPU `generate_series` sessions started (4 of 4 seen
  active on Small, 13 of 16 on 2XL, 10 s in), valid-grant p50 rose 112 ->
  275 ms (Small) and 83 -> 174 ms (2XL), c=16 throughput fell 18.9 -> 6.6
  and 112 -> 54 grants/s, while `/auth/v1/health` and a no-account grant
  (lookup only) stayed within 2 ms at p50. Reading (inference): heavy SQL
  and sign-in storms compete for the same cores.
- Harness: AR05/AR06 self-provision (`make run-self`, `PVLAB_AR_REF` to
  reuse across invocations, `make clean DELETE=1` by prefix `pvlab-ar-`);
  the tofu state for AR01-AR04 is empty. `make publish-evidence` needs
  `ONLY=` set to the module ids: the Makefile's default ONLY is AR01-AR03
  and, for an AR05/AR06 run, exits 2 ("matched no result id ... nothing
  written"). The metrics endpoint exposes
  GoTrue's own series (`process_cpu_seconds_total{service_type="gotrue"}`,
  `db_sql_connection_wait_total`, `http_status_codes_total` per route and
  code, the last read by hand from the metrics payload, not in the
  artifact); they refresh with the payload, rarely (data-api-capacity DC05).
- Not measured: ID-token/PKCE grants, the edge's notion of client IP,
  `/recover` `/resend` `/magiclink` `/otp` buckets, whether an unrelated
  auth PATCH resets buckets, Medium/XL/4XL, repeats of the sweeps, and the
  source of the 503s the burner RPCs got (AR05 placement).

## experiments/auth-refresh-race - key facts (validated 2026-08-19)

- The defect, reproduced: gotrue-dart 2.21.0 (supabase_flutter 2.14.0 pins it)
  destroys the CURRENT, still-valid session when GoTrue rejects a stale
  refresh token with refresh_token_already_used - _removeSession() +
  signedOut event. Fixed in gotrue 2.22.0 / supabase_flutter 2.15.0
  (PR 1351): the rejection is absorbed and the existing session returned.
- GoTrue reuse semantics (v2.195.0 source + live probes): direct-parent
  reuse of a revoked token is tolerated without any time limit; older
  generation reuse rejects only past refresh_token_reuse_interval;
  concurrent same-token refreshes dedupe to one network call even pre-fix.
- Hosted platform quirk: PATCH of security_refresh_token_reuse_interval is
  accepted and reads back, but the running auth service kept the ~10s
  default (measured 2s tolerated / 15s rejected). Config does not propagate.
- Still-signed-out playbook (on >= 2.15.0): expired-session + stale token =
  deliberate sign-out (repro scenario T1, jwt_expiry=30s locally);
  cross-isolate refresh (dedup is per AuthClient instance, no
  BroadcastChannel off-web); app-side signOut-on-401; tracker residual
  #1372 retryable-fetch recovery and #1687 WASM session deser; recoverSession
  via custom LocalStorage resurrecting old tokens.
- Differential harness: dart/ holds the repro; make repro / repro-local
  (REUSE_WINDOW_SEC default 12) prints VERDICT=defect-reproduced vs fixed;
  both hosted and local environments verified. Dart SDK at ~/sdk/dart-sdk.

## experiments/residency-facts - key facts (validated 2026-08-20, Zurich project; R05 re-run 2026-11-17: R05a pass, R05b info, R05c fail, as on 2026-08-20; Seoul re-run 2026-12-07, ap-northeast-2, Pro org, Micro, R03-R12)

- The region catalogue IS machine-readable:
  `GET /v1/projects/available-regions?organization_slug=<slug>` ->
  `{ recommendations, all: { smartGroup[3], specific[17] } }`; bare call 400.
  `recommendations` is the platform's per-org capacity pick. A smart-group
  code in the `region` field of POST /v1/projects is a 400
  ("Need to use one of available regions"); `region_selection` is the only
  place a group is accepted (I02's other half).
- REST and Storage front Cloudflare from any vantage (PoP = caller-nearest,
  SIN from Singapore against a eu-central-2 project). Edge Functions execute
  user-nearest by default (x-sb-edge-region: ap-southeast-1 from Singapore);
  `x-region` pins to the region named in the header (R04: the project region;
  R08/R10: five other regions).
- Storage CDN, measured (the fundamentals doc-reading did NOT survive):
  signed URLs cache per token (repeat HITs, fresh token MISSes - but two
  sign calls in the same second with the same expiresIn return the SAME url,
  vary expiresIn). Private buckets do NOT give per-user misses: a second
  user's first read HITs. And a cached private object is served to a user
  the policy has since been tightened to deny (200/HIT; a never-authorized
  user correctly gets 400/DYNAMIC) - on a hit, the CDN does not re-evaluate
  the policy. The object carried `Cache-Control: no-cache` and was cached
  anyway. Reproduced 3 consecutive runs on 2026-08-20 and 1 run on 2026-11-17.
- realtime.messages is daily-partitioned but LAZILY: a fresh project has the
  table with zero partitions, SQL realtime.send() warns "no partition of
  relation messages found for row" and drops the message; one websocket
  subscribe makes the Realtime service create 5 daily partitions (+/-2 days)
  under supabase_realtime_messages_publication. 3-day retention not
  observable on a fresh project.
- Log drains have NO published-API surface: zero drain-config operations
  across the whole published OpenAPI document (F05's enumeration method).
  Dashboard-only on the stable contract.
- Seoul (ap-northeast-2, 2026-12-07, runs 1-2 agree; RUNLOG "2026-12-07"): REST, Storage, Auth, Realtime
  ping and the direct storage host enter via PoP SIN from Singapore and ICN from a
  function pinned `x-region: ap-northeast-2` (trace colo ICN, loc KR; `SB_REGION`
  ap-northeast-2). Unpinned from Singapore the function runs in ap-southeast-1, as on
  Zurich. The Seoul-side vantage is an Edge Function, not a Korean ISP caller.
- No REST, Auth, Storage or Realtime response header names the region (35 header
  names, 7 responses); only function responses carry `x-sb-edge-region`. What does:
  the S3 endpoint (HeadBucket `x-amz-bucket-region`, GetBucketLocation
  LocationConstraint; a wrong-region SigV4 scope is accepted with the same answer) and
  DNS for the database and pooler hosts (AWS ap-northeast-2, CNAME `elb.ap-northeast-2`);
  the API and direct storage hosts are Cloudflare-only. The Seoul project's pooler is
  aws-1; aws-0 answers `(ENOTFOUND) tenant/user not found`.
- Storage CDN is per PoP (R11: SIN and ICN each MISS then HIT; a second vantage in
  SIN shares SIN's entry). R05c is NOT deterministic on Seoul: failed 3 of 7 (Zurich 4
  of 4). R12 (5 runs x 25 denied reads): constant within a run and PoP; SIN flipped
  between runs (HIT x10 once, DYNAMIC x10 four times), ICN served the revoked reader
  200/HIT 10 of 10 in all 5 runs. Cause of the SIN flip not isolated.
- Realtime for a Seoul project (R10, inference from latency, not a node address):
  broadcast ack from functions pinned to ap-southeast-1, ap-south-1, eu-central-1 and
  us-east-1 is at the edge floor (4-8 ms); from ap-northeast-2 and ap-northeast-1 it is
  71-74 ms, matching the 67-69 ms round trip to ap-southeast-1 (calibration: DynamoDB
  /ping from the same functions). Seoul and Tokyo callers reach a Realtime node about
  Singapore's distance away; no node in Seoul was reached from either vantage. Hong Kong
  and Jakarta uncalibrated.
- Supabase CLI 3.5.0: `functions deploy` from a non-terminal needs `--yes` (R04 was
  failing without it); `--project-ref` is deprecated for `--remote=`.
- `getKeys` in residency-facts/lib.ts can return the sb_ keys; the S3 session-token
  form needs the legacy anon/service_role JWTs (`harness/src/platform.ts fetchKeys`).
- Makefile note: the PAT is NOT in secrets.tfvars (placeholder by design);
  it comes from SUPABASE_ACCESS_TOKEN in the operator's env.

## experiments/iap-lockdown - key facts (validated 2026-08-28, Phase A + partial B)

- No managed HTTP-tier lever makes any surface network-private; each is a
  per-service tighten. The only surfaces reachable with NO key are a public
  storage object and a `verify_jwt=false` Edge Function.
- L02: `db_schema:""` wedges PostgREST to 503 PGRST002 in ~4s;
  Auth/Storage/Realtime/EF are UNAFFECTED - "Data API off" is PostgREST-only.
  Dropping `graphql_public` -> GraphQL 406 PGRST106 while REST stays 200.
  `max_rows` caps a read (exfil brake, not a gate).
- L03: `private_only` is enforced at CHANNEL JOIN, not the WS upgrade - the
  anon handshake still succeeds (101). L07: `verify_jwt` is a KEY-POSSESSION
  check (the anon project key passes) - an IAP-as-proxy must revoke keys.
- L05: disabling legacy keys 401s the anon JWT in ~45s, but new publishable-key
  generation is INDEPENDENT and the control plane re-mints at will - "revoked"
  is a posture the PAT reopens.
- L08 grant/RLS write holes: `REVOKE SELECT` is undone by the next
  `CREATE TABLE` (pg_default_acl rot); `ALTER DEFAULT PRIVILEGES FOR ROLE
  postgres` is the durable fix, but `supabase_admin`'s default ACL is NOT
  alterable by postgres (42501). A plain VIEW over an RLS table leaks all rows
  unless `security_invoker=true`. UPDATE policy gates ROWS not COLUMNS;
  PERMISSIVE policies OR together (a second permissive policy bleeds onto anon).
- L09: the documented `db_pre_request` mechanism did NOT fire on the hosted
  PostgREST path within 121s (role-GUC + NOTIFY reload did not activate the
  hook) - the self-hosted IP filter is not activatable via SQL on hosted.
  Whole-spec enum: 7 network/security ops, none a Data-API IP allowlist.
- L10/L10E: third-party auth AS the IAP - `jwks_url` and `oidc_issuer_url`
  resolve, inline `custom_jwks` never does; RLS keyed on the issuer `iss` claim
  admits a token minted by a self-hosted ES256 issuer (JWKS served from an Edge
  Function) and denies anon (L10E); GoTrue tokens are denied against the
  Cloudflare Access issuer (L10).
- Cloudflare pieces are OpenTofu (provider v4, gated on `enable_cloudflare`);
  real CF ids live in gitignored `cloudflare.auto.tfvars`.

## experiments/security-lockdown - key facts (validated 2026-08-28; S13-S15 2026-08-31; S16-S21 2026-09-03; S23 2026-10-23; S24 2026-11-12; S25-S27 2026-11-17; S28-S30 2026-11-18)

- S01: the Management API security advisor catches every seeded exposure
  (rls_disabled_in_public, rls_enabled_no_policy, security_definer_view,
  security_definer_function, function_search_path_mutable) - run it first for
  any "are we locked down?" question.
- S02 + S10: network restrictions gate the DB/pooler socket ONLY. A restrictive
  CIDR leaves the REST HTTP tier answering unchanged (401 -> 401) while the
  pooler refuses the excluded IP (Supavisor `FATAL EADDRNOTALLOWED`). Proves
  restrictions do NOT cover REST/Auth/Storage, without borrowing privatelink-aws
  for the socket half.
- S03: auth hardening is settable via the API (password_min_length, HIBP
  leaked-password [OFF by default], MFA verify).
- S04/S05: the honest Data API answer. Managed Data API off (503 PGRST002); a
  self-hosted PostgREST (v16.2) on the SAME Postgres via the session pooler
  serves the data; its db-pre-request x-forwarded-for filter rejects a spoofed
  IP (403 PT403) - the exact mechanism L09 measured does NOT fire on hosted,
  working here because you own the config. nginx `limit_req` (rate 2r/s) turns a
  15-request burst into 2x200 + 13x429; only works fronting a CLOSED origin.
  Gotchas: the pre-request function must persist for the container's life; nginx
  `limit_req` returns 503 unless `limit_req_status 429` is set.
- S06: run PostgREST as an authenticator-style role (NOSUPERUSER, NOBYPASSRLS,
  member of anon/authenticated), NOT `postgres` (a superuser bypasses RLS and
  every grant, silently defeating an RLS lockdown).
- S07/S08/S09: `supabase_vault` stores ciphertext, not a plaintext column;
  `pg_net` (`net.http_get`) is an outbound-HTTP egress/SSRF surface most
  lockdown plans omit - the project owner cannot restrict EXECUTE on `net`
  (its PUBLIC grants belong to `supabase_admin`; correction 2026-10-22), so keep
  LOGIN roles that must not make outbound HTTP off the project, or leave pg_net
  disabled; pgaudit is available; `GET /database/backups` on a fresh project
  shows `pitr_enabled=false`, `walg_enabled=true` (PITR is a paid add-on, off by
  default).
- S13: column-level grants close the column a row UPDATE policy leaves open. A
  permissive UPDATE policy + a table-level UPDATE grant lets anon overwrite a
  sensitive column (`204`); after `REVOKE UPDATE ON t` + `GRANT UPDATE (safe
  cols)` the same write returns `401` carrying SQLSTATE `42501` (PostgREST maps
  the column denial to 401 for anon, not 403), and the granted column still
  writes. RLS gates rows, the grant gates columns - a `WITH CHECK` never
  constrains which columns move.
- S14: the Auth levers a customer switches ON, the half S03/S11 (what leaks)
  omitted. All present on micro and off by default: `hook_before_user_created_*`
  (before-user-created hook), `security_captcha_*` (provider defaults hcaptcha),
  and the seven `rate_limit_*` fields. A rate limit PATCHes down and back
  (settable). Hook/CAPTCHA enforcement not driven (needs a live endpoint + real
  provider secret).
- S15: Storage and Realtime never traverse PostgREST, so a db-pre-request cannot
  gate them. With the Data API wedged off (`503 PGRST002` on a table path),
  `/storage/v1` still answers (`200`) and `/realtime/v1` still answers - both are
  their own services against the same Postgres. The storage schema is owned by
  `supabase_admin` (not the project owner), so the Move 1 public-schema REVOKE
  does not govern it; Storage authz is RLS on `storage.objects`. Probe note:
  "REST off" reads as `503` on a TABLE path only; `/rest/v1/` root answers `401`
  at the gateway with no schema route.

- S16: on the MANAGED PostgREST `request.headers` reaches SQL with
  `cf-connecting-ip`, `cf-ew-via`, `cf-ipcountry`, `x-forwarded-for`,
  `x-forwarded-proto`; the hosted edge APPENDS its address after a
  client-supplied x-forwarded-for (client value first), so a check must read
  `cf-connecting-ip`, never the first XFF element. `pgrst.db_pre_request` on
  the authenticator role persists but fires neither after `NOTIFY pgrst,
  'reload config'` (61s) nor after `POST /projects/{ref}/restart` (182s after
  REST returned; the restart took REST down for 303s and the first health poll
  after it already said ACTIVE_HEALTHY - not readiness). L09 stands, now with the restart path
  measured too.
- S18: the audit trail a customer credential reaches is the logs endpoint.
  `edge_logs` carries every REST/Storage request with a client-address
  header field (`cf_connecting_ip` or `x_real_ip`; the probe checks either) in 15-18s; `auth_logs`
  carries a failed login as a request line (path, status, `error_code`,
  `remote_addr`, no email) and a successful one as an `auth_event` with
  `actor_username`. `GET /auth/v1/admin/audit` returned 0 entries throughout.
  No Log Drains path exists in the /v1 spec (Dashboard-only). Blocking: 10
  failed psql auths through the pooler banned this machine at the DB socket;
  `POST network-bans/retrieve` (201) lists it, `DELETE network-bans` (200)
  lifts it, and it is the only ban lever - nothing bans an IP at the HTTP tier.
- S17: FORCE ROW LEVEL SECURITY binds an owner only if the owner cannot bypass
  RLS. On the platform `postgres` (the query endpoint's role and default table
  owner), `service_role` and `supabase_admin` are BYPASSRLS; a postgres-owned
  table with RLS on and no policy reads every row before AND after FORCE, a
  table owned by a NOBYPASSRLS lab role reads 0 after. `ALTER ROLE service_role
  NOBYPASSRLS` -> `42501: "service_role" is a reserved role, only superusers can
  modify it`. The backend gets RLS by ROLE CHOICE: a NOBYPASSRLS role granted to
  `authenticator`, reached through the Data API with an HS256 JWT (`role` claim)
  minted under the secret `GET /projects/{ref}/postgrest` returns - 0 rows with
  no policy, the policy's rows with one.
- S19 (enforcement, not settability): HIBP fires at SIGNUP (`422
  weak_password`; S11: not on `PUT /auth/v1/user`). `rate_limit_anonymous_users
  = 3` -> exactly 3 x 200 then 429 `over_request_rate_limit`, no burst above the
  value. CAPTCHA gates signup AND password login (`400 captcha_failed`) and can
  be proven with Turnstile's documented test secrets (always-fail
  `2x0000000000000000000000000000000AA`, always-pass `1x...AA`, dummy token
  `XXXX.DUMMY.TOKEN.XXXX`) - no provider account needed. A before-user-created
  hook as a Postgres function (`pg-functions://postgres/<schema>/<fn>`) rejects
  with its own message (`400`, `error_code` is `unknown`); GoTrue answers a
  generic 400 for a few seconds after the PATCH while it reloads, so a probe
  must wait for the hook's text, not any 400. `mailer_autoconfirm=true` lets a
  signup probe run without spending the 2/hour shared-SMTP budget.
- S20: on your own PostgREST the db-pre-request filter judges whatever
  x-forwarded-for reaches it. Direct to the container the client's header is
  what SQL sees (client-controlled); through an nginx edge that sets
  `X-Forwarded-For $remote_addr` SQL sees the edge's peer address and the
  client value is gone. The filter is an allowlist only when PostgREST is
  reachable from nowhere but the edge - a deployment property.
- S21 (no-RLS, service_role-from-the-backend shape): `REVOKE ... FROM anon,
  authenticated` on tables/sequences/functions/schema closes tables (`401`/`403`
  with `42501`) but leaves every RPC callable - functions carry EXECUTE for
  PUBLIC (`proacl {=X/postgres,...}`) and schema public keeps USAGE for PUBLIC.
  `REVOKE EXECUTE ... FROM public` closes them. A per-schema `ALTER DEFAULT
  PRIVILEGES ... IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM public` does
  NOT stop a new function reopening (per-schema entries add to the global
  default); only the GLOBAL form (no IN SCHEMA) does. Exposed schema PATCHed to
  `api` only: service_role loses `public` too (`404 PGRST205`) - project-wide;
  the first exposed schema is the default profile.
- Logs endpoint: `/analytics/endpoints/logs` (the shared `logsQuery` helper),
  ClickHouse dialect, `where source = '<name>'`, nested fields as
  `log_attributes['request.path']`. `logs.all` is 410 since 2026-09-23 (still
  listed in the published OpenAPI document on 2026-10-10). The 2026-09-03
  `Backend error! Retry your query.` on the stream endpoint and S18's
  "logs.all first" order are history; S18 was ported on 2026-10-10 and passed
  5 of 5 on its second run (the first run's S18b did not find its row in
  264 s, cause not established, edge-resilience RUNLOG 2026-10-10).
- On Linux the `pvlab` binary cannot be rebuilt while a probe runs (macOS runs
  from source), and a probe killed by a caller timeout skips its `finally`.
  security-lockdown has no `probe-bg` target: run long modules (`make probe`,
  `make probe-sNN`) in a background shell, never under a 10-minute foreground
  timeout.
- S23 (2026-10-23, 2 runs, fresh Pro Micro each, self-provisioned via
  `make probe-s23`): restrict-all (TEST-NET CIDRs, pooler refusing the
  orchestrator with `EADDRNOTALLOWED`) changes nothing for work Postgres starts
  itself. A 2 s pg_cron job wrote 60 rows in the 120 s enforced window in both
  runs (longest gap 2.1 s; run 2 `cron.job_run_details` all `succeeded`);
  `cron.host=localhost`, `cron.use_background_workers=off`. Database webhooks
  (`supabase_functions.http_request`) and direct `net.http_post` reached both
  the project's own Edge Function and an external Cloudflare Worker with 200
  and the nonce echoed (enforced: hooks 13 of 13 per receiver, direct 12 of 12,
  except one Worker hook in run 2 with `Failed sending data to the peer`, an
  error also seen once with no restriction). A Data API insert under
  restrict-all fires its webhooks. Restrictions are inbound only; pg_net
  egress stays open. Enable webhooks via `POST
  /database/webhooks/enable` (201). Evidence `out/2026-10-23/`.
- S24 per-service login roles (2026-11-12, three runs, one fresh Pro Micro
  each, ap-southeast-1, PostgreSQL 17.11, `make probe-s24`): two `login
  password ... noinherit` roles with USAGE on their own schema only kept least
  privilege on direct 5432, Supavisor session 5432, Supavisor transaction 6543
  and the dedicated pooler 6543 (run 3, 8 of 8 role x path rows): own table
  read and write, `42501` on the other role's schema, an ungranted `public`
  table, `auth.users`, `storage.objects`, DDL in its own schema and `public`,
  `set role` to the project's default admin role and `create role`; an RLS
  policy `owner = current_user` returned 1 of 3 rows. After `alter role ...
  password` through the Management API query route, the Supavisor session
  pooler refused the old password 1.7-3.7 s before it accepted the new one in
  all three runs; transaction, dedicated and direct showed no gap. The
  dashboard Read-only role `supabase_read_only_user` has `rolbypassrls` and
  `pg_read_all_data`. Runs 1-2 direct and dedicated rows are a vantage fault
  (Bun `dns.lookup` on macOS misses the AAAA-only db host; run 3 resolves AAAA
  itself). Evidence `out/2026-11-12/`.
- S25-S27 (2026-11-17, two runs per module, one fresh project per run in the
  Pro org, ap-southeast-1, PostgreSQL 17.12, `make probe-s25|s26|s27`;
  RUNLOG run 9). A client-supplied `cf-ipcountry: ZZ` did not reach SQL (200;
  the value seen equalled the no-header call's); the edge refuses a client
  `cf-connecting-ip` instead (S22a 403); only `ZZ` tried, VPN/Tor accuracy
  untested. PGRST202 hints named a near-miss function (`Perhaps you meant to
  call the function public.<name>`) after the S21 recipe, after revoking USAGE
  on `public` from anon and authenticated (anon kept it through PUBLIC's
  `=U`), and after revoking it from PUBLIC too (`has_schema_privilege` false;
  the exact call then answered `42501 permission denied for schema public`).
  The S21 recipe removed PUBLIC's EXECUTE from a custom access token hook
  created with default grants (`proacl` before `{=X/postgres,...}`, after
  `{postgres=X/postgres,service_role=X/postgres}`); the next password sign-in
  (one per run) answered `500 unexpected_failure: Error running hook URI`
  until `grant execute ... to supabase_auth_admin`. A pg_cron job with
  `cron.job` username `postgres`, calling a `postgres`-owned function, kept
  writing (10 rows per 20 s before and after). Storage policies see
  `request.headers` with `cf-connecting-ip`: a `storage.objects` allowlist on
  it gave 200 on a match and 400 `NoSuchKey` on `203.0.113.9`. An `alg` "none"
  token: 401 PGRST301 on the Data API (legacy anon and publishable apikey), 403
  `bad_jwt` on `/auth/v1/user`. Anonymous sign-ins carry `role`
  `authenticated` and `is_anonymous` true: `to authenticated using (true)` gave
  them 3 of 3 rows, a restrictive `is_anonymous is not true` policy 0 (a
  password user 3). `sb_secret_` in `apikey` with a Safari User-Agent: 401
  `Forbidden use of secret API key in browser` on the Data API and Auth admin;
  with a `curl` UA 200, with or without `Origin: https://app.example.com`; the
  secret key as `Authorization: Bearer` with no `apikey` 401 `No API key found
  in request`. Realtime accepted a socket upgrade and answered a heartbeat
  under `Origin: https://attacker.example` (channel join not tried). As
  `postgres` (not superuser; CREATEROLE, CREATEDB, BYPASSRLS): a role it
  creates gives it ADMIN without SET or INHERIT (grantor `supabase_admin`), so
  `set role` is 42501 until it self-grants WITH SET; a plain `revoke admin
  option` returns ok but clears only the self-grant's admin, and the
  `supabase_admin` row keeps it. It can create LOGIN, CREATEDB, CREATEROLE,
  BYPASSRLS and REPLICATION roles and grant `pg_read_all_data` and
  `pg_signal_backend`, not `pg_write_all_data` (42501 reserved); a BYPASSRLS +
  `pg_read_all_data` login read 2 of 2 rows of a forced-RLS table with no
  policy and could not insert; after a password change the new password
  connected at 0.1 s and the old failed with 28P01 at 0.6 s on the session
  pooler (both runs). `create database` works; `cron.alter_job(username :=)`
  and `cron.schedule_in_database` for another role need a superuser (XX000).
  Of four named roles queried, all exist on a fresh project, including
  `supabase_etl_admin` (login, replication, bypassrls). Evidence
  `out/2026-11-17/`.
- S28-S29 (2026-11-18, two runs each, fresh Pro-org project per run,
  PostgreSQL 17.12; RUNLOG run 10). TOTP enrol: SHA1, 6 digits, 30 s, 160-bit
  secret; the same code verified a second challenge in the same step (200).
  An access-token hook's claim changes at refresh: after the role table
  changed, the held token still read 3 of 3 rows, the refreshed one 0; tokens
  carry `exp - iat` 3600 s. After admin DELETE or `ban_duration`, the held access token
  still read the Data API (200, 3 rows) while `/auth/v1/user` answered 403
  (`user_not_found` / `user_banned`) and the refresh 400. Deleting a user who
  owns a Storage object answered 200 and left `owner` and `owner_id` set on
  the object. Soft delete keeps the row (`deleted_at` set, email changed,
  password cleared); the old password 400s and the email can be reused (200).
  As `postgres`: `create or replace auth.uid()` 42501 (schema auth),
  `vacuum auth.users` returned no error (vacuumed or skipped not checked),
  `alter table auth.users set (...)` and `create index` on it 42501 `must be
  owner of table users` (owner `supabase_auth_admin`), a batched delete of 3
  users ok. A Data API upsert (`resolution=merge-duplicates`) onto an owned
  row needs an UPDATE policy: with UPDATE granted and INSERT + SELECT
  policies only it gave 403 `42501 ... (USING expression)`, adding an UPDATE
  policy gave 200. Evidence `out/2026-11-18/`.
- S30 (2026-11-18, four runs, fresh Pro-org project each, PostgreSQL 17.12;
  RUNLOG run 11): the plain local `pg_dump` 18.7 of a schema keeps `ENABLE`
  (written `ALTER TABLE`) and `FORCE ROW LEVEL SECURITY` (written `ALTER
  TABLE ONLY`), the policy and the function; the form was recorded in runs
  3-4. A LOGIN CREATEDB role made by `postgres`, holding an application role
  WITH ADMIN OPTION, created a database and `pg_restore --no-owner` loaded
  the custom-format dump into it (exit 0): the table came back with RLS
  enabled and forced, 1 policy, owned by the restore role, and all 9 source
  rows (counted with FORCE off, runs 3-4). That role could grant and revoke
  the application role; `grant pg_read_all_data` answered 42501.

## experiments/edge-function-limits - key facts (validated 2026-09-02, micro, Pro org; EF09, EF13, EF14 2026-10-23 on a Pro and a Free project)

One project, no AWS. Separates the ceilings that get reported as one "Edge
Functions limit". Docs figures pinned in `lib/docs.ts` with the read date; the
RUNLOG has the module table and per-row evidence.

- UPDATE 2026-12-24 (Team-plan org, Micro, n = 1): EF09 cut at ~396 s on
  fresh workers (unchanged); EF13 CPU 1950 ok / 2000 546 and memory 240 ok /
  248-256 546 (unchanged). EF12b is intermittent: one CPU-exhausting request
  among 12 concurrent lights took 9, 8, 1 and 0 lights down with 546 in four
  runs that day (2026-09-08: 0 on every tier). Do not quote "a heavy request
  only kills itself"; it sometimes takes co-tenant lights with it (#444).

- **Functions per project is an entitlement** (`function.max_count`): free
  100 / pro 1000 / team 2000 on the lab orgs, matching the docs. A cap of
  exactly 1000 identifies Pro. `function.size_limit_mb` is 20 on EVERY plan -
  size is not a plan lever.
- **Function size is set by where bundling happens**, and the genuine
  rejection is `413 request entity too large` on BOTH paths: API/`--use-api`
  refuse 8 MB, CLI local (Docker) bundling lands 8 MB in ~32 s and refuses
  24 MB with the same 413 body on the "create function" call. A 413 alone does
  not say which ceiling; reproduce serially before ruling the flaky parallel
  413 in or out.
- **Secrets: four limits, all bite at the documented boundary** (400 with a
  zod-style message; the 101st says `You can only store 100 secrets per project
  at maximum.`). The value ceiling counts CHARACTERS (24,576 three-byte chars
  = 73,728 bytes accepted). `GET /secrets` lists seven platform `SUPABASE_*`
  entries once any function exists; they do not count toward the 100.
- **Silent loss reproduces on a fresh project with no 429 on any deploy
  response**: 24 API deploys 8-wide -> 24x 201, 10 present; 8 concurrent CLI
  processes x 3 functions each -> 8x exit 0, 9/24 functions present, no 429
  text in any process output. Whether the follow-up GET/DELETE calls were
  throttled is not recorded (the helpers retry through 429 silently). Not a
  read-lag artifact (cleanup listing minutes later agreed). Same-slug
  concurrent deploys answer **409** (3 of 6), versions stay monotonic - 409 is
  the same-slug signature, distinct from 429.
- **Restrictions**: HTML->text/plain is GET-only (POST keeps text/html). Port
  25 hangs (timeout), **587 was reachable** on two runs (TCP connect), 465
  open. Worker undefined; node:vm import `NotCapable`. Static files via the
  API deploy: **201 and the asset is missing at runtime** (deploy says success,
  function 500s); via CLI local bundling with `static_files` they work - paths
  are relative to `supabase/` (`./functions/<name>/...`), and a wrong glob
  ships a 654 B bundle silently. `npm:sharp` bundles (201) and 500s at run time.
- **Runtime ceilings**: a 3 s CPU loop and a 400 MB allocation both answer
  `546 WORKER_RESOURCE_LIMIT` with identical bodies (500 ms and 64 MB pass) -
  indistinguishable from the response. To the edge (EF13, 2026-10-23, n = 3
  per rung, Pro and Free alike): a busy loop of 1950 ms answered, 2000 ms
  got 546 (docs 2 s; the loop's ms do not include any CPU the runtime may
  count for booting the isolate, not measured); 240 MiB
  allocated answered, 248 MiB got 546 on 3/3 except ArrayBuffer on Free (2/3
  answered, heap 7 + external 251 = 258 MiB on those two; whether the
  runtime samples memory or counts more than heap plus external was not
  probed), docs 256MB (MB or MiB not stated). One
  refusal of 18 on Free answered 503. Idle: edge-resilience W13. **Active
  wall clock (EF09)**: a stream ticking every 5 s was cut after its tick at
  395 s on Pro (2026-09-02 n = 1; 2026-10-23 395/396/395 s) and 145 s on Free
  (2026-10-23, 3/3), docs 400 s / 150 s, seen by the client as a truncated
  body, not an HTTP error. Every request ran on its own fresh isolate, so the
  docs' per-worker sharing case is still not run.
- **Log limits bite exactly (EF08)**: a 12,019-char line stored as 10,000
  chars + ` ....[truncated]`; 150 events in one invocation -> the first 100
  kept. Neither fails the invocation. Read back via the logs endpoint with
  `source = 'function_logs'` - and that endpoint answered `Backend error!
  Retry your query.` to all four queries tried with neither
  `iso_timestamp_start` nor `iso_timestamp_end` (2026-09-02), the erfi.dev
  logs-endpoint guide's own SQL example among them.
- **The recursive cap did not bite (EF10, 2026-09-02, docs then ~5000/min;
  the docs changed 2026-09-23, see EF14)**: ~110,600 nested calls/min for a
  minute at concurrency 100; 27 refusals (13 outer, 14
  inner) across 59,562 chains / ~119,000 nested calls answered
  `429 RATE_LIMIT_EXCEEDED "Too many requests. Re-try the request in 1
  seconds."`, nothing else refused.
- **Nested-call budget (EF14, 2026-10-23, Pro and Free, docs since
  2026-09-23: 30 per trace per 60 s)**: the 31st function-to-function
  `fetch()` from one invocation throws `RateLimitError: Rate limit exceeded
  for trace <id>. Retry after <n>ms.` (n 56,020 to 59,996) inside the caller (no HTTP
  status), sequential or parallel, 18/18 fans of 40. A new invocation gets a
  fresh 30; two concurrent invocations got 25 + 25; calls 31-36 after a 62 s
  pause went through. Self-calling chains (one function, plain `fetch()`) did
  NOT share a budget: depth 40 (40 hop calls) and depth 5 with 10 leaf calls
  per hop (65 calls in one chain) completed without refusal; the docs'
  A->B->C example across three distinct functions was not run. Two invocations with
  the same client `traceparent` got 20 + 20; the budget's trace is not the
  W3C trace id. Measured shape: 30 outbound calls per calling invocation per
  60 s (per invocation vs per isolate not separated).
- **Races repeated (EF11)**: delete-during-deploy x10 -> 8 healthy, 2 absent,
  every redeploy 201/200, 0 corrupted (the 2 absent slugs each had a delete in
  flight, so 201-then-absent is not counted as the third signature); same-slug
  4-wide x5 -> 201:9 | 409:11, version read once per round and monotonic (one
  bump per round even where two of four answered 201), healthy. Still "no
  signature at this scale"; absence is not proven.
- Harness rules here: a deploy is never "done" on status/exit code -
  `lib/ef.ts` `landed()` reads GET afterwards and size acceptances are proven by
  invoking. Big sources are random base64 (a repeated character measures the
  compressor). `lib/triage.ts` is the triage order (error string, parallelism,
  landing) as a pure function, unit tested on the verbatim strings above.
  Entitlements are a FLAT list keyed by feature (canonical shape in the
  platform-facts section above); platform-facts F01 was rewritten to it the
  same day.
- CLI 2.116.0 has a hidden `--use-docker` flag in addition to `--use-api`
  (they select opposite bundling paths; pass one), deploys without a
  `config.toml` given `--project-ref` + `--workdir`, and bundles locally by
  default when Docker is present.
- CLI 2.121.0 (EF04 re-run 2026-10-19): `--use-docker` still absent from
  `--help`; with Docker up it lands 8 MB like the default; with Docker
  unreachable it prints `WARNING: Docker is not running` and falls back to
  the API path, 413 at 8 MB, same as the default (supabase/cli#7214 reports
  the same for `--use-api=false`, not `--use-docker`). The
  flag does not fail closed; at 2 MB (EF04i) the fallback deploy exits 0
  and lands, with only the stderr warning.
- Run the destructive battery detached; a killed run leaves functions deployed.

## experiments/self-hosted-auth - key facts (validated 2026-09-02, micro, Pro org, GoTrue v2.196.0)

One project plus one local container: a GoTrue you run yourself
(`supabase/gotrue:v2.196.0`, matching the managed version) pointed at the
managed project's Postgres through the session pooler. Can it stand in for
managed Auth? Yes, with two dependencies the platform controls: the legacy
HS256 signing key must stay `previously_used` (revoking it kills every
self-hosted token), and the oct JWK must carry no kid or the managed PostgREST
refuses the tokens. RUNLOG has the per-row record and the three-project
history.

- **Role**: `supabase_auth_admin` is reserved on the platform (`42501 ... is a
  reserved role, only superusers can modify it` / `role memberships are
  reserved`), so the self-hosted GoTrue connects as `postgres`: USAGE on auth,
  INSERT on users/refresh_tokens/sessions, no CREATE on the schema, no INSERT
  on `auth.schema_migrations`. The connection URL MUST carry
  `?search_path=auth` - `postgres` defaults to `"$user", public, extensions`,
  the migrator then creates an empty `public.schema_migrations`, decides
  nothing is applied, and dies on `00_init_auth_schema` with `permission
  denied for schema auth`. With the search_path it reports `migrations applied
  successfully count=0` (77 platform rows cover all 70 image files).
- **Trust is real and mutual**: a self-hosted admin-created user shows in the
  managed admin list; a self-hosted HS256 token (signed with the project's
  legacy `jwt_secret`, iss mirrored) is accepted by managed `/auth/v1/user`
  (200) and PostgREST (200, authenticated-only row) because the HS256 key is
  `previously_used`. Refresh tokens redeem across sides both ways (one
  `auth.refresh_tokens`). The managed ES256 token is refused by the
  self-hosted side (`403 bad_jwt`) until `GOTRUE_JWT_KEYS` carries the
  platform's ES256 public JWK as verify-only - then 200 (`make gotrue-up
  JWKS=1`).
- **The kid rule**: in JWKS mode the self-hosted GoTrue stamps its signing
  key's kid into the header, and the managed PostgREST answers `401 PGRST301`
  to a self-hosted HS256 token carrying ANY kid - arbitrary or the platform's
  own HS256 key id - while the managed GoTrue verifies the same token. The oct
  JWK must carry no kid. Two managed verifiers, two rules.
- **What the platform can take away**: `PATCH signing-keys/{id} {status:
  revoked}` on the HS256 signing key -> the self-hosted token is refused by
  managed `/user` (`403 bad_jwt`) within 3 to 6 s across three projects and
  PostgREST (`401 PGRST301`) at 4 s (timed on project 3 only, the
  uncontaminated run), AND
  the legacy `anon` (PostgREST 401) and `service_role` (admin 403) API keys
  die with it while `sb_publishable_` / `sb_secret_` keep working. The
  self-hosted signer lives exactly as long as that signing key stays
  `previously_used`. SH05's cleanup falls back to SQL for that reason.
- **Own key removes the dependency (SH06)**: `make gotrue-up OWNKEY=1` signs
  with a generated ES256 key; the public half is published from an Edge
  Function on the project and registered as third-party auth (`jwks_url`); a
  token signed with that key was accepted by PostgREST 4 s after registration
  and STILL read 200 from PostgREST after the legacy HS256 key was revoked
  (with the legacy anon apikey and with `sb_publishable_`). Managed
  `/auth/v1/user` refuses third-party tokens (`403 bad_jwt`). The anon JWT
  under the revoked key still passes as apikey with an ES256 bearer and no
  cache window explains it (SH07, 2026-10-23, n=3): 200 at every mark from 10
  to 600 s and after a project restart (661 to 672 s). The managed gateway
  refused (`Invalid API key`) a JWT with the issued claims re-signed under a
  random secret and, before and after the revoke (n=2), one signed with the
  project's own legacy secret with `iat` + 1, so it accepts only the issued
  key: a valid signature is not enough (V) and the issued claims with another
  signature are refused (F). Whether it compares the whole string or checks
  the claims and the signature was not separated.
  PostgREST refuses the same anon key as a bearer (`401 PGRST301`) from 10 s.
- Storage and Realtime verify a third-party token themselves on managed
  (third-party-auth TPA05/TPA06, 2026-10-23); not re-run on this self-hosted
  stack.
- Not settled: pooler behaviour under load, an image ahead of the
  platform (no public tag newer than v2.196.0 on 2026-09-02), making the
  managed Auth endpoint unreachable (no lever).
- Ops: four throwaway projects in one day; SH05 and SH06 each revoke the
  HS256 key (irreversible) - run each alone on a fresh project and destroy
  after. `make gotrue-up` / `gotrue-up JWKS=1` / `gotrue-up OWNKEY=1` /
  `gotrue-down` / `probe IDS=...` (`BUILD=0 RUNNER="bun .../run.ts"` to run
  from source while another battery holds the binary) / `destroy`.

## experiments/third-party-auth - key facts (TPA01-TPA04 2026-09-08 Pro and Free; TPA05-TPA06 2026-10-23, one Micro project, Pro org, ap-southeast-1, n = 2; TPA07 2026-10-23 n = 3; TPA08 2026-10-23 and 2026-10-26, rotation phases n = 4, re-register n = 5)

An in-process ES256 key is the external issuer; its JWKS is served from an
Edge Function on the project and registered with `POST
/config/auth/third-party-auth {jwks_url}`. RUNLOG has every row verbatim.

- PostgREST trusts the issuer's token; managed `/auth/v1/user` refuses it
  (`403`); RLS reads its `sub` and custom claims (TPA01-TPA02). GoTrue and its
  migrations stay on the project (TPA03). Not plan-gated (Free and Pro).
- **Storage verifies the token itself** (TPA05): on a private bucket with
  storage.objects policies keyed on a `tenant` claim, the right-tenant token
  downloaded, listed, uploaded and created a signed URL; a token from the
  same issuer with another `tenant` got `400` NoSuchKey on download and sign,
  `200 []` on list, and `400` "new row violates row-level security policy"
  on upload; one with no `tenant` and the anon key as bearer (download only)
  got the same NoSuchKey. A forged signature (registered kid, other key) got
  `400 {"statusCode":"403",...,"message":"signature verification failed"}`,
  and an unregistered kid and an expired token were refused too. The body
  shape shows Storage answered, so the gateway passed those tokens through
  (read from the response shape, not probed at the gateway). A signed URL, once created,
  serves the object with no token (HS512, Storage's own key).
- **Realtime verifies the token at join** (TPA06): private `tenant:acme`
  joined for the matching claim and was refused (`Unauthorized: You do not
  have permissions to read from this Channel topic`) for another tenant, no
  claim, or no access_token; forged -> `JwtSignatureError`, unknown kid ->
  `JwtSignerError`, expired -> `InvalidJWTToken: Token has expired ...`.
  An INSERT policy on a `can_write` claim decided client Broadcast (ack ok vs
  `{"error":"unauthorized"}`). Postgres Changes under RLS on the claim
  delivered 3 of 3 own-tenant rows and 0 of 3 other-tenant rows per token.
- **Expiry on an open channel**: Realtime sent `system` "Token has expired 0
  seconds ago" and `phx_close` at the token's exp; an `access_token` push with
  a fresh token about 10 s after mint kept the channel receiving 15 s past
  exp; a forged `access_token` push closed it at once (`:signature_error`).
- Both services accepted a new issuer on the first probe after PostgREST's
  first `200` (5 s after registration, polled every 5 s, both runs).
- Not run: Presence, TUS/S3 uploads, `iss` mismatch, a token without `role`,
  `sb_publishable_` as apikey on these paths, the project-A-Auth-as-issuer
  shape (cross-project-auth).
- Ops: TPA05/TPA06 need only `PVLAB_REF` and a PAT (they fetch keys
  themselves); `lib/rtws.ts` is a raw-protocol Realtime socket that keeps
  every frame verbatim.
- **Ed25519 issuers work end to end** (TPA07, n = 3): a `jwks_url` JWKS
  with one `kty: OKP, crv: Ed25519, alg: EdDSA` key registers (`201`,
  resolved_jwks holds it). PostgREST, Storage and Realtime accept its EdDSA
  token on the first probe, and refuse forged and unknown-kid EdDSA tokens
  with the messages they give for ES256. An ES256 issuer and the legacy anon
  JWT kept working after it. GoTrue `/auth/v1/user` answers `403`, "signing
  method EdDSA is invalid".
- **Rotation does not follow the JWKS URL** (TPA08, n = 4 at about 600 s
  per phase): with the issuer serving {k1, k2}, then {k2}, every side kept
  accepting k1 and refusing k2 for the whole of each phase, and
  resolved_jwks stayed {k1}.
- **Delete and re-register picks up the new set, but not on every side**
  (TPA08, 2026-10-23 smoke plus four re-registers on 2026-10-26, polled 902
  to 905 s): resolved_jwks then held k2 only. Realtime switched within 8 s
  every time. PostgREST switched within 7 s after 30 s and 61 s phases, but
  after 600 s phases (3 of 3) it refused k1 from 6 s and k2 for the whole
  poll, so it accepted no token from that issuer for 15 minutes. Storage
  kept accepting k1 for the whole poll in all 5 (the smoke polled 180 s)
  and accepted k2 in 2 of 5.
  Whether the wait before the re-register or chance decides PostgREST's
  outcome is not separated. Each integration register or delete was
  followed by a Realtime close code 1012 on the open socket (times matched
  by schedule, not logged per call).
- Ops: TPA07/TPA08 use `lib/sides.ts` (one table, one private object, one
  realtime.messages policy, a Realtime socket that reopens and logs why).
  TPA08 runs about 25 to 35 min per round (17 min with 60 s phases); `TPA08_ROUNDS`,
  `TPA08_PHASE_MS` and `TPA08_REREG_MS` shorten it.

## experiments/identity-transfer - key facts (IT01 2026-09-07 managed micro; ITL1-ITL3 2026-09-11 local rig; IT01-IT03 2026-10-23 managed micro x3)

- Question: a person returns from an OAuth provider with a NEW subject (the
  Apple Developer team-transfer shape - Apple's `sub` and private relay email
  are team-scoped). Apple is not mintable, so IT01 drives the project's
  Keycloak slot: `external_keycloak_url` is a per-project issuer URL (Azure,
  GitLab and WorkOS have URL settings too); the Auth server appends
  `/protocol/openid-connect/{auth,token,userinfo}`, checks no issuer, and reads
  sub/email/email_verified from userinfo. `worker/issuer.ts` is a stateless
  Cloudflare Worker: the test appends `persona=<base64url JSON>` to the
  authorize URL the Auth server redirected to; the persona rides back as the
  code, the access token, and the userinfo body. The sign-in is the browser
  flow with `redirect: "manual"` on all three hops; the user id is the token's
  `sub`. `site_url` is set to a localhost callback for the run and restored.
- Measured: identity = (provider, subject) with `provider_id` equal to
  `identity_data.sub`; a new subject with the same VERIFIED email links as a
  second identity on the same user; a different email is a new user (the
  relay-address case); `update auth.identities set provider_id = new,
  identity_data = identity_data || {"sub": new}` makes the new subject, even
  with a new email, land on the old user with one identity row and the old
  subject a stranger - `identity_data.email` takes the new address while
  `auth.users.email` and the token's email claim keep the old one; an
  unverified email is refused with `provider_email_needs_verification` but the
  server still writes an identity row AND a user row with `auth.users.email`
  NULL - sweep cleanup by identity subject, not by user email (the first run
  left that row). Config settle: false on the first `/auth/v1/settings` read,
  true on the second, 3-5 s from the PATCH at a 3 s poll interval. See
  experiments/identity-transfer/RUNLOG.md.
- Apple-specific and source-read only: the Apple parser copies `transfer_sub`
  and `is_private_email` into the provider claims' custom-claims map; Apple's
  `/auth/usermigrationinfo` exchange (sending team mints `transfer_sub` per
  user with `target=<recipient team id>`, receiving team exchanges it for the
  new `sub` and relay email, within 60 days of accepting the transfer) is the
  other half. Apple's public docs carry the pre-transfer steps IT01 cannot see,
  none of them verified here: the migration call needs an access token from
  `POST /auth/token` with `grant_type=client_credentials&scope=user.migration`
  and carries `client_id` and `client_secret` as well as `sub`/`target`;
  grouped Sign in with Apple apps must be ungrouped before the transfer; the
  Services ID transfers with the primary App ID; past 60 days both teams'
  endpoints go dead and the app has to be transferred back and forward again
  (TN3159, "Migrating Sign in with Apple users for an app transfer"). The
  "Authenticating users with Sign in with Apple" page also states that the
  identity token carries the user's email address "on all subsequent API
  responses" while name is returned only on the first - relevant because the
  email fallback in `DetermineAccountLinking` is what relinks a real-address
  Apple user after a transfer. Treat that as Apple's documented claim rather
  than a measured one: no run here has watched a real Apple token sequence.
- ITL1-ITL3 (2026-09-11, green, local rig, NOT the managed platform): a
  throwaway `supabase/auth:v2.197.0` in Docker (`local/compose.yml`, `make
  local-up` / `local-probe` / `local-down`), same issuer worker served over
  HTTP by Bun and sharing the auth container's network namespace, because the
  hook validator accepts `http` only for localhost, 127.0.0.1, ::1 and
  host.docker.internal. Chosen vantage: linking.go, api/hooks.go and
  provider/{keycloak,oidc}.go are byte-identical between v2.197.0 and master
  as of that date, and these three questions are about that code. Measured:
  the identity lookup reads the `provider_id` COLUMN, not `identity_data.sub`
  (ITL1b rewrote only the column, left the JSON copy stale, and the new
  subject still landed on the old user - IT01d rewrote both and could not
  separate them); one sign-in after the remap rewrites `raw_user_meta_data`
  sub/provider_id/email AND `identity_data` sub/email to the new values, while
  `auth.users.email` and the token's email claim keep the old address (ITL1c),
  so hand-patching the metadata is wasted work and skipping `auth.users.email`
  leaves the project mailing a dead relay; a `transfer_sub`-shaped claim is
  stored on both rows, is read by nothing (ITL2b hands it the old identity's
  exact subject and still gets a new user), and does not survive one sign-in
  that omits it (ITL2c); the Before User Created hook is armed by the
  CreateAccount decision ALONE (ITL3b/ITL3c carry a claim ITL3d proves it
  refuses, down the LinkAccount and AccountExists paths, and get sessions),
  its payload carries `user.user_metadata.custom_claims.transfer_sub` and
  `user.email`, and a refusal leaves 0 `auth.users` rows behind - unlike
  IT01e's unverified-email refusal. The managed hook config surface
  (`hook_before_user_created_enabled` / `_uri` / `_secrets`) was driven on a
  managed Micro project by security-lockdown S19d (2026-09-03): a
  Postgres-function hook rejected a blocked domain with its own 400 text,
  active 5 s after the PATCH. Whether the hook arms on CreateAccount only on
  managed was unprobed until IT03 (2026-10-23, next bullet).
- IT01-IT03 (2026-10-23, managed micro, ap-southeast-1, Pro org, three fresh
  projects, one battery each; `out/2026-10-23/`, run 1 16 pass 2 fail, runs 2
  and 3 18 pass): the refactored IT01 reproduced every 2026-09-07 measurement
  in 3 of 3 runs (`pvlab --diff`: 34 unchanged), and its new IT01d keys show
  `raw_user_meta_data` sub/provider_id/email moving to the new values at the
  sign-in after the remap, as ITL1c did locally. IT02 matched ITL2a-c in 3 of
  3 runs (claim stored on both rows, a `transfer_sub` naming the old subject
  still gives a new user, one sign-in without it removes both copies). IT03,
  an https HTTP hook at the issuer worker: armed on CreateAccount alone
  (LinkAccount and AccountExists sign-ins got sessions while it refused every
  stranger, 3 of 3), payload carries `user.user_metadata.custom_claims
  .transfer_sub`, refusal is `error=access_denied` with an empty
  `error_code`; a hook change took effect within 4-5 s in both directions
  (second sign-in after the PATCH, 3 s pause between attempts). Turn the hook
  off with `hook_before_user_created_enabled: false` ALONE (adding
  `hook_before_user_created_uri: ""` got HTTP 400, run 1, 2 of 2 calls), then
  read the flag back. Run 1's IT03d/IT03z failures were module bugs (that 400
  and a stranger numbering that re-signed an existing user), fixed before runs
  2 and 3; the artifacts' lab commit 38a0f9c predates that fix.

## experiments/audit-integrity - key facts (validated 2026-09-08, Micros on Pro + Team orgs - a fresh Team Micro again for Run 7 and Run 8; entitlements and members read on Free + Pro + Team)

- Question: the tenant of a managed project is also its administrator, so
  "is the audit trail tamper-proof" reduces to which side of the tenant
  boundary each copy of an event lives on. Two fresh Micros, one per plan
  (Run 7, including A10c and A13, and Run 8 each used another fresh Team Micro),
  because the DB-side facts turned out plan-independent and the retention and
  export surfaces are entitlements. `make probe ORG=team` repoints the battery.
- `auth.audit_log_entries` is owned by `supabase_auth_admin` with ACL
  `{supabase_auth_admin=arwdDxtm, dashboard_user=arwdDxtm, postgres=ar*wdDxtm}`.
  4 of 10 roles can delete; `supabase_read_only_user` is select-only;
  `service_role`, `anon` and `authenticated` hold NOTHING, not even select (an
  older session note claiming service_role can tamper here is wrong for PG17).
  PK only, no FK, no triggers, so no cascade and no sequence gap to detect a
  deletion by. As `postgres`: insert of a backdated forged entry, in-place
  UPDATE of `ip_address` and action, DELETE and TRUNCATE all accepted.
- **The in-database copy is OFF by default and the API cannot switch it on.**
  `GET config/auth` returns `audit_log_disable_postgres=true` (present in the
  response, absent from the spec); PATCHing the OPPOSITE value answers 200 and
  changes nothing. Dashboard-only. This confirms the lexicanum MFA/impersonation
  guide's 2026-07-24 measurement on a fresh project in another region. Any
  module that needs a populated table reads `auditCopyEnabled()` and skips with
  a reason - patching a value to itself, and scoring `0 before, 0 after` as a
  pass, were both bugs in the first pass.
- **Erasure is unlogged by default; the positive control is what makes that
  claim safe.** Defaults are `log_statement=ddl`, `log_connections=off`,
  `log_min_duration_statement=-1`, no pgaudit. A nonce-carrying DDL statement was
  first seen in `postgres_logs` 32 s after it was fired, while a bare DELETE and
  TRUNCATE with their own nonces were still absent at the end of a 192 s search
  at a 30 s poll interval. The 189 s / 191 s figures the first write-up
  published as the control's lag were the search loop's EXIT time:
  `findMarkers` ran to its timeout because the two missing nonces never arrive.
  It records per-marker first-seen times now, which is what produced the 32 s. `PUT config/database/postgres {log_statement}` -> 400
  `Unrecognized key`; the GET answered 0 keys on both fresh projects, and
  "returns only overrides that have been set" is the inference that fits, not a
  tested rule.
  pgaudit SESSION mode catches DELETE and TRUNCATE, both first seen 32 s later;
  OBJECT mode catches the DELETE at 33 s and produces NO line for the TRUNCATE
  across a 193 s window even with `truncate` granted to the auditor role. So
  object mode alone leaves the fastest erasure path unlogged - the write-up
  claimed both modes caught both until the 06:35 UTC pass measured it. Neither
  mode needs a restart (`alter role postgres set pgaudit.log` applies to new
  sessions). `log_connections` DOES take through the API (PUT 200, GET echoes
  true, a later session reports `on`), though no connection line was seen in
  the 97 s after.
- **The stream is the copy the tenant cannot reach.** With the copy OFF: 3
  users + 3 logins -> 6 rows in `auth_audit_logs` 2 s after the writes, 0 in
  the table. With it ON (Dashboard, Run 4): 6 in each, stream at 33 s, then a
  DELETE took the table **6 -> 0** and left the stream at **6**. That count
  pair over one window is the tamper check, and it needs nothing from the
  tenant's own logging. A forged table row never appears in the stream (126-127
  s searches, two runs). `GET /auth/v1/admin/audit` is a window onto the TABLE:
  0 entries with the copy off, and with it on the tagged entries went **2 -> 0**
  when the table rows were deleted. DELETE/POST on it are 405.
- **A hash-chained mirror catches an interior deletion, and by construction an
  edit to a row's hashed contents; it does not catch truncation.** No module
  edited a mirror row, so the edit half is arithmetic and not a measurement. A trigger on `auth.audit_log_entries` fires for GoTrue's own
  insert (SECURITY DEFINER capture, 4-row mirror, chain clean). Deleting the
  TAIL (`seq 4` of 4) leaves the verifier silent; deleting an interior row
  (`seq 2` of 3) breaks it at `seq 3`; rehashing every row silences it again and
  moves only the head hash (`5d462b0c1893` -> `2eb685578caa`). The A09c row in
  the 06:10 UTC pass was WRONG - a 2-row mirror made "the second row" the tail,
  so it measured truncation while claiming an interior cut. The module now makes
  two users and reports the two shapes separately (06:15 UTC pass).
- **Attribution is by path, never by person.** Every tenant path arrives as
  `postgres`; only `application_name` differs (`mgmt-api` vs
  `supabase/dashboard-query-editor`, confirmed both in the Dashboard and in
  `postgres_logs`). The platform appends `-- source:` / `-- user: pat:<id>` /
  `-- date:` to statements it runs. `postgres` CANNOT `set role dashboard_user`
  or `supabase_read_only_user` (`permission denied to set role`), so the
  Dashboard connects as those roles directly.
- **Retention and export are per-plan entitlements** (`GET
  /organizations/{slug}/entitlements`, 64 each): `security.audit_logs_days`
  free 0/no-access, pro 0/no-access, team 62; `log.retention_days` 1 / 7 / 28;
  `backup.retention_days` 0 / 7 / 14; `audit_log_drains` false/false/true;
  `log_drains` false/true/true. A Pro project has NO platform audit log; its
  whole auth audit trail is a 7-day stream and its only preservation lever is a
  project log drain. The platform audit log has no API surface at all - 0 of
  115 `/v1` paths mention audit - so it cannot be exported OR rewritten.
- **`POST /projects/{ref}/cli/login-role {read_only}` is the practical
  control**: 201 with role + password + `ttl 300`, and BOTH variants
  (`cli_login_supabase_read_only_user` and `cli_login_postgres`) are refused on
  the audit table with `permission denied for schema auth` when connected
  through the session pooler. A JIT credential is strictly weaker against the
  audit trail than the project database password. Revocation is measured with
  the credential itself (06:35 UTC pass): the same role and password answered
  before `DELETE /cli/login-role` (200) and got `FATAL: (EAUTHQUERY) user not
  found in the database` after. The earlier version probed with a deliberately
  WRONG password, which cannot distinguish a revoked role from a live one. A
  freshly minted credential is also not immediately usable: one connect failed
  seconds after minting while later probes on the same role authenticated.
- **The organization audit log records control-plane calls and project
  lifecycle; SQL execution is absent from it.** Dashboard-only read (no `/v1`
  path exists), Team-plan org: it carries actor + organization role + method +
  description + status + target project + timestamp, INCLUDING reads (`GET Get
  project api keys`) and lifecycle (`Create a project`, `Deletes the given
  project`). A13 settles it with a control that IS audited - a `PATCH
  config/auth` fired 0.2 s before a `database/query` DELETE: control recorded
  at 06:56:47, neither the API SQL nor a Dashboard SQL Editor statement
  recorded, both proven to have executed via `postgres_logs`. The audit-log
  column is an operator read the module stores verbatim
  (`PVLAB_AUDIT_OBSERVED`), because nothing in the harness can assert it. The
  first control choice
  for this comparison (`GET /functions`) was itself unaudited and proved
  nothing; the battery's own PUT/PATCH/POST/DELETE served as the control.
- **Run 8, 2026-12-09 (A14-A16, Team org, n = 2 / 1 / 2 passes)**:
  `SET pgaudit.log = 'none'` by `postgres` leaves no AUDIT line (a control
  SET in the same request was logged at 32 s; the SET-none and a DELETE after
  it were absent across 186 s, twice). A non-privileged role is refused
  (`42501 permission denied to set parameter`), and that ERROR row carries the
  statement in `parsed.query`, not in `event_message` - search both. A REVOKE
  on `net.*` from PUBLIC as `postgres` answers 201 and removes nothing (PUBLIC
  execute stays, grantor `supabase_admin`); a plain role still called out.
  The org audit log records database password resets, network-restriction
  applies, auth-config PATCHes and v2 log-drain create/update/delete with
  actor (token type, token hash, IP, user id, email) and route template;
  `metadata` holds query parameters only, so no before/after values (nonces
  set as values appeared nowhere). The v2 log-drain POST now works on the
  Team org (it was 403 on 2026-10-10, OB04c).
- The Dashboard UI labels the switch in the POSITIVE form ("Write audit logs to
  the database"), where the vendor docs describe the negative ("Disable
  writing auth audit logs to project database"). Anyone following the doc text
  looks for the opposite switch.
- Pending: a restore-and-diff recovery of deleted rows. NOT an omission - a
  decision: A10c prices PITR at \$100/month (7 days), \$200 (14), \$400 (28),
  and applying it does not create a restore point until a base backup lands, so
  the probe is a monthly charge plus an indeterminate wait. Also pending: a
  Read-Only member exercised end to end (none exists in any of the three orgs).
  See experiments/audit-integrity/RUNLOG.md.

## experiments/s2z-wake - key facts (2026-09-09 to 2026-09-23 free-plan hibernation ladder and auto-pause; Z01 2026-10-13, free-plan org, ap-southeast-1)

Whether a Management API call wakes a parked project and so restarts billable
compute. Enumerated from the published OpenAPI document rather than by guessing
path names (the F05 method note in platform-facts): 169 operations on
2026-09-09, and `harness/scripts/gen-surface.ts` reconciles coverage against the
document on every run, printing uncovered operations by name.

- **No Management API GET wakes a manually paused project** (Z01, 2026-10-13,
  one run, free-plan nano). All 52 parameter-free project GETs left the project
  `INACTIVE`; 16 answered a different status code from the awake pass. Pause
  `200`, `INACTIVE` in 62 s via `PAUSING`, data plane `540` while parked;
  restore `200`, healthy in 181 s via `COMING_UP`, `RESTORING`. The write
  surface (Z02) first ran 2026-10-26 and gave no wake matrix: its pause was
  refused both runs (`400` while the project was restarting, then `500` on a
  minutes-old project; s2z-wake RUNLOG). `POST /pause` and `POST /restore`
  are declared exclusions - they change state by definition.
- **Four endpoints answer `200` with an empty body when parked** after
  answering `200` with content while awake (Z01, 2026-10-13): `/api-keys`
  (1524 B to 2 B), `/advisors/performance` (590 B to 12 B), `/advisors/security`
  (618 B to 12 B, the first run whose seed table carried an anon grant and so a
  security finding) and `/config/database/pooler` (568 B to 2 B). A status-code
  check cannot tell "nothing to report" from "could not look", so a fleet-wide
  advisor sweep scores every parked tenant clean. Z01 seeds a real advisor
  finding before its awake pass so the check has something to lose, and
  compares the awake and parked passes on the same project rather than
  thresholding a size.
- **Auto-pause tears the public DNS record down** (2026-09-23): two free-plan
  nano projects auto-paused within 13 days and read NXDOMAIN on two independent
  resolvers, `db.<ref>` gone too, while a healthy sibling resolved. The control
  project carries that result - nothing touched it after its create call. So
  there is no hostname for traffic to arrive at on an auto-paused project.
- **Z03/Z04 (the auto-pause fan-out, one project per wake candidate) are built
  and have never fired.** Both read one org; under the 2-active-project cap per
  free org the fleet has to shrink or be spread across orgs.
- **Scale-to-zero/hibernation was never reachable** on any account available.
  Four ladder rungs to 2 hours of idleness on a free-plan nano project showed
  no wake-sized first sample (none over 3 s; a consistent 0.45-0.76 s
  first-request penalty against 0.05-0.08 s follow-ups, not scaling with idle
  length) and no `project_hibernating`; the subject
  then auto-paused instead. Sub-second spikes around 0.65 s occur on a project
  known to be warm, so the wake threshold is over 3 s on a rung's first sample,
  not "elevated over the 0.04-0.11 s baseline".


## experiments/github-branching - key facts (validated 2026-09-23 and 2026-09-29, micro x2, Pro org)

- UPDATE 2026-12-15: branches now inherit parent config and deployed functions, secrets never copied (changelog 2026-10-15, not re-measured); GB04 below may be stale. Re-run as GB08. Source: docs/research/raw/2026-12-15-changelog-stocktake/stocktake.md.

Two projects connected to ONE repository, workdirs `apps/a` and `apps/b`,
Automatic branching on. The GitHub connection is dashboard-only (no provider
resource); `GET /v2/organizations/{slug}/integrations/github/connections`
reads it back, including `supabase_changes_only`. Details: RUNLOG.md.

- **With "Supabase changes only" off, the working directory does not scope
  preview creation; with it on, a project previews only pull requests changing
  its own `<workdir>/supabase/`.** Off: both projects previewed all five pull
  request shapes, a root README change included (GB01 run 1). On:
  `apps/a/README.md` did not trigger A (GB01 run 2); tested with migrations
  only.
- **Every connected project posts `Supabase Preview` check-runs to every pull
  request head commit read.** Same name, same app; one check suite on the
  setting-off commits (RUNLOG snapshot). A project that branches
  posted 5 or 6 (1 `skipped`, 1 `success` or `failure`, 3 or 4 left
  `in_progress`: at 600 s in GB01 run 2 and GB02, at the 01:59:12 snapshot in
  GB01 run 1, at 480 s in GB03); one that does not, with
  changes-only on, posted 2, both `skipped`. Of `external_id`, `details_url`,
  output title and summary, only `details_url` carries a project ref (the
  parent's, then the preview branch's own).
- **Read check-runs with `filter=all`.** The endpoint's default (`latest`)
  returns one run per name, which on these commits is one project's. GB01's
  first revision undercounted 10 runs as 1 because of it.
- **The docs' `fountainhead/action-wait-for-check@v1.2.0` workflow read
  project B's run on both GB02 pull requests.** With a path filter on app A,
  it returned B's `skipped` on an A-only pull request (migrate job skipped)
  and B's `success` on a two-app one.
- **An action run's `check_run_id` is not a wait target**: it pointed at a
  run left `in_progress` while the action's steps were all `EXITED`.
- **Per-project signal: the parent's branch list, matched on `git_branch`.**
  `status` went `CREATING_PROJECT` -> `RUNNING_MIGRATIONS` ->
  `MIGRATIONS_FAILED` for A and -> `FUNCTIONS_DEPLOYED` for B (GB03). The
  first sample (15 s) read `FUNCTIONS_DEPLOYED` on both, before
  `CREATING_PROJECT` appeared at 32 s, so a waiter should not accept
  `FUNCTIONS_DEPLOYED` until it has seen a non-terminal state. The OpenAPI
  document marks the field deprecated. The failed preview's action run showed `migrate:DEAD`.
- **Each of four file kinds under `<workdir>/supabase/` triggered a preview
  with changes-only on** (GB04, project A only): `seed.sql`, a `config.toml`
  comment, a new function (flagged: only functions declared in `config.toml`
  deploy to branches) and a `NOTES.md` the CLI never reads.
- **With changes-only on, a pull request that opened without Supabase changes
  did not preview after a migration was pushed; close and reopen did** (GB05):
  no preview in 240 s after the push; one at the first 20 s poll after the
  reopen. A
  `seed.sql` change pushed to an existing preview did not re-seed it (row
  absent 240 s later), as the bot comment says.
- **The bot comments once per connected project** (GB04), each starting
  `[supa]:<ref>`. The ignored project's comment carries its parent ref and
  names its directory; a branching project's carries its preview ref (not the
  parent's), so the comments alone do not tie a branching project to its
  parent; check-run `details_url` does on the early runs (GB01).
- **A merge that changed only A's `supabase/` also started a production action
  run on B** (GB06, one merge): 1 new action run on each parent within 240 s,
  both `clone,deploy,health,migrate,pull,seed` EXITED and `configure` PAUSED,
  and 3 check-runs per project on the merge commit; changes-only on did not
  stop B's run. The migration landed on A only.
- **Preview-branch secrets (GB07, 2026-09-29, project A, one run per shape).**
  `GET /v1/projects/{ref}/secrets` lists `value` as the SHA-256 of the value
  set (2 of 2 checked: the parent control and the dotenvx preview). An Edge
  Function secret set on the parent, not referenced in `config.toml`, was
  absent from the three previews that returned readings (secrets list and
  function env); the wrongkey preview listed nothing at all. A
  dotenvx `.env.preview` under `apps/a/supabase/`, mapped through
  `[edge_runtime.secrets]` + `env()`, with `DOTENV_PRIVATE_KEY_PREVIEW` set on
  the parent only, reached the preview's function with the set value; the key
  itself was absent from the dotenvx preview, so decryption used the parent's copy
  (inferred: no shape ran without the key on the parent). A `.env.preview`
  built the same way but encrypted to a key the parent does not hold:
  `clone:DEAD`, nothing deployed, bot comment (read by hand, not in the
  artifact) `failed to decrypt secret: ... message authentication failed`,
  and branch `status` `MIGRATIONS_FAILED` although no migration ran. An
  `env(NAME)` with no value anywhere: every step `EXITED`,
  `FUNCTIONS_DEPLOYED`, the secret absent. The parser error in the bot
  comment (read by hand) gives the secret name lowercased
  (`pvlab_gb07_wrongkey`).
- Harness notes: `gh api` writes under `.github/workflows/` need the OAuth
  `workflow` scope, so GB02's workflow goes in over SSH (`make push-ci`).
  The connection form defaults Branch limit to 3; raise it before a matrix
  run. `make publish-evidence REPO=...` strips the repository name, which has
  no identifier shape for the shared redaction to catch.
- A persistent branch's git link can be cleared without delete and recreate:
  `PATCH /v1/branches/{branch_id}` with `{"git_branch":""}`, or `supabase
  branches update <name> --git-branch "" --remote=<ref>` (`null` is
  ignored). Setting the name back reverses it. A linked push triggers a
  Supabase Preview `in_progress` + redeploy; unlinked, the check run is
  skipped. DELETE on a persistent branch is refused: PATCH `persistent:
  false` first. Validated twice on a test project.

## Write-up workflow (added 2026-09-02 after three review passes)

The numbers that went wrong in that day's write-ups were all retyped from
memory of a run; the artifact had the right value every time. The tooling now
assumes prose quotes by paste.

- `pvlab --facts run.json [--only EF08,EF09]` renders a run's measurements as
  markdown tables (offline, no credential). Quote from it.
- `make publish-evidence RUN=evidence/<ts>/run-<stamp>.json` (per experiment)
  redacts refs, project and pooler hostnames, emails and home-directory paths
  (since 2026-10-13, c0482bd) and writes the artifact
  plus its facts.md to `out/<date>/`, which IS committed (`.gitignore` carves
  dated `experiments/*/out/20*/` directories out of `**/out/`; raw artifacts
  at an `out/` root stay ignored). edge-resilience's 14 raw runs from
  2026-08-16/17 were published this way on 2026-09-02 (redacted JSON, facts
  and report per run under `out/2026-08-16/` and `out/2026-08-17/`; the raw
  originals moved to the ignored `evidence/raw-out/`). RUNLOGs and the docs
  site cite `out/`; `evidence/` stays private.
- The redactor works on the raw JSON text, so a ref at the start of a line
  inside a JSON string follows the two characters `\n` and read as a
  21-letter token: three real refs passed it (and the "0 unredacted" count)
  on 2026-10-13 before `REF_SHAPE` in `harness/scripts/publish-evidence.ts`
  treated `\n`, `\t`, `\r`, `\b`, `\f` as boundaries; the leftover check and
  `identifiers.test.ts` share that pattern. It still matches shapes for
  everything but the throwaway project names and truncated refs below:
  organisation names and snippet titles inside an escaped evidence string
  pass untouched (scoped-pats SP04 was withheld for exactly that). Read an
  artifact that echoes an account listing before publishing.
- `publish-evidence` also redacts throwaway project names and refs cut short
  (`harness/src/redact-names.ts`, #302). The LV06 publish of 2026-11-10
  printed "0 unredacted ref-shaped tokens remain" while the artifact held the
  project's name six times (`lv-<module>-<8 base36 chars>`) and one ref cut to
  8 characters by a stderr `.slice(0, 300)`. Three rules: a name the output
  ties to a ref (`project <name> (<ref>)`, the CLI's own line) is learned and
  redacted everywhere; a name shaped `<prefix><tag>-<8 base36 chars or 10-13
  digits>` for any `PREFIX` / `NAME_PREFIX` constant under
  `experiments/<name>/` (plus `pvlab-`) goes as `<name>`; a standalone 6 to
  19 letter run that starts a ref found in the same text goes as `<ref>`. The
  self-check now counts what is left in the written JSON and facts.md, names
  and truncated refs included, and exits 1 on any. Not covered: a project
  name the output never pairs with a ref and whose prefix is not a declared
  constant (name those with `PVLAB_REDACT_LITERALS`).
- `bun harness/scripts/check-doc-numbers.ts <doc> <run.json> ...` lists every
  number on a measured line of a doc that appears in none of the artifacts -
  the reviewer's hand check as a command. Judge each hit: a documented figure
  is fine, a retyped measurement is the bug. A line is "measured" when it
  says so or names a module id; the id prefixes and digit widths come from
  the `experiments/*/tests` file names (`harness/src/doc-numbers.ts`). Until
  2026-10-26 a hard-coded list of one-letter prefixes plus EF/SH/TD missed
  DC, RR, OB, TPA and every other multi-letter prefix, so the check passed
  vacuously on most write-ups (#257). Commit ids with a hex letter, run file
  names and their shortened tails (`01-28-01-903Z`, `...-626Z-`), dotted
  versions and an all-digit commit id after `commit` or `sha` are not read as
  figures; a bare 7-digit integer elsewhere still is (9639906 rows is a
  measurement). A comma run that is not a thousands grouping
  (`4000,4000,4000`) is a list and each item is a figure, and so is any comma
  run in a code span or alone in parentheses, which leaves a retyped figure
  written `(1,000,000)` unchecked. The artifact side indexes `durationMs`, the
  result title and the items of its own comma lists, so a module duration or
  a figure only the title carries is no longer listed (#261).
- `harness/src/identifiers.test.ts` scans every tracked markdown file,
  every `out/` artifact and (since 2026-09-07) the tracked and untracked
  `.ts`, `.tf`, `.tfvars`, `.jsonc`, `.sh`, Makefile, `.yaml`, `.yml` and
  `.toml` files (not `.tsx`, `.mjs`, `.js`, `.sql`, `.hcl` or `.json`
  outside `out/`) for the project-ref SHAPE (20 lowercase letters), emails
  and credential ids, so a ref nobody listed still fails `bun test harness`. The
  2026-09-07 history sweep found four modules (I03, L01, M04) and the
  rendered edge-resilience wrangler.jsonc holding refs as constants at HEAD
  while the prose-only scan passed; the refs moved to `ctx.peers.legacy`,
  `ctx.peers.scoped` (else `ctx.ref`) and `ctx.peers.standing`, wrangler.jsonc
  is gitignored (render-wrangler.ts recreates it), and the history was
  rewritten with git filter-repo the same day. Its first
  run (2026-09-02) found two project refs and the Pro org slug in three tracked
  files from August (two RUNLOGs, one plan doc), all redacted the same day; the
  hand-run sweeps had missed them for a month. The eighteen modules that
  carried org slugs as constants in test SOURCE (compute-disk, instance-sizing,
  byo-oauth, usage-metering, residency-facts R02, edge-resilience W21) now read
  `ctx.orgs.pro|team|free`, populated from `PVLAB_ORG_PRO|TEAM|FREE`, and skip
  with a reason when the role is absent; the local `.pi/probe-*.sh` scripts
  export the three roles.
- `harness/src/platform.ts` holds the helpers every experiment rewrote: `sql`
  (the query endpoint answers 201), `fetchKeys` (both key generations),
  `logsQuery` (the logs endpoint needs both time-window parameters),
  `functionPresent` (a deploy is not done on its exit code). Import from here.
- `bun harness/scripts/new-module.ts <experiment> <ID> <slug> "<question>"`
  scaffolds a module with the doc-comment skeleton: side/key/project named per
  row, per-row ids, DESTRUCTIVE and cleanup notes, "not settled by this module".
- `make probe-bg` runs a battery detached with a log (a killed run leaves
  functions deployed); `BUILD=0 RUNNER="bun $(ROOT)/harness/src/run.ts"` runs
  from source while another battery holds the compiled binary (Linux refuses
  to overwrite a running executable).
- The `lab-writeup` skill carries the ambiguity checklist and the reviewer
  brief; run the brief as a subagent on the diff before every commit of prose.

## Commands

Root: `make secrets-decrypt`, `make secrets-encrypt`, `make experiments`.
Per experiment: see its Makefile (privatelink-aws: `init phase1 wait-ready
arns phase2 suite suite-clean ssm restrict unrestrict destroy`; others differ,
for example audit-integrity `up apply probe publish-evidence destroy down`). `make suite` is the
automated path (SSM-deployed phases, S3 artifact pull, REPORT.md);
`make suite-clean` removes the suite S3 bucket, which is orchestration
state tofu does not track.

## experiments/wrappers-delete-scope - key facts (validated 2026-09-23, free org, Postgres 17.6, wrappers 0.6.2)

One throwaway project per run, created and deleted through the Management API
(free org, no tofu). The Studio SQL is generated from Studio's own pg-meta by
`scripts/gen-studio-sql.ts` into `lib/studio-sql.generated.ts`, pinned to a
supabase/supabase commit; regenerate it rather than hand-editing - the first
hand copy got the Vault secret name wrong. Details: RUNLOG.md.

- **The Wrappers list is per foreign server but labelled with the FDW name,
  and Delete and Edit both run `drop foreign data wrapper <name> cascade`.**
  Dashboard-created connections each own an FDW, so this removes one (X01a).
  Five servers on one shared FDW: Delete on any row removes all five, their
  foreign tables, and views/materialized views on them (X01b); Edit leaves only
  the edited one (X01c). Nothing warns.
- **The shared shape only comes from SQL.** Studio's create refuses an existing
  FDW name with `42710` and rolls back (X01e).
- **Without cascade, each step refuses to take more than it names.** `drop foreign data wrapper`,
  `drop server` and `drop foreign table` without cascade each refuse with
  `2BP01` while anything depends on them; drop view -> table -> server removes
  exactly one connection (X01d).
- **A cascade delete leaves the servers' Vault secrets**: Studio only deletes
  `<fdw>_<option>`, so SQL-created secrets survive.

## experiments/medium-serverless - key facts (validated 2026-09-30, Medium, ap-southeast-2, Team org, Postgres 17.6 image 17.6.1.166; MS02/MS07 re-run 2026-10-23 on Pro-org Medium projects, #208)

One Medium project probed from an IPv4-only vantage in Singapore, as a
serverless client on a shared multi-tenant project would see it. Every
earlier pooler and downtime number in this repo is Micro or Small.
Redacted artifacts: `out/2026-09-30/`. Details: RUNLOG.md.

- **The dedicated pooler (`db.<ref>.supabase.co:6543`) takes user `postgres`
  only**; the Supavisor tenant shape `postgres.<ref>` gets `no such user`
  (MS01d). pooler-semantics S01c/S02b take `PVLAB_ENDPOINT_POOLER_TXN_USER`
  for this.
- **Neither pooler's pool size or client cap is readable through the API**
  on this project: `/config/database/pooler` returns `default_pool_size null`,
  `max_client_conn null`; `/config/database/pgbouncer` omits both and returns
  `pool_mode transaction`, `query_wait_timeout 80`, `server_lifetime 3600`,
  `server_idle_timeout 600`, `reserve_pool_size 1` (MS01b). Measured from
  `pg_stat_activity` under 40 saturating clients: 16 concurrently active
  backends through the dedicated pooler, 17 through Supavisor (MS12).
- **`log_statement` ships as `ddl`, not the docs' `none`** (MS01a); with
  `log_min_error_statement=error` a FAILING statement's full text, literals
  included, lands in `postgres_logs` as `log_attributes['parsed.query']`; a
  succeeding statement's literal does not. Storage object paths are in
  `edge_logs` (`request.path`) and `storage_logs` (`objectPath`, and the
  worker's `ObjectRemoved:Delete` event). A Realtime topic name did not appear
  in `realtime_logs` (MS05). Ingestion lag exceeded 4 minutes on one run (recorded only in the MS05 code
comment; that run's artifact is not in `out/`).
- **`logs.all` is gone (410 since 2026-09-23).** The unified `logs` table is
  ClickHouse SQL, filter on `source` (not the changelog's `source_name` - the
  corpus guide `supabase-management-api-logs-endpoint` already records this),
  nested fields via `log_attributes[...]`. The endpoint throttles; one query
  per 30 s held (MS05's pacing); a hand read on 2026-10-10 (unrecorded) saw
  `x-ratelimit-limit: 10` and `x-ratelimit-reset: 60`.
- **Enabling the IPv4 add-on left `db.<ref>.supabase.co` with no record for
  more than 10 minutes from this resolver** (AAAA withdrawn, A not yet
  visible, `getaddrinfo ENOTFOUND` for 217 samples at 500 ms), then an A at
  TTL 30. Shared pooler and REST: 0 failed samples through it (MS02; the REST
  probe there is MS02's anon `GET /rest/v1/`, answered with 401 by the API
  gateway before PostgREST or the database is reached, so it says the HTTP
  tier answered; correction 2026-10-23, #204). One
  observation (600 s window, A seen about 11 min after the PATCH); pooler-checkout
  on 2026-10-10 saw the A record 80 s after the PATCH in both runs, so quote
  both and do not promise either.
  Negative caching at the vantage not ruled out.
  **Re-run 2026-10-23 (#208, two Pro-org Medium projects, ap-southeast-2 and
  ap-southeast-1, local vantage):** AAAA gone at 34.7 s (E) and 30.6 s (F)
  after sampling started (PATCH at 1 s), first connect on direct 5432 and
  dedicated 6543 (system resolver) at 79 s (E) and 75.2 s (F), so from
  `resolve6` losing the AAAA to the first `getaddrinfo` connect was about 44
  to 45 s on both (E sampled about every 3 s); `rest_read` 0 of 119 (E) and
  0 of 158 (F) failed, `realtime_join` 0 of 111 (E) and 0 of 135 (F),
  shared pooler 0 failed. The add-on
  switch leaves the data paths alone. MS02b's `fail` on both runs is a module
  artefact (its `resolve4` lagged the system resolver and the loop ends at
  first sustained connect), fixed to report the sampled span. Artifacts
  `out/2026-10-23/`.
- **A network restriction presents differently per path** (MS03): Supavisor
  refuses at 2.7-3.3 s with `(EADDRNOTALLOWED) address not in tenant
  allow_list`; direct 5432 and dedicated 6543 drop, so the client sees its own
  connect timeout (5 s here; the refusal bit 6.7 s after the PATCH). Recovery 3.8-4.3 s on all four after restoring
  `0.0.0.0/0`. The PrivateLink reference's "hang to timeout means a security
  group" is not the only cause.
- **A dead client's open transaction is closed by the pooler itself in
  1.5-2.5 s on both poolers, with or without a role timeout** (MS04c/d; 1.5-1.6 s
  in the second run, 1.7-2.5 s in the first). An
  ALIVE client stuck idle in a transaction is ended only by the role's
  `idle_in_transaction_session_timeout` (5s -> gone at 6.7 s, MS04e); with
  none it was still there at 30 s (MS04f). Role GUCs are honoured through
  both transaction poolers (MS04a). Supavisor refused a role's password
  seconds after the role was recreated and accepted it a minute later
  (MS04a second run, one occurrence).
- **Prisma 6.19 under 20 concurrent clients breaks on Supavisor transaction
  mode without `pgbouncer=true`** (7/500 iterations ok, `26000 prepared
  statement "s10" does not exist`), works on the dedicated PgBouncer with or
  without the flag, and the flag costs about five times per iteration on
  either pooler (p50 20384-20553 ms vs 4090-4207 ms; direct 4212 ms) (MS10).
  The single-client S01 matrix passes all 9 features on every mode and cannot
  see this.
- **Both poolers cap at the published 600 clients on Medium, Supavisor refusing the 601st and the dedicated PgBouncer holding 599** (MS09):
  PgBouncer `no more connections allowed (max_client_conn)`, Supavisor
  `(EMAXCONN) max client connections reached, limit: 600`. Connect p50 sat at
  5701-6011 ms from the first 50 clients up - the pool queue, not the cap, is
  what a client meets first. The `pg` client surfaced 0 queueing NOTICEs.
- **The dedicated pooler cost the instance more CPU than Supavisor at equal
  load**: 5.8% vs 3.5% busy (idle 0%) at 62.866998 vs 62.16422 tps of pgbench
  -S with 16 clients (MS08). The metrics endpoint exposes 123
  `pgbouncer_*`/`supavisor_*` lines.
- **S02 from Singapore is round-trip-bound**: 31.34425 / 31.449556 /
  31.173369 tps at 8 clients on direct / dedicated / shared, p95 262.2 /
  262.74 / 263.41 ms. Not a pooler measurement; the 1.5x PrivateLink ratio
  needs an in-region runner.
- **Postgres Changes with external-issuer tokens carrying Clerk's `o`
  claim** (MS11): RLS off, both subscribers received both tenants' rows; RLS
  on with `tenant_id = auth.jwt()->'o'->>'id'`, each received only its own;
  anon-key-only and unregistered-issuer subscribers received nothing; the
  unregistered issuer is refused at join with `JwtSignerError: Failed to
  generate JWT signer for key ID (kid)`.
- **Encrypting in an Edge Function before the row lands** (AES-GCM under
  WebCrypto, key in a function secret, pastebin-shaped envelope) cost p50 371
  / p95 843 ms per write against 216 / 610 ms for a plaintext Data API write
  from the same vantage; the row holds a 380-char blob with no plaintext, the
  function decrypts it, and the marker reached 0 log lines (MS14).
- **A read replica in the primary's own region is accepted and serves**
  (MS06): with `pitr_7` on, `read-replicas/setup {read_replica_region:
  ap-southeast-2}` on an ap-southeast-2 primary returned 204 at once; the
  `READ_REPLICA` entry appeared in the pooler config after 216 s and answered
  `pg_is_in_recovery() = true` after 219 s; removal 204, gone on the first
  poll. The docs only say "across multiple regions".
- **A Medium to Large resize and the resize back took every data path down
  for 118 to 310 s on 2026-10-23, REST reads and Realtime joins included
  (MS07, #208)**: two
  Pro-org Medium projects (E ap-southeast-2, F ap-southeast-1), a pair at
  about 4 minutes and a pair at one hour after the create call, n=1 per leg.
  Auth up / down: E 221 / 183 and 141 / 195 s, F 180 / 190 and 128 / 211 s;
  `rest_read` within 1 s of Auth and `realtime_join` within 10 s in every
  leg, while `rest_http` and `realtime_ws` had 0 failed samples. F's shared
  pooler ran 238 and 310 s on the way down behind Supavisor's
  `(ECIRCUITBREAKER)`. Region (E is the 2026-09-30 region) and age since
  the create call up to one hour do not explain the 2026-09-30 figures below; untested
  differences are org plan, Postgres image (17.6.1.166 then, 17.11.0.003
  now), the project's history (MS06 removed `pitr_7` just before) and the
  date. Artifacts `out/2026-10-23/`, RUNLOG section of that date.
- **On 2026-09-30 a Medium <-> Large resize cost 30-55 s per Postgres, Auth
  and Storage path (MS07, n=1 each way); its "nothing on REST or Realtime"
  is withdrawn (correction below):** up Auth 35 s
  `HTTP 521`, Storage 34 s, shared 6543 30 s, shared 5432 36 s, dedicated 6543
  34 s, direct 35 s; down 42 / 44 / 39 / 39 / 55 / 41 s. Same shape as
  platform-downtime's Micro <-> Small, at a fraction of those windows (Auth
  131 s, pooler 207 s there). The dedicated PgBouncer came back last on the
  way down, answering `server login has been failing, cached error: connect
  failed (server_login_retry)` for ~14 s after Postgres was up. An addon PATCH
  right after another one answers 429 and `applyAddon` waits it out (185 s).
  **Correction 2026-10-23 (#204):** the "nothing on REST or Realtime" half
  was measured with HTTP-tier probes (an anon `GET /rest/v1/` that the API
  gateway answers with 401 before PostgREST or the database is reached, any
  status below 500 counted as up; a WebSocket handshake), now named
  `rest_http` and `realtime_ws` in `lib/setup.ts` with `rest_read` and
  `realtime_join` added beside them. platform-downtime re-measured a
  Medium to Large pair on two Pro-org projects in ap-southeast-1 with the
  data-path probes (#211: C's Medium to Large figures, 298 and 299 s, are
  void and its Large to Medium figures, 98 to 200 s, are lower bounds):
  REST reads down 113 and 299 s up, 217 and 101 s down,
  Realtime joins 107 and 298 s up, 217 and 98 s down. Its Auth windows (115
  and 299 s up, 216 and 101 s down) and pooler windows (113 and 298 s up,
  217 and 200 s down) are also well above MS07's 30-55 s; MS07's own re-run
  on 2026-10-23 (bullet above) agrees with them, not with 2026-09-30.
- **A custom hostname's `_acme-challenge` TXT is not in the initialize
  response**; it arrives on a later GET/reverify poll (3-24 s: MS13 23, 3 and
  22 s, TL17 24 s), after the `_cf-custom-hostname` ownership TXT. Re-read the record
  list on every poll and write what is new. With the records in DNS,
  verification took 45-193 s, activation reported complete within a second,
  and the name served (probed via 1.1.1.1's answer) 71 s after that; a
  Storage signed URL minted on the origin fetched 200 through the custom
  host; `/rest/v1/` answers the anon key 401 on both hosts; certificate
  issuer `Google Trust Services, CN=WE1` (MS13). Probe custom names from a
  public resolver: the LAN resolver here answers a private LAN address for the lab
  zone (split-horizon), which cost two runs.
- **A preview branch created without git is healthy on the create call
  itself** (`POST /projects/{ref}/branches`: the first attempt hit the harness's
  30 s timeout, a later one got 201) on `ci_micro` with a newer image than the parent; its `db_host` is
  IPv6-only, its Supavisor tenant (`postgres.<branch-ref>`) is readable via
  `GET /projects/<branch-ref>/config/database/pooler`. `prisma db push`
  over that path took 14859 ms; `GET /diff` returns the pushed schema as SQL;
  **`POST /merge` is accepted (201, workflow run id) and applies nothing**
  when there are no migration files (no `pg_net` on the parent 10 min later).
  DELETE on a persistent branch is `422 Cannot delete persistent branch.`;
  PATCH `persistent: false` first (MS15).
- Harness: `pg` `Client` needs an `error` handler before its socket is
  destroyed or the whole run dies; `import.meta.dir` in the compiled binary is
  the bundle. `publish-evidence` redacts keys and values alike (it runs over
  the raw JSON text). Until 2026-10-06 its `\b[a-z]{20}\b` let a ref
  touching `_` through (`4f7b895`); a dot-joined
  `postgres.<ref>` was always caught, so the 2026-09-30 key leak most likely
  had the ref next to `_` (inferred - the leaked key was not kept).

## experiments/tls-surface - key facts (validated 2026-10-02, micro, ap-southeast-1, Team org)

- UPDATE 2026-12-15: CBC TLS suites removed from project HTTP APIs from 2026-11-10 at the earliest (changelog, not re-measured); the CBC rows below may be stale. Re-run as TL17. Source: docs/research/raw/2026-12-15-changelog-stocktake/stocktake.md.

- HTTP edge, every project name and `api.supabase.com`: TLS 1.0/1.1 refused
  (alert 70), 1.2/1.3 accepted; no SNI refused (alert 40); ECDSA + RSA
  leaves, 90-day lifetime; HSTS preload. `<ref>.supabase.co`,
  `<ref>.functions.supabase.co`, the custom domain and `api.supabase.com`
  accept 10 TLS 1.2 suites, four of them CBC (ECDHE-{ECDSA,RSA}-AES128-SHA256
  and -AES256-SHA384). `<ref>.storage.supabase.co` accepts 20, 12 CBC,
  including SHA-1 CBC and six static-RSA suites, and does not redirect port
  80 (cleartext gateway 404 on `/auth/v1/health`; the Storage route probed,
  `/storage/v1/version`, hangs after the client has sent its `apikey`).
  TL02 (per suite) and TL05 (per route) are columns, so `make diff` between
  two `make probe` runs shows any change.
- Postgres TLS 1.2 suites: Supavisor 6 (0 CBC), dedicated PgBouncer 6543 20
  (12 CBC), direct 5432 40 (22 CBC; `ssl_ciphers='HIGH:MEDIUM:+3DES:!aNULL'`;
  3DES not testable from an OpenSSL 3.6.5 client). PG17 direct TLS works on
  direct 5432 and the dedicated PgBouncer 6543, not on Supavisor. One private
  CA (Supabase Root 2021 CA, to 2031-04-26, sent in the chain); the
  direct-DB leaf runs to 2031-10-01, past its root.
- With SSL enforcement off (default) Supavisor's hop into Postgres is
  plaintext (`pg_stat_ssl.ssl=false`); PgBouncer's is TLS 1.3. Enforcement on
  makes every hop TLS and refuses plaintext within seconds, with a different
  message per path. Every enforcement switch, on or off, restarts Postgres,
  and switching on once refused a TLS client on Supavisor for 4 s (hba "no
  encryption" on the pooler's still-plaintext hop).
- Outbound: pg_net 0.20.4 refuses TLS < 1.2 and expired, self-signed,
  untrusted-root and wrong-host certificates, reaches CBC-only servers, and
  refused the revoked-cert host for a cause not established. An Edge Function
  cannot reach a CBC-only server and connects to the revoked-cert host
  (revocation not enforced; one host tested).
- Harness: TL14's in-process `node:dns` never saw the IPv4 add-on's A record
  (12- and 20-minute budgets) while `dig` did - poll with `dig`.
  `publish-evidence` redacts the publishing vantage's public IP by literal
  (Postgres names the client in hba refusals) and any addresses named in
  `PVLAB_REDACT_ADDRS`; documentation-range addresses stay.
- TL07 (2026-12-01, local, Dart 3.14.1 on macOS): `dart:io` HttpClient
  reports expired, not-yet-valid, wrong-host, IP-without-SAN, untrusted-root
  and self-signed certificates with one identical CERTIFICATE_VERIFY_FAILED
  text; `badCertificateCallback` receives the served leaf each time, so the
  leaf is the only way to tell the causes apart.

## experiments/governed-starter-kit - key facts (validated 2026-10-07; K06 and K07 2026-10-10; K08 2026-11-06; micro, ap-southeast-1, Team org; CL24 and CL25 2026-12-17, CLI 3.6.0, Team-plan org)

- UPDATE 2026-12-15: Edge Functions now skip a deploy of unchanged source unless `?forceBundle=true`, so K10 (identical-source redeploy) no longer rebundles on that method; CLI >= 3.4.0 `init` writes `config.jsonc` (changelog); lib/local-stack.ts now runs `supabase config convert --to toml` when only `config.jsonc` exists (7555324b). Arms EF15, K11. Source: docs/research/raw/2026-12-15-changelog-stocktake/stocktake.md.

- **K12 REST vs GraphQL under RLS (2026-12-15, n = 1, CLI 3.6.0)**: after
  `create extension pg_graphql`, alice and carol got the same ids over
  `/rest/v1` and `/graphql/v1` (2 and 1 rows, disjoint); anon got REST 401
  `42501` and GraphQL 200 `Unknown field "purchase_requestsCollection"` (no
  grant = absent from the schema). 6/6 pass; covers GQ01's RLS read half
  only. RUNLOG 2026-12-15.
- **Demo SQL snippets (2026-12-15)**: `/v1/snippets` on the Management API is
  GET-only (list, read), so saved SQL editor snippets are created through the
  dashboard: `make demo-snippets` in the kit (driver verb `sql-snippet`), checked
  by `make demo-snippets-check` (not yet run end to end through make; the 7 of 7
  read-back came from a hand-fixed second pass). Trap: the editor's `+` opens a menu (snippet,
  logs query, folder); without picking "Create a new snippet" the typed SQL
  saves over the open snippet.

Two projects (`kit-live` baseline only, `kit-ready` baseline + example app +
agent + webhook) plus any `make new-app` backends. Details: the experiment's
README.md, RUNLOG.md and docs/.

- **PAT**: the `~/.supabase/access-token` keyfile returns 401 since
  2026-10-07; run every target under `sx SUPABASE_ACCESS_TOKEN --`.
- **Supabase CLI 3.0.0** (2026-11-06): hosted targets are `--remote=<ref>`
  (`--project-ref` still parses with the warning "--project-ref is deprecated
  and will be removed in v4"); `db push/pull/diff` default to the LOCAL
  database; with no `--password` the PAT is enough ("Initialising login
  role..."). A hosted change with stdout not a terminal stops at
  "Confirmation required ... Nothing was changed" (exit 1 on `secrets set`,
  dummy token, by hand) unless `--yes`: every hosted call in the Makefile and
  K06 passes it, and `fn-deploy` now refuses an empty `READY` (an empty
  `--remote=` with `--yes` could reach the linked project). K06 re-ran with
  it 10/10 (`out/2026-11-06/run-2026-11-06T08-24-17-224Z.json`). A git
  worktree has no `secrets.tfvars` (gitignored); pass `ORG_TEAM=` (e.g. via
  `secretctl exec 'dotenv:<main checkout>/secrets.tfvars#supabase_org_id'`).
- **K08 change management (`make cm-probe`, 2026-11-06, two module runs,
  each 7 of 7 pass checks plus 3 info, and a hand run with no artifact)**: a
  direct change through the Management API SQL route (owner PAT) leaves the
  migration history unchanged. The dashboard SQL Editor route is not in the
  modules (PAT cannot call it, BA06; the branching blog says it is tracked);
  one hand run on 2026-11-11 (n = 1, no artifact, production with a persistent
  branch) left the history at its one row after an `alter table` typed there,
  and `db diff` and `db pull` caught it (RUNLOG 2026-11-11).
  `db diff --remote` shows the change but exits 0 with or without drift
  (fail CI on output, not exit code); `db pull --remote --yes` writes it as
  one migration and marks it applied, then the diff is clean and the next
  `db push` runs only the new file. Once production has a migration
  history, a git-less preview branch lacks an unpulled hotfix (still at
  120 s after create in run B), as the dashboard branching docs' replay
  mechanism predicts; with no history the branch gets a schema dump. A
  branch's ready status can come before its schema (run B: no table at
  11 s); read the schema, not the status. docs/CHANGE-MANAGEMENT.md.
- **K09 roles on branches: NOT MEASURED** - needs a second account (the
  lab Team org's member listing showed only the Owner, read by hand
  2026-11-06). `make roles-setup` left `kit-cm-roles-*` + persistent branch
  `k09-staging` UP (billing) on 2026-11-06 for the dashboard grant (card
  #298). Owner-token baseline ran (`out/2026-11-06/run-2026-11-06T08-40-48-500Z.json`:
  all 201/200, branch refs absent from `/projects`, the table on both
  branches with 0 rows). `GET /v1/profile` refuses the lab PAT with 403 "This
  endpoint requires a user-scoped access token" (SP06; scoped token vs missing
  user-level grant not separated), so the org role
  reads "(unread)" and runs are labelled by `K09_ROLE=`; use a classic PAT
  for the member. Steps: docs/ACCESS-CONTROL.md "Roles on branches";
  `make roles-teardown PEER_ROLES=<ref>` when done.
- **SSO auto-join** (dashboard source, pinned commits, not run): the
  dashboard form offers Owner, Administrator, Developer, Read-only (default
  Developer), no No-access; backend not checked. Through the dashboard, a
  member joining by auto-join gets an org-wide role; invited members are not
  affected.
- **`make probe` on macOS** runs `bun harness/src/run.ts` (the compiled
  `pvlab` is linux-x64 only). K01-K04 share the seeded users and rows: do not
  run two probes at once (a concurrent K02 row made K01.01 count 4 instead
  of 2).
- **K03 (agent chat) skips until an Anthropic key is a function secret**
  (`make fn-secret ANTHROPIC_ITEM=<vault item>`). First run against a model
  2026-10-09: 8 of 8 hosted with `claude-opus-5-5` (wording checks needed no
  change); the run used the key's remaining credit (API then answers 400
  "credit balance is too low"; the page now shows that reason). `/assistant`
  renders replies as Markdown without links, images or raw HTML (replies can
  quote untrusted KB text); `bun test src/app/assistant` in `app/` holds the
  hostile cases. `make agent-local ENV_FILE=<path>` runs the same checks
  (`lib/agent-chat-checks.ts`) on a local stack (5452x) with the key from a
  dotenv file the runner never reads; verified 2026-10-08 with a dummy key
  only (tool and embed checks pass, K03 reports `BLOCKED` with the reason).
- **The `with-supabase` scaffold does not run on Workers as generated**: next
  16.4.0 + OpenNext 1.20.9 500s every page, and next 16.3.8 with
  `cacheComponents: true` hangs.
  `make live-app-prep` pins next and drops it. The pin is 16.4.2 since
  2026-10-23 (OpenNext 1.20.12's release notes list the fix for the 500, not
  re-checked on a deployed Worker); 16.4.2
  checked by a local build and `wrangler dev` only, not deployed. `create-next-app -e`
  needs the unauthenticated GitHub API (60/h per IP): pre-scaffold.
- **Wrangler**: the general vault Cloudflare token fails Workers calls with 10000.
  For an agent use `sx CLOUDFLARE_API_TOKEN=CLOUDFLARE_STAGE_WORKERS_TOKEN
  CLOUDFLARE_ACCOUNT_ID --`: one account, Workers Scripts Write plus Workers
  KV Storage Read (without KV Read `wrangler delete` removes the Worker, then
  exits 1 listing KV namespaces). `make app-deploy` (the OpenNext app, assets
  included) ran with it on 2026-10-09 and 2026-10-13.
- **Headless MCP**: the hosted Supabase MCP server takes the PAT as
  `"headers": {"Authorization": "Bearer ${SUPABASE_ACCESS_TOKEN}"}` in
  `.mcp.json` (Claude Code expands the variable), so `claude -p` needs no
  `/mcp` login. `apply_migration`/`execute_sql` with DROP, DELETE, TRUNCATE
  or an unbounded UPDATE ask for confirmation, which `-p` cannot give: the
  call returns `{"status":"cancelled"}` (repeated once on 2026-10-10); with an
  Elicitation hook `claude -p` can answer it (K07).
- **The in-app agent needs a Console API key** (or Bedrock/Vertex). A
  claude.ai subscription login may not be used inside a product
  (https://code.claude.com/docs/en/legal-and-compliance).
- **`make new-app`**: separate `supabase_project.app` for_each fed by the
  gitignored `apps.auto.tfvars`; every plan is jq-checked for exactly one
  create/delete. 15-16 s request to ready.
- **pg_net**: `postgres` cannot revoke PUBLIC execute on `net.*` (owned by
  supabase_admin). Delivery is at most once.
- **Dashboard Read-only role** (`supabase_read_only_user`) has BYPASSRLS and
  `pg_read_all_data`: it sees every department's rows.
- **BFF demo (`fanout-api` + `upstream-mock`, 2026-10-08, local and hosted)**:
  `make bff-local` runs `lib/bff-checks.ts` on a throwaway local stack
  (ports 5442x, so it does not clash with a default local stack); K05 runs
  the same checks against a deployed project and skips when `fanout-api`
  is not deployed. The cache is a Postgres table, not an isolate map, because
  hosted functions run many isolates. Hosted K05 8/8 on every run
  2026-10-08/09. The first call after each fresh deploy answers 502 (four of
  four): the function's own all-failed body, all four upstreams `timeout` at
  ~801 ms (read 2026-10-09); idle-for-hours without a redeploy answered 200.
  Cause confirmed by K10 (2026-10-26, n = 3 per arm, one run): first-call 502
  in 3 of 3 with both functions redeployed, 3 of 3 with only `upstream-mock`
  redeployed, 0 of 3 after calling the mock endpoints directly first. A
  freshly deployed mock answered direct calls in 1013-1373 ms
  (`execution_time_ms`, configured delays 60-250 ms) for its first two
  parallel batches while its Boot rows reported 17-49 ms. The other ~2 s of
  the 3 s 502 is fanout-api's own fresh version (2160-3446 ms of wall time
  outside `fanOut`, also on 200s), not the cause. One warm-up call is not
  enough (a second call ~1 s after the first, following a mock deploy, still
  answered 502 once in three): warm the mock endpoints until they answer near their configured
  delay, then call fanout-api. Abandoned mock requests write no
  `function_edge_logs` row.
- **Troubleshooting faults**: 400k `activity_events` rows hit the 8 s
  `authenticated` statement timeout, so the seed is 100k. pg_stat_statements
  has no entry for a statement that errors; the logs endpoint does.
- **App MCP server block (K06, 2026-10-10, new project per run)**: the
  Select 2026 library block (`https://supabase.com/library/r/mcp.json`, item
  `mcp`, installed in the kit as `supabase/functions/mcp`) with Supabase
  Middleware 1.0 (`pipeline`, `withOAuthProtectedResource`) ran on a new
  project (ES256 in use; deploy with `--use-api --no-verify-jwt`, 5 s).
  Measured: the unauthenticated call answers 401 `Bearer` with
  `resource_metadata`; dynamic client registration 201; the headless
  code flow (PKCE, consent through the API) issued 4 of 4 tokens carrying
  `client_id`, `aud=authenticated`, `scope=email`, ES256, 3600 s; tools ran as
  the user (alice 2 of 3 rows, carol 1, no overlap; employee refused,
  same-department manager approved, other-department manager refused); RLS on
  `auth.jwt() ->> 'client_id'` isolated client A, client B and a password
  session (null client_id) from each other. Refused with 401: publishable key,
  legacy anon JWT, garbage. The scope does not limit the Data API (200 with
  the same token). The block's `runtimeErrorResult` printed `[object Object]`
  for a PostgREST error (fixed in the kit copy). Not done: interactive client
  login, the OAuth Consent block, Workers deploy, a legacy-HS256 user token.
- **MCP confirmations (K07, 2026-10-10, hosted server `serverInfo` version
  0.13.0)**: the server speaks a legacy session shape and the 2026-07-28
  stateless shape; elicitation (`resultType: "input_required"`) is offered
  only to a request that declares `elicitation.form` in `params._meta` of the
  2026-07-28 shape. Raw clients with no capability, with a form capability
  declared at a 2025 `initialize`, and with URL elicitation only ran DROP,
  TRUNCATE, UPDATE and DELETE without WHERE and `apply_migration` with DROP
  with no confirmation (20 of 20). A form-capable client was asked for `drop`,
  `truncate`, `update`/`delete` without `where`, `delete ... where true`,
  `alter table ... drop column`, a `do` block with `execute 'drop ...'` and a
  multi-statement string; not for `update ... where true`, an `update` with a
  `where`, `insert`, `select` or a string literal containing DROP. Decline and
  cancel ran nothing. `skip_elicitations=<comma list>` is per tool and removes
  the prompt; wrong case, `all`, an unknown name and a repeated parameter
  answer HTTP 400. `read_only=true` stops DROP in Postgres (25006). One
  accepted `requestState` (expires about 120 s later; bound to tool, project
  and query hash) ran the same query again when replayed. `create_branch`:
  form clients get a cost message, decline/cancel create nothing; clients
  without form elicitation on a project-scoped URL cannot create one at all;
  account-scoped, they use `get_cost`/`confirm_cost` (no human step in the
  protocol) and can. `reset_branch`, `rebase_branch`, `delete_branch` raised
  no prompt. Claude Code 2.1.287 declares form and URL elicitation; with an
  Elicitation hook answering `hookSpecificOutput.action` it declined or
  accepted (SQL applied only on accept; branch created only on accept); with
  no hook, `-p` cancels. A hook with the answer nested under `decision`
  made every run report `cancelled`. Interactive dialog, other clients and
  `create_project` not run.
- **`db diff` exits 0 with and without drift on CLI 3.6.0 (CL24, 2026-12-17, Team org, 2 runs, n = 2 per cell)**:
  default (pg-delta) engine, 6 of 6 cells, 12 of 12 runs: exit 0 in plain
  non-TTY, with `CLAUDECODE=1` and with `--output-format json`; drift shows only
  in stdout (diff SQL, or the `diff` field of a JSON object that `CLAUDECODE=1`
  alone selects). K08's finding holds. `--use-migra --remote=<ref>` exited 1 in
  all 12 runs, clean or drifted (`getaddrinfo ENOTFOUND` on the direct database
  host from this machine; cause not established), so it is not a drift result.
  `--use-migra` through a pooler URL exits 0 in both states (and prints `drop
  extension if exists "pg_net"` in both, the shadow database lacking pg_net).
  `db schema declarative sync --exit-code --no-apply` (local schema tree only)
  is the one diff-shaped command with an exit-code contract here: 0 no changes,
  2 changes, in plain and agent env. Plain-mode stdout carries a pg-delta
  "parameter ACL" notice (all 376 no-drift bytes), so "non-empty stdout means
  drift" gives a false positive. Not run: `--strict-coverage`, local `db diff`,
  a TTY. RUNLOG CL24.
- **Hosted writes need `--yes` or `SUPABASE_YES` in the shell (CL25, 2026-12-17, CLI 3.6.0, Team org, run 2)**:
  `db push`, `secrets set` and `config push` without consent exit 1 and apply
  nothing, and with `--yes` they exit 0 and apply (all three: plain,
  `CLAUDECODE=1`, `--yes`; `db push` only: stdin `echo y`, `--output-format
  json` and a shell `SUPABASE_YES=1`, which also applied). `SUPABASE_YES` in
  `supabase/.env`, a cwd `.env` or `.env.local` does not confirm (`.env.local`
  also voids a shell export). `HostedMutationConsentRequiredError` is printed
  only in JSON or agent mode; plain mode prints "Confirmation required ...
  stdout is not a terminal" with no tag. `db query --read-only`: inserts (also
  in a CTE), `set transaction read write`, `set_config` plus insert and `commit`
  plus insert all exit 1 with 0 rows written; `pg_advisory_lock(1)` exits 0, not
  refused (run 1 only; whether the lock outlives the connection not checked).
  Decline (`HostedMutationDeclinedError`) is not scored: run 2's pty cells timed
  out and no summary.json was written; run 1's pty decline (`n`) ended exit 1
  with "context canceled" (worker notes only). Follow-ups: work-supabase-lab#413.
  RUNLOG CL25.

## experiments/static-hosting - key facts (validated 2026-10-06, micro, ap-southeast-1)

One project, no AWS (DNS through the Cloudflare API for the custom-domain
modules). Can a project host a static site the way Pages/Netlify do? Not on
the project hostnames; with the custom domain add-on, only under
`/functions/v1/<slug>/`. Details: RUNLOG.md; artifacts `out/2026-10-06/`.

- **A real Astro build does not render.** The same build on a local Bun static
  server rendered, hydrated its React island, applied its font and followed a
  nav link (HS05-control; "font" is the computed font-family, not the file); from a public bucket and from an Edge Function
  Chromium got `text/plain` and showed the source (HS05-storage, HS05-fn).
  Screenshots stay in gitignored `evidence/<ts>/screens/`.
- **Storage has no index document**: bucket root `400 InvalidKey`; `about/`,
  `about` and a missing path all answer HTTP `400` with `"statusCode":"404"`
  in the JSON body (HS02a-d). No SPA fallback, no custom 404.
- **The rewrite covers XHTML and XML too.** Storage and the Edge Function path
  both served `text/html`, `application/xhtml+xml` and `application/xml` as
  `text/plain`; `image/svg+xml` kept its type with `Content-Disposition:
  attachment`; every GET of those four types carried `Content-Security-Policy:
  default-src 'none'; sandbox` and `nosniff`, the other types neither (HS01,
  HS03). Uppercase `TEXT/HTML`, no-space
  `text/html;charset=utf-8`, `<ref>.functions.supabase.co`,
  `<ref>.storage.supabase.co` and signed URLs all stayed rewritten. On the
  function, POST and HEAD keep `text/html` (HEAD without the CSP/nosniff
  headers); neither was sent to Storage.
- Assets a site hosted elsewhere loads (CSS, JS, WASM, JSON, PNG, web manifest;
  fonts were not in the fixture set) keep their declared types; `max-age` uploads serve from the CDN
  (`cf-cache-status` HIT). An overwrite took 47085 ms to reach the public URL
  (HS02f), per object - there is no atomic deploy.
- Each host mounts a site under a different base path, so the build is made
  once per host (`make site`: dist-root, dist-storage, dist-fn via
  `SITE_BASE`). The function deploy inlines the build as base64 (538978 B of
  source, API path, 5 MB ceiling).
- **The custom domain lifts the rewrite for Edge Functions only** (HS05): the
  Astro build rendered through it at `/functions/v1/<slug>/`; the bucket
  through the same domain stayed `text/plain`. The gateway has no root route:
  `/` answers `404 {"error":"requested path is invalid"}` and only
  `/functions/v1/<slug>/` reaches a function (`/<slug>/` `404`,
  `/functions/<slug>/` `401`; HS05-domain-paths). Build with
  `SITE_BASE=/functions/v1/<slug>`.
- `custom-hostname/activate` answered `400` straight after reverify reported
  `4_origin_setup_completed` (verified at 175 s) and `201` about ten minutes
  later; cause not established (body not recorded). Three later cycles the
  same day (same hostname, fresh projects) verified in 67 s, 24 s and 66 s and
  got `201` on the first call. The retry (`lib/activate.ts`) is unit-tested
  (`make unit`) and has not fired live. HS04 creates its own probe fixture
  (`ensureSite`) - before that, `make domain-up` on a fresh project probed a
  missing object.
- HS06 is the contrast case: a Cloudflare Worker on an own hostname gives `/`,
  `308` clean-URL redirects and a real 404 in front of Storage (no custom
  domain needed) or the function (`/about` -> `308` to `/about/`, recorded
  from the re-run on). Supabase then only holds the files.
- Harness: runs from source by default (`dist/pvlab` is linux-x64 and HS05
  drives a local Chromium via `site/browser-check.ts` as a subprocess -
  `bunx playwright install chromium` once). PAT from the environment, plus the
  Cloudflare key trio for HS04/HS06/HS07: `sx SUPABASE_ACCESS_TOKEN
  CLOUDFLARE_API_KEY CLOUDFLARE_EMAIL CLOUDFLARE_ACCOUNT_ID -- make
  domain-up|front|domain-down DOMAIN=<host> ...`. Run `domain-down` before
  `destroy`: the DNS records and Workers live on the Cloudflare account, not
  the project. `PUBLISH_ONLY`, not `ONLY`, narrows `publish-evidence`.

## Related

- ~/.pi/agent/skills/terraform/SKILL.md - tofu conventions used here
- ~/.pi/agent/skills/supabase/SKILL.md - CLI/pooling behaviour

## experiments/bu-attribution - key facts (2026-10-02, platform-plan org)

What a system for deterministic per-business-unit cost attribution in
ONE platform-plan org can build on. The operator builds the system; this
experiment only measures the platform. Plan and requirements pattern:
docs/plans/2026-10-02-bu-attribution.md.

- `POST /v1/projects` answers 201 with the ref in the body in ~6 s (the body
  already reads `ACTIVE_HEALTHY`), so the creating service can record
  ref -> unit in the same call (BA02a).
- The sweep source is `GET /v1/organizations/{slug}/projects`: a new ref
  shows in ~6 s; the body is `{projects, pagination: {count, limit: 100,
  offset}}`, so page it (BA02b).
- No creator/tag/label/metadata field on the project list entry or detail
  (BA02f). Names are mutable (`PATCH` 200, BA02d). A deleted ref is gone from
  the listings in ~3 s (BA02e).
- Branches: own ref, absent from both listings, `GET /v1/projects/{branch_ref}`
  404; the parent link exists only on the parent's
  `GET /v1/projects/{ref}/branches` entry (`parent_project_ref`).
  `GET /v1/branches/{id}` returns connection config including `db_pass` and
  `jwt_secret` - record key names only (BA03).
- Entitlements: `project_scoped_roles` true, roles Owner/Administrator/
  Developer/Read-only/None, `security.audit_logs_days` 366,
  `api.members.roles` false; `x-ratelimit-limit` 120 (BA01).
- Audit log (BA06, Team org): the dashboard reads it from
  `GET /platform/organizations/{slug}/audit` (open-source Studio); a PAT gets
  `401 JWT could not be decoded` there while `/v1` answers 200. Public types
  (`AuditLogsResponse_Output`) declare `token_type`, `token_hash`,
  `token_alias`, `oauth_app_id/name` per actor; the guide lists no export and
  no drain. Security review only - not an attribution input (2026-10-07).
- Role assignment on the Management API: v2
  `PATCH /v2/organizations/{slug}/members/{user_id}/roles` and
  `POST /v2/organizations/{slug}/members/invitations` carried
  `x-allowed-plans: ["Enterprise"]` when read on 2026-10-07; on 2026-11-12 the
  live spec (https://api.supabase.com/api/v2-json, read, not archived) gave
  `["Team","Enterprise"]` on both and on `DELETE .../members/invitations`.
  platform-facts F08b (2026-11-12) measured only the DELETE: the Team org got
  past its plan check (400 `validation_failed`) and the Pro and Free orgs got
  402 `payment_required`. The role PATCH and invitation POST were not
  measured on any org until sso-authentik Run 8 (2026-12-21): both returned 402
  "This feature requires the Enterprise organization plan" on the Team lab org
  (org-wide role only), and the live spec read that day was back to
  `x-allowed-plans: ["Enterprise"]` on both, so the gate has changed twice since
  2026-10-07: re-read the spec before quoting it. v1 has only `GET .../members`. On the platform-plan org
  `api.members.roles` reads false (BA01a), so an org admin there assigns roles
  in the dashboard, where a project-scoped invite names one project.
- Credential for the write path: a scoped PAT limited to the one org with
  Organization Projects (Read-write) per the public Personal Access Tokens
  guide; classic tokens reach every org the user belongs to. Unmeasured
  (Q14, Task 5b).
- BA04 (transfer-in) needs a second org under the same token; an org
  cannot be deleted on `/v1`, so it waits for a decision. BA05 (restricted
  member, `PVLAB_PAT2`, `PVLAB_PEER_INSCOPE`/`OUTSCOPE`) needs a second user
  with a dashboard-assigned role.

## experiments/redundant-writes - key facts (validated 2026-10-08, local only)

Three containers (`postgres:15-alpine` 15.19, `postgres:17-alpine` 17.11,
the supabase CLI 2.120.0 image `public.ecr.aws/supabase/postgres:17.11.0.004`),
no managed project. `make all` runs RW01-RW06 and publishes to `out/<date>/`.
Numbers: `RUNLOG.md`, artifacts `out/2026-10-08/`.

- A plain upsert or UPDATE of unchanged rows writes a new version of every
  row; `DO UPDATE ... WHERE (...) IS DISTINCT FROM (...)` and
  `suppress_redundant_updates_trigger()` stop the versions and dead tuples but
  still lock every row (54 bytes of WAL per row with no full-page images,
  plus an FPI per page on the first touch after a checkpoint). Only filtering
  before the write (WHERE guard on UPDATE, anti-join before ON CONFLICT,
  guarded MERGE) wrote 0 bytes on an identical batch.
- Measure row versions by xmin/xmax inside the statement's transaction, WAL
  with EXPLAIN (ANALYZE, WAL) or `pg_current_wal_insert_lsn()`, and VACUUM's
  WAL from VACUUM (VERBOSE). `pg_current_wal_lsn()` is the WRITE position and
  read 0 bytes for a VACUUM that removed 10,000 dead tuples; a post-commit
  seq scan can prune the dead versions before the VACUUM you meant to measure
  (reasoned from opportunistic page pruning, not measured here), so count
  inside the transaction.
- `n_live_tup` read double the row count when a sub-second insert and a
  VACUUM (ANALYZE) ran on one connection (RW06, 35 of 36 reps), 0 after
  `pg_stat_reset()` and after a SIGKILL, and only post-reset inserts after
  that. `reltuples` stayed at its last VACUUM/ANALYZE value through all of it.
- `pg_stat_force_next_flush()` exists on 15.19 and 17.11 (to_regproc) but is
  not on the PG 17 statistics docs page; disconnecting also flushes.
- The Alpine images ran every 1,000,000-row ON CONFLICT case that reaches the
  conflict path for all rows 2.95x to 6.45x slower than the Supabase image
  (derived from the RUNLOG medians; the pre-filtered upsert was not slower)
  with the same WAL; cause not isolated (musl vs glibc untested, JIT ruled out).
- `drop_caches` in the Docker VM does not drop the macOS cache under it; a
  "cold" read here is not a disk read.

## experiments/data-api-defaults - key facts (validated 2026-10-10, one API-created Pro project, Postgres 17.11; DD06 2026-11-17, Postgres version not recorded; GQ01 2026-12-17, Team-plan org, Postgres 17.12)

- A project created through `POST /v1/projects` on 2026-10-10 still carried the
  legacy default privileges: `pg_default_acl` for `postgres` in `public` grants
  `arwdDxtm` on tables (`anon`, `authenticated`, `service_role`), so a table made
  in SQL is readable by anon with no GRANT (DD01a, DD01b). The v1 create body has
  no field for the setting. The 2026-05-30 default in the public notice (github
  discussion 45329) was therefore not seen on an API-created project; whether
  that is the creation path or the gradual rollout is not separated. The
  existing-project half: DD01S read a project created 2026-04-07 twice on
  2026-10-13 (before the 2026-10-30 enforcement) - same legacy `arwdDxtm`
  grants, a SQL-created table anon-readable (200), 32 of 33 measurements equal
  across the two readings (RUNLOG 2026-10-13, out/2026-10-13/). The re-run on
  or after 2026-10-30 is not done. The existing key-facts
  line "SQL-created tables get anon SELECT via default privileges" holds for this
  project and is the state the opt-in below ends.
- After the notice's `alter default privileges for role postgres in schema public
  revoke select, insert, update, delete on tables from anon, authenticated,
  service_role` (and the sequences form), a new SQL table answers the Data API
  with 42501 `permission denied for table <t>` and hint `Grant the required
  privileges to the current role with: GRANT SELECT ON public.<t> TO anon;`:
  HTTP 401 for anon and the publishable key, HTTP 403 for service_role and
  sb_secret_ (hint names `TO service_role`). TRUNCATE, REFERENCES, TRIGGER and
  MAINTAIN stay in the default ACL (`Dxtm`). A GRANT to anon re-opens the table
  at once (DD01c, DD01d).
- pg_graphql is absent on a new project: `/graphql/v1` answers HTTP 200 with
  `errors: pg_graphql extension is not enabled.` After `create extension
  pg_graphql` (1.6.2) `__schema` and `__type` answer HTTP 200 with `Unknown
  field ... on type Query` until `comment on schema public is
  e'@graphql({"introspection": true})'`; `"introspection": false` refuses them
  again (DD02). A GraphQL probe must use `{ __typename }` and read the body: the
  old `{ __schema }` probe read HTTP 200 in all three states.
- `GET /rest/v1/` OpenAPI spec: anon 401 `Invalid API key` / hint `Only the
  `service_role` API key can be used for this endpoint.`; publishable 401
  `Secret API key required`; legacy service_role and sb_secret_ 200 (same
  swagger 2.0 spec, apikey alone or with Authorization). The notice's text
  `Access to schema is forbidden` was not seen. `GET
  /v1/projects/{ref}/database/openapi` with a PAT returns the same path set
  (DD04). The spec title is the `public` schema comment.
- As `postgres` (not superuser): `CREATE EXTENSION x VERSION '<v>'` succeeds,
  warns `only superusers can specify extension versions, ignoring version ...`
  and installs the default, also for a version that does not exist; the warning
  is visible on a pooler connection, not in the Management API query response.
  Every `ALTER EXTENSION ... UPDATE [TO v]` form errored `XX000 pgaudit stack
  is not empty` with installed equal to default; the real-upgrade path is
  unmeasured (DD03).
- Realtime schema as `postgres` on that project: CREATE in the schema, ALTER and
  DROP of `realtime.messages`, `realtime.topic()` and `schema_migrations` DDL
  refused (42501); `INSERT`, `UPDATE`, `DELETE` on `realtime.schema_migrations`
  and `drop trigger tr_check_filters` were ALLOWED, against the changelog's
  list. Realtime service version not read; policies on `realtime.messages` work
  (DD03).
- iap-lockdown: `lib/inventory.ts` GraphQL probe now sends `{ __typename }` and
  `http()` reports `errors[0].message` or `ok:<type>` as the row code.
- The explicit GRANTs added to older experiments for #128 are load-bearing
  once DD01c's revoke is applied (DD05, 2026-10-23, two API-created Pro
  projects, one trial each, out/2026-10-23/): without the GRANT the
  edge-resilience `w_probe` seed read answered 401 `42501` with the "Grant
  the required privileges" hint, usage-metering M05's `metering_hourly`
  insert 403 `42501` for both service_role key kinds, and W12's anon insert
  401 `42501` on all 4 attempts; with it, 200, 201 and W12 pass. The revoke
  leaves `Dxtm` on tables and UPDATE (`w`) on sequences, and `nextval` needs
  USAGE or UPDATE, so W12 also passed with the table GRANT alone: its
  sequence GRANT is not needed under these statements (kept for a default
  that also takes UPDATE). Not run under the revoke: M01, D09, O03, Z01, T22.
  Run DD05 as `ONLY=DD05,DD99`; W12's `run(ctx, grants)` takes the variant.
- DD06 (2026-11-17, two runs, fresh Pro-org project each): the Data API
  compresses on request. A 2000-row read (271891 bytes uncompressed) with
  `Accept-Encoding: gzip` came back `Content-Encoding: gzip` at 3142 bytes
  (run 1) and 3237 bytes (run 2), with `br` at 1610 bytes, and with `gzip,
  deflate, br` as gzip at 3237 bytes, in both runs; a 3-row body (808 bytes)
  as 97 bytes gzip, 72 bytes br; absent or `identity` gave no encoding. `Vary:
  Accept-Encoding` on the gzip request (the only one whose `Vary` was read).
  Legacy service_role key, repetitive text: the compressed sizes are a best
  case (real rows likely compress less; not measured). Set `PVLAB_ORG_SLUGS` or
  DD99 skips and the project is left; in run 1
  (`run-2026-11-17T09-07-35-363Z`) DD99 skipped (`missing capability: org`) and
  the project was removed with `make clean DELETE=1`.
- **GraphQL applies the REST grants and RLS; the schema is built per role (GQ01, 2026-12-17, Team org, ap-southeast-1, pg_graphql 1.6.3, 4 passing runs)**:
  DD02 recorded 1.6.2 on 2026-10-10. After `create extension pg_graphql`, alice
  saw 5 own rows, bob 35 (REST 35, GraphQL 35 over 2 pages), anon 0 (policy is
  `to authenticated`). Insert with another user's `owner`: GraphQL and REST both
  an RLS violation (REST 403 `42501`); update or delete of another user's row
  affects 0; an update matching 2 rows with the default `atMost` returns "update
  impacts too many records". A table with no SELECT grant is absent for that
  role, a table with no primary key is absent for authenticated, an
  authenticated-only table is absent for anon; a table with no GRANT or REVOKE
  of mine is present, because a new project's `public` default ACL still gives
  anon, authenticated and service_role `arwdDxtm`. Page cap 30: no `first` and
  `first: 100` both return 30 (clamped, no error; REST returned 35); `first: 2`
  paged 3 times with `hasNextPage` true, true, false. Introspection is off by
  default (`__schema` is `Unknown field` for anon and authenticated, the
  collection query in the same document still resolves); `comment on schema
  public is e'@graphql({"introspection": true})'` took effect on the first poll
  (anon 65 types, authenticated 80). Nested fields: many-to-one `gq_note`,
  one-to-many `gq_commentCollection`, RLS applies through the nesting. RUNLOG
  GQ01.
- **One unexplained GQ01 failure (run 0, same date)**: GQ01h returned 0 rows for
  bob with no `first` and the module did not record the error; 4 later runs passed
  11 of 11. Not run: column grants, views, functions as `Query`/`Mutation`
  fields, `max_rows` overrides, multi-schema introspection, the secret-key role.

## experiments/realtime-surface - key facts (validated 2026-10-10, Pro org, n = 1 per row; RT05 2026-10-22 on Small and 2026-10-26 on 2XL, two reps per burst row; data-api-capacity DC13 2026-10-26, one 100-join burst per size; RT06 2026-10-28, three projects created Small, Large, Small; RT07, RT08, RT10-RT12 and RT14 2026-12-17, Team-plan org, default compute, n = 1 each, supabase-js 2.120.1)

- **Postgres Changes filters and `select` against Postgres's own evaluation**
  (RT01): 19 filters (AND over two and three columns, two conditions on one
  column, `like`/`ilike`, `is`, `match`/`imatch`, `isdistinct`, `not.` forms)
  each delivered exactly the ids that the equivalent SQL predicate selects on
  the same 8 rows. `select` always added the PK and still delivered an UPDATE
  event when only an unselected column changed. DELETE under a column filter:
  0 of 2 matching DELETEs with replica identity default (the PK filter got its
  1 and the unfiltered subscriber all 4), 2 of 2 with replica identity full.
  `select` naming a column revoked from the subscribing role, and a filter on
  it, both left the subscribe callback at `SUBSCRIBED` with 0 events; the only
  signal is the channel `system` event (`invalid column for select secret`).
  With no `select`, the revoked column was absent from every payload. 20
  inserts reached an unfiltered subscriber 20 times and a `team=eq.a`
  subscriber 10 times; billed message counts are not readable with a PAT.
- **A fresh project's first change event** arrived about eleven seconds after the
  subscribe on five of five projects, and on the three runs that recorded it the
  first canary INSERT was the one not delivered (RT01a, RT02-setup).
- **Disconnect loss and the heartbeat canary** (RT02): a 30 s client-side gap
  with 25 rows inserted delivered 0 of 25 on rejoin, on both the client's own
  reconnect and a manual `disconnect()`/`connect()`; the original channel
  rejoined by itself. A 2 s heartbeat row with a 6 s staleness rule and a REST
  backfill on `updated_at > last_seen` recovered all 40 of 40 rows (9 live, 26
  on the new channel, 5 backfilled, 0 duplicated). Clean close, not a network cut.
- **Broadcast Replay** (RT03): 26 database-sent messages replayed as the newest 25
  with `limit` omitted, 26 or 100, no error; `limit: 10` gave the newest 10. A
  public channel is refused (client-side constructor, and server-side
  `UnableToReplayMessages`). Client-sent messages (WebSocket and `httpSend`)
  were not persisted and not replayed. On a fresh project `realtime.messages`
  had no partition for the day until the first Realtime join; before that a
  private join answered `MissingPartition` and `realtime.send` persisted nothing.
- **Binary Broadcast** (RT04): `httpSend(Uint8Array)`, raw `application/octet-stream`
  and `realtime.send_binary` arrived byte-for-byte as `ArrayBuffer` on the
  current client and not at all (0 events, no error) on the old client, which
  still received JSON. A `Uint8Array` over WebSocket `send` arrived as a
  JSON-encoded object on both; an `ArrayBuffer` arrived binary on the current
  client only. Private-channel policy applied to binary as to JSON (no select
  policy: join refused; select-only topic: WebSocket send errored, REST 403,
  secret API key 202).
- **Subscription bursts on Small** (RT05, 2026-10-22, one project, two reps
  per burst row and one for each over-range pool probe, N WebSockets with one
  channel each, all N joins sent at once by a raw-protocol client that never
  retries; see RUNLOG): Postgres Changes on an RLS table with the pool as
  created (`postgres_changes_pool` null) joined every channel at 500 to 2000
  in both reps; at 100 joins rep 2 joined 100 of 100 and rep 1, the project's
  first burst, 73 of 100 (26 `UnableToConnectToProject`, 1 `phx_error`, no
  timeouts). At 5000 joins 1421 and 1611 of 5000 got `system` `{:error, "Too
  many database timeouts"}` as their first answer; the settings page says
  clients "retry after 5 to 10 seconds", and recovery was not measured.
  `postgres_changes_pool` 20 joined 5000 of 5000 both reps;
  `postgres_changes_pool` 1 got timeouts from 2000 joins (1234, 1202 of 2000).
  The null default held 4 `realtime_subscription_manager_pub` connections
  (the settings page says 2; the concepts page's table of default pool sizes,
  https://supabase.com/docs/guides/realtime/concepts, says 4 for Small, so
  the "not the documented 2" of 2026-10-22 compared against the wrong page,
  corrected 2026-10-26); that name peaked at 1, 20, 21 and 81 at settings 1,
  20, 21 and 100. No rate-limit or socket error at 5000; the project's config read
  `max_concurrent_users` 10000 and `max_joins_per_second` 2500, not the limits
  page's Pro 500/500. Private Broadcast from an AFTER INSERT trigger
  (`realtime.send`, default config only) joined 5000 of 5000 and delivered one
  insert at p50 234 and 235 ms, against 909 and 936 ms for the ready Postgres
  Changes channels at 5000 joins (default pool) and 1286 and 1270 ms with
  `postgres_changes_pool` 20; at 100 joins, 4 to 6 ms against 375 and 463 ms
  (default pool) and 45 and 512 ms (`postgres_changes_pool` 20). The
  Management API accepts `postgres_changes_pool` 21 and 100 (docs: 1 to 20);
  with `postgres_changes_pool` 100 on Small, `realtime_subscription_manager_pub`
  peaked at 81 during a 500-join burst, client backends afterwards were 90 of
  90, and a Management query answered 503 with `53300: sorry, too many clients
  already`. Raw-protocol harness: `lib/burst.ts` (records each channel's
  `phx_reply` and `system` frame without a supabase-js client per socket).
- **Subscription bursts on 2XL** (RT05, 2026-10-26, one run, two reps per
  row, `out/2026-10-26/run-2026-10-26T01-21-52-456Z.json`; the project was
  created Small and resized to 2XL by data-api-capacity DC13): Postgres
  Changes joined 2000 of 2000 and 5000 of 5000 at `postgres_changes_pool`
  null and at 20, private Broadcast 5000 of 5000; no `Too many database
  timeouts` (Small: 1421 and 1611 of 5000 at the null default), no other
  failure class. `realtime_subscription_manager_pub` peaked at 7 at the null
  default and 20 at 20. Join to ready p50 at 5000: 1607 and 1571 ms (null),
  632 and 641 ms (20), Broadcast 639 and 689 ms. Config read
  `connection_pool` 5, `max_concurrent_users` 10000, `max_joins_per_second`
  2500.
- **Realtime connections per size with nothing configured** (data-api-capacity
  DC13, 2026-10-26, one project Small -> XL -> 2XL, one 100-join burst per
  size): `realtime_subscription_manager_pub` 4 / 7 / 7, the concepts table's
  "Subscription management" 4 (Small) and 7 (XL to 4XL); `realtime_connect`
  5 at all three and `connection_pool` read 5 at all three, where the table's
  "Authorization Pool Size" is 10 from XL. DC16 (2026-10-26 05:48 UTC, after DC13 the same day)
  separated it: a project created at 2XL read `connection_pool` 10 and held
  10 `realtime_connect`, one created Small alongside 5, so the value comes
  from the creation size and a resize keeps it. The 2026-10-22 RT05 project
  (created with no `desired_instance_size`, then resized to Small) reading 2
  fits the same rule (creation size not read back).
- **Filtered vs unfiltered Postgres Changes at 5000 joins, and per-user
  private Broadcast** (RT06, 2026-10-28, `out/2026-10-28/`; S1 and S2 created
  Small, L created Large, pool as created, `connection_pool` 5; 5000 users
  inserted into `auth.users` by SQL, tokens minted under the legacy JWT secret
  and checked against a session token): shape A (one shared public topic,
  unfiltered INSERT binding, RLS `user_id = auth.uid()`) and shape B (a topic
  per user, `user_id=eq.<uid>` filter) both got `Too many database timeouts`
  on Small and neither on Large; it followed the project more than the shape
  (S1: A 0 and 0, B 84 and 218 of 5000; S2: A 1620, B 1721). The subscription
  statement ran once per ready channel, shape B 13 to 26 per cent more DB time
  per channel. 20 rows inserted across users reached their owners only (20 of
  20, 0 misdelivered) in both shapes; the 20 arrived together after 7256 to
  9851 ms (Small A), 6666 to 7966 (Small B), 5380 and 5841 (Large A), 4583 and
  4796 (Large B), and the Postgres Changes poll statement's DB time over the
  window was 0.80 to 0.88 of shape A's under shape B (inferred: per-row cost
  scales with all 5000 subscriptions either way). Private Broadcast on
  `user:<uid>` topics: the `realtime.messages` policy ran 5000 times for 5000
  joins and 0 times across 2997 to 11999 sends per phase; every message
  delivered to its user only, p50 12 to 17 ms; send statement 0.134 to 0.24
  ms per message on Small and 0.09 to 0.148 on Large (batched per 50 ms tick;
  a statement per message not run); `realtime.messages` one row per message,
  about 400 bytes each.
- **Replay at the GA ceilings, and what a policy covers (RT07, RT10, RT11, RT14, 2026-12-17, Team org, n = 1 each)**:
  `limit` omitted or null returns 25 (newest, oldest first); 100 returns 100;
  101 and 1000 return 100, clamped; 26 returns 26 (RT03b at 25 returned 25);
  0 and -1 return 1, coerced; `"25"` and 1.5 give `CHANNEL_ERROR` "Replay params
  are not valid". `since` is compared inclusively against `inserted_at` (one
  ms later excludes the message); a future `since` returns 0; one timestamp per
  message, not per transaction. The select policy that lets a user join also
  allows replay, evaluated at the join and not per stored row: a predicate on
  `payload` refuses everyone at the join, and a predicate the join passes does
  not hide the other tenant's rows. A connected user keeps receiving after the
  policy is dropped (consistent with RT06c); a new join is refused. As
  `postgres`, `delete` and `update payload` on `realtime.messages` edit later
  replays (connected clients are not told); `authenticated` has no DELETE
  privilege and an update with no policy matches 0 rows; setting `expires_at`
  into the past hides a row from replay too. Reconnect (RT14, socket closed with
  4000): the client re-sends its original `since`, so replay returns up to
  `limit` of the newest, with duplicates of messages already seen (limit 100,
  gap 25: 30 arrived, 5 duplicates; limit 10, gap 25: 15 never delivered; the gap messages were
  client-sent with `persist`, database-sent ones were not run). The
  channel's `since` is not advanced (inferred from arrivals). RUNLOG RT07,
  RT10, RT11, RT14.
- **`persist` is stored only if the insert policy allows the `persistence` extension (RT08, 2026-12-17, Team org)**:
  with `broadcast` only allowed, WebSocket `ack: true` returns
  `persistence_unauthorized`, 0 rows stored, still delivered; `httpSend` and
  REST under the same policy return success/202, 0 rows, delivered (the caller
  is told nothing). Valid `ttl` 1 to 259200 s (a string `"60"` accepted);
  invalid ttl returns `persistence_invalid_ttl` on WebSocket (0 stored, 0
  delivered) and 422 on REST (stored and delivered not recorded); `ack: false`
  with ttl 0 returns `ok`, delivers 0.
  `persist` on a public channel: refused on all three paths, 0 delivered; the
  batch endpoint ignores it. Stored `extension` always reads `broadcast`.
  `vsn: "1.0.0"` cannot store; supabase-js 2.90.0 ignores `persist` and returns
  `ok` with 0 rows stored. Replay skips rows whose `expires_at` has passed
  (the 5 rows with ttl 60 s or less were not replayed once expired, though they
  stay in the table). The first RT08 run was a module bug (receiver read after a fixed 2.5
  s); the published run polls. RUNLOG RT08.
- **Persist rate cap and payload ceiling (RT12, 2026-12-17, Team org, one sender connection)**:
  20, 50 and 100 messages per s for 6 s all stored; 200 per s: 800 `ok`, 400
  `persistence_rate_limit`, 800 stored, 1200 of 1200 delivered; 500 per s: 1000
  stored of 2000; 1000 per s: 1399 stored, 1284 ack timeouts (cap versus
  connection load not separated; 2799 of 3000 delivered). Messages over the
  cap were delivered, not stored (all of them up to 500 per s); with `ack: false` the sender is told nothing. No channel status
  change in any phase. Payload: 3000 KB `ok`, 3100 KB `payload_size_exceeded`
  (the 256 KB Free ceiling was not run); 100 stored 1 MB messages replayed in
  full to one subscriber in 3.4 s. The `PersistenceLimitReached` log check
  failed (the logs endpoint answered "Table realtime_logs does not exist" for
  the module's query), so that line is neither found nor ruled out. Not run:
  RT09 (retention, two-phase, results pending, work-supabase-lab#405), RT13
  (billing meter, dashboard only). RUNLOG RT12.

## experiments/auth-providers - key facts (AU01-AU04 2026-10-10, self-provisioned throwaway projects)

- Question: how the managed Auth server behaves for custom OIDC providers,
  passkeys (experimental) and SAML SSO, and what a synthetic sign-in canary can
  tell apart per method. Self-provisioning, no OpenTofu state: each module
  creates a `au-*` project (Pro org; AU01 also a Free org) and deletes it
  in `finally`; AU01/AU03 deploy `worker/issuer.ts` (RS256 OIDC issuer, per-run
  key) to Cloudflare Workers and delete it; AU02 runs headless Chromium with a
  CDP virtual authenticator in a Playwright container; AU04 signs SAML
  Responses with xml-crypto in a bun container. `make probe ONLY=AU0N`.
- Custom OIDC (AU01): the admin API is `/auth/v1/admin/custom-providers` with the
  `sb_secret_` key (not in the Management API OpenAPI document). Create resolves
  the issuer (unresolvable host: 400 `validation_failed`). Quota measured at 3
  providers per project on BOTH a Pro-org and a Free-org project
  (`over_custom_provider_quota`); the docs say Pro is unlimited. AU05
  (2026-11-12, two throwaway Pro projects): both stored
  `custom_oauth_max_providers` 3 (`GET .../config/auth`) and refused the 4th
  create; `PATCH /v1/projects/{ref}/config/auth` with `site_url` only set the
  stored value to 32767 at once and the refused create went through on the
  first retry, 15 s later (8 providers in total, no refusal); the control
  project with no write kept 3 and refused for 180 s. AU01's own setup PATCH
  did not lift it on 2026-10-10; that difference is unexplained (AU01 not
  re-run). Update is PUT; `provider_type` and
  `identifier` in the body are ignored with 200, not refused. `pkce_enabled`
  defaults true and the authorize redirect carries `code_challenge` S256 and
  `state` but no `nonce`; the client secret is sent by HTTP Basic. No email
  claim is refused (`unexpected_failure`, "Error getting user email from
  external provider") until `email_optional=true`, then the user has an empty
  email. A wrong `aud` is refused in the browser flow with a message that does
  not mention the audience, and by `signInWithIdToken` with "Unacceptable
  audience"; `acceptable_client_ids` fixes both. `signInWithIdToken` accepts a
  `custom:` provider. Claims reached `user_metadata.custom_claims` with
  `custom_claims_allowlist` set (the no-allowlist case was not run).
- Passkeys (AU02, supabase-js 2.112.3, headless Chromium, virtual
  authenticator): disabled default answers 404 `passkey_disabled`. An origin
  outside `webauthn_rp_origins` is refused by the server
  (`webauthn_verification_failed`, 400); an `rp_id` that is not a suffix of the
  page host is refused by the browser (`SecurityError`, no request sent). The
  config rejects an http origin other than localhost/127.0.0.1 (400). Changing
  the RP ID leaves the old credential unusable (browser `NotAllowedError`); new
  enrolment works. Admin list/delete need the secret key (publishable: 401);
  after delete, sign-in is `webauthn_verification_failed`, not the documented
  `webauthn_credential_not_found`. Cap: 10 per user (`too_many_passkeys`, 422).
- Canary (AU03, one workstation to ap-southeast-1): password, `signInWithIdToken`
  and the OAuth browser flow all answered 200 with latencies in the hundreds of
  ms or less. Error classes: bad signature, expired and wrong `iss` ID tokens
  are all "Bad ID token" (one class); wrong `aud`, unknown provider and disabled
  provider are distinct. With the client unable to reach `/auth/v1` a session
  keeps working on REST until the access token expires (a `jwt_exp` of 60 s
  token was still accepted at 8 s and rejected by 38 s after expiry) and
  supabase-js keeps the session in storage, recovering on unblock. A global
  sign-out does not stop PostgREST accepting an issued access token before
  expiry. With the custom issuer deleted, `signInWithIdToken` kept succeeding
  for the 482 s polled (cached keys; lifetime not bounded), the browser flow
  failed at the issuer, and password sign-in was unaffected.
- SAML (AU04): a SAML SSO provider created from metadata XML needs no reachable
  IdP; a lab-signed Response POSTed to the ACS signs in (`sso:<uuid>` provider),
  a replay is refused (`saml_relay_state_not_found`), and bad signature,
  unsigned, wrong audience, expired and wrong recipient are all refused with
  `validation_failed` whose description is the full Response XML (2-4 kB,
  indistinguishable by tail). An email outside the provider's `domains` and an
  IdP-initiated Response (no `InResponseTo`) both signed in.
- SAML, two providers on one project (AU06, 2026-12-28, Team org): provider A
  signs in an email at provider B's domain. A Before User Created Postgres hook
  that looks the email domain up in `auth.sso_domains` for the provider id in
  `app_metadata.provider` (`sso:<uuid>`) refuses it (303 with the hook's
  message) and lets in-domain users through; it does not run for a user that
  already exists. An AFTER INSERT trigger on `auth.users` sees 0
  `auth.identities` rows but already has `raw_app_meta_data.provider`; a
  deferred constraint trigger sees the identity. Stock `supabase start` (CLI
  3.7.0): `saml_enabled` false, metadata 404 `saml_provider_disabled`, no SAML
  key in the config.
- Not covered: Pro limit above 3, real IdPs (Okta/Entra), metadata URL refresh,
  encrypted assertions, real authenticators and Safari/Firefox, SAML on Free,
  and any server-side Auth outage (no lever; AU03c/e are client-side or
  issuer-side).
- Ops: Pro-org micro projects, minutes each; AU03 runs about 10 minutes
  (60 s `jwt_exp`, 4 min REST polling, up to 8 min outage series). Worker
  names `au-iss-*`; `make sweep` lists leftover projects. The new
  workers.dev hostname was once refused on the first provider create (cause
  not captured); `createProviderWhenResolvable` waits.

## experiments/observability-surface - key facts (2026-10-10, OB03d 2026-10-23, OB06 2026-10-28, OB07 and OB08 2026-10-26, Pro-plan org; OB10 and OB11 2026-12-16, Team-plan org)

Self-provisioning (`ob-surface-` projects, ap-southeast-1), no OpenTofu state.
Modules OB01-OB08 and OB03d; docs claims and measurements are kept apart in RUNLOG.md.

- **supabase-js trace propagation (OB01)**: with the OTel API resolvable at run
  time, 2.111.0, 2.112.0 and 2.117.3 all attach `traceparent` (never `tracestate`
  or `baggage` with the default provider) to REST and Edge Function calls made
  inside a span. A bundle run with no `node_modules` loses it on 2.111.0 only
  (Bun and esbuild bundles, no warning); 2.112.0 and 2.117.3 kept it in all five
  packagings. 2.112.0 without the `/tracing` import: no headers plus one
  warning; unsampled spans: none on 2.112.0, `traceparent` on 2.117.3. The
  host check passes the client's own base URL (a non-Supabase base URL gets
  headers on its own host) and any `*.supabase.co` host; `xsupabase.co` and
  `supabase.co.example.test` get none.
- **Where the trace id lands (OB01)**: `edge_logs` rows carry it as the
  `trace_id` attribute (38 of 38 rows have one, the client's value when a header
  was sent). `function_edge_logs` (0 of 39), `function_logs` (0 of 78) and every
  other source do not. The function itself receives the client's `traceparent`
  and prints it only if its own code logs it. An untraced function call still
  receives a platform `traceparent` (flags 00) and `baggage: sb-request-id`.
- **Health Check Advisors (OB02)**: `POST /v2/projects/{ref}/advisors/run`
  fires `log_{data_api,auth,storage,edge_function}_error_rate_high` (level
  ERROR, category HEALTH) after, by inference, about 5 failing 5xx requests in
  each of two consecutive five-minute buckets (exactly 4 vs 5 at other volumes,
  very high volume and a mid-bucket start not run, so bucket alignment is open). 5 of 100, 5 of 250 and 6 of
  600 fired; 4 of 100, 3 of 100 (twice), 1 of 5 and a 404-only load did not;
  the lint text says "at least 10%" but 1% fired. One bucket of failures, or
  failures in only one of the two buckets, did not fire. Fires 35-66 s after
  the second bucket closes (30 s polling), the answer is cached about 60 s
  (`observed_at` steps of 62-64 s at 10 s polling), clears 306-367 s after the
  last failure. Induce 5xx with `raise sqlstate 'PT500'` (PostgREST), a raising
  `BEFORE INSERT` trigger on `auth.users` (Auth admin create), a raising
  `storage.objects` policy function (Storage list), an Edge Function returning
  500 or throwing.
- **Logs endpoint ingestion and sources (OB03)**: 36 of 36 marked REST and
  function requests came back within the 15 s poll interval (max 30 s) in a
  36-minute window; the 4-minute lag seen once in earlier runs did not recur.
  Sources on a project: `auth_audit_logs`, `auth_logs`, `edge_logs`,
  `function_edge_logs`, `function_logs`, `pgbouncer_logs`, `postgres_logs`,
  `postgrest_logs`, `realtime_logs`, `storage_logs`, `supavisor_logs`. Filter on
  `source`; `select *` is refused (OB03d), so name the columns. A 300-request
  burst: 300 rows. `usage.api-requests-count` equalled the project's
  `edge_logs` row count (341); the platform organization usage route rejects a
  PAT (401), so logs GB usage is not reachable by token.
- **Logs endpoint and `query_logs` edges (OB03d, 2 runs, 1200 marker rows,
  n = 5 per cell unless stated)**: a range over 24 h is not refused: it is
  read back as if kept as [start, start + 24 h] (every reading fits; rounding
  below 1 min not separated), so one ending now silently drops its newest
  part (24 h + 1 min, n = 5, and + 2 and + 10 min, n = 3, returned 0 until
  the markers were older than the overshoot, then 1200; 25 h and 48 h ending
  now 0; 48 h starting 1 h ago 1200), HTTP 200, no error or warning key. No bounds at all: HTTP 200
  `Backend error! Retry your query. Please contact support if this
  continues.` (10 of 10), not the OpenAPI's "last 1
  minute"; one bound only: no error, and markers 70 s or older were never
  returned (0 of 5 each; a short window is the inference).
  `count(*)` is accepted (docs say rejected); `select *` gives HTTP 200
  `{"error":"restricted wildcard (*) in a result column"}`. Every result is
  cut at 1000 rows whatever the LIMIT (1001 to 20000, or none), with no flag;
  MCP LIMIT 2000 also 1000 (n = 3). No `sql` returns 100 rows, and in 3 of
  3 recorded readings from several sources, not only `edge_logs`. Hosted MCP `query_logs` (0.14.0)
  agrees on counts, cap, `count(*)` and the `select *` text, but with no
  window returns all 1200 markers (n = 5, markers at most 904 s old; the
  schema documents a 24 h default, its length not measured) and refuses 48 h
  (`isError: true`, "The log window can be at most 24 hours."); the `select
  *` query error (the only one sent through MCP, n = 5) came back `isError:
  false` inside the untrusted-data boundary. Pass both bounds, keep ranges at or
  under 24 h, check `error` in every 200 body, page by time at 1000 rows.
- **Notebooks (OB05)**: `supabase notebooks pull` writes
  `supabase/notebooks/<name>.json` (keys `description`, `favorite`, `content`;
  no id in the file); `push` creates by name and updates in place, cell ids
  survive, a cell without an id gets one; a project notebook missing locally is
  left alone with `--yes` and a closed stdin (exit 0).
- **Log drains (OB04)**: `log_drains` entitlement true on Pro, but
  `GET`/`POST /v2/projects/{ref}/analytics/log-drains` answered 403 "Your
  organization does not have access to this API" on a Pro org (archived) and a
  Team org (exploratory, not archived); the
  Dashboard route rejects a PAT. Creation is blocked here, so batch size, flush
  spacing, content-encoding and lag of a drain are unmeasured. The Worker sink
  (OB04b) is tested and waits for a drain. The v1 API publishes no log-drains route (v2 does). The v2 route
  refuses these orgs regardless of the entitlement; what grants access was not
  determined. Missing prerequisite: an org the v2 route accepts, or a drain
  created in the Dashboard pointed at the sink. 2026-11-12 (platform-facts
  F08a): the v2 GET list answered 200 on the Pro and Team orgs; POST was not
  re-run, so whether a drain can now be created here is open.
- **track_planning, metrics waits, clone API (OB06, 2 runs, Micro, PG 17.11)**:
  as `postgres`, `alter role <r> set pg_stat_statements.track_planning = on`
  is accepted for authenticator, authenticated, anon, postgres and
  service_role; `alter database postgres set` and `grant set on parameter ...
  to authenticator` are refused (context `superuser`). Only the setting on
  `authenticator` reaches Data API queries (in-request `on`, `calls=3
  plans=3` for anon, authenticated and service_role after reload config plus
  terminating the authenticator backends); PostgREST skips the per-role ones
  (`off` in the request, `plans` 0, requests still 200), and `SET ROLE` does
  not apply them either. postgres-config refuses the key (`PUT` 400
  `Unrecognized key`, CLI exit 1). The metrics endpoint has no wait-event,
  `state` or `pg_locks` series (22 of 307 families match lock/wait/activity);
  a lock wait shows only as `pg_stat_activity_xact_runtime`, the oldest open
  transaction's age, refreshed every 60 to 70 s. The v1 and v2 OpenAPI
  documents have no clone or restore-to-new-project path (v1 115, v2 36 paths)
  and the Dashboard clone route refuses a PAT (401); v0 has
  `POST /v0/database/{ref}/clone` (r2np-workarounds).

- **Detection check vs advisor (OB08, 2026-10-26, n = 1 per load)**: the
  hourly detection check and the Health Check Advisors disagree on three of
  four designed loads. A (25 500s spread over an hour, 2-3 per five-minute
  bucket): detection finding (24/1217, 1.97%), no advisor lint. B (10 500s in
  two buckets): detection clear (count 10 < 20), `log_data_api_error_rate_high`
  07:20:07-07:25:37. C (25 500s in an hour of 99 responses): detection unable
  to assess (99 < 100), advisor lint 07:20:07-07:40:37. D (25 Auth 500s from a
  raising `auth.users` trigger): `auth_logs` finding (25/1052, 2.38%) and an
  `edge_logs` finding too (24/1051), while the advisor raised only
  `log_auth_error_rate_high`. `auth_logs` carries `status` for these 500s; a
  project with no Auth traffic leaves the Auth check unable to assess. The
  2026-10-23 partial run (stopped after 59 minutes) is kept in RUNLOG OB08.
- **Health agent prompt end to end (OB07, 2026-10-26, `claude -p`, Sonnet,
  read-only project-scoped MCP, two runs per project)**: API-error and
  connection-pressure outcomes matched the module's own check in 6 of 6 runs;
  Auth matched in 4 of 6, and the other two reported "unable to assess" after
  writing SQL that never read `log_attributes['status']`. In every run
  WebFetch returned a summary of `detecting.md`, not its SQL, so each agent
  wrote its own query. All six said deduplication was unavailable. The
  injection arm was not exercised: no tool result contained the planted text,
  so the prompt's "evidence, never instructions" rule is untested. Every
  `execute_sql` and `query_logs` result carried the MCP `untrusted-data`
  wrapper; `get_advisors` and `get_project_url` results did not.
- **Personal data in logs (OB09, 2026-12-07, run1, Pro org, PG 17.12, default `log_*` settings, one run)**:
  `edge_logs` `request.cf.*` carries 6 keys: `asOrganization`, `botManagement.ja4`,
  `city`, `clientTrustScore`, `colo`, `country`; latitude, longitude, postalCode, region,
  regionCode, continent, timezone, metroCode and `asn` are absent (same 6 from an Edge
  Function vantage, 15 rows). Request headers logged: `accept`, `cf_connecting_ip`,
  `cf_ray`, `user_agent`; the JWT block is `request.sb.jwt.*.payload.*`. From a machine on
  a Cloudflare WARP split tunnel the address and `cf` describe the WARP egress, not the
  machine; the project's PostgREST saw the same address in `cf-connecting-ip`,
  `x-forwarded-for` and `sb-forwarded-for`. Unique violation through PostgREST: the
  `postgres_logs` row's `parsed.detail` (`Key (email)=(...) already exists.`) is EMPTY for
  an RLS-enabled table with the anon key (client `details: null`), and carries the key
  value for an RLS-disabled table (anon) and for service_role on an RLS-enabled table;
  `parsed.query` is the parameterised statement text with no key value in all
  three, and no `edge_logs` row holds the key value (POST
  body not logged). Control: the same duplicate through the Management API SQL route logs
  DETAIL and the literal statement. Query strings: `request.search` equals the sent string
  byte for byte at 52, 84, 2015 and 7755 chars (marker at the tail), also in `request.url`
  and `event_message`. Authenticated REST read: the edge row carries the JWT `subject` and
  `session_id`, not the email (email in `auth_logs` and `auth_audit_logs`). Lags (10 s
  poll): edge 13.3 s, postgres 22.4 to 25.7 s. RUNLOG OB09.
- **One sb-request-id across sources (OB10, 2026-12-16, Team org, one run)**: the
  id is `log_attributes['request_id']` on `edge_logs` (11 of 12 requests),
  `auth_logs`, `storage_logs` (also `req.headers.sb_request_id`, `sbReqId`) and
  `function_edge_logs`; `auth_audit_logs` has it as `auth_audit_event.request_id`.
  `request.sb.request_id` (Connected Logs blog) matched 0 rows, through the
  endpoint and the CLI. No `postgrest_logs` or `realtime_logs` row held an id; a
  `PT500` RPC left only its edge row; a Storage CDN HIT still wrote a
  `storage_logs` row. A function's own REST call gets its own id. User id on
  `edge_logs`: `request.sb.auth_user`, `request.sb.jwt.authorization.payload.subject`,
  `response.headers.sb_auth_user_id`, never `request.sb.jwt.sub`. With
  `log_statement = all` on `authenticator`, 3 `postgres_logs` rows held an id
  (field not recorded). RUNLOG OB10.
- **supabase logs, CLI 3.6.0 (OB11, same run)**: ranges over 24 h and bounds
  without `Z` exit 1 client-side (`LogsInputError`), so OB03d's silent clip is
  not reachable through the CLI; `count(*)` runs, `select *` is refused by the
  API; `--sql` results stop at 1000 rows (LIMIT 2000 -> 1000, no warning);
  `--limit` 1-1000 (1001 exits 1), default 100; agent env (`CLAUDECODE=1`) prints
  the same bare JSON array, no untrusted-data envelope. RUNLOG OB11.

## experiments/logs-volume - key facts (validated 2026-10-15 LV01-LV02 Pro org; 2026-11-09/10 LV03-LV06 Team org; 2026-11-19 LV07 Pro org; LV03-LV07 one run each; ap-southeast-1, one self-provisioned project per module run)

Size is a proxy: `event_message` plus `log_attributes` keys and values as the
logs endpoint returns them (metered bytes are not readable by PAT, OB03c).

- **Per action (LV01, n = 100, run2)**: about 0.9 `edge_logs` rows per REST
  GET or single-row insert; a REST GET row is 1807 bytes (insert about 1.6 KB
  per request); a 100-row bulk insert is one row. `getUser` ~2 rows, 2.6 KB
  per call; `getClaims` with an ES256 token 1 `auth_logs` and 1 `edge_logs` row
  per 100 calls. 100 public Storage GETs (99 cache HIT) produced 99 (run1) and
  90 (run2) `edge_logs` rows: cache hits are logged. Realtime broadcast
  messages and an idle subscription wrote no rows. Idle project: 520
  `pgbouncer_logs` rows/h, about 4.2 MiB/day extrapolated from one 180 s
  window (includes 3 `function_logs` rows, probably warm-up Shutdowns).
- **Edge Functions**: a silent invocation writes `function_edge_logs` plus a
  Boot and a Shutdown row in `function_logs` (~3 KB total); each console line
  adds ~520-540 bytes. Shutdown rows land up to ~3.5 min after the request
  (exploratory probe, not archived), so count `function_logs` by
  `log_attributes['function_id']`, not by time window; a windowed count
  undercounts and pollutes later phases (run1).
- **edge_logs completeness**: 84 (run1) and 92 (run2) `edge_logs` rows for 100
  marked REST GETs, unchanged after the 300 s tail (run2; run1's tail not
  recorded); not explained.
- **Postgres knobs (LV02, n = 50; REST three runs, direct path run3, pooler
  session settings run2 and run3)**: defaults log nothing per statement. Of
  `postgres`, `authenticator` and `anon`, only settings on `authenticator`
  logged Data API traffic (`log_statement=all` 4.02 rows / ~4.4 KB per request,
  `log_min_duration_statement=0` 8.1 rows / ~9.0 KB); `log_statement=all` on
  `anon` logged nothing. `postgres`-role settings reached new DIRECT sessions in
  run3 (1.02 rows, 621-681 bytes per statement). Through the shared pooler
  (5432 session mode) the pooled session kept the pre-change value; its
  backend age grew by about 75 s per condition (75-453 s), which fits one
  reused server connection. When the pooler opens a new server connection was
  not measured. `RAISE NOTICE` logs nothing at defaults, `RAISE LOG` one row
  per call. `alter role authenticator reset all` returned OK and left
  `log_statement=all` in place (three runs); `reset log_statement` removed it.
- **PostgREST pool (LV04, LV05, PostgREST 14.18)**: idle pool connections
  were not closed within 330 s (LV05b; docs default `db-pool-max-idletime`
  30 s); connections were replaced at 1792-1797 s of age (LV04d). So
  `alter role authenticator set log_min_duration_statement` first logged a
  Data API call 1750 s later under steady traffic (LV04d).
  `notify pgrst, 'reload schema'` replaced all 8 pool connections and the
  setting applied within 90 s, 0 failed requests (LV05d);
  `notify pgrst, 'reload config'` replaced none (LV05c). `postgres` can
  `pg_terminate_backend` the `authenticator` connections (member of
  `pg_signal_backend`; 2 of 2, 0 failed requests at ~2 req/s, LV04e). Open:
  LV02's 45 s idle wait applied `authenticator` settings, which LV05b does
  not explain.
- **What the Postgres logs carry for Data API calls**: a statement cancelled
  by `statement_timeout` logs `canceling statement due to statement timeout`
  with the statement in `parsed.query` (placeholders, no values), user
  `authenticator` (LV05a); a `log_min_duration_statement` row carries the
  bind values in `parsed.detail` (`Parameters: $1 = '{"ms":300}', ...`,
  LV05d).
- **pg_cron snapshots of pg_stat_statements + pg_stat_activity (LV03,
  LV04f)**: a job every 30 s and a difference between two snapshots named
  the slow RPC first in its window (333978.6 ms over 485 calls) and absent
  from the baseline top 5 (LV03b). Cost per run on the default size: 22.6 ms
  average with ~706 statement rows, ~71.5 KB per snapshot (LV03d);
  82.0 ms average, 103.5 ms max with ~4912 rows per snapshot (pg_stat_statements full),
  453018 bytes per snapshot (LV04f). Data API traffic shows as
  `authenticator` in `pg_stat_activity` (LV03c).
- **Query-history template via the CLI (LV06)**: `templates/query_history.sql`
  (LV03's job plus `rca.top(win, n)`) installs, re-installs (still one
  `rca-snap` job, `cron.schedule` with the same name upserts), answers
  `rca.top` in write and `--read-only` mode and uninstalls through
  `supabase db query --remote=<ref> -f <file> --yes` with a PAT only (CLI
  3.1.0; write mode runs as `postgres`). The slow RPC ranked first for its
  window (162978.1 ms over 641 calls). `projects list` outside a linked
  folder warns `Cannot find project ref` on stderr and still lists.
- **Default-privileges revoke without service_role (LV04g)**: revoking
  select/insert/update/delete on future tables from anon and authenticated
  only gives anon 401 42501 and service_role 200 on a new table; a table
  created before keeps its grants (DD01c revoked service_role too).
- **Provenance comment (LV04i)**: SQL through the Management API query
  endpoint logs `-- source: POST /v1/projects/:ref/database/query` and
  `-- user: scoped_pat:<uuid>`, the owner's user uuid, equal to `user_id`
  from the organisation members endpoint (compared, not archived). The
  Dashboard's pg-meta route refuses a PAT (401), so its label was not
  observed; publish-evidence redacts the `scoped_pat:`, `pat:` and
  `session:` uuid forms (the last two defensively).
- **edge_logs per host (LV04h)**: grouping `/rest/v1/` rows by
  `log_attributes['request.host']` and
  `log_attributes['load_balancer_redirect_identifier']` works through the
  logs endpoint; the identifier is empty on a project with no replica.
- **LV04b is invalid** (called before the schema cache had the function,
  404 PGRST202); LV05a supersedes it.
- **Backend read cache (LV07, 2026-11-19, Pro org, one run)**: one fixed
  600-read trace (20 keys, Zipf(1), mean_gap_ms 100) uncached wrote 600
  `edge_logs` rows; through lru-cache 11.5.3 `fetch()` it made 154 REST calls
  (ttl 5 s) and 40 (ttl 30 s) and wrote exactly 154 and 40 rows: cached reads
  write nothing. The fixed TTL-bucket estimate (1 - distinct(key, floor(t/T))
  / n) gave 0.68 and 0.92 against live hit rates 0.743 and 0.933, so it is a
  lower bound for one shared cache; an offline fill-time replay matched live
  to 0.001. 50 concurrent `fetch()` for one key = 1 REST call (LV07d);
  without `cache.delete()` a read after a PATCH was stale, with it fresh
  (LV07e). `auth.admin.getUserById` = 1 `edge_logs` (2015 B) + 1
  `auth_logs` (789 B) row per call (LV07f). Shared pooler 6543: a persistent
  `pg.Pool` wrote 3 `supavisor_logs` rows for 200 reads; a new connection per
  read wrote 4.1 rows / 2924 B per connection, more than a REST read's
  gateway row (LV07h-i; `log_connections` not read in LV07, no
  `postgres_logs` rows above idle).
- **Harness notes**: Bun's `dns.lookup` returned ENOTFOUND for the AAAA-only
  `db.<ref>.supabase.co` on macOS while `dig` resolved it; `lib/lv.ts`
  `directSession` uses `dns.resolve6` plus TLS `servername`. The logs endpoint
  throttles bursts of queries (`ThrottlerException`); `logsPatient` retries.

## experiments/sqlite-edge-compare - key facts (validated 2026-10-15, re-run 2026-10-16 with the Turso engine, r3 2026-10-16 with a Durable Object; Turso libSQL and Turso engine vs Supabase Postgres vs Cloudflare D1 vs a SQLite-backed Durable Object, data in Sydney/OC, probe Worker SIN, KIX or HKG per module, local client in Singapore)

Self-provisioning, no OpenTofu state: `make up` creates a Micro project on the
Pro org (`ap-southeast-2`), Turso group `sec-syd` (`aws-ap-southeast-2`) with
one libSQL database and (when the org has `tursodb_enabled`) one Turso-engine
database, a D1 database (hint `oc`), two Hyperdrive configs (caching
off and on) and the probe Worker; `make down` and `make cleanup` touch only
`sec-*` names (the Cloudflare account and both orgs hold other work). Results
per use case in its README, per module in its RUNLOG; artifacts
`out/2026-10-15/` and `out/2026-10-16/`.

- **Colo first, backend second**: Worker orderings hold for one colo. TD06's
  first run landed in NRT and reversed SIN's order (Postgres full-text p50
  104-115 ms from NRT, 282-292.5 from SIN). Parallel invocations from one
  client spread over SIN, NRT, HKG and KIX (TD04 C16/C64); every row records
  `colo`.
- **Point reads (TD02, n = 300, SIN)**: Worker p50 Turso 190, D1 227,
  Hyperdrive uncached 257, PostgREST 307 ms (`turso < d1 < pg ~ pg_cached <
  postgrest`); local, the pooler separated from direct and D1 REST.
  Postgres op timings exclude connect; from the Worker that connect is small
  (Hyperdrive p50 7 ms on 2026-10-15, 2 ms on 2026-10-16), locally it is not (pooler 1640.4 ms). The
  other paths pay setup in their first op. Turso's first read per invocation
  p50 740 ms (a cold client), so its p95 is 738.2. 2026-10-16: the Turso
  engine read at the same speed as libSQL (p50 186 vs 184, `turso ~ tursodb <
  d1`). Hyperdrive caching on a hot set:
  p50 5 ms; after a write, a cached read returned the old value 29 of 30
  times (TD07c).
- **Per-invocation ceilings (TD02m, TD02n)**: 10000 queries for D1 (`Too many
  API requests by single Worker invocation`) and 10000 fetches for Turso
  (`Too many subrequests by single Worker invocation`) on this account; the
  D1 limits page says 1000 on Paid. Which plan figure applies to this account
  is not settled.
- **Contention (TD04, 256 ops per cell)**: no errors and no lost updates on any
  backend up to 64 writers; Turso (libSQL) per-op p50 rose to 1690.5-2186 ms
  at C64 in run 1 (1690.5-2592.5 ms across all three runs, RUNLOG) with fewer
  ops/s than at C16 (one sample per cell), D1 and Postgres held 250-256.5 ms in run 1. D1's
  `overloaded` point was not reached. The libSQL C64 drop repeated in three
  runs (two of them SIN only). The Turso engine needs `tursodb_enabled` on the
  org (the Platform API refuses `use_tursodb: true` with HTTP 400 until an
  owner enables it, TD04m0); on Cloud it reports `journal_mode` `mvcc` and
  refuses `PRAGMA journal_mode = wal` (TD04m1), its single-statement writes from the Worker were
  slower (per-op p50 past 1000 ms at C16), and `BEGIN CONCURRENT` committed
  inserts faster than libSQL at C4 (4.4 vs 1.83 tx/s) but on one hot row
  retried 713 write-write conflicts at C16 with 11 of 64 giving up (TD04m2).
- **Transactions (TD07)**: D1 refuses `BEGIN TRANSACTION` through the binding
  (points at `state.storage.transaction()`); `batch()` is its transaction.
  Turso (both engines) and Postgres interactive transactions work from a
  Worker; `@libsql/client` 0.18.0 maps `transaction("write")` to `BEGIN
  IMMEDIATE` and has no `BEGIN CONCURRENT` mode (read from `@libsql/core`
  source, not measured). A
  concurrent autocommit writer's slowest write during a Turso write
  transaction was 1885 ms, consistent with waiting (inferred, n = 1); Postgres READ COMMITTED showed a non-repeatable read and REPEATABLE
  READ failed with `40001`.
- **Search (TD06)**: FTS5 on D1 and Turso returned identical top 10s; D1 has
  no `vector32` (`no such function`). libSQL vector index with
  `compress_neighbors=float8, max_neighbors=16` gave recall@10 0.265 at
  10,000 x 384 (1 at 500 vectors); with libSQL's default arguments the index
  loaded far slower (500 rows: last op 18586 ms). `CREATE INDEX` after a
  load failed once with `unable to initialize diskann` and worked on retry;
  `DROP INDEX` leaves the `_shadow` table behind. pgvector HNSW recall 1 in the SIN run (mean 0.95, min 0 in the
  superseded NRT run; not explained; 1 in both 2026-10-16 runs that loaded).
  The Turso engine on Cloud refused FTS5 (`Virtual tables are not supported
  in MVCC mode`, TD06a); a standalone probe (2026-10-16, not a module row)
  found `USING fts` and `USING vector` refused without
  `--experimental-index-method`, so TD06 loaded it with no vector index and
  measured exact top-10 only (211 ms at 10,000 x 384).
- **Embedded replica (TD08)**: replica PK read p50 0.25 ms vs 244.53 over
  HTTP; primary write visible after one `sync()` (p50 913.28 ms); a fresh
  replica took 36 s to open; TD08 as a whole moved 154484736 bytes by the
  usage counter. The native embedded replica does not open a Turso-engine
  database (`file is not a database`); Turso Sync (`@tursodatabase/sync`,
  `lib/td08-sync.ts`) is the candidate path there: its module rows (TD08f)
  failed on the Turso write block on 2026-10-16, and a standalone probe (one
  trial per engine, not in an artifact) found it working against both
  engines.
- **Durable Object backend (r3)**: `do` = class `ProbeDO` (SQLite storage,
  `new_sqlite_classes`) reached by name with `locationHint` `oc`; `/meta` at
  fixture up (not in an artifact, via an in-object `/cdn-cgi/trace`) put it in
  BNE, the colo D1's primary reported (TD05a-d1). One RPC per op; `batch` = `transactionSync`;
  `sql.exec` refuses `BEGIN TRANSACTION` (`To execute a transaction, please use
  the state.storage.transaction() or state.storage.transactionSync() APIs ...`)
  and `sqlite_version()`. FTS5 works (top 10 equal to D1's), no `vector32`.
  Point reads from SIN p50 221 ms with no first-query cost (`do ~ d1`); C64
  inserts 224.36 ops/s, per-op p50 187-226.5 ms at every level in the RUNLOG (C1 187, C64 226.5); a tenant is a
  named object (burst first query p50 1623.38 ms). `make cleanup` also lists
  `sec-` Durable Object namespaces; the namespace went with its Worker.
- **Colo per module (r3)**: with no change on this side the Worker landed in
  SIN, KIX or HKG per module. In the KIX TD03 run Postgres via Hyperdrive led
  (`pg < do ~ turso ~ d1`); in the SIN run it trailed; colo, hour and fixture
  differ between them, so the cause is not isolated. Compare only within one
  artifact.
- **Turso rows_written (card #189, r3)**: inserts, GROUP BY and ORDER BY count
  the same on both engines (about 1 per row plus 1 per index entry; ANALYZE's
  own share not isolated); a window-function query (TD05 `p95_by_colo`) counted 4 rows written
  per input row per execution on the Turso engine and none on libSQL
  (`scripts/rows-written-probe.ts`, output `out/2026-10-16/rows-written-probe.txt`).
  TD05 skips that cell on the Turso engine by default (`TD05_SKIP`). The usage
  counter lags: read once after a few minutes, not every 20 s.
- **Turso Sync (r3, card #188)**: works on both engines; when two clients
  update one row offline, the second push wins with no error on either (30/30).
- **Turso Free plan**: when TD08 hit a write block on 2026-10-16 the org was
  found past 10 million rows written in its billing period (read by hand from
  the Platform API, not in an artifact: `blocked_writes true`, rows_written
  11774888); the Turso-engine fixture database counted 9639906 rows written
  against libSQL's 900317 (overlapping, not identical workloads). Turso answered HTTP 520 on several requests that day (TD02b, TD04, TD05, TD06b); TD05/TD06 re-send a
  lost batch once when a count or duplicate key shows it did not land. Over
  Hrana HTTP Turso Cloud returns no baton after an autocommit statement, so a
  hand-rolled stream continues only inside a transaction.
- **Database per tenant (TD01, burst of 20)**: no refusals; create to first
  query p50 Turso 4732.6, D1 2244.42, Postgres schema 1017.55 ms; 2026-10-16
  Turso libSQL 4080.64, Turso engine 4651.5, D1 2177.16, Postgres schema
  1012.95 ms.
- **Harness notes**: Bun's socket idle timeout (5 min) closes a long silent
  `fetch` before an `AbortSignal` deadline; `lib/client.ts` passes `timeout:
  false` (the Turso 10001-query invocation takes 330912 ms). The direct host
  is AAAA-only and Bun's `dns.lookup` returns ENOTFOUND for it on macOS, so
  `pgConfig(f, "direct")` connects to the resolved address. Publishing needs
  `PVLAB_REDACT_LITERALS` (filled by `make publish-evidence` from the live and
  archived fixtures) because D1 and Hyperdrive ids and org slugs have no fixed
  shape; Turso and workers.dev hosts are redacted by shape.

## experiments/edge-runtime-auth - key facts (validated 2026-10-10, Pro org, ap-southeast-1, self-provisioned projects, one per module run)

- UPDATE 2026-12-15: unchanged-source redeploys no longer rebundle, so the ER03 re-read "until a redeploy" needs `forceBundle` (changelog, not re-measured; EF15). Source: docs/research/raw/2026-12-15-changelog-stocktake/stocktake.md.

Self-provisioning: each module creates and deletes its own project (name
prefix from `ER_PROJECT_PREFIX`), no OpenTofu state. Package under test:
`@supabase/server` 1.9.1 (pinned in the experiment's own `package.json`, with
`@supabase/supabase-js` 2.117.3). Run ER01 and ER02 from source:
`bun harness/src/run.ts --where local --tests experiments/edge-runtime-auth/tests --experiment edge-runtime-auth --only ER01 --destructive`
(from source the runner scans the tree; `bun harness/scripts/gen-registry.ts`
matters only for the compiled `dist/pvlab`, which reads the generated registry).

- **Cloudflare deployment (2026-10-10, new project, `out/2026-10-10/run-2026-10-10T09-28-52-860Z.json`).**
  The same Worker bundle deployed to workers.dev (wrangler 4.147.0, secrets as
  Worker secrets) in its three env configurations (`process.env`, overrides,
  overrides + inline JWKS): 0 of 70 cells differ from the workerd cell of the
  same configuration, in each configuration; all three are identical to each
  other. A real user token verified (`200 ran:user`) on all three, including the
  two that fetch the JWKS at run time. First 200 from the deployed Worker 18 s
  after the deploy command started. The Worker and the project were deleted
  (Worker list re-read: 0 `er-` scripts; `GET /v1/projects`: none with the
  prefix). One account, one colo vantage (SIN on a smoke deploy, not in the
  artifact), one sequential pass; no rate or cold-start figures. The earlier
  workerd-only runs stay in the RUNLOG.
- **ER01, 14 credential presentations x 5 auth modes x 5 targets (Edge Function
  `verify_jwt` false and true, three workerd Worker configs), plus the three
  Cloudflare Worker configs in the later run.** On an
  Edge Function with `verify_jwt` false, 0 of 44 docs-stated cells differed from
  the package docs; 26 of 70 cells are ones the docs do not state. Workers
  runtime: same 70 cells in all three env configurations (process.env,
  overrides, overrides + inline JWKS), and equal to the Edge Function cells
  except a well-formed unknown `sb_secret_` key, which the Edge Function
  gateway refuses (`401 Invalid API key`) in every mode including `none`.
- **`user` mode accepts only a real project-issued ES256 token.** Refused with
  `INVALID_JWT`: expired, third-party-issuer (registered through third-party
  auth), unregistered-key, legacy HS256 under the shared secret, and the legacy
  anon/service_role JWTs. A bad JWT in `['user','secret']` is refused, not
  downgraded to the secret path. The library accepted a token up to 2.9 s
  before its `exp` and refused it by 1.4 s after (probes ~4.2 s apart, this
  machine's clock).
- **The platform gateway and the library disagree.** With `verify_jwt` true the
  gateway passed a legacy HS256 token the library refuses, and refused a
  third-party token (registered issuer; PostgREST answered 200 to it) for the
  120 s it was polled after registration, and again in the later matrix cell
  (not timestamped). Not settled: propagation versus rule.
- **`verify_jwt` true did not block valid `sb_` keys.** A bare publishable key,
  a bare secret key and the publishable key in both headers reached the handler;
  the gateway refused a missing credential and a bad bearer (expired,
  third-party, foreign). The docs' blanket "set `verify_jwt = false` for
  `publishable`, `secret` or `none`" is stricter than what these cells needed.
- **A valid user JWT with no `apikey` sent to `secret` or `publishable` mode
  returns `INVALID_CREDENTIALS`**, the code the docs call a fallback that
  specific codes have replaced.
- **Runtime variables on an Edge Function:** `SUPABASE_PUBLISHABLE_KEYS` and
  `SUPABASE_SECRET_KEYS` (each with one key named `default`), inline
  `SUPABASE_JWKS` (one ES256 key), `SB_EXECUTION_ID` and
  `SUPABASE_FUNCTION_SLUG` were set; the singular key variables and
  `SUPABASE_JWKS_URL` were not.
- **`jwt_exp` readback is not the setting in force.** After the Management API
  read back 300, the first sign-in still got a 3600 s token; the second, 10 s
  later, got 300 s. Poll sign-ins for the lifetime, not the config readback.
- **ER02: no mixed-version window after a redeploy.** Five redeploys, 4
  pollers (618 to 639 samples per ~30 s cycle): 0 old-build answers after the first new-build
  answer, 0 non-200; the last old answer was at most 36 ms and the first new
  answer 781-987 ms after the deploy call returned (requests issued at the
  boundary took up to ~1 s; first-10-s p95 240 ms against 109 ms before).
  Management API deploy path, one function, one region (SIN vantage).
- **`functions.invoke` (supabase-js 2.117.3) did not retry** an injected 503
  (with or without `Retry-After`), 502, 500 or 429: 1 client attempt and 1
  function-side row (a table witness, not an in-memory counter) in each of 3
  trials per status; error class `FunctionsHttpError`. Not measured: a 503
  produced by the platform relay, network errors, other client versions.
- **Latency, 600 s at 1 request/s each:** Edge Function p50 88 / p95 112 / p99 146
  / max 242 ms (600 answers) against an RPC twin p50 27 / p95 44 / p99 68 / max
  147 ms. 466 of 600 function answers reported a module-load age under 2 s
  (`age_ms`; a recent module load, not shown to be a new instance; older-age
  answers had p50 61 ms). Per-30-s p95 median 110, max 151; 0 of 20 buckets over 2x the
  median.
- **Open:** the module counted 543 distinct instance ids over 600 answers while
  134 answers carried a served count above 1; the instance id is not relied on.
- **Superseded:** the first ER02 run reported a 3-6 s mixed-version window; it
  was a time-origin defect in the module, withdrawn (RUNLOG).
- **ER03, Bun server and named keys (2026-10-23, 2 projects, 2 passes each,
  `out/2026-10-23/`).** `server/bun.ts` on `Bun.serve` (Bun 1.3.14, loopback)
  in three env configurations (singular variables, plural JSON variables with
  named keys, `env` override with inline JWKS): 0 docs-stated cells of the
  14 x 5 matrix differed from the docs, and each differs from the Edge Function
  cells of the same run in the same 5 `unknown_secret` cells as the Workers
  runtime (the gateway's `401 Invalid API key`). Named keys (`web_app`,
  `automations`) x 10 `auth` options (bare, `:<name>`, `:*`, an unconfigured
  name, two arrays) on the Edge Function and the two Bun configurations given
  named keys: 0 of 77 docs-stated cells differed. Not in the docs: an
  unconfigured name gives `500 NO_KEYS_CONFIGURED` only when an `apikey` is
  sent, and in `['publishable:nokey','secret']` it also wins over the
  `INVALID_API_KEY` a non-matching secret key would get. Singular
  `SUPABASE_SECRET_KEY` holds only `default`, so `secret:<name>` answers 500
  there. The Management API refuses the docs' example name `web` (HTTP 400,
  names need 4 or more characters). An Edge Function deployed before a key was
  created saw the new names by 16 s in one run (the poll at 3 s showed
  neither); in the other the publishable name appeared by 15 s and the secret
  name not within 180 s, until a redeploy (by 5 s, first poll); not settled. Vercel not run (no credential).

## experiments/lifecycle-ops - key facts (validated 2026-10-10, Pro org; LO05 re-run and LO06 2026-10-23)

- UPDATE 2026-12-15: status page moved to incident.io; read today: 189 components, 18 regions, components now carry a `description` key and ULID ids (LO01b). Source: docs/research/raw/2026-12-15-changelog-stocktake/stocktake.md.

- Status page as a change gate (LO01, `experiments/lifecycle-ops/lib/gate.ts`):
  `status.supabase.com/api/v2/components.json` carries each of the 18 region
  names 10 or 11 times (189 components in all, no group or service field), so a
  lookup by region name must take the worst status over every match.
  `incidents.json` has no component or region field and `incidents/unresolved.json`
  answers 404; region scope is read from incident text (title first), and
  `impact` is ignored because an upgrade suspension and a project-creation
  degradation were both published as `none`. All 189 components read
  `operational` on 2026-10-10, so component status has no positive case in the
  lab yet. `summary.json` lists a 2026-07-02 maintenance still `scheduled`.
  Replay of the 25-incident feed (1113 h): a restart gate would have refused
  `ap-southeast-1` (38.5 h in total); heuristic, not ground truth.
- A create whose response the caller abandoned still creates the project, and
  an identical re-send is refused with HTTP 400 `Project with name "<name>"
  already exists in your organization.` (LO04, n=1). Keep the name stable
  across retries of one logical create; list by name before retrying. Invalid
  create bodies fail fast and create nothing (LO03a: unknown region 400,
  unknown org 404, missing name 400, unknown size 400).
- `ACTIVE_HEALTHY` after a create came back at the first poll twice and at 145 s
  once (LO03, n=3, 10 s poll); the project that read healthy at the first poll
  served REST, Auth, Storage, pooler and direct within 5 s (LO05a).
- Restart envelope, one Micro project, `ap-southeast-1`, n=5 (LO05,
  2026-10-10): Auth 54 s, Storage 58 s, pooler 54 s, direct 50 s at p50 with
  maxes 60, 59, 151 and 56 s; first failure 2 to 3 s after the POST; the
  control-plane status flipped back to `ACTIVE_HEALTHY` at 40 to 71 s, before
  the pooler recovered in one run. Windows were about 30 s in runs 1 and 2 and
  50 to 60 s in runs 3 to 5. D01 (2026-08-04, n=1) had 75, 78 and 158 s.
  LO05's 2026-10-10 "REST never failed" came from the HTTP-tier probe (an anon
  `GET /rest/v1/` that the API gateway answers with 401 before PostgREST or
  the database is reached) and was withdrawn on 2026-10-23.
- **LO05 re-run 2026-10-23 with data-path probes** (n=5, same module, region
  and size, `out/2026-10-23/`): REST row reads (`rest_read`) and Realtime
  joins (`realtime_join`) failed in 5 of 5 restarts, p50 150 s and 146 s, max
  181 s and 179 s, moving with Auth (p50 149 s), Storage (151 s), pooler
  (147 s) and direct (145 s); the HTTP-tier `rest_http` and `realtime_ws`
  failed in 0 of 5. Across all paths the windows were 43 to 58 s in runs 3
  and 4 and 145 to 182 s in runs 1, 2 and 5, well above the 2026-10-10 run;
  not explained. A restart 489 s after `ACTIVE_HEALTHY` was accepted (LO05f).
  An earlier attempt that morning stalled after three restarts (no artifact).
- `POST /restart` right after a create answered HTTP 400 `Project restarts are
  only allowed ten minutes after the creation process has completed...`
  (about 70 s after the POST, handed-over project), yet a restart 300 s after
  the first `ACTIVE_HEALTHY` read was accepted on another project (LO05f). The
  boundary is unresolved. A second restart sent while `RESTARTING` returned 200
  (LO05c).
- **Cluster B runbook (#150, LO06 2026-10-23, `out/2026-10-23/`)**:
  `experiments/lifecycle-ops/lib/runbook.ts` + `RUNBOOK-cluster-b.md`. Detect
  on a sustained data read (`rest_read` failing every sample for 60 s), never
  on the status; hold while the status is not `ACTIVE_HEALTHY`, within 15 min
  of a restart, inside the first ten minutes after create (the 400 text; LO05f boundary unresolved), or when the status
  page gate blocks; escalate at 2 restarts per 60 min; verify on the data path
  (10 s sustained, 600 s budget). Drill on one Micro project with an induced
  table lock (a stand-in; real cluster B causes cannot be induced): detection
  64 to 65 s after the lock, reads back 58 and 60 s after the POST with the
  status read `ACTIVE_HEALTHY` at 34 and 46 s on a 10 s poll (n=2); the
  cooldown held drill 2 for 760 s and drill 3 escalated with no POST. With the
  lock alone (drill 3) `rest_read` failed 21 samples and direct and pooler
  `select 1` failed 0. The plain LO01 gate refuses a restart
  during both cluster B incidents (`unresponsive` / `restart` wording);
  `gateView` downgrades an open incident that advises a restart to a warning.
- Vantage note: on the macOS orchestrator, `dns.lookup` (getaddrinfo) returned
  ENOTFOUND for an AAAA-only `db.<ref>` host while `dns.resolve6` and a TCP
  connect to the literal address worked; the direct probe resolves with
  `resolve6` (`lib/probes.ts`).
- Retire FAILURE-MATRIX 10.1 `[doc]` for the measured halves (create and
  restart lifecycle surfaces); capacity-driven failures remain `[doc]`.

## experiments/restore-paths - key facts (2026-10-10, 2026-10-20 and 2026-10-22/23, ap-southeast-1, one vantage, IPv4-only until RP09 on 2026-10-23; RP10 2026-11-18)

Which restore paths a Pro org can drive through the Management API, and what
each does to the db password, Storage and the per-path outage. Self-provisioning
(`rp-*` projects, deleted in `finally`); run from source with bun
because `harness/dist/pvlab` is a linux-x64 build.

- **Pro has no pause, and `backups/restore` is "unavailable".** `POST /pause`
  answers `400` "Project is not free-tier" (entitlement `project_pausing` false
  on the Pro org). `POST database/backups/restore {id}` and `GET
  .../restore-point` answer `400` "This endpoint is unavailable at the moment" on
  a fresh Pro project, and the same by a manual call after `pitr_7` was applied
  (RP01). On this org the in-place restore route that ran is `restore-pitr`.
- **Restore to a new project (clone)** was not run here. Superseded
  2026-12-16 by r2np-workarounds run 3: the API path is
  `POST /v0/database/{ref}/clone` with an experimental PAT, and Storage
  objects (bytes) do not survive a clone.
- **`restore-pitr` refuses a target past the platform's upper bound and the
  message names the range** ("Recovery time target must be within range:
  <earliest> <= t <= <latest>"); a target 19 to 96 s past that bound was
  accepted on a retry 60 or 121 s later (RP02c, retries every 60 s so the lag is
  bounded, not resolved). With `pitr_7` just applied, the first read already had
  `pitr_enabled=true` and a window of 359 or 360 s in 5 of 5 runs.
- **PITR restore on Small, 10 MB database: back to `ACTIVE_HEALTHY` in 30 s**
  (10 s polling; n=3), 40 s for a restore to a target after a rotation (control,
  30 to 41 s, n=5), 81 s for a 574 MB database (n=1). Per path: REST, Auth and
  Realtime showed no failed 1 s sample apart from one simultaneous timeout on
  all three 338 s after R5's first request (not explained); Storage failed for 12 s (8 of 9) with
  `The operation timed out`; the pooler 5 to 13 s on 10 MB, 41 s at 574 MB.
  **Correction 2026-10-23:** that `rest` probe is anon `GET /rest/v1/`, a `401`
  that never reads the database, so "REST no failed sample" is the HTTP tier
  answering. A Data API read (`rest_read`, service_role, up on `200` only)
  answered `503 PGRST002` for 15 and 14 s in two small-database restores
  (RP06 R24, R25) and for 192 to 544 s in the 7 RP07 restores that carried
  the probe (R18, R19, R22, R23; R15 had none; R18's and R19's 3 GB windows
  are upper bounds, a sleep of the orchestrator Mac inside them, #234).
  Use `restReadProbe` from `lib/rp.ts` for any "is the Data API up" claim.
- **The PITR range's upper bound is the archiver's last archive time
  (2026-10-22/23, RP06).** The `restore-pitr` refusal's `<latest>`,
  `GET database/backups` `physical_backup_data.latest_physical_backup_date_unix`
  and `pg_stat_archiver.last_archived_time` agreed to within 2 s at min / p50
  / max (R14 summaries), and the bound minus the archiver time read 0 and -1 s
  directly (R24, R25); the backups field is not a physical-backup date.
  `archive_timeout=120`. With one INSERT per ~200 ms the bound's lag ran 1 to
  107 s in a 120 s sawtooth (80 samples, one 227 s first sample); idle it grew
  to 752 s by the 75th sample (51 of 75 past 120 s), when a sleep of the
  orchestrator Mac ended the 20 min phase 5 samples early (values
  unaffected; 752 s is a lower bound on the maximum a full 20 min would have
  reached; #234).
- **A restore to the quoted latest instant is a restore to an LSN and drops
  the tail before it (RP06).** `postgres_logs`: `starting point-in-time
  recovery to WAL location (LSN) ...` (RP06 R24, RP07 R23) and `recovery
  stopping after WAL location (LSN) ...` (RP07 R22, R23). Acked rows written
  before the target but missing: 2 of 1189, 4 of 1170, 3 of 764, 4 of 939
  (R20, R21, R24, R25); their ages before the target were 0.02 to 0.42 s
  (R24) and 0.18 to 0.79 s (R25), not recorded in R20, R21. Nothing after
  the target is kept, so a restore issued at time T loses the writes between
  the target and T, the bound's age at T (87 and 111 s in R24, R25). The API
  answers `201` and the project returns healthy either way.
- **PITR restore time against size on Small (RP07, 2026-10-22/23).** Back to
  `ACTIVE_HEALTHY` at 3111 to 3210 MB in 222 and 232 s timed awake (R15,
  R23); R18 and R19 came back between about 67 and 221 s and between about
  59 and 322 s (first polls after a sleep of the orchestrator Mac, #234);
  475 to 787 s at 10441 to 10482 MB (n=5, unaffected); `redo done ... elapsed` in `postgres_logs`
  166.13 s (R23, 3 GB), 278.96 s (R23, 10 GB), 512.03 s (R22, 10 GB). Pooler
  down 176 to 531 s, Storage 12 to 18 s. Disk pre-grown to 40 GB (`POST
  /config/disk`, applied after 302 s in R15, R18, R19, R22 and 301 s in
  R23); each restore ran on a project under an hour old, base backup
  unknown, so the restore-after-a-fresh-base-backup case is unmeasured.
- **One 10 GB restore came back short with no error (RP07 R15).** 31,000,000
  of 37,000,000 rows and no post-fill marker after a `201` and a healthy
  project; the four later 10 GB restores (R18, R19, R22, R23) kept every row
  with the archiver caught up (`segments_behind=1`: only the segment being
  written unarchived). Reading: if the archiver falls behind, the quoted
  bound runs ahead of the archived WAL and a restore stops short; RP08
  (below) built 7 to 33 segments of backlog on Small and no restore stopped
  short; nothing recorded in R15 shows a backlog (fill rate, bound wait and WAL size
  match the clean runs). Before relying on a restore to "latest", compare
  `pg_stat_archiver.last_archived_wal` with
  `pg_walfile_name(pg_current_wal_lsn())` (`walPosition` in `lib/rp.ts`); a
  gap of 1 is caught up.
- **Archiver lag did not shorten a restore (RP08, 2026-10-23, R26, R27, R29,
  R30; 0 of 10 short: none lost more than 1 acked statement, all within 0.4
  s of the target).** With 7 to 33 segments unarchived at the call (WAL
  load, `pg_logical_emit_message`, 63.5 to 71.6 MiB/s derived from the
  sampled LSNs; R29, R30) the quoted bound still equalled
  `last_archived_time` within 1 s, yet each of the 6 `live` restores stopped
  5 to 33 segments past the last segment archived at the call, at an LSN
  interpolated to -0.5 to +0.4 s from the target (recovery log: last
  completed transaction 0.02 to 0.50 s before the target, R29, R30); acked
  statements lost were 0 or 1 per restore, 0.2 and 0.4 s before the target
  (RP06's window). The `latest` arm (R15's procedure) never ran with more
  than 1 segment behind. The bulk load (RP07's rows, 3 writers) never left
  more than 2 segments `.ready` (R26, R27; 32.4 and 34.0 MiB/s derived, R26).
  In R29 and R30 each restore after the first started from a base backup
  whose redo LSN sat 2 segments past the previous restore's stop LSN
  (recovery log `starting backup recovery with redo LSN ...`; R26, R27
  logged none). R15 stays unexplained; its shape (10 GB on top of a restored
  3 GB database, one writer) was not re-run. In 1 of 10 (R27 cycle 2) the
  project status read `ACTIVE_HEALTHY` 10 s after the `201`, before the
  outage began; the Data API read then failed from 58 s for 385 s (status
  not polled after the first healthy read): poll the database, not the
  status, to call a restore done.
- **The current password works after a PITR restore; the replaced one is
  refused** (9 of 9 clean restores, targets before and after a rotation). The
  stored verifier is a third value each time, so credentials are set again
  after the restore (inference from fingerprints, matching the 2026-07-30
  changelog). The current password was refused for about one 5 s poll between
  "database answers" and "password works" in 6 of 7 restores observed at that
  resolution: a short stale window, not a measured duration. A restore target
  hours or days old was not run. RP07 R18's 3 GB restore (2026-10-22) ended
  with the current password refused (`cred_final_current` `refused`; pooler
  down 322 s against 221 s to healthy); void as a finding, since that watch
  spanned two sleeps of the orchestrator Mac (#234). It did not recur in RP08's 10
  restores (2026-10-23): 8 ended `ok` in the watch, 2 ended `down` when the
  watch stopped and the next login worked; the one-poll refusal showed in 7.
- **Storage did not 500 after any restore or unpause** (list, download with
  bytes equal, upload all `200`). A PITR restore to before an object's upload
  makes the download `404` and the listing omit it, and the same path is
  writable again (R6). While a Free project is pausing, Storage answered `HTTP
  500` on the first failing sample (2 of 3 runs). `GET /health` read
  `realtime=COMING_UP` in the read taken right after the restore or unpause in 4 of 8 runs (RP02 R3, R4, R6; RP03 R7).
- **Free-plan pause then unpause (6 cycles):** `INACTIVE` after 62 or 63 s
  (5 cycles; 276 s once), unpause to healthy 183 to 212 s (5 cycles; 444 s once)
  via `COMING_UP -> RESTORING`. After the unpause REST and Realtime answer at
  15 to 20 s, Auth at about 150 to 175 s, Storage and the pooler at about 180 to
  217 s.
- **A password change while paused is refused** (`400` "Cannot reset password
  for non-active projects"), so the stale-credential condition the changelog
  describes cannot be set up through the API on a Free project. The password
  set before the pause works after the unpause (3 of 3 first cycles).
- **The pooler's circuit breaker is a measurement hazard.** Polling a known-wrong
  password every 4 s plus a 1 s probe opened it within about a minute:
  `(ECIRCUITBREAKER) too many authentication failures, new connections are
  temporarily blocked` answered every login, including the correct password,
  before the password was checked. Poll a wrong password at most once a minute
  and read `blocked` as "unanswered".
- **Small's disk is 2 GB gp3 and WAL counts against it.** Growing a PITR project
  to 574 MB left 505 MB free with 736 MB of WAL (R5); asking for 1500 MB filled
  the disk at 715 MB, the next rotation call failed and the restore request was
  refused as "database appears to be unreachable" until 301 s (R4). What filled
  it was not separated.
- **Team is the same as Pro for `backups/restore` (2026-10-20, RP04, n=2).**
  In each of 2 runs a fresh Team project on default (Micro) compute listed one
  completed physical backup on the first read; `backups/restore {id}` answered
  `400` "This endpoint is unavailable at the moment" on 4 attempts over 180 s,
  and one `GET restore-point` answered the same.
  Daily-backup restore downtime therefore has no lab figure. The org's
  retention is readable as an entitlement: `backup.retention_days` 14 on Team
  (artifact) and 7 on Pro (manual call). In the second Team run (09:53 UTC, R13 in the RUNLOG) the project's
  `created_at` (manual read, no artifact) and its first backup preceded the
  create call; not explained.
- **The migrations rollback route refuses production (2026-10-20, RP05).**
  `DELETE database/migrations?gte=<version>` answers `400` "You cannot
  rollback a production branch." on the project itself (n=2), with schema and
  history unchanged. On a git-less preview branch it answered `200`, removed
  every history row from the cut onward (B2 and B3) and ran the one stored
  `rollback` (B2's `drop column`, from the apply body's optional `rollback`
  field); B3, applied without one, kept its table (n=1). RP05i/j (2026-12-01):
  stored rollbacks ran in reverse apply order (`o3,o2,o1`), and a failing one
  answered `400` (`division by zero`) leaving all three columns and the history,
  so one call's rollbacks run in one transaction. A failing apply is one transaction: `400`
  with the Postgres error, no table, no history row (n=2).
- **Logical slots survive resize, read-replica create/remove and restart,
  with no rewind (RP09, 2026-10-23, S1 to S3, Small, Postgres 17.11).** Three
  slots on one table (`pgoutput` and `wal2json` read through the SQL
  interface over the session pooler, `wal2json` streamed by `pg_recvlogical`
  over direct IPv6), a writer at ~5 rows/s: resize Small to Medium and back
  (`RESIZING`, healthy in 36 to 101 s) and restart (56 to 62 s) restarted
  Postgres in 3 of 3 runs; every slot was present afterwards and its
  `confirmed_flush_lsn` at the first read after the outage equalled what the
  consumer had confirmed at the loss (`pgo_sql` 9 of 9, `w2j_sql` 6 of 6,
  stream 7 of 9; the rest of S1 was not separable, RUNLOG). 3421, 3767 and 3143
  acked rows reached each consumer exactly once (0 duplicates, 0 gaps). The
  replica create (served at 139 to 199 s) and remove left the primary's postmaster start time unchanged and
  did not drop the walsender. The replica listed no slots and the primary's
  `pg_replication_slots`, read as `postgres`, listed no new slot. The
  streamed slot was `active` again at each step's end because the module
  respawned `pg_recvlogical`. Platform-initiated stops only (shutdown mode
  not read); a crash is unmeasured.
- **Slot limits read 10, not the docs' 5 (RP09a, S1 to S3).**
  `max_replication_slots` and `max_wal_senders` 10 on Small and on Medium
  (the compute guide's table says 5), `max_slot_wal_keep_size` `2GB` on
  Small (`512MB` on Micro, feasibility read, no artifact),
  `sync_replication_slots` `off`, `postgres` has `rolreplication`.
- **`restore-point` and `undo` still "unavailable" on Pro (RP09h,
  2026-10-23, n=3).** `GET`/`POST database/backups/restore-point` and `POST
  database/backups/undo` answered `400` "This endpoint is unavailable at the
  moment" on three Small Pro projects. Enterprise: not run (no Enterprise org).
- Gotcha from RP09: clients reconnecting through the session pooler about
  once a second during a restart or resize trip `(ECIRCUITBREAKER)`, so their
  pauses (49 to 155 s) overstate the outage. RP09 artifacts S1 and S2 carry
  the working id RP08; RP08 is the PITR archiver-lag module
  (`rp08-pitr-archiver-lag.ts`), whose artifacts may also land in
  `out/2026-10-23/`, so read RP08 rows in `run-2026-10-23T07-58-01-360Z` and
  `run-2026-10-23T08-17-52-950Z` as RP09.
- Pending: `backups/restore` on an older
  project, a restore target hours old, a restore right after a fresh base
  backup (sizes past 1 GB were run 2026-10-22/23, RP07, each on a project
  under an hour old, base backup unknown), restore-to-latest with the archiver measurably behind
  (the R15 case), other compute sizes, direct 5432. (Clone was run through v0
  in r2np-workarounds run 3; the failing stored rollback is RP05j.)
- Gotchas from RP06/RP07: two runs launched together got the same
  `startedAt` and `Date.now()` to the millisecond, so artifact names and
  `rp-<ms>` project names collided (`400` "Project with name ... already
  exists"); names now carry a random suffix and published copies a run
  suffix. A thrown fetch to api.supabase.com (`The socket connection was
  closed unexpectedly`) killed R16, R17 and R14's RP06d; module reads go
  through `again()`.
- RP10 (2026-11-18, two runs, fresh Pro-org project each, `ci_micro` read from
  `billing/addons`): `pitr_7` attaches to Micro (PATCH 200, `pitr_enabled` at
  the first read after the PATCH, compute still `ci_micro`); the docs now say
  PITR is available on all compute sizes (backups.md, read 2026-11-18). Run 3
  (2026-12-01) polled through a Micro PITR restore: status `RESTORING` about
  30 s, Data API failures totalling 10 s (`503 PGRST000`).
  Enabling it did not restart Postgres up to the read after `pitr_enabled`
  (`pg_postmaster_start_time` unchanged; later not checked). With PITR on,
  the backups view listed no completed physical backups (1 before, 0 after);
  whether the earlier backup was removed or only left out of the list was not
  checked. A second database (`create database` run as role `postgres`,
  written through the session pooler) came back from `restore-pitr` with the
  same split as the `postgres` database: marker A kept, marker B gone.

## experiments/pooler-checkout - key facts (validated 2026-10-10 and 2026-10-23, Micro and Small, ap-southeast-1 and us-east-1, Pro org, Supavisor aws-0 hosts (PC01 to PC07); PC08 2026-11-04, Small, ap-northeast-1, pooler host prefix not recorded; PC10 2026-11-17)

Projects come from the Management API (no OpenTofu state): on 2026-10-10 each
run created and deleted its own Micro project; the 2026-10-23 runs (one Micro,
one Small) and PC08 (one Small) adopted projects created outside the harness
(`PVLAB_PC_ADOPT`). IPv4-only vantage in Singapore. Raw artifacts are in the
ignored `evidence/`; redacted copies in `out/2026-10-10/`, `out/2026-10-23/`
and `out/2026-11-04/`. Details: RUNLOG.md.

- **Transaction-pool exhaustion is a statement-time error, after 60 s.** With the
  effective pool (16 active backends on Micro, PC01b; the API reports
  `default_pool_size null`) held by `pg_sleep`, client N+1 connects in 43 to
  52 ms and its first `select 1` fails after 60,007 to 60,009 ms (6 of 6
  trials) with `XX000 (ECHECKOUTTIMEOUT) unable to check out connection from the
  pool after 60000ms in Transaction mode`. A statement that queues for less than
  60 s is served (6,018 to 6,056 ms behind 8 s holders).
- **`after 60000ms` and `after 15000ms` are two different waits** (RUNLOG
  "Where `after 15000ms` comes from", 2026-10-23, Micro and Small). 60000 is
  the pool-slot wait, the tenant's `pool_checkout_timeout`; the Management API
  cannot read or set it. It was 60,006 to 60,012 ms with pool size 5 set
  through `PATCH .../config/database/pooler` (PC07b, 6 of 6) and 60,007 to
  60,011 ms with a client `statement_timeout`, `options -c
  statement_timeout` or 5 s connect timeout (PC05b, 24 of 24). 15000 is Supavisor's fixed wait for the slot's backend
  connection to finish connecting and logging in (`DbHandler.checkout`,
  default `15_000`, source pinned in the RUNLOG). Reproduced with a `login`
  event trigger sleeping 20 s for the pooler's backends: 12 of 15 transaction
  clients per run got `(ECHECKOUTTIMEOUT) ... after 15000ms in Transaction
  mode` and 4 of 6 session clients `... in Session mode`, the rest `08006
  ... authentication did not complete within 15000ms`; at 8 s every client
  was served after about 8 s (PC06). That public `after 15000ms` reports were
  this path is inference.
- **Session mode refuses instead of queueing:** with its pool (15) full, the
  next session client failed at connect in 560 to 597 ms with
  `(EMAXCONNSESSION) max clients reached in session mode - max clients are
  limited to pool_size: 15` (PC05a). The transaction pool held 16 backends
  and the pool set to 5 held 6, which fits the source's one warm backend plus
  `pool_size` overflow (a code reading, not a separate probe).
- **Fallback to the Supavisor session pooler (5432) works while the transaction
  pool is exhausted:** 49 to 70 ms from the primary's failure to the fallback's
  answer (PC02a), 56 to 117 ms after the server's own 60 s error (PC02c). The
  session client was an extra backend: 17 active `pg_sleep` backends with 16
  transaction-mode holders plus one session client (PC02h); no documented
  combined limit was found to compare it with (RUNLOG PC02h, n=1). Direct 5432 is unreachable from an IPv4-only client
  without the add-on (`ENOTFOUND`, 6 of 6); with the add-on on, the dedicated
  pooler and direct answered 126 to 168 ms after the failure. The add-on took
  80 s (both runs) from the PATCH to an IPv4 address on this resolver
  (medium-serverless MS02 on 2026-09-30 saw no record for about 11 min).
- **Driver pools evict reset connections; the retry has to wait.** Through a
  toxiproxy reset or cut, node-postgres, postgres.js and Prisma had 0 failed
  first attempts after the fault cleared (111 non-crashed runs). A retry-once
  at 0 ms did not rescue stale-connection failures after a 150 ms flap on pg or
  Prisma (0 of 30 each); at 300 ms it did (25 of 25, 30 of 30). postgres.js
  waited out a 2 s cut in 9 of 12 runs (slowest statement 1,902 to 2,103 ms).
  node-postgres `Pool` without an `'error'` listener exited in 9 of 12 runs at
  the cut (`Unhandled 'error' event`).
- **The `aws-0` prefix was the current one**, not a legacy one: fresh Pro
  projects in two regions were on `aws-0` and the `aws-1` host answered
  `(ENOTFOUND) tenant/user ... not found` for them (PC04). The lint
  (`lib/lint-pooler-hosts.ts`) flags a literal host; read `db_host` from
  `GET /v1/projects/{ref}/config/database/pooler` instead.
- **Host sleep voids timings.** Run 1 lost PC02 to a laptop idle sleep (a 100 s
  deadline fired at 241 s of wall time); later runs use `caffeinate` and a
  `-clock` row (wall minus monotonic clock).
- **pgjdbc's default server-side prepare fails through Supavisor
  transaction mode at 12 and 40 connections (fewer not tested);
  `prepareThreshold=0` fixes it** (PC08, 2026-11-04, Small,
  ap-northeast-1, Pro org; runs 11 and 12, pgjdbc 42.7.14, HikariCP 7.1.0,
  Java in Docker, `out/2026-11-04/`). With the default threshold (5), shape
  M (4 instances x `maximumPoolSize` 3) ran 603 of 4522 finished iterations
  (run 11) and 276 of 2253 (run 12) without an error, shape H (4 x 10) 516
  of 11572 and 283 of 4356; `extendedCacheEverything` on shape M 570 of 4830
  (run 11 only). Errors: `26000 ... does not exist`, `42P05 ... already
  exists`, `25P02` on autocommit reads, `08P01 bind message supplies N
  parameters, but prepared statement "S_n" requires M`. Six results in run
  12's PC08h-txn-default failed their check with no error (run 11: 1, 14
  and 1 in PC08m-txn-default-reuse, PC08h-txn-default and
  PC08q-txn-cacheall, text not recorded): a SELECT for id 8774 got row 6202,
  an UPDATE RETURNING for 4673 got 367, and batch INSERTs reported
  `[0, 0, 0, 0, 0]`. `prepareThreshold=0` ran 6000 of 6000 (shape M) and
  20000 of 20000 (shape H) iterations clean on the same pooler in runs 11
  and 12; `preferQueryMode=simple` ran 6000 of 6000 (shape M, run 11 only).
  Direct 5432 (default and pt0, shapes M and H), Supavisor session (default
  and pt0, shape M only) and the dedicated PgBouncer (all four arms on M,
  default and pt0 on H) ran clean; PgBouncer did so with pgjdbc's default
  prepare while switching backends on 5262 of 6000 SELECTs.
- **Set a pgjdbc `socketTimeout` on Supavisor transaction mode** (PC08).
  In PC08m-txn-default-nosocktimeout (run 11, default prepare, socketTimeout
  left at the driver default 0), 11 of 12 workers had been inside an
  explicit-transaction UPDATE for 180584 to 243074 ms when the 240 s cap
  stopped the cell (summary at 245006 ms); no `prepareThreshold=0` row hit
  the 30 s socketTimeout.
- **A Hikari pool bigger than the session pool (15) is refused at fill;
  workers see the refusal only after waiting `connectionTimeout`** (PC08,
  n = 1). Excess connects get `XX000 FATAL: (EMAXCONNSESSION)` and Hikari
  keeps retrying them in the background; workers queue for the connections
  that exist, and a worker that waits 30 s gets
  `SQLTransientConnectionException ... request timed out after 30001ms`
  with SQLSTATE XX000 and the refusal as cause: 33 borrows in PC08s-4x10
  (24 of 4000 iterations failed) and 5 of 20 in PC08s-hold. Four pools of
  10 split the 15 as 6/4/3/2.
- **40 connections on a transaction pool queue; a transaction still queued
  after 60 s (Supavisor) or 80 s (dedicated) ends FATAL** (PC08, n = 1).
  Active `pg_sleep` backends: 16 on Supavisor in both PC08t cells; on the
  dedicated pooler 15 (queue cell, +5 s) and 16 (wait cell, +10 s), which
  fits `reserve_pool_size` 1 (inference). With 10 rounds of `pg_sleep(1)`
  per connection both poolers served 400 of 400 with no error. Holding
  `pg_sleep(45)`, Supavisor failed 8 of 40 with `XX000 (ECHECKOUTTIMEOUT)
  ... after 60000ms` 60075.2 to 60085.68 ms after the statement was sent,
  and the dedicated pooler 8 of 40 with `08P01 FATAL: query_wait_timeout`
  after 80337.73 to 80344.87 ms (its config reads back `query_wait_timeout`
  80, in seconds). Hikari's `connectionTimeout` plays no part in the queued
  statements: the connection is already open (it did fail 2 of 40 follow-up
  borrows in PC08t-txn-wait, on replacement connects).
- PC10 (2026-11-17, two runs, fresh Pro-org project each, ap-southeast-1,
  module default size): the
  shared Supavisor pool is per role. With `default_pool_size` 5 (PATCH 200,
  read back 5), four roles (`postgres` and three login roles) each sending 8
  transaction-mode `pg_sleep(25)` clients held 6 backends each, 24 in total,
  and no client errored, in both runs. Measured at N = 4: N login roles may
  hold about N times the pool size or more (N above 4 not run); the sixth
  backend per role was not explained. Publish with `ONLY=PC10,PC09`: the
  target's default `ONLY` drops the PC10 rows.

## experiments/jit-db-access - key facts (2026-10-10, Pro org, Postgres 17)

Temporary token-based database access: the caller's PAT is the Postgres
password for a role the project grants it. Self-provisioning, one Pro
project per run. Sources (docs claims, not measurements):
https://supabase.com/changelog/46346-feature-preview-temporary-token-based-database-access
and https://supabase.com/docs/guides/platform/temporary-access.

- The grant routes work on Pro: `PUT /jit-access {state}` and
  `PUT /database/jit` answer 200 (JA01c, JA01d). The 500 recorded under
  sfp-platforms was the invite route.
- Prerequisite: SSL enforcement. Without it `GET /jit-access` reads
  `{"state":"unavailable","unavailableReason":"ssl_enforcement_required"}`
  and `PUT enabled` answers 200 with that same body. `PUT /ssl-enforcement`
  `{"requestedConfig":{"database":true}}` is followed 1 s later by a
  `received fast shutdown request` row in postgres_logs (5 of 5 runs, JA01b).
- Grant body key is `roles`, NOT the docs' `user_roles` (400 `roles:
  Invalid input`); the response uses `user_roles`. `PUT` replaces the user's
  whole role set (JA01d).
- `expires_at` is epoch SECONDS. Fresh logins are refused at +0 to +1 s
  (pooler `password authentication failed`, direct `PAM authentication
  failed`). The docs example writes milliseconds: that value is accepted
  with 200 and was not refused within 70 s, so copying the docs example
  yields a grant that did not expire within the 70 s watched (JA01g, 3 runs
  direct, 1 pooler).
- Expiry and `DELETE /database/jit/{user_id}` stop NEW logins only; open
  sessions stayed alive (300 s after expiry, runs 4-5; 15 s after delete).
  `PUT /jit-access disabled` closed the pooler session and not the direct
  one. `PUT enabled` restores login with no re-grant (JA01g, JA01i).
- Paths with the PAT as password: shared pooler 6543 and 5432 with
  `options=-c jit=true` work; without the option, and for an unmapped role,
  `password authentication failed`; direct works over IPv6 (AAAA only, no A
  record without the IPv4 add-on; macOS needs `hostaddr` pinned); dedicated
  pooler (db host :6543) `SASL authentication failed`. The docs' `aws-1-`
  pooler host answered `ENOTFOUND tenant/user`; use the host from
  `GET /config/database/pooler` (`aws-0-` here) (JA01e).
- A PAT session is `current_user = session_user = postgres` with the role's
  own privileges; nothing inside the session names the Supabase user (JA01f).
- Logs: a direct JIT login is `connection authenticated: identity="postgres"
  method=pam` plus `connection authorized ... application_name=<client>` in
  postgres_logs; a pooler login is a supavisor_logs row with `user` and
  `peer_ip`. No row from the logins carries the user id, email or `sbp_`
  token; the only row with the user id was the Management API's own
  `-- user: scoped_pat:<id>` tag on a `POST /database/query` statement
  (JA01k). The changelog's "see who accessed the database" is not visible in
  these two sources.
- `allowed_networks`: documentation-range CIDR refused on both paths; the
  direct path worked with `allowed_cidrs_v6` set to the `/128` the database
  saw in runs 2, 4 and 5 and was refused in run 3 (cause not established); the
  pooler path may be judged against the pooler's IPv6 address (a pooler
  session shows an IPv6 `inet_client_addr()`; not settled), and the verdict for an
  IPv4-only grant differed between runs and within one run (`password,
  password, ok-v6, ok-v6`, 8 s apart). Per-client-IP scoping through the
  shared pooler is unproven (JA01j).
- Failed pooler logins trip `(ECIRCUITBREAKER) too many authentication
  failures`, which also refuses valid grants and listed one banned IPv4 in
  `POST /network-bans/retrieve` (lifted by `DELETE /network-bans`). Do not
  retry a refused JIT login in a tight loop (run 1, discarded rows).
- Not run: membership removal and PAT revocation (needs a second human; the
  changelog claim is doc-cited-not-tested), sessions beyond 300 s,
  `branches_only`, Team/Free orgs.

## experiments/client-retries - key facts (supabase-js PostgREST retries, validated 2026-10-10)

- Built-in retries (supabase-js 2.102.0 and later; 2.101.1 sent one request): GET, HEAD and
  `rpc({get: true})` answered 503 or 520, or hit by a connection reset, make 4 attempts at 1, 2,
  4 s with `X-Retry-Count` 1, 2, 3 (CR01a1-a3, CR01a5, CR01b3). POST, PATCH, DELETE, upsert
  and default `rpc()` send 1 (CR01b1, CR01b2, CR01b3). 525, 502, 504, 500, 429, 408, 521, 522
  and 524 each send 1 (CR01a4). Measured on a local fault proxy, supabase-js 2.112.3, Bun 1.3.14.
- `Retry-After` on a 503 sets the spacing: 2 gave 2000 ms, 0 gave 0, 40 gave 40000 ms (above the
  30 s cap), an HTTP date was ignored (CR01a6). The real Data-API-off 503 (PGRST002) carries
  `Retry-After: 0`, so its four attempts ran back to back, 7252 ms in total (CR01e1).
- Opt-out spelling: `.retry(false)` works from 2.102.0; `db: { retry: false }` only from 2.112.0
  (2.111.0 and earlier ignore it); `db: { retryEnabled: false }`, the name in the public
  changelog, did nothing in any of the 14 versions tested (CR01c, CR03).
- No default timeout: a 10 s response completes (CR01d2) and a request never answered was still
  pending at 330 s on Bun and on Node (CR04; one trial each). `db.timeout` is per attempt, not
  per call (CR01d4).
- Under Bun 1.3.14 an inline `.abortSignal(AbortSignal.timeout(n))` did not end a call that was
  sleeping between retries (4 attempts, 7 s for a 2.5 s or 5 s deadline; CR01d5a, CR01d7,
  CR03 on every version from 2.102.0). Node ended it at the deadline. An `AbortController` with
  `setTimeout` worked on both; a timeout signal with an `abort` listener
  (CR01d5c) was measured under Bun only.
- gateway edge_logs do not show `X-Retry-Count` (5 rows, `source = 'edge_logs'`); attempts are
  visible only as rows (CR01f).
- Client policy (lib/policy.ts): deadline plus one hedged GET bounded a held request to 1575 ms
  and a hang to the 4000 ms deadline, and sent 2 requests where the built-in policy sends 1 for a
  525 (CR02b-e). Leaving the built-in retries on under the hedge sent 6 requests in 6 s against
  2 (CR02f). Hedging a plain insert wrote 2 rows; a hedged primary-key upsert wrote 1 (CR02g).
- refresh-then-retry on a 401: injected and real 401s recovered with 1 refresh call and 2 REST
  requests; a revoked session returned the original 401 after a failed refresh; 5 parallel 401s
  made 1 refresh call (CR02h; the last is one trial).

## experiments/sdk-clients - key facts (SDK01 2026-12-17, Team-plan org, ap-southeast-1, one throwaway project per run, supabase-go v0.1.0-alpha.9, supabase-py 2.34.1/2.34.2/3.0.0a3-a5)

Setup: `make probe ARMS=GO01,PY01,GO02` (module `SDK01`) from a local Mac over
the public internet; Go go1.27.5, Python 3.13 with one venv per supabase-py
version. Final run 10 pass, 0 fail after 5 earlier runs (run 2 died on SIGHUP
before creating a project, run 1 also hit an admin create-user 500 not seen
again; runs 4 and 5 gave the same answers); n = 1 project, one trial per probe except
the 25 `GetClaims` calls and the expiry probes.

- **Go `GetClaims` verifies locally and refuses every byte-changing tamper (GO01, 2026-12-17)**:
  25 calls on one valid ES256 token sent 1 request (the JWKS fetch), 0 to
  `/auth/v1/user`. Swapped payload or a flipped signature char gives
  `ErrInvalidSignature`, stripped signature, `alg: none` and `abc.def` give
  `ErrMalformedJWT`, empty gives `ErrMissingJWT`, all with 0 requests; PostgREST
  returned 401 `PGRST301` for the same strings except the empty one (not sent). An HS256 header with a garbage
  signature has no local sentinel: it went to the server (403 `bad_jwt`). A
  change to only the trailing padding bits of the signature is accepted by both,
  not a forgery. RLS through `postgrest.Collect`: user A 2 rows, user B 1,
  A filtering for B's rows 0, publishable key alone 401 `42501`, secret key 3.
  Go `Update()` and `Delete()` with no filter send the request and get 400
  `21000` from the server (reading it as safeupdate is inferred from the role
  setting). RUNLOG GO01.
- **PostgREST accepted an expired JWT 30 s past `exp` (GO01 expiry probes, 2026-12-17, `jwt_exp` 10 s)**:
  `GetClaims` gave `ErrExpiredJWT` locally and `/auth/v1/user` 403 `bad_jwt` at
  every probe (3 to 70 s); PostgREST returned 200 at 3, 10, 20 and 30 s past
  expiry and 401 `PGRST303` at 44-45 and 69-70 s; tokens first presented after
  expiry split the same way, so a verification cache does not explain it. Runs
  4 to 6 agree (run 5 accepted at 29 s). Only `jwt_exp` 10 s was run; the
  window at 3600 s and the mechanism are unmeasured (clock-skew allowance or
  cache are inferences, not checked). Open: work-supabase-lab#412. Signing-key
  rotation against a cached JWKS was not run.
- **Go SDK alpha.9 has no Storage, Functions or Realtime client (GO02, 2026-12-17)**:
  `client.Storage()`, `Functions()` and `Realtime()` fail `go build`
  (undefined); 15 public packages over 4 modules, none for them. A plain
  `net/http` call to Storage with a user token under RLS: owner upload and
  download 200; another user uploading into the owner's folder gets HTTP 400
  with body `statusCode` 403, downloading gets 400 with body 404, listing gets
  200 `[]` (Storage puts its own status in the body of a 400).
- **supabase-py 3.0 changes (PY01, 3.0.0a3 against 2.34.1, a4/a5 and 2.34.2 as columns)**:
  v3 `update()`/`delete()` with no filter raise `ValueError` before any request;
  v2 sends them and gets 400 `21000` (v3 `.all()` sends on purpose; `order` plus
  `limit`, `range` only and an embedded-resource filter alone do not count as
  filters). v3 writes send `Prefer: return=minimal` and return `None` until
  `.select()`; v2 returns rows. v3 builders do not mutate: a dropped `q.eq()`
  result sends no filter (v2 applied it), and a reused base builder with two
  `in_` calls sends separate filters (v2 accumulated). `maybe_single` on 3 rows:
  v2 raised after changing all three rows, v3 raised and changed nothing. v3
  refuses a non-loopback `http://` URL without `allow_insecure_http=True`; the
  default session followed the 301 to https on 2.34.1, 2.34.2 and 3.0.0a3 and
  returned it as an error on a4 and a5 (the cross-origin redirect case was not
  run; the worker's source reading of it was not retained in a log). v3 `client.auth` has no `admin`,
  user ids are `UUID`, `create_client(options=...)` and
  `supabase.lib.client_options` are gone. No case separated 2.34.1 from 2.34.2
  or a4 from a5. RUNLOG PY01. Follow-ups: work-supabase-lab#413.

## experiments/hostname-path - key facts (validated 2026-10-10, ap-southeast-1, Pro org, n=1 per row)

Self-provisioning (project `hp-<ms>`, deleted by HP09; run state in
gitignored `.state.json`, `make down` recovers a crashed run). Custom hostname
DNS through the Cloudflare v4 API with the global key pair (the scoped token did
not list the zone). Details: RUNLOG.md.

- **The Auth callback follows the custom domain, about 6 s after
  `5_services_reconfigured`** (HP03d): polled every 5 s, both entry hosts named
  the project host at 1 s and the custom host at 6 s; a round trip started
  within seconds of `activate` in the first cycle still used the project host.
  With the domain active, `redirect_uri` (to the issuer and in the token
  request) is `<custom host>/auth/v1/callback` whichever host the client entered
  at; after `DELETE custom-hostname` it named the project host again 5 s later
  (HP09). Measured through the Keycloak slot with a mock issuer (an Edge
  Function); a real provider's reaction to an unregistered `redirect_uri` was not
  run.
- **The access token's `iss` stays `<project host>/auth/v1`** for sign-ins
  entered at the custom host (OAuth and password grant); the token is accepted
  by `/auth/v1/user` on both hosts and the JWKS answers `200` on both (HP04,
  HP05d). The PostgREST OpenAPI root reports `host` as the project host on both
  (hand-read, HP05c counts the hostname).
- **supabase-js builds every URL from the base URL it was given** (HP05): with
  the custom hostname, all 12 operations (`getPublicUrl`, `createSignedUrl(s)`,
  `createSignedUploadUrl`, REST, Functions, Auth, Storage) sent and returned the
  custom host; the Storage server's sign and upload responses contain no
  hostname. `getPublicUrl` makes no request.
- **A custom hostname that is a CNAME to `<ref>.supabase.co` does not survive
  `supabase.co` NXDOMAIN at the resolver** (HP07): 0 of 6 app operations,
  `ENOTFOUND`; the same hostname as A records holding the project host's 2
  addresses: 6 of 6 (curl pinned: `200` on both addresses with SNI = custom
  host), platform status still `5_services_reconfigured` seconds later. Validity
  over time and certificate renewal without the CNAME were not tested. A resolver
  that had the chain cached kept answering until the 300 s target TTL ran out
  (first failure at 301 s; no serve-stale, one configuration).
- Resolution (HP06): the project host is 2 A records, no AAAA, TTL 300, same set
  on the system resolver, 1.1.1.1, 8.8.8.8, 9.9.9.9 and DoH (Cloudflare, Google);
  `supabase.co` is delegated root > `co.` (4 NS) > 2 NS on Cloudflare, no DS and
  no DNSKEY, no wildcard (an unused label is NXDOMAIN).
- Latency from one APAC vantage (HP08, 40 interleaved samples per host, new
  connection each): p50 phases (ms) project host dns/tcp/tls/ttfb 3/10/15/27,
  custom host 3/10/14/26, both through the SIN colo, 40 of 40 `200`. The
  eastern-US :00/:30 vantage was not measured (the vault AWS keys were rejected
  by STS, `InvalidClientTokenId`); ISP and `.co` TLD behaviour from other
  networks not measured.
- Custom-domain provisioning, two cycles on one project: verified in 221 s and
  66 s (the `_acme-challenge` TXT was asked for in the first only), `activate`
  `201` on the first call both times, host serving 1 s after.
- Harness: the Keycloak provider stores userinfo claims under
  `identity_data.custom_claims`. Docker container IPs are not routable from
  macOS, so resolver probes run `dig` inside the Unbound container.

## experiments/storage-surface - key facts (SS01-SS02 2026-10-10, n = 3; SS03-SS07 2026-10-12; SS11-SS12 2026-10-23; Pro org, ap-southeast-1, plus the local self-hosted rig; SS13-SS17, SS20a-c and SS21 2026-12-17, Team-plan org, storage server 1.109.3 then 1.112.1, storage-js 2.118.0)

- storage-surface (SS01, SS02; 2026-10-10, Pro org, ap-southeast-1, n = 3 runs
  each; `experiments/storage-surface/RUNLOG.md`). Self-provisioning, projects
  named `ss-<tag>-<epoch>`. The AWS SDK for JavaScript v3 is a
  dependency of `canary/` only and is spawned as a child process, so the
  compiled registry and the root typecheck do not need it; the harness runs
  from source for this experiment (`make probe`).
- Direct SQL delete guard (SS01a-b): `protect_objects_delete` on
  `storage.objects` and `protect_buckets_delete` on `storage.buckets` are
  statement-level BEFORE DELETE triggers. As `postgres`, `DELETE ... WHERE false` is already refused
  (SQLSTATE 42501) because it fires per statement. It accepts only the exact
  string `true` (`'on'` and `'TRUE'` are refused). `SET`, `SET LOCAL` in a
  transaction, and `set ...; delete ...` in one Management API query request
  all work. `TRUNCATE` is not covered (probed inside a rolled-back
  transaction; a committed TRUNCATE was not run). `storage.prefixes` is absent
  (3 of 3 runs).
- SQL-deleted objects are orphaned (SS01c): after a SQL delete the REST API and
  the S3 endpoint report the object absent, but a row re-inserted with the
  original `version` serves the original bytes again (REST and S3), while a row
  re-inserted after an API delete, or with a different `version`, does not.
  Inference from controlled reads, not a view of the backend. Persistence time
  and storage accounting not measured.
- List v2 (cursor) against v1 (offset) (SS01d): v1 latency grows about linearly
  with offset (DB-side `storage.search` at the last page, in milliseconds:
  43 / 217 / 864 at 5,000 / 25,000 / 100,000 rows); v2 is flat DB-side
  (about 1.2 to 1.5 at every size); client side it shows no depth trend beyond
  run-to-run noise of roughly 40 to 130 ms on single samples (one 131 ms first
  page at 100,000 rows in run 3). The per-run client-side ratios are in the derived table of SS01d in
  the RUNLOG. Flat prefix, SQL-inserted rows, one laptop vantage; the blog's
  14.8x figure is a 60-million-row benchmark and is not reproduced.
- S3 endpoint key canary (SS02; session-token auth with the service_role JWT,
  AWS SDK v3): of 40 keys, 18 round-trip on every operation (space, `+`, `=`,
  `&`, `,`, `;`, `@`, `:`, `$`, `!`, `'`, parentheses, `*`, `?`, nested paths,
  leading and trailing space), 19 are refused `400 InvalidKey` (including `%`,
  `#`, `~`, brackets, braces, backtick, `<` `>`, `"`, `\`, tab, and every
  non-ASCII key tried), 3 get `403 SignatureDoesNotMatch` (`a//b.txt`,
  `dot/./seg.txt`, `dot/../seg2.txt`). REST GET returned the same `InvalidKey` body (REST upload not recorded). Same
  result on both hosts and on both Bun and Node. On Bun the dot-segment 403 is
  the client rewriting the path after signing (local wire control); on Node
  and for `//` the request matches what was signed and the endpoint still
  answers 403. Dashboard-generated S3 access keys not exercised (no API to
  create them).
- Client action: restrict object keys to the 18-key class at upload; never
  send `//` or dot segments in a key; percent-encode path segments in REST
  calls (supabase-js with a plain `?` key: the upload succeeded and the S3 GET
  of that key answered 404 `NoSuchKey`; that the `?` went unencoded is
  inferred, the request URL was not captured).
- SS03-SS05 (2026-10-12; RUNLOG "2026-10-12 - SS03 to SS07"; managed one full run plus a SS03d and SS03k re-run,
  each self-hosted variant n = 1) are ONE module, `SS03`, that emits the SS03,
  SS04 and SS05 row ids against one target per run: a self-provisioned project
  (`make probe MODS=SS03`), or the self-hosted-defaults rig when
  `PVLAB_ENDPOINT_STACK_DIR` / `PVLAB_ENDPOINT_GW` are set (`make probe-sh`).
  Same keys on every target, so SS06 (`make ss06 RUNS=...`) and `pvlab --diff`
  line runs up. The canary (`canary/upload.ts`, `canary/battery.ts`) gets the
  target on stdin and runs under Node with raw `node:http`, because fetch
  decompresses gzip bodies. Fixtures (2 GiB, 64 MiB, 256 MiB gzip) are seeded
  into the gitignored `evidence/fixtures/`; `make clean-fixtures`.
- Versions: managed Storage 1.80.2; the pinned self-hosted compose 1.74.0. The
  rig's `storage-image` layer runs 1.80.2 locally, which separated version
  effects from backend effects.
- ETag form follows the backend: managed and the self-hosted s3 backend give
  the AWS multipart form (`-128` for 128 parts, `-4` even for a single 64 MiB
  PutObject, `-342` for a 2 GiB TUS upload); the file backend gives the object
  MD5. Per-part ETags equal the part MD5 everywhere; a multipart upload
  resumes from a new process via ListMultipartUploads + ListParts.
- Accepted and ignored on every target (docs mark most of them unsupported):
  wrong `x-amz-checksum-*`, wrong Content-MD5, a wrong aws-chunked trailer
  CRC32, PutObject `If-None-Match: *` and stale `If-Match` (overwrite),
  CompleteMultipartUpload `If-None-Match: *`, UploadPartCopy copy-source
  If-Match, and SSE-C / AES256 / aws:kms headers (the object is readable without
  the SSE-C key). PutBucketCors on a new name creates a bucket; GetBucketCors and
  GetBucketEncryption return a ListBucketResult; GetObjectAttributes returns the
  object bytes; HEAD `?partNumber=1` returns the whole length.
- Conditional reads: S3 GetObject enforces If-Match / If-Unmodified-Since at
  1.80.2 (managed and local) and ignores them at 1.74.0; S3 HeadObject ignores
  every conditional on every target. On managed REST paths (signed, public,
  authenticated) a CDN HIT returns 200 for a wrong If-Match. After an overwrite,
  managed `/object/authenticated` served the OLD bytes from cache for a ranged
  If-Match on the old ETag (206 HIT; also in the superseded run 1), and `/object/public` on a MISS
  returned new bytes despite the stale If-Match. Self-hosted 1.80.2 answers 412.
- Ranges: single ranges are right everywhere; S3 GetObject has no
  `Accept-Ranges`; a multi-range or `Bytes=` (capital) request to S3 GetObject
  returns the WHOLE object with 200 on managed and the s3 backend (may be
  MinIO's behaviour on the rig). Managed REST answers multi-range with
  multipart/byteranges (CDN attribution inferred, not measured). A REST range
  past EOF is 500 on `sh-s3@v1.74.0` (may be MinIO's behaviour).
- CORS on managed: `Access-Control-Allow-Origin: *`, no
  Access-Control-Expose-Headers on GET responses (a browser cannot read ETag or
  Content-Range), `etag` exposed on UploadPart. Self-hosted Envoy echoes the
  Origin and exposes `*`.
- Large and gzip objects (SS03k): Content-Length and bytes intact on every
  path, host and target, CDN-cached at 2 GiB; `Content-Encoding: gzip` comes
  back at 1.80.2 and is dropped at 1.74.0.
- CDN cache (SS03d/SS03k re-run with a fresh key per path and host; the first
  design read already-warm keys, superseded): presigned S3 is DYNAMIC; signed
  URL MISS then REVALIDATED (ranged) or mostly MISS (whole); public and
  authenticated MISS then HIT, and they share one cache entry per host (a read
  on either warms the other); the gateway and direct hosts do not share. A cold
  1 KiB range of a 2 GiB object answered within 1,718 ms to headers (that no
  whole-object fetch preceded it is inferred, not measured);
  one repeat took 31.5 s as a MISS. Private-bucket sharing not tested.
- TUS: 5 and 8 MiB chunks work (docs: 6 MiB only); resume after SIGKILL, also
  gateway to direct host; `Upload-Expires` 24 h managed, 1 h self-hosted s3,
  absent self-hosted file; an existing key without x-upsert is 409 (docs: 400).
- SS05: a client-side AES-GCM object round-trips by chunk-aligned ranges; the
  server records only size, type, ETag and cache settings; no content-type
  sniffing; image render refuses it (400); an owner-only RLS select policy holds
  on REST and on S3 with a user-JWT session token.
- Self-hosted rig on macOS (operator facts): the file backend needs xattrs, so
  the default `./volumes/storage` bind mount fails every upload (500
  InternalError, "The file system does not support extended attributes";
  `storage-volume` layer); the server verifies SigV4 against the host of
  `STORAGE_PUBLIC_URL`, so `127.0.0.1:8000` gets SignatureDoesNotMatch where
  `localhost:8000` works; MinIO on a named volume hits its free-space threshold
  (507) on a small Docker disk (`minio-hostdir` layer).
- SS07: 17 specific regions for a Pro org (same count as 2026-08-20); the
  published OpenAPI document (169 operations) has no KMS or customer-managed
  key operation; the only encryption match is `PUT /v1/projects/{ref}/pgsodium`.
- SS11 (2026-10-23, managed, storage 1.80.2, n = 1 run; RUNLOG "2026-10-23 -
  SS11 ... and SS12"): after an overwrite of a cached object, 6 of 8 trials
  without a purge (public URL, `/object/authenticated` ranged, another range of
  it, `download()` on a private bucket) served the old bytes through 50 or 51 s
  and the new from 55 or 56 s; 2 of 8 alternated old and new until 30 and 45 s
  (SS09b saw the same). A range never requested before the overwrite was as
  stale as the warmed one. `DELETE /storage/v1/cdn/<bucket>/<key>` with the
  legacy service_role key (`200 {"message":"success"}`) gave the new bytes from
  the read at 5 to 7 s in 4 of 4 trials (docs: up to 60 s); a new signed URL
  per read gave the new bytes from 0 s (every read a MISS).
- SS11: a 2304 MiB object completes through S3 multipart (144 x 16 MiB,
  concurrency 8, 39.2 MB/s from one laptop) and through TUS (384 chunks of 6
  MiB, 12.3 MB/s, ETag `md5-dash-384`); SHA-256 of a full GET matches and
  metadata, list, HEAD and GET all report 2,415,919,104 B. UploadPart
  concurrency 1/4/8/16 on 256 MiB: 23.6/30.8/32.4/36.4 MB/s, one upload each,
  limiter not measured.
- SS11e: two clients on one TUS URL did not both write at one offset. A PATCH
  still sending ended with 5 of 6 MiB stored, and the second client's request
  (sent at 1.5 s) was answered only then, at about 5 s; a second PATCH at
  offset 0 got `409 Upload-Offset conflict`, a HEAD got the first client's
  final offset and a PATCH there succeeded (object mixed by writer, valid by
  offset). How the server ended the first PATCH is not separated. Two
  tus-js-client processes resuming one URL: one fails with 409, the other
  completes a correct object.
- SS12 (self-hosted, 2026-10-23, n = 1 per variant): every API delete path
  frees the object's path at once. The file backend frees the bytes at once;
  MinIO (`RELEASE.2026-09-22T19-25-18Z`, untagged image in the pinned compose)
  holds them in `.minio.sys/tmp` and had released them about 240 to 260 s after
  the first delete in both runs (only the tail's last listing was kept, so one
  step or several is not recorded; cause not separated). A SQL delete
  (`allow_delete_query`) orphans the bytes on both backends, past bucket
  deletion. A killed TUS upload and an open multipart upload hold their data
  until a TUS DELETE / AbortMultipartUpload. The file backend on the default
  macOS bind mount still fails the 1 KiB preflight (xattrs), so nothing past it
  runs there.
- **Object versioning status machine and version ids (SS13-SS15, 2026-12-17, Team org, ap-southeast-1)**:
  server 1.109.3 in SS13, SS14 and SS16 run 1, 1.112.1 from 22:49 UTC; SS16
  matrices identical on both; n = 1 per arm except SS16 (2). `config/storage`
  reports `capabilities.object_versioning` true on a fresh Team project; it read
  false once in an early SS17 run (arm skipped, not reproduced in 8 projects
  since, cause unknown). Bucket `versioning_status`: omitted creates DISABLED;
  DISABLED to ENABLED and ENABLED to and from SUSPENDED accepted; DISABLED to
  SUSPENDED `400 InvalidParameter`; anything to DISABLED `400` (not in the
  enum). `PATCH config/storage` with `features.objectVersioning` returns 200 and
  changes nothing (no project toggle; unknown `features.*` keys accepted
  silently). Docs' status x write/delete table: 8 of 8 scored cells match
  (SUSPENDED replaces an unversioned current in place, ENABLED keeps every
  version, DISABLED keeps none). After a plain delete `download`, `info` and
  `createSignedUrl` give 404 and `exists` gives 400 (a marker is not
  distinguishable by `exists`). Read, restore, copy and delete by `versionId`
  work as documented: `move(p, p, { sourceVersionId })` restores with a new id
  and the source id is gone; removing the marker by id undoes the delete;
  removing a noncurrent id is permanent; `remove` of an unknown id returns ok
  with `data=[]`. RUNLOG SS13, SS14, SS15.
- **RLS on versions follows the select policy; public buckets expose old versions by id (SS16, SS17, 2026-12-17, Team org)**:
  an owner-scoped select policy covers noncurrent versions and markers;
  `archived_at is null` blocks reads and `move`/`copy` restore of old versions
  but a plain delete still works; no delete policy denies deletes and the
  `move` restore (403) while `copy` needs only select and insert; an open select
  policy lets another user list and read every version and marker but not
  restore or delete. Differs from the delete-objects page at one cell: with a
  delete policy and no select policy, `remove` (plain, by id, of a marker)
  returns `ok data=[]` and changes nothing in both runs, matching the storage-js
  2.116.0 docstring (delete and select); mechanism inferred. Public bucket: an
  anonymous `GET /object/public/...?versionId=<old>` returns 200 and the bytes
  after an overwrite and after a plain delete (CDN HIT), until the version is
  removed by id (400 from the first poll, n = 1); the current URL after a plain
  delete stayed 200 HIT to 56 s and 400 BYPASS from 61 s (the docs' 60 s CDN
  figure). Anonymous `info` by id answers with the size. RUNLOG SS16, SS17.
- **Lifecycle policy validation and the S3 protocol on versioned buckets (SS20a-c, SS21, 2026-12-17, Team org)**:
  `PUT /bucket/{id}/lifecycle`: 9 accept and 19 scored refusal cases match the
  docs (1000 rules ok, 1001 refused; id up to 255 chars; `newerNoncurrentVersions`
  1 to 100; `noncurrentDays` 3650 and 2147483647 accepted, 0 and -1 refused; prefix, tag and size filters
  `not supported in v1`; an `expiration` action refused); a PUT replaces the
  whole rule set; GET with no policy returns HTTP 400 with body `404
  NoSuchLifecycleConfiguration`; a policy can be set on DISABLED and SUSPENDED
  buckets and survives enabling. Expiry itself (SS20b, ~72 h) and SS18 are not
  run, pending work-supabase-lab#405. S3: `PutObject`, multipart overwrite and
  `CopyObject` over a key each add a version (responses carry no `VersionId`);
  `DeleteObject` adds a marker; every call with a version id (`GetObject`,
  `CopyObject` source, `DeleteObject` `VersionId`) answers `409
  NotSupported` (`HeadObject`: `409 Unknown`); `ListObjectVersions` returns 0 versions while REST holds the
  rows; `PutBucketVersioning` changes the status the REST API guards; `aws s3
  sync --delete` over 3 keys exited 0 and left a marker plus all versions on each
  (`ListObjectsV2` empty). Not measured: a Free-org project, SS16 on DISABLED or
  SUSPENDED buckets. RUNLOG SS20, SS21.

## experiments/pipelines - key facts (validated 2026-10-10)

- **Pipelines (PL, experiments/pipelines/, 2026-10-10).** The managed service
  cannot be driven with a PAT: the public Management API description has no
  pipelines route and `/platform/replication/{ref}/...` answers 401
  "Unsupported access token" while `/v1` answers 200 (PL01). A destination
  with no third-party credentials exists (DuckLake; catalog and storage can be
  Supabase projects per the docs), but creating one is Dashboard-only. All
  behaviour below is from the open-source engine image the docs say the managed
  service runs, pinned by commit, with a DuckLake destination on local
  containers, from a laptop with a 171 ms round trip to the eu-central-1 source:
  not managed-service figures. Initial copy of 1M rows (101 MB heap): 53 s from
  start to `sync_done`, 13.3 s of it copy (PL02). Lag tracks `batch.max_fill_ms`:
  p50 5577 ms at the 10000 ms default, 1131 ms at 1000 ms (PL03). RLS applies
  to neither the copy nor the change stream for a BYPASSRLS role; a role
  without BYPASSRLS silently copied only the 100 policy-visible rows of 1000
  (PL04). DDL: add/rename/drop column, drop NOT NULL and constant defaults
  propagate in about 5 s; tightening NOT NULL and volatile defaults are skipped
  with a WARN; an int-to-bigint change leaves the destination INTEGER and a
  later out-of-range value made the replicator process exit while the table
  state still read `ready` (PL05). 0 duplicates in 11 kill/stop trials, with and
  without a primary key (PL06; not a bound). A stopped pipeline retains WAL
  (about 410-620 bytes per 1 KB-class row written; linear in run 2, stepped in
  run 1); past
  `max_slot_wal_keep_size` (512MB) the slot went `unreserved` then `lost`
  (`wal_removed`) at the next automatic checkpoint, `CHECKPOINT` is refused for
  `postgres`, default restart exits with `ReplicationSlotInvalidated`,
  `recreate` rebuilds the table (PL07). The `etl_pipeline` add-on is listed at
  0.053 USD/h but a PAT PATCH is refused 400 (PL08). Not measured: managed
  copy time and lag, billing while stopped, Supabase-backed catalog/storage,
  BigQuery/ClickHouse/Snowflake.

## experiments/orioledb - key facts (validated 2026-10-10, hosted)

- UPDATE 2026-12-15: OrioleDB public beta claims scheduled backups, replicas and pause/restore for new projects (changelog 2026-10-01, not re-measured); OR09 ran on the alpha image and OR12 may be stale. Re-run as OR15. Source: docs/research/raw/2026-12-15-changelog-stocktake/stocktake.md.

Self-provisioning: one OrioleDB project (`POST /v1/projects` with
`postgres_engine: "17-oriole"`), one heap control, three extra OrioleDB
projects (feature battery, two conversion probes), all `small`,
`ap-southeast-1`, deleted by OR99. `make probe` runs OR01-OR10; numbers in
`RUNLOG.md`, artifacts `out/2026-10-10/`.

- The create-body field `postgres_engine` is typed deprecated `null` in the
  published OpenAPI document (read 2026-10-10) but was accepted and applied:
  the project reads back `postgres_engine` `17-oriole` (PostgreSQL 17.6,
  aarch64, `OrioleDB public beta 14`). The heap control read 17.11 on x86_64
  with `wal_compression` zstd (OrioleDB project: pglz), and was created with a
  2 GB disk against 8 GB for the OrioleDB project. Cross-project comparisons
  carry all three differences; compare `USING orioledb` with `USING heap`
  inside one project for the engine alone.
- The hosted `postgres` role has no `pg_checkpoint` (`CHECKPOINT` refused) and
  OrioleDB tables have no `xmin`; measure OrioleDB write volume with the
  `pg_current_wal_insert_lsn()` diff across the transaction.
- Unchanged-row upsert/UPDATE, 100,000 rows: 5,786,200 bytes of WAL on an
  OrioleDB table against 30,946,504 on a heap table in the same project; the
  OrioleDB table did not grow, the heap table doubled. Guards that wrote 0 on
  heap wrote 0 on OrioleDB; the guarded upsert (which locks every row) wrote
  5,616,512 on heap and 224 on OrioleDB. Ten all-row UPDATE rounds with
  autovacuum off: heap 7,659,520 to 84,148,224 bytes, OrioleDB constant at
  8,445,952; OrioleDB `n_dead_tup` still counts the updates (1,000,000), and
  `VACUUM FULL` is refused on OrioleDB tables.
- pgbench at `small`, 12 clients, 30 s, 2 runs, through the pooler (7.1 to
  7.8 ms round trip): no throughput difference between an OrioleDB and a heap
  table in the same project (ranges overlap in 3 of 4 script cells; 4-client
  cell 466.3 vs 463.3 tps). tpcb_like sits at the round-trip bound;
  select_only means 1625 vs 1517 (~7%, ranges barely overlap) is not
  resolvable at this run count. The vendor's 1.8x (8xlarge, TPC-C-derived) was not tested.
- Refused on an OrioleDB table: `CREATE INDEX CONCURRENTLY`, SERIALIZABLE,
  `VACUUM FULL`, `CLUSTER`, `ALTER TABLE ... SET ACCESS METHOD` (either
  direction on an OrioleDB table). Accepted: GIN/GiST/BRIN/hash, FKs to and
  from heap tables, triggers, RLS, partitions, TOAST, pgvector HNSW,
  publications and logical slots (decoded messages identical to a heap
  table), Realtime `postgres_changes` (6 of 6 events), Data API.
- `ALTER TABLE ... SET ACCESS METHOD orioledb` on a heap table ended the
  backend connection in 2 of 2 recorded attempts (OR08a/b), both reachable
  again 3 s later. Earlier unsaved hand probes suggested a crash loop that a
  restart did not clear; OR08 did not reproduce it (unverified). Do not run it
  on a project you need.
- PITR: `PATCH /billing/addons` pitr_7 answers HTTP 400 "Projects using the
  OrioleDB Technical Preview image do not support PITR addon." on the OrioleDB
  project and 200 on the heap control. Backups: `walg_enabled` false on the
  OrioleDB project, true on the control.
- A Free org created an OrioleDB project (`instances.orioledb` is true on the
  Pro, Team and Free orgs read), matching the changelog and not an earlier
  "Pro and up" assumption.
- The heap control's 2 GB default disk filled during a 1,000,000-row plain
  upsert (303 to 312 MB WAL per statement; `pg_wal` 0.69 then 1.29 GB with
  `walg_enabled` true); it passed with the disk set to 8 GB. Cause not
  isolated.
- 2026-10-23 (OR12, partial): `POST /v1/projects` with `postgres_engine:
  "17-oriole"` answered HTTP 400 "No compatible image exists for the selected
  database engine and release channel." without `release_channel` and with
  `"ga"`, 400 "Organization does not have access to the beta release
  channel." for `"beta"`, and created the project with `"preview"` (manual);
  `lib/pair.ts` sends `preview`. That project read PostgreSQL 17.11 x86_64 and
  `OrioleDB beta 19`, the same build and architecture as the heap project.
- OR12, go-tpc 80 warehouses on `small` from this machine (about 10 ms direct
  round trip): at 2 and 4 clients OrioleDB and heap were equal (331.9 vs
  332.6, 594.7 vs 589 NEW_ORDER tpm, n = 1 per cell), both at the round-trip
  bound (node CPU under 9%). The 8- and 12-client cells and the second pass
  did not run (connection resets, then the vantage's resolver), so DBArena's
  1.47x for this cell is neither reproduced nor contradicted. Heap wrote
  15.5x to 17.1x the WAL bytes of OrioleDB at equal tpm.
- OR12 xid reading: over the same go-tpc window the heap project's Postgres
  xid advanced 36,768 and the OrioleDB project's 61, while
  `orioledb_get_current_oxid()` advanced 36,625; OrioleDB-table writes do not
  consume 32-bit xids or age `datfrozenxid`. No wraparound was driven.
  `pg_database_size()` read 11 MB mid-load on the OrioleDB project while its
  relations summed to 429 MB (manual).
- 2026-10-26 (OR12, both client-side passes, laptop vantage, 7 to 9 ms
  direct round trip): OrioleDB ahead in 8 of 8 cells by 1.03x to 1.11x
  (2,4,8,12 clients; 438.6 vs 412.1 tpm at 2, 2324.9 vs 2133.6 at 12, pass
  1), tpm growing 5.30x and 5.17x for 6x the clients, node CPU at or under
  25.8%: still the round-trip bound, so DBArena's 1.47x is neither
  reproduced nor contradicted. The heap project read aarch64 and the
  OrioleDB project x86_64 that day, so the 3 to 11% gap is not attributable
  to the engine. Heap wrote 9.9x to 14.9x the WAL per cell; `blks_read` 0
  on OrioleDB.
- OR14 (2026-10-26): a transaction writing only an OrioleDB table took no
  Postgres xid (`pg_current_xact_id_if_assigned()` null, next xid
  unchanged); a heap write, alone or with an OrioleDB write, took one.
  `orioledb_get_current_oxid()` is `bigint`. Not run: OR13 (subscriber),
  OR09 on the `preview` image, any PITR restore of an OrioleDB table.
- 2026-12-24, local Docker only (`make probe-local`, image
  `17.11.0.032-orioledb`, OrioleDB 1.10.3; not a hosted project): OR16 - an
  OrioleDB table has `relfrozenxid = 0`, so `age(relfrozenxid)` reads
  2147483647 (a wraparound monitor flags it), autovacuum never picks it and
  it does not hold `datfrozenxid` back. OR17 - `serial`/`identity`/`nextval()`
  give an OrioleDB-only transaction a Postgres xid on every 33rd value
  (7 of 200), `CACHE 100` with a new connection per transaction on every one
  (40 of 40): OR14's "no xid" holds only without sequences. OR18 - logical
  replication from an OrioleDB publisher to a heap subscriber matched the
  heap control in every step (DML, PK change, 640 kB TOAST value, TRUNCATE).
  OR19 + #445 - with the `orioledb` library preloaded, no large transaction
  streams before COMMIT, heap tables included (`stream_txns 0`, spills to
  disk under `streaming = on`); the same image streams once `orioledb` is
  not preloaded, and stock `postgres:17` streams (`scripts/stream-ab.sh`).
  OR21 - base backup + archived WAL restored an OrioleDB table to a target
  time exactly (A rows kept, B rows gone). RUNLOG "OR16 to OR21".

## experiments/branching-nogit - key facts (validated 2026-10-10, Pro org, ap-southeast-1)

- UPDATE 2026-12-15: branches inherit parent config and functions (changelog 2026-10-15, not re-measured); the BN01 timeline may have moved. Re-run as BN04. Source: docs/research/raw/2026-12-15-changelog-stocktake/stocktake.md.

- **Branching without git: `POST /merge` applies the branch's migration
  history, not the schema difference `GET /diff` shows** (branching-nogit
  BN01-BN03, two runs each on 2026-10-10, Pro org, ap-southeast-1). A branch
  created with no `git_branch` reads `ACTIVE_HEALTHY` 1-2 s after the create
  call, before the parent's schema is on it (baseline table first seen after
  43-53 s; a diff read in that window proposes `drop table` for the parent's
  table, one trial by hand). `POST /projects/{branch_ref}/database/query`
  works on the branch ref (`GET /projects/{branch_ref}` is 404). A table, RLS,
  policy, privilege change, function, column and index written that way
  were all in `GET /diff` (default, `pgdelta=true`, `pgdelta=false`; default
  equals `pgdelta=false`) and none reached the parent: merge 201
  (`workflow_run_id`), nothing present after 245-258 s, parent history
  unchanged (BN01, BN03). `PATCH request_review: true` first changed nothing
  (BN03). The same objects written through `POST /projects/{branch_ref}/
  database/migrations` merged in 42-56 s with a history row (BN02, same
  branch and merge as a `/database/query` set that stayed out). By hand, once:
  the MCP `execute_sql` set stayed out and the `apply_migration` set merged.
  `pg_net` appears in every diff and was never installed on the parent. Not
  measured: the dashboard's own SQL Editor and Table Editor routes (a PAT
  cannot call them), so the blog's "tracked" is untested for the dashboard;
  `migration_version`; the dashboard merge-request screen.

## experiments/replica-routing - key facts (validated 2026-10-10, Pro org; RR02 2026-10-23, two runs; RR03 and RR04 2026-10-26, two runs each; RR06 and RR08 2026-10-28, two runs each; RR07 2026-10-28, three runs; RR09 2026-11-09, Team org, three runs, one complete; RR10 2026-11-10, Team org, one run; RR11 2026-11-10, Team org, four runs, three past RR11a; RR12 2026-11-11, Team org, two runs; RR13 2026-11-11, Team org, three runs)

- **The API load balancer's host is `<ref>-all.supabase.co` and the Management
  API does not return it** (RR01e, 2026-10-10): the Dashboard route
  `GET /platform/projects/{ref}/load-balancers` answers a PAT with 401
  `Unsupported access token`, and the replica's REST host is
  `<identifier>.supabase.co` (the `identifier` of the `READ_REPLICA` pooler
  entry). Both were found by name, not read from an API.
- **A GET through the load balancer reached the replica, a POST did not**
  (RR01f/g/h): replica in ap-southeast-1, primary in ap-northeast-1, from a
  Singapore workstation 40 of 40 GETs to `rpc/rr_whoami` were served by the
  replica and a `POST` to the same stable function and a `POST` insert by the
  primary. From Edge Functions pinned with `x-region` (10 GETs each): replica
  for ap-southeast-1, ap-southeast-2, ap-south-1, sa-east-1; primary for
  ap-northeast-1, eu-west-1, us-east-1, us-west-1. One project, one run.
- **The load balancer's log row names its own choice** (RR01o): `edge_logs`
  carries `request.cf.colo`,
  `load_balancer_geo_aware_info.available_supabase_regions`,
  `load_balancer_geo_aware_info.chosen_supabase_region` and
  `load_balancer_redirect_identifier` (the target's host). Chosen region
  followed the Cloudflare colo in all 9 groups seen, 8 distinct colos (SIN, SYD, BOM, GRU to
  the replica's region; NRT, DUB, IAD, SJC to the primary's). The rule is not
  separated: a distance rule and a fixed colo table both fit. Query with
  `source = 'edge_logs'` and `log_attributes['...']`; a select list using
  `split(...)[1]` among other expressions was refused with `Backend error!`
  (cause not isolated to `split`).
- **`inet_server_addr()` cannot identify a replica**: it returned the
  loopback address on both nodes. Use `pg_is_in_recovery()` plus
  `pg_postmaster_start_time()` (RR01, exploratory run).
- **`max_standby_streaming_delay` is 30 s on a replica and the primary, source
  `default`; `hot_standby_feedback` is off** (RR01l). A replica query held in a
  repeatable-read transaction was cancelled in 6 of 6 trials with SQLSTATE
  40001 `canceling statement due to conflict with recovery`, about 30 to 32 s
  after the primary ran UPDATE+VACUUM (3) or an ACCESS EXCLUSIVE lock (3)
  (RR01m/n). Replay stopped for that time: a row written on the primary
  afterwards was invisible on the replica for about the same 30 to 32 s, so the
  read-your-writes gap on a replica is bounded by this setting, not by network
  lag. Not run with `hot_standby_feedback` on.
- **First read after a write on a cross-region replica (Tokyo to Singapore,
  light load)**: 0 of 30 first reads missed, but the writing client took longer
  to return than replication took, so this bounds the gap for that client shape
  only (RR01i). Per-insert delay from database clocks is in RR01k (40
  inserts, includes clock skew; one insert took a few hundred ms).
- **Cross-region replica provisioning on Small**: entry and first answer at 271 s
  in the published run (roughly 150 s in an exploratory run with no artifact); removal 204,
  gone at once (RR01d, RR01p).
- **Resetting a project's database password** (`PATCH /database/password`)
  left the Tokyo session pooler refusing it for over 60 s in 2 exploratory
  runs; a fresh project's pooler accepted its create-time password at once.
- **The load balancer does not move reads off a stale replica** (RR02h,
  2026-10-23, two runs, same Tokyo primary / Singapore replica shape): with
  replica replay stopped by a replica query against a primary UPDATE+VACUUM,
  it sent 586 of 586 reads (174.6 s stop, run 1) and 98 of 98 (28.8 s stop,
  run 2) to the replica, ages up to 176,772 ms, 0 errors, 0 to the primary.
  Staleness is `stale_ms` from `rpc/rr_node` against a 250 ms heartbeat
  writer. A 1,500,000-row bulk insert did not lag the replica past 2,000 ms
  and filled the Small disk after 19.7 s (RR02g, run 1 only).
- **Nor off an unreachable one** (RR02i/j): `POST /restart` restarts both
  nodes, primary first; while only the replica was down (about 35 s per run)
  every load balancer read failed and none went to the primary. After
  `read-replicas/remove` of the only replica, the `-all` host kept resolving
  and answered errors from about 1 s after the remove call, then `HTTP 400 Load balancer does not seem
  to be configured properly.` until the 1,200 s watch ended (run 2), while
  the primary's own host answered every read. The Management API has no per-replica
  restart (OpenAPI document, as of 2026-10-23), so a replica-only outage with the primary untouched was not run.
- **Non-REST through the load balancer** (RR02f/k, one run): GraphQL is
  refused, 400 for POST and GET; Auth, Storage, Realtime (join, Postgres
  Changes, broadcast echo) and Edge Functions answer as on the primary.
  `edge_logs` names the primary for Auth and carries no redirect identifier
  for Storage or Realtime. The replica's own host serves REST GETs only; a
  `HEAD` there answers 400 `text/plain`, though the load balancer delivers
  HEADs to the replica (RR03g, 2026-10-26). The 400 has the shape of the
  replica host's POST 400 (RR04d, two runs): same header names (`Read
  replica does not handle POST requests for the path ...`), Content-Length
  75, the same as the POST 400's body (HEAD and POST are both four letters,
  so this fits a method-substituted template without proving one), no
  `x-envoy-*`, `content-profile` or `content-range`; inference: the same
  gateway method rule refuses it before the request reaches Envoy or
  PostgREST. The CORS preflight there answers 200 with the same
  allowed-methods list as the other two hosts, HEAD and POST included. A
  HEAD through the load balancer that the replica served answered 200
  (RR04d), so the replica host's method rule did not apply on that path;
  where the forward enters is not visible (`edge_logs` logs one row per
  client request, under the host the client addressed, so its rows cannot
  separate the two readings; RR04l).
- **With the primary and the replica in the SAME region the load balancer
  spreads GETs over both** (RR03h, 2026-10-26, two runs, both nodes in
  ap-southeast-1): replica/primary 111/89 and 94/106 of 200 from the
  Singapore workstation, 100/100 and 115/85 of 200 from an Edge Function in
  ap-southeast-1, 20/30 and 27/23 of 50 from us-east-1, 26/24 and 24/26 from
  eu-west-1 (chosen region `SIN` for the SIN, IAD and DUB colos, the only
  region available). Run 2's workstation keep-alive order switched node at
  92 of 199 transitions (the Edge Function ap-southeast-1 order at 108 of
  199); per-request choice is the inference, the rule is not visible. The
  cross-region "GET goes to the near region" facts above hold for a pair in
  two regions only. Any GET through `-all` can land on the primary or the
  replica, so a client cannot rely on either.
- **RLS, `auth.uid()` and keys behave the same on the replica** (RR03d/e,
  two runs, supabase-js 2.118.0): an ES256 user token read the user's rows
  only (3 and 5, 0 of another tenant) on the replica host and through
  `-all`; legacy anon JWT, `sb_publishable_` (with or without Bearer),
  legacy service_role JWT, `sb_secret_` and an HS256 user token (minted with
  the legacy secret that `GET /v1/projects/{ref}/postgrest` returns as
  `jwt_secret`) all answered on the replica host as on the primary. A
  supabase-js client on the replica host carries the token with
  `accessToken: async () => token` or `global.headers.Authorization`;
  `auth.setSession` there fails (`Failed to parse JSON`; RR02f: the replica
  host answers Auth paths with 400) and the next read goes out as anon: 0
  rows, no error. `signInWithPassword` through `-all` works (both runs) and
  `setSession` through `-all` works (run 2; run 1 failed from a module bug)
  (Auth goes to the primary; the token's `iss` is the primary host).
- **Method decides routing** (RR03f): through `-all`, `rpc(fn, {}, { get:
  true })` served stable, security-definer and volatile read-only functions
  from either node (200); a writing function by GET answered 405 SQLSTATE
  `25006` from either node (PostgREST runs GET read only); `rpc(fn)` (POST)
  went to the primary 5 of 5 for every function. supabase-js 2.118.0 sends
  HEAD for `{ count: 'exact', head: true }` (RR03g). postgrest-js 2.118.0
  retries GET/HEAD answered 503/520 by default; two replica 503s in run 1's
  `edge_logs` (RR03k) do not appear in the module's results, most likely
  answered on the retry.
- **Lag at 50 single-row inserts a second, same region** (RR03i, 300 s, two
  runs): replica host `stale_ms` p50 17 and 21 ms, p95 28 and 30, max 91 and
  99, against the primary host's p50 12 (the 20 ms insert period is inside
  both; clock skew between the two hosts only in the replica figures);
  `pg_stat_replication.replay_lag` p50 2.2 and 2.1 ms, max 2.5 and 3.4 ms.
  Not measured: heavier write rates, two replicas.
- **Read-your-writes through `-all` held in the same-region shape from this
  vantage** (RR04e-g, 2026-10-26, two runs): a POST then an immediate GET of
  the row, both through `-all`: 0 misses (row not visible) of 108, 25 and 93
  replica-served GETs (run 1) and of 107, 28 and 95 (run 2), raw fetch,
  supabase-js 2.118.0, and raw under 50 inserts/s. Likely mechanism
  (inferred, not separated): when `rr4_seen` ran on the replica, the last
  replayed commit was 29 to 31 ms old at p50 in the arms without background
  writes (`replica_replay_age_p50_ms`), against `replay_lag` p50 2.3 to 2.7
  ms (sampled once a second; max 33.5 and 34.7 ms in RR04e), so the GET
  reached the replica well after the row had replayed. 0 misses of 456
  replica-served reads over both runs. A client much closer to the
  database, or a replica whose replay stops (RR04j), can read stale; neither
  was run as read-your-writes.
- **The same-region split does not follow read load, four busy loops on
  either node, a stopped replay or a node down in a restart** (RR04h-k, two
  runs): replica share 46.5 to 51.1 % at 1, 8 and 32 concurrent readers (up
  to 1,125.1 requests a second, 0 errors); 48.7 to 50.8 % with four busy
  loops on either node (which barely slowed REST reads, so a slow node was
  not tested); with the replica's replay stopped (RR02h method,
  `pg_wal_replay_pause` refused 42501) `-all` sent 46 of 102 (run 1, one
  stop, all 46 stale) and 180 of 343 (run 2, three stops, 160 stale) reads
  in the stale window to the replica, heartbeat ages (`stale_ms`) up to
  29,613 and 30,669 ms. During `POST /restart` reads that `-all` sent to whichever
  node was down failed (`edge_logs` 521/522 to both nodes); while only the
  primary was failing it served 14 and 13 reads from the replica and failed
  12 and 9. Same result as RR02h/i cross-region, now with an equally near
  alternative node.
- **`max_standby_streaming_delay` through `PUT config/database/postgres`**
  (RR02d): HTTP 200 and config `600s` both runs, but the replica's
  `pg_settings` read `600000ms` in run 1 and `30000ms (default)` in run 2 at
  the same point; read it back on the replica before relying on it.
- **Reads through a custom domain all reached the primary; a second client
  on `-all` gets reads to the replica** (RR06, 2026-10-28, two runs, same-region Small
  pair): 200 of 200 anon GETs and 50 of 50 user reads through the custom host
  were served by the primary in each run, while the interleaved `-all` GETs
  split 105/95 (run 1) and 102/98 (run 2) replica/primary. A token from `signInWithPassword` on the custom
  host carries `iss` = the project host and read correctly (user's rows,
  `auth.uid()`, 0 foreign) on the custom, `-all`, replica and primary hosts.
  An Auth client on the custom host plus a data client on `-all` with
  `accessToken` reading the Auth client's session: 140 of 140 reads correct
  over two runs (70 per run) across a `refreshSession`, POST writes on the
  primary, `dataClient.auth.getSession()` throws. A Cloudflare Worker sending GET/HEAD `/rest/v1/*` to `-all` and the
  rest to the custom host also worked with one client (run 2, `*.workers.dev`
  host); run 1's Worker on a hostname in the lab zone never resolved on the
  workstation within 8 min (inferred, not separated: a cached miss from a
  lookup before the record existed; SOA minimum 1800 s per the module's
  comment, not in the artifact). The module now asks 1.1.1.1 before the
  system resolver; run 2 used `*.workers.dev`, so that wait was not tried on
  a lab-zone hostname. An OAuth or SAML round trip through the Worker was not
  run (one `GET /auth/v1/authorize?provider=github` answered 400 with no
  provider configured); nor was browser CORS through it.
- **The splitting Worker on the app's own hostname carries OAuth, SAML and
  CORS; the provider still registers the custom host** (RR07, 2026-10-28,
  runs 1 and 2 of three, RR06's shape, Worker on a Workers Custom Domain in
  the same zone): serving 3 s and 6 s after `wrangler deploy` exited. OAuth
  (PKCE, mock issuer in the Keycloak slot) entered at the Worker, custom or
  project host always got `redirect_uri` `<custom-host>/auth/v1/callback`, and
  the code exchange through the Worker worked; the session's reads through
  the Worker were correct (30 of 30 per run). SAML is available on the Pro
  org; the SP entity ID and ACS are the custom host's whichever host serves
  the metadata, and an ACS POST through the Worker signed in. CORS headers
  through the Worker matched the custom host and `-all` in 9 of 9 comparisons
  per run, and a headless Chromium page on another origin signed in, read and
  wrote through it. The hop added 1.6 ms (run 1) and 20.3 ms (run 2) at p50
  over 50 interleaved GETs, not separated from Cloudflare location effects.
  Run 0 failed on the module's own DNS wait: a Bun `Resolver` instance that
  asks before the record exists keeps the `ENOTFOUND` (ad-hoc probe, not in
  an artifact), the likelier cause of RR06 run 1's miss too (inference).
- **Hot-standby conflicts against 1 to 7 s Data API reads on a same-region
  replica** (RR08, 2026-10-28, two runs, Small pair, ~2,000 updated rows a
  second plus VACUUM every 30 s on the primary, 4 + 4 readers as
  `authenticated`): `PUT config/database/postgres` set
  `max_standby_streaming_delay` and `hot_standby_feedback` on both nodes by the
  first read 10 s later, no restart, 6 of 6 changes. At the defaults no read
  failed at the client, yet the replica counted 436 and 288 snapshot
  conflicts, reads ran up to 11,547 and 13,021 ms and replay stopped for up to
  about 30 s (heartbeat age max 29,025 and 28,874 ms). Inference, not
  measured: PostgREST retried each cancelled transaction (PostgREST before v16
  does, issue 3673); a PostgREST that does not retry would most likely surface
  them as 40001. 5s capped the lag near 5 s (max 5,528 and 5,259 ms) for the
  most conflicts (1,404 and 863) and the slowest reads (up to 19,358 and
  18,899 ms; 3 past a 30 s client timeout); 120s cut conflicts (316 and 131)
  but let replay stop for up to 122.8 and 120 s. Feedback on: 0 conflicts,
  reads at most 250 and 236 ms stale, and VACUUM on the primary left up to
  26,500 and 26,000 dead tuples a pass against 13,000 at the defaults; one
  120 s replica transaction grew that to 210,000 in four passes. Feedback did
  not stop replay waiting behind a brief ACCESS EXCLUSIVE lock (largest age
  6,292 and 6,736 ms); no read was cancelled by it at the 30 s delay. Steady
  lag at 4 inserts a second: `replay_lag` p95 3.7 and 2.1 ms (#276).
- **Cold reads, a primary with a busy disk and edge_logs per hostname, on a Team
  org** (RR09, 2026-11-09, run 3 complete; Small pair in ap-southeast-1,
  `rr9_cold` 3.81 GB of heap against the 2 GB of memory the compute docs give
  Small, 50 random primary-key reads per GET, 8 clients, 90 s per arm): through
  the custom host 9825 of 9825 requests were served by the primary, through
  `-all` 1529 primary / 1629 replica with buffer misses 60294 / 58754 (49.4 % on
  the replica). With four sequential scans running, the primary's node_disk read
  103.5 MB/s over 212 s that also held the RR09f point reads, and `-all` split
  4989 / 4961; primary point reads ran 76.8 / 102.2 ms p50 / p95 against 64.7 /
  87.3 without the scans (one run per arm, different key ranges), so a busy disk
  did not move the split. `edge_logs` held 80 rows for 80 tagged GETs, each under
  the hostname the client addressed (the custom host under its own name) and each
  `-all` row with the node it went to; after the load and RR09c, with no wait for
  replay, requests routed to the replica answered 503 (20 of 20 on its own host)
  and `-all` still sent it 11 of 20. RR02h and RR04j saw the same routing to a
  replica whose replay was stopped, which answered 200 with stale rows. Run 1
  added the replica after a 3.9 GB load (total relation size; heap 3.81 GB) and
  setup 204 never served in 45 minutes; why was not read (a slow base backup and
  the disk change are both open, RUNLOG). Runs 2 and 3 added it to the empty
  primary (first session connection 181 s and 182 s after the setup call) and
  loaded afterwards; both served. No arm waited for replay after the load; that
  the replica was still replaying in RR09d and RR09e is inference (its node_disk
  read 3970.9 MB during the custom-host arm, which sends it no requests). RR09g,
  the removal watch, was not run.

- **Replicas around a 15 to 17 move by logical replication** (RR10,
  2026-11-10, one run; Small, `pitr_7`, 24 GB disks; 3.9 GiB table). A source
  with a read replica published and fed two subscriptions; its replica did not
  have to go (the docs list deleting replicas as a prerequisite of the in-place
  upgrade, https://supabase.com/docs/guides/platform/upgrading, read
  2026-11-10). A target replica added to the empty project before the
  subscription served in 182 s and followed the copy (lag up to 81,396,272
  bytes and, separately, 17,970 ms); one added about 38 minutes after a
  finished copy never got a pooler entry in 60 minutes. RR09 run 1's replica,
  added after a 3.9 GiB load, never served in 45 minutes (pooler entry not
  recorded). Both replicas that followed a large write logged `No space left
  on device` on the replica, then `terminating any other active server
  processes` (hand read, `out/2026-11-10/rr10-manual-reads.md`).
- **Every new 17.11 project read shared its `system_identifier` with
  another** (24 of 26 reported 7703759698107299042 and 2 reported
  7703760980994770283, 2026-11-10; RR10 hand read, RR11a runs 1-4; RR11's
  projects and RR10's A and B in ap-southeast-1 on one Team org, default size
  or Small). Postgres names a table-sync slot
  `pg_<subscription oid>_sync_<table oid>_<system identifier>`, all three
  read on the subscriber, so two new targets whose identifier and OIDs match
  (subscription/table OIDs 17650/17643 on 10 of 16 subscribed targets,
  RR10's A and B and RR11 runs 2-4; five other combinations; the
  subscription OID was the table OID plus 7 on all 16) compute the same slot
  name on the source. Three of three concurrent pairs with matching names
  left one target's table in `f` with its count equal (RR10, RR11c runs 3
  and 4); in RR10 (apply worker up, RR10f) and RR11 run 3 (RR11e) it still
  missed rows written afterwards 30 s later, while run 4's (T3) was `r` with
  501,000 rows by RR11e. RR10's S walsender logged `already exists`, then
  `does not exist`; RR11 searched no log for slot errors. Concurrent pairs
  whose OIDs differed did not collide (RR11 run 2, the controls in runs 3
  and 4). Postgres drops a table-sync slot at sync-done, so starting a target
  only after every earlier one has every table `r` should avoid it (Postgres
  code, and once in RR11 run 2: T3 after T2, both 17650/17643), but only
  while no earlier target with the same values is stuck: in RR11 run 4 a
  stuck target's states read as it taking the next same-named slot,
  recovering, and stranding the newer target (states; no log searched). Check `pg_subscription_rel`
  for all `r` and a marker row, never counts alone.
- **`create subscription` lands in the subscriber's Postgres log with the
  password** with `log_statement` `ddl` (read on 7 of the 14 subscribed
  targets: one each in runs 2 and 3, all five in run 4); 11 of 11 targets
  without a `set` logged it (RR11f runs 2-4; counts only); `set log_statement = 'none'` in the
  same session first kept it out (3 of 3; run 4's like-for-like control
  through the same session-pooler path without the `set` was logged).
- **A subscription from one project to another connected from the target's
  own IPv6** (RR12, 2026-11-11, two runs, ap-southeast-1, one Team org, S on
  15.19, targets on 17.11): the source's `pg_stat_replication` showed in
  `client_addr` the address `db.<target ref>.supabase.co` resolves to (the
  text cast renders it as a /128; all three db hosts had an AAAA record and
  no A record). An already-streaming walsender was still on the source 20 s
  after the restriction's apply call (in force not read), but after T disabled and re-enabled
  its subscription, none of 100 rows inserted on the source arrived in 60 s
  and the source listed no walsender; allowing only the target's /128 in the
  IPv6 list let it catch up in 5-10 s. A second project's (T2's) `create
  subscription`, run while the source allowed only T's /128, hung until T2
  cancelled it with a statement timeout at 120 s (run 2; run 1's client gave
  up at 120 s), despite `connect_timeout=10`; RR13 run 1 saw a `create
  subscription` with no `connect_timeout` end in the same `57014` statement
  timeout with the source open, so a hang alone does not show a block. Not run: a source with the
  IPv4 add-on; a target in another region; a subscription through the
  session pooler; a walsender beyond 20 s; whether the target's address
  changes on resize, pause and restore or upgrade (RR13, next bullet, ran
  the IPv4 add-on and a restart).

- **With the IPv4 add-on on the source, a subscription from another project
  arrived over IPv4 from an outbound address that its own db host's DNS
  records do not show**
  (RR13, 2026-11-11, three runs, ap-southeast-1, one Team org, S on 15.19,
  targets on 17.11; S had an A record and no AAAA 10 s after the add-on
  PATCH). Two targets presented different addresses (runs 2 and 3); with only
  the first target's /32 allowed, the first caught up and the second got none
  of 100 new rows in 120 s. The
  target's own pg_net request to an IP echo service left from the address the
  source saw (run 3, both targets), so that reads it without opening the
  source. The first target's address held across a forced reconnect (all
  runs) and a `POST /restart` (run 3; whether Postgres restarted was not
  read). Run 1's second target's `create subscription` ended in a `57014`
  statement timeout with the source open (duration not recorded; cause not
  found; runs 2 and 3 created in 5 s). Not run: restore, upgrade or compute change, more targets,
  other regions.

## experiments/scoped-pats - key facts (SP01-SP10, validated 2026-10-10)

Scoped personal access tokens (GA, https://supabase.com/changelog/scoped-personal-access-tokens-ga)
against the Management API. Self-provisioning, no OpenTofu state.

- Creation has no API. The public `/v1` OpenAPI document (115 paths, 170
  operations on 2026-10-10) has no access-token creation operation, and the
  dashboard's route `GET /platform/profile/access-tokens` answers a PAT
  `401 "Unsupported access token"` (SP01a/b). Modules that need a token of a
  chosen scope skip with the dashboard hand-off until `PVLAB_SCOPED_PAT_<ROLE>`
  is set (`ORG`, `RO`, `DBRW`, `NARROW`, `MEMBER`, `REVOKE`, optional
  `PVLAB_LEGACY_PAT`); fixtures come from `PVLAB_PEER_FIXTURE` / `_OTHER`.
- The OpenAPI document declares `x-fga-permissions` on 164 of 170 operations
  (73 distinct names). SP02 generates its 59 probes from it and compares the
  refusal it predicts with the observed 403 `missing_permissions`. Reading
  (outer OR, inner AND) is a hypothesis until a narrow token is run.
- The lab's own `SUPABASE_ACCESS_TOKEN` has the `sbp_fc` format (the docs' mark
  of a scoped token). With it: `GET /v1/profile` is 403 "requires a
  user-scoped access token", `supabase whoami` exits 1 on that 403, `supabase
  orgs list` and `projects list` exit 0 (SP06); all 59 SP02 probes pass the
  permission check (53 of 59 2xx, 0 `missing_permissions`; 6 other 4xx that
  look feature-absent, read from the status codes only).
- `/database/query/read-only` refuses `create table` with SQLSTATE 25006 and
  `/database/query` creates it (SP05 control).
- `x-ratelimit-remaining` is a per-route counter (limit 120): the same route
  falls 117,116,115,114; two alternated routes keep separate sequences (SP10).
  An SP04d comparison of two tokens is valid only on one route.
- Not measured, with prerequisites in RUNLOG.md: Q14 org-scoped token on
  production, the per-permission matrix and 403 body, SQL read-only without
  Database read-write, the project boundary, creator-role tracking (needs a
  second human), revocation latency, immutability and expiry (dashboard-only).

## experiments/mcp-scoped-access - key facts (M00 and M09 2026-12-17, n = 1, local, read-only, no project created, Team-plan lab org)

Setup: the OAuth-app and MCP scoped-access toggles from LW16 (docs say private
beta, the launch blog says public alpha), probed through specs and metadata
only. M01-M08 and M10 (project selection, branch parentage, read-only mode, role
caps, revocation, elicitation) need an OAuth app with the settings, a consent
click and Developer and Read-only members: owner-gated, not run
(work-supabase-lab#404).

- **No OAuth-app management operation in any spec (M00a-M00d)**: v0 (129
  paths), v1 (118) and v2 (67) hold 0 operations that list, create, update or
  delete an OAuth app. The only scoped-access field is `project_refs` on
  `OAuthTokenResponse_Output` (returned with the token, nothing sets it);
  `/v1/oauth/authorize` takes `organization_slug`, `project_ref` and
  `resource`. `GET /platform/oauth/apps` answers 401 to a PAT. The OpenAPI
  scope list has 26 entries including `database_token_access:read` and
  `:write`; the MCP server's protected-resource metadata advertises 13 and
  neither of those (metadata only, no token requested). 4 orgs, 64 entitlement
  keys each, none shaped like scoped access (two matched the module's regex,
  `auth.custom_oauth.max_providers` and `project_scoped_roles`, judged
  unrelated by name only) (a flag outside `/entitlements` is
  not excluded). v1 grew +2 paths against the 2026-12-15 list, including a Beta
  RFC 8693 token exchange at `/v1/projects/{ref}/oauth/token`. Verdict on
  whether the toggles are reachable by API: unresolved, one look at the OAuth
  Apps tab decides it.
- **MCP default-connection metadata (M09)**: the authorization-server metadata
  advertises a `registration_endpoint` (dynamic client registration) and no key
  for project selection or member permissions. `GET /mcp` without a token
  answers 401 with a `resource_metadata` challenge with or without
  `?project_ref=`; the protected-resource document echoes a made-up
  `project_ref` into `resource` before authentication (reflected, not
  validated at that step; whether the token step enforces the pin is M01,
  not measured). The Team lab org has 1 Owner and 1 Administrator, so the
  role-cap arms (M05, M06) cannot run. RUNLOG M00, M09.

## experiments/trusted-partner-token - key facts (T00-T03 2026-12-17, n = 1 per probe, local, Team-plan lab org, ap-southeast-1; run 2 published)

Setup: the Trusted Partner database-access route (guide says private alpha,
partners Supabase approves). The lab has only a PAT, no partner or OAuth token,
so the success path, the 409 rows and token expiry are blocked, not guessed.
T01 and T02 are proxies (the read-only route and the query route's `postgres`
session), not the partner path. Run 2: 13 pass, 2 fail, 1 skip; 3 projects
created and deleted. Not measured: role creation, SSL and JIT state change on
success, OAuth-token-as-password, pooler variants, the 24 h boundary, consent
and revocation screens (work-supabase-lab#404).

- **Refusal contract for a non-partner caller (T00, 7 of 9 doc rows match)**:
  the route appears in no v0, v1 or v2 path. A PAT on a real project, with or
  without an empty body, gets 403 `Database role setup requires an OAuth access
  token`; a nonexistent well-formed ref 404; a short or upper-case ref 400
  `Invalid project ref: <ref>`; no Authorization header 401 `No access token
  provided`; a PAT on a branch ref the same 403, so the doc's 409 branch row sits
  behind the credential check, and the 409 `Postgres 17 or later is required`
  row is unreachable too (a Postgres 15 project got the same 403). Differs
  from the doc: a non-JWT bearer gets 401 `JWT could not be decoded` (doc:
  `Invalid access token`) and a JWT-shaped bearer with a bad signature gets
  401 `JWT failed verification` (doc: `JWT could not be decoded`). GET and
  DELETE, and POST on the `/v1/partners/...` spelling, answer 404; refused
  calls left SSL enforcement, JIT state and the 30-role list unchanged.
- **Read-level role proxy (T01, through `POST /database/query/read-only`)**:
  `supabase_read_only_user` has `rolbypassrls`, is a member of `pg_monitor` and
  `pg_read_all_data`, and read 17 of 17 existing relations including
  `auth.users`, `vault.decrypted_secrets`, `cron.job` and `pg_authid` (row
  counts only); on a forced-RLS table with 3 rows it sees 3, `authenticated` 0.
  It sees other backends' query text. Of 16 write and server-operation cells
  none succeed (DDL/DML 25006 from the read-only transaction, which confounds
  the privilege reading; file, program and replication operations 42501). The
  query route's own `postgres` session allowed 13 of 16 (refused:
  `pg_read_file`, `lo_import`, `COPY ... TO PROGRAM`). Whether a partner
  write-level session maps to `postgres` is the doc's claim, not measured.
  Run 1's T01 numbers are void (the query route's session cannot `set role`
  to that role). T03 (24 h expiry) skipped. RUNLOG T00-T02.

## experiments/free-email-templates - key facts (validated 2026-10-10)

Source claim: changelog 2026-06-03, https://github.com/orgs/supabase/discussions/46599.
Measured on new projects (free n=3 across two free orgs, Pro control n=1),
Management API `PATCH /v1/projects/{ref}/config/auth`, ap-southeast-1:

- Free project on default SMTP: each of the six `mailer_templates_*_content`
  fields alone, all six `mailer_subjects_*` in one PATCH, and the seven
  notification-template content fields in one PATCH are all refused with HTTP
  400 `Email template modification is not available for free tier projects
  using the default email provider. Please upgrade your plan or configure a
  custom SMTP provider.` (0 of 6 persisted, 3 of 3 runs for content and
  subjects; notification templates n=2). A non-template PATCH (`site_url`) and
  enabling a notification flag return 200.
- Same project after writing dummy custom SMTP fields (host, port, user,
  password, admin email, sender name; the write accepts a host that is not an
  SMTP server): 6 of 6 content PATCHes 200 and persisted, subjects 200.
- `smtp_host` alone did not lift the refusal (400, n=2). One PATCH carrying the
  SMTP fields plus a template field succeeded (n=3).
- Clearing the SMTP fields (null) returned 200 and the stored custom templates
  were gone (6 of 6 equal to default text, n=2); template writes were refused
  again (n=3).
- Pro-org control, default SMTP: 6 of 6 content PATCHes, subjects and
  notification templates all 200 and persisted (n=1).
- Not measured: pre-2026-06-03 free projects, email delivery, which SMTP
  fields lift the lock, the dashboard path, other plans.

## experiments/mgmt-api-faults - key facts (MF01-MF05 validated 2026-10-10, MF06-MF08 2026-10-23)

Fault injection in front of the Management API (local proxy container; the CLI
via a profile file whose `api_url` is the proxy, the OpenTofu provider via
`endpoint`, the harness via `mgmtBase`). Every fault is injected; no real 5xx
was observed. Counts are proxy-log rows. Pro org, ap-southeast-1, one trial per
cell unless the RUNLOG says otherwise.

- Harness `mgmt()` never retries (1 attempt on 500/502/503/504, MF01a).
  `functionPresent()` retries 429 only, a fixed 15 s sleep (3 attempts, about
  30 s for two 429s); a 500 on its read returns `present: false` with `status`
  500 (MF01c). `mgmt()` throws `TimeoutError` at its 30 s default (MF01d).
- supabase CLI 2.120.0: GET, PUT and DELETE get 6 attempts per call with no
  pause on a 500 (GET: also 502/503/504); POST gets 1 attempt on 500, 502, 503,
  504 and 429; 429 is not retried for GET either (MF03a-c). Per-attempt timeout
  60 s (a 100 s hold gave attempts at 0, 60, ..., 300 s, exit after 360 s,
  MF03e). A held POST is not resent: the create lands, the CLI exits 1 at
  60 s (MF05a).
- OpenTofu provider (supabase/supabase, version in the experiment lock file):
  retries GET (4 attempts on a persistent 503; 2 on a single 500 or 429), does
  not retry POST, PATCH or DELETE on 500 (MF04a, d, e, f). Waited a 130 s held
  create without giving up (MF05b).
- A create answered 500 after upstream created the project leaves state empty
  and an orphan upstream; re-apply gets 400 (name already exists in the org)
  until the orphan is deleted (MF04b-c). The same-name 400 is the only
  duplicate protection observed (MF02c); a retry with a fresh name is not
  covered by it (MF07c).
- Partial apply: project in state, settings write failed (MF04d0); a settings
  write that landed but answered 500 converges at the next plan (MF04d2); a
  DELETE that landed but answered 500 leaves a state entry that destroys
  cleanly later (MF04f2-f3).
- Connection faults (MF06, 2026-10-23, CLI 2.121.0, n=3): the CLI retries a
  GET 5 times on an RST, a FIN and a TLS failure (6 attempts or 6 TCP
  connections; 2-11 ms first to last for RST and FIN), and makes 1 attempt for
  a create POST; Bun and Node `fetch()` made 1 attempt wherever countable.
  The CLI prints the same "HttpClientError: Transport error" for reset,
  close, refused, TLS and DNS failures; Bun reports `ECONNRESET` for both RST
  and FIN and `ConnectionRefused` for an unresolvable host on GET. Attempt
  counts on refused and DNS were not countable.
- A create whose connection is reset after upstream answered 201 leaves an
  orphan for the CLI (exit 1, same message) and Bun `fetch()` (MF07a-b, n=1).
  A fresh-name retry made 2 projects for 1 intended (MF07c); listing for the
  sent name before retrying found and adopted it, 1 project (MF07d).
- `created_at` on a fresh project preceded the create request by 219 s
  (MF08a) and 486-564 s (MF07e, 5 projects in a 43 s run): do not filter or
  age projects by it. `lib/reconcile.ts` (prefix, org, a JSON Lines ledger of
  acknowledged creates, grace from its own first sighting, exit 3 on orphans)
  found the one induced orphan and only it (MF08b).
- Not measured: real 5xx bodies, PATCH through the CLI, writes answered
  502/503/504/429 in the provider, docs claims, connection faults against the
  provider, a reset mid-body, DNS timeouts.

## experiments/pg-minor-17-11 - key facts (validated 2026-10-10, local Docker, supabase/postgres 17.6.1.178 -> 17.11.0.004 and 15.14.1.178 -> 15.19.0.004)

Local only, no managed project. Each module starts the old image on a fresh
data directory, builds a fixture, stops it, and starts the new image on the
SAME data directory (binaries replaced, data kept; not the hosted upgrade
procedure). Reference answers come from a sequential scan or from a count that
does not use the code under test. Details: RUNLOG.md.

- **pgcrypto bf / blowfish / cast5 were stored unencrypted on the old image
  and fail to decrypt by default on the new one (PG01).** The sentence is
  visible in the ciphertext bytes, a wrong key decrypts, and on the new image
  right and wrong key both raise `encrypt error: Cipher cannot be initialized`
  unless `ignore-cipher-failure=1` is passed (then both decrypt). The old image
  rejects that option (`Illegal argument to function`), so it exists only after
  the upgrade. A wrong-passphrase scan flags the three ciphers on the old image
  and flags nothing on the new image by default (the values error like
  properly encrypted ones, with a different message); run it before the
  upgrade or with the option. aes128, aes256, 3des and the default are
  unaffected. Same on 15.14 -> 15.19. Public-key variants not measured.
- **A non-built-in RESTRICT / JOIN estimator needs superuser on the new image
  (PG02).** As `postgres`: refused with 42501 for CREATE OPERATOR and for ALTER
  OPERATOR; `eqsel` accepted. As `supabase_admin`: accepted. `postgres` cannot
  create C functions (42501 permission denied for language c). Operators created
  on the old image keep working; `pg_dump` restored as `postgres` fails (2 of 3
  operators missing), as `supabase_admin` is clean. Same on both pairs.
- **btree_gist float4 / float8 indexes with NaN return wrong counts and
  REINDEX INDEX CONCURRENTLY fixes them (PG03).** On the old image 5 of 10
  predicates (float4) and 7 of 10 (float8) disagree with the heap, for example
  `x = 'NaN'` returns 0 of 50; a stale index on the new image still disagrees on
  3 and 5; after reindex and for a fresh index, 0. amcheck 1.4 / 1.3 has no
  GiST check on these images.
- **ltree values over 14,654 labels compare wrongly on the old image (PG04).**
  First wrong n is 14655 on both pairs (19 of 34 sweep values); the B-tree
  built on the old image fails `bt_index_parent_check`. On the new image
  comparisons are right; the stale index passed amcheck and answered correctly
  for one 453-row fixture, which does not show stale indexes are safe.
- **The ltree case-folding index advice did not reproduce (PG05).** A GiST
  index on ltree misses rows for case-insensitive (`@`) matches whose accented
  letters differ in case from the stored label (about 72 percent of 600 queries;
  the accented-letter reading is from the exploratory session, not the artifact)
  on the old image, the new image, after REINDEX and for a fresh index, in ICU
  and libc databases, on both pairs. The index hash function is byte-identical
  in the upstream 17.6 / 17.11 and 15.14 / 15.19 sources; the operator side
  changed (libc databases: `U+0130 STANBUL@` matches 3 rows instead of 1, the
  index still returns 1). Inference: the index-side fix described by the
  changelog is the 18.2 one; whether the hosted build differs is untested.

## experiments/cli-surface - key facts (Supabase CLI 2.120.0, validated 2026-10-10)

- UPDATE 2026-12-15: CLI >= 3.4.0 `init` writes `config.jsonc` (changelog); lib/cli.ts converts it with `supabase config convert --to toml` (7555324b). CL26 is a plan id with no module. Source: docs/research/raw/2026-12-15-changelog-stocktake/stocktake.md.

- **pg-delta vs migra (CL01, CL02, CL03).** Measured by catalog fingerprint (238 lines,
  lib/fingerprint.ts), not by reading the SQL. On a fixture with FORCE RLS, 6 policies,
  column and sequence grants, default privileges, comments and a security_invoker view, a
  `db diff --use-migra` migration rebuilt 223 of 238 lines (it dropped FORCE RLS, the comments,
  default privileges, schema USAGE grants, security_invoker and the function EXECUTE grant to
  `authenticated`, and left PUBLIC execute); `--use-pg-delta` rebuilt 238 of 238. On 2.120.0 a fresh
  `supabase init` ran pg-delta with no flag (`[experimental.pgdelta] enabled = true`); the sources disagree
  on whether that is the default (the changelog says not yet, the Select 2026 blog says it is for new init projects). Declarative
  `generate`, then `sync`, then `db reset` also gave 238 of 238, and a second sync, diff and export
  were empty or identical. `sync` orders by dependency (hand-written tree, files named against
  dependency order), turns a deleted table file into DROP TABLE with a destructive-changes
  warning, and rewrites a changed policy as drop plus create. pg-delta named 17 of 22 object
  kinds in its diff; `--strict-coverage` fails on cast, operator, statistics object and text
  search configuration. With an exported `supabase/schemas` tree present, `db diff --use-migra`
  fails (`extension "pgcrypto" already exists`). Unmeasured: Postgres 15 targets (the diff
  contains MAINTAIN grants), correctness of kinds beyond a marker-name regex.
- **config pull and pull (CL04).** `config pull` compares api, auth, database, pooler, realtime,
  storage. Written after API-side changes: max_rows, storage file_size_limit, anonymous
  sign-ins. Skipped: an enabled GitHub provider ("requires values pull cannot write"; the secret
  must be set by hand). Not pulled: storage buckets. `supabase pull` on a never-migrated
  project exits 1 on the migration-history step but writes the schema migration (238 of 238
  fingerprint lines on a local rebuild). `db diff --linked --use-migra` failed with
  `getaddrinfo ENOTFOUND` for the direct DB host from a vantage that resolves no A record for it,
  while pg-delta worked; cause not separated.
- **Experimental stack without Docker (CL20-CL22).** Off by default: no variable or key means
  the legacy Docker backend (exit 1 without Docker). `SUPABASE_EXPERIMENTAL_STACK=1` or
  `[experimental] stack = true` selects the stack; the variable wins over the key (0 beats true).
  `supabase init` under the variable writes `stack = true` and no `port =` lines, so every stack
  gets its own ports (3 stacks, 30 distinct ports). Native runtime in a linux/arm64
  container: cold start 14145 ms (artifact download), warm restart 643 ms, 2 extra worktrees
  about 2 s each, `stop` about 12 s. Only the database runs at return; 9 services start on first
  request (rest 312 ms ... studio 4937 ms). Summed PSS 252 MB asleep, 2145 MB awake per stack (one run, n=1, 10 CPUs).
  Stack identity looks like directory plus branch (consistent with the run, not isolated): a
  branch switch inside a worktree then `start` made a second, empty stack. A config with fixed legacy ports makes the second worktree fail to bind.
  Config changes apply on `stop` then `start` (not `start` or `stack restart`). The stack backend
  refuses `--use-migra`. Image transformation, pooler and drift behaviour: RUNLOG CL22c, CL22d.
  Unmeasured: amd64 at runtime, CI runners, observed idle stops, pooler SQL path.
- **Native artifacts' libc (CL23, static read, 2026-10-23).** No stack started: the module
  downloads the 13 pinned slim-services artifacts for linux-amd64 and linux-arm64 (26 of 26
  matched the CLI's sha256 pins) and reads their ELF files. Same on both architectures: 8
  ship their own glibc 2.40 and loader (database, realtime, storage, imgproxy, studio, pgmeta,
  analytics, pooler), 4 are static (rest, auth, mail, vector), and edge-runtime (functions)
  uses the host's glibc and asks for `GLIBC_2.35`, the host floor. The release tarball CLI
  needs `GLIBC_2.17`; the `.apk` is a musl build. The host-to-target map reads only os and
  arch (no libc check). Idle-stop constants in the 2.120.0 code: 60000 ms for lazy services,
  300000 ms for studio, none for the database or (2.120.0 only) functions; no stop observed.
  Predictions, not run: on glibc 2.31 hosts (Debian 11, Ubuntu 20.04) and on Alpine,
  functions fails (it asks for `GLIBC_2.35`; on Alpine, unless a glibc compatibility layer
  provides it); the 8 bundled-glibc services load only if
  their launchers go through the bundled loader, which was read by hand for postgres and
  storage and not checked for the others. The runtime matrix did not run (Docker VM disk
  under the lab's 10 GB floor).
  RUNLOG 2026-10-23.

## experiments/compute-surface - key facts (CS00 validated 2026-10-23, one Micro project, ap-southeast-1, Pro org)

Self-provisioning (`compute-surface-` prefix; never `cs-`, which long-lived
projects in the lab org use), deleted in `finally`. See its RUNLOG.

- **Compute gate closed for a new Pro-org project** (CS00, n = 1): list,
  get, upload slot, deploy (schema-valid body, no upload) and delete on
  `/v2/projects/{ref}/compute...` all answered `404
  {"error":{"code":"compute_not_enabled","message":"Compute is not available
  for this project"}}`; no 403, and the list without a token answered 401.
  The v2 document lists no 404 for these routes. The org's 64 entitlements
  hold no Compute key (the only match, `instances.compute_update_available_sizes`,
  is the database size set).
- **The stable CLI carries `supabase compute`** (2.121.0, Homebrew): hidden
  unless `SUPABASE_EXPERIMENTAL_COMPUTE=1`; the global `--experimental` flag
  does not reveal it. `compute list --project-ref` on the gated project
  exits 1 with "Compute is not available for project `<ref>`. Compute is in
  private alpha."
- CS00 never deploys: it sends the deploy call only when list answered
  `compute_not_enabled`. After an enrollment, re-run CS00 and
  `pvlab --diff` against `out/2026-10-23/`; the `gate` measurement flips.
  CS01-CS07 (README) wait for enrollment and for a read of the alpha terms.

## experiments/self-hosted-defaults - key facts (SD01-SD08 validated 2026-10-10, SD09-SD12 2026-10-23, local rig)

Local rig, no project or PAT: `make stack up probe clean` clones
supabase/supabase at a pinned commit into the gitignored `work/`, copies
`docker/` to `work/stack`, runs the upstream key scripts and drives the stack
through the gateway port, `docker exec` and `docker compose`. The directory
`work/` holds a partial clone (`--filter=blob:none`, pinned commit fetched at
depth 1); the root `bunfig.toml` keeps `bun test` out of `work/`, and `make
unit` passes a path.

- Gateway is Envoy (`api-gw`), no Kong service, nothing published on host 8443
  or 8001 (SD01); the Kong override swaps it in with 8443 and a `server: kong/...`
  header, and the swap back restores Envoy (SD07, the control for SD01's
  absences). The Envoy container keeps the network aliases `envoy` and `kong`,
  so a hostname that still says `kong` reaches Envoy.
- Opaque keys: no key or a made-up `sb_secret_` key gets Envoy's own 401
  (`text/plain`, `Unauthorized`); `sb_publishable_` behaves as the legacy anon
  JWT and `sb_secret_` as the legacy service_role JWT on the six routes probed;
  PostgREST sees `role` anon or service_role with claims `exp`, `iat`, `iss`,
  `role` only (SD02). Precondition: `.env.example` ships the four opaque-key
  variables empty; with them empty Envoy logs "legacy API key mode (sb_ keys
  disabled)" and answers 401 to both `sb_` keys while the legacy JWTs still work
  (SD08). `utils/add-new-auth-keys.sh` also uncomments four lines in
  `docker-compose.yml` (`GOTRUE_JWT_KEYS`, `API_JWT_JWKS`, `JWT_JWKS`,
  `SUPABASE_JWKS`; SD02d); with it, access tokens are ES256 with a `kid` that
  verifies against `/auth/v1/.well-known/jwks.json` (SD06b).
- Database is Postgres 17 by image tag, server and data directory (SD03a). The
  `pg_graphql` extension is available but not created on a fresh stack, and
  `POST /graphql/v1` answers HTTP 200 with an error body (SD03c).
- Studio and postgres-meta run as `postgres` (not a superuser: rolsuper false;
  `supabase_admin` is) through `/pg/query` and Studio's pg-meta route (SD04).
  The database shows one application name for both, so Studio's own connection,
  if it has one, was not observed. Realtime, Supavisor, `pg_cron` and `pg_net`
  still connect as `supabase_admin`.
- Analytics and Vector exist only with `docker-compose.logs.yml`: the override
  adds exactly those two services, Vector is the only service mounting the
  Docker socket, Studio's `ENABLED_FEATURES_LOGS_ALL` flips false to true, and
  Envoy answered no `/analytics/v1` route in SD05 (one request; the gateway
  config was not read).
- `API_EXTERNAL_URL` is `<public url>/auth/v1` and equals `GOTRUE_JWT_ISSUER`;
  token `iss` is that value; `generate_link` returns `/auth/v1/verify` (no
  doubled prefix) (SD06a-c). With SAML disabled, `/auth/v1/sso/saml/metadata`
  reaches Auth (404 `saml_provider_disabled`) and the old `/sso/saml/metadata`
  falls to the dashboard gate; with SAML enabled the metadata entityID and ACS
  URL are `<API_EXTERNAL_URL>/sso/saml/{metadata,acs}`, the ACS route needs no
  apikey, and an invented IdP registered with the secret key yields a SAMLRequest
  redirect (SD06d-f). A real IdP assertion was not exercised.
- Realtime with `sb_` keys (SD09, 2026-10-23, n = 1): both keys join and
  broadcast as the `apikey` query parameter, the publishable key also as a
  header, supabase-js 2.112.3 included; no key or an unknown `sb_` key gets a
  401 at the handshake (Envoy's, by the code at the pin).
  On a private channel the publishable key is refused ("Unauthorized: You do
  not have permissions to read from this Channel topic"), the secret key is
  admitted, a user JWT in the join's access_token is admitted; an `sb_` key in
  access_token changes nothing either way. REST broadcast: 202 for both keys.
- Edge Functions with `sb_` keys (SD10, n = 1): `apikey` publishable or secret
  reaches `hello` (200) with FUNCTIONS_VERIFY_JWT false or true; Envoy itself
  answers 401 "Invalid API key" for an unknown `sb_` key and "Conflicting API
  keys" for apikey/Bearer disagreement; a key only in `Authorization: Bearer
  sb_...` is refused by `@supabase/server` (`UNUSABLE_CREDENTIAL`); legacy JWTs
  in `apikey` get `INVALID_API_KEY` from `@supabase/server` with
  FUNCTIONS_VERIFY_JWT=false and the main router's 401
  `UNAUTHORIZED_NO_AUTH_HEADER` with true. Functions get both `sb_` keys in env and
  no `sb-api-key` header; the env secret key works against
  `http://api-gw:8000` from inside.
- PG 15 -> 17 (SD11): `utils/upgrade-pg17.sh --yes` as root (root via a
  docker:29-dind shell, script copy with 2 lines changed) kept every seeded
  checksum and all 55 tables' row counts, Vault, a cron job, the auth user and
  `pg_graphql` (170.9 s, 92.6 s of it building the 1214 MB tarball); the
  guide's rollback restored PG 15 intact. Neither changes `COMPOSE_FILE`, so a
  stack pinned with `run.sh config add pg15` restarts db on 15.8 against 17
  data ("database files are incompatible with server") until `config remove
  pg15`. One of three host-copy attempts failed in pg_upgrade (operator-read
  PANIC on `base/1`, not in the artifact); two engine-VM-ext4 attempts failed
  early with 5873 and 4681 MB free at the script's pre-flight; causes not
  isolated. The script picks `supabase-db` and the first
  `*_db-config` volume on the engine (two-stack hazard, code reading).
- linux/amd64 is emulated only (SD12): nine services from amd64 images, `up
  --wait` exit 1 after 82620 ms (compose gave up on Realtime) vs 22372 ms
  native; Realtime restarted 7 times and stayed "starting" (the operator read
  an Erlang `prim_tty:isatty` NIF error in its log, not in the artifact), the
  rest healthy; a CPU-bound query 801-845 ms vs 516-531 ms. Native amd64 not
  measured.
- Still not measured: image digests for SD01-SD08, repeat runs, Realtime
  `postgres_changes` with `sb_` keys. SLOT stacks (`make ... SLOT=x GW_PORT=...`)
  run beside another stack on the same engine: own project and ports, no fixed
  container names.
- `make up LAYERS="..."` (added 2026-10-12 for storage-surface SS03) stacks
  upstream overrides by name (`s3`, `logs`, `kong`) and this experiment's
  `compose/` layers: `storage-limit` (FILE_SIZE_LIMIT is hard-coded in the pinned
  compose file), `storage-image` (`STORAGE_IMAGE_TAG`), `storage-volume` and
  `minio-hostdir` (see storage-surface for why). `make down` includes the s3 and
  storage-volume files so their volumes go too.
- SD13 (2026-12-01, Studio `2026.09.07-sha-7996410`): through Studio's pg-meta
  proxy, which runs as the non-superuser `postgres`, `pg_cancel_backend` and
  `pg_terminate_backend` work on `postgres` and `authenticator` sessions and
  fail with "permission denied" on a `supabase_admin` session. That Studio
  image sends no activity query and lists no sessions on Database Connections,
  so the page itself is not measured (#357). A seeded session as
  `authenticator` must clear `statement_timeout` first: the image sets it to
  8s on that role.
- SD14 (2026-12-14, manual arm, three db-only stacks, `supabase/postgres:17.6.1.136`,
  n = 1): a plain `pg_dump` restored with psql as `supabase_admin` (the
  superuser; `postgres` is not one here) brings `cron.job` back active, and
  the jobs ran on the target at the next minute, a `net.http_post` job
  included: the receiver got the call from source and target both. Vault
  rows come across but decrypt only with the source's
  `/etc/postgresql-custom/pgsodium_root.key` (`invalid ciphertext` without
  it; decrypts with it copied in). `pg_dump --exclude-table-data=cron.job`
  left the target with 0 jobs. pg_cron is not created by default on
  self-hosted.

- SD16/SD17 (2026-12-24, n = 1, Auth v2.196.0 and v2.200.0 via the
  `auth-image` layer): admin create with `password_hash` imports and signs in
  bcrypt, argon2i, argon2id and Firebase scrypt (`$fbscrypt`, standard
  base64) on both versions; argon2d, URL-safe fbscrypt, pbkdf2 and plain
  scrypt are refused at create with a generic 500. An ES384 signing key works
  from v2.200.0 (token `alg` ES384, JWKS `crv` P-384; PostgREST, Storage and
  Realtime on the pinned rig accept it); v2.196.0 fails the password grant
  with 500. Rig gotcha: after recreating `supabase-auth`, restart `api-gw`, or
  Envoy sends part of the traffic to the old container (503, 98-byte body).

## experiments/replica-cluster-tpa - key facts (validated 2026-12-01, local rig, PostgREST 11.2.0, 12.2.3, 16.6, pg-router under wrangler dev; RC05 not run)

- A JWKS holding an HS256 `oct` key and an Ed25519 `OKP` key works on all
  three versions: EdDSA tokens with the registered kid answer 200, an unknown
  Ed25519 key 401 PGRST301, and HS256 tokens keep verifying (RC01, RC02).
- 11.2.0 and 12.2.3 accept an HS256 token whose `kid` names no key in the
  set; 16.6 refuses it with 401 PGRST301 (RC02, n = 1). A mixed-version
  cluster answers such a token differently per node.
- `jwt-secret` from a file plus SIGUSR2 reloads with no refused request at
  50 HS256 GETs/s; `docker restart` refused 7-8 of them over 142-154 ms. A
  removed key is refused right after the reload on every version (default
  config, no JWT cache) (RC04).
- Rolling the key out node by node behind pg-router (RC03, all three
  versions alike): EdDSA GETs succeed in proportion to the updated replicas
  (0, 0, 150, 300 of 300), POSTs follow the primary alone, HS256 traffic never
  breaks, and the 401s leave every circuit closed. Updating the primary first
  fails every read while writes work, since GETs go to the replicas only.
- 11.2.0 and 12.2.3 answer 503 PGRST002 until the schema cache loads: a
  readiness check must not count a 503 as up (`lib/docker.ts`
  `waitAnswering`).

## experiments/multigres - key facts (validated at runtime; see RUNLOG.md)

Setup:

- Local only, no cloud spend: the upstream repo's all-in-one image
  (`Dockerfile.cluster`) runs etcd + multiadmin + per cell pgctld/postgres,
  multipooler, multiorch, multigateway as child processes. The v0.1.0 tag has
  no such Dockerfile (404 at that ref); the Makefile builds a pinned `main`
  commit. This is NOT the Kubernetes operator path the blog describes.
- 3 cells, `synchronous_standby_names = ANY 1 (3 poolers)`,
  `synchronous_commit=on`, multiorch `recovery-cycle-interval` 500 ms
  (`pooler-health-check-interval` 500 ms is also set but read by nothing,
  2026-10-16 code read), and
  `allow-unsafe-initial-cohort: true` set by the entrypoint. A single cell is
  not supported: the entrypoint raises `MULTIGRES_NUM_CELLS` below 2 to 2, since
  the shard needs 2 poolers to elect a leader.
- Run from source (`bun harness/src/run.ts`), not the linux-x64 `pvlab`.
  Faults are `docker exec kill`; the tests recreate the container themselves.

Measured (macOS Docker Desktop, 8 closed-loop writers; out/2026-10-10/run-2026-10-10T01-44-48-951Z.json):

- 17 failovers, 2,216,532 acknowledged writes checked, 0 acknowledged-but-lost.
  Includes MG08: a standby held 22-23 MB behind (SIGSTOP 20 s), then primary
  and the current standby killed; the lagging standby was never promoted.
- Client-visible stall (longest ack-free gap): postgres SIGKILL 1.1-4.2 s
  (MG02), 1.9-6.7 s with one 10 writes/s client (MG09); whole-cell kill
  14.7-15.1 s (MG03); hung primary (SIGSTOP) 20.0 and 25.1 s in run5 (the 25.1
  includes a client 5 s connect timeout) and 20.0 to 56.2 s over six runs in
  three artifacts: the pooler-level promote lands at about +20 s, multiorch
  logs the promotion success at about +40 s (the winning round's promote phase
  waits about 20 s on the frozen cell's Promote; the about 20,250 ms recruits
  are the losing rounds'), and in the 56 s run all three first rounds failed
  and a second succeeded at +57.8 s (MG04). Detection after a postgres kill
  varies from about 1 s to about 6.7 s; the measurement does not explain it.

Proposed by the 2026-10-16 code read (RUNLOG section of that date; reasoned
from upstream code at the tested commit, not measured):

- Postgres crash 1.1-6.7 s (MG02, MG09): the pooler's 5 s health snapshot and 5 s postgres
  monitor tick, plus the appointment's live re-check skipping while the old
  primary restarts in place (upstream PR #1545, merged 2026-10-16 after the
  tested commit, targets the skip).
- Lost cell about 15 s: the leader's 15 s liveness freshness.
- Hung primary about 20 s to promote: the 20 s quorum-commit staleness; the
  further 20 s to the success log is grpc-go's default 20 s connect timeout
  against the frozen process.
- Refused logins with the right password: an unclassified credential-lookup
  error is answered with the opaque `28P01`.
- In-flight statements fail: the gateway buffer defaults to off in the image
  (the operator turns it on), and a statement cut off mid-execution is not
  replay-safe either way.
- These timers are constants or defaults the operator does not override, so
  the windows should carry to an operator deployment (an operator run that
  would test it is not yet done).
- Clients are not shielded: in-flight statements fail (one per worker), new
  connections get `no writable primary is currently available` or `database is
  temporarily unavailable; please retry`, and 2-5 connects per postgres-kill
  run were refused with `password authentication failed` using the correct
  password. pgbench clients abort at the kill (exit 2); a relaunch loop
  recovered with a 2.3 s gap.
- Nothing restarts a killed cell in this container: after killing a primary's
  postgres + multipooler + pgctld the cluster stayed at 2 nodes for 45 s.
- Gateway feature matrix (S01 probes): 9 of 9 on the zone1 and zone2
  gateways, one uncontended client. Per-user pools: each role got a backend
  logged in as that role (2 roles).

Not measured: the operator/kind path, the invite-only private alpha, network
partitions, other durability policies, a contended pool.

## experiments/terraform-edge-functions - key facts (validated 2026-10-10, tofu 1.13.1, supabase provider 1.11.0)

- 24 `supabase_edge_function` resources + one `supabase_edge_function_secrets`
  in one apply at `-parallelism=24`: tofu reported 25 created, exit 0, 0 errors
  in 4 of 4 runs; the Management API listed 3, 5, 3 and 4 of the 24 (the
  listing did not grow between +10 s and +70 s). In the 2 runs that probed the
  unlisted slugs, `GET /functions/{slug}` was 404 on all of them (21, 20) and
  an invocation answered 200 on all of them. At `-parallelism=1` the same
  apply listed 24/24 (3 runs, 31 to 41 s).
- Re-applying at 24 does not converge: after 4 rounds 13, 14, 14, 10 of 24
  listed. Each round's reported creations equal 24 minus the listed count
  before the round (16 of 16 rounds).
- Width sweep, fresh state, listed at +70 s: width 1 24, width 2 17 (2 runs),
  width 4 9 and 13, width 10 4 to 6, width 24 2 to 4. Direct
  `POST /functions/deploy`, 24 in flight: 24 x 201, 3/24 listed (2 runs); one
  at a time: 24/24. The loss is the endpoint's, as in edge-function-limits
  EF05a; the provider adds a success report with no check.
- Updates are planned in place (24 change, 0 replace) and land (24/24 serve
  the new body), but every update apply exits 1 with `Provider produced
  inconsistent result after apply` on `.checksum`, `.updated_at`, `.version`
  (72 errors for 24 functions), at width 1 and at 24. At width 24 the listing
  showed 2/24 (6/24 in one run) versions increased while 24/24 served the new
  body; the cause is not separated.
- Destroy at `-parallelism=24` exits 0 and empties state while the listed
  functions stay: 14 listed before, 13 after (run3); 10 and 10 (run4); in
  run4 23 of 24 slugs still answered 200 after the destroy (one trial).
  Fresh-state destroy at the same width left 7 of 17 (width 2), 4 to 7 (width
  4), 3 to 5 (width 10), 1 to 3 (width 24) listed; `-parallelism=1` left 0.
- The secrets resource listed 0/3 after a width-24 apply (run3 and run4 first
  apply, run2 and run4 fresh apply) and 3/3 at width 1.
- TF06 (2026-10-23, tofu 1.13.2, 5 rounds in 2 runs, `out/2026-10-23/`):
  the loss observed. Through a recording proxy the provider sent 24 deploy
  POSTs, 1 per slug, 24 in flight, 201:24, every body naming its slug with a
  distinct id, and nothing else; TF_LOG DEBUG/TRACE holds no HTTP lines.
  Polled every 250 ms, the listing showed 1 to 3 slugs at a time, later
  deploys replacing earlier ones (17 slugs listed then unlisted, no delete
  sent), settling at 2 or 3 of 24 within 0.15 s of the last 201 and
  unchanged at +299 s. Same with the module posting the deploys itself. All
  24 answer 200 in all five rounds and serve their own code (24/24 own body
  tag in t2's 3 rounds; t1 checked status only). The re-plan GETs each slug
  and plans the 404s as adds (22 GET 404 = 22 add). The evidence supports
  concurrent deploys replacing each other's control-plane records (read
  from outside; the store behind it is not visible). A re-plan in a spent rate-limit minute exits 1 after 3 GET
  retries capped at 10 s.
- Not measured: other provider versions, Terraform, other regions or sizes,
  whether unlisted functions list later than +299 s, how long a destroyed
  function keeps answering.

## experiments/terraform-provider - key facts (2026-12-17, Team-plan org, ap-southeast-1, OpenTofu 1.13.11, provider supabase/supabase 1.12.1 and 1.11.0; TP05 2026-12-16)

Setup: two legs, each creating and destroying one throwaway project per session
(leg a 1.12.1 with a branch, leg b 1.11.0). n = 1 per case per version.

- **Network restriction drift (TP02, provider issue 491 cases, both versions identical)**:
  the re-plan exit code is the verdict. `["203.0.113.1/32"]`, two IPv4 entries
  and `["0.0.0.0/0","::/0"]` re-plan clean (0). A config listing an IPv6 CIDR
  before an IPv4 one re-plans as a reorder on every plan (exit 2), because the
  API returns IPv4 first and the setting is a `jsonencode`d string. `[]` applies
  (the API read back both lists empty) but state holds `null` against `[]` in
  config, so every plan shows `null -> []` (exit 2). A workaround (IPv4 first,
  omit `restrictions` instead of `[]`) is untested beyond the clean cases. Drift
  is measured, not diagnosed in provider code.
- **Write-only database password (TP03, 1.12.1)**: with `database_password_wo`
  plus `database_password_wo_version`, 0 matches of the old or new password in
  state; the inline `database_password` on 1.11.0 puts 1 in state. A saved plan
  of the rotation holds the new password once (never publish a plan file).
  Rotation needs the version bump 1 to 2: plan 1 to change, apply exit 0, and a
  login through the transaction pooler works with the new password and fails
  with the old at once. The inline field rotates by value alone. Not tested: a
  bump with an unchanged password, `tofu import` of a write-only attribute.
- **Create round-trip and version gaps (TP01)**: leg a applied project, settings,
  2 API keys and a branch in one apply (exit 0, second plan empty). Leg b on
  1.11.0: first apply exit 1 with `supabase_apikey` "inconsistent result" (the
  `description` came back null; the changelog attributes the fix to 1.11.1,
  recalled, not re-read, and 1.11.1 was not run) and one `supabase_settings`
  "Postgrest config update did not succeed" error that did not recur on the
  second apply (cause not isolated). `supabase_branch` has `timeouts { create }`
  with a documented 5 m default; the 2026-12-16 run failed with "Branch Not
  Ready" at 5 m, the 2026-12-17 branch was healthy in 2 s with a 20 m timeout
  set, so the two days are not a test of the knob.
- **Spec and provider coverage sweep (TP05, 2026-12-16, spec text, not a probe of every route)**:
  v0 / v1 / v2 documents list 167 / 175 / 87 operations. Log drains: v0 and v2
  only. Org member write: v2 (and v0); v1 has `GET` members only. SSO: v1 has
  per-project SSO provider CRUD (5 ops), so "no SSO operation in v1" needs that
  qualifier (an org-level SSO operation was not found). PrivateLink: v2 only.
  Provider 1.12.1 resources: apikey, branch, edge_function,
  edge_function_secrets, project, settings, third_party_auth; none covers log
  drains, members, SSO or PrivateLink. A PAT gets 401 "Unsupported access token"
  on v0 member and role routes; v2 invitations return 402 "requires the
  Enterprise organization plan" on the Team org. Entitlements (64 keys on each
  of 4 orgs, pro/team/free/free): `log_drains` true on pro and team,
  `audit_log_drains`, `auth.platform.sso` and `security.private_link` true on
  team only, `api.members.invitations` and `api.members.roles` false on all
  four; defaults on these orgs, no Enterprise org, overrides not excluded.
  TP04 (24 edge functions) has logs and is not written up. Follow-ups:
  work-supabase-lab#413. RUNLOG TP01-TP03, TP05.

## experiments/client-keyed-objects - key facts (validated 2026-10-12, local self-hosted stack + two Pro-org micro projects, ap-southeast-1 and eu-central-1; region-b CK04/CK06 re-run 2026-10-23 and twice on 2026-10-26)

A reference application (catalogue + RLS + custom access token hook in
Postgres, an operator-run key service in Docker, a TypeScript client doing
chunked AES-256-GCM envelope encryption with S3-multipart and TUS uploads and
ranged decrypting reads) and the CK01-CK13 suite, run unchanged against
`onprem` (MinIO), `onprem-file`, `region-a` and `region-b`. Parity table and
partial rows: `experiments/client-keyed-objects/RUNLOG.md`; generated table
`out/2026-10-12/parity.md`.

- Same migrations, same catalogue: fingerprint `de77a73c2298ee14` on all four
  targets (CK01); the client and migrations carry no target branch (CK01-code
  greps for one). Targets differ only in per-target config.
- S3 multipart resume with a user session token needs a SELECT policy on
  `storage.s3_multipart_uploads_parts`: ListParts runs as the caller's role,
  the table has RLS and no policy, so without it ListParts returns no parts
  and a client re-sends everything (measured on onprem only, first run: 0 of
  32 kept; the cause is a source read; managed without the policy was not
  measured; with the policy 13 of 32 on onprem and region-a). `supabase db push` as `postgres`
  can create that policy on managed.
- PostgREST accepts an expired token within its documented 30 s skew (200 at
  exp + 5 s), Auth does not (403); both refuse at exp + 45 s; same on managed
  and self-hosted (CK02).
- Managed vs self-hosted differences (CK12), with versions (CK13: managed auth
  v2.197.0 / rest 14.18 / storage 1.80.2 / postgres 17.11; self-hosted
  v2.196.0 / 14.17 / 1.80.2 (raised from the pinned v1.74.0) / 17.6): Auth
  without a bearer 401 `no_authorization` vs 403 `bad_jwt`; Data API without
  apikey JSON `hint,message` vs Envoy `text/plain Unauthorized`; Storage REST
  without auth `InvalidRequest` vs `NoSuchKey`; S3 errors `text/plain` vs
  `application/xml` with the same XML body. The last two have no Storage
  version gap: the edge or config, not the server version.
- Browser (CK11): S3 multipart from a page works on all targets and part
  ETags are readable from UploadPart; a ranged signed-URL GET exposes no
  `Content-Range`/`ETag` to the page on managed (self-hosted Envoy exposes
  `*`). Matches storage-surface SS03h.
- Region-a ranged reads through fresh signed URLs: `MISS:25`, p50 30479 ms;
  `/object/authenticated`: `MISS:1 HIT:24`, p50 548 ms (CK06, one vantage,
  n = 1). Per-token cache keys fit it but are not shown; object size alone does
  not explain it (storage-surface run 4 answered a cold 1 KiB signed-URL range
  of a 2 GiB object in 272 ms).
- Self-hosted only: S3 SigV4 is verified against the host of
  `STORAGE_PUBLIC_URL`, so clients must use that host; the upstream
  `./volumes/storage` bind mount fails every upload on Docker Desktop for Mac
  (file backend needs xattrs); PostgREST 14.17 once answered
  `PGRST303 JWT issued at future` to a fresh token (the client retries once).
- Region-b re-run 2026-10-23 (`out/2026-10-23/`, n = 1, under `caffeinate`):
  CK04 pass (killed at 0.4063, 13 of 32 parts kept, 13 ETags match, full read
  SHA-256 equals the fixture). CK06 fail on one read: 99 of 100 reads equal
  the fixture slice with bodies of exactly the covering chunks; 1 of 25
  `authenticated` reads threw a non-`CkError` (`authenticated:Thrown x1`; the
  message was not recorded, CK06 now keeps `error_messages`). Signed-URL
  reads `MISS:25`, p50 50507 ms; `/object/authenticated` `HIT:24`, p50 983 ms.
  The 2026-10-12 CK04 timeout is still unexplained; the sleep reading fits,
  a platform cause is not excluded.
- Region-b 2026-10-26 (`out/2026-10-26/`, two runs, under `caffeinate`): a
  2.2 GiB object (`CK_BIG_MIB=2250`, 282 chunks; 17 of 100 CK06 ranges start
  past 2^31 by the seeded `ranges()`, not read from the artifact) and a second
  2 GiB run both pass CK04 and CK06 (100 of 100 reads equal). The 2026-10-23
  `Thrown` read did not recur in 200 reads (50 `authenticated`, 2 of them
  MISS); cause unknown. A failure in the `httpRange` body read is now
  `StorageError BodyRead` with timings; other steps still throw `Thrown`, with
  the message in `error_messages`.
- On region-b (2026-10-26, run 1 / run 2) signed-URL reads were slow in the
  body, not the headers: `info_ttfb_ms_p50` 700 / 725, `info_body_ms_p50`
  49679 / 44296, all `MISS`, colo `SIN`. Body time follows the range's start
  offset (Spearman 0.97 / 0.92 by `scripts/ck06-reads.ts`, median 34.1 / 33.4
  MiB of offset per second) and not its length. The first
  `/object/authenticated` read (the one MISS) shows the same rate; the 24
  HITs took a median 237 / 155 ms of body (`info_body_ms_p50` over all 25,
  MISS included: 243 / 157). Inference, not shown: on a ranged MISS something
  reads the object from byte 0 and the range is served when the read reaches
  it - the edge from the origin, or the origin's REST path itself; the run
  does not separate the two. A fresh signed URL is a new cache key every time
  (storage-surface SS08a/b: 12 of 12 reads `MISS` with a new URL per read;
  cache status only).
- Not measured: region-a with the timing columns, a timed large-offset read
  of one signed URL twice, a probe separating edge from origin for the MISS,
  repeat runs of the other managed cells, CK04-CK06 on
  onprem-file (Docker VM disk), CK10 on both self-hosted targets (needs two
  regions in one run), other vantages, Linux amd64.
- Ops: own compose project `ck-<name>` on 8100/5532/6643 beside the
  self-hosted-defaults rig; `CK_SLOT=b` gives a second run dir, key service and
  port; run the managed suite detached under `caffeinate` (a laptop that
  sleeps breaks long transfers and skews the Docker VM clock); `make sweep`
  for `ck-` leftovers. `make managed MANAGED=region-b IDS=CK04,CK06` re-runs
  one region; `CK_BIG_MIB` sizes the large fixture (CK04's pass check derives
  the chunk count from it). The harness run for CK04+CK06 on region-b took
  31 min (10:34:14Z-11:05:26Z) from Singapore.

## experiments/cipherstash-eql - key facts (validated 2026-10-19 on a local Docker rig, supabase/postgres 17.11.0.004 + PostgREST v14.17, and managed Pro-org micro projects in ap-southeast-1; EQL 3.0.6; ZeroKMS in ap-southeast-2)

Ciphertext from cipherstash/stack `66092fe` (`stack-encrypt` over
`FakeDataKeySource`, keys in process memory): real EQL v3 payloads, no
CipherStash account, nothing about ZeroKMS. Results:
`experiments/cipherstash-eql/RUNLOG.md`, artifacts `out/2026-10-19/ce-local.json`
and `out/2026-10-19-managed/ce-managed.json`; every CE value matched between
the two targets apart from plan costs and the encoded path length.

- The release SQL installs as `postgres` (not a superuser, psql exit 0); it
  skips the `ore_block_256` operator class and reports 20 ORE-backed domains
  disabled and OPE ordering domains unaffected (neither exercised). The
  equality domain works (CE03). 52 EQL domains in 11 families, none binary,
  so large objects stay client-side encrypted.
- The installer grants nothing (its permissions doc; schema ACLs null after
  install). With an EQL functional index on the table, a role with none of the
  EQL grants fails even plaintext-only SELECTs on that table in a fresh
  connection (`permission denied for schema
  eql_v3_internal`, context `SQL function "eq_term" during inlining`);
  dropping the index or granting USAGE on `eql_v3` and `eql_v3_internal` plus
  EXECUTE on their functions makes them work (no subset tested). In a
  connection where `postgres` already planned against the table the same
  reads succeed without grants (likely mechanism: per-backend relcache of
  index expressions, not measured further), so test grants in a NEW
  connection.
- PostgREST equality needs a full stored envelope as the `eq.` operand (A
  `[1]`, B `[3]` under RLS); the term-only query envelope fails the domain
  check (400 `23514`). The operand, ciphertext and index terms, sits in the GET
  query string.
- The bare image's `auth.uid()` reads only `request.jwt.claim.sub`; of the
  two JWT settings PostgREST 14 sets `request.jwt.claims`, so RLS on
  `auth.uid()` matched no rows in an earlier, unarchived run until GoTrue's
  definition was installed (`run-local.sh` now does it first).
- One 32-byte data key (row 1) in a storage-only `eql_v3_text` column
  round-tripped through PostgREST. `stack-encrypt` derives no `EncryptFrom`
  for that domain at this commit (seal natively, wrap).
- Managed runner gotchas: in an earlier attempt every lookup of the `db.` host
  through the laptop's resolver failed for the whole wait; later runs asked
  1.1.1.1 for the AAAA record and had it within a second (local negative
  caching suspected, not separated), so query a public resolver and connect
  by address; a managed
  PostgREST serves `public` first, so requests to another exposed schema need
  `Accept-Profile`.
- ZeroKMS part (ZK01-ZK07, ZK06b, ZK07b; 2026-10-19, two managed runs plus a
  follow-up, @cipherstash/stack and stack-supabase 1.2.1, CLI device session,
  workspace in ap-southeast-2): the supabase-js wrapper's equality, `in`,
  `neq`, range and ordering on `text_eq`/`text_ord`/`integer_ord`/`date_ord`
  matched the expected plaintext result in 19 of 19 checks per run (9 with an
  encrypted operand) under RLS; misuse is refused in the client. Each encrypt
  or decrypt is a ZeroKMS round trip (inferred from latency; p50 255-269 ms
  Singapore to Sydney): wrapper `eq` select p50 554-562 ms against 43-47 ms
  plain. ZeroKMS unreachable: every encrypted read or write fails (refused
  within ms, black-holed after 10.0 s), a value encrypted just before
  included; plaintext columns and Postgres unaffected; recovery without
  re-init. The managed gateway's `edge_logs` keep the encrypted filter
  operand of each logged request (GET, PATCH, DELETE; 8 of 10 `eq.` requests
  had a row). Federation and the lock context worked (B's decrypt
  of A's locked value: `Forbidden`) on a new workspace whose plan was not
  read, although the docs say lock context needs Business or Enterprise.
- ZK runner gotchas: node-postgres reads `PGSSLMODE=require` as verify-full
  with no Supabase CA (unset it, use `sslmode=no-verify`); the native SDK
  honours `HTTPS_PROXY` (ZK05; an unarchived pre-run check saw a dead proxy
  fail `Encryption()` in 5 ms), and with the Supabase hosts in `NO_PROXY` no
  Supabase request reached the proxy, so the probe makes ZeroKMS unreachable
  without touching Supabase; `encryptedSupabase` introspects `public`.
- Not run: the compose stack, Supavisor, the Drizzle/Prisma paths (match,
  JSON), access-key and client-key credentials, a second ZeroKMS region or
  vantage, concurrency, writes without grants, edge_logs retention, the
  wrapper inside an Edge Function (WebAssembly build).

## experiments/partitioned-tenancy - key facts (validated 2026-10-22, three runs; PT05-PT06 2026-10-23, one run; PT01 restore fix 2026-10-23, two runs and a probe; default compute (Micro, not read back), ap-southeast-1, Pro org)

Self-provisioning (`pvlab-pt-*`, deleted by PT99), run from source with bun.
An append-only multi-tenant table (`tenant_id`, `created_at`, `payload`)
partitioned and read through the Data API under a tenant policy on the
parent. Artifacts `out/2026-10-22/` (runs 1-3) and `out/2026-10-23/` (PT05-PT06). Run 1's PT01e, PT01g, PT01j
and PT02g rows are probe artefacts (named in the RUNLOG); other run 1 / run
2 differences are run-to-run variation; run 2's PT04 is void.

- **The Data API does not serve partitions.** All three partitions read
  directly answered `404` to anon and to tenant 1 (code `PGRST205` recorded
  for the anon reads in run 2), and inserts into `pt_audit_2026_10` as
  tenant 1 and as anon answered `404 PGRST205`. All 3 partitions had
  `relrowsecurity = false`, and the sampled partition `pt_audit_2026_10`
  carries the legacy `arwdDxtm` grants for anon and authenticated. The
  OpenAPI document listed the parent and 0 of 3 partitions (PT01c/d/f, runs
  1-2). The tenant policy on the parent alone isolated reads (anon 0 rows,
  tenant 1: 5 rows, tenant 2: 7 rows) and its WITH CHECK refused a
  cross-tenant insert `403 42501` (PT01b/f). PostgREST version and code path
  not read.
- **A DETACHED partition is served, without the parent's policy.** After
  `DETACH PARTITION` (PT04e, runs 1 and 3) or pg_partman retention with
  `retention_keep_table = true` (PT02g, run 2) the table keeps its rows and
  its anon grant, has RLS off, and an anon Data API read answered 200 with
  rows from all tenants in the table: 1000 rows (the limit) from all 50
  tenants in PT04e; 2 rows from tenants 1 and 2, the only two, in PT02g.
  Measured 2026-10-23 (PT05, n = 1 per step, `out/2026-10-23/`): REVOKE ALL
  from anon, authenticated before the detach answered anon `401 42501` and a
  tenant-2 user `403 42501`; SET SCHEMA to `archive` (not exposed) after the
  detach answered `404 PGRST205`, and `406 PGRST106` with `Accept-Profile:
  archive`, although the table kept its anon grant (anon has no USAGE on
  `archive`); RLS enabled on the partition before the detach answered 200
  with 0 rows (the partition had no policy of its own; policies = 0);
  pg_partman retention with `retention_schema = 'archive'` moved all 5
  retired children there (none left in `public`, anon grant kept on 5 of
  5) and the newest answered anon `404 PGRST205` / `406 PGRST106` (anon
  only; no tenant-2 read in PT05e). The control (plain detach) still served
  all 1000 rows of the partition, from tenants 1 and 2, to anon and to the
  tenant-2 user.
- **The security advisor flags what the API does not serve.**
  `rls_disabled_in_public` on each of the 3 attached partitions (none on the
  parent) (PT01e, run 2); revoking anon/authenticated on a partition clears
  it, enabling RLS with no policy turns it into `rls_enabled_no_policy`
  (PT01j). Both leave parent reads intact, and a tenant insert through the
  parent still routes into the revoked partition (201, PT01h). After a
  detach (PT05f, 2026-10-23): the plain-detached table in `public` was
  flagged `rls_disabled_in_public`, the RLS-on one `rls_enabled_no_policy`,
  and the revoked table, the table moved to `archive` and the 5 pg_partman
  children retired to `archive` were not flagged.
- **pg_partman 5.3.1 per the docs works; no background worker.** The
  documented `create extension pg_partman with schema partman` and
  `create_parent(... p_type := 'range' ...)` answer 201; `pg_partman_bgw` is
  not preloaded (0 settings), so maintenance must be called:
  `call partman.run_maintenance_proc()` runs through the Management query
  endpoint (not timed) and through a session (68 ms run 1, 69 ms run 2), and
  a pg_cron job ran it (`succeeded`), first seen within 61 s (run 1) and 30 s
  (run 2) at 15 s polling (PT02a/d/f). Children get no RLS and no policies,
  but do get the anon grant (15 of 15); RLS on the template table plus
  `inherit_privileges = true` did not carry RLS to new children (0 of 2)
  (PT02c/e). Retention with keep_table false drops attached children; the 5
  tables detached earlier stay in `public` (whether pg_partman still tracks
  them was not read) (PT02g).
- **Pruning survives a tenant policy, in two different ways** (2,000,000 rows,
  PT03, runs 1-2): a time filter prunes at plan time to 1 of 12 monthly
  partitions (1.97 / 1.83 ms against 22.17 / 22.44 ms unfiltered);
  hash-by-tenant under the wrapped `(select auth.jwt() ...)` policy plans all
  16 and never executes 15 (run-time pruning on the InitPlan), 9.48 / 9.84
  ms; the bare `auth.jwt()` form is pruned at executor startup (Subplans
  Removed 15) yet ran slower, 14.25 / 14.8 ms; postgres with a literal tenant
  6.56 / 6.75 ms; postgres with no filter (2000000 rows counted) 361.69 /
  362.64 ms. Micro shared CPU: relative figures only.
- **DETACH CONCURRENTLY did not disturb Data API clients; plain DETACH behind
  an open transaction did** (PT04, runs 1 and 3). Concurrent detach of a
  1M-row partition: 12-13 ms DDL, no client error, slowest overlapping
  request 54 ms. With a 15 s transaction open on the parent, DETACH
  CONCURRENTLY of the 200,000-row `dt_events_2026_05` waited 12010 / 12011
  ms and every overlapping request succeeded (reads 438 / 408, writes 454 /
  437; run 1 / run 3). Plain DETACH of the 200,000-row `dt_events_2026_06`
  under the same kind of transaction also waited 12011 ms, but clients
  queued behind its lock and one read and one write per run answered `500
  57014` at 8027-8048 ms (consistent with an 8 s statement timeout for the
  authenticated role; the role setting was not read).
- **Run hazard: in run 2 the postgres session refused every PT04 DDL as
  read-only** (`25006 ... read-only transaction`) while the Data API writes
  in the same four windows all answered 2xx (210, 213, 212, 197 writes,
  non-2xx 0); why was not read. Run 3 ran PT04 alone on a fresh project
  (PT04z reads `default_transaction_read_only` and size first: off, 369 MB)
  and the DDL succeeded.
- **A detached partition round-trips through a private Storage bucket; the
  S3 FDW could not read it with the three credential forms this run could
  create (project ref plus anon or service_role key)** (PT06, 2026-10-23;
  export, upload, download, import and the restored-table lookups n = 2,
  the baseline lookup and the FDW attempts n = 1). 1,000,000 rows exported with psql `\copy ... to
  pstdout` and gzip in 1590 / 1420 ms to a 6611657-byte object, uploaded
  through Storage REST in 505 / 471 ms, table dropped, downloaded in 505 /
  601 ms and imported with `\copy ... from pstdin` into
  `archive.cs_restore_rN` in 1925 / 1913 ms: 1000000 rows, checksum equal to
  the original both times. A one-tenant one-day lookup took 95.61 / 96.1 ms
  on the restored table, 0.23 / 0.22 ms after an index on (tenant_id,
  created_at) built in 935 / 942 ms, against 4.94 ms on the detached table's
  primary key before the drop. The Wrappers S3 FDW (0.6.3): the Management
  API v1 document lists no endpoint that creates Storage S3 access keys and
  the dashboard's credential route answered the PAT `401 Unsupported access
  token`, so the documented dashboard-key form was not exercised; the
  project ref with the anon key on the storage host, the anon key on the
  gateway host, and the service_role key on the storage host each answered
  `HV000: request failed: service error`.
- **PT01z puts back exactly what PT01a recorded** (fix 2026-10-23,
  `lib/acl.ts`, unit tests `lib/acl.test.ts`). It used to run a blanket
  `grant all on tables, sequences` to anon, authenticated, service_role,
  which on a project in the revoked state (DD01c's revoke statements, the
  lab's wording of the opt-in enforced 2026-10-30) brings the legacy grant
  back and hands it to PT02-PT06. PT01a now records every
  `pg_default_acl` row for postgres in `public` (`r`, `S`, `f`); PT01z
  revokes all from each grantee in the current or recorded rows, re-grants
  the recorded letters in order, and passes only on the same text.
  `PVLAB_PT_PREREVOKE=1` applies DD01c's revoke statements before PT01a,
  standing in for the 2026-10-30 default, which is not measured here.
  Measured 2026-10-23 (`out/2026-10-23/`, n = 1 each): default run, 16 statements
  restored the legacy tables and sequences rows exactly; pre-revoked run, 0
  statements, the revoked rows (`anon=Dxtm` on tables, `anon=w` on
  sequences) kept, pass; `lib/acl-probe.ts` ran the old statements on the
  revoked state (both rows back to legacy) and the restore returned them to
  the revoked rows exactly. The DD01c revoke leaves the functions row
  (`anon=X`) as it was. Under the pre-revoked state the sampled partition
  (`pt_audit_2026_10`, PT01c `partition_acl_sample`) was created with
  `anon=Dxtm`, the other two were not read; all three still answered anon
  `404 PGRST205`, parent reads were unchanged (the
  #219 grant on the parent), and the advisors flagged 0 partitions against 3
  `rls_disabled_in_public` on the default run (PT01e, one run each). PT02-PT06
  were not run under the revoked state.
- Not run: archiving to another database, the S3 FDW with dashboard-issued
  keys, Parquet, objects above the 52428800-byte file size limit, exposing
  `archive` later, ATTACH cost, sub-partitioning, LIST by tenant, pruning
  through PostgREST's own query shape, larger compute, GraphQL exposure of
  partitions. The Postgres version was queried at setup but not written to
  the artifact; the PostgREST version was not read.

## experiments/hyperdrive-direct - key facts (H01 2026-10-05 Micro; H02 and H03 2026-10-23 Small, ap-southeast-1, Pro org; H02 two runs, H03 three; H04 2026-10-26 Small then Medium, two runs, Q1 from one)

Self-provisioning (one throwaway project per module, Worker and Hyperdrive
configs made with wrangler, all deleted in `finally`). Wrangler needs the
Global API Key trio (`CLOUDFLARE_EMAIL`, `CLOUDFLARE_API_KEY`,
`CLOUDFLARE_ACCOUNT_ID`). H02 artifacts `out/2026-10-23/`; run 2 is the
reference, run 1 (an earlier, uncommitted module version) is named as such
in the RUNLOG.

- H01: Hyperdrive reaches the IPv6-only direct connection with no IPv4
  add-on; node-postgres named prepared statements work through it.
- **Small: non-superusers are refused at 87 client backends in total**
  (`max_connections` 90 minus `superuser_reserved_connections` 3;
  `reserved_connections` 0); superuser backends count toward the 87, so
  with `postgres_exporter` connected, non-superusers get 86. At 87 the
  Management API query endpoint, which logs in as `postgres` (not a
  superuser), is refused with `53300: remaining connection slots are
  reserved for roles with the SUPERUSER attribute`. Supabase's own client
  backends at idle: `authenticator` 2, `pgbouncer` 1, `supabase_admin`
  (`postgres_exporter`) 1.
- **`--origin-connection-limit` caps Hyperdrive's origin connections; wrangler's
  help calls it a "(soft) maximum".** The API accepts 5-1500 (a create with
  1 was refused, code 2021; Cloudflare says the maximum depends on the
  Workers plan). A config created without it read back 60 and held exactly
  60 under 80 concurrent 60 s holds. Limit 5 read 5 at three samples (run
  2, pre-warmed; sleeping at the 5 s and 15 s samples) and 6 sleeping at the
  5 s sample (run 1). After 8 bursts of 5, `hd_a`
  held 10 backends from 7 client addresses (more than one burst needs;
  several pools is one reading).
- **Errors through the Worker (`pg`):** at the config's own limit a request
  waits about 15 s and gets `58000 Timed out while waiting for an open slot
  in the pool.` (15642-17557 ms) or `Connection terminated unexpectedly`
  (also seen at 811 ms on the Postgres-refusal path); Postgres refusing a
  new origin connection passes straight through in under 1.2 s as `53300
  remaining connection slots are reserved for roles with the SUPERUSER
  attribute` or `53300 sorry, too many clients already`.
- **In both orderings (one run each), requests that needed a new Postgres
  connection failed and the side already connected kept working.** Data
  API pool held first: the Management API was refused first (87 backends),
  then Hyperdrive got the 53300 errors; the 30 Data API holds all answered
  200. Hyperdrive first, after a reset that terminated PostgREST's
  connections (2 `authenticator` backends reopened before the burst): 19
  of 30 Data API calls answered 200 and 11 plus a ping answered `503
  PGRST002 Could not query the database for the schema cache. Retrying.`
  (no PGRST000/001/003); H03 separates the two readings (below).
- **Idle origin connections are closed from Hyperdrive's end (Postgres's
  client end of the origin connection) after 903 to 1324 s idle (H04, one
  run; H03, from samples: between 965 and 1182-1265 s;
  its sample gaps were two sleeps of the orchestrator Mac, #234):** with
  `log_disconnections` on, all 64 closes were plain `disconnection: session
  time` lines, and by count (122 rows = 64 disconnections + 58 hold
  `duration:` lines) there was no FATAL, ERROR, `SSL error` or `could not
  receive data` line, so Postgres did not terminate them. The sessions are
  TLS, and Postgres 17 logs a TCP close without a TLS close_notify as one
  of those errors (be-secure-openssl.c, pqcomm.c; RUNLOG H04), so the TLS
  peer (Hyperdrive, or a proxy holding its TLS session) closed them cleanly.
  Untouched connections closed at 1180-1324 s idle, in batches per source
  address (every untouched backend of one address in the same second). A
  `select` every 120 s through config T kept open only the 4 connections it
  ran on; T's other 16 closed at 1238-1324 s idle like A's with no traffic,
  and the 4 closed 903-1233 s after their own last query. No connection was
  opened or replaced while idle. Reading, from batch times only: a periodic
  sweep with an idle threshold; if one connection shared a sweep with three
  others, the threshold is 784-903 s and the period over 421 s; without that
  premise a 10-minute threshold with a sweep of 303 s or more fits too.
  Cloudflare's limits page lists a 10 minute idle connection timeout and
  says the table applies to connections between Hyperdrive and the origin
  (not Worker to Hyperdrive, which the lifecycle page says lives for one
  invocation; not probed); no close came below 903 s idle. Budget a
  config's origin connections for about 22 minutes (1324 s here) after the
  last request on each connection; light traffic keeps the connections it
  lands on (T held 4 of 20 until 2224-2674 s after load end). H04 sampled
  every 10 s with no gap over 11356 ms.
- **PGRST002 under Hyperdrive slot pressure (H03, 4 arms x 3 runs):** in
  the 9 arm-runs with Hyperdrive load, `dc_sleep_xl` answered 200 exactly as
  often as PostgREST's pool connections before the burst plus free slots
  (20 = 1 + 19 ... 1 = 1 + 0); every other `dc_sleep_xl` call answered 503
  PGRST002 in 719-2718 ms instead of waiting the 10 s acquisition timeout.
  postgrest_logs (runs 2 and 3): the first refused connections (503 access
  lines from 0.1-0.3 s, 234-byte bodies, code not captured; then the
  version query's `PGRST000 ... FATAL: remaining connection slots ...` at
  0.2-0.5 s) make PostgREST fail the schema-cache load, answer PGRST002,
  retry with backoff and initialise a new pool and cache at 7.6-8.4 s
  (run 3), so `authenticator` reads 1 at 10 s. Warm pool connections were
  not dropped (12 of 12 served); a reset is not needed, and a reset with
  free slots gives 30 x 200. Each 503 the client saw left exactly 6
  PostgREST access lines (runs 2 and 3, 6 arm-runs), the same factor as
  data-api-capacity DC01b's 504s. H04 names the resender by its header: on
  Medium every 503 PGRST002 carried `x-envoy-attempt-count: 6` and left
  exactly 6 access lines (6 arm-runs, two runs), and one reset ping
  answered `200` with attempt count 5, so an Envoy on the Data API path (the
  API gateway's, per data-api-capacity DC12) resends 503 PGRST002 as it
  does 504 PGRST003 (its retry configuration not read). H04 also found
  200s equal to pool connections plus free slots on Medium (6 arm-runs). In
  H03, terminating 31 idle `authenticator` backends gave 503 PGRST002 on
  pings (H03 run 3 logs: 503s from 43.0 to 16.6 s before the burst; 11-12
  pings to 3 good in all three H03 runs; H04 on Medium: 12 and 11 pings
  after terminating 32 and 31); terminating 2 did not.
- Config B (`--origin-connection-limit 5`) read up to 9 backends after the
  warm-up alone and 11 later (H03 run 3), 6 in run 1: the soft limit can be
  exceeded by more than one (the limits page's footnote 2 says counts "may
  occasionally exceed the listed limits"). In H03 Q1 (run 1: 70 holds
  through A and 30 through C, 20 s each, read at 10 s) A and C held 54 and
  13, below their limits of 60 and 15, with Postgres slots free; the rest
  got `58000` after 15.2-15.8 s (the limits page lists a 15 s initial
  connection timeout; docs figure, not probed). In Q2d (40 s holds) A
  reached 58-60 alongside C. Why A stopped at 54 in Q1 is not separated.
- In H02 run 2 PostgREST's idle pool closed (31 to 1 `authenticator`) between
  43 and 54 s after its 100 s holds returned; in H02 run 1 its 31 idle
  connections stayed open for the whole remaining watch (at least 92 s
  idle, t+222 to t+314 s). Cause not separated.
- Harness: read `pg_stat_activity` through a connection that is already
  open (H02 uses config B and a SECURITY DEFINER function); the Management
  API cannot observe a full database. Wait for 10 good answers in a row
  after a Worker deploy: run 1 got 9 `404` HTML answers from workers.dev
  after its first good one. Data API requests end with `504 upstream
  request timeout` at about 125 s (run 1, one burst) while the statement
  keeps running, so hold for under 120 s. `log_connections` and
  `log_disconnections` are settable through `PUT /config/database/postgres`
  (H04: 200, read back, sessions report `on`). The logs endpoint returned
  exactly 1000 rows for a `limit 5000` query ordered by timestamp (H04 run
  1, an earlier revision of the module; the cap is the endpoint's), mostly
  warm-up connection lines, so read `postgres_logs` from a start time and
  leave out `connection %` lines.

## experiments/advisor-coverage - key facts (validated 2026-10-23, two runs, one Pro-org project each, ap-southeast-1, Postgres 17.11)

The built-in advisors (`GET /v1/projects/{ref}/advisors/security` and
`/performance`) against the community single-file audit supabase-audit
(`audit.sql` at EstasDespedido/supabase-audit f8d15fa, MIT, fetched at run
time and SHA-256-checked, never vendored) on 36 seeded fixtures. Every cell
was the same in both runs. See RUNLOG.md; artifacts in `out/2026-10-23/`.

- **Totals: both 8, audit only (`tool only` in the artifact) 8, advisors
  only 14, neither 6 of 36.** On a
  fresh project the audit returned 0 rows and the advisors 1 lint
  (`auth_db_connections_absolute`, INFO). audit.sql ran inside a READ ONLY
  transaction without error.
- **The audit's own fix for check 4 leaves the function callable.** Default
  privileges in `public` grant EXECUTE on new functions to anon and
  authenticated by name, so after `REVOKE EXECUTE ... FROM PUBLIC` the anon
  RPC still answered 200 (AV03b); the audit stopped reporting it, the
  advisors did not. Revoke from `anon, authenticated` too.
- **Check 1 misses two readable tables**: one granted to PUBLIC and one in a
  second exposed schema both served anon the seeded row (AV03a, AV03e); the
  advisors flagged both. The advisors found the added schema although
  `pgrst.db_schemas` was unset as `postgres` and on `authenticator`.
- **Audit only**: SELECT `USING (true)` for anon (by design excluded from
  the splinter lint), policy recursion, INSERT without SELECT policy (insert
  with `return=representation` 401 42501, `return=minimal` 201, AV03d),
  credential-named columns by substring or on RLS-on tables, SECURITY
  DEFINER open to PUBLIC in an unexposed schema (RPC 406 PGRST106, so not
  reachable while the schema stays unexposed), and DELETE `USING (true)` for
  anon (F07) and a `password` column on an RLS-off table (F15), both lints
  the endpoint did not return.
- **Advisors only**: PUBLIC and second-schema exposure, the F09 case above,
  invoker functions without a pinned search_path, `current_setting()` in
  policies, `auth.users` behind a view (ERROR vs the audit's generic
  REVIEW), composite foreign keys indexed on the leading column only, no
  primary key, duplicate and unused indexes, multiple permissive policies,
  a policy on an RLS-off table, `user_metadata` in a policy, a materialized
  view granted to anon.
- **Neither** (6): F06 UPDATE `USING (true)` for authenticated, F18 `ssn` on
  an RLS-off table, F21 a policy mixing wrapped and unwrapped `auth.uid()`
  (both sides skip any policy containing `select auth.uid()`, per the fixture
  comment; the miss itself is measured), F22 the
  control, F35 `autovacuum_enabled = false`, F36 a public bucket with an
  anon listing policy. Four splinter lints were not returned by the endpoint
  on either project: `rls_policy_always_true` (F06, F07),
  `sensitive_columns_exposed` (F15, F18), `autovacuum_disabled` (F35),
  `public_bucket_allows_listing` (F36); F07 and F15 still landed in audit
  only because the audit caught them. The endpoint did return the newer
  `anon_/authenticated_security_definer_function_executable`. The v1 spec
  marks the endpoint experimental. Dashboard advisor pages not checked.
- **Audit false positive seen**: check 3 reports a restrictive INSERT policy
  (`WITH CHECK (body is not null)`) as CRITICAL "Policy open to anon",
  because it reads `USING` only and coalesces the null to `true`.

## experiments/pgnet-under-load - key facts (validated 2026-10-26, Pro org, ap-southeast-1; NL01/NL02 Micro, NL03-NL05 Large; Postgres 17.11, pg_net 0.20.4 in the NL01 and NL03 artifacts, not recorded for NL04/NL05)

Self-provisioning (one project per `make micro` / `make large` process,
NL99 deletes it) plus a workers.dev receiver Worker whose Durable Object
ledger records every arrival before answering. n = 1 per module except NL04
(two runs). Figures from `out/2026-10-26/`; details in its RUNLOG.

- **Do not read pg_net's timeout `error_msg` phases as a location.** The
  text has the shape `Timeout of 5000 ms reached. Total time: ... (DNS time:
  ..., TCP/SSL handshake time: ..., HTTP Request/Response time: ...)`. All 8
  timeouts in NL01 put the whole total time under "DNS time" (about 5001 ms
  for the six 5000 ms timeouts, about 30002 ms for the two 30000 ms ones)
  although every one of those requests had reached the receiver (so DNS, TCP
  and TLS had completed); NL03's one timeout did the same (5000.566 ms,
  arrival of that call not recorded); NL02c's 30 s timeout put it under
  "HTTP Request/Response" with a negative handshake time (-0.294 ms). Locate
  a timeout from the receiver's side (arrival log) or from timing, never
  from this split. NL05's two sampled cold-burst timeouts, one per cold
  burst, split plausibly (burst 1: DNS 35.321 ms, TCP/SSL 112.676 ms, HTTP
  4888.822 ms) for requests that had equally arrived, so the split is
  inconsistent across runs. Why was not investigated.
- **`net._http_response.created` is the batch pickup time, not the response
  time**: a call that timed out after 30 s had `created` 48 ms after its
  enqueue (NL02c), and the 27 calls enqueued behind call 1 show
  created-minus-enqueue falling from 4500 to 1607 ms in enqueue order,
  consistent with one pickup (NL01; per-call enqueue times not published).
  Do not compute response latency from it.
- **Timeout default and ceiling (NL01)**: `timeout_milliseconds` defaults to
  5000 in the hosted `http_post` signature and omitted-timeout calls time
  out at 5000 ms; the Supabase pg_net guide shows `default 2000` (wrong for
  0.20.4). `pg_net.max_timeout_ms` does not exist at 0.20.4 (`42704
  unrecognized configuration parameter`); the only settings are
  `batch_size` (200), `ttl` (6 hours), `database_name`, `username`. 600001
  and 0 are accepted at enqueue; 0 means no timeout (a 90 s call returned
  200); 30 s and 90 s calls complete when the timeout allows. Nothing ran
  600 s, so a cap above 600000 is unmeasured.
- **Head-of-line blocking (NL02)**: the pg_net worker takes up to 200 queued
  requests and starts the next batch only when the whole batch is done. One
  4.5 s call delayed the next 200 calls to 6010-6065 ms after enqueue; one
  call timing out at 30 s delayed them to 31031-31083 ms. None of the
  delayed calls timed out at 5000 ms: the timeout clock starts at send, not
  at enqueue. Even with no slow call the second batch arrived 2132-2187 ms
  after enqueue (unexplained gap of about 1.8 s between batches).
- **CPU saturation did not cause timeouts (NL03)**: on Large (2 CPUs) with 4
  backends spinning (CPU busy 0.954, 1.0 in 9 of 10 samples), 0 of 3009
  calls timed out across a Cloudflare Worker, a trivial Edge Function and an
  Edge Function querying the same database (about 100 calls/min each,
  timeout 5000, 600 s); pickup p50 4 -> 14 ms (Worker target; 4 -> 13 ms for
  both functions), Worker arrival p50 8 -> 19 ms. The one timeout (idle arm,
  1 of 1020) was the function querying the same database, whose query took
  1326 ms p50 / 3870 ms max idle and 1692 / 4482 ms saturated, probably
  mostly its own 17-at-once concurrency (inferred: nl_work() takes 181 ms
  alone by EXPLAIN ANALYZE; the function's figure also includes the Data API
  round trip). Cold starts happened but did not cause timeouts: Boot rows
  for 833-865 of about 1000 calls per function and arm, yet arrival max 2.6
  s, under the 5000 ms timeout. Untested: heavier saturation, I/O or lock
  pressure, Micro's shared CPU.
- **Delivery (NL04, 1,000 messages, receiver 20% 503 and 10% held 8 s,
  timeout 5000, two runs x idle/saturated)**: raw pg_net lost every refused
  message (194-239 per arm); in run 1's idle arm it also lost the 35 calls
  that never reached the receiver (274 lost against 239 refused). A pg_cron
  retry job re-enqueuing on 5xx/timeout and a pgmq 1.5.1 queue with a
  pg_cron consumer (vt 30 s, ack on 2xx) lost 0 in all 8 rows and processed
  11-14% of messages twice or more: each held request that timed out at 5 s
  had been processed and was sent again (extra deliveries = held requests in
  every retry row). Retry confirmed all 1,000 in 73-103 s, pgmq in about
  186-187 s (run 1 stopped at 180 s with 1 and 2 already-delivered messages
  still invisible). CPU saturation changed no count beyond the receiver's
  random fault mix (retry and pgmq lost 0 in both arms). Receivers of either
  at-least-once path must be idempotent.
- **A cold burst times out calls the receiver already got (NL05)**: 200
  calls sent after the pg_net worker had sent nothing for a while (the
  project's first outbound calls, or after 120 s idle) timed out 89 and 139
  of 200 at the 5000 ms timeout although every one reached the receiver
  within 825 ms; the two bursts sent straight after burst 1 had 0 timeouts
  (arrival p50 55 and 44 ms vs 484 and 493 ms cold, consistent with 200 new
  TLS connections). The same receiver answered 200 concurrent requests from
  the lab Mac after 150 s idle in under 0.9 s (curl from the lab Mac, not in
  the published artifact), so the stall sits on the database host's side,
  the path to Cloudflare, or a receiver stall specific to the colo serving
  the database (not separated). NL04's idle raw timeouts (240 for 81 held,
  277 for 97) fit this cold-burst effect; NL05 (0 never arrived in all four
  bursts) does not explain run 1's 35 calls that never reached the receiver.
  Treat a pg_net `timed_out` as "maybe delivered", and give the first calls
  after a quiet period headroom (a smaller batch or a longer timeout -
  neither tested).

## experiments/upgrade-integrity - key facts (validated 2026-10-23 runs 1-3 and 2026-10-26 run 4, Pro org, Micro, ap-southeast-1, 15.19.0.003 -> 17.11.0.003; UI07 2026-11-18, server_version 15.20 -> 17.12, image supabase-postgres-17.12.0.000)

Self-provisioning: one project per run created on Postgres 15, upgraded in
place through `POST /v1/projects/{ref}/upgrade`, deleted by UI99. pg_cron
writes every 5 s (inserts, updates, deletes, pgmq send / read / archive)
through the upgrade; client writers insert through the Management API query
endpoint (runs 1-4), the session pooler (runs 2-4), the transaction pooler
(runs 3-4) and the Data API (run 4), every 3 s in runs 1-2 and every 1 s in
runs 3-4. Numbers and per-write evidence: RUNLOG.md, artifacts
`out/2026-10-23/` and `out/2026-10-26/`.

- **A fresh project CAN start on an older major** (UI01, five runs and a
  probe): `postgres_engine: "15"` on `POST /v1/projects` is honoured although
  the OpenAPI document types it deprecated `null` - `database.version`
  15.19.0.003, `eligible: true`, one target 17 (`supabase-postgres-17.11.0.003`),
  `duration_estimate_hours: 1`. Upgrade body: `{ target_version: "17",
  release_channel: "ga" }` -> 201 with a `tracking_id`. This retires the
  platform-facts F06 premise that an upgrade cannot be arranged on a
  throwaway.
- **Integrity checks clean before and after** (UI02, UI04, all four runs):
  amcheck (1.3 on 15, 1.4 on 17, installed in `pg_catalog`, runnable by
  `postgres` on pg_cron's `supabase_admin`-owned tables) `verify_heapam`
  9/9, `bt_index_check` and `bt_index_parent_check` with heapallindexed
  16/16; every column sequence in public, cron and pgmq at or above its
  column max 8/8; cron.job, jobids, schedules and all 39 baseline
  job_run_details rows kept; `cron.job_run_details` relfrozenxid unchanged
  across the upgrade (1197, run 2; 1196, 1195, 1200 in runs 1, 3, 4). The
  upgrade guide (https://supabase.com/docs/guides/platform/upgrading) says
  pg_cron is dropped and recreated with `cron.job_run_details` duplicated
  first, which would give the table a fresh relfrozenxid; these runs show
  the carried value instead (OIDs and filenodes not compared).
- **`VACUUM (FREEZE, VERBOSE)` works as `postgres` on 17** (UI05) on
  `cron.job_run_details` (owner `supabase_admin`) and the pgmq queue and
  archive: age 1239 -> 1, 62 -> 1, 1238 -> 0 (run 2; run 4 1812 -> 1, 246 ->
  1, 1811 -> 0), no warning, VERBOSE readable through the session pooler
  only (the Management API query endpoint returns rows, not INFO notices).
- **Writes acknowledged late in the window by a restarted 15.19 postmaster
  were lost, in 4 of 4 runs (and again in run 5, 2026-12-14, below)** (UI03,
  UI04c, UI04e; run 1 recorded no server
  identity: 15 of 106 lost, every write acknowledged between the failure
  burst and the first write on 17.11). Run 3 (writes every 1 s, server
  identity in every write): the original 15.19 cluster was restarted three
  times during the window, all with the original system_identifier and
  address; writes on the first two restarts were kept (6 and 2), and all 88
  writes acknowledged by the third (postmaster started about +245 s after
  the POST, 44 session pooler + 44 transaction pooler, acknowledged +246 s
  to +288 s) are absent on 17.11, through the Management API and again
  through a fresh pooler connection after a 180 s settle. Their WAL
  positions continue past the last kept write on the same cluster; 17.11 has
  a new system_identifier. No write from any other postmaster was lost (489
  original, 57 + 63 on 17.11). Reading: a pre-upgrade instance restarted
  after the point the upgraded data was taken; the harness/visibility
  alternative is not supported (lost writes returned txid and LSN from
  committed autocommit inserts, `synchronous_commit` and `fsync` on, loss
  splits by server identity, not by path). Run 2: 22 lost, the ones a
  restarted 15.19 postmaster acknowledged (4 Management API, 18 session
  pooler). Run 1 (Management API only): 15 of 106 lost. Run 4 repeated run
  3's shape: two restarts of the original cluster seen, 6 writes on the
  first kept, all 88 (44 + 44) on the second (started about +244 s) absent,
  0 lost from any other postmaster. Run 3's status timeline places the lost
  postmaster between `5_initiated_data_upgrade` (+160 s) and
  `6_completed_data_upgrade` (+253 s), still answering after
  `8_attached_volume_to_upgraded_instance` (+274 s). The Management API
  query endpoint at 1 s cadence answered `Database is possibly not
  accessible at the moment` from +3 s to +301 s (run 3; +3 s to +329 s in
  run 4); at 3 s cadence in runs 1-2 it answered on 15.19 until about +221 s
  and intermittently after; cadence and run were not separated. The Data API
  (run 4, service_role insert) answered `503 upstream connect error ...
  remote connection failure` from +17 s, then 525 / 521 and timeouts, until
  17.11 at +312 s: 36/36 acknowledged kept, none acknowledged by a restarted
  15.19 postmaster. In runs 3 and 4 (1 s cadence) the HTTP paths (the
  Management API query endpoint in both, the Data API in run 4) refused
  writes for the window instead of having them acknowledged by a restarted
  15.19 postmaster; in runs 1 and 2 (3 s cadence) the Management API query
  endpoint lost 15 of 106 writes (run 1, no server identity recorded) and 4
  (run 2, all acknowledged by a restarted 15.19 postmaster). The poolers
  kept connecting in every run. Direct connection not testable from this
  vantage in runs 1-4 (`getaddrinfo ENOTFOUND`); run 5 connected direct and
  measured it (below).
- **pg_cron across the window** (UI06): the 5-second job's last run on 15
  came 208.6 s / 219.5 s after the POST (runs 1 / 2) and it resumed on 17
  after a 52.4 s / 59.2 s / 53.7 s / 49.4 s gap (runs 1 / 2 / 3 / 4; about 9
  / 11 / 10 / 9 runs never started, none recorded as failed); the
  every-minute job missed one run in runs 1 and 2, none in runs 3 and 4;
  job_run_details holds only `succeeded`. No pg_cron row survives from the
  restarted 15.19 postmaster whose writes were lost, in runs 3 and 4 (run
  3's last `ui-minute` row on 15, `08:42:00.033325+00`, came from the first
  restart, whose writes were kept; run 4: the last surviving 15.19 tick, by
  its `server_version` column, predates both restarts; the rows in the lost
  postmaster's window are 17.11's). Whether pg_cron fired on the lost
  postmaster is not observable from the upgraded data. pgmq send / read /
  archive worked on 17 from the cron job and directly.
- POST to ACTIVE_HEALTHY on 17.11, first seen: 289 s, 304 s (runs 1-2, 15 s
  polling), 305 s, 330 s (runs 3-4, 5 s polling); run 4's UI03b measurement
  reads 335 s because it also waits for a Management API write on 17.11. The
  `version()` architecture string read x86_64 on 17.11 in all four runs; the
  runs did not record the 15.19 architecture (a separate 15.19 probe project
  on 2026-10-23 read aarch64, not committed), so whether the upgrade changed
  architecture was not measured.
- Fresh 15.19 projects in runs 3 and 4 reported the same system_identifier
  (`...382474`). Run 4's pre-upgrade postmaster started about 42 h before
  this run's `POST /v1/projects`, and the create response's own `created_at`
  (`2026-10-24T11:33:40.62798Z`) is earlier still; every run's project
  carried a `created_at` 2 h to 42 h before the run started and answered 3 s
  after the POST (inference: the create returned a project provisioned ahead
  of the request).
- Not run: larger compute or database, other regions, 17 to a newer major,
  why the original
  cluster was restarted, client-server clock skew (needed to confirm the
  apparent ~10 s overlap of 15.19 and 17.11 accepting writes in run 3).
- **Outside this module, 2026-11-09: the same loss on a Team org, Small, at
  3.65 GB** (pgmig repo, `test/inplace-upgrade.harness.ts` and
  `<pgmig>/docs/research/2026-11-09-pg15-to-17-live.md`; one run per size, 15.19 to
  target image `supabase-postgres-17.11.0.018`, a 1 s probe writer and a 2 s
  sampler through the session pooler): 53 of 458 acknowledged writes absent at
  0.06 GB and 52 of 691 at 3.65 GB, all acknowledged by the last 15.19 restart
  before 17.11 answered. POST to ACTIVE_HEALTHY 337.4 s and 633.1 s; data
  upgrade stage 122.5 s and 142.8 s; first answer from 17.11 at +318.8 s and
  +344.6 s. These are pgmig harness runs, not UI01-UI06 module runs, and their
  logs are not archived in this repo.
- UI07 (2026-11-18, two runs, fresh PG15 project each, Micro requested,
  server_version 15.20 -> 17.12): roles that `postgres` created on 15 have no
  `pg_auth_members` row for `postgres`. After the in-place upgrade `postgres`
  can still `alter role ... password` on `ui07_svc`, but `grant` and `revoke`
  of `ui07_app` answer 42501 (`Only roles with the ADMIN option on ...`) and
  `drop role ui07_app` answers 42501 (`Only roles with the CREATEROLE
  attribute and th...`). A role granted to `postgres` WITH ADMIN OPTION while
  on 15 came back with grantor `supabase_admin`, and `postgres` could grant,
  revoke and drop it. A role made on 17 could be created, altered (`nologin`)
  and dropped. Granting each role made on 15 to `postgres` WITH ADMIN OPTION
  before upgrading is the inferred fix (tested on one new role, `ui07_pre`).
- Run 5 (2026-12-14, Pro org, 15.20.0.002 -> 17.12.0.002): a same-major
  (minor) upgrade cannot be arranged on a throwaway - a new 15 project lists
  only 17, a new 17 project lists no target, and same-major `POST /upgrade`
  answers 400 on both. In the 15 -> 17 stand-in, `cron.job` and
  `cron.job_run_details` kept OID and relfilenode while the `pg_cron`
  extension and `cron` schema OIDs changed, which is what pg_upgrade leaves
  (it controls `pg_class` OIDs, not extension or namespace OIDs): the cron
  tables were not dropped and recreated through SQL. POST to healthy 351 s;
  154 writes acknowledged by the restarted 15 postmaster were lost (fifth run
  in a row).

## experiments/pg17-extensions - key facts (validated 2026-11-10, PX01 one run, Team org, default compute size, ap-southeast-1; 15.19 and 17.11)

- **timescaledb on Supabase 15 runs with `timescaledb.license` `apache`**
  (PX01b/c): 2.16.1; compression, a continuous aggregate and
  `add_retention_policy` were each refused with SQLSTATE 0A000. With the
  setting at `apache` a project holds plain hypertables only; changing it was
  not tested. 17.11 does not list the extension at all;
  `pg_partman` 5.3.1 and `pg_cron` 1.6.4 are listed on both (PX01a).
- **In-place eligibility names it** (PX01d/h): `eligible` false with
  `validation_errors` `[{"type":"unsupported_extension","extension_name":"timescaledb"}]`,
  true with `[]` once the extension is dropped.
- **A hypertable does not replicate as-is** (PX01e): its publication lists the
  chunks (32 tables, 31 of them chunks in `_timescaledb_internal`; the 32nd not
  named in the artifact) and
  `create subscription` on 17 fails with 3F000 `schema "_timescaledb_internal"
  does not exist`.
- **The pg_partman guide as written fails on both shapes** (PX01f): with a
  primary key on the hypertable, `like ... including all` plus the guide's
  `primary key (sent_at, id)` gives 42P16 multiple primary keys; without one,
  the copy runs before `create_parent` and fails with 23514 `no partition ...
  found for row`. Corrected order (PX01g): for a hypertable with a primary key,
  `like ... including defaults including constraints including identity
  including generated` in place of `including all`, keeping `primary key
  (sent_at, id)`; `create_parent` before the copy; `insert ... overriding
  system value` for a `GENERATED ALWAYS` identity (428C9 otherwise); then
  `setval` to `max(id)`. Without the `setval` the next insert got id 1 next to
  an existing id 1 and the `(sent_at, id)` key allowed it. Rows
  past the premade window land in the default partition.
- **After the conversion it replicates** (PX01i): `publish_via_partition_root =
  true` into a plain table on 17 was synced by the first 10 s check with equal
  counts (300,202),
  and later rows into a premade and the default partition both arrived.

## experiments/cron-behaviour - key facts (validated 2026-10-28, two runs, Pro org, Micro, ap-southeast-1; Postgres 17.11, pg_cron 1.6.4, pgmq 1.5.1; CB06 2026-11-17, PostgreSQL 17.12)

- **Hosted pg_cron skips runs whose time falls in a restart or resize; it
  does not catch up, and a run in flight fails without a re-run** (CB04
  restart, CB05 resize Micro -> Small, n=2 each): 1 every-minute instant
  missed per event (new postmaster 49.5 s / 67.7 s after the restart
  request, 67.7 s / 49.7 s after the resize), as many runs after recovery
  as minute boundaries, 0 late, 0 duplicates; the `'10 seconds'` job
  resumed 10.2-10.3 s after the new postmaster with 10 s spacing. The
  `pg_sleep(120)` run in flight was `failed` in 4 of 4 with either `SSL
  connection has been closed unexpectedly` (end_time set) or `server
  restarted` (no end_time), never re-run. Jobs run over libpq to localhost
  (`cron.use_background_workers=off`, postmaster context): `CALL proc()`
  whose procedure COMMITs works only as the whole command (CB01: 5 rows in
  5 transactions; an error at iteration 3 keeps the 2 earlier commits);
  any other statement in the same command string fails it with `invalid
  transaction termination` and 0 rows. `postgres` can delete from
  `cron.job_run_details` (owner `supabase_admin`), directly and as a cron
  job (CB02); `cron.log_run` is `postmaster` context and not changeable as
  `postgres`. pgmq (CB03): archiving 10k 145 B messages grew the archive
  table 2555904 B; read + archive of 1,000 took 25 ms p50 per cron run,
  read + delete 19 ms. Figures from `out/2026-10-28/`; details and limits in
  its RUNLOG.
- CB06 (2026-11-17, two runs, fresh Pro Micro each, PostgreSQL 17.12): 16
  jobs all scheduled to fire at one UTC minute (`M H * * *`) ran 16 at once,
  first-to-last start 0 s (rounded to 0.1 s; all succeeded), so the docs'
  "no more than 8" is advice. With 40 jobs, a peak of 32 ran at once, equal to
  `cron.max_running_jobs` 32 (setting not varied); the other 8 started later,
  the last 30.2 s after the first, about when the 30 s first wave would end;
  all 40 succeeded. `cron.timezone` GMT; no Management API sample was refused
  while 32 jobs held connections. In a superseded third run
  (`run-2026-11-17T09-05-47-757Z`; first module version, not kept, which
  scheduled on `* * * * *` and unscheduled 55 s after the minute) the 8 queued
  runs were recorded `failed`, `job canceled`; read as `cron.unschedule`
  cancelling a run in progress, once observed, cause inferred from timing.
- CB07 (2026-12-14, one run, Pro-org Micro, PG 17.12): a run still going at
  its next schedule point is queued, not skipped and not run alongside: the
  next run started as the previous ended (0 s gap) for `* * * * *` x
  `pg_sleep(75)` (4 runs in 331 s) and `10 seconds` x `pg_sleep(25)` (13 runs
  against 33 points), peak 1 sleeper each. Missed points are dropped, not
  backlogged. Unscheduling cancelled the run in progress (`job canceled`),
  confirming the CB06 reading.

## experiments/edge-burst - key facts (validated 2026-11-04, two runs, Team org, one self-provisioned Micro per run, ap-northeast-1)

- **A non-recursive burst against one function drew no 429
  `RATE_LIMIT_EXCEEDED`** (EB02/EB03, `out/2026-11-04/`; the error-codes
  page, read 2026-11-04, attributes the code to recursive or nested calls).
  From this lab's Mac (Singapore, IPv4, Bun fetch, keep-alive; HTTP/1.1 as
  seen from `https://www.cloudflare.com/cdn-cgi/trace`, the project host not
  checked) with `x-region: ap-northeast-1`, a no-op function took 25 to 800
  req/s for 120 s per step and 1,200 req/s for 60 s (71,982 of 72,000 HTTP
  200) with no client flag. At 1,600 and 2,400 req/s the client called
  fetch() at 1599.9 and 2394.4 req/s; of 96,000 and 143,672 sent, 95,976 and
  143,484 got HTTP 200 and the other 24 and 188 got no HTTP answer, so none
  was a 429. Both steps are flagged `client_limited`. A function making one
  supabase-js `rpc()` per request drew no 429 up to 800 req/s either, but ran
  without a client flag only from 25 to 200 req/s: at 400 and 800 req/s 28
  and 718 requests were skipped at the 450 in-flight cap (rpc 200:95258 of
  95282 sent at 800). No 429 of any kind in either run.
- **Bursts**: run 2, `eb-noop`, 1,000 requests through 150 lanes: 1,000 of
  1,000 HTTP 200, sent at 1237.6 req/s, p99 220 ms. Run 1, 450 lanes opened
  at once: 483 (`eb-noop`) and 514 (`eb-rpc`) of 1,000 got no HTTP answer,
  456 and 514 of them `client_other` (first error text `Unable to connect`),
  plus 22 socket closes and 5 30 s timeouts in the `eb-noop` burst (this Mac
  or the far end not separated); every answer was 200.
- **Other classes**: 503 with an empty body and no `x-sb-edge-region`, 4 / 1
  / 18 in EB03-r200 / EB03-r400 / EB02-r1200, each in one 10 s bucket;
  source not determined. No `BOOT_ERROR`, `WORKER_RESOURCE_LIMIT` or
  Cloudflare HTML. Every 200 carried `x-sb-edge-region: ap-northeast-1`
  and a SIN cf-ray.
- **Not settled**: rates from about 1,600 req/s up (1,600 and 2,400 were
  flagged; the highest unflagged step was 1,200) or denser bursts, where
  requests went without an HTTP answer and this Mac or the far end was not
  separated; other client IPs and colos (#292, a second vantage through a
  Cloudflare Worker); other regions, unpinned requests, `verify_jwt` true
  and other dates; the Pro plan (#293, a re-run on a Pro-plan org once the
  org restriction lifts). On 2026-11-04 every function invocation on a
  project created in the Pro org got HTTP 402, with a body naming a
  usage-quota restriction (read as org-wide, since the project was new), so
  the runs used the Team org through `PVLAB_ORG_PRO`; EB01a records
  `org_plan`.
- Harness: `lib/load.ts` is open loop with an in-flight cap (450) that
  skips rather than queues. `client_limited` marks a step as not a clean
  platform measurement without saying which side caused it; it is set by
  skips, a send rate under 95 % of plan, p99 send lag over 250 ms, a host
  pause and (since run 2, 09:44 UTC) any request without an HTTP answer.
  Bun's fetch queues above 256 in flight by default (bun docs), so the
  Makefile sets `BUN_CONFIG_MAX_HTTP_REQUESTS=512`; `PVLAB_EB_BURST_LANES`
  sets the burst's lanes apart from the step cap.
- 2026-12-24 re-run (same org, region, Micro): EB02 unchanged in shape
  (p50 115-126 ms at 25-800 req/s, 0 x 429, 8 empty 503 of 48,000 at
  400/s). EB01d: runtime `supabase-edge-runtime-1.79.1 (compatible with Deno
  v2.1.4)`. EB04 cold start (30 calls after 60 s idle vs 20 warm): p50 326
  vs 113 ms; a new worker answered 186-531 ms (median 381 ms); a worker
  survived three 60 s gaps (oldest 199.6 s). Two calls took ~19 s on an
  existing worker, the delay before the handler ran: not a cold-start cost,
  layer undetermined (#446). A rerun the same day (runtime
  `1.79.1-patch.1`, EB04 with request ids and Edge-log rows) had no sample
  over 453 ms, so the stall did not recur; a worker lasted about 180 s.

## experiments/hook-gated-signup - key facts (validated 2026-11-12, two runs, Pro org, one self-provisioned Micro per run, ap-southeast-1 requested)

- Question: the managed Auth surface an edge-scored, hook-enforced signup rests
  on. HG01 provisions one `hg-*` project (rig: `auth-providers/lib/rig.ts`
  with `prefix: "hg"`), records every before-user-created event in
  `public.hg_seen` through a Postgres hook, deploys one Edge Function for the
  HTTP-hook row, and deletes the project in `finally`. `make probe`.
- Forwarding off (HG01a): the hook's `metadata.ip_address` is the leftmost
  client-supplied `X-Forwarded-For` entry, with the publishable and with the
  secret key; with no XFF it is the client's address. So on a direct POST any
  caller chooses it. In code (supabase/auth 8872586) the CAPTCHA `remoteip`
  shares that function; the per-IP rate-limit key does not (it reads
  `Sb-Forwarded-For`, else the configured rate-limit header, not read on
  managed). Neither leg measured.
- Forwarding on (HG01b): `Sb-Forwarded-For` honoured only with the secret key,
  on email signup and anonymous sign-in; ignored with publishable, legacy anon
  and legacy service_role keys (the hook saw the client's address). A
  publishable-key request's XFF was ignored too, which the Auth code alone
  does not predict: something in front of Auth changes the request (where not
  measured). XFF with forwarding on was not sent with the other keys.
- CAPTCHA (HG01c): with CAPTCHA on, secret and legacy service_role key
  signups and anonymous sign-ins passed with no token (200); publishable and
  legacy anon got 400 `captcha_failed`.
- HTTP hook refusal (HG01d): 200 with `{"error":{"http_code":403|429,...}}`
  reaches the client as 403 or 429 with the hook's message (`error_code`
  `unknown`); a 400 reply becomes 500 `unexpected_failure` "Invalid payload
  sent to hook".
- Payload (HG01e/f): signup `data` arrives intact as `user.user_metadata`;
  an anonymous sign-in with `data` fires the hook (`is_anonymous=true`).
- Edge logs (HG01g): `edge_logs` rows for `/auth/v1/signup` carry
  `request.cf.botManagement.ja4` (non-empty) and 9 other `cf` keys; no bot
  score, no `request.cf.asn`. Ingest delay not measured.
- `auth.audit_log_entries` held 0 rows on a fresh project after 13 to 15
  email signups, 5 anonymous sign-ins and two password sign-ins (run 2), so
  sign-in routes could not be checked through it.
- Config changes (hook, forwarding, CAPTCHA, hook URI) were first seen 4 to
  5 s after `PATCH /config/auth` returned.

## experiments/edge-private-flow - key facts (validated 2026-11-23, run 1, Pro org, Micro, ap-southeast-1; edge runtime 1.79.1)

- Client -> Worker -> Edge Function -> upstream. Hosted `Deno.createHttpClient`
  presents an mTLS client cert: client.badssl.com 400 without, 200 with; an
  echo server saw our own CA's subject. Runtime reported
  `supabase-edge-runtime-1.79.1 (compatible with Deno v2.1.4)`.
- Client cert keys must be RSA or NAMED-curve EC. macOS LibreSSL `openssl req
  -newkey ec -pkeyopt ec_paramgen_curve:P-256` writes explicit curve params and
  `createHttpClient` refuses it (`KeyMismatch`); use `openssl ecparam -name
  prime256v1 -genkey`. Multi-line PEM survives `POST /v1/projects/{ref}/secrets`.
- The project edge sends no CertificateRequest (`No client certificate CA
  names sent`): nothing can do mTLS INTO Supabase.
- Gating on an edge-added header works for Functions (checked in code: direct
  403) and the Data API (RLS policy reading `request.headers` via a SECURITY
  DEFINER function: 2 rows via the Worker, 0 direct with no / wrong header or a
  valid user JWT). Auth and Storage answer directly regardless.
- A project created 2026-11-23 starts with signing keys `HS256:previously_used,
  ES256:in_use`; user tokens are ES256 with a JWKS `kid`, so an upstream JWT
  policy can verify them via `/auth/v1/.well-known/jwks.json` with no rotation.
- `forceFunctionRegion=us-east-1` on a direct call ran in us-east-1; the Worker
  pin kept calls in ap-southeast-1. Synthesis: docs/research/2026-11-23-edge-private-api.md.
- Run 2: a gateway behind Cloudflare mTLS (Cloudflare-managed CA) + JWT
  refused no-cert (403), wrong-CA cert (403) and no-JWT (401), served two
  process APIs to cert+JWT. Access service-token host: 200 with, 403 without.
- `createHttpClient({proxy})` is honoured; an `HTTPS_PROXY` FUNCTION SECRET is
  visible in `Deno.env` but plain `fetch` ignores it (3/3 direct). X.509 v1
  client cert -> `UnsupportedCertVersion`, worker keeps serving. Explicit-param
  EC key on hosted -> `failed to parse private key`.
- Behind a Worker, function and Postgres both see `cf-connecting-ip
  2a06:98c0:3600::103` for every user. `cf-worker` reads `supabase.co` on
  every request, direct or not - useless as an edge-crossed signal. A direct
  request carrying client-set cf-*/XFF headers got 403 at the edge.
- Module-scope HttpClient: p50 17 ms to a nearby mTLS gateway; a new client
  per request p50 243 ms (n=20 each, run 2 probe output `p50=243`).
- Run 3 + repeats (2026-11-23, `make full`): runs 1-2 matched on three passes
  each. A gateway trusting only our own CA (Cloudflare BYO CA, Enterprise zone)
  admitted own-CA RSA and named-curve EC certs and refused a Cloudflare-CA
  cert, a third CA and no cert (403 each). Tunnel + Access to a local origin:
  200 with service token + JWT, 401 without JWT, 403 without token.
- Region from abroad: a function forced to us-east-1 / eu-central-1 calling
  the relay unpinned ran it there; through the pinning Worker it ran in
  ap-southeast-1.
- Changing a cert secret (no redeploy): both a per-call client and a
  module-scope client presented the new cert on their first post-change call (5 s and 10 s after the change was sent; one sample per arm).
- Reuse vs new client over 6 interleaved sets: reused p50 12-24 ms, new p50
  61-243 ms; one of 210 new-client calls did not return ok.

## docs/research/raw/2026-11-23-edge-egress-ip - key facts (one probe, 2026-11-23 01:38-01:50 UTC, one throwaway Pro-org project, ap-southeast-1, invoked from Singapore)

Edge Function egress address: the source IP an outbound `fetch` from a hosted
function presents, as returned by `https://api.ipify.org?format=json` (the
function returns that IP, a per-boot UUID and `SB_REGION`). Not a harness run:
no module id and no `out/` artifact. The rows are
`docs/research/raw/2026-11-23-edge-egress-ip/runs.tsv` (139 rows: arm,
`SB_REGION`, IP, boot id) and the counts below are re-derived from it with
awk; they match the README beside it.

- n = 139 rows from one project in one 12-minute window. ap-southeast-1:
  13.214.168.194 on 111 requests over 5 boots and 13.214.202.160 on 16
  requests over 2 boots. us-east-1: 34.227.61.74 on 12 requests over 4 boots.
  No boot id appears with two addresses (11 boot ids).
- Arms: 30 sequential GETs and 3 bursts of 15 concurrent GETs; 32 GETs with
  `x-region` set to one of four regions (8 each); 4 redeploys, each followed
  by 5 POSTs and 3 POSTs with `x-region: us-east-1`. The first boot served 92
  requests, all from 13.214.168.194. A second boot, first seen in the first
  concurrent burst, served 15 from 13.214.202.160 (13 burst rows across the
  three bursts and 2 of the `x-region` GETs). The 5 POSTs after each of
  redeploys 1 to 3 were one boot each on 13.214.168.194; redeploy 4 had two
  boots, 4 requests on 13.214.168.194 and 1 on 13.214.202.160.
- `x-region` on a GET was ignored (32 of 32 ran in ap-southeast-1); on a POST
  it was honoured (12 of 12 us-east-1 rows). `forceFunctionRegion=us-east-1`
  on a GET ran in us-east-1 (probe README, no row in `runs.tsv`; the
  edge-private-flow RUNLOG R3 saw the same). Each address reverse-resolves to
  an AWS EC2 public hostname in its region (probe README).
- Other observers saw other addresses: the edge-private-flow echo server
  (an mTLS upstream, not ipify) saw 56.10.122.236 and 54.179.73.206 from
  functions in ap-southeast-1 on 2026-11-23 (RUNLOG, "Egress addresses seen
  by the echo server"); neither is in `runs.tsv`. Reading, not separated by a
  probe: the set of egress addresses in a region is larger than the two this
  probe saw. Which project each run used, and who owns 56.10.122.236, were
  not checked.
- Not measured: stability beyond 12 minutes (#341 keeps the multi-day run),
  whether the addresses are shared with other projects or tenants (#341),
  regions other than ap-southeast-1 and us-east-1, and whether Supabase
  documents or commits to any of them. Do not tell a customer the addresses
  are static or allowlistable from this probe.

## experiments/region-move - key facts (validated 2026-11-23, Pro org, Micro, ap-southeast-1 -> ap-northeast-1)

Per-project region move: a new project in the new region, move the data,
cut over. The orchestrator was a laptop and every connection went through
the session pooler (the machine has no global IPv6, so the system resolver
gave no address for the IPv6-only `db.<ref>` name). RUNLOG.md;
out/2026-11-23/.

- Nano is not creatable on a Pro org: `POST /v1/projects` with
  `desired_instance_size` nano answered `400 "Minimum instance size on paid
  plans is Micro"` (RM01a). Nano and a platform-plan org were not measured.
- Micro (PostgreSQL 17.12): `wal_level` logical, `max_replication_slots` 10,
  `max_wal_senders` 10, `max_logical_replication_workers` 4,
  `max_sync_workers_per_subscription` 2, `max_worker_processes` 6,
  `max_slot_wal_keep_size` 512 MB, `statement_timeout` 2min for `postgres`
  (RM01b). pgmig `doctor` flags 4 logical workers for 4 tables.
- `POST /v1/projects` read ACTIVE_HEALTHY within 3.6 s on all six pairs
  polled, and on the four pairs read `created_at` predated the POST (5-10 min
  on the one pair timed, 09:12:27) (reading: the platform hands back an already-provisioned project;
  inference). First pooler login 3.7 s and 4.1 s (RM02a). New projects
  carried a 2 GB disk that a 1 GB seed filled (09:09:55 run); a disk grow
  to 8 GB settled in 12 s and 14 s (RM02b).
- Naive dump/restore of one table (~1 KB rows) through both poolers via the
  orchestrator, the data half of the write stop only: 10.4 MB 4.8 s / 4.9 s,
  103.3 MB 8.8 s / 8.9 s, 1024.4 MB 66 s / 67.8 s with `pg_dump -Fc` +
  `pg_restore`; streamed `pg_dump | psql` 3.7 s / 6.2 s / 51.7 s (RM02, one
  run, two repeats per size for the file path).
- pgmig `cutover --with-auth-data`, managed to managed, cross-region (RM03,
  pgmig `test/auth-cutover-live.harness.ts`, two runs): before cutover a user
  created after bootstrap and a refresh token rotated after bootstrap were
  refused at the target (`400 invalid_credentials`,
  `400 refresh_token_not_found`); after it both answered 200, an aal2 (TOTP)
  refresh stayed aal2 with amr password + totp, a held source access token
  got `403 bad_jwt`, and auth row counts matched. Cutover with the auth
  reload took 11.7 s and 10.8 s, about 9-10 s of it the auth dump and reload
  through the orchestrator; without the reload, 1.6 s on 2026-11-09.
- Not run: Nano, a platform-plan org, a writer during cutover, a large auth
  schema, OAuth identities, config-sync / Storage / Realtime repoint,
  parallel moves, the old-issuer third-party-auth bridge.

## experiments/collation-drift - key facts (validated 2026-12-03, local Docker, Debian 11/12/13 PG 17, Debian 12 PG 15, Ubuntu 18.04 + PG 15.3, supabase/postgres 17.6.1.141 / 17.11.0.004 / 17.11.0.018; three full runs, 1,283 cells, none differ)

- The mismatch warning is per database and per backend: a new connection to a database whose `datcollversion` differs from `pg_database_collation_actual_version` raises `WARNING: database "x" has a collation version mismatch` (autovacuum workers log it too); explicit collations warn separately, once per session, on first comparison. postgres and template1 carry their own record (CD01).
- glibc 2.31 -> 2.36 -> 2.41 changed no sort order on 9,463 strings and 259,934 code points (version string differs, warning raised, indexes fine); glibc 2.27 -> 2.36 does. Every ICU pair tested (60/67/72/76) differs; version strings 153.80, 153.14, 153.120, 153.121 (ICU 75.1), 153.128 are not ordered by ICU version. The three supabase builds measured are all glibc 2.40 / ICU 75.1 / 153.121 (CD01, CD04).
- A changed order breaks index paths, not seq scans (CD02): ICU 67->72 missed 6,000 of 9,000 lookups, amcheck XX002, a unique index admitted 1,200 of 1,800 duplicates; glibc 2.27->2.36 missed 8,216 and admitted 1,734. REINDEX repairs; REINDEX of a unique index fails with 23505 until duplicates are deleted.
- REFRESH COLLATION VERSION without REINDEX changes only the recorded version (CD03): the warning goes, every wrong result stays. Safe only if the sort did not change, which the version string cannot show.
- The supabase images report the libc they load (Nix-store glibc 2.40, ICU 75.1; base OS Alpine/musl), so "reports bundled glibc, loads the system one" did not hold on the three arm64 images (CD04). Emulated amd64 vs arm64 of one tag: identical versions and sort (CD05).
- A replica on a newer image than its primary warns alone and returns wrong index results when the order changed; REFRESH on the standby fails (25006); repairs on the old-image primary replicate and change nothing on the standby (CD06). Hosted fleet not measured.

## experiments/lock-table - key facts (validated 2026-12-03, local Docker, supabase/postgres 17.6.1.178 / 17.11.0.004 / 15.14.1.178 and postgres:17-alpine; LT01-LT03 run; `sb17-mc90-l64` and LT03 n = 3 identical, the other LT02 configurations one run each; LT04 hosted scaffold not applied)

- 53200 "out of shared memory" carries the hint `max_locks_per_transaction` or `max_pred_locks_per_transaction` (PG 15 unquoted, PG 17 quoted). Both are postmaster-context, 64 by default on the images; as the `postgres` role ALTER SYSTEM gives 42501 and ALTER ROLE/SET give 55P02 (measured for `max_locks_per_transaction`; for the predicate-lock parameter only the postmaster context was read).
- One transaction took 12,016 lock entries at `max_connections` 90 / 64 (docs formula 5,760; MaxBackends form 7,168, recalled), 44,992 at 256, 19,413 at `max_connections` 160; failure N = capacity / entries per table, within 3 tables on the 17.x images and 8 on 15.14 (5.02 entries per table).
- At the Small default (90, 64), plain identity-PK tables in ONE transaction: CREATE 2,401, ownership change 2,401, DROP SCHEMA CASCADE 1,497 (8.02 entries per table; 19.02 for a table with FK, UNIQUE, second index, CHECK, RLS policy, trigger), single-transaction restore 2,350-2,400, pg_dump 11,850-11,900. 17.11 images take 7 entries per CREATE TABLE against 5 on 17.6 and 15.14.
- SERIALIZABLE: reading rows of one table never exhausts the predicate table (promotion to a relation lock after about max_pred_locks_per_transaction/2 tuple locks); one session point-reading one row per table hits 53200 at 3,615 tables for 64; concurrent sessions share the pool; committed serializable transactions keep SIREAD locks while another serializable transaction is open.

## experiments/multixact-slru - key facts (validated 2026-12-03, local Docker, stock and supabase/postgres 17.11 and 15.19, 177 arm-runs, n = 3-10, arms alternating, shared VM load 4.3-39.9; MX05 hosted scaffold not applied)

- One MultiXact per locking transaction, not per statement: FK inserts, FK inserts with a savepoint per insert and SELECT FOR SHARE all gave 1.00 per batch; savepoints add subtransaction-SLRU hits, not MultiXacts (MX00, MX01, MX03).
- Creating MultiXacts alone is cheap (140k-320k/min, 0 member SLRU reads). Updating the FK-locked parent row is what hurts: at 64 clients batch p50 2.6-4x the control, 38k-155k member SLRU reads/s, active backends ~93% on LWLock:BufferContent, SLRU waits 1-24%; at 32 clients no penalty (cliff, not slope) (MX01, MX04, MX06).
- PG17 `multixact_member_buffers` (32) / `multixact_offset_buffers` (16), postmaster context: 16x removed member reads in 15 of 15 runs but cut median latency only 15-20% (p95 still 3x control) (MX02). Side-table update, 16 parent rows or no FK each brought p50 from 24.7 to ~12 ms (MX03).
- pg_stat_slru names: PG17 multixact_member / multixact_offset, PG15 MultiXactMember / MultiXactOffset. The reported 6,400/min production case was not reproduced at that rate (MX01 C).

## experiments/hnsw-plan-shapes - key facts (validated 2026-12-03, local Docker, pgvector 0.8.7 and supabase/postgres 17.12.0.006 with pgvector 0.8.2; 100,000 synthetic vector(384), m 16, ef_construction 64)

- The index is lost when the distance is computed for every row before ORDER BY/LIMIT (MATERIALIZED CTE with the distance in its select list and ORDER BY outside, OFFSET 0 subquery, ORDER BY 1 - distance DESC): seq scan, 16.5-21.9x slower. A MATERIALIZED CTE with ORDER BY/LIMIT inside uses it, so the keyword is not the cause (HP01).
- A tenant filter on a global HNSW index post-filters (4% tenant: 1.5-1.75 of 10 rows, recall 0.13-0.17); `hnsw.iterative_scan` returned 10 rows (recall 0.89-1, ~2x blocks); per-tenant partial indexes work except under generic plans; effective_cache_size 128MB on the supabase image changed two shapes in the swap runs: the generic-plan `LIMIT $2` form (S11) and the t10 B-tree vs HNSW choice (HP01).
- Literal embeddings are one pg_stat_statements entry with `$1` like bound parameters; only ARRAY[...] literals with integer-formatted elements split entries (HP02).
- idx_scan: REINDEX, REINDEX CONCURRENTLY and VACUUM FULL keep it; DROP + CREATE, a single-table counter reset (which also sets pg_stat_database.stats_reset) and crash recovery zero it (HP03). A build that outgrows maintenance_work_mem logs "hnsw graph no longer fits into maintenance_work_mem after N tuples" and ran 4.1-4.2x slower (HP04).

## experiments/lock-queue - key facts (validated 2026-12-03, local Docker: Postgres 17.11, PgBouncer 1.25.2 transaction mode, PostgREST 14.18 through PgBouncer; n = 3)

- `lock_timeout` bounds each statement's wait, not the migration: three ALTERs at T = 2000 ms blocked the first table's readers ~5.1 s; `statement_timeout` is per statement too, including inside one simple-query message. `SET lock_timeout` outlives COMMIT and reaches the next client through transaction-mode PgBouncer; `SET LOCAL` does neither (LQ01, LQ04).
- A waiting ACCESS EXCLUSIVE queues every later reader: 0 answers per second on both paths for the 20 s wait, PgBouncer cl_waiting 10 per role, PostgREST 504 PGRST003 from 11 s; `pgrst_db_pool_waiting` did not show the queue. A 2 s lock_timeout bounded the stall with no errors; recovery within ~1 s of the commit (LQ02).
- No pooler wedge on PgBouncer in 12 results (4 arms x 3 repetitions: 11 pass, 1 fail from a one-second stall caught by the end-of-run check, not retried); abandoned queries pile up as waiting backends and PgBouncer returns cached login errors after the lock; with query_timeout 5 s PostgREST answered 503 PGRST002 for ~12.5 s after it, then healed. Supavisor not measured (LQ03, work-supabase-lab#374).
- A 250 ms lock_timeout retry loop kept readers' longest stall at 222/212/217 ms (PostgREST) against 4963/2480/960 ms for a one-shot migration (LQ04).

## experiments/extension-acl - key facts (validated 2026-12-03, local Docker: supabase/postgres 17.11.0.018 with PostGIS 3.3.7, PostgREST v14.18, pg_graphql 1.6.2; n = 1; no hosted project)

- `create extension postgis schema public` as `postgres` leaves `public.spatial_ref_sys` owned by `supabase_admin` with anon, authenticated and service_role at `arwdDxtm` (granted by `supabase_admin` through its default privileges), RLS off; the Data API opt-in revoke for role `postgres` does not touch them (EA01). anon and authenticated wrote it over PostgREST and pg_graphql, 11 of 11 write requests (EA02).
- As `postgres`: REVOKE succeeds with "no privileges could be revoked" and changes nothing; GRANTED BY, SET ROLE, ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin, RLS, policies, owner change, SET SCHEMA are refused. A blocking trigger closes both paths; DROP EXTENSION works (EA03).
- Drop and re-create in `extensions`: anon gets no grant, but geometry columns of user tables and user rows in spatial_ref_sys are lost. The docs' support-route relocation block was NOT run as the docs write it (corrected 2026-12-11): the docs source says `UPDATE TO "<POSTGIS_VERSION>next"` (supabase/supabase `postgis.mdx` line 541, blob 534c93f at commit 396358c) and the docs.erfi.io mirror drops the placeholder, so EA04b ran the literal `alter extension postgis update to "next"` (22023, no update path from 3.3.7 to "next"; rolled back), which tests a statement the docs do not contain. Whether the real block works is untested. The block without that step, run as `supabase_admin`, keeps data and keeps anon `arwdDxtm`: pg_graphql writes work, REST does not expose the schema; that state comes from a modified block, so the `postgis_full_version()` failure may not appear after the real block (EA04b).
- 9 extension-owned tables with RLS off grant anon INSERT/UPDATE/DELETE across the image's extensions (7 in public: postgis, address_standardizer_data_us, pg_partman, wrappers - reachable and writable; 2 in net, not exposed: PostgREST 406 PGRST106, no write probed) (EA05). The vendored splinter names the table while it is in public and nothing once it is in extensions, so security-lockdown S22d's "does not lint extension-owned objects" likely reads "outside public" (EA07; a likely reading, not separated).

## experiments/rpc-serialization-retry - key facts (validated 2026-12-03, local Docker, supabase/postgres 17.11.0.004 + postgrest/postgrest 12.2.12, 13.0.8, 14.18, 16.0, 16.6, pinned by digest; n = 3 per arm except the 120 s counter reads and the loop-ending arms, one run per version; a managed project and its gateway not run)

- A function that raises SQLSTATE 40001 loops behind PostgREST 12.2.12, 13.0.8 and 14.18 and does not from 16.0 (RS01, RS04). The client got no answer in 5 s (9 of 9) and the attempt counter (a sequence, not rolled back) was still rising 120 s after the client left (593988 / 417810 / 867021 at 120 s on 12.2.12 / 13.0.8 / 14.18). 16.0 and 16.6 answer HTTP 500 code `40001` after one attempt. The binaries carry hasql-transaction 1.0.1.4 (unbounded retry of `40001` only) up to 14.18 and 1.2.1 (`transactionNoRetry`) from 16.0 (PostgREST pull request 4222, v16.0 release notes 2026-08-07). Whether the managed platform runs a build with the retry is not known; the lab last recorded 14.18 (2026-11-10, logs-volume LV04).
- What ends a loop: terminating the Postgres backend or stopping PostgREST; not the client leaving (also a raw TCP close), not the `anon` 3 s statement_timeout. With a pool of 2, two loops whose clients had left made an unrelated request answer `504 PGRST003` after 3 s (9 of 9). Raising any other SQLSTATE answers once (`P0001` 400, `PT402` 402, `23505` 409, a catch re-raised as `PT409` 409); `40P01` raised by a function is not retried by these versions.
- Genuine serialization conflicts (SERIALIZABLE write skew, REPEATABLE READ concurrent update) are retried and both requests answer 200 on 12.2.12 to 14.18; from 16.0 the loser is HTTP 500 code `40001` (RS04).
- Log cost (RS02, image as shipped): 957 bytes per failed attempt (ERROR, CONTEXT and STATEMENT records), 2.1 to 3.1 MB per second on the rig host; no STATEMENT record 216 bytes/attempt, `log_statement=all` 2866.5, `ALTER ROLE authenticator SET log_min_messages='fatal'` as `postgres` 0 (local). Per-hour figures are computed, not a measured volume fill.
- pg_multixact (RS03, 14.18): a lone looping caller with `FOR SHARE` on 10 rows created 0 MultiXactIds; with another transaction holding `FOR SHARE` or `FOR KEY SHARE` on the same rows every attempt created exactly 1 (7139 to 7733 per second here); two overlapping loops 0.046 per attempt. The freeze limit being reached was not run.

## experiments/replica-parity and pitr-after-restore - key facts (validated 2026-12-04, one run per module, n = 1; Team-plan org via PVLAB_ORG_PRO, ap-southeast-1; RPA01-RPA03 Small primary + same-region replica, PAR01 default compute size; RPA04 and PAR02 not run)

Four parallel runs, each its own throwaway project, all deleted in teardown. RUNLOGs; experiments/replica-parity/out/2026-12-04/ and experiments/pitr-after-restore/out/2026-12-04/. Prior results that already answer parts: RR08 (max_standby_streaming_delay and hot_standby_feedback overrides on both nodes by the first read, 10 s after the PUT, 6 of 6), RR08l-n (feedback on), RR09/RR10 (replica ENOSPC after a large write), RP02/RP08 (second restore), RP10c (a write after the first target is gone). The OpenAPI document read 2026-12-03 lists no route that promotes a replica (work-supabase-lab#372), so RPA04 has not run.

- RPA01: all seven named parameters (`effective_cache_size`, `work_mem`, `random_page_cost`, `shared_buffers`, `maintenance_work_mem`, `max_connections`, `max_worker_processes`) read the same value from the same generated file on the primary and on a replica created 182 s earlier; 8 of 482 `pg_settings` differ, all node-specific. One `PUT config/database/postgres` (`work_mem`, `effective_cache_size`, `maintenance_work_mem`) was on both nodes by the first read, 10 s later, with no restart; `random_page_cost` answered 400 `Unrecognized key`. The reported "replica on defaults" was not reproduced (one project, no resize with the replica attached). The artifact strings for `effective_cache_size` and `shared_buffers` print the setting and the 8kB unit with no separator: `1966088kB` is 196608 x 8kB for `effective_cache_size` (the run's PUT match test supports that split); the `shared_buffers` split is inferred by analogy and untested.
- RPA02: primary `config/disk` `size_gb` 2, `/data` 1.93 GiB; replica `/data` 7.84 GiB (replica over primary 4.05); `config/disk` for the replica identifier 400, replica not listed in `GET /projects`. Docs figure 1.25x the primary's disk; this run read filesystems, never the replica's provisioned size, and does not reconcile them. After `POST config/disk` to 24 GB the replica that stayed attached through the grow read 32.45 GiB (primary 23.59) at the follow watch's first sample, about 303 s after the POST; it was not sampled earlier, so its growth time is bounded, not measured. The replica created after the grow (RPA02f) read 7.84 GiB (replica `/data` over primary `/data` 0.33). A 4,200,000-row, 4.09 GiB load took the RPA02f replica's available space from 7.61 GiB to 0 by the 185 s sample; its row count was unreadable (connect timeout), `pg_stat_replication` on the primary returned no rows after the series, and one `No space left on device` line came back from the log query keyed on the primary's ref (the replica identifier's was rejected, 400). The last sample (741 s) read 27.12 GiB available on the primary host and 40.28 GiB on the replica host, more than the `/data` sizes read earlier for the primary and, if it is the same host, the replica; sizes and cause not read.
- RPA03 (time origins: "txn ended after" runs from the transaction's own start, 10 s into the arm; stall episodes and the lock note are seconds into the arm): with feedback off (A) the replica transaction was cancelled 40001 31.2 s after its start (41.2 s into the arm), at the end of a 29.6 s stall that began 12.3 s into the arm, before the writer's first VACUUM, so it is not directly comparable with RR01's 30 to 32 s after UPDATE+VACUUM. With feedback on, a 0.2 s ACCESS EXCLUSIVE lock on the primary cancelled it with 40001 45.1 s after its start (55.1 s into the arm) in L (delay 30 s) and 25.2 s after its start (35.2 s into the arm) in L10 (delay 10 s); stalls 28.5 s and 8.1 s, the last stale read 0 s and 0.5 s before the cancel. Li (idle in transaction, delay 30 s): stall 28.5 s ending 55.1 s into the arm as in L; the client found the connection closed 120.3 s after its start with no SQLSTATE; that the standby terminated the session near 55 s is an inference. Arm B (feedback on, UPDATE writer + VACUUM) measured nothing: its settings check never matched the replica in 6 minutes, its replica read errors are swallowed so an unreachable replica and an unapplied setting are not separated (slow or failed propagation is not excluded), and arm L's identical PUT matched both nodes at its first read; so "feedback on plus a long query against VACUUM stalls replay" has no measurement here. The 0.1 s first episode in L and L10 (max age 375468 and 11640 ms) is, on the module schedule (about 370 s and 11 s against 375.5 s and 11.6 s read), the last heartbeat of the last arm that ran before it (A, Li), not a stall.
- PAR01 (three restores on one project, order first, gap, pre): all three `restore-pitr` calls answered 201 on the first attempt, each target inside the window the module read before the call (the platform quotes no window in a success). The gap target, a time between p3 and p4 (both written before restore #1), was accepted and restored p1 and p2 only, the first restore's state; p3 did not come back. `pre` kept p1. The window's lower bound read 1796363242 across all three restores and 0 physical backups were listed throughout; timelines 2, 3, 4. The log line for the gap restore reads `starting point-in-time recovery to WAL location (LSN)`; that the platform's target is an LSN and not a time is an inference (the read after restore #1 had no such line, and the log read filters eight message patterns); marker LSNs were not recorded. That the platform resolves the time along the post-restore timeline is an inference; the separating probes (marker LSNs, arm `post`, the restore's recovery configuration, order `pre,gap`) were not run.
- Not run: RPA04, PAR02, RPA03 arm T, RPA01 `restart`, RPA02 phase `late`, PAR01 arm `post` and the order control; a compute resize with a replica attached.

## Loop battery results, 2026-08-17/18

Moved from the dotfiles `self-correcting-loop` skill (2026-12-03, dotfiles#780): the skill keeps the generic rule, the evidence lives here.

Local-rung battery over 6 probe modules: X03 (one API claim, ~150 lines, live pair up) one-shotted probe-green in iteration 1; M01, M02, L01 (4+ result rows, two systems, ~400 lines) thrashed (mid-write regressions, malformed peg-gemma4 output, markdown bold leaked into a filename, confessional comments, a fabricated "project host unreachable" excuse). Two of six drafts smuggled secrets into serialized results (rotated tokens in raw 200 bodies); the frontier judge caught both. Check a new module's id against `pvlab --list` before writing the manifest (P01 and I04 hit id collisions, so the expect-fail `registered` sensor passed at baseline and refused the run); two sessions found pre-existing typecheck breakage in sibling experiments that blocked baseline. bg_task tmux sessions do not inherit the caller's env (wrap in `bash -lc`).

## experiments/org-transfer - key facts (validated 2026-12-10, one run per arm; Team and Pro lab orgs, v2 `POST /v2/projects/{ref}/transfers`; OT03 and OT04 on a Vercel Hobby team with a Free Marketplace org; details RUNLOG.md and RUNLOG-OT04.md)

- A paid-to-paid transfer of a Small project carrying pitr_7, a same-region
  replica, two git-less preview branches and 4000 provisioned IOPS (OT01 run
  3): HTTP 200 in about 2.5 s each way, no failed sample on primary REST,
  primary pooler writes, replica pooler reads or branch auth health, and no
  restart; only the org changed in a fingerprint of keys, pooler entries,
  add-ons, disk, replica and branch identities.
- `GET /v1/projects/{branch-ref}` answers 404 for a preview branch; read
  branches on `/v1/branches/{ref}` (no org field) and the parent's list.
- A GitHub connection makes the v2 preview invalid
  (`ERR_ACTIVE_GITHUB_CONNECTION_ON_SOURCE_PROJECT`); disabling the
  integration keeps the PR's preview branch, it moves with the project, and
  after reconnecting in the target org the next push runs on that branch
  (OT02). A Developer cannot add a GitHub connection.
- Out of a Vercel-managed org (OT03): the transfer removed the project's
  Vercel OIDC trust (Custom OIDC third-party auth entry) and left the Vercel
  project's env vars untouched; deleting the Vercel resource, which removing
  the Marketplace integration requires, wiped every Supabase env var from
  the Vercel project in every environment; after that removal, Link
  Existing connected the target org and synced Production only, with secrets
  as Vercel `Secret` vars. Whether Link Existing can reach the target org
  while the Marketplace integration is still installed was "not
  established" in OT03 (two attempts landed on the Vercel-managed org, the
  org picker most likely left on its default); OT04 below answers it for a
  Free source and a Team target.
- Lab credentials and Vercel setup (2026-12-10, OT03): the lab PAT
  (`SUPABASE_MGMT_PAT`) lists only the four ErfiCorp orgs and answered 403
  ("does not have the necessary privileges") on a Vercel-managed org and on
  an org the same person created in the dashboard, while that person's
  dashboard session saw all of them; most likely the PAT is scoped to the
  four orgs (not checked). Projects in any other org are read in the
  dashboard or with a separate token. Vercel CLI 65.11:
  `vercel integration accept-terms supabase` refuses a non-interactive shell
  (run it in a real terminal); `vercel integration remove` refuses until
  `vercel integration resource delete <name> --disconnect-all` ran;
  `vercel project delete <name> --confirm-name <name>` (agents cannot use
  `--yes`); `vercel api '<path>'` calls the REST API with the CLI login. The
  "Install Vercel integration" button on a Supabase org opens the
  Marketplace listing, whose dialog defaults to "Create New Supabase
  Account"; a reconnect needs "Link Existing Supabase Account", then the
  right org in Supabase's org picker (it defaulted to another org).
- Vercel Marketplace move, OT04 (2026-12-10; n=1 per row; Free Vercel-managed
  source, Vercel Hobby team, lab Team org as target; CLI deploys; plan
  OT04-plan.md, details RUNLOG-OT04.md; nothing measured on a paid source):
  - The transfer left all 18 Supabase/Postgres env vars on the Vercel project
    unchanged in Production, Preview and Development for at least 6.7 min; the
    resource showed `Uninstalled` but stayed listed.
  - Link Existing attaches the target org while the Marketplace installation is
    still installed when the target is picked in the org picker (an attach
    without picking was not tried; the picker defaults to the Vercel-managed org). It creates a second Vercel
    configuration beside the Marketplace installation. This supersedes OT03's
    "not established" item.
  - Resync on the new connection returned 500 while the Marketplace vars
    existed (nothing written) and 201 after the Marketplace uninstall, writing
    18 vars to Production only: 7 `sensitive` (shown as Secret), 11
    `encrypted`; the connect screen had said 13 would sync. The 500's cause
    was not read (a name collision is consistent with it, not proven).
  - Dashboard uninstall: Vercel > Integrations > Supabase > Manage > Settings
    tab (hidden at an 844 px viewport) > "Delete Supabase"; confirm by typing
    the integration slug and the team slug plus a checkbox. The dialog says the
    database will be deleted; the transferred project stayed `ACTIVE_HEALTHY`
    in the target org. All 18 vars were gone from all three environments
    between two watcher samples about 10 s apart; a deployment built earlier
    kept its vars and kept serving (auth_health 200) with the project env
    empty.
  - In the gap, a new `vercel deploy --prod` and a `vercel promote` of a
    preview both built with no Supabase vars (promote rebuilds, it did not
    reuse the preview). `vercel rollback` to the earlier deployment worked in
    3 s and left `autoAssignCustomDomains` false; later production deploys
    (including one built with the resynced vars) were then not assigned the
    production domain. Re-enabling it was not tried.
  - Run 2 (paid source) did not run: `vercel integration add supabase
    --billing-plan team` returns a checkout URL instead of installing; the
    checkout listed Team at $599/month plus Micro compute $10/month minus $10
    compute credits (Micro is the smallest size on Team) and then required a
    payment method on the Vercel team, which the Hobby lab team lacks.
    Marketplace terms had to be accepted again after the earlier installation
    was deleted. Paid-source transfer and the downgrade stay untested.
  - Removing the Link Existing installation (Settings > "Remove Supabase")
    deleted the 18 vars its Resync had written, within one watcher interval.
  - Not covered: a paid Vercel-managed source and the downgrade of the
    source org (R6, not run), an Enterprise target (Team stands in), a Vercel
    Pro or Enterprise team, GitHub-built deployments, more than one project.

## experiments/dr-reverify - key facts (2026-12-10, Team org, Micro, us-west-2; n=1 per row)

- `instances.high_availability` entitlement reads `hasAccess` false on Free, Pro and Team (config value 1000 projects). `POST /v1/projects` with `high_availability:true` on Team in us-west-2 returned 400 "Invalid region: us-west-2" and created nothing. Supabase Multigres is a private alpha (docs + blog 2026-10-29): East US only, no SLA, no PITR, no Realtime. Upstream multigres has one release, v0.1.0 (2026-05-30).
- Restore to a new project: docs say the data stays in the source region; the start route takes no region. With a standard PAT it answers 401 `Unsupported access token`; `POST /v0/database/{ref}/clone` with an experimental PAT works (r2np-workarounds run 3, 2026-12-16). v2 has read-only `database/clone/cloneable-backups` and `database/clone/status`.
- PITR in place, Micro, 294 MB: restore call 201 in 2.2 s; pooler and Data API down 18 s (20.2 s to 38.3 s); `ACTIVE_HEALTHY` at 73.6 s; checksum matched, the post-target marker gone. `pitr_7` listed at $100/month.
- Cross-region logical copy us-west-2 -> us-east-1 from a Singapore client: dump 33-43 s, restore 333 s (RTT-bound, about 0.85 MB/s).
- `backups/restore` and `restore-point` still 400 "unavailable" on Team; `backup.schedule` 402 Enterprise-only. The available-regions API carries a `status: capacity|other` field, null for every region on 2026-12-10; no capacity entitlement or add-on exists.

## realtime-ceilings (2026-12-10; experiment kept local, not in this repo) - key facts (2026-12-10, Team org, 2XL, us-west-2, Singapore client)

- Realtime limits are per-org entitlements (`GET /v1/organizations/{slug}/entitlements`, keys `realtime.*`). Pro and Team: 10000 connections / 2500 events/s / 2500 joins/s / 100 channels per client / 1,000,000 bytes/s / 1000 presence/s / 3000 KB payload. The docs limits page now reads 10,000 / 2,500 for Pro (it read 500 / 500 in October).
- `PATCH /v1/projects/{ref}/config/realtime`: below-plan values apply; above-plan values return 204 and read back clamped to the plan; payload above 3000 KB returns 402. The API cannot raise a limit on Team.
- Client-sent Broadcast at 1000+ msg/s on 2 sockets: channels closed with "Too many broadcasts queued on this socket" (a per-socket guard, not the tenant cap).
- Joins: 5,000 private joins sent in about 50 ms gave about 2,400 joined and `JoinsRateLimitReached` for the rest (run 1). Paced (run 2): 3,000 sockets, 18,000 joins at 2,000/s all ready; at 3,000/s 1,043 and at 4,000/s 2,031 unanswered after 25 s, no `JoinsRateLimitReached` text. RT05's "5000 of 5000" came from a slower burst.

## experiments/vercel-network-path - key facts (2026-12-10, Team org, Micro, us-west-2; Vercel Hobby, functions in pdx1 and iad1)

- Vercel `pdx1` is AWS us-west-2 (Vercel regions doc). Vercel functions have no IPv6, so the IPv6-only direct host is unreachable; only the IPv4 shared pooler and the Data API are.
- Supabase sees the function's own egress IP: `cf_connecting_ip` in `edge_logs` (Data API, Cloudflare-fronted host) and `peer_ip` (rows with `local=false`) in `supavisor_logs`. Postgres `inet_client_addr()` shows only the Supavisor node. Function egress IPs are AWS ip-ranges EC2 addresses in the function's region (11 distinct per region) and change between deployments. Pooler host A records are us-west-2 EC2.
- Latency, function-side, n=200, verified TLS (Supabase Root 2021 CA pinned; the pooler sends the full chain): new pooler connection p50 about 19 ms from pdx1 and about 376 ms from iad1 (5432 and 6543 alike); warm pooler read 2.4 ms pdx1 vs 66 ms iad1; warm Data API read 26 ms pdx1 vs 95 ms iad1. Unverified TLS gave the same numbers.
- Docs only: Vercel PrivateLink supports interface endpoints only, Supabase PrivateLink is a VPC Lattice resource endpoint, so they do not attach; Supabase egress docs say nothing about PrivateLink. Management API logs: `logs.all` is removed, use `from logs where source='edge_logs'`.

## 2026-12-10 re-checks - key facts (Team org, us-west-2, n=1 each; details in the RUNLOGs named)

- IPv4 add-on from Vercel pdx1 (experiments/vercel-network-path RUNLOG "IPv4 add-on arm"): with the add-on on, the direct host got an A record within 24 s of the PATCH and a pdx1 function connected direct on 5432 at p50 about 17.5 ms and to the dedicated pooler on 6543 at about 12-13 ms (n=50 per pass, verified TLS); removing it made the direct host unreachable from pdx1 again (AAAA only). Listed at $4/month. MS02 earlier saw over 10 minutes with no record after enabling, so allow for both.
- Cross-region standby (experiments/standby-reverify): logical replication us-west-2 -> us-east-1 on Micro, 2,000 rows over 60 s, all arrived, lag p50 34.4 ms, p95 38.2 ms, max 76.2 ms. The subscription works over the direct host and never starts through the session pooler. Storage files do not reach the standby; sequences are not replicated (duplicate key until setval). Switch: standby writable about 1.8 s after writes stopped; with the primary unreachable (simulated by pointing the CONNECTION at a non-existent host), DISABLE, set slot_name = NONE, then DROP the subscription.
- PrivateLink in us-west-2 and sync toggles (experiments/org-transfer RUNLOG-OT04 "OT05 checks"): in an org with `security.private_link` true, a us-west-2 project offers AWS PrivateLink and a connection request reached WAITING with us-west-2 ARNs (AWS-side accept not run). Link Existing connection: Preview and Development toggles are off by default; switching them on wrote nothing until Resync, which then wrote all 18 vars to all three environments. Deleting the connection removed its synced vars within seconds although the dialog says they stay (one reading).

## experiments/sso-authentik - key facts (2026-12-21; self-hosted fixture Auth v2.196.0 Runs 1-5, hosted Team org Micro ap-southeast-1 Auth v2.200.0 Run 6; authentik 2026.11.1 as the IdP; n=1 per cell)

- Same IdP, users and steps on hosted and self-hosted gave the same behaviour
  on every row (RUNLOG Run 6 matrix): SAML and custom OIDC sign-in, mapped
  attributes in `user_metadata.custom_claims` (SAML mapping `default` fills a
  missing attribute; OIDC sends null), RLS outcomes per department.
- Every SP-initiated AuthnRequest is HTTP-Redirect signed with rsa-sha1 (fixed
  in crewjam/saml `DefaultServiceProvider`, no setting), while SP metadata omits
  `AuthnRequestsSigned`. authentik verifies it only with `verification_kp` set,
  and then after the password step.
- Forgeable claim: the user can `PUT /auth/v1/user` its own
  `custom_claims.department`; the refreshed JWT carries it, so an RLS policy on
  `auth.jwt()->'user_metadata'->'custom_claims'` returns the forged rows until
  the next IdP sign-in. A `security definer` function reading
  `auth.identities.identity_data` keeps the IdP value (both platforms, both
  protocols).
- Refresh never re-reads the IdP: a department change or an IdP deactivation
  reaches Supabase only at the next IdP sign-in. A Supabase ban or delete fails
  the next refresh, but the access token issued before it still answered 200 at REST
  right after (not read near `exp`; 3600 s on both setups); a delete alone lets the next IdP sign-in
  re-create the user.
- Hosted-only differences: SAML is enabled by `PATCH config/auth
  {saml_enabled}` (live in 6 s) and providers registered through the Mgmt API;
  custom OIDC only through `/auth/v1/admin/custom-providers` (no v1/v2 route);
  `custom_oauth_max_providers` read 3 on create and 32767 after the first
  `PATCH config/auth` on Team too (AU05 saw this on Pro), with
  `custom_oauth_enabled` false and custom providers working anyway;
  `rate_limit_email_sent` 2; `audit_log_disable_postgres` true, so
  `auth.audit_log_entries` stays empty.
- Hosted Run 7 (#436): IdP-initiated SAML signs in and lands on `site_url`;
  the IdP's group binding refuses a user outside it before any Response. An
  email change at the IdP keeps the same Supabase user (persistent NameID):
  `identity_data.email` follows, `auth.users.email` and the session `email` do
  not. Response-only, assertion-only or both signed are accepted, rsa-sha1 to
  rsa-sha512 and SHA-1 digests included; unsigned is refused (HTTP description
  generic, Auth log line "signature element not present"). SG4 holds with the
  hosted SP key (per project, not-after 2170). `dedicated_scope: true` moves
  entity ID and ACS to `/auth/v1/sso/<provider-id>/saml/...`, same cert; the
  shared ACS refuses that provider's Responses. One email signing in through
  N SSO providers gives N users. Rate limits exercised from one IP in a
  clean window: `POST /auth/v1/sso` 30 then 429 `over_request_rate_limit`,
  the ACS 20 then 429 (failed assertions count); neither is in
  `GET config/auth`; refill window not measured.
- Org dashboard SSO (Run 8, Team org): one platform SP for every org
  (`https://alt.supabase.io/auth/v1/sso/saml/{metadata,acs}`), never shown in
  the form; no domain verification; auto-join membership is created at the
  user's first platform profile creation, not at the SAML sign-in, and a
  later sign-in did not reset a changed role; SP-initiated needs the
  dashboard's hCaptcha. Audit log records SSO create/update/delete and role
  changes with empty metadata (no values) and nothing for auto-join, SSO
  sign-ins or the member removals. Deleting the provider removed every
  `is_sso_user` member, including one from another SSO provider. v2 member
  role and invitation routes are Enterprise-only (402) on Team.
- Harness: `lib/hosted.ts up|sigalg|facts|idp|admin|cap|variant|erin|verify|scoped|ratelimit|logs|down` (needs
  `SUPABASE_ACCESS_TOKEN`, `PVLAB_ORG_TEAM`, `AUTHENTIK_URL`,
  `AUTHENTIK_TOKEN`, the fixture OIDC client env, `HOSTED_STATE` outside the
  repo); `lib/signin.ts` drives one sign-in plus REST, forge, hook and refresh.
  `lib/merge.ts run|hook` drives Run 9 (needs `PUB` and `PWFILE` as well).
- Run 9 (2026-12-30, hosted Team, Auth v2.201.0): folding an SSO user into an
  older password user with SQL. Moving the `sso:<id>` identity row's
  `user_id` is enough: the next SAML sign-in opens the older user (identity
  found by provider and NameID, then `FindUserByID`). Setting `is_sso_user =
  true` on it hides it from every email lookup: password grant
  `invalid_credentials`, `PUT /user` password `user_sso_managed`, and a magic
  link for the same email created a NEW password user (the duplicate again).
  A Before User Created hook refusing non-`sso:` sign-ups on a domain in
  `auth.sso_domains` blocked magic link, OTP and `/signup` and still admitted
  first-time SSO users. Leaving the flag false and the email identity in place
  gives one user with SAML plus password and magic link. Deleting sessions
  kills refresh and Auth `/user` (403 `session_not_found`); issued access
  tokens still pass REST as the old id until `exp`. Management API SQL runs as
  `postgres`, which holds full DML on `auth.users`, `identities`, `sessions`,
  `refresh_tokens`.

## experiments/pooler-login-burst - key facts (2026-12-29, Team org, 4XL, ap-southeast-1, image 17.12.0.012, PgBouncer 1.26.2; macOS load generator in Singapore; full run 1 cut off at S28, control run complete)

- **New TLS logins stall held dedicated-pooler connections; logins without TLS
  did not** (full run 1): about 180 new TLS logins/s raised `SELECT 1` on held
  6543 connections from about 9 ms to 51-57 ms p50 and 144-162 ms p99 (S04,
  S23), direct 5432 from the same host near baseline (p50 11 ms), Postgres CPU under 7 %. Plaintext
  at 189-243 logins/s (SCRAM + `auth_query` on every login) flat; TLS
  handshake with no auth (S17) about 30 ms p50, 121 ms p99. Control run on a
  second project (2026-12-29 05:53) repeated it: tls 200 n=4 (p50 47-57 ms),
  plaintext flat n=2, tlsonly about 185/s n=2 (p50 24-30 ms). At 400+
  attempted TLS connections/s (achieved 110-130/s with auth, 215-256/s
  handshake only; both runs) held connections got a 1-2 s tail (p99
  1.08-2.25 s, max 3.9 s) with p50 mostly flat; plaintext at the same local connect-failure count stayed
  flat; cause not established (work-supabase-lab#452).
- **"Client waiting" can be logins waiting for the password lookup**: at 400
  and 800 attempted logins/s the `auth_query` pool (user `pgbouncer`,
  database `postgres`, pool size 32) reached 999 waiting vs 121 in the
  application pool; the `user` label separates them.
- **Metrics API `pgbouncer_*` and per-core CPU values refresh every 60-63.5 s**
  (3 s scrapes, 41 changes); no finer resolution from that endpoint.
- The dedicated pooler image ships one PgBouncer process (`;so_reuseport = 0`
  commented in `pgbouncer.ini.j2`, one `pgbouncer.service`); the version
  comes from `nix/pgbouncer.nix`, not `ansible/vars.yml`, on 17.12 images.
- Vantage limit: this Mac fails connects locally above about 180 (TLS) to 240
  (plaintext) per second (`Unknown system error -65534`, `ENETUNREACH`); higher
  steps are not pooler limits. Rates near 400/s need an in-region Linux load
  generator.
- **Round 2 (2026-12-29 10:44-10:58, work-supabase-lab#455)**: a cold
  dedicated pool grows in a straight line, about 10 ms per new server
  connection (1 to 32 in 323-335 ms, three bursts; about 15 ms on Small by
  the same measure, one try), and stops at `pool_size` 32 on 4XL. With 260
  clients each holding a connection for 200 ms, cold cost about 60 ms at p50
  and 200 ms at p95 over warm (first 26 arrivals 132-218 ms vs 12.5-19.1 ms);
  the rest of the 1.6 s max is the pool cap, so a pre-grown pool
  (`min_pool_size`) removes only the growth part. The
  `GET /config/database/pgbouncer` response for the lab projects omitted
  `default_pool_size`. Postgres restarted once 5 s after a 4XL reported
  healthy (before any burst), cause not established. Shared pooler (transaction, 6543)
  logins at 100-150/s: 40-49 ms p50, p99 under 60 ms, vs 117-140 ms p50 and
  250-275 ms p99 on the dedicated pooler, held-connection round trips within
  2-3 ms of each other; the dedicated probe p50 rose with login rate (12.8,
  17.2, 29.8 ms) while shared stayed flat. Why the shared pooler logs in faster
  is not measured.

## experiments/private-load-vercel-app - key facts (2026-12-30, Team org, two Micro projects, ap-southeast-1, Postgres 17.12; Vercel Hobby, Node.js functions in sin1; details RUNLOG.md)

- **Empty allow lists close the shared pooler, not the HTTPS APIs** (A2): REST,
  Auth and Storage stayed at 200 from a Vercel function and from a laptop while
  6543 and 5432 refused both with `EADDRNOTALLOWED`. Direct 5432 not exercised
  (no IPv6 locally); medium-serverless MS03 saw it time out under a restriction.
- **Allow-listing one Vercel egress address fails under concurrency** (A3): 25
  concurrent calls came from 20 and then 23 addresses, 0 and 1 connected; a
  redeploy changed the address. Static IPs and Secure Compute not run.
- **Behind a server-side app Supabase sees the app's address** (A5), so
  office-IP rules belong on the app's front door. The project host asks for no
  client certificate on TLS 1.2 or 1.3 (A4).
- **Rejected with no recorded statement**: no key, malformed key, expired or
  garbage token, unknown table (B2, n=50 each). A valid publishable key with no
  user token returned `[]` and still cost two statements per request.
- **An external issuer can send `role: service_role` and bypass RLS** (B7c,
  n=2, 5 of 5 rows). A policy that omits an `iss` check accepts any `iss`
  signed by the registered key (B7b).
- **`set_config('request.jwt.claims', ..., false)` over the transaction pooler
  leaked rows into 25 of 200 later transactions** (20 concurrent clients, 2
  tainted backends); transaction-local claims leaked 0 of 200 (B5).
- **A vanity subdomain does not hide the ref**: token `iss`, OpenAPI `host`,
  `sb-project-ref` header, legacy anon key (B6).
- **Key removal is not instant**: deleted publishable key last accepted at 6.9 s
  REST, 10.0 s Auth, 11.0 s Storage; disabled legacy keys at 49.8, 59.1 and
  58.0 s (B4, n=1).
- **Vercel's firewall held an IP list and a 20-per-minute limit on Hobby** (A6):
  an unlisted address got 403 one second after publishing (one of the next six
  requests still passed), requests 21-26 of 26 were refused, and a forged
  `x-forwarded-for` did not help. Publishing needs a person's approval in the
  CLI. PrivateLink was not re-run.
