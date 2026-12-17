# trusted-partner-token RUNLOG

Chronological record of what was run. Org slugs, project refs and keys are not
recorded here. The redacted artifact and its `.facts.md` are in
`out/2026-12-17/` (`run-2026-12-17T00-08-51-699Z.json` is the run quoted
below); raw artifacts carry refs and stay in the
gitignored `evidence/`.

Terms. "Lab token" is the `SUPABASE_ACCESS_TOKEN` personal access token of the
lab account; it is the only credential in these runs. "Team lab org" is the
Team-plan organization the lab uses for throwaway projects. "Doc" is the
Trusted Partner guide saved as
`docs/research/raw/2026-12-15-lw16/src-docs-partner-token.md` (read
2026-12-15), whose error table is the reference for T00. The guide calls the
program private alpha, open only to partners Supabase approves, and says the
OAuth app's permission is set in the dashboard only. No partner token and no
OAuth token of any kind exist in the lab, so the success path, the 409 rows
and the token expiry are blocked, not guessed.

## 2026-12-17 - T00 with proxy arms T01-T03 (n = 1 per probe; vantage: operator workstation, local; Team lab org, ap-southeast-1)

Two runs against one fresh project each, the second after a harness fix.

Run 1 (`evidence/20261217-080608`): 10 pass, 5 fail, 1 skip. One of the five
failures was a wrong expectation, two were a proxy defect (below), and T00h and
T00i were real differences from the doc.

- T00n expected a 409 from a PAT; the module's own comment said the PAT check
  should answer first. The expectation string was wrong and was changed to the
  403 the PAT check gives.
- T01c and T01d failed because the Management query route's session (user
  `postgres`) cannot `set role supabase_read_only_user` (42501), so every cell
  of the read-level proxy was a refusal of the role switch and not a measurement
  of the role. The read-level cells now go through
  `POST /database/query/read-only`, which runs as that role (session and
  current user both `supabase_read_only_user`, `transaction_read_only` on).
  The run-1 T01 numbers are discarded; only run 2 is quoted.

Run 2 (`evidence/20261217-080851`, published): 13 pass, 2 fail, 1 skip, 1 project
and 1 branch and 1 Postgres 15 project created and deleted. Command and
environment are in the README; `PVLAB_TPT_FIXTURE_REF` was unset.

### T00 - error contract for a non-partner caller

- T00a pass: `partners/` and `database-access` appear in no path of the v0, v1
  or v2 documents (all three served HTTP 200).
- T00b info: 64 entitlement keys on the Team lab org (64 on 2026-09-08 and on
  2026-12-16). Two keys match the module's broad pattern,
  `auth.custom_oauth.max_providers` and `project_scoped_roles`; both predate
  LW16 and neither concerns a partner or database token access.
- Matching the doc's table (pass): a PAT on a real project, with or without an
  empty JSON body, gets 403 `Database role setup requires an OAuth access
  token` (T00c, T00d); a well-formed ref that does not exist gets 404 `Not
  Found` (T00e); a too-short ref and a 20-character upper-case ref get 400
  `Invalid project ref: <ref>` (T00f, T00g; the message carries the ref after a
  colon); no Authorization header gets 401 `No access token provided` (T00j,
  doc row is the bare 401); a PAT on a branch ref gets the same 403 as on the
  parent (T00n), so the doc's 409 branch row is behind the credential check.
- Differing from the doc (fail): a non-JWT garbage bearer gets 401 `JWT could
  not be decoded` where the doc says `Invalid access token` (T00h), and a
  JWT-shaped bearer with a bad signature gets 401 `JWT failed verification`
  where the doc says `JWT could not be decoded` (T00i). The two documented
  messages are not what a non-partner caller sees for these two inputs; whether
  `Invalid access token` is reachable by another input is unmeasured.
- Other methods and spelling (info): GET and DELETE on the route and POST on the
  `/v1/partners/...` spelling all answer 404 `Cannot <METHOD> <path>` (T00k,
  T00l, T00m), so the route is POST-only at that path.
- T00o pass: after the refused calls SSL enforcement (database false), JIT
  access (state unavailable, reason SSL enforcement) and the role list (30
  roles) were unchanged.
- T00p info: the API accepted `postgres_engine` 15 (HTTP 201) and produced a
  15.20.0.009 project; the setup route with a PAT answered 403 there too, so
  the doc's 409 `Postgres 17 or later is required` row is not reachable
  without a partner token. The default project was 17.12.0.009.

### T01 and T02 - role behaviour proxies (not the partner token path)

T01 runs as `supabase_read_only_user` through the read-only route, T02 as the
query route's `postgres` session. A confound for every T01 refusal of a write:
the read-only route opens a read-only transaction, so a refused write there is
the transaction mode (SQLSTATE 25006), not the role's privileges.

- T01b info: `supabase_read_only_user` has `rolbypassrls` true, `rolinherit`
  true, `rolcanlogin` true, `rolsuper` false, and member roles `pg_monitor` and
  `pg_read_all_data`. The doc says the read level bypasses RLS and has
  `pg_monitor`.
- T01c pass: 17 of 17 existing relations read, including `auth.users`,
  `auth.refresh_tokens`, `auth.audit_log_entries`, `storage.objects`,
  `vault.secrets`, `vault.decrypted_secrets`, `cron.job`, `pg_authid` (30 rows)
  and `pg_shadow` (9 rows); only row counts were read, no values.
  `net._http_response` does not exist on the project (42P01) for any role.
  `authenticated` is denied `auth.*`, `vault.*`, `cron.job` and the two catalog
  views. This matches the doc's "every table in every schema" for the mapped
  role.
- T01d pass: on a forced-RLS table with 3 rows, `supabase_read_only_user` sees 3,
  `authenticated` sees 0, `postgres` sees 3.
- T01e info: the role sees the query text of 3 of 3 other client backends
  (`pg_monitor`), as `postgres` does and `authenticated` does not (0 of 0);
  `app.settings.jwt_secret` is unset on the project (length 0), so no secret
  read is shown.
- T01f pass: of 16 write and server-operation cells nothing succeeds. DDL and
  DML refuse with 25006 (read-only transaction). `pg_read_file`, `lo_import`,
  `COPY ... TO PROGRAM`, `pg_reload_conf` and logical slot creation refuse with
  42501 on privilege. `set role postgres` inside that session is refused.
- T02a pass: a `postgres` session allows 13 of 16 of the same cells; the three
  refusals are `pg_read_file`, `lo_import` and `COPY ... TO PROGRAM`.
  `alter role current_user set statement_timeout = '7s'` succeeds and the value
  is stored against the `postgres` role, so a new request shows 7s; it was
  reset and 0 leftover settings rows remain. This shows the mechanism only: in
  the proxy the session already is `postgres`, and whether a partner
  write-level session maps to `postgres` is the doc's statement, not measured.
- T03 skip: needs a consented partner OAuth token and 24 hours of wall clock;
  the only earlier measurement is `byo-oauth` O01c (`expires_in` 86400,
  2026-08-18).

### Verdicts

- T00: the refusal side of the route behaves as the doc's table says for 7 of
  the 9 probes that have a doc row; 2 messages for bad bearers differ (T00h, T00i); no
  state change from refused calls.
- T01 (proxy): the read level's mapped role reads every relation that exists
  and bypasses RLS, as the doc says; server-side file, program and replication
  operations are refused to it. Not the partner path.
- T02 (proxy): mechanism shown, partner mapping not.
- T03: not run.

### Not measured

The setup route's success path (role creation, SSL enforcement and JIT state
change), the 409 rows, the OAuth-token-as-password connection, the pooler
variants, the 24-hour boundary, the customer-side consent and revocation
screens, and whether the `/v1/projects/{ref}/oauth/token` exchange route that
appeared in the v1 document by 2026-12-17 (see `mcp-scoped-access`) relates to
any of it.

### Cost and cleanup

Run 2 created and deleted 3 projects (default, branch, Postgres 15; delete
HTTP 200 on each) in about 2 minutes; the in-module sweep of the `tpt-lw16-`
prefix found 0. A project listing of the lab account after the last run showed
no project with that prefix.
