# RUNLOG - vault-root-key

Two projects, no AWS. Answers the one item in the migration guides that has
no recovery path if it is wrong: does a Vault secret survive being carried to
a different project, and is the published rescue for its encryption root key
real?

The guide currently tells a reader that the root key can be retrieved from
`GET /v1/projects/{ref}/pgsodium`, applied to the target project, and that the
window closes permanently when the source is deleted. None of those three has
ever been called in a lab, and the middle one - the recovery step - is stated
without an endpoint or a method at all.

## What is being separated

The interesting design point is that the NEGATIVE test comes first and is the
one that makes everything else interpretable.

| id | state | expectation |
|---|---|---|
| V01 | both projects fresh | `/pgsodium` returns a root key, and the two projects' keys differ |
| V02 | ciphertext copied, key NOT carried | decrypt is refused |
| V03 | root key applied to the target | the same ciphertext now decrypts |
| V04 | source project destroyed | the key is no longer retrievable |

Run V03 first and there is no way to distinguish "the key mattered" from "the
ciphertext was portable all along". The planner sorts by id inside the
destructive tier, so V02 always precedes V03; that ordering is a property of
the harness, not of the Makefile, and should not be worked around.

If V02 PASSES in the sense of decrypting without the key, the guide's most
urgent warning is wrong and V03 is moot. That outcome is recorded as a `fail`
of the claim, not treated as an error to retry away.

## V03 probes rather than asserts

The guide's recovery step is "apply that value to the target project's
pgsodium config" - no verb, no path, no footnote. Calling one guessed endpoint
and reporting 404 would produce a confident wrong conclusion ("there is no way
to do this") when the truth might be a different verb or field name. So V03
tries PUT, PATCH and POST against `/projects/{ref}/pgsodium` and records every
status. Either outcome is publishable:

- one is accepted -> the guide can finally name a method
- all refuse -> the published rescue path has no `/v1` surface, and the guide
  should say so rather than implying a one-liner exists

Acceptance is checked against effect, not status code. A 2xx that changes
nothing is a real failure mode on this platform - `custom_jwks` in
cross-project-auth returns 201, echoes the key material back intact, and never
resolves - so V03b re-runs the decrypt instead of trusting the write.

## V04 is a separate pass, deliberately

It needs the source project to NOT exist. The deletion goes through
`tofu -target` (`make probe-deleted-source`), not a DELETE call, so state stays
truthful and a later `make destroy` is still a clean no-drift run. The dead ref
is captured BEFORE the destroy and passed as `PVLAB_DEAD_REF`: afterwards
`tofu output -raw source_ref` is empty, and probing an empty ref would return a
cheerful 404 that means nothing.

## Secret hygiene

The root key value never enters a measurement, a detail string, or the
evidence blob - only its length, character class, and a hash. `evidence/` is
gitignored, but a live encryption root key is not something to put in a file
that is one `git add -f` away from a public repo. V01 compares the two
projects by digest, which answers "same key?" without either run holding the
plaintext.

## Runs

### 2026-12-14 - first runs, Pro org, ap-southeast-2, two Micro projects

Runs `run-2026-12-14T00-53-09-159Z` and `run-2026-12-14T00-54-34-900Z`
(evidence/ gitignored), then a manual dump-and-restore arm. Client pg_dump/psql
19.0 from an IPv4-only Mac. Projects destroyed after.

- **V01 pass (run 1)**: `GET /v1/projects/{ref}/pgsodium` answered 200 with one
  field, `root_key`, 64 hex characters; the two fresh projects' keys differed
  (digests `8a5d...` and `3919...`).
- **V02 and V03 threw in run 1 (`getaddrinfo ENOTFOUND`)**: the tests used
  `db.<ref>.supabase.co`, which has no IPv4 address. Fixed to the session pooler,
  host read from `GET /config/database/pooler` (the two projects got different
  hosts, `aws-0-` and `aws-1-`, so a guessed prefix would have failed one).
- **V03's PUT took effect even though the test threw**: V03 sends its candidate
  writes BEFORE it opens the DB connection, so in run 1 the `PUT /pgsodium
  {root_key}` reached the target and the throw came after. Run 2's V01 read the
  target's key as the source's digest (`8a5d...`), and run 2's V03, re-applying,
  hit `the database system is shutting down`: applying a root key restarts
  Postgres. `PUT /v1/projects/{ref}/pgsodium` is in the published API spec
  ("Updating the root_key can cause all data encrypted with the older key to
  become inaccessible"). The per-candidate statuses were lost with the throw, so
  which of PUT/PATCH/POST answered 2xx is read from the spec plus the digest
  change, not recorded.
- **V02's design cannot run as `postgres`**: `postgres` holds SELECT, DELETE,
  TRUNCATE, REFERENCES on `vault.secrets` but not INSERT (`has_table_privilege`
  and `information_schema.role_table_grants`, supabase_vault 0.3.2), so run 2
  threw `permission denied for table secrets` at the copy, before any decrypt.
  The "decrypt is refused without the key" control is still unmeasured; it needs
  a role that can write `vault.secrets`, which a customer does not have.
- **Manual arm: a plain `pg_dump` restored into a new project as `postgres`**.
  Source seeded with a Vault secret, a pgcrypto-encrypted row keyed by that
  secret, and a one-minute pg_cron job. `pg_dump --no-owner --no-privileges`
  exited 0 and contained `COPY vault.secrets`, `COPY cron.job` (the job with
  `active = t`), `COPY cron.job_run_details` and the encrypted row: both
  extensions register those tables as extension config (`extconfig`:
  supabase_vault `{vault.secrets}`, pg_cron `{cron.job, cron.jobid_seq,
  cron.job_run_details, cron.runid_seq}`). Restoring the whole file with psql
  into the target gave 387 errors, nearly all ownership and schema DDL on
  Supabase-managed schemas; the three that matter: `COPY cron.job` ->
  `permission denied for table job`, `COPY vault.secrets` -> `permission denied
  for table secrets`, `COPY auth.schema_migrations` denied. `COPY
  cron.job_run_details`, the public tables and the (empty) `auth.users`,
  `auth.identities`, `storage.buckets`, `storage.objects` COPYs raised no error.
  After restore: `cron.job` 0 rows, `vault.secrets` 0 rows, the encrypted row
  present. Across the next minute boundary the source's job wrote a row at
  00:59:00 and the target wrote none.
- **Reading**: on a Supabase target, a logical restore as `postgres` brings the
  ciphertext of pgcrypto columns but not the Vault secret holding their key, and
  carrying the root key does not change that because the secret row cannot be
  written at all. A key kept only in Vault has to be kept somewhere else too
  (and recreated with `vault.create_secret` after a restore). The same restore
  does not bring pg_cron jobs, so the jobs have to be recreated, and a restore
  run as a superuser elsewhere (self-hosted) is a different case, not tested.
  This differs from the platform's own restore to a new project, which carries
  jobs and starts them (dr-tiers, measured separately).
- V04 (key after source deletion) not run: the source was destroyed with the
  ordinary `make destroy`, not `make probe-deleted-source`.

## Cost / teardown

Two Micro projects, well under an hour. `make destroy`. Note that after
`make probe-deleted-source` the source is already gone, so the final destroy
removes the target only.
