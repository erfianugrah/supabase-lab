# RUNLOG - experiments/rls-wire-claims

One throwaway project per module, self-provisioning (no tofu), Pro org.
Validates the lexicanum reference `reference/rls-without-supabase-auth`:
keeping per-user RLS while dropping PostgREST/GoTrue by setting
`request.jwt.claims` over the wire.

Probe: `.pi/probe-rls-wire-claims.sh C01[,C02,C03]`.
C03 additionally needs `CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_API_TOKEN` in
env (wrangler auth; self-skips without them).

## Modules

- C01 - claims GUC drives RLS as a custom `claims_user` role over psql:
  session pooler (5432) per-user isolation, bare-SET leak to a subsequent
  session, transaction pooler (6543) same-query vs next-query semantics,
  prepared-statement parity.
- C02 - GoTrue-issued JWT claims (real user, admin API + password grant)
  drive RLS over the wire with no PostgREST; tampered-sub control proves
  the GUC is unprivileged (database enforces whatever the GUC says).
- C03 - Hyperdrive end to end via wrangler: SET forms (tx / multi-statement
  / bare), cache claims-blindness (identical SQL + parameter, different
  claims GUC -> cached replay across users), and the split-binding fix
  (cache-disabled config filters per claims).

## Findings (validated 2026-08-20)

- **The pattern works as designed.** As a custom non-owner role
  (`claims_user`, no BYPASSRLS), claims set over the wire drive per-user RLS:
  USER_A's claims see exactly A's row, USER_B's see B's, no claims see 0 -
  on BOTH the session pooler (5432) and the transaction pooler (6543), and
  through Hyperdrive's tx and multi-statement forms (C01, C03).
- **Managed Supabase silently no-ops `GRANT USAGE ON SCHEMA auth`** for a
  custom role - `has_schema_privilege` stays false and `auth.uid()` then
  errors `permission denied for schema auth` at runtime. `GRANT EXECUTE ON
  FUNCTION auth.uid()` succeeds but is not sufficient without schema usage.
  The working shape is a SECURITY DEFINER wrapper owned by postgres
  (`public.claims_uid() -> auth.uid()`), granted EXECUTE to the custom role;
  the policy then reads `owner = public.claims_uid()`. This is a real
  production prerequisite the doc's first draft missed.
- **GoTrue claims over the wire work end to end** (C02): a real user created
  via the Auth admin API, signed in via password grant, and its `sub` set as
  `request.jwt.claims` over the pooler sees exactly its row. A tampered sub
  (valid uuid, no user, no rows) is enforced as-is - the GUC-is-unprivileged
  hazard made concrete: the database cannot distinguish a verified JWT from a
  forged claims string.
- **Session pooler (5432) RESETs GUCs on return**: a bare `SET` of
  `request.jwt.claims` did NOT leak to any of 5 subsequent invocations.
- **Transaction pooler (6543) DOES leak a bare SET across invocations**
  (FINDING): set claims in one psql session, count with no claims in the
  next -> the second session saw the first's rows. This is the opposite of
  the 5432 behavior and of the doc-derived expectation; transaction mode
  does not reset session GUCs on return. Reinforces the rule: claims go in a
  transaction (`set_config(..., true)` or `SET LOCAL`), never a bare `SET`.
- **Prepared statements work over 6543** (parity with T11). (2026-11-04:
  with concurrent clients, Supavisor transaction mode failed Prisma in
  medium-serverless MS10 and pgjdbc's default prepare in pooler-checkout
  PC08.)
- **Hyperdrive did NOT replay across claims** (C03, against expectation):
  identical SQL text + parameter under claims A warmed the cache (n=1); the
  same query under claims B returned 0, not A's row. Either Hyperdrive's
  cache key includes claims-relevant session state, or claims-carrying
  transactions are excluded from caching. The doc's sharp edge 2 survives
  as a rule (split-binding stays the documented control for claims-dependent
  queries) but its worst case was NOT reproduced - downgrade from "leaks"
  to "not observed to leak in this probe; do not rely on it".
- **Operational**: Hyperdrive's create-time connect check races fresh-project
  Supavisor warmup (ENOTFOUND tenant/user) - warm the pooler locally first
  and retry the create. The probe worker needs `nodejs_compat` for
  postgres.js. wrangler auth works with its stored Global API Key +
  CLOUDFLARE_ACCOUNT_ID (no API token needed).

## 2026-12-14 - C04, set_config(..., true) through 6543 under concurrent clients (one run)

One fresh Pro-org Micro (Pro plan, not Team), ap-southeast-1, PostgreSQL 17.12 (image
17.12.0.002), `PVLAB_REF`; artifact
`out/2026-12-14/run-2026-12-14T03-56-21-017Z.json`. Custom login role
`c04_app` (no BYPASSRLS), RLS policy on `request.jwt.claims ->> 'tenant'`,
8 tenants x 5 rows, Supavisor transaction mode (aws-1 host), node-postgres.

- C04a: 40 clients x 40 iterations of `begin; select
  set_config('request.jwt.claims', ..., true); read; commit;` each followed by
  an unclaimed read in its own transaction, 4259 ms in total over 16 distinct
  backend pids (peak 16 `c04_app` backends). 1600 claimed reads: 0 returned
  another tenant's rows, 0 a wrong count. 1600 unclaimed reads: 0 saw a claim,
  0 saw a row. 0 errors.
- C04b: `select set_config(..., true)` sent alone with no BEGIN, then the
  read as the next statement: the read saw no claim and 0 rows (the claim
  ended with its own one-statement transaction). The same two statements in
  one simple-query string: claim present, 5 rows of the right tenant.
- C04c control: one client ran `set_config(..., false)` (session scope);
  3 of 38 unclaimed reads from the other clients saw that claim and its 5
  rows, all on the setter's backend pid. Same hazard as C01e's bare SET.

So with the claim set inside an explicit transaction, nothing reached another
client in 3200 reads on 16 shared backends; outside one it either vanishes
(fails closed, 0 rows) or, at session scope, leaks. Not run: the session
pooler and dedicated PgBouncer under the same load, extended-protocol
pipelining, prepared statements, Small or larger.

C04's cleanup originally used `drop owned by c04_app`, which `postgres` is
refused (42501, "Only roles with privileges of role ... may drop objects
owned by it"); the module now drops the table and revokes before `drop role`.
