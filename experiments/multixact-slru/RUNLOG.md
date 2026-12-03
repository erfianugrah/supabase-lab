# multixact-slru - RUNLOG

Local only: throwaway containers on one Docker Desktop VM, no managed project,
no PAT, no tofu state, no cloud spend. README.md has the question and the
method; this file is the per-run record. Measured values are separated from
what the public documents and the PostgreSQL source say; anything not run is
labelled "not measured". Version strings come from tool output in the run
session (`docker info`, `select version()`, `pgbench --version`), not from
recall.

## Prior-art ledger (searching-prior-art sweep, 2026-12-03, before the arms were designed)

| store | hits | what it settles |
|---|---|---|
| supabase-lab `AGENTS.md` and every `experiments/*/RUNLOG.md` (`rg -n -i 'multixact\|slru\|for key share\|for share\|mxid'`; second pass `pg_stat_slru\|subtrans\|savepoint`) | `upgrade-integrity` RUNLOG: `mxid_age 0` as an upgrade sanity cell; `sqlite-edge-compare` RUNLOG: SAVEPOINT in a different system | nothing on MultiXact creation, SLRU counters or row-lock modes. |
| `experiments/auth-users-locks` (AL01-AL03, validated 2026-09-08) | RUNLOG read in full | table-level lock modes of DDL on `auth.users` (ADD CONSTRAINT takes `ShareRowExclusiveLock`; NOT VALID plus VALIDATE does not block a sign-in-shaped UPDATE). Row-level locks, MultiXacts and SLRU are not touched. This experiment starts where that one stops: the row lock a foreign-key INSERT takes on the referenced row. |
| lexicanum (`rg -l -i 'multixact\|slru\|for key share\|for share' ~/lexicanum/src/content/docs`) | 3 files, all false positives ("shareability", "shared address space", ZFS) | the published `supabase-auth-users-locks` page carries no row-lock or MultiXact text (`rg` on it for `key share\|for update\|multixact` returned nothing). |
| session history (`search_messages`, `search_ledger`, `semantic_search`) | only this task's own prompt; ledger empty; semantic hits are pg-analyser code edits (multixact wraparound finding) | no earlier measurement. |
| board (`vkctl match "multixact slru"`) | the card for this experiment and the pg-analyser small-detectors card that will consume its facts | no duplicate work. |
| vendor docs (docs.erfi.io mirror of the PostgreSQL "current" docs, plus postgresql.org pages for 15 and 17 through a page fetch) | read, see "Document-side claims" | defaults, context and names; every one is re-read against the running images (MX00). |
| vendor source (`postgres/postgres` tag `REL_17_11`, `heapam.c`, `heapam_visibility.c`, `multixact.c`, downloaded 2026-12-03) | read, see MX01 and MX06 | the code path that explains the waits; source-read, not profiled. |

## Setup shared by every module

Vantage: Docker Desktop on an Apple M5 Mac (`docker info`: server 29.10.1,
kernel 7.0.14-linuxkit, 10 CPUs, 8,214,786,048 bytes for the VM; macOS 27.2.1
from `sw_vers`), linux/arm64 images (all PostgreSQL builds report
`aarch64-unknown-linux-gnu`). The VM was not otherwise idle: 10 containers
belonging to other work were running at launch and the host load average read
20 to 27. That load is why every number below carries its spread and why arms
alternate. Each arm's row also records `/proc/loadavg` of the VM before each
run (1-minute value): 4.3 to 39.9 across the 177 arm-runs below.

Containers: `lab365-*`, published on 127.0.0.1 only, server `--memory 2g
--memory-swap 2g` (`docker inspect` of a container created with those flags:
Memory 2147483648, MemorySwap 2147483648, NanoCpus 0), pgbench client `--memory 1g` in a second container sharing
the server's network namespace (`--network container:<server>`, so the load
generator talks over loopback inside the VM). No CPU limit. Ports 55461 and
55462 of the assigned 55461-55469 were held by another session's container at
run time, so the experiment used 55463 and up and refuses any port that
already answers. Only containers created by this experiment were removed, by
name; none was left behind (`docker ps -a --filter name=^lab365-` empty after
each run).

Images, pinned by digest in `lib/rig.ts`:

| key | image | server_version (select) |
|---|---|---|
| stock17 | `postgres:17@sha256:b8faeff7712663c2773a190181e1246e37e364b887611c04658c28b44e2408fe` | 17.11 (Debian 17.11-1.pgdg13+2) |
| supa17 | `supabase/postgres:17.11.0.004@sha256:06ddc7962e11ab0f4f0334fd05671e97c30ea202f6e6a7113800bd3d6e416108` | 17.11 |
| stock15 | `postgres:15@sha256:1aac5b49cefd627f02816141ca4ad012d6cc19460dfe02a9b5168a105be3fc53` | 15.19 (Debian 15.19-1.pgdg13+2) |
| supa15 | `supabase/postgres:15.19.0.004@sha256:1aabcd9cfb8a58ecde50a6092b207bcbb5f6bdc45546fde35cfda5d3ab39c065` | 15.19 |

The stock digests are what the `postgres:17` and `postgres:15` tags resolved
to in the local image store on 2026-12-03; the tags will move. The Supabase
digests are the ones `pg-minor-17-11` pins. The pgbench client in every arm is
`pgbench (PostgreSQL) 17.11 (Debian 17.11-1.pgdg13+2)` from the stock17 image
(MX00 cell `pgbench_client`). The `toolVersions.pgbench` field in the artifacts
is the HOST's pgbench (19.0) and was not used for any run.

The workload ("batch"): one transaction of 10 child-row INSERTs, each followed
by a client-side `\sleep 1 ms` (the application's round trip), referencing one
of `hot` parent rows (`hot=1` unless an arm says otherwise); 64 pgbench clients,
4 threads, simple query protocol. With no lock at all a batch takes about
12 to 16 ms (the 51 closed-loop control runs: per-run p50 from 11.5 to 18.9 ms), the same order as the 15 ms
baseline of the production report this models. What takes a lock on the parent
row is the arm: the foreign key (the RI trigger's FOR KEY SHARE), an explicit
`SELECT 1 FROM parent WHERE id = :p FOR SHARE`, or nothing. "Parent update"
arms add a second script, `UPDATE parent SET hits = hits + 1 WHERE id = :p` in
its own autocommit transaction, at 9 batches to 1 update unless stated. Scripts:
`lib/workload.ts` (`batchScript`, `updScript`), unit-tested.

Run protocol: fresh tables before every run (so no earlier run's
multixact-bearing tuples remain), autovacuum off on the four lab tables (storage
parameter; a vacuum pass would clean the hot row's version chain and read
multixact members itself; the effect of autovacuum on this workload is not
measured), 5 s warm-up with the same scripts, `CHECKPOINT`, counters read,
`pg_stat_reset_slru(NULL)`, 20 s measured with pgbench `-l`, SLRU counters
read before the closing `CHECKPOINT`. The pgbench sessions run with
`synchronous_commit=off` except MX01 group D: with it on, the first smoke run
spent most active time in `LWLock:WALWrite` / `IO:WalSync` (fsync on the VM
disk) and buried the effect under test. n runs per arm (3 unless stated),
alternating across arms. Each cell is "median (min-max)" over the runs; a ratio
cell is the median and range of per-run pairs (run i of one arm over run i of
the other, adjacent in time).

What a run reads: batch latency is the exact percentile of the `-l` log (field
3, microseconds; PostgreSQL docs, pgbench "Per-Transaction Logging": "the
transaction's elapsed time, in microseconds"), nearest rank, over every batch
logged in a run's window. MultiXact ids created are the delta of `mxid_age('1'::xid)` (the next
multixact id minus 1) over the window, cross-checked against
`pg_control_checkpoint().next_multixact_id` after a CHECKPOINT on each side;
the run is flagged when they differ by more than 1 (none was flagged).
Members created come from `next_multi_offset`. SLRU blocks are `pg_stat_slru`
deltas ("member blocks" = `blks_hit + blks_read` of the multixact member SLRU).
Where backends wait is `pg_stat_activity` sampled every 100 ms
(`backend_type = 'client backend'`, state `active`; share of active samples).
"Work happened" is checked: committed child rows minus the rows the log says
completed (`rows_diff`) was 0 in every run of every table below, and no run had
a failed transaction.

Artifacts (redacted copies, each with a `.facts.md` beside it), in
`out/2026-12-03/`:

| run | modules | artifact |
|---|---|---|
| 1 | MX00, MX01 (n = 3) | `run-2026-12-03T06-15-53-848Z.json` |
| 2 | MX02 (n = 5, five buffer levels) | `run-2026-12-03T06-37-44-945Z.json` |
| 3 | MX03 (n = 3) | `run-2026-12-03T06-51-08-771Z.json` |
| 4 | MX04 (n = 3) | `run-2026-12-03T07-00-11-688Z.json` |
| 5 | MX02 repeat on default, x16 and the control (n = 10) | `run-2026-12-03T07-12-02-273Z.json` |
| 6 | MX06 (n = 3) and MX05 (skipped) | `run-2026-12-03T07-24-58-675Z.json` |

The artifact's `labCommit` is the repo HEAD underneath the run (this experiment
was uncommitted), and its `region` field is the harness default; neither says
anything about the run. Short smoke runs (6 s windows, n = 1) made while
building the modules are in the gitignored `evidence/`, are unpublished and are
not quoted, except that they decided which arms to build.

## Document-side claims and how each was checked

| claim | source | label | run result |
|---|---|---|---|
| PG17 has `multixact_member_buffers` (default 32) and `multixact_offset_buffers` (default 16), 8 kB blocks, "can only be set at server start" | PostgreSQL `runtime-config-resource` page (docs.erfi.io mirror, "current" docs, read 2026-12-03) | doc-verified, then run | MX00: both exist on stock17 and supa17 with default 32 / 16, context `postmaster`, min 16, max 131072; absent on stock15 and supa15 |
| `pg_stat_slru` has one row per SLRU; PG17 names are lower case with underscores (`multixact_member`, `multixact_offset`, `subtransaction`, `transaction`); PG15 names are CamelCase (`MultiXactMember`, `MultiXactOffset`, `Subtrans`, `Xact`) | PostgreSQL 17 `pg_stat_reset_slru` text (mirror) and the 15 page (page fetch, summarised by a fetch model; the 17 page was truncated before the view) | doc-cited-not-tested for 15, doc-verified for the mirror's current docs | MX00: names measured on all four images, as stated. `pg_stat_reset_shared('slru')` does not exist on 15.19 (`ERROR: unrecognized reset target: "slru"`, probe on the stock15 image); `pg_stat_reset_slru(NULL)` works on all four |
| MultiXact wait events in PG17: `MultiXactGen`, `MultiXactMemberBuffer`, `MultiXactMemberSLRU`, `MultiXactOffsetBuffer`, `MultiXactOffsetSLRU`, `MultiXactTruncation`, and IPC `MultixactCreation` | PG17 monitoring page (page fetch) | doc-cited | MX00: `pg_wait_events` on 17.11 lists exactly those seven names (stock17 and supa17); the view does not exist on 15 |
| FOR KEY SHARE does not block FOR NO KEY UPDATE or a non-key UPDATE; FOR SHARE blocks UPDATE, DELETE and FOR NO KEY UPDATE | PostgreSQL `explicit-locking` page (mirror, read 2026-12-03) | doc-verified, then run | MX00: an UPDATE over a FOR KEY SHARE holder returned in 1 to 3 ms and left a multixact of `keysh,nokeyupd`; MX01 `b_share`: the UPDATE script waited (`Lock:tuple` 98% of active samples, update p95 4,521 ms) |
| The Supabase custom Postgres config page lists no multixact setting | Supabase "Customizing Postgres configs" (mirror of `supabase/supabase` docs at HEAD, read 2026-12-03; no occurrence of `multixact` anywhere in the mirrored Supabase docs) | doc-cited-not-tested | MX05 is a scaffold and did not run against a project |

## MX00 - what the images are, and what the generator puts in a MultiXact (run 1, one pass per image)

One container per image, one at a time. Read-only apart from scratch tables.
`pg_get_multixact_members()` and `heap_tuple_infomask_flags()` (pageinspect)
read the parent tuple's `xmax` and its members while two sessions hold row
locks, so the claim "a foreign-key INSERT leaves a MultiXact of `keysh`
members" is read off the tuple, not inferred from a counter.

| | postgres:17 | supabase/postgres:17.11.0.004 | postgres:15 | supabase/postgres:15.19.0.004 |
|---|---|---|---|---|
| server_version | 17.11 (Debian 17.11-1.pgdg13+2) | 17.11 | 15.19 (Debian 15.19-1.pgdg13+2) | 15.19 |
| multixact_member_buffers | 32 8kB default 32, postmaster, min 16, max 131072 | 32 8kB default 32, postmaster, min 16, max 131072 | absent | absent |
| multixact_offset_buffers | 16 8kB default 16, postmaster, min 16, max 131072 | 16 8kB default 16, postmaster, min 16, max 131072 | absent | absent |
| subtransaction_buffers | 32 8kB default 0, postmaster, min 0, max 131072 | 32 8kB default 0, postmaster, min 0, max 131072 | absent | absent |
| pg_stat_slru row names | commit_timestamp, multixact_member, multixact_offset, notify, other, serializable, subtransaction, transaction | commit_timestamp, multixact_member, multixact_offset, notify, other, serializable, subtransaction, transaction | CommitTs, MultiXactMember, MultiXactOffset, Notify, other, Serial, Subtrans, Xact | CommitTs, MultiXactMember, MultiXactOffset, Notify, other, Serial, Subtrans, Xact |
| MultiXact wait events (pg_wait_events) | MultixactCreation, MultiXactGen, MultiXactMemberBuffer, MultiXactMemberSLRU, MultiXactOffsetBuffer, MultiXactOffsetSLRU, MultiXactTruncation | MultixactCreation, MultiXactGen, MultiXactMemberBuffer, MultiXactMemberSLRU, MultiXactOffsetBuffer, MultiXactOffsetSLRU, MultiXactTruncation | pg_wait_events absent | pg_wait_events absent |
| settings not at built-in default | 15 | 64 | 15 | 65 |
| shared_buffers | 16384 8kB [configuration file] | 16384 8kB [configuration file] | 16384 8kB [configuration file] | 16384 8kB [configuration file] |
| max_connections | 100 [configuration file] | 100 [default] | 100 [configuration file] | 100 [default] |
| wal_level | replica [default] | logical [configuration file] | replica [default] | logical [configuration file] |
| synchronous_commit | on [default] | on [default] | on [default] | on [default] |
| autovacuum | on [default] | on [default] | on [default] | on [default] |
| shared_preload_libraries |  [default] | pg_stat_statements, pgaudit, plpgsql, plpgsql_check, pg_cron, pg_net, pgsodium, auto_explain, pg_tle, plan_filter, supabase_vault [configuration file] |  [default] | pg_stat_statements, pgaudit, plpgsql, plpgsql_check, pg_cron, pg_net, pgsodium, timescaledb, auto_explain, pg_tle, plan_filter, supabase_vault [configuration file] |

| mechanism check | postgres:17 | supabase/postgres:17.11.0.004 | postgres:15 | supabase/postgres:15.19.0.004 |
|---|---|---|---|---|
| new multixact ids after the first session's FK insert | 0 | 0 | 0 | 0 |
| new multixact ids after a second session's FK insert on the same parent | 1 | 1 | 1 | 1 |
| parent tuple xmax is a multixact (infomask HEAP_XMAX_IS_MULTI) | yes | yes | yes | yes |
| members (lock modes) of that multixact | keysh,keysh (2) | keysh,keysh (2) | keysh,keysh (2) | keysh,keysh (2) |
| session 1 (already a locker) inserts again inside SAVEPOINT s1: new multixact ids | 0 | 0 | 0 | 0 |
| then inside SAVEPOINT s2: new multixact ids | 0 | 0 | 0 | 0 |
| FK insert holder, then SELECT FOR SHARE: members | keysh,sh (2) | keysh,sh (2) | keysh,sh (2) | keysh,sh (2) |
| FK insert holder, then non-key UPDATE: wait ms | 3 | 1 | 2 | 2 |
| FK insert holder, then non-key UPDATE: members | keysh,nokeyupd (2) | keysh,nokeyupd (2) | keysh,nokeyupd (2) | keysh,nokeyupd (2) |

- The PG17 images carry `multixact_member_buffers` (default 32 blocks) and
  `multixact_offset_buffers` (default 16 blocks), context `postmaster`, so a
  change needs a server restart. The PG15 images carry neither: on PG15 the
  SLRU sizes are not settings (the compile-time constants were not read in this
  run, so their values are not stated).
- `pg_stat_slru` row names differ by major: lower case with underscores on
  17.11, CamelCase on 15.19. Anything that matches rows by name (an alert, a
  detector) needs both spellings.
- One FK-style lock holder is a plain xid; the second distinct holder is what
  creates the MultiXact (0 new ids, then 1). A holder that is already a member
  and inserts again inside a savepoint creates none (0, 0) on all four images.
  MX01 repeats this under load, with the first lock taken inside a savepoint.
- A non-key UPDATE of the parent row does not wait for FOR KEY SHARE holders
  (1 to 3 ms) and leaves a MultiXact of `keysh,nokeyupd`; SELECT FOR SHARE
  alongside an FK holder gives `keysh,sh`.
- The Supabase images start with 64 (17) and 65 (15) settings at a non-built-in
  source against 15 on the stock images; MX04 lists the values that differ.
  `shared_buffers` reads `16384 8kB` (128 MB) on all four, `max_connections`
  100.

## MX01 - generator (run 1, n = 3, stock postgres:17 at defaults, 64 clients, hot=1)

16 arms in four groups (A no parent update, B parent update at 9:1, C
rate-limited with pgbench `-R`, D `synchronous_commit` on). Each
percentile is computed per run (exact, nearest rank, over every batch logged in
that run's 20 s window) and the cell is the median and range of the three runs. `no lock` is the control:
the same batch inserting into a table with no foreign key.

Batch latency, throughput, MultiXacts and member-SLRU blocks (member blocks =
hits + reads of the `multixact_member` SLRU; "active backends" is the mean
number of client backends in state `active` over the 100 ms samples):

| arm | batches/s | batch p50 ms | batch p95 ms | batch p99 ms | multixacts/min | multixacts per batch | members per multixact | member blocks hit/s | member blocks read/s | read share % | active backends (avg) |
|---|---|---|---|---|---|---|---|---|---|---|---|
| a_nofk no lock (control), no parent update | 3,554 (2,918-4,068) | 14.8 (13.1-18.9) | 35.8 (24.2-38.4) | 65.0 (46.0-74.2) | 0 (0-0) | 0.00 (0.00-0.00) | 0.0 (0.0-0.0) | 0 (0-0) | 0 (0-0) | 0.00 (0.00-0.00) | 3.4 (2.8-6.3) |
| a_fk FK insert | 2,324 (1,630-3,076) | 20.2 (15.0-20.8) | 55.2 (46.2-142.5) | 117.9 (108.2-250.6) | 139,464 (97,812-184,560) | 1.00 (1.00-1.00) | 60.9 (60.7-61.6) | 26,083 (18,135-34,758) | 0 (0-0) | 0.00 (0.00-0.00) | 9.6 (4.9-11.4) |
| a_fk_sp FK insert, savepoint per insert | 1,844 (1,707-2,791) | 30.1 (19.3-30.5) | 62.2 (45.5-82.5) | 93.7 (74.6-157.6) | 110,634 (102,402-167,457) | 1.00 (1.00-1.00) | 61.0 (60.9-61.6) | 20,688 (19,104-31,632) | 0 (0-0) | 0.00 (0.00-0.00) | 7.0 (4.8-8.6) |
| a_share SELECT FOR SHARE | 2,740 (1,785-3,764) | 19.5 (14.4-21.9) | 43.2 (28.1-106.1) | 87.9 (58.6-225.8) | 164,379 (107,109-225,813) | 1.00 (1.00-1.00) | 61.0 (60.7-61.9) | 5,698 (3,713-7,840) | 0 (0-0) | 0.00 (0.00-0.00) | 6.3 (4.3-6.8) |
| b_nofk no lock (control) + parent update | 3,412 (2,682-3,661) | 15.8 (14.4-16.6) | 29.9 (26.9-55.5) | 60.6 (55.8-136.6) | 0 (0-0) | 0.00 (0.00-0.00) | 0.0 (0.0-0.0) | 0 (0-0) | 0 (0-0) | 0.00 (0.00-0.00) | 5.4 (3.9-5.5) |
| b_fk FK insert + parent update | 848 (651-865) | 65.8 (60.5-69.4) | 176.5 (141.3-243.2) | 272.0 (193.8-410.8) | 90,741 (65,217-93,783) | 1.78 (1.67-1.81) | 55.1 (54.9-55.4) | 101,681 (79,682-108,373) | 38,372 (34,637-54,300) | 30.30 (27.40-33.38) | 43.0 (42.9-47.3) |
| b_fk_sp FK insert, savepoint per insert + parent update | 749 (345-772) | 76.8 (70.0-130.0) | 180.6 (162.1-433.4) | 243.4 (224.4-805.7) | 73,296 (28,125-76,548) | 1.58 (1.36-1.70) | 56.4 (55.7-57.7) | 84,277 (33,025-95,475) | 36,289 (7,332-39,423) | 29.22 (18.17-30.10) | 35.7 (22.1-38.9) |
| b_share SELECT FOR SHARE + parent update | 221 (203-269) | 13.9 (12.8-14.8) | 27.7 (20.7-48.9) | 45.2 (41.0-96.8) | 12,783 (11,775-15,483) | 0.97 (0.96-0.97) | 6.8 (6.6-7.2) | 900 (843-1,175) | 0 (0-0) | 0.00 (0.00-0.00) | 57.5 (57.1-58.8) |
| c_nofk_r100 no lock + parent update, 100 tps target | 89 (88-95) | 12.8 (12.7-15.0) | 26.6 (17.2-47.5) | 46.7 (35.3-84.3) | 0 (0-0) | 0.00 (0.00-0.00) | 0.0 (0.0-0.0) | 0 (0-0) | 0 (0-0) | 0.00 (0.00-0.00) | 0.1 (0.1-0.1) |
| c_fk_r100 FK insert + parent update, 100 tps target | 89 (86-89) | 13.3 (12.8-15.1) | 53.2 (24.2-395.8) | 276.6 (55.5-960.2) | 4,359 (4,254-4,740) | 0.82 (0.79-0.92) | 3.8 (2.8-8.4) | 5,083 (4,834-5,187) | 0 (0-0) | 0.00 (0.00-0.00) | 0.1 (0.1-0.5) |
| c_nofk_r400 no lock + parent update, 400 tps target | 357 (354-363) | 12.7 (12.6-55.6) | 51.1 (34.0-309.0) | 111.7 (87.7-671.6) | 0 (0-0) | 0.00 (0.00-0.00) | 0.0 (0.0-0.0) | 0 (0-0) | 0 (0-0) | 0.00 (0.00-0.00) | 0.2 (0.2-1.8) |
| c_fk_r400 FK insert + parent update, 400 tps target | 358 (358-363) | 12.5 (12.5-44.5) | 20.4 (15.5-366.9) | 44.7 (36.2-1,003) | 23,706 (23,631-25,782) | 1.10 (1.10-1.18) | 5.8 (5.6-22.1) | 27,903 (27,659-31,682) | 0 (0-0) | 0.00 (0.00-0.00) | 0.3 (0.2-3.7) |
| c_nofk_r1000 no lock + parent update, 1000 tps target | 899 (892-901) | 13.1 (12.2-90.8) | 570.3 (56.1-712.4) | 925.6 (147.5-981.2) | 0 (0-0) | 0.00 (0.00-0.00) | 0.0 (0.0-0.0) | 0 (0-0) | 0 (0-0) | 0.00 (0.00-0.00) | 0.9 (0.8-3.4) |
| c_fk_r1000 FK insert + parent update, 1000 tps target | 898 (898-900) | 12.7 (12.3-17.9) | 403.7 (17.0-532.9) | 548.5 (46.7-840.1) | 64,320 (60,324-68,520) | 1.19 (1.12-1.27) | 21.4 (12.7-30.4) | 85,146 (72,169-90,585) | 2,750 (0-7,441) | 2.95 (0.00-8.04) | 5.8 (1.0-12.6) |
| d_nofk_sync no lock + parent update, synchronous_commit on | 3,971 (2,502-4,335) | 13.3 (12.5-18.3) | 25.1 (19.6-49.0) | 45.8 (44.2-96.6) | 0 (0-0) | 0.00 (0.00-0.00) | 0.0 (0.0-0.0) | 0 (0-0) | 0 (0-0) | 0.00 (0.00-0.00) | 8.6 (7.5-12.2) |
| d_fk_sync FK insert + parent update, synchronous_commit on | 1,050 (713-1,072) | 49.5 (45.5-77.5) | 128.8 (109.5-170.6) | 235.7 (228.2-248.4) | 122,868 (87,927-125,157) | 1.95 (1.95-2.06) | 54.5 (53.3-54.5) | 160,218 (89,726-197,345) | 88,837 (45,814-91,101) | 33.80 (31.58-35.67) | 46.8 (46.2-47.3) |

Where active backends waited, first run of each arm (top four wait events, share
of active samples; the other two runs read alike unless an arm's p95 range
below says otherwise):

| arm | top active wait events, run 1 (share of active samples) |
|---|---|
| a_nofk | LWLock:BufferContent 51%; Client:ClientRead 31%; CPU 13%; LWLock:WALInsert 2% |
| a_fk | LWLock:BufferContent 60%; Client:ClientRead 21%; CPU 16%; LWLock:WALInsert 2% |
| a_fk_sp | LWLock:BufferContent 56%; Client:ClientRead 22%; CPU 18%; LWLock:XidGen 3% |
| a_share | LWLock:BufferContent 64%; Client:ClientRead 23%; CPU 11%; LWLock:WALInsert 1% |
| b_nofk | LWLock:BufferContent 50%; Client:ClientRead 27%; CPU 17%; LWLock:WALInsert 4% |
| b_fk | LWLock:BufferContent 93%; CPU 3%; Client:ClientRead 1%; LWLock:MultiXactMemberSLRU 1% |
| b_fk_sp | LWLock:BufferContent 93%; CPU 3%; Client:ClientRead 2%; LWLock:MultiXactMemberSLRU 0% |
| b_share | Lock:tuple 98%; Lock:transactionid 2%; Client:ClientRead 0%; CPU 0% |
| c_nofk_r100 | Client:ClientRead 50%; CPU 44%; LWLock:BufferContent 6% |
| c_fk_r100 | LWLock:BufferContent 74%; CPU 16%; Client:ClientRead 4%; IPC:ProcarrayGroupUpdate 2% |
| c_nofk_r400 | Client:ClientRead 50%; CPU 42%; LWLock:WALInsert 8% |
| c_fk_r400 | CPU 57%; Client:ClientRead 35%; LWLock:BufferContent 9% |
| c_nofk_r1000 | LWLock:BufferContent 54%; Client:ClientRead 32%; CPU 14% |
| c_fk_r1000 | LWLock:BufferContent 85%; CPU 7%; Client:ClientRead 6%; LWLock:MultiXactMemberSLRU 0% |
| d_nofk_sync | LWLock:WALWrite 54%; Client:ClientRead 14%; IO:WalSync 9%; LWLock:BufferContent 7% |
| d_fk_sync | LWLock:BufferContent 78%; LWLock:MultiXactMemberSLRU 8%; LWLock:MultiXactMemberBuffer 4%; CPU 4% |

Ratios against the matching control, per-run pairs, median (min-max)
(`MX01-ratios`):

| ratio | value |
|---|---|
| fk_vs_nofk_p95 | 1.44 (1.29-5.89) |
| fk_sp_vs_nofk_p95 | 1.62 (1.27-3.41) |
| share_vs_nofk_p95 | 1.12 (0.79-4.39) |
| fk_upd_vs_nofk_upd_p50 | 3.98 (3.83-4.83) |
| fk_upd_vs_nofk_upd_p95 | 4.72 (3.18-9.04) |
| fk_sp_upd_vs_nofk_upd_p95 | 6.72 (5.41-7.81) |
| share_upd_vs_nofk_upd_p95 | 0.69 (0.50-1.82) |
| fk_upd_r100_vs_nofk_p95 | 3.09 (0.91-8.34) |
| fk_upd_r400_vs_nofk_p95 | 0.46 (0.40-1.19) |
| fk_upd_r1000_vs_nofk_p95 | 0.57 (0.30-0.93) |
| fk_upd_sync_on_vs_nofk_p50 | 3.96 (3.42-4.23) |
| fk_upd_sync_on_vs_nofk_p95 | 5.14 (3.48-5.59) |

What MX01 shows (every figure is a cell above; "pair" = per-run pair):

- **A hot parent row costs one MultiXact per batch, whatever the batch does with
  it.** With no parent update, the FK batch creates 1.00 multixact per batch
  (1.00-1.00) at 139,464 (97,812-184,560) multixacts/min, each with about 61
  members (60.9 (60.7-61.6)), i.e. about one member per concurrent client.
  Ten inserts in the batch create one MultiXact, not ten (MX00: a
  holder that inserts again creates none). A savepoint around every insert also gives
  1.00 per batch (and the first lock is then taken inside a savepoint, which
  MX00 did not cover); `SELECT ... FOR SHARE` before inserting into a table with
  no foreign key gives 1.00 too. So savepoints did not add MultiXacts in any
  arm; they added xid assignment (`LWLock:XidGen` showed in the top waits of
  `a_fk_sp`, 3% and 6% in two runs) and latency, see below.
- **Where the SLRU counters move: FK checks read the member SLRU about five times
  more than one explicit lock.** 11.2 (11.1-11.3) member blocks per batch for
  the FK batch against 2.1 (2.1-2.1) for FOR SHARE (inferred from the counts,
  not traced: the foreign-key check looks the row up on each of the 10 inserts,
  the explicit lock once).
  With no parent update every one of those accesses was a hit: member block
  reads 0 (0-0) per second in groups A, at 20,688 to 26,083 hits/s for the FK
  arms.
- **Without a write to the parent row the latency cost is small and not clearly
  separable from the VM's noise.** FK against no lock: p50 20.2 (15.0-20.8) ms
  against 14.8 (13.1-18.9) ms (ranges overlap); p95 55.2 (46.2-142.5) against
  35.8 (24.2-38.4), p95 higher in 3 of 3 pairs, pair ratio 1.44 (1.29-5.89);
  `SELECT FOR SHARE` 1.12 (0.79-4.39) (one run higher, no separation). The
  savepoint-per-insert batch was slower again: p50 30.1 (19.3-30.5), pair p95
  ratio 1.62 (1.27-3.41). This is the cost of 140,000 multixacts a minute of
  about 61 members each when nobody updates the row.
- **A parent-row UPDATE turns the same lock load into a 4x latency penalty and
  member-SLRU misses.** FK batch plus an UPDATE of the parent row in 1
  transaction in 10: batch p50 65.8 (60.5-69.4) ms against 15.8 (14.4-16.6) for
  the same load with no foreign key (pair p50 ratio 3.98 (3.83-4.83), pair p95
  ratio 4.72 (3.18-9.04)); 848 (651-865) batches/s against 3,412 (2,682-3,661).
  Member block reads 38,372 (34,637-54,300) per second, 30.30 (27.40-33.38) % of
  member block accesses, 53.20 (45.27-62.79) reads per batch, and 175.6
  (165.2-188.1) member blocks per batch in all. The batch creates 1.78
  (1.67-1.81) multixacts instead of 1.00. The updates cannot be the whole
  reason: the 9:1 mix runs about 0.11 updates per batch, and the extra is 0.78
  multixacts per batch. Not traced: one candidate is that locking a row whose
  newest version was just updated also locks the newer version (`heap_lock_updated_tuple`
  exists in `heapam.c` and is called from `heap_lock_tuple`); another is MX00's
  `keysh,nokeyupd` multixact made by each update itself.
  The same ratio holds with `synchronous_commit` on (group D: pair p50 ratio
  3.96 (3.42-4.23), p95 5.14 (3.48-5.59)), so turning commit flushes off did not
  create the effect.
- **What limits that arm is contention, not CPU or SLRU lock waits.** 43.0
  (42.9-47.3) of the 64 backends were `active` on average against 5.4
  (3.9-5.5) in the control; 93% of those samples sat in `LWLock:BufferContent`
  (the heap page's content lock), with the MultiXact SLRU locks at about 1%
  (1% in each of the three runs of that arm; 1% to 12% in the
  `synchronous_commit` on arm). Mid-run CPU was 184% (171-257)
  for the server and 39% (33-40) for the client container on a 10-CPU VM, so
  neither saturated. Source-read, not profiled (PostgreSQL `REL_17_11`):
  `heap_lock_tuple` takes the buffer's exclusive content lock (`heapam.c` line
  4836) and, with it held, calls `HeapTupleSatisfiesUpdate` and
  `compute_new_xmax_infomask` (line 5388); for a MultiXact xmax these reach
  `GetMultiXactIdMembers` (a backend-local cache of 256 entries first, then the
  SLRU banks) and `MultiXactIdExpand`, which checks every existing member with
  `TransactionIdIsInProgress`. So SLRU reads and a per-member liveness check
  both happen under the page lock, which would make everyone else on that page
  queue on `BufferContent`. The waits are consistent with that reading; MX02
  (reads removed, latency mostly stays) and MX06 (client count) test it.
- **Savepoints per insert did not separate from the plain FK batch once the
  parent row is updated.** p50 76.8 (70.0-130.0) against 65.8 (60.5-69.4), p95
  180.6 (162.1-433.4) against 176.5 (141.3-243.2); MX03 re-measures it with
  more discrimination.
- **`SELECT FOR SHARE` plus the parent UPDATE is a different failure.** The batch
  stayed at p50 13.9 (12.8-14.8) ms, but the UPDATE script's p95 was 4,521
  (3,612-4,648) ms and 98% of active samples waited on `Lock:tuple`: FOR SHARE
  conflicts with UPDATE (docs, MX00), so the updater queues behind every share
  holder. 6.8 members per multixact, 0 member reads. This is lock queueing,
  not SLRU pressure.
- **At the production report's MultiXact rate this model shows no latency
  effect.** `-R 100` (89 batches/s plus 10 updates/s): 4,359 (4,254-4,740)
  multixacts/min, batch p50 13.3 (12.8-15.1) ms against 12.8 (12.7-15.0) for the
  control, 0 member block reads, 57.4 (54.0-60.2) member block hits per batch
  (5,083 hits/s; derived: about 440 million hits a day at that rate). `-R 400`:
  23,706 (23,631-25,782) multixacts/min, p50 12.5 (12.5-44.5) against 12.7
  (12.6-55.6), 0 reads. The p95 and p99 cells of the `-R` arms contain single
  runs at 300 to 1,000 ms in control arms as well as FK arms (e.g. `c_nofk_r400`
  p95 range 34.0-309.0), so tails at those rates are VM noise and the pair
  ratios there (3.09 (0.91-8.34), 0.46 (0.40-1.19)) mean nothing. `-R 1000`
  held its target (898-899 batches/s plus updates) but its control arm's p95
  range 56.1-712.4 shows the same noise; reads began (2,750 (0-7,441)/s, in 2
  of 3 runs) and the member buffers covered 2.28 (1.51-4.10) s of history.
  The production report's 15 ms to 32 ms was not reproduced at its multixact
  rate; what reproduced the penalty was a parent-row update on top of high
  concurrency (about 90,000 or more multixacts a minute, 64 clients).
- **How long the default member buffers cover** (arm cell
  `member_buffer_history_s` = 32 blocks / member pages started per second): 213.33
  (80.00-213.33) s at `-R 100`, 22.07 (5.52-23.70) s at `-R 400`, 2.28
  (1.51-4.10) s at `-R 1000`, 0.63 (0.61-0.87) s in the closed-loop parent-update
  arm. Member reads appeared when that figure dropped to a few seconds, not
  before.

## MX02 - SLRU buffer size (PG17), runs 2 (n = 5) and 5 (n = 10)

Workload: MX01 group B (FK batches plus a parent UPDATE at 9:1, 64 clients,
hot=1). Five stock postgres:17 containers that differ only in
`multixact_member_buffers` / `multixact_offset_buffers` (both are `postmaster`
context, so they cannot be changed between runs of one container): default 32 /
16, x2 64 / 32, x4 128 / 64, x16 512 / 256, x128 4096 / 2048 (8 kB blocks), plus
the no-lock control on the default container. Arms alternated across the
containers.

Run 2 (n = 5, all levels):

| arm | batches/s | batch p50 ms | batch p95 ms | batch p99 ms | multixacts/min | multixacts per batch | members per multixact | member blocks hit/s | member blocks read/s | read share % | active backends (avg) |
|---|---|---|---|---|---|---|---|---|---|---|---|
| fk_upd_default FK insert + parent update, buffers default (32 member / 16 offset) | 1,235 (815-1,539) | 44.4 (33.5-63.7) | 94.0 (74.0-161.1) | 193.6 (132.4-322.8) | 131,064 (89,223-159,555) | 1.75 (1.73-1.82) | 55.7 (54.7-56.4) | 221,635 (127,683-252,705) | 110,501 (60,458-115,194) | 32.13 (31.31-34.16) | 46.9 (46.3-50.9) |
| fk_upd_x2 FK insert + parent update, buffers x2 (64 member / 32 offset) | 1,415 (1,021-1,985) | 37.8 (28.2-51.9) | 81.5 (60.8-134.9) | 154.3 (91.2-213.9) | 145,053 (99,441-191,235) | 1.67 (1.61-1.71) | 56.5 (56.1-57.7) | 209,041 (150,083-332,998) | 45,559 (24,253-86,725) | 19.48 (13.91-21.15) | 45.1 (41.3-45.6) |
| fk_upd_x4 FK insert + parent update, buffers x4 (128 member / 64 offset) | 1,430 (1,321-1,728) | 36.6 (31.1-39.9) | 85.1 (70.6-111.1) | 133.6 (126.7-224.8) | 142,563 (128,841-164,676) | 1.64 (1.59-1.66) | 57.0 (56.9-57.6) | 408,975 (367,685-666,145) | 6,143 (3,403-30,762) | 1.48 (0.92-4.41) | 43.7 (39.3-46.7) |
| fk_upd_x16 FK insert + parent update, buffers x16 (512 member / 256 offset) | 1,540 (1,482-2,159) | 35.5 (26.0-39.3) | 75.5 (55.1-84.5) | 103.8 (75.2-135.6) | 150,501 (148,911-203,232) | 1.63 (1.57-1.68) | 57.1 (56.6-58.2) | 382,896 (288,933-1,068,631) | 0 (0-0) | 0.00 (0.00-0.00) | 42.9 (39.0-46.1) |
| fk_upd_x128 FK insert + parent update, buffers x128 (4096 member / 2048 offset) | 1,496 (1,305-1,659) | 35.5 (33.3-43.1) | 83.4 (64.8-89.5) | 133.5 (110.2-186.9) | 146,781 (131,007-162,429) | 1.63 (1.63-1.67) | 57.1 (56.2-57.4) | 458,828 (338,746-723,157) | 0 (0-0) | 0.00 (0.00-0.00) | 43.1 (42.4-44.3) |
| nofk_upd_default no lock + parent update (control), default buffers | 4,854 (3,879-4,912) | 12.3 (11.9-13.3) | 17.3 (15.6-28.3) | 36.2 (23.1-53.6) | 0 (0-0) | 0.00 (0.00-0.00) | 0.0 (0.0-0.0) | 0 (0-0) | 0 (0-0) | 0.00 (0.00-0.00) | 2.6 (1.4-3.7) |

Run 5 (n = 10, the arms that matter: default, x16, control), the repeat made
because run 2's latency ranges overlapped:

| arm | batches/s | batch p50 ms | batch p95 ms | batch p99 ms | multixacts/min | multixacts per batch | members per multixact | member blocks hit/s | member blocks read/s | read share % | active backends (avg) |
|---|---|---|---|---|---|---|---|---|---|---|---|
| fk_upd_default FK insert + parent update, buffers default (32 member / 16 offset) | 2,124 (1,326-2,647) | 26.5 (22.5-34.0) | 51.1 (37.6-132.6) | 78.8 (48.4-267.4) | 203,319 (135,189-239,766) | 1.61 (1.47-1.70) | 57.9 (56.4-59.3) | 292,106 (253,905-329,439) | 138,413 (87,565-151,421) | 30.94 (24.26-33.58) | 42.0 (36.5-47.7) |
| fk_upd_x16 FK insert + parent update, buffers x16 (512 member / 256 offset) | 2,576 (2,022-3,074) | 23.4 (19.6-28.2) | 42.1 (33.5-63.0) | 58.8 (41.9-83.4) | 234,807 (191,685-267,444) | 1.52 (1.45-1.58) | 59.1 (58.0-59.8) | 551,032 (419,927-936,512) | 0 (0-0) | 0.00 (0.00-0.00) | 35.9 (30.3-40.8) |
| nofk_upd_default no lock + parent update (control), default buffers | 5,016 (4,770-5,176) | 12.7 (12.0-12.9) | 13.7 (13.2-14.8) | 16.0 (13.8-21.7) | 0 (0-0) | 0.00 (0.00-0.00) | 0.0 (0.0-0.0) | 0 (0-0) | 0 (0-0) | 0.00 (0.00-0.00) | 1.3 (1.0-2.4) |

Where active backends waited, run 1 of each arm in run 2 and in run 5:

| arm | top active wait events, run 1 (share of active samples) |
|---|---|
| fk_upd_default | LWLock:BufferContent 88%; LWLock:MultiXactMemberBuffer 3%; LWLock:MultiXactMemberSLRU 3%; CPU 3% |
| fk_upd_x2 | LWLock:BufferContent 95%; CPU 3%; Client:ClientRead 1%; LWLock:MultiXactMemberBuffer 0% |
| fk_upd_x4 | LWLock:BufferContent 84%; LWLock:MultiXactMemberSLRU 7%; CPU 5%; LWLock:MultiXactMemberBuffer 2% |
| fk_upd_x16 | LWLock:BufferContent 93%; CPU 4%; Client:ClientRead 2%; Lock:tuple 0% |
| fk_upd_x128 | LWLock:BufferContent 93%; CPU 4%; Client:ClientRead 1%; LWLock:MultiXactMemberSLRU 1% |
| nofk_upd_default | LWLock:BufferContent 46%; Client:ClientRead 44%; CPU 10%; LWLock:WALInsert 0% |

| arm | top active wait events, run 1 (share of active samples) |
|---|---|
| fk_upd_default | LWLock:BufferContent 69%; LWLock:MultiXactMemberSLRU 18%; LWLock:MultiXactMemberBuffer 6%; CPU 5% |
| fk_upd_x16 | LWLock:BufferContent 88%; CPU 7%; LWLock:MultiXactMemberSLRU 2%; Client:ClientRead 2% |
| nofk_upd_default | LWLock:BufferContent 47%; Client:ClientRead 42%; CPU 11%; LWLock:WALInsert 0% |

Ratios, per-run pairs (run 2, then run 5), median (min-max):

| ratio | run 2 (n=5) |
|---|---|
| p95_x2_vs_default | 0.87 (0.82-0.99) |
| p50_x2_vs_default | 0.82 (0.77-1.13) |
| member_reads_x2_vs_default | 0.401 (0.378-1.055) |
| p95_x4_vs_default | 0.84 (0.69-1.15) |
| p50_x4_vs_default | 0.83 (0.52-1.09) |
| member_reads_x4_vs_default | 0.074 (0.030-0.509) |
| p95_x16_vs_default | 0.59 (0.52-1.02) |
| p50_x16_vs_default | 0.80 (0.53-1.09) |
| member_reads_x16_vs_default | 0.000 (0.000-0.000) |
| p95_x128_vs_default | 0.69 (0.52-1.21) |
| p50_x128_vs_default | 0.80 (0.62-1.18) |
| member_reads_x128_vs_default | 0.000 (0.000-0.000) |
| p95_default_vs_control | 6.02 (2.61-9.31) |
| p95_x2_vs_control | 5.21 (2.14-7.80) |
| p95_x4_vs_control | 5.24 (3.00-6.42) |
| p95_x16_vs_control | 3.83 (2.66-5.30) |
| p95_x128_vs_control | 4.15 (3.16-5.26) |

| ratio | run 5 (n=10) |
|---|---|
| p95_x16_vs_default | 0.81 (0.48-1.10) |
| p50_x16_vs_default | 0.85 (0.77-1.03) |
| member_reads_x16_vs_default | 0.000 (0.000-0.000) |
| p95_default_vs_control | 3.74 (2.66-10.04) |
| p95_x16_vs_control | 3.06 (2.26-4.77) |


What MX02 shows:

- **Raising the member buffers removes the member block reads at 16 times the
  default (4 times left a few; no level between 4x and 16x was run).** Run 2, member block reads per second: default 110,501
  (60,458-115,194), x2 45,559 (24,253-86,725), x4 6,143 (3,403-30,762), x16 0
  (0-0), x128 0 (0-0); read share of member block accesses 32.13%, 19.48%,
  1.48%, 0.00%, 0.00%. Offset-SLRU reads (cell `off_read_per_s`, in the
  artifact) were 5,855 (848-10,604) per second at the default 16 offset buffers
  and 0 (0-0) at every raised level. Run 5 (n = 10): default 138,413
  (87,565-151,421) reads/s, x16 0 (0-0) in 10 of 10 runs. The cell
  `member_buffer_history_s` (buffers over member pages started per second)
  was 0.43 (0.35-0.64) s at the default, 1.54 (1.32-1.71) s at x4 and 5.84
  (4.25-5.94) s at x16: reads disappeared once the buffers covered a few seconds.
- **Batch latency improved by about 15 to 20% at the median, not back to the
  control.** x16 against default, per-run pairs: p50 0.80 (0.53-1.09) in run 2
  and 0.85 (0.77-1.03) in run 5, p95 0.59 (0.52-1.02) and 0.81 (0.48-1.10): the
  median pair is below 1 in both runs and the ranges reach 1.03 to 1.10, so
  the improvement is real in most pairs and small. Run 5 cells: p50 26.5
  (22.5-34.0) ms at the default, 23.4 (19.6-28.2) ms at x16, 12.7 (12.0-12.9) ms
  for the no-lock control; p95 51.1 (37.6-132.6), 42.1 (33.5-63.0), 13.7
  (13.2-14.8). The x16 p95 was still 3.06 (2.26-4.77) times the control's (default
  3.74 (2.66-10.04)); in run 2 x128, which also had zero reads and 48.02
  (43.16-54.65) s of buffer history, was 4.15 (3.16-5.26) times the control at
  p95.
- **So the member-SLRU reads are about a fifth of this workload's latency
  penalty.** Run 5 medians: default 26.5 ms, x16 23.4 ms, control 12.7 ms, so
  the reads account for 3.1 of the 13.8 ms above the control (derived). With
  reads at zero, 35.9 (30.3-40.8) backends were still active
  on average (default 42.0 (36.5-47.7)) and `LWLock:BufferContent` was 88% of
  active samples at x16 (run 5, run 1 of the arm) against 69% at the default,
  where `LWLock:MultiXactMemberSLRU` (18%) and `LWLock:MultiXactMemberBuffer`
  (6%) took the difference. The MultiXact SLRU wait events are visible at the
  default (up to 24% of active samples in run 5's first run) and nearly gone at
  x16 (2%); the heap-page content wait stays. That fits the source reading in MX01
  (SLRU reads are one of two things done under the page lock), and MX06 tests
  the other (members per MultiXact).
- Runs 2 and 5 are not comparable with each other: the default arm's p50 was
  44.4 (33.5-63.7) ms in run 2 and 26.5 (22.5-34.0) ms in run 5 at similar VM load
  (10.9 to 17.3, 5.9 to 12.2 before each run). Within a run, arms alternated.
- Memory: 512 member + 256 offset buffers at 8 kB is 4 MiB + 2 MiB; x128 is 32
  MiB + 16 MiB (derived arithmetic from the settings; shared memory use was
  not measured).
- Not settled here: any value between 4x and 16x of the default (where exactly
  the reads stop depends on the multixact rate; this workload ran at 131,064
  (89,223-159,555) multixacts/min at the default in run 2 and 203,319
  (135,189-239,766) in run 5), workloads whose reads come from a long-held old
  multixact rather than a hot-row version chain, PG15 (no setting), and a
  hosted project (MX05).

## MX03 - mitigations (run 3, n = 3, stock postgres:17 defaults, 64 clients)

Base is MX01's group B shape (FK batches of 10 inserts plus a parent UPDATE at
9:1, hot=1). Each arm changes one thing from the base; arms alternated.

| arm | batches/s | batch p50 ms | batch p95 ms | batch p99 ms | multixacts/min | multixacts per batch | members per multixact | member blocks hit/s | member blocks read/s | read share % | active backends (avg) |
|---|---|---|---|---|---|---|---|---|---|---|---|
| base FK insert + parent update (base) | 2,409 (1,446-2,420) | 24.7 (24.4-37.2) | 46.5 (42.7-78.0) | 77.1 (74.4-146.5) | 222,258 (149,070-225,498) | 1.55 (1.54-1.72) | 58.6 (56.3-58.7) | 271,557 (247,401-292,128) | 114,440 (96,973-122,115) | 29.48 (26.31-31.63) | 38.8 (38.0-47.6) |
| nofk no foreign key + parent update | 5,065 (4,962-5,124) | 11.9 (11.8-12.0) | 14.7 (14.5-16.0) | 27.5 (27.3-27.5) | 0 (0-0) | 0.00 (0.00-0.00) | 0.0 (0.0-0.0) | 0 (0-0) | 0 (0-0) | 0.00 (0.00-0.00) | 1.2 (1.1-2.1) |
| sp_one FK, 1 savepoint per batch + parent update | 1,888 (1,115-1,912) | 29.9 (28.4-44.5) | 60.3 (57.6-123.7) | 163.8 (98.5-273.5) | 187,311 (117,984-189,438) | 1.65 (1.65-1.76) | 57.1 (55.1-57.5) | 284,813 (138,188-336,675) | 121,529 (77,447-162,679) | 32.58 (29.91-35.92) | 42.8 (42.4-44.1) |
| sp_per FK, savepoint per insert (10) + parent update | 1,388 (1,220-1,477) | 35.4 (33.4-42.3) | 97.2 (91.3-104.3) | 217.9 (202.2-226.7) | 141,939 (124,962-150,816) | 1.70 (1.70-1.71) | 56.7 (56.2-56.7) | 284,007 (196,730-342,047) | 134,415 (102,430-154,216) | 32.12 (31.08-34.24) | 44.2 (44.1-44.5) |
| side FK, update goes to a side table | 4,423 (4,105-4,939) | 12.5 (12.1-12.6) | 22.4 (14.0-27.8) | 48.7 (26.6-52.3) | 265,356 (246,297-296,328) | 1.00 (1.00-1.00) | 62.1 (62.0-62.3) | 49,942 (46,681-56,058) | 0 (0-0) | 0.00 (0.00-0.00) | 2.5 (1.8-4.0) |
| hot16 FK + parent update, 16 parent rows | 4,914 (4,494-5,210) | 12.5 (11.8-12.7) | 14.1 (13.5-20.8) | 25.6 (23.6-44.6) | 321,936 (294,684-341,022) | 1.09 (1.09-1.09) | 4.9 (4.9-4.9) | 49,041 (45,176-52,305) | 0 (0-0) | 0.00 (0.00-0.00) | 2.6 (2.0-3.6) |
| upd_rare FK + parent update at 1 in 100 | 2,594 (2,440-2,994) | 22.5 (21.2-23.4) | 47.6 (34.5-49.7) | 73.3 (55.4-77.9) | 162,123 (152,976-187,185) | 1.04 (1.04-1.04) | 60.5 (60.2-60.8) | 100,245 (96,658-113,257) | 120,809 (119,032-125,224) | 54.65 (52.51-55.19) | 35.7 (33.5-36.7) |

Where active backends waited, run 1 of each arm:

| arm | top active wait events, run 1 (share of active samples) |
|---|---|
| base | LWLock:BufferContent 86%; LWLock:MultiXactMemberSLRU 5%; CPU 4%; LWLock:MultiXactMemberBuffer 2% |
| nofk | LWLock:BufferContent 45%; Client:ClientRead 44%; CPU 10%; LWLock:WALInsert 0% |
| sp_one | LWLock:BufferContent 93%; CPU 3%; Client:ClientRead 1%; LWLock:MultiXactMemberSLRU 1% |
| sp_per | LWLock:BufferContent 85%; LWLock:MultiXactMemberSLRU 7%; CPU 4%; LWLock:MultiXactMemberBuffer 2% |
| side | LWLock:BufferContent 40%; Client:ClientRead 37%; CPU 19%; LWLock:WALInsert 2% |
| hot16 | LWLock:BufferContent 42%; Client:ClientRead 38%; CPU 18%; Timeout:SpinDelay 2% |
| upd_rare | LWLock:BufferContent 93%; CPU 4%; Client:ClientRead 2%; LWLock:MultiXactMemberSLRU 1% |

Ratios over the base arm, per-run pairs, median (min-max):

| ratio | value |
|---|---|
| p95_nofk_vs_base | 0.32 (0.21-0.34) |
| p50_nofk_vs_base | 0.48 (0.32-0.49) |
| mx_per_min_nofk_vs_base | 0.00 (0.00-0.00) |
| member_reads_nofk_vs_base | 0.000 (0.000-0.000) |
| p95_sp_one_vs_base | 1.35 (1.30-1.59) |
| p50_sp_one_vs_base | 1.19 (1.15-1.23) |
| mx_per_min_sp_one_vs_base | 0.84 (0.79-0.84) |
| member_reads_sp_one_vs_base | 1.253 (0.677-1.332) |
| p95_sp_per_vs_base | 2.09 (1.17-2.44) |
| p50_sp_per_vs_base | 1.35 (1.14-1.45) |
| mx_per_min_sp_per_vs_base | 0.67 (0.64-0.84) |
| member_reads_sp_per_vs_base | 1.263 (0.895-1.386) |
| p95_side_vs_base | 0.36 (0.30-0.52) |
| p50_side_vs_base | 0.49 (0.34-0.51) |
| mx_per_min_side_vs_base | 1.33 (1.18-1.65) |
| member_reads_side_vs_base | 0.000 (0.000-0.000) |
| p95_hot16_vs_base | 0.30 (0.27-0.32) |
| p50_hot16_vs_base | 0.48 (0.34-0.52) |
| mx_per_min_hot16_vs_base | 1.51 (1.45-1.98) |
| member_reads_hot16_vs_base | 0.000 (0.000-0.000) |
| p95_upd_rare_vs_base | 0.81 (0.64-1.02) |
| p50_upd_rare_vs_base | 0.86 (0.63-0.92) |
| mx_per_min_upd_rare_vs_base | 0.83 (0.73-1.03) |
| member_reads_upd_rare_vs_base | 1.040 (1.025-1.246) |

What MX03 shows:

- **Moving the UPDATE off the locked row, or spreading over 16 parent rows,
  removes the penalty.** Base p50 24.7 (24.4-37.2) ms, p95 46.5 (42.7-78.0); update
  to a side table (`side`) p50 12.5 (12.1-12.6), p95 22.4 (14.0-27.8), pair p50
  ratio 0.49 (0.34-0.51); 16 parent rows (`hot16`) p50 12.5 (11.8-12.7), pair p50
  ratio 0.48 (0.34-0.52). Both had 0 (0-0) member block reads. The no-lock
  control (`nofk`) was p50 11.9 (11.8-12.0). `side` still created 265,356
  (246,297-296,328) multixacts/min of 62.1 (62.0-62.3) members each, and `hot16`
  321,936 (294,684-341,022) of 4.9 (4.9-4.9): creating MultiXacts is not what hurt;
  creating them on a row that is also updated is.
- **Dropping the foreign key removes it too** (`nofk`: 0 multixacts, 0 reads,
  p50 pair ratio 0.48 (0.32-0.49)), which is the no-lock control by
  construction; it says what the lock costs, not that the key can go.
- **Fewer savepoints help a little and do not fix it.** Savepoints per batch:
  0 (base) p50 24.7 (24.4-37.2); 1 (`sp_one`) 29.9 (28.4-44.5), pair p50 ratio 1.19
  (1.15-1.23); 10 (`sp_per`) 35.4 (33.4-42.3), ratio 1.35 (1.14-1.45), pair p95
  ratio 2.09 (1.17-2.44). In this table more savepoints were slower than fewer,
  and none was faster than no savepoint; none changed the member read rate
  materially (pair ratios 1.25 (0.68-1.33) and 1.26 (0.90-1.39)). The cost
  that rose with savepoint count is consistent with extra subtransaction xid
  assignment, which was not isolated here.
- **One update in 100 batches instead of one in 10 did not help.** `upd_rare`
  p50 22.5 (21.2-23.4), pair p50 ratio vs base 0.86 (0.63-0.92); member block
  reads 120,809 (119,032-125,224) per second against 114,440 (96,973-122,115),
  read share 54.65 (52.51-55.19)% against 29.48 (26.31-31.63)%. At 64 clients
  a 1% update share was already enough. A much rarer update was not measured.
- **Savepoints touch a different SLRU.** The `subtransaction` SLRU (cell
  `subtrans_read_per_s` in the artifact, hit counters in the per-run evidence)
  recorded hits only in the savepoint arms, 0 reads in all 177 arm-runs: 1,115
  to 1,912 hits/s in `sp_one` (1,888 (1,115-1,912) batches/s) and 12,198 to
  14,772 in `sp_per` (1,388 batches/s times 10 savepoints), in MX01
  `a_fk_sp` 17,068 to 27,910. That is about one hit per savepoint (inferred
  from the match, not traced to a code path); with at most 10 savepoints per
  batch no backend came near the 64 cached subtransactions.
- **VM noise between modules:** the base arm's p50 was 65.8 ms in MX01 (run 1),
  44.4 in MX02 run 2 (n = 5), 26.5 in MX02 run 5 and 24.7 here; only
  within-run comparisons are meaningful.

## MX04 - images (run 4, n = 3, defaults, 64 clients)

Four containers alternating: FK batches plus parent UPDATE 9:1 and the no-lock
control on each image.

| arm | batches/s | batch p50 ms | batch p95 ms | batch p99 ms | multixacts/min | multixacts per batch | members per multixact | member blocks hit/s | member blocks read/s | read share % | active backends (avg) |
|---|---|---|---|---|---|---|---|---|---|---|---|
| fk_upd_stock17 FK insert + parent update on postgres:17 | 1,663 (1,608-1,745) | 31.5 (30.9-33.5) | 68.9 (63.9-70.7) | 151.3 (150.1-182.3) | 170,172 (160,278-178,626) | 1.71 (1.66-1.71) | 56.9 (56.9-56.9) | 306,021 (250,977-344,153) | 150,376 (114,779-159,365) | 31.38 (30.41-34.24) | 44.7 (43.5-45.3) |
| nofk_upd_stock17 no lock + parent update (control) on postgres:17 | 4,877 (4,703-5,195) | 12.2 (11.8-12.3) | 13.8 (13.3-18.8) | 20.8 (19.5-42.5) | 0 (0-0) | 0.00 (0.00-0.00) | 0.0 (0.0-0.0) | 0 (0-0) | 0 (0-0) | 0.00 (0.00-0.00) | 1.6 (1.2-2.8) |
| fk_upd_supa17 FK insert + parent update on supabase/postgres:17.11.0.004 | 1,373 (1,347-1,712) | 35.8 (31.1-36.6) | 102.9 (66.6-117.3) | 178.6 (168.9-255.9) | 143,514 (142,173-176,391) | 1.74 (1.72-1.76) | 56.3 (56.1-56.7) | 280,688 (211,765-302,634) | 122,194 (96,343-127,985) | 30.33 (29.72-31.27) | 48.1 (44.5-48.4) |
| nofk_upd_supa17 no lock + parent update (control) on supabase/postgres:17.11.0.004 | 5,036 (4,882-5,267) | 12.4 (11.7-12.5) | 14.4 (14.0-15.8) | 17.8 (17.7-27.2) | 0 (0-0) | 0.00 (0.00-0.00) | 0.0 (0.0-0.0) | 0 (0-0) | 0 (0-0) | 0.00 (0.00-0.00) | 2.0 (1.7-3.4) |
| fk_upd_stock15 FK insert + parent update on postgres:15 | 1,278 (1,165-1,845) | 38.5 (29.5-41.1) | 81.5 (61.4-98.8) | 221.9 (127.3-455.9) | 136,032 (124,728-183,447) | 1.77 (1.66-1.78) | 56.1 (55.8-57.4) | 203,790 (184,747-241,751) | 119,259 (116,672-132,443) | 36.92 (35.39-38.71) | 47.8 (44.8-48.2) |
| nofk_upd_stock15 no lock + parent update (control) on postgres:15 | 5,129 (5,101-5,279) | 12.1 (11.8-12.2) | 13.8 (13.7-14.1) | 20.9 (17.0-21.6) | 0 (0-0) | 0.00 (0.00-0.00) | 0.0 (0.0-0.0) | 0 (0-0) | 0 (0-0) | 0.00 (0.00-0.00) | 1.9 (1.4-2.6) |
| fk_upd_supa15 FK insert + parent update on supabase/postgres:15.19.0.004 | 1,200 (1,194-1,576) | 38.6 (34.9-39.7) | 93.1 (62.4-94.9) | 366.6 (146.7-369.3) | 128,937 (127,047-166,953) | 1.77 (1.76-1.80) | 55.8 (55.5-56.2) | 214,199 (195,274-221,164) | 136,759 (120,181-143,898) | 38.97 (38.10-39.42) | 49.5 (47.0-50.4) |
| nofk_upd_supa15 no lock + parent update (control) on supabase/postgres:15.19.0.004 | 5,127 (5,069-5,203) | 12.0 (12.0-12.1) | 13.4 (13.1-15.2) | 22.0 (17.0-25.7) | 0 (0-0) | 0.00 (0.00-0.00) | 0.0 (0.0-0.0) | 0 (0-0) | 0 (0-0) | 0.00 (0.00-0.00) | 1.3 (1.2-2.7) |

Settings that differ by value between each Supabase image and its stock
counterpart (cell `pg17_differing_settings`, from `pg_settings`; the PG15 pair
differs in the same 14 names, and its preload list also has `timescaledb`):

pg17 differing_settings_count = 14; pg15 = 14

- `checkpoint_completion_target=0.5 (stock 0.9)`
- `effective_cache_size=16384 8kB (stock 524288 8kB)`
- `extra_float_digits=0 (stock 1)`
- `hot_standby=off (stock on)`
- `max_replication_slots=5 (stock 10)`
- `max_slot_wal_keep_size=512 MB (stock -1 MB)`
- `output_plugin_libraries=pgoutput, test_decoding, wal2json (stock pgoutput, test_decoding)`
- `search_path="$user", public, auth, extensions (stock "$user", public)`
- `session_preload_libraries=supautils (stock )`
- `shared_memory_size=174 MB (stock 143 MB)`
- `shared_memory_size_in_huge_pages=87 (stock 72)`
- `shared_preload_libraries=pg_stat_statements, pgaudit, plpgsql, plpgsql_check, pg_cron, pg_net, pgsodium, auto_explain, pg_tle, plan_filter, supabase_vault (stock )`
- `TimeZone=UTC (stock Etc/UTC)`
- `wal_level=logical (stock replica)`

Ratios, per-run pairs, median (min-max):

| ratio | value |
|---|---|
| stock17_fk_upd_vs_control_p50 | 2.62 (2.58-2.74) |
| stock17_fk_upd_vs_control_p95 | 4.64 (3.66-5.30) |
| supa17_fk_upd_vs_control_p50 | 2.87 (2.65-2.95) |
| supa17_fk_upd_vs_control_p95 | 6.51 (4.77-8.13) |
| stock15_fk_upd_vs_control_p50 | 3.16 (2.51-3.40) |
| stock15_fk_upd_vs_control_p95 | 5.89 (4.48-6.99) |
| supa15_fk_upd_vs_control_p50 | 3.20 (2.90-3.31) |
| supa15_fk_upd_vs_control_p95 | 6.13 (4.75-7.09) |
| supa17_vs_stock17_fk_upd_p95 | 1.49 (0.94-1.84) |
| supa17_vs_stock17_fk_upd_mx_per_min | 0.90 (0.80-1.04) |
| supa17_vs_stock17_control_p95 | 1.05 (0.84-1.05) |
| supa15_vs_stock15_fk_upd_p95 | 1.02 (0.96-1.14) |
| stock15_vs_stock17_fk_upd_p95 | 1.18 (0.87-1.55) |
| stock15_vs_stock17_member_reads | 0.881 (0.748-1.016) |


What MX04 shows:

- **All four images behave alike on this workload.** FK batches plus the parent
  UPDATE cost 2.62 (2.58-2.74) times the control's p50 on stock 17, 2.87
  (2.65-2.95) on Supabase 17, 3.16 (2.51-3.40) on stock 15 and 3.20 (2.90-3.31)
  on Supabase 15 (pair p95 ratios 4.64 (3.66-5.30), 6.51 (4.77-8.13), 5.89
  (4.48-6.99), 6.13 (4.75-7.09)). Member block reads per second were 150,376
  (114,779-159,365), 122,194 (96,343-127,985), 119,259 (116,672-132,443) and
  136,759 (120,181-143,898), 30% to 39% of member block accesses. The control arms
  sat at p50 12.0 to 12.4 ms and p95 13.4 to 14.4 ms on all four.
- **Supabase against stock at the same major: no separable difference.**
  Supabase 17 over stock 17, pair p95 1.49 (0.94-1.84) (p50 cells 35.8
  (31.1-36.6) against 31.5 (30.9-33.5) ms overlap), multixacts/min ratio 0.90
  (0.80-1.04), control p95 ratio 1.05 (0.84-1.05); Supabase 15 over stock 15 p95
  1.02 (0.96-1.14). The 17 pair's p95 might be higher on the Supabase image
  (median 1.49) but one pair was 0.94, and n = 3. The images differ in 14
  settings by value (list above: `wal_level=logical`, 11 preloaded libraries,
  `effective_cache_size`, `max_replication_slots`, ...); none was isolated, so no
  difference is attributed to any of them.
- **PG15 against PG17 at defaults: the same shape.** Stock 15 over stock 17 pair
  p95 1.18 (0.87-1.55), member reads 0.881 (0.748-1.016) of PG17's. PG15 has no
  buffer setting to raise (MX00), so MX02 has no PG15 counterpart.
- The images ran at their own defaults inside a 2 GB container
  (`shared_buffers` 16384 8 kB blocks on all four). A hosted project's compute
  size, disk and settings differ and were not measured.

## MX05 - hosted (scaffold, not applied)

Self-skipped without a project ref (`requires: ["pat"]`; nothing was provided
for this run). With a ref and a PAT the module only reads `GET
/v1/projects/{ref}` and `GET /v1/projects/{ref}/config/database/postgres` and
reports whether either buffer key appears in the current overrides; it never
sends a write, and a unit test asserts that its source has no PUT, PATCH, POST
or DELETE call. The request a person would send to test acceptance (a PUT of
`multixact_member_buffers` and `multixact_offset_buffers` to the same path) is
written in the module's evidence text and not sent. Not measured: whether the
API accepts the two settings, whether a restart follows, whether latency
changes. Document side (doc-cited-not-tested): the Supabase custom config page's
list has neither setting.

## MX06 - client count (run 6, n = 3, stock postgres:17 defaults)

Added after MX02 left most of the penalty in place with the reads gone: if the
cost under the page lock grows with the number of members, the FK-over-control
ratio should grow with the number of concurrent clients (about one member per
client, MX01). FK batches plus the parent UPDATE at 9:1 and the no-lock control
at 8, 16, 32 and 64 clients (`-j` = min(4, clients)), one hot parent.

| arm | batches/s | batch p50 ms | batch p95 ms | batch p99 ms | multixacts/min | multixacts per batch | members per multixact | member blocks hit/s | member blocks read/s | read share % | active backends (avg) |
|---|---|---|---|---|---|---|---|---|---|---|---|
| fk_c8 FK insert + parent update, 8 clients | 592 (463-610) | 12.8 (12.2-13.1) | 15.0 (13.9-37.3) | 34.8 (14.9-50.7) | 39,876 (31,140-41,313) | 1.12 (1.12-1.13) | 7.6 (7.5-7.8) | 46,313 (36,278-47,369) | 0 (0-0) | 0.00 (0.00-0.00) | 0.4 (0.4-0.4) |
| nofk_c8 no lock + parent update (control), 8 clients | 603 (527-630) | 12.1 (12.0-12.9) | 14.0 (13.7-29.0) | 28.7 (17.8-43.3) | 0 (0-0) | 0.00 (0.00-0.00) | 0.0 (0.0-0.0) | 0 (0-0) | 0 (0-0) | 0.00 (0.00-0.00) | 0.1 (0.1-0.2) |
| fk_c16 FK insert + parent update, 16 clients | 1,283 (643-1,290) | 12.1 (11.9-22.1) | 14.1 (13.2-50.5) | 22.0 (17.7-75.2) | 86,949 (43,650-87,723) | 1.13 (1.13-1.13) | 15.5 (15.1-15.6) | 106,070 (53,651-106,486) | 0 (0-0) | 0.00 (0.00-0.00) | 0.8 (0.5-1.0) |
| nofk_c16 no lock + parent update (control), 16 clients | 1,318 (1,239-1,354) | 11.7 (11.5-12.2) | 13.7 (12.7-14.2) | 16.4 (16.4-32.8) | 0 (0-0) | 0.00 (0.00-0.00) | 0.0 (0.0-0.0) | 0 (0-0) | 0 (0-0) | 0.00 (0.00-0.00) | 0.2 (0.2-0.3) |
| fk_c32 FK insert + parent update, 32 clients | 2,183 (1,826-2,316) | 12.0 (12.0-13.1) | 22.6 (20.3-45.7) | 33.4 (31.4-75.6) | 154,848 (126,906-160,653) | 1.16 (1.16-1.18) | 31.0 (30.9-31.2) | 192,267 (161,622-203,829) | 0 (0-0) | 0.00 (0.00-0.00) | 4.6 (4.0-5.7) |
| nofk_c32 no lock + parent update (control), 32 clients | 2,545 (2,429-2,660) | 11.8 (11.6-12.4) | 14.1 (13.4-17.4) | 24.3 (14.2-25.2) | 0 (0-0) | 0.00 (0.00-0.00) | 0.0 (0.0-0.0) | 0 (0-0) | 0 (0-0) | 0.00 (0.00-0.00) | 0.5 (0.5-0.7) |
| fk_c64 FK insert + parent update, 64 clients | 1,607 (1,410-1,854) | 33.2 (29.0-36.9) | 72.8 (57.5-95.2) | 163.2 (139.4-195.7) | 168,948 (146,424-185,904) | 1.73 (1.67-1.75) | 56.9 (56.2-57.3) | 325,332 (209,956-355,069) | 155,604 (98,127-158,133) | 31.85 (30.47-32.71) | 45.3 (43.6-45.6) |
| nofk_c64 no lock + parent update (control), 64 clients | 5,242 (5,160-5,419) | 11.9 (11.7-12.0) | 12.9 (12.3-13.8) | 16.6 (12.7-18.0) | 0 (0-0) | 0.00 (0.00-0.00) | 0.0 (0.0-0.0) | 0 (0-0) | 0 (0-0) | 0.00 (0.00-0.00) | 1.4 (1.3-1.7) |

Where active backends waited, run 1 of each arm:

| arm | top active wait events, run 1 (share of active samples) |
|---|---|
| fk_c8 | CPU 50%; LWLock:BufferContent 30%; Client:ClientRead 20% |
| nofk_c8 | CPU 60%; Client:ClientRead 40% |
| fk_c16 | CPU 48%; LWLock:BufferContent 31%; Client:ClientRead 19%; LWLock:MultiXactOffsetSLRU 1% |
| nofk_c16 | Client:ClientRead 61%; CPU 38%; LWLock:BufferContent 2% |
| fk_c32 | LWLock:BufferContent 72%; CPU 18%; Client:ClientRead 9%; LWLock:MultiXactMemberSLRU 0% |
| nofk_c32 | Client:ClientRead 46%; CPU 43%; LWLock:BufferContent 11% |
| fk_c64 | LWLock:BufferContent 78%; LWLock:MultiXactMemberSLRU 10%; CPU 5%; LWLock:MultiXactMemberBuffer 5% |
| nofk_c64 | LWLock:BufferContent 46%; Client:ClientRead 43%; CPU 10%; Lock:extend 1% |

Ratios of the FK arm over the control at the same client count, per-run pairs,
median (min-max):

| ratio | value |
|---|---|
| p50_fk_vs_control_8_clients | 1.02 (1.01-1.06) |
| p95_fk_vs_control_8_clients | 1.07 (1.01-1.29) |
| p50_fk_vs_control_16_clients | 1.05 (1.02-1.81) |
| p95_fk_vs_control_16_clients | 1.04 (1.03-3.55) |
| p50_fk_vs_control_32_clients | 1.01 (0.97-1.12) |
| p95_fk_vs_control_32_clients | 1.68 (1.16-3.24) |
| p50_fk_vs_control_64_clients | 2.76 (2.47-3.09) |
| p95_fk_vs_control_64_clients | 5.66 (4.68-6.88) |

What MX06 shows:

- **The penalty is a cliff between 32 and 64 clients, not a slope.** Pair p50
  ratio 1.02 (1.01-1.06) at 8 clients, 1.05 (1.02-1.81) at 16, 1.01 (0.97-1.12) at
  32, 2.76 (2.47-3.09) at 64; p95 1.07, 1.04, 1.68 (1.16-3.24), 5.66 (4.68-6.88).
  At 32 clients the batch still ran at p50 12.0 (12.0-13.1) ms with 154,848
  (126,906-160,653) multixacts/min of 31.0 (30.9-31.2) members each, a parent
  UPDATE in 1 transaction in 10, and 0 member block reads. At 64 clients the
  multixact rate was about the same, 168,948 (146,424-185,904)/min, the members
  per multixact 56.9 (56.2-57.3), and reads started: 155,604 (98,127-158,133) per
  second, 31.85 (30.47-32.71) % of member block accesses.
- **Members per MultiXact and the multixact rate do not predict the cliff
  alone.** Between 32 and 64 clients the rate rose by about 9% and the members
  per multixact by about 84% (31.0 to 56.9); the active backends went from 4.6
  (4.0-5.7) to 45.3 (43.6-45.6) and the member reads from 0 to 155,604/s.
  Consistent with, not proof of, a queue on the heap page's content lock that
  saturates once the number of lockers times the per-lock work (which grows
  with the member count, MX01 source reading) passes what the lock can serve.
  Not isolated here: the per-member cost on its own (no profile, no 40 or 48
  client point, no run that holds the members constant while raising the
  clients), and whether the same cliff sits at a different client count on other
  hardware.
- At 8 clients (39,876 (31,140-41,313) multixacts/min, about six times the
  production report's rate) there was no latency difference at all, p50 12.8
  (12.2-13.1) ms against 12.1 (12.0-12.9).

## The card's questions, answered from the runs above

| question | answer | rests on |
|---|---|---|
| MX01: what creates MultiXacts at a hot parent? | One MultiXact per transaction that locks a row another running transaction already holds, however many child rows the transaction inserts: 1.00 per batch for FK inserts, for FK inserts with a savepoint per insert, and for `SELECT FOR SHARE`; about one member per concurrent client (60.9 (60.7-61.6) at 64 clients). Savepoints added no MultiXacts. The FK batch reads the member SLRU about 11 blocks per batch, `FOR SHARE` about 2. | MX00 (tuple-level check), MX01 groups A |
| MX01: SLRU names | PG17.11: `multixact_member`, `multixact_offset` (lower case, underscore); PG15.19: `MultiXactMember`, `MultiXactOffset`. Same on stock and Supabase images. | MX00 |
| MX01: when do SLRU blocks miss? | Only when the hot row is also updated (a non-key UPDATE, e.g. a counter or last-seen column) and concurrency is high: 38,372 (34,637-54,300) member block reads/s, 30.30 (27.40-33.38)% of accesses, at 64 clients; 0 reads with the same lock load and no update, at 32 clients with the update, and at the production report's rate (-R 100). | MX01 groups A, B, C; MX06 |
| MX01: latency | FK lock load alone: p95 1.44 (1.29-5.89) times the control, p50 overlapping. With the parent UPDATE at 64 clients: p50 3.98 (3.83-4.83) times the control in run 1, 2.62 to 3.20 in the four MX04 arms, 2.76 (2.47-3.09) in MX06; p95 4.6 to 6.7 times. The 15 to 32 ms doubling was not reproduced at the production report's multixact rate (-R 100: 13.3 vs 12.8 ms p50). | MX01, MX04, MX06 |
| MX02: buffer size | `multixact_member_buffers` / `multixact_offset_buffers` exist on PG17 only (default 32 / 16, restart required). At 16x the default (512 / 256) member reads were 0 in 15 of 15 runs (run 2 n = 5, run 5 n = 10) from 110,501 and 138,413 reads/s, and median batch latency fell by about 15 to 20% (pair p50 ratio 0.80 (0.53-1.09) and 0.85 (0.77-1.03)). The rest of the penalty stayed: x16 p95 3.06 (2.26-4.77) times the control. At 4x reads fell from 110,501 to 6,143 (3,403-30,762)/s and at 2x to 45,559 (24,253-86,725)/s (run 2 medians). | MX02 |
| MX03: mitigations | Update a different row or table than the one the foreign key locks (`side`: p50 12.5 (12.1-12.6) ms against 24.7 (24.4-37.2) base, 0 reads); spread the load over 16 parent rows (p50 12.5 (11.8-12.7)); both brought latency to the control's (11.9 (11.8-12.0)). Fewer savepoints helped a little (10 savepoints p50 35.4, 1 savepoint 29.9, none 24.7 ms) and none changed the reads. A 1-in-100 update share (from 1 in 10) did not help (reads 120,809 (119,032-125,224)/s against 114,440 (96,973-122,115)). | MX03 |
| MX04: images | stock 17, Supabase 17, stock 15, Supabase 15 at defaults behave alike (FK-over-control p50 2.62 to 3.20, member reads 119,259 to 150,376/s); Supabase 17 over stock 17 p95 1.49 (0.94-1.84), not separable at n = 3. | MX04 |
| MX05: hosted | Not run: scaffold, no project, nothing applied. | MX05 |

## Not measured

- Any hosted project (compute size, disk, platform settings, the pooler in
  front of the sessions), and whether postgres-config accepts the two buffer
  settings (MX05 is a read-only scaffold that did not run).
- The production report's own workload. The model is one hot row, 10-row
  batches with 1 ms think time, 9:1 update share, simple query protocol, 64
  clients at most; the 15 ms to 32 ms doubling was not reproduced at the
  report's multixact rate, so what else the real system had (long-running
  transactions holding old multixacts, a row with a long version chain, many hot
  rows at different update rates, prepared statements, a pooler's connection
  churn) is open.
- Long-held old multixacts and vacuum: autovacuum was off on the lab tables;
  multixact freezing, `pg_multixact` truncation, and reads caused by a multixact
  that outlives its transactions were not exercised.
- The per-member cost on its own, a profile of the page-lock hold time, client
  counts between 32 and 64 or above 64, `max_connections` above 100.
- Subtransaction overflow: batches here use at most 10 savepoints, below the 64
  subtransactions a backend can cache, so the cache-overflow regime that sends
  every snapshot to the `subtransaction` SLRU was not entered (reads in that
  SLRU: 0 in all 177 arm-runs; hits only in the savepoint arms, see MX03).
- PG16, PG18, PG19; Supabase images other than 17.11.0.004 and 15.19.0.004
  (17.11.0.011, 17.11.0.018 and 17.12.0.006 were present locally and were not
  used); an ARM versus x86 comparison (all runs are linux/arm64).
- The effect of `shared_buffers`, `wal_level=logical` and the preloaded
  extensions separately (MX04 lists them but did not isolate any).
- `synchronous_commit` on for any arm except MX01 group D (46 of the 48 arms
  ran with it off in the pgbench sessions).
- Memory use of the raised buffers (shared memory size was not read).

## What to do about it

| lever | practice | rests on |
|---|---|---|
| where the UPDATE goes | Do not update the row that foreign keys lock. Put a counter or last-seen column in a side table (or a separate row) so the referenced row stays untouched: p50 12.5 ms against 24.7 ms, 0 member reads, with 265,356 multixacts/min still being created. | MX03 `side`; MX01 group A (no update: no reads) |
| spreading the lock | Spread the lock over more referenced rows where the data model allows it: 16 parent rows gave p50 12.5 (11.8-12.7) ms with 4.9 members per multixact. | MX03 `hot16` |
| concurrency at the hot row | Keep the number of sessions that hold a lock on the same row at the same time below the cliff: no penalty at 32 clients, penalty at 64, on this hardware and workload. Treat the client count as the tunable, not the multixact rate (similar at both). A design choice for the pool size, not a general threshold. | MX06 |
| SLRU buffers (PG17) | On PG17, if `pg_stat_slru` shows `multixact_member` reads, raising `multixact_member_buffers` and `multixact_offset_buffers` (restart) to about 16x the default stopped the reads in 15 of 15 runs and cut median batch latency 15 to 20%; expect the rest of the penalty to stay. | MX02 |
| PG15 | There is no buffer setting on PG15; the same read volume appeared on both PG15 images. The levers are the rows above. | MX00, MX04 |
| savepoints | Use fewer savepoints per batch: the savepoint count added latency (24.7, 29.9, 35.4 ms at 0, 1, 10 savepoints per batch) and no MultiXacts. Do not expect it to remove SLRU reads. | MX01, MX03 |
| FOR SHARE on a row that is also updated | Do not take `FOR SHARE` on a row that is updated by other sessions: the updates queue behind every share holder (update p95 4,521 ms). | MX01 `b_share` |
| detection | Read `pg_stat_slru` for `multixact_member` (PG17) or `MultiXactMember` (PG15) `blks_read` against `blks_hit`, and sample `pg_stat_activity` for the `MultiXact*` wait events (PG17 `pg_wait_events` lists them); a read share of about 30% at about 100,000 hits/s was the penalty state here, 0 reads at 28,000 hits/s was not. | MX00, MX01, MX06 |
