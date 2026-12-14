# rls-policy-cost RUNLOG

Question set: does `(select auth.uid())` hoist, what does an index do to that
win, and what actually happens with a joined table inside an EXISTS policy.
Synthetic fixtures only (100k items / 2k threads / 300 posts,
two fake user UUIDs); nothing customer- or account-specific.

Environment: one `supabase_project` (micro, ap-southeast-1), PG 17.6,
proven via `make up` (init -> plan -> apply -> wait-ready -> test).
Executed through the Supavisor SESSION pooler (port 5432): the matrix relies
on `SET ROLE` + `request.jwt.claims`, which are session-scoped and would not
survive transaction-mode (6543). Timings are single-sample on a micro; plan
shapes are the durable findings, numbers are directional.

Lifecycle gate notes hit during the first run: `make up` hung in wait-ready
because REF resolution emitted tofu's "no outputs" warning into the REF var
while outputs were not yet materialised; ran `make test` manually after the
project reached ACTIVE_HEALTHY. Also: the decrypted `secrets.tfvars` carried
an UNCOMMENTED placeholder `supabase_access_token` line on line 1, which makes
plan/apply fail with "Mismatch between input and plan variable value" - the
root AGENTS.md convention (comment the placeholder out locally) was
re-applied and this file's plan/apply then succeeded. If sibling experiments
start failing the same way, check line 1 of the decrypted copy.

## Results (evidence/20260819-130847/rls-cost.out)

A. Bare vs wrapped, UNINDEXED (100k rows, subject owns 90k):

- bare `auth.uid()`: 252.9ms, Seq Scan, per-row Filter
- `(select auth.uid())`: 22.2ms, Seq Scan with `Filter: (owner = (InitPlan 1).col1)`
- call counts (PL/pgSQL `f_uid()` + sequence): bare 100,001 calls vs wrapped 1
- row digests identical both directions (count 90000, sum 4500010000) - the
  wrap is access-control-neutral; only plan shape changes

B. After `create index items_owner_idx`:

- bare: Bitmap Heap Scan (no Index Only - fresh table, no VACUUM), 24.1ms
- wrapped: Bitmap Heap Scan, 24.2ms
- call counts: bare 2 vs wrapped 1 - the index already removes the per-row
  evaluation; the wrap's remaining gain is noise-level

C. EXISTS policy (`posts.topic` -> `threads.topic`,
`threads` itself RLS-protected by the wrapped form):

- planner DECORRELATED the EXISTS into a hashed subplan (loops=1) even at
  300x2000 scale; the joined table's own RLS appears as `InitPlan 3` inside
  the subplan - recursive RLS confirmed structurally
- visibility matrix: caller with threads sees 180 entries, second caller 120,
  caller with no threads 0, anon 0 (SELECT granted but no anon policy)
- call counts inside EXISTS: bare 2,003 (per subplan-scanned threads row)
  vs wrapped 1 - the wrap hoists INSIDE the EXISTS too, into the subplan's
  InitPlan
- with `create index threads_user_idx`: subplan build becomes an indexed scan (Bitmap on micro at this scale) with
  `Index Cond: (user_id = (InitPlan 3).col1)`, narrowing the hashed build to
  the caller's rows

D. Client-side filter under `owner = auth.uid() OR tag = 'public'` (B owns
250 public rows): A unfiltered 90,250; A filtered `owner = B` returns exactly
B's 250 public rows - never more; `owner = B AND tag = 'private'` returns 0.
Client drift hides rows; it cannot reveal them.

E. Grant target: the identical predicate `tag = 'public'` as `TO public` lets
anon read 5,250 rows; as `TO authenticated` anon reads 0. Predicate alone
does not decide; the grant target does.

## What this does not settle (state explicitly)

- The hashed-subplan form is a PLAN choice. At other sizes/statistics the
  same EXISTS may come out as a correlated SubPlan evaluated per outer row;
  there the bare form is per-message-row and the wrap's win shape may differ.
  The matrix proves mechanism (recursion, hoisting, grant semantics), not a
  universal timing law.
- Realtime per-subscriber authorization is a public-docs statement
  (/docs/supabase/guides/realtime/postgres-changes.md, "authorizes every
  event against each subscriber"); it is NOT exercised by this matrix, which
  is read-path only.

## 2026-12-14 - RC, catalogue size: 1,200 tables, 7,900 policies, 2,750 functions (local)

Card #395. Earlier runs here measure the cost of one policy; this asks whether
the size of the whole catalogue costs anything. Two local containers of
`supabase/postgres:17.6.1.136` (PostgreSQL 17.6, aarch64, Docker on the lab
Mac), one per catalogue, built by `scripts/catalog-gen.ts` with the same shape
per table: 200 rows, a tenant index, two security-definer helper functions
calling `auth.uid()`, 6 policies plus a 7th on every second table and an 8th
on every 12th. Small: 12 tables, 79 policies, 28 functions. Large: 1,200
tables, 7,900 policies, 2,750 functions (counts read back from `pg_policy`
and `pg_proc`). Measured by `scripts/catalog-measure.sh` over the container's
local socket as `authenticated` with a JWT claim set. One run per catalogue,
n = 10 sessions for planning; raw output
(`~/.local/state/agent-work/rc-catalog/`, local only).

| Measure | Small | Large |
| --- | --- | --- |
| pgbench `-C` (new connection per transaction), average connection time | 1.143 ms | 1.181 ms |
| pgbench `-C`, `select 1` latency | 1.257 ms | 1.296 ms |
| pgbench `-C`, policy query latency | 1.784 ms | 1.842 ms |
| pgbench warm, policy query latency | 0.219 ms | 0.221 ms |
| Planning, first statement in a session (median of 10) | 0.217 ms | 0.241 ms |
| Planning, same statement again | 0.051 ms | 0.042 ms |
| Planning, first statement on each of 5 more tables (median) | 0.071 ms | 0.069 ms |
| Planning, repeat on those tables | 0.040 ms | 0.036 ms |
| Backend cache memory at session start | 688,128 B | 688,128 B |
| ... after touching 12 tables | 1,456,128 B | 1,456,128 B |
| ... after 100 / 300 / 600 / 1,200 tables | n/a | 4.2 / 10.2 / 20.3 / 40.4 MB |

pgbench: 4 clients, 20 s per cell; the policy query is `set role
authenticated`, `set_config('request.jwt.claims', ...)` and a tenant-filtered
count. Planning on tables 1100 and 1101 after 600 other tables in the same
session: 0.075 / 0.064 ms first, 0.035 / 0.033 ms repeat. Memory is
`CacheMemoryContext` plus its direct children from
`pg_backend_memory_contexts` (PostgreSQL 17 has no `path` column, so deeper
contexts are not counted); the whole backend read 44.8 MB at 1,200 tables.

Reading: at this size the catalogue does not slow connections or planning. A
statement pays for the tables, policies and functions it touches, as the
2026-12-11 reasoning said. The cost is memory per connection: each table a
connection touches stays cached in it, about 33 KB per table here
(40.4 MB / 1,200, derived), never released while the connection lives. A
pool of 70 connections that each touch every table would hold about 2.8 GB
(derived, not measured). Real tables with more columns, indexes and policies
cost more per table; these are deliberately small.

Not run: a managed project, PostgREST's schema cache load and reload time
with 1,200 tables (#401), more than one run, wider tables.
Teardown: both containers removed.
