# lock-table - RUNLOG

Local only: throwaway containers on one Docker Desktop VM, no managed project,
no PAT, no tofu state, no cloud spend. README.md has the question and the
method; this file is the per-run record. Measured values are separated from
what the public documents say; anything not run is labelled "not measured" or
"not run". Version strings come from tool output in the run session
(`select current_setting('server_version')`, `docker info`, the fetched pages),
not from recall. A formula that was recalled from the Postgres source and not
read in the session is labelled as such where it appears.

## Prior-art ledger (searched 2026-12-03, before any arm was designed)

| store | query | hits | what it settles |
|---|---|---|---|
| this repo, AGENTS.md key facts | `max_locks`, `53200`, `out of shared memory`, `lock table`, `max_pred_locks`, `max_prepared` | 0 for the lock-table settings | nothing measured about capacity. Its `max_connections` hits give the hosted values per compute size (Small 90, Large 160, XL 240, 2XL 380, 4XL 480, from data-api-capacity DC01, DC04, DC13), which fix the `max_connections` arms here |
| this repo, `experiments/*/RUNLOG.md` | same pattern | 2, both `lock table ... in access exclusive mode` used as a blocking fixture (data-api-capacity, replica-routing) | neither measures the lock-table size |
| published lab pages (lexicanum `src/content/docs`) | `max_locks`, `53200`, `out of shared memory`, `max_pred_locks`, `REASSIGN OWNED`, `predicate lock` | 0 | - |
| session history (message, ledger and semantic search) | `max_locks_per_transaction`, `out of shared memory` | only the request that started this card and two sessions from 2026-08-10 that quoted the Postgres documentation text; the ledger search returned no match | no measured result |
| board | `vkctl match` on the settings and the error | two related open cards (a lock-headroom check in a Postgres analyser, a migration pre-flight check), no measurements recorded | - |
| vendor documents, read 2026-12-03 | PostgreSQL 15 and 17 `runtime-config-locks`; Supabase `custom-postgres-config`; the live OpenAPI spec at `api.supabase.com/api/v1-json` | see "Documents" below | documented formula and wording, the settable-parameter table, the Management API fields |
| work-only stores (team chat, tickets, notes) | - | not searched by this worker | the failure kinds came with the request; nothing from those stores is reproduced here |

Everything the arms measure is therefore new in this lab: LT01, LT02, LT03 are
first measurements; LT04 is a scaffold.

## Documents (read 2026-12-03, quoted, not tested)

- PostgreSQL 15 docs, `runtime-config-locks.html`, `max_locks_per_transaction`:
  "The shared lock table tracks locks on max_locks_per_transaction *
  (max_connections + max_prepared_transactions) objects (e.g., tables); hence,
  no more than this many distinct objects can be locked at any one time. This
  parameter controls the average number of object locks allocated for each
  transaction; individual transactions can lock more objects as long as the
  locks of all transactions fit in the lock table. This is not the number of
  rows that can be locked; that value is unlimited." "This parameter can only
  be set at server start."
- PostgreSQL 17 docs, same page: "The shared lock table has space for
  max_locks_per_transaction objects (e.g., tables) per server process or
  prepared transaction; hence, no more than this many distinct objects can be
  locked at any one time." The explicit product formula is gone from the 17 text.
  `max_pred_locks_per_transaction` has the same two wordings for the predicate
  lock table; `max_pred_locks_per_relation` (default -2, "negative values mean
  max_pred_locks_per_transaction divided by the absolute value") and
  `max_pred_locks_per_page` (default 2) can only be set in postgresql.conf or
  on the server command line.
- Supabase `custom-postgres-config` page: the override table lists
  `max_locks_per_transaction` as "CLI only", Restart "Yes", example
  `--config max_locks_per_transaction=128`, and `max_connections` the same way.
  `max_pred_locks_per_transaction` and `max_prepared_transactions` are not in the
  table. "Parameters marked with Restart: Yes cause the CLI to automatically
  restart your database (and any read replicas) ... You can use the
  --no-restart flag to defer the restart."
- OpenAPI spec: `UpdatePostgresConfigBody` and `PostgresConfigResponse_Output`
  both carry `max_locks_per_transaction` (integer, minimum 10, maximum
  2147483640) and `max_connections` (integer, 1 to 262143); the update body also
  has `restart_database` (boolean). Methods on
  `/v1/projects/{ref}/config/database/postgres`: GET, PUT, PATCH. No
  `max_pred_locks_per_transaction` field.

## 2026-12-03 - LT01 to LT03 (n = 3 for the primary configurations)

Vantage: Docker Desktop on an Apple-silicon Mac (`docker info`: server 29.10.1,
kernel 7.0.14-linuxkit, 10 CPUs, 8.2 GB for the VM), linux/arm64 images, bun
1.3.14. One container per run slot (`lab362-0` to `lab362-4`, loopback 55451 to
55455, `--memory 1g`), each started with the settings under test as `-c` options
and removed with its volume before the module returned. Containers of other labs
ran in the same VM at the same time, so no timing is reported or used. The
data directory was the image's own volume in every run reported here (the tmpfs
option in `lib/rig.ts` was used only while the VM's disk was full, in
exploration that is not reported).

Images (public Docker Hub `supabase/postgres` and the official `postgres`, pinned
in `lib/rig.ts` by digest; the two supabase 17.6 and 15.14 digests are the ones
pg-minor-17-11 resolved on 2026-10-10, the 17.11 digest is that experiment's
newer-image digest, the stock digest is what `docker image inspect` printed on
the run host):

| key | image | server |
|---|---|---|
| `sb17` | `supabase/postgres:17.6.1.178@sha256:c282d393...` | 17.6 |
| `sb17b` | `supabase/postgres:17.11.0.004@sha256:06ddc796...` | 17.11 |
| `sb15` | `supabase/postgres:15.14.1.178@sha256:69d8252e...` | 15.14 |
| `stock17` | `postgres:17-alpine@sha256:3540c036...` | 17.11 |

The tags are builds on Docker Hub, not the build any hosted project runs.

Artifacts (redacted copies of the raw runs in `out/2026-12-03/`, each with a
`.facts.md` beside it; the artifact's `labCommit` is the repo HEAD under an
uncommitted experiment and says nothing about the run):

- LT01 `run-2026-12-03T06-43-25-715Z.json` (4 results)
- LT02 run A `run-2026-12-03T06-15-08-879Z.json` (63 results: calibration and operations (a) to (e) and (s) on seven configurations)
- LT02 run P1 `run-2026-12-03T06-37-13-428Z.json` and run P2 `run-2026-12-03T06-37-17-853Z.json` (the primary configuration `sb17-mc90-l64` again, 9 results each)
- LT02 calibration only, five more configurations `run-2026-12-03T06-33-46-413Z.json`
- LT02 on the 17.11 supabase image `run-2026-12-03T06-39-38-499Z.json` (calibration, (a), (b), (c1), (c2), (s))
- LT02 operation (a) with the lock-kind breakdown, four images `run-2026-12-03T06-46-51-328Z.json`
- LT03 runs R1, R2, R3 `run-2026-12-03T06-25-43-583Z.json`, `...06-25-48-204Z.json`, `...06-25-53-334Z.json` (5 results each)

Repeatability: on `sb17-mc90-l64` runs A, P1 and P2 hold the same value in every
measurement cell of all nine results (capacity, entries per table, the failure
points, the probe sequences, the error text). LT03 runs R1, R2 and R3 hold the
same value in every cell of all five results. Both modules were deterministic
at these settings; one run per configuration stands for the other six LT02
configurations and the 17.11 image.

Not published: an LT03 run made before the plans were pinned (below), one LT02
smoke run made before the lock count was corrected (below), and exploration
runs. `evidence/` holds them, gitignored.

Terms used below. An "entry" is one lock-table target (a relation, or an
`object` such as a type or a constraint) that a backend holds: one LOCK and one
PROCLOCK in the shared lock table when only one backend locks it. "Capacity" is
the number of advisory locks (one entry each) a single transaction takes before
53200. "N tables" is N plain tables as described under LT02, unless a shape is
named.

### LT01 - what the images ship (info, 4 images)

All four images, no settings passed (`pg_settings`, first run on each):

| setting | supabase 17.6 | supabase 17.11 | supabase 15.14 | stock 17.11 |
|---|---|---|---|---|
| `max_locks_per_transaction` (source, context) | 64 (default, postmaster) | 64 (default, postmaster) | 64 (default, postmaster) | 64 (default, postmaster) |
| `max_connections` (source) | 100 (default) | 100 (default) | 100 (default) | 100 (configuration file) |
| `max_prepared_transactions` | 0 | 0 | 0 | 0 |
| `max_pred_locks_per_transaction` (context) | 64 (postmaster) | 64 (postmaster) | 64 (postmaster) | 64 (postmaster) |
| `max_pred_locks_per_relation` / `_per_page` (context) | -2 / 2 (sighup) | -2 / 2 (sighup) | -2 / 2 (sighup) | -2 / 2 (sighup) |
| `autovacuum_max_workers`, `max_worker_processes`, `max_wal_senders` | 3, 8, 10 | 3, 8, 10 | 3, 8, 10 | 3, 8, 10 |
| `shared_memory_size` | 174MB | 174MB | 174MB | 143MB |

- The supabase images' `/etc/postgresql/postgresql.conf` has `max_locks_per_transaction`, `max_pred_locks_per_transaction`, `max_connections` and `max_prepared_transactions` commented out (`#max_locks_per_transaction = 64`), and nothing under `/etc/postgresql-custom` sets them; the values above are the compiled-in defaults. The hosted `max_connections` differs by compute size (90 / 160 / 240 / 380 / 480 for Small / Large / XL / 2XL / 4XL in this lab's other modules); the image's own value is 100.
- `max_locks_per_transaction` and `max_pred_locks_per_transaction` have context `postmaster` (restart). `max_pred_locks_per_relation` and `max_pred_locks_per_page` have context `sighup`.
- `ALTER SYSTEM SET max_locks_per_transaction = 128` as the superuser the rig uses succeeded on all four images. After `pg_reload_conf()` the value still read 64, `pending_restart` read true and `pg_file_settings` showed `applied` false with the error "setting could not be applied". After a `docker restart` (3.2 to 3.4 s on this host; not a hosted figure) it read 128 with source "configuration file", and `shared_memory_size` read 177MB on supabase 17.6 (176MB on 15.14, 146MB on stock): 2 to 3 MB more than at 64.
- As the non-superuser `postgres` role on the three supabase images (`rolsuper` false): `ALTER SYSTEM SET max_locks_per_transaction = 128` fails `42501: permission denied to set parameter "max_locks_per_transaction"`; `ALTER ROLE postgres SET max_locks_per_transaction = 128` and `SET max_locks_per_transaction = 128` both fail `55P02: parameter "max_locks_per_transaction" cannot be changed without restarting the server`. On a hosted project this role is the one a customer has; the platform path (the Management API and the CLI) was not exercised (LT04).
- The documented capacity formula, evaluated at these defaults: `64 * (100 + 0)` = 6,400 (the form the PostgreSQL 15 page prints). The MaxBackends form (recalled from the source, not read this session) is `64 * (100 + 3 + 1 + 8 + 10 + 0)` = 7,808. Neither is the measured capacity; see LT02-cal.

### LT02-cal - capacity of the lock table in one transaction

Advisory locks in one transaction until 53200, one run per configuration,
server started with only the listed settings changed (supabase images unless
named):

| config | server | `max_connections` | `max_locks_per_transaction` | `max_prepared_transactions` | docs formula | MaxBackends formula (recalled) | measured capacity | measured / MaxBackends formula | `shared_memory_size` |
|---|---|---|---|---|---|---|---|---|---|
| `sb17-mc90-l64` | 17.6 | 90 | 64 | 0 | 5,760 | 7,168 | 12,016 | 1.676 | 173MB |
| `sb17-mc90-l256` | 17.6 | 90 | 256 | 0 | 23,040 | 28,672 | 44,992 | 1.569 | 181MB |
| `sb17-mc160-l64` | 17.6 | 160 | 64 | 0 | 10,240 | 11,648 | 19,413 | 1.667 | 177MB |
| `sb17-mc160-l256` | 17.6 | 160 | 256 | 0 | 40,960 | 46,592 | 73,392 | 1.575 | 190MB |
| `sb17-mc90-l10` | 17.6 | 90 | 10 | 0 | 900 | 1,120 | 2,813 | 2.512 | 171MB |
| `sb17-mc100-l64` (image default) | 17.6 | 100 | 64 | 0 | 6,400 | 7,808 | 12,870 | 1.648 | 174MB |
| `sb17-mc240-l64` | 17.6 | 240 | 64 | 0 | 15,360 | 16,768 | 28,336 | 1.69 | 181MB |
| `sb17-mc380-l64` | 17.6 | 380 | 64 | 0 | 24,320 | 25,728 | 42,128 | 1.637 | 187MB |
| `sb17-mc480-l64` | 17.6 | 480 | 64 | 0 | 30,720 | 32,128 | 51,904 | 1.616 | 191MB |
| `sb17-mc90-l64-pt50` | 17.6 | 90 | 64 | 50 | 8,960 | 10,368 | 17,504 | 1.688 | 176MB |
| `sb17b-mc90-l64` | 17.11 | 90 | 64 | 0 | 5,760 | 7,168 | 12,016 | 1.676 | 173MB |
| `sb15-mc90-l64` | 15.14 | 90 | 64 | 0 | 5,760 | 7,168 | 11,888 | 1.658 | 173MB |
| `stock17-mc90-l64` | 17.11 | 90 | 64 | 0 | 5,760 | 7,168 | 12,064 | 1.683 | 143MB |

- The measured capacity is 1.57 to 1.69 times the MaxBackends form at `max_locks_per_transaction` 64 to 256 (2.51 times at 10), and 1.69 to 2.09 times the documented form at 64 to 256 (12,016 / 5,760 = 2.09 at `sb17-mc90-l64`; 3.13 at 10). It rises with `max_connections` at the same ratio, and with `max_prepared_transactions` (17,504 at 50 against 12,016 at 0), so both terms of the formula move it. The documented figure is a floor, not the failure point.
- Why it exceeds the formula was not tested. A recalled explanation (the PROCLOCK table is sized for twice the LOCK table and a single backend uses one PROCLOCK per LOCK, leaving the rest to the LOCK table) fits a ratio of about 1.5 and is unverified.
- Raising `max_locks_per_transaction` by 4 raised the capacity by 3.74 times at `max_connections` 90 (44,992 / 12,016) and 3.78 times at 160 (73,392 / 19,413), and `shared_memory_size` by 8 MB and 13 MB.
- The same error read `HINT:  You might need to increase "max_locks_per_transaction".` on every 17.x server and `HINT:  You might need to increase max_locks_per_transaction.` (no quotes) on 15.14.

### LT02 - tables per operation at the primary configuration

Primary configuration `sb17-mc90-l64`: supabase 17.6, `max_connections` 90 (the
hosted Small value), `max_locks_per_transaction` 64 (default); capacity 12,016.
Entries per table were measured on one and two blocks of 50 tables (distinct
lock targets held just before the rollback); "predicted" is capacity divided by
that count, derived, not probed.

| operation | entries per table | highest N that passed | lowest N that failed | predicted N |
|---|---|---|---|---|
| (a) `CREATE TABLE` with an identity primary key, plain statements in one transaction | 5 | 2,401 | 2,402 | 2,403 |
| (b) `DROP SCHEMA ... CASCADE` over N tables, one statement | 8.02 | 1,497 | 1,498 | 1,498 |
| (c1) `ALTER TABLE ... OWNER TO`, N statements in one transaction | 5 | 2,401 | 2,402 | 2,403 |
| (c2) `REASSIGN OWNED BY` the roles owning N tables | 5 | 2,401 | 2,402 | 2,403 |
| (d) `pg_dump --schema-only` then `psql --single-transaction` | - | 2,350 | 2,400 (bracket of 50) | - |
| (d) the same, `pg_restore --single-transaction` | - | 2,350 | 2,400 (bracket of 50) | - |
| (e) `pg_dump --schema-only` of N tables | - | 11,850 | 11,900 (bracket of 50) | 12,016 (1 entry per table) |

- A "table" is `create table (id bigint generated always as identity primary key, a text, b int)`: five relations per table (the table, its primary-key index, the identity sequence, its TOAST table and the TOAST index). On `sb17` 17.6 those five were the only entries per CREATE; (a) counts them inside a PL/pgSQL block with an exception handler at 2,401 tables, and the plain-statement edge was the same 2,401 / 2,402. For (c1) the PL/pgSQL count was 2,400 and the plain-statement edge 2,401 / 2,402 (a fixed lock or two more in the function call).
- The predicted N matched the measured one within 3 tables for (a), (b), (c1) and (c2) on every configuration that reached a failure (see the matrix), except (a) on the 15.14 image: 2,368 predicted, 2,376 measured (5.02 entries per table; corrected in the 2026-12-03 stocktake). Entries per table, not the operation's name, is what sets N.
- (e): `pg_dump` took `ACCESS SHARE` on every table in one transaction and failed at 11,850 to 11,900 tables, close to the capacity of 12,016. One entry per table is inferred from that match, not counted; the PostgreSQL source's fast-path locks (recalled, not read) would take a few of them out of the shared table. It survives table counts at which the other operations already fail (11,850 against 1,497 to 2,401).
- Restore with both tools failed within the same 50-table bracket, 2,350 to 2,400, which is about the (a) failure point; capacity divided by the bracket gives about 5 entries per table (derived: 12,016 / 2,375 = 5.06). `psql` stopped on its error (`ON_ERROR_STOP`) and `pg_restore` stopped on its error.

Exact text of the failures (evidence field of the artifact, `sb17`, primary configuration):

```
psql:/dumps/lt.sql:83767: ERROR:  out of shared memory
HINT:  You might need to increase "max_locks_per_transaction".
```

```
pg_restore: error: could not execute query: ERROR:  out of shared memory
HINT:  You might need to increase "max_locks_per_transaction".
Command was: ALTER TABLE ONLY b0047.t_22
    ADD CONSTRAINT t_22_pkey PRIMARY KEY (id);
```

`pg_dump` (stock 17.11, the last failing probe of the search) failed on a catalog query, not on a `LOCK TABLE`:

```
pg_dump: error: query failed: ERROR:  out of shared memory
HINT:  You might need to increase "max_locks_per_transaction".
pg_dump: detail: Query was: SELECT s.tableoid, s.oid, s.subname,
 ...
FROM pg_subscription s
WHERE s.subdbid = (SELECT oid FROM pg_database
                   WHERE datname = current_database())
```

(the artifact's `LT02e` evidence holds the full query text). The same hint wording
read `HINT:  You might need to increase max_locks_per_transaction.` from
`psql` and `pg_restore` on 15.14.

### LT02 - the matrix

Highest N that passed / lowest N that failed, plain tables (a, b, c1, c2 exact
to one table; d and e to a bracket of 50 tables), run A; the cap on a search was
14,000 tables, and a cell that reached it is "none up to" with the number of
tables tried. Entries per table were 5 (a, c1, c2; 5.02 for (a) on `sb15`) and 8.02 (b)
everywhere except where noted below.

| config | capacity | (a) create | (b) DROP SCHEMA | (c1) owner loop | (c2) REASSIGN OWNED | (d) `psql -1` restore | (d) `pg_restore -1` restore | (e) `pg_dump` |
|---|---|---|---|---|---|---|---|---|
| `sb17-mc90-l64` | 12,016 | 2,401 | 1,497 | 2,401 | 2,401 | 2,350 / 2,400 | 2,350 / 2,400 | 11,850 / 11,900 |
| `sb17-mc90-l256` | 44,992 | 8,996 | 5,609 | 8,996 | 8,996 | 8,900 / 8,950 | 8,900 / 8,950 | none up to 14,000 |
| `sb17-mc160-l64` | 19,413 | 3,880 | 2,420 | 3,881 | 3,880 | 3,850 / 3,900 | 3,850 / 3,900 | none up to 14,000 |
| `sb17-mc160-l256` | 73,392 | 14,676 | 9,149 | none up to 14,000 | none up to 14,000 | none up to 14,000 | none up to 14,000 | none up to 14,000 |
| `sb15-mc90-l64` | 11,888 | 2,376 | 1,481 | 2,376 | 2,375 | 2,350 / 2,400 | 2,350 / 2,400 | 11,750 / 11,800 |
| `stock17-mc90-l64` | 12,064 | 1,722 | 1,503 | 2,411 | 2,410 | 1,700 / 1,750 | 1,700 / 1,750 | 11,900 / 11,950 |
| `sb17-mc90-l10` | 2,813 | 561 | 350 | 561 | 560 | 550 / 600 | 550 / 600 | 2,650 / 2,700 |

- At `sb17-mc160-l256` (a) reached 14,676 and (b) 9,149; the other cells hit the 14,000-table cap, which the failure points (about 14,700 and above, predicted from capacity) are past. Those are "not reached", not "fails after".
- `sb17-mc90-l256` and `sb17-mc160-l64` follow the same arithmetic: x4 in `max_locks_per_transaction` took every failure point from 2,401 to 8,996 (3.75 times); `max_connections` 90 to 160 took it from 2,401 to 3,880 (1.62 times).
- `stock17` (17.11) and `sb17b` (17.11) create 1,722 and 1,715 tables where `sb17` (17.6) creates 2,401 and `sb15` (15.14) 2,376: 7 entries per CREATE TABLE against 5. The breakdown after 100 tables (distinct lock targets by kind, run `...06-46-51-328Z`): 17.6 and 15.14 hold relation entries only (101 tables, 202 indexes, 100 sequences, 100 TOAST tables, plus one schema object), 17.11 (supabase and stock) hold the same relations plus 100 `pg_constraint` and 100 `pg_type` object entries. So the minor, not the supabase build, sets the 7. Why 17.11 locks those two objects is not known; it was not investigated.
- DROP SCHEMA (8.02 entries per table) and the ownership operations (5) were the same on all four images.

Table shape (LT02s). A table with the identity PK plus a foreign key to a parent, a UNIQUE constraint, a second index, a CHECK, an RLS policy and a row trigger took 19.02 entries on `DROP SCHEMA ... CASCADE` (plain: 8.02) and 7 on `ALTER TABLE ... OWNER TO` (plain: 5). At capacity 12,016 that is 631 tables of the rich shape for a `DROP SCHEMA` (derived: 12,016 / 19.02, not probed) against 1,497 plain ones (probed). The same ratio holds on every configuration. A transaction that drops N tables of a shape fails once N exceeds the capacity over that shape's entries per table, so a table with more indexes, policies, triggers and dependent objects than this shape lowers the figure further, and so do objects in the same transaction that are not tables. The CLI's reset command was not run and no real schema was dropped.

### LT03 - SERIALIZABLE and the predicate-lock table (info, 5 configurations, 3 runs, identical)

Settings: `max_connections` 90, `max_locks_per_transaction` 64 (default), supabase
17.6 with `max_pred_locks_per_transaction` 64 / 32 / 16 / 10, and stock 17.11 at
64. `max_pred_locks_per_relation` -2 and `max_pred_locks_per_page` 2 (defaults) on
all. A fixture of small tables `st.t_N` (a primary key and 100 rows each; 8,320
tables at 64, 130 per unit of `max_pred_locks_per_transaction`) was `ANALYZE`d and
the plan of each pattern pinned with `enable_*` settings; the artifact records
the `explain` of each (`plan_point` an index scan on the primary key, `plan_range`
the same with `id <= 50`, `plan_seq` a sequential scan). Error text in every row
below is SQLSTATE 53200 `out of shared memory`; the hint names the table that
ran out ("pred" = `max_pred_locks_per_transaction`, "lock" =
`max_locks_per_transaction`).

Promotion (LT03a). One SERIALIZABLE transaction reads k rows of a 600-page table
with one row per page (`rel/page/tuple/total` = SIReadLock rows by granularity):

| config | k at which the 600-page table went to a relation lock | held after k = 5, 8, 9, 16, 17, 31, 33, 64, 400 |
|---|---|---|
| p64 | between 31 (no) and 33 (yes) | 0/1/5/6, 0/1/8/9, 0/1/9/10, 0/1/16/17, 0/1/17/18, 0/1/31/32, 1/1/0/2, 1/1/0/2, 1/2/0/3 |
| p32 | between 9 (no) and 16 (yes) | 0/1/5/6, 0/1/8/9, 0/1/9/10, 1/1/0/2, then 1/1/0/2 ..., 1/2/0/3 |
| p16 | between 5 (no) and 8 (yes) | 0/1/5/6, 1/1/0/2, then 1/1/0/2 ..., 1/2/0/3 |
| p10 | at or below 5 | 1/1/0/2 from k = 5 on, 1/2/0/3 at 400 |

and 1,000 and 20,000 scattered rows of a 100,000-row narrow table left 2/0/0/2
held on every config. Reading many rows of ONE table did not exhaust the table:
each heap relation drops to one relation lock after about
`max_pred_locks_per_transaction / 2` tuple locks (the threshold of the
`max_pred_locks_per_relation` default of -2; between the tested k values on
three configs, at k = 5 on p10). The documented sentence ("not the number of
rows that can be locked") holds here.

One session, many tables (LT03b). Tables read in one transaction before the first
error, and SIReadLock rows held when it came (counted after the error; the
rows of the aborted sub-block are kept):

| config | point lookup, 1 row of each table | SIReadLock rows held at the error | 50-row range | sequential scan of each table |
|---|---|---|---|---|
| p64 | 3,615 (pred) | 7,231 | 3,614 (pred) | 5,870 (lock) |
| p32 | 1,807 (pred) | 3,615 | 1,806 (pred) | 3,615 (pred) |
| p16 | 903 (pred) | 1,807 | 902 (pred) | 1,807 (pred) |
| p10 | 564 (pred) | 1,129 | 563 (pred) | 1,129 (pred) |
| stock p64 | 3,615 (pred) | 7,231 | 3,614 (pred) | 5,846 (lock) |

- A point lookup held 2 rows per table (400 at table 200: the heap tuple and an index page) and a sequential scan 1 (200 at table 200: the relation). At the error the rows held were 7,231, 3,615, 1,807 and 1,129 for 64, 32, 16 and 10: that is `max_pred_locks_per_transaction * 113 - 1` on all four (64 * 113 - 1 = 7,231). 113 is 112 + 1 where 112 is the MaxBackends form at `max_connections` 90 (recalled); the pattern is a fit over four values, not read from the source. The predicate-lock table's capacity is about 1.01 times the MaxBackends form (7,231 / 7,168) and 1.26 times the documented one (7,231 / 5,760), unlike the lock table's 1.6 times.
- At 64 the sequential scans (and, below, the shared pattern) stopped on the LOCK table, hint `max_locks_per_transaction`, at 5,870 tables on supabase and 5,846 on stock: 5,870 tables is below the 7,231 predicate rows, and about half the lock-table capacity of 12,016. Two lock-table entries per table (the table and its index) would give 11,740; that is inferred from the arithmetic, not counted, and the lock-table limit was not tested without SERIALIZABLE. So at the defaults a transaction that reads about 6,000 tables hits the lock table whether or not it is SERIALIZABLE.

Concurrent sessions (LT03c). S sessions each hold a SERIALIZABLE transaction and read one table per step round robin until the first error. Total reads before it (hint in brackets):

| config | disjoint: each session its own tables, S = 1, 4, 16, 48 | shared: all sessions the same tables, S = 1, 4, 16, 48 |
|---|---|---|
| p64 | 3,615, 3,615, 3,615, 3,615 (pred all four) | 3,615 (pred), 5,916, 6,012, 6,268 (lock) |
| p32 | 1,807 x4 (pred) | 1,807 (pred), 3,616, 3,616, 3,616 (pred) |
| p16 | 903 x4 (pred) | 903 (pred), 1,808, 1,808, 1,808 (pred) |
| p10 | 564 x4 (pred) | 564 (pred), 1,130, 1,130, 1,130 (pred) |
| stock p64 | 3,615 x4 (pred) | 3,615 (pred), 6,044, 6,140, 6,396 (lock) |

- With disjoint tables the pool is shared: the total is the single-session figure for every S, so a session's share is the total over S (3,615 / 48 = 75 tables per session at p64 and 48 sessions).
- With shared tables the targets are shared and the sessions' lock holdings are the limit: the total reached 1,808 at p16, which is twice the 903 of one session (the predicate-lock holder entries seem to be sized at twice the targets; inferred from the doubling, not read). At 64 the lock table ended it first, at 5,916 to 6,396.

Retention after commit (LT03d). One session holds a SERIALIZABLE transaction open (it read a table; the second variant also inserted a row; neither was declared READ ONLY) while another session runs short SERIALIZABLE transactions that each read one row of its own table, insert a row into a log table and commit:

| config | commits before the error, holder that read | holder that wrote | no holder | SIReadLock rows after (holder / no holder) |
|---|---|---|---|---|
| p64 | 3,615 (pred) | 3,615 (pred) | none up to 8,320 (the fixture) | 7,231 / 0 |
| p32 | 1,807 (pred) | 1,807 (pred) | none up to 4,160 | 3,615 / 0 |
| p16 | 903 (pred) | 903 (pred) | none up to 2,080 | 1,807 / 0 |
| p10 | 564 (pred) | 564 (pred) | none up to 1,300 | 1,129 / 0 |
| stock p64 | 3,615 (pred) | 3,615 (pred) | none up to 8,320 | 7,231 / 0 |

Committed transactions kept their SIREAD locks while another serializable
transaction was open: each retained 2 rows, and the table filled after
`(max_pred_locks_per_transaction * 113 - 1) / 2` commits, rounded down (3,615 at 64). With no other
transaction open the same stream of commits left 0 rows and never failed.
Not run: a holder declared `READ ONLY` or `DEFERRABLE`, which Postgres treats
differently.

### Corrections to earlier runs (2026-12-03, not published)

- LT03, first full run: the many-tables fixture had not been analysed and the plans were not pinned. On `stock17` the disjoint S = 16 and S = 48 rows read 5,967 and 6,223 tables where supabase read 3,615, and the retention arm committed 7,223 where supabase committed 3,615 (one predicate target per read instead of two). The most likely cause is that the planner chose a sequential scan for tables autovacuum had analysed, with the set of analysed tables varying by run; the plans were not captured in that run, so this is inferred, and the fix removed the divergence. The fix is `ANALYZE` before the runs and `enable_*` pins per pattern, with the `explain` recorded; the three published runs are of the fixed module.
- LT02, first smoke run: the entries per table were counted as `pg_locks` rows. A backend that holds two modes on one relation has two rows but one lock-table entry, so `CREATE TABLE` read 10 where the capacity supports 5, and (a) did not fail where it was predicted. `lockCount` now counts distinct lock targets.

## Not measured (and not run)

- Anything on a hosted project: the default `max_locks_per_transaction` per compute size, whether `supabase postgres-config update` or `PATCH /v1/projects/{ref}/config/database/postgres` accepts the change for a given plan and role, whether the project restarts by itself or needs `restart_database`, the restart's duration and the downtime a client sees. LT04 is the scaffold; it was not applied and no PAT or project was used. What the documents say is under "Documents".
- The platform's `max_connections` per size was taken from other modules of this lab, not measured here; the table operations ran at 90 and 160, the other sizes only as capacity (calibration).
- The major-upgrade script itself, `pg_upgrade`, and the CLI reset command: only their operations were modelled (ownership change of tables in one transaction, `DROP SCHEMA ... CASCADE`, schema-only dump and restore). Objects other than tables (views, functions, types, sequences owned separately, policies on their own) in the ownership operations; partitioned tables; extensions.
- Parallel `pg_dump -j` and `pg_restore -j`; data dumps (the locks `pg_dump` takes do not depend on whether rows exist, but this run dumped no data); `COPY`-based restores; restores through a pooler.
- PostgreSQL 16, 18 and 19 (fast-path locking changed in 18; not read); amd64 images (`shared_memory_size` and so the slack above the formula may differ); `max_pred_locks_per_relation` and `max_pred_locks_per_page` at non-default values; `max_prepared_transactions` above 0 in the table operations (only in the calibration); a standby, where the documents say the value must be the same or higher.
- Why the lock table accepts 1.5 to 2 times the documented capacity, and why the 17.11 minor takes two more entries per CREATE TABLE (a `pg_constraint` and a `pg_type` object).
- SERIALIZABLE: partitioned tables (many partitions in one transaction), the error a different shared structure raises when it runs out first (a 53200 with another hint was not seen), a `READ ONLY` or `DEFERRABLE` holder, and a real workload.
- Timings of any operation. The VM was shared with other labs.
