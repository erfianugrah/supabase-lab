# orioledb - RUNLOG

Hosted projects only, created and deleted through the Management API (see
README.md for the method). Dated 2026-10-10. Vantage: one machine, through the
session-mode pooler, 7.1 to 7.8 ms round trip to the pooler (OR05-rtt, `select 1`,
1 client). Region `ap-southeast-1`, compute `small`, Pro org. Every figure
below is pasted from the published artifacts in `out/2026-10-10/` (the
redacted copies of `evidence/`), except figures marked (manual), which were read
from an ad-hoc call during development and are not in an artifact, and figures
marked (derived), which are a division of two pasted figures.

Sources for the claims under test, all read 2026-10-10: the public beta
changelog entry (https://supabase.com/changelog/orioledb-public-beta), the launch post
(https://supabase.com/blog/select-2026-scale-without-limits) and the OrioleDB
guide (https://supabase.com/docs/guides/database/orioledb). The claims, and what
this experiment did with each:

| claim (source) | measured here? |
|---|---|
| no table bloat, no VACUUM (launch post) | partly: OR04 (ten all-row UPDATE rounds) and the VACUUM columns of OR02/OR03; one table shape, one size, no long-running readers |
| up to 1.8x throughput vs heap, TPC-C-derived, 8xlarge (guide, launch post) | not tested; OR05 is a 30 s TPC-B-like run on `small` |
| 64-bit transaction ids (launch post) | partly: OR12 (2026-10-23, 2026-10-26) counts Postgres xids against OrioleDB's own counter under the same workload; OR14 (2026-10-26) shows an OrioleDB-only write takes no Postgres xid; no wraparound was driven |
| per-table `USING heap` / `USING orioledb` (launch post) | yes: OR02 to OR06 |
| chosen at project creation, cannot be added or removed later (guide) | not tested |
| Free, Pro, Team and Enterprise can create OrioleDB projects (changelog) | yes: OR01c, OR10 |

## Runs and artifacts

All carry `lab commit c733491`, the repo HEAD underneath the uncommitted
experiment files, not the module source.

| run | artifact | what | result |
|---|---|---|---|
| A | `run-2026-10-10T07-19-18-849Z` | OR01 to OR10 and OR99, one self-provisioned set of 5 projects | 70 results. OR02 heap-control 1,000,000-row cases failed (disk full, below); OR03 threw (heap control unreachable), so none of its results were kept; OR04a for the heap control failed |
| B | `run-2026-10-10T07-57-30-073Z` | OR01 to OR04 on the heap control and the OrioleDB project's heap table, with disk diagnostics | 39 results; the heap-control 1,000,000-row upsert cases failed again |
| C | `run-2026-10-10T08-26-25-074Z` | OR02, OR03 on the OrioleDB table, 100,000 and 1,000,000 rows | 21 results, 0 fail |
| D | `run-2026-10-10T08-26-28-591Z` | OR03, OR04 on the heap control, 100,000 rows | 12 results |
| E | `run-2026-10-10T08-26-31-893Z` | OR02 on the heap control, 1,000,000 rows, default 2 GB disk | 8 results; both cases failed |
| F | `run-2026-10-10T08-44-06-736Z` | OR02, OR03 on the heap control, 1,000,000 rows, disk set to 8 GB first | 10 results, 0 fail |

An earlier full run the same day ended when the process died in OR08 (the
server closed a connection, the client library raised an unhandled `error`
event, and no artifact is written until a run ends). Its projects were deleted
and its console log is not published; `lib/pair.ts` now handles that event. In
that run one heap-control `pgbench` cell hung for about 27 minutes until I killed the
process (the module now bounds each `pgbench` run). Runs B to F exist because
run A lost the heap-control cells and OR03; they reuse the same modules with
`OR_TARGETS`, `OR_SIZES` and `OR_NO_EXTRAS` narrowing them, and each created
and deleted its own pair (OR99).

## OR01 - the pair, and what the hosted role can do

Run A for server facts, run C for the disk size (OR01a records it from run B on).

- Create body. `POST /v1/projects` with `postgres_engine: "17-oriole"` produced
  a project whose `GET /v1/projects/{ref}` reads `database.postgres_engine`
  `17-oriole`, `release_channel` `ga`, `database.version` `orioledb`; the control
  (field omitted) reads `17`, `ga`, `17.11.0.003` (OR01a). The published
  OpenAPI document (`api.supabase.com/api/v1-json`, fetched 2026-10-10 (manual))
  types `postgres_engine` and `release_channel` on that create body as
  deprecated `null`; branch creation lists `17-oriole`. The field was accepted
  and applied on the create route.
- Servers (OR01b). OrioleDB project: PostgreSQL 17.6 on aarch64, `orioledb 1.6`,
  `orioledb_version()` reads `OrioleDB public beta 14`, `default_table_access_method`
  `orioledb`, `wal_compression` `pglz`, `shared_buffers` 512MB, `orioledb.main_buffers`
  65536 (blocks). Heap control: PostgreSQL 17.11 on x86_64, `heap`, `wal_compression`
  `zstd`, `shared_buffers` 512MB, no OrioleDB extension. Both: `wal_level`
  `logical`, `max_wal_size` 4GB, `checkpoint_timeout` 5min, `autovacuum` on,
  `data_checksums` on. The pair therefore differs in Postgres build, CPU
  architecture and `wal_compression`, not only in storage engine.
- Hosted role. `postgres` is not a superuser, has `rolreplication` true and no
  `pg_checkpoint`; `CHECKPOINT` answers `permission denied to execute CHECKPOINT
  command` on both projects. OR02 to OR04 therefore ran without the
  checkpoint the local rig issued before each statement.
- `xmin` on an OrioleDB table: `orioledb tuples does not have system attribute:
  xmin`; `ctid` reads. On the heap table `xmin` reads. OR02/OR03 row-version
  counts exist for heap tables only.
- Disk (run C, OR01a): the OrioleDB project was created with an 8 GB gp3 disk
  and the heap control with 2 GB (same compute size, gp3, 3000 IOPS, 125 MiB/s
  on both). A manual read of a heap control from run B about 12 minutes after
  its creation showed `size_gb` 8 with a `last_modified_at` after creation
  (manual), consistent with the platform's disk autoscaling; the autoscale
  trigger was not probed.
- Entitlements (OR01c, `GET /organizations/{slug}/entitlements`): `instances.orioledb`
  `hasAccess=true` on the Pro, Team and Free orgs; `pitr.available_variants`
  `pitr_7|pitr_14|pitr_28` on Pro and Team, empty on Free; `replication.etl`
  true on Pro and Team, false on Free.
- OR01d: on the heap control `CREATE EXTENSION orioledb` and `CREATE TABLE ...
  USING orioledb` fail (`access method "orioledb" does not exist` for the
  table); the extension is absent from `pg_available_extensions`.

## OR10 - a Free org creates an OrioleDB project

`POST /v1/projects` in the Free org with `postgres_engine: "17-oriole"` and no
compute size: 201, `ACTIVE_HEALTHY`, `postgres_engine` `17-oriole`,
`orioledb_version()` `OrioleDB public beta 14`, `shared_buffers` 224MB,
`orioledb.main_buffers` 224MB. An earlier assumption was Pro and up; the
changelog says Free, Pro, Team and Enterprise, and this call agrees with the
changelog (one call, one Free org).

## OR02 / OR03 - redundant writes

Unchanged-row `INSERT ... ON CONFLICT DO UPDATE` and `UPDATE ... FROM` batch,
the statements of `experiments/redundant-writes`. Medians of 3 reps, each on a
fresh fixture, checkpoint state unknown (no `CHECKPOINT`); `wal_fpi` was 0 in every
100,000-row cell and 2 in the 1,000,000-row plain heap cells. Cell = WAL bytes
across the transaction (`pg_current_wal_insert_lsn()` diff) / row versions by
`xmin` (n/a on an OrioleDB table) / `n_dead_tup` delta / table size after, bytes.
Columns: `oriole_oriole` is an OrioleDB table in the OrioleDB project (run C),
`oriole_heap` a heap table in the same project (runs A and B), `heap_heap` a heap
table in the heap control (run B).

100,000 rows:

| case | oriole_oriole | oriole_heap | heap_heap |
|---|---|---|---|
| merge_guarded_1pct | 59064 / n/a / 1000 / 8445952 | 240744 / 1000 / 1000 / 7733248 | 248312 / 1000 / 1000 / 7733248 |
| merge_guarded_identical | 120 / n/a / 0 / 8445952 | 120 / 0 / 0 / 7659520 | 120 / 0 / 0 / 7659520 |
| update_guarded_identical | 192 / n/a / 0 / 8445952 | 120 / 0 / 0 / 7659520 | 184 / 0 / 0 / 7659520 |
| update_plain_identical | 5786176 / n/a / 100000 / 8445952 | 25330048 / 100000 / 100000 / 15319040 | 25337536 / 100000 / 100000 / 15319040 |
| update_trigger_identical | 224 / n/a / 0 / 8445952 | 5616584 / 0 / 0 / 7659520 | 5616552 / 0 / 0 / 7659520 |
| upsert_guarded_1pct | 59088 / n/a / 1000 / 8445952 | 5857280 / 1000 / 1000 / 7733248 | 5864776 / 1000 / 1000 / 7733248 |
| upsert_guarded_identical | 224 / n/a / 0 / 8445952 | 5616512 / 0 / 0 / 7659520 | 5616560 / 0 / 0 / 7659520 |
| upsert_plain_identical | 5786200 / n/a / 100000 / 8445952 | 30946504 / 100000 / 100000 / 15319040 | 30954048 / 100000 / 100000 / 15319040 |
| upsert_plain_trigger_identical | 224 / n/a / 0 / 8445952 | 5616560 / 0 / 0 / 7659520 | 5616560 / 0 / 0 / 7659520 |
| upsert_prefiltered_1pct | 59064 / n/a / 1000 / 8445952 | 297048 / 1000 / 1000 / 7733248 | 304480 / 1000 / 1000 / 7733248 |
| upsert_prefiltered_identical | 48 / n/a / 0 / 8445952 | 184 / 0 / 0 / 7659520 | 120 / 0 / 0 / 7659520 |

1,000,000 rows (four cases per target; the heap-control column is run F, its
disk set to 8 GB first):

| case | oriole_oriole | oriole_heap | heap_heap |
|---|---|---|---|
| update_guarded_identical | 112 / n/a / 0 / 84459520 | 112 / 0 / 0 / 76562432 | 120 / 0 / 0 / 76562432 |
| update_plain_identical | 57872376 / n/a / 1000000 / 84459520 | 251145760 / 1000000 / 1000000 / 153124864 | 251220680 / 1000000 / 1000000 / 153124864 |
| upsert_guarded_identical | 160 / n/a / 0 / 84459520 | 56164640 / 0 / 0 / 76562432 | 56164712 / 0 / 0 / 76562432 |
| upsert_plain_identical | 57864400 / n/a / 1000000 / 84459520 | 309578424 / 1000000 / 1000000 / 153124864 | 309558040 / 1000000 / 1000000 / 153124864 |

Server execution time of the plain upsert, ms, median of 3 and (min-max); same
instance for the two columns, two independent runs each (A and B for
`oriole_heap`, A and C for `oriole_oriole`). `heap_heap` is not compared on
time: different Postgres build and architecture.

| rows | oriole_oriole | oriole_heap |
|---|---|---|
| 100000, run A / run B or C | 584 (559-675) / 534 (532-562) | 863 (862-870) / 826 (825-863) |
| 1000000, run A / run B or C | 5447 (5388-5548) / 5413 (5382-5467) | 9120 (8939-9716) / 8995 (8763-11526) |

Measured:

- An unchanged-row upsert or UPDATE on an OrioleDB table wrote `57.9` bytes of
  WAL per row (derived: 5,786,200 / 100,000; 57,864,400 / 1,000,000) against
  `309.5` on a heap table (derived: 30,946,504 / 100,000; 309,578,424 /
  1,000,000), roughly one fifth. The OrioleDB table's size did not change
  (8,445,952 bytes before and after at 100,000 rows); the heap table's doubled
  (7,659,520 to 15,319,040).
- Every guard that stopped the write on a heap table also left the OrioleDB
  table at about 0 bytes (`merge_guarded_identical` 120 on both;
  `upsert_prefiltered_identical` 48 against 120 to 184).
- The guarded upsert and the `UPDATE` suppress trigger, which lock every row on a
  heap table, wrote `56.2` bytes of WAL per row there (derived: 5,616,512 /
  100,000; 56,164,640 / 1,000,000) and 224 bytes in total on the OrioleDB table
  (160 at 1,000,000 rows). Whether OrioleDB takes row locks without logging
  them was not separated from the statement not reaching a row write; only
  the WAL figure is measured.
- With 1% of rows changed, the guarded upsert wrote 59,088 bytes on the
  OrioleDB table against 5,857,280 on heap, of which 5,616,512 is the lock
  cost of the unchanged rows above.
- `n_dead_tup` rose by the number of updated rows on the OrioleDB table too
  (100,000 after the plain statement), though its size did not move and a manual
  `VACUUM (VERBOSE)` printed no section for the table (`vacuum_visits_table` 0;
  only its TOAST relation). On OrioleDB tables that counter is a statistics
  number, not a count of retained row versions (see OR04).
- A manual `VACUUM` of the heap table after the plain statement wrote 1,110,614
  bytes of WAL and took 71 to 96 ms at 100,000 rows (8,894,972 to 11,102,428
  bytes, 375 to 747 ms at 1,000,000); on the OrioleDB table it took 7.2 to 8.5 ms and
  logged nothing for the table. The millisecond figures are ranges of per-cell medians; the
  per-cell min-max (from the artifacts) is wider: the heap plain-statement cells
  span 69.5 to 113.2 ms at 100,000 rows and 369.9 to 1,622.6 ms at 1,000,000,
  and the OrioleDB cells 6.2 to 10.3 ms.
  The heap and OrioleDB ranges do not overlap at either figure, but the ratio
  between them is not pinned down.
- Pre-filtering the batch, the `WHERE` guard on `UPDATE`, MERGE and the built-in
  `suppress_redundant_updates_trigger()` all ran on the OrioleDB table; the
  trigger cases wrote 224 bytes there against 5,616,552 on heap.
- On OrioleDB tables `EXPLAIN (ANALYZE, WAL)` and the LSN diff agree at these
  sizes (5,762,249 vs 5,786,200 bytes at 100,000 rows, the difference being the
  commit record and other background WAL). A development smoke at 10,000 rows
  with 1% changed (manual, not published) showed `EXPLAIN` WAL 0 against an LSN
  diff of 6,048, so for small OrioleDB writes read the LSN diff.

Heap-control disk (OR02 runs A, B, E): the 1,000,000-row plain upsert on the heap
control (2 GB disk at creation, OR01a) failed in every one of those runs, in
the first case: `could not extend file ...: No space left on device` (run A),
`Connection terminated unexpectedly` (runs B and E); the server went into
recovery, and the next case in the module failed with `econnrefused` or
`No space left on device`. In run E the two completed reps recorded
`pg_ls_waldir()` at 687,866,220 then 1,290,535,276 bytes and
`pg_stat_archiver.archived_count` 35 then 65 with `failed_count` 0 on a project
where `walg_enabled` is true (OR09a); on the OrioleDB project, where
`walg_enabled` is false, `archived_count` stayed 0 and the same statement
completed. WAL per statement was 303 to 312 MB, so retained WAL plus the
fixture exhausted a 2 GB disk. Run F set the control's disk to 8 GB first
(`POST /v1/projects/{ref}/config/disk`) and the same cases completed (3 reps,
0 fail). Not isolated: whether WAL archiving, `max_wal_size` or checkpoint
timing explains the retention, and whether an 8 GB disk would survive a
longer sequence.

## OR04 - ten all-row UPDATE rounds, and autovacuum

OR04a, 100,000 rows, autovacuum disabled by reloption (accepted on both
engines), ten plain `UPDATE ... FROM src` rounds. Run A for `oriole_oriole` and
`oriole_heap`, run D for `heap_heap`.

| | oriole_oriole | oriole_heap | heap_heap |
|---|---|---|---|
| table size before | 8445952 | 7659520 | 7659520 |
| table size after round 10 | 8445952 | 84148224 | 84148224 |
| index size after round 10 | 0 | 6668288 | 6668288 |
| `n_dead_tup` after round 10 | 1000000 | 999353 | 999353 |
| WAL bytes, round 1 / all ten rounds | 5786096 / 57860696 | 25330256 / 249307680 | 25337520 / 249329008 |
| size after `VACUUM` | 8445952 | 84148224 | 84148224 |
| `VACUUM FULL` | refused | ok, 7659520 | ok, 7659520 |

`VACUUM FULL` on the OrioleDB table: `orioledb table "t" does not support VACUUM
FULL`. With autovacuum off, the heap table grew from 7,659,520 to 84,148,224
bytes in ten rounds and an ordinary `VACUUM` did not shrink it; the OrioleDB
table did not grow.

OR04b (run A), same project, autovacuum on, one OrioleDB and one heap table of
100,000 rows, three all-row rounds, polled every 15 s for 181 s: both tables
showed `n_dead_tup` 300,000 at 0 s. The heap table's `autovacuum_count` became 1
at 45 s (`n_dead_tup` 0 afterwards, size 30,621,696 bytes against 7,659,520 at
the start). The OrioleDB table's `autovacuum_count` stayed 0 with `autoanalyze_count` 1;
its `n_dead_tup` fell to 0 anyway and its size stayed 8,445,952. Whether a
background worker acted on the OrioleDB table beyond the auto-analyze was not
separated.

## OR05 - pgbench

Scale 20 (2,000,000 accounts), tables built by SQL in one schema per target
(OR05 header), 30 s per run, 2 runs per cell in alternating target order after
a discarded 15 s warm-up. Clients: 12 (the session-mode pooler answered
`EMAXCONNSESSION ... max clients are limited to pool_size: 15` above 15 in a
smoke run (manual)). Each cell is: mean tps of the two runs (range) / server-side
mean statement time per transaction in ms, from `pg_stat_statements` deltas. No
transaction failed in any cell. Run A.

| script, clients | oriole_oriole | oriole_heap | heap_heap |
|---|---|---|---|
| tpcb_like (7 round trips), 12 | 212 (202-222) / 1.958 | 214.1 (207-221) / 2.051 | 208.6 (206-211) / 2.434 |
| tpcb_fn (1 round trip), 12 | 1205 (1059-1352) / 0.387 | 1278 (1248-1308) / 0.429 | 1092.8 (995-1190) / 0.723 |
| tpcb_fn, 4 | 466.3 (466.1-466.5) / 0.229 | 463.3 (462.9-463.6) / 0.265 | 401.8 (384.7-418.9) / 0.376 |
| select_only, 12 | 1625 (1572-1678) / 0.019 | 1517 (1462-1573) / 0.044 | 1508 (1506-1511) / 0.066 |

The `tpcb_like` cells sit at the round-trip bound: 12 clients over 7 round
trips of about 8 ms is about 214 per second (derived), the measured value for
all three targets. `tpcb_fn` went from 466 to 1205 tps between 4 and 12
clients on the OrioleDB table, 2.6x (derived) for 3x the clients. Between the two
tables of the same project (`oriole_oriole` vs `oriole_heap`) the two-run ranges
overlap for `tpcb_like`, for `tpcb_fn` at 12 clients and for `select_only` (by
1 tps); at 4 clients they do not overlap (466.1 to 466.5 against 462.9 to 463.6,
under 1% apart, derived). No difference between an OrioleDB and a heap table in one project is
resolvable at this run count (two runs of 30 s per cell, one size, three client
counts); the `select_only` means differ by about 7% (1625 vs 1517 tps) and their
ranges barely overlap. The
heap-control column differs from the others in Postgres build and
architecture as well (OR01b), and was not the same disk size. Table sizes after
all runs (OR05-sizes): `pgbench_accounts` 297,893,888 bytes on the OrioleDB
table, 273,080,320 and 273,121,280 on the two heap tables; `autovacuum_count` on
the three small tables was 0 on the OrioleDB table set and between 8 and 11 on
the heap table sets.

Not run: the vendor's 8xlarge TPC-C-derived benchmark, runs longer than 30 s,
more than 12 clients, a vantage inside the region.

## OR06 - feature battery and mixed access methods

Run A, a separate `scratch` OrioleDB project, one execution per statement.
Of 37 probes, 31 behaved as expected (ok, or for `fk_violation_enforced` the
violating row was refused) and 6 refused. Refused, verbatim:

| probe | server answer |
|---|---|
| `CREATE INDEX CONCURRENTLY` | `concurrent index creation is not supported for orioledb tables yet` |
| `SERIALIZABLE` transaction | `orioledb does not support SERIALIZABLE isolation level` |
| `VACUUM FULL` | `orioledb table "f_o" does not support VACUUM FULL` |
| `CLUSTER` | `orioledb tables does not support CLUSTER` |
| `ALTER TABLE ... SET ACCESS METHOD heap` | `changing access method is not supported for OrioleDB tables` |
| `ALTER TABLE ... SET ACCESS METHOD orioledb` (on an OrioleDB table) | `changing access method is not supported for OrioleDB tables` |

Accepted (ok): GIN on `jsonb` and `tsvector`, GiST on a range and a point, BRIN,
hash, expression, partial, unique-secondary and INCLUDE indexes; foreign keys
heap to OrioleDB and OrioleDB to heap; `BEFORE UPDATE` trigger; an RLS policy;
`REPEATABLE READ`; `FOR UPDATE SKIP LOCKED`; `TRUNCATE`; `UNLOGGED` and `TEMP`
tables; an OrioleDB partition of a partitioned table; `ADD COLUMN ... DEFAULT`,
`DROP COLUMN`, `ALTER COLUMN TYPE`; `REPLICA IDENTITY FULL`; a 1,000,000-byte
`text` value; a table with no primary key; `VACUUM`, `REINDEX`, `ANALYZE`; and
`CREATE INDEX ... USING hnsw` plus an ordered query on a `pgvector` column of an
OrioleDB table (the probe checks that the statements run without error, not the
result). The guide says non-B-tree index types run through an index access
method bridge; a development probe printed `NOTICE: index bridging is enabled
for orioledb table 'f_o'` for GIN (manual).

OR06b: a join across a heap and an OrioleDB table returned 100 rows; one
transaction inserting into both committed (1 row each), a second rolled back (still
1 row each). Transaction ids: `orioledb_get_current_oxid()` 504, type `bigint`;
`pg_current_xact_id()` 1292, type `xid8`; `age(datfrozenxid)` 563. That records
types and small values; nothing here exercised the 64-bit claim.

## OR07 - logical replication, Realtime, Data API (scratch OrioleDB project)

One sequence per table (3 INSERT, 2 UPDATE, 1 DELETE), OrioleDB table and heap
table side by side, run A.

- OR07a: `CREATE PUBLICATION` ok, `pg_create_logical_replication_slot(..., 'pgoutput')`
  ok, decode ok for both tables. Messages by first byte, identical for both:
  B 6, C 6, I 3, U 2, D 1, R 1. Slots left after cleanup: 0. No subscriber
  was attached, so a downstream Postgres subscriber and Replication/ETL are
  not measured.
- OR07b: both tables added to `supabase_realtime` ok; the channel joined
  (`Subscribed to PostgreSQL`); events received, OrioleDB table INSERT 3, UPDATE 2,
  DELETE 1 (6 of 6), heap table the same.
- OR07c: `GET /rest/v1/<table>` 200 and `POST` 201 on both after an explicit
  `GRANT` to `anon` (response body 40 bytes each).

## OR08 - converting a heap table with `ALTER TABLE ... SET ACCESS METHOD orioledb`

The guide text read 2026-10-10 says an OrioleDB project cannot be added to an
existing project; it does not mention per-table conversion. A manual probe
while developing OR06 showed the statement is accepted when the table is heap.

OR08 (run A, two fresh OrioleDB projects, one shape each):

- OR08a, empty heap table with a primary key: `ALTER TABLE` returned
  `Connection terminated unexpectedly`; the next connection succeeded 3 s later and
  `select count(*)` on the table worked; project status `ACTIVE_HEALTHY`.
- OR08b, heap table with a foreign key to an OrioleDB table: `ALTER TABLE`
  returned ok; the following `INSERT` returned `Connection terminated
  unexpectedly`; reconnected after 3 s, `select count(*)` ok.

Two recorded attempts (OR08a, OR08b), both ended the backend connection and
both were reachable again after 3 s. Earlier the same day, while developing
OR06, two other projects were probed by hand; those observations were not
saved (no psql output or log excerpt is in the evidence, so treat them as
unverified, n=1 per shape) and no tally is drawn from them. They suggested that
a converted table can leave the server in a crash loop (log lines about a
startup process terminated by a signal, `unable to start recovery workers`)
that a project restart did not clear. OR08 did not reproduce that: its two
recorded projects recovered, and the platform's log query returned no matching
rows for them within the module's window (`log_signal_lines` 0), so no
segfault or recovery-worker line is published. Not isolated: whether a
converted table can wedge the server, what separates a 3 s recovery from a
loop (table shape, a prior checkpoint, or timing), and the instance-level cause.
All four projects were deleted.

## OR09 - PITR

`GET /billing/addons` lists `pitr_7`, `pitr_14`, `pitr_28` for both projects.
`GET /database/backups`: OrioleDB project `walg_enabled` false,
`daily_backups_listed` 0; heap control `walg_enabled` true,
`daily_backups_listed` 1; `pitr_enabled` false on both.

`PATCH /billing/addons` with `{addon_type: "pitr", addon_variant: "pitr_7"}`:

- OrioleDB project: HTTP 400, `{"message":"Projects using the OrioleDB Technical
  Preview image do not support PITR addon."}`. The message says "Technical
  Preview"; the changelog says public beta.
- Heap control: HTTP 200; `pitr_enabled` read true 1 s after the first PATCH
  (that is the backups endpoint's flag, not a completed restore point).

No restore was attempted on either project. A development repeat on another
pair the same day (manual, not published) gave the same 400 and 200.

## OR11 - S3-mode settings on a hosted project (2026-10-21)

One OrioleDB project in the Pro org, default compute, `ap-southeast-1`,
created and deleted by the module; `run-2026-10-21T04-50-25-155Z`, published
in `out/2026-10-21/`. n = 1.

| read | value |
|---|---|
| `version()` / `orioledb_version()` | `PostgreSQL 17.6 on aarch64-unknown-linux-gnu` / `OrioleDB public beta 14` |
| `orioledb.s3_mode` | `off [postmaster]` |
| `orioledb.s3_host`, `s3_prefix`, `s3_region`, `s3_accesskey`, `s3_secretkey` | empty, all `[postmaster]` |
| `orioledb.s3_desired_size`, `s3_num_workers` | `10000 [sighup]`, `3 [postmaster]` |
| `archive_mode` / `archive_library` / `archive_command` | `off` / empty / `(disabled)` |
| `wal_level` | `logical` |
| `ALTER SYSTEM SET orioledb.s3_mode = on` as `postgres` | `refused: permission denied to set parameter "orioledb.s3_mode"` |
| Management API `GET /v1/projects/{ref}/config/database/postgres` | HTTP 200, 0 keys, no S3, archive or OrioleDB key |

The S3-mode settings exist on a hosted OrioleDB project and are off. The
hosted `postgres` role cannot change them, and the Management API's GET of the
Postgres config returned an empty object (0 keys), so it shows no S3 setting;
whether its update endpoint accepts one was not tried. Since beta17 the
OrioleDB source ignores `s3_mode` in builds without `IS_DEV=1`
("orioledb.s3_mode is only available in development builds (IS_DEV=1),
ignoring", `src/orioledb.c` at tag beta19; introduced in
https://github.com/orioledb/orioledb/commit/60b7e6310ed69d7684f2f8e5c283e9e99de8d30f).
This project ran OrioleDB public beta 14, which predates that gate, so the
refusal above is a role permission, not the build flag; supabase/postgres at
1bc542d builds beta19 without `IS_DEV=1` (wal-on-s3 raw notes, section 8).
What S3 mode does when it is on is measured on a local rig in
`experiments/wal-on-s3` (WS01).

## OR12 - go-tpc, 80 warehouses on `small` (2026-10-23, partial)

The cheapest cell where DBArena's published runs separate OrioleDB from heap
(`docs/research/2026-10-23-dbarena-orioledb.md`): `small`, 80 warehouses
(about 4x RAM), TPC-C-derived go-tpc with no think time, direct TLS. Two
projects in the Pro org, `ap-southeast-1`, `small`, disk set to gp3 20 GB
3000 IOPS 125 MiB/s on both, load generator github.com/supabase/go-tpc at
`885b859c2784abd122163600c3a119b6f15429ce`, run from this machine. Artifacts
in `out/2026-10-23/`: `run-2026-10-23T10-37-45-564Z` (environment),
`run-2026-10-23T10-38-17-717Z` (load), `run-2026-10-23T10-58-16-278Z` (sweep).
The run was stopped at the end of the day: only the 2- and 4-client cells of
the first pass completed, n = 1 each. No conclusion about the 1.47x DBArena
publishes for this cell can be drawn from it.

Creating the OrioleDB project (manual, 2026-10-23 about 10:33 UTC, `POST
/v1/projects` with `postgres_engine: "17-oriole"`): without `release_channel`
and with `"ga"` the API answered HTTP 400 `{"message":"No compatible image
exists for the selected database engine and release channel."}`; `"beta"`
answered HTTP 400 `{"message":"Organization does not have access to the beta
release channel."}`; `"preview"` created it. OR11 created an OrioleDB project
without the field on 2026-10-21. `lib/pair.ts` now sends `release_channel:
"preview"` (`OR_RELEASE_CHANNEL`).

Environment (OR12-env):

| read | OrioleDB project | heap project |
|---|---|---|
| `version()` | PostgreSQL 17.11 on x86_64-pc-linux-gnu | PostgreSQL 17.11 on x86_64-pc-linux-gnu |
| `orioledb_version()` | OrioleDB beta 19 | function does not exist |
| API `release_channel` / `postgres_engine` | `preview` / `17-oriole` | `ga` / `17` |
| `shared_buffers` / `orioledb.main_buffers` | 100MB / 512MB | 512MB / (none) |
| `default_table_access_method` | orioledb | heap |
| `select 1` median over the direct connection | 10.831 ms | 10.258 ms |

The build and architecture confound OR01b found on 2026-10-10 (17.6 aarch64
against 17.11 x86_64) is gone in this pair: both read 17.11 on x86_64. The
direct host is IPv6-only; this machine reached it through a tunnel interface,
at about 10 ms against the 7.1 to 7.8 ms OR05 measured to the pooler.

Load (OR12-prepare, `go-tpc tpcc prepare --warehouses 80 -T 12 --no-check
--dropdata`, both projects at once): OrioleDB 1111.2 s, heap 1058 s, exit 0
on both, 80 warehouse rows and 8,000,000 stock rows on both, every go-tpc
table `orioledb` (9) and `heap` (9) respectively. `pg_database_size()` after
the load: 8,000,200,807 bytes (OrioleDB), 8,492,291,763 (heap); mid-load it
read 11 MB on the OrioleDB project while its relations summed to 429 MB
(manual), so it is not a reliable size for an OrioleDB database while data
is being written. Cumulative `pg_stat_wal.wal_bytes` after the load:
6,339,930,044 (OrioleDB) and 12,011,796,323 (heap).

Sweep, client-side mode (DBArena's), after a discarded 600 s warm-up at 4
clients; each cell 120 s discarded then 300 s measured, both projects driven
at the same time. `tpm` is go-tpc's NEW_ORDER per minute:

| clients | OrioleDB tpm | heap tpm | NEW_ORDER avg ms (O / H) | round trip before/after ms (O / H) | node CPU busy % (O / H) | data-disk read/write IOPS (O / H) | WAL bytes (O / H) |
|---|---|---|---|---|---|---|---|
| 2 | 331.9 | 332.6 | 220 / 213.6 | 9.989-13.083 / 10.112-11.453 | 7.1 / 5 | 125/102 / 186/169 | 11,945,334 / 204,279,629 |
| 4 | 594.7 | 589 | 244.3 / 244.4 | 9.704-10.372 / 9.66-9.417 | 8.4 / 8.2 | 229/134 / 306/287 | 21,196,938 / 328,499,753 |

n = 1 per cell. Not run or not usable: 8 and 12 clients (both passes), and
the whole second pass. In the 8-client cell of the first pass the server
reset every connection to both projects at 11:30 UTC and the Go resolver then
answered `no such host` for both direct hosts (evidence in the artifact);
every later cell failed at connect. `dig` still resolved both names, so the
cause is on this machine's path (inference). The module now hands go-tpc the
IPv6 literal; a second sweep with that change was stopped by hand before its
first cell finished and wrote no artifact.

What the two cells show: at 2 and 4 clients both engines sit at the round-trip
bound. A NEW_ORDER in go-tpc's client-side mode is about 20 round trips
(BEGIN, seven statements, one stock UPDATE per order line, 5 to 15 lines, the
order-line INSERT and COMMIT; read from `tpcc/new_order.go`), and 20 x 10 ms
is close to the 213.6 to 244.4 ms averages measured (derived). tpm grew
1.79x (OrioleDB) and 1.77x (heap) for 2x the clients (derived), node CPU
stayed under 9% and data-disk IOPS under 310 against a 3000 provisioned. The
server was not the bound in either cell, so these cells cannot separate the
engines. DBArena's heap runs peaked at 4 clients in-region at 4344 to 4669 tpm,
so a server-side bound here would need 8 or more clients at this vantage, the
cells that did not run (inference). The planned separator, the same cells
with go-tpc `--stored-procs` (one round trip per transaction), did not run.

Measured differences that do not depend on the bound: the heap project wrote
17.1x (2 clients) and 15.5x (4 clients) the WAL bytes of the OrioleDB project
for the same tpm (derived from the table), and `pg_stat_database.blks_read`
was 0 on the OrioleDB project (its tables bypass shared buffers, as DBArena's
scenario notes) against 58,932 and 97,483 on heap.

Transaction ids (OR12-xid, before the warm-up and after the last cell of the
first pass; the window includes the failed cells' partial work):

| read | OrioleDB before | OrioleDB after | heap before | heap after |
|---|---|---|---|---|
| next xid (`pg_snapshot_xmax(pg_current_snapshot())`) | 1341 | 1402 | 41354 | 78122 |
| `orioledb_get_current_oxid()` | 40588 | 77213 | - | - |
| `age(datfrozenxid)` | 611 | 672 | 40624 | 77392 |
| `pg_stat_database.xact_commit` | 42366 | 86374 | 42490 | 86370 |

Over the same window the heap project's Postgres xid advanced 36,768 and
OrioleDB's own counter 36,625, while the OrioleDB project's Postgres xid
advanced 61 (derived). Writes to OrioleDB tables took ids from OrioleDB's
64-bit counter (`typedef uint64 OXid` in `include/orioledb.h` at tag beta19)
and not from the 32-bit Postgres xid, so they did not age `datfrozenxid`. The
OrioleDB source assigns a heap xid only when the transaction already has one
(`src/transam/oxid.c` at beta19), so a transaction that also writes a heap
table still takes a Postgres xid (source read, not measured). No wraparound
was driven.

## OR12 - the full client-side sweep (2026-10-26)

Same cell, method and go-tpc commit as 2026-10-23, on a fresh pair: two
projects in the Pro org, `ap-southeast-1`, `small`, both disks set to gp3
20 GB 3000 IOPS 125 MiB/s by OR12-env, created by a manual `POST
/v1/projects` with the body `lib/pair.ts` sends (`release_channel`
`preview` on the OrioleDB project) and one shared password so that separate
module runs could reuse them, deleted by hand afterwards. Vantage: this
machine (laptop vantage), direct TLS over IPv6 through a tunnel interface,
about 7 to 9 ms round trip; other agents ran live work from the same machine
during the run. Artifacts in `out/2026-10-26/`:
`run-2026-10-26T06-09-09-609Z` (environment and load) and
`run-2026-10-26T06-28-26-923Z` (warm-up, both passes, transaction ids). All
16 cells finished with exit 0 and 0 errors.

Environment (OR12-env): the OrioleDB project read PostgreSQL 17.11 on
x86_64-pc-linux-gnu and OrioleDB beta 19, `shared_buffers` 100MB,
`orioledb.main_buffers` 512MB; the heap project read PostgreSQL 17.11 on
aarch64-unknown-linux-gnu, `shared_buffers` 512MB. The architecture confound
is back, the other way round from OR01b on 2026-10-10: every cross-project
figure below compares an x86_64 OrioleDB server with an aarch64 heap server.
`select 1` median: 7.404 ms (OrioleDB), 8.019 ms (heap).

Load (OR12-prepare, both at once): OrioleDB 993.3 s, heap 623 s, exit 0, 80
warehouse rows and 8,000,000 stock rows on both, 9 go-tpc tables per engine.
Relations after the load: 8255127552 bytes (OrioleDB), 8477999104 (heap).
Cumulative `pg_stat_wal.wal_bytes`: 6338655370 (OrioleDB), 14144034096
(heap).

Sweep, after a discarded 600 s warm-up at 4 clients (exit 0 on both); each
cell 120 s discarded then 300 s measured, both projects at the same time.
`tpm` is go-tpc's NEW_ORDER per minute; ratio is OrioleDB tpm over heap tpm
(derived):

| clients | pass | OrioleDB tpm | heap tpm | ratio | NEW_ORDER avg ms (O / H) | rtt before ms (O / H) | node CPU busy % (O / H) | WAL bytes (O / H) |
|---|---|---|---|---|---|---|---|---|
| 2 | 1 | 438.6 | 412.1 | 1.06 | 168.2 / 175.5 | 7.037 / 7.543 | 5 / 7.4 | 15838563 / 236223777 |
| 4 | 1 | 851.1 | 797.1 | 1.07 | 172.2 / 180 | 7.087 / 7.739 | 8.4 / 11.1 | 30324671 / 425049847 |
| 8 | 1 | 1564.6 | 1460.9 | 1.07 | 184.8 / 197.6 | 7.654 / 8.095 | 12.7 / 17.7 | 56433500 / 678982792 |
| 12 | 1 | 2324.9 | 2133.6 | 1.09 | 189.5 / 201.9 | 7.989 / 7.652 | 20.5 / 25.8 | 82605003 / 858834291 |
| 2 | 2 | 431.6 | 404.9 | 1.07 | 166.8 / 178.3 | 7.279 / 7.707 | 5.1 / 7.1 | 15688397 / 213712245 |
| 4 | 2 | 838.3 | 812.4 | 1.03 | 171.9 / 176.6 | 7.142 / 8.15 | 7.3 / 11.3 | 30623236 / 422642480 |
| 8 | 2 | 1657.2 | 1513 | 1.1 | 177.4 / 188.9 | 7.51 / 7.733 | 14.7 / 19.8 | 58747193 / 681981287 |
| 12 | 2 | 2411 | 2163.5 | 1.11 | 181.9 / 199.5 | 9.145 / 7.904 | 22.2 / 25.7 | 85986644 / 848354845 |

What the sweep shows:

- Both engines stay at the round-trip bound through 12 clients. From 2 to 12
  clients (6x) tpm grew 5.30x on OrioleDB (438.6 to 2324.9, pass 1) and
  5.17x on heap (412.1 to 2133.6) (derived), NEW_ORDER average latency rose
  21.3 ms (OrioleDB) and 26.4 ms (heap) over that range (pass 1, derived),
  and node CPU stayed at or under 25.8%. Neither sweep peaked and fell, the
  shape DBArena's in-region heap runs show at 8 clients (4344 to 4669 tpm at
  4, 1292 to 1461 at 8; research doc). This vantage did not reach a
  server-side bound, so DBArena's 1.47x for this cell is neither reproduced
  nor contradicted.
- OrioleDB was ahead in 8 of 8 cells, by 1.03x to 1.11x (derived); the
  ratio was 1.07 to 1.11 at 8 and 12 clients and 1.03 to 1.07 at 2 and 4.
  The tpm gap follows the lower NEW_ORDER average latency (4.7 to 17.6 ms
  lower per transaction, derived), which at a round-trip bound is
  per-statement server time; with the x86_64 vs aarch64 confound above, the
  run cannot say how much of that is the engine (not separated).
- Heap wrote 9.9x to 14.9x the WAL bytes of OrioleDB per cell (derived),
  falling as clients rose; per committed transaction about 2.8 to 3.1 kB on
  OrioleDB against 33.9 to 48.2 kB on heap (derived from `wal_bytes` and
  `xact_commit`). `blks_read` was 0 in every OrioleDB cell and 58,169 to
  346,994 on heap.

Transaction ids (OR12-xid, before the warm-up and after pass 2):

| read | OrioleDB before | OrioleDB after | heap before | heap after |
|---|---|---|---|---|
| next xid (`pg_snapshot_xmax(pg_current_snapshot())`) | 1264 | 1402 | 41320 | 195184 |
| `orioledb_get_current_oxid()` | 40495 | 206688 | - | - |
| `age(datfrozenxid)` | 534 | 672 | 40590 | 194454 |
| `pg_stat_database.xact_commit` | 41961 | 233535 | 42174 | 219228 |

Over the window the OrioleDB project's Postgres xid advanced 138 while its
OrioleDB counter advanced 166,193; the heap project's xid advanced 153,864
(derived). Same reading as 2026-10-23, at about 4x the transaction count.

## OR14 - which transaction id a write takes (2026-10-26)

Artifact `out/2026-10-26/run-2026-10-26T06-10-33-821Z`, the OrioleDB project
of the 2026-10-26 pair, before its go-tpc load. The launch post's claim, read
2026-10-26: "OrioleDB uses 64-bit transaction IDs (XIDs) by default, so it
avoids Postgres's wraparound problem." The guide
(https://supabase.com/docs/guides/database/orioledb) makes no
transaction-id claim; it lists `orioledb.xid_buffers` among its settings.

`orioledb_get_current_oxid()` is `bigint`; `pg_current_xact_id_if_assigned()`
is `xid8` (OR14a). One transaction per row, one single-row INSERT per table:

| write to | Postgres xid in the transaction | next xid before -> after | oxid before -> in the transaction |
|---|---|---|---|
| OrioleDB table | null | 1179 -> 1179 | 407 -> 408 |
| heap table | 1179 | 1179 -> 1180 | 409 -> 410 |
| both | 1180 | 1180 -> 1181 | 411 -> 412 |

A write that touches only OrioleDB tables took no Postgres xid; a write to a
heap table took one, alone or alongside an OrioleDB write. On a hosted
OrioleDB project wraparound pressure therefore comes from heap writes only,
and the catalog and every heap table still use 32-bit xids (inference from
the three rows). The oxid also advanced in the heap-only transaction. The
counter's width is its SQL type, not a measurement past 2^32; no wraparound
was driven.

## OR16 to OR21 - local Docker follow-ups (2026-12-24)

Artifacts `out/2026-12-24/run-2026-12-24T08-54-38-641Z` (OR16, OR17, OR18,
OR19, OR21: 11 pass, 0 fail, 24 info) and `run-2026-12-24T09-00-55-418Z`
(OR18 again after a probe fix: 6 pass). Rig: `lib/local-rig.ts`, the public
image `supabase/postgres:17.11.0.032-orioledb` pinned by digest (server
17.11, `OrioleDB 1.10.3`), one or two containers on this Mac's Docker, no
managed project. Every number below is from this image on this rig; nothing
here was measured on a hosted project.

OR16, anti-wraparound autovacuum. `autovacuum_freeze_max_age = 100000`,
naptime 5 s, one OrioleDB table and one heap table of 10,000 rows each, then
200,000 heap-only transactions (next xid advanced 200,001):

| read | OrioleDB table | heap table |
|---|---|---|
| `relfrozenxid` before -> after | 0 -> 0 | 989 -> 201054 |
| `age(relfrozenxid)` before | 2147483647 | 51 |
| `autovacuum_count` after | 0 | 1 |
| explicit `VACUUM (FREEZE)` | ok, vacuums only its TOAST relation | ok, `relfrozenxid` -> 201055 |

The heap table's wraparound autovacuum ran within 9 s of the burn;
`age(datfrozenxid)` fell from 309 to 2. The OrioleDB table carries
`relfrozenxid = 0` (InvalidTransactionId), autovacuum never picked it, and it
did not hold `datfrozenxid` back. A monitoring query of the form
`max(age(relfrozenxid))` over `pg_class` reports 2147483647 for every
OrioleDB table, the value a wraparound alert reads as "at the limit" (from
the OR16b row; no alerting tool was run against it).

OR17, does a sequence give an OrioleDB-only write a Postgres xid. 200
transactions per variant on one connection (fresh1/fresh100: 40, a new
connection each), counted with `pg_current_xact_id_if_assigned()` before
COMMIT:

| variant | transactions holding a Postgres xid |
|---|---|
| OrioleDB, key from the client (control) | 0 of 200 |
| OrioleDB, `serial` | 7 of 200 (txn 1, 34, 67, ...) |
| OrioleDB, `identity` | 7 of 200 (same positions) |
| OrioleDB, client key + explicit `nextval()` | 7 of 200 (same positions) |
| OrioleDB, `serial` with `CACHE 100` | 2 of 200 (txn 1, 101) |
| OrioleDB, `serial`, new connection per txn | 2 of 40 |
| OrioleDB, `serial CACHE 100`, new connection per txn | 40 of 40 |
| heap, `serial` | 200 of 200 |

Every 33rd `nextval()` (and every cache refill) took a Postgres xid inside an
otherwise OrioleDB-only transaction. The spacing matches Postgres WAL-logging
a sequence once per 32 pre-logged values: `#define SEQ_LOG_VALS 32`, and
`nextval_internal()` calls `GetTopTransactionId()` whenever it WAL-logs
(`src/backend/commands/sequence.c` on REL_17_STABLE, read 2026-12-24). A sequence therefore keeps a small
xid consumption on OrioleDB tables, and `CACHE n` with short-lived
connections makes it one per transaction. This refines OR14 (2026-10-26),
which used client-supplied keys only.

OR18, logical replication from an OrioleDB publisher to a heap subscriber
(both containers on the same image): initial copy ready in 0.5 s
(`or18_h=r,or18_o=r` on the re-run); INSERT/UPDATE/DELETE, a primary-key
change (5 -> 5005) and a 640,000-byte TOAST-size value all arrived with equal
md5 on both tables within 0.5 s; TRUNCATE on the publisher emptied both
subscriber tables. No difference between the OrioleDB table and the heap
control in any step. The first run's `rel_states` read failed on the probe's
own SQL (`text || "char"`), fixed with `srsubstate::text`.

OR19, a 20,000-row transaction with `logical_decoding_work_mem = 64kB`,
subscription `streaming = off` and `on`: in both, the subscriber had 0 rows
before COMMIT and all 20,000 per table within 0.6 s after; the slot reported
`spill_txns 2`, `spill_bytes 13,120,000` and `stream_txns 0` in both arms.
So `streaming = on` did not stream this transaction; it spilled to disk as
with `off` (from the slot counters).

Follow-up the same day (#445): with `OR19_SET=heap` and `OR19_SET=oriole`
(one table in the publication and the transaction;
`run-2026-12-24T09-15-58-070Z`, `run-2026-12-24T09-16-17-567Z`) every arm
again spilled (`spill_txns 1`, `spill_bytes 6,560,000`, `stream_txns 0`),
heap-only included. `scripts/stream-ab.sh` then decoded the same heap-only
20,000-row transaction through a pgoutput slot read with `proto_version 4,
streaming on` (one container, `logical_decoding_work_mem = 64kB`):

| publisher | `shared_preload_libraries` | spill_txns | stream_txns | stream_count | stream_bytes |
|---|---|---|---|---|---|
| `postgres:17` (17.11, Debian build) | (none) | 0 | 1 | 100 | 6,560,000 |
| OrioleDB image, as shipped | `orioledb,pg_stat_statements,...` | 1 | 0 | 0 | 0 |
| OrioleDB image, `orioledb` not preloaded | `pg_stat_statements` | 0 | 1 | 100 | 6,560,000 |

With the `orioledb` library loaded, no transaction is streamed before
COMMIT, heap or OrioleDB: a large transaction spills to the publisher's
disk and the subscriber receives it only at COMMIT, whatever the
subscription's `streaming` setting. The same binary streams once the library
is not preloaded, so the cause is in the extension, not in the patched
server build (which code path disables it was not read).

OR21, base backup + WAL archive + restore to a target time: `pg_basebackup`
40 MB, markers 1A..5A before the target time and B rows after; the restored
server (3.2 s to finish recovery, `orioledb recovery finished` in its log)
held `0seed,1A..5A` and no B row in both the OrioleDB table and the heap
control. Point-in-time recovery of an OrioleDB table works on this image
with plain Postgres archiving; the hosted PITR add-on (OR09) is a separate
question and was not re-run.

## What this experiment did not do

- Compute sizes other than `small`; regions other than `ap-southeast-1`; one
  Pro org, one Free org.
- The 8xlarge TPC-C-derived benchmark behind the 1.8x claim; any run longer
  than 30 s; secondary indexes in OR02 to OR04; long-running readers.
- The 64-bit transaction id claim beyond OR12's counter readings and OR14's
  per-transaction reading (no wraparound driven).
- Not run on 2026-10-26 (stopped for budget after the client-side sweep):
  PITR (OR09's add-on call was not re-run on the `preview` image, so whether
  it still answers 400 is unknown, and no restore of an OrioleDB table was
  attempted); the logical-replication subscriber (OR13 written, never run
  against a project); OR12's `--stored-procs` separator and its `after`
  phase; the optional same-project heap-default database that would remove
  the x86_64 vs aarch64 confound; Replication/ETL pipelines; Realtime with
  RLS.
- An in-region runner for OR12 (no usable cloud credentials for one), so
  no OR12 cell reached a server-side bound.
- A checkpoint-controlled WAL comparison (the hosted role cannot checkpoint).
- Why the heap control's 2 GB disk filled (the WAL-retention explanation is
  not isolated), and whether a converted table can wedge the server (OR08).
