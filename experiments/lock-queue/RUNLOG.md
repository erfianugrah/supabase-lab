# lock-queue - RUNLOG

Local only: throwaway containers on one Docker Desktop VM, no managed project,
no PAT, no tofu state, no cloud spend. README.md has the questions and the
method; this file is the per-run record. Measured values are separated from
what documents say; anything not run is labelled "not measured". Version
strings come from tool output in the run session (`SHOW`, `--version`,
`docker image inspect`, the cited pages), not from recall.

## Prior-art ledger (searching-prior-art sweep, 2026-12-03, before any arm)

| store | hits | what it settles |
|---|---|---|
| supabase-lab AGENTS.md and RUNLOGs (`rg -i 'lock_timeout\|access exclusive\|queue behind\|pool exhaust\|cl_waiting\|query_wait_timeout'`) | data-api-capacity DC06 and DC18 and DC03a; pooler-checkout PC01b, PC08t; auth-users-locks AL03; edge-resilience W20 | DC06 (2026-10-22, managed, 20 looping anon GETs): a 12.6 s ACCESS EXCLUSIVE lock gave 60 x 500 57014 and left no aborted pooled connection. DC18 (2026-10-27, managed, Small at 500 req/s and 4XL at 1500, `oha -q RATE -c 1024`): a 30 s ACCESS EXCLUSIVE lock held by a Management API session gave 0 2xx per second for its first 25 s and recovered 44.9 s and 19.8 s after it ended (derived from the backlog); PostgREST issue 5336 collapse not reproduced. DC03a: `authenticator` `statement_timeout=8s,lock_timeout=8s`, anon 3 s. PC: pool exhaustion on the hosted transaction pooler is a statement-time error after 60 s, and the dedicated PgBouncer's `query_wait_timeout` read 80. AL03: an idle-in-transaction reader holding ACCESS SHARE blocked an ADD COLUMN (55P03 under the probe's lock_timeout). W20: lock_timeout 3 s signature 55P03. All cited, none re-measured. |
| lexicanum (`rg -l`) | supabase-data-api-capacity, supabase-incident-resilience, supabase-resilience-runbook, supabase-auth-users-locks, supabase-pgjdbc-poolers | the published forms of the above; nothing on multi-statement lock_timeout, a waiting ALTER's queue, `cl_waiting`, or a retry loop |
| earlier session history (message and ledger search on `lock_timeout`, queue, pgbouncer, postgrest) | 0 relevant (only this task's own brief) | - |
| task board (match on lock queue / lock_timeout / migration) | the entry for this experiment only | - |
| vendor docs, read 2026-12-03 | PostgreSQL 17 runtime-config-client, explicit-locking; lock manager README (REL_17_STABLE); PgBouncer config page; PostgREST v14 configuration page | quoted where used below |
| not searched | work-only stores (wiki, chat, tickets, customer threads) | not part of this task's brief |

What no store settles, so the arms exist: what `lock_timeout` bounds across K
statements (LQ01); the queue a WAITING ALTER builds behind a holder that
itself blocks nobody, and the pool counters during it (LQ02); recovery of a
pooler with no restart and what stretches it (LQ03); the retry-loop shape and
`SET` through a transaction pooler (LQ04).

## Vantage, images, runs

Vantage: Docker Desktop on an Apple-silicon Mac (`docker info`: server
29.10.1, kernel 7.0.14-linuxkit, 10 CPUs, 8.2 GB for the VM), linux/arm64
images. The VM was shared with other jobs the whole time: host load average
(`os.loadavg()[0]` before / after each load arm) ran from 8.4 to 40.3 in run A
and from 1.5 to 13.7 in run B, so latencies below a second are noise on this
host, much more so in run A. Each load result carries the pair as
`host_load1_before_after`. The 10-core VM was never idle.

| piece | reference | version read in the run |
|---|---|---|
| Postgres | `postgres:17`, pinned `postgres@sha256:b8faeff7712663c2773a190181e1246e37e364b887611c04658c28b44e2408fe` | `show server_version`: 17.11 (Debian 17.11-1.pgdg13+2) |
| PgBouncer | `edoburu/pgbouncer:v1.25.2-p0`, pinned `@sha256:7d7a27d9e90985cab5cf42256f5c13a3120baa4b055b69df37beb272b89b2340`, binary run directly on this experiment's ini | `pgbouncer --version`: 1.25.2; `SHOW CONFIG` read back per arm (`pgbouncer_config_readback`) |
| PostgREST | `postgrest/postgrest:v14.18`, pinned `@sha256:c7cd7e265a85b05248abf53f4473fcec7e327c282d0bd0cf60f1551996d09fcf` | `postgrest --version`: 14.18 |

The three tags were resolved on 2026-12-03. Postgres, PgBouncer and PostgREST
each ran in their own container, `--memory 1g`, on network `lab369-net`; ports
55482 to 55485 on loopback (55481 was in use by another job's container and
was not touched). Topology, config values and load shape are in `lib/stack.ts`
and the module headers. In short: PostgREST (`PGRST_DB_POOL` 20,
`PGRST_DB_POOL_ACQUISITION_TIMEOUT` 10, prepared statements and the
notification channel off) goes through PgBouncer (transaction mode,
`default_pool_size` 10 per login role, `query_wait_timeout` 30 unless an arm
says otherwise) to Postgres. A second login role (`app_reader`) has its own
PgBouncer pool of 10 and its own application-side pool of 20 clients. Load:
20 requests per second through PostgREST as `anon` and 10 per second through
PgBouncer as `app_reader`, single-row primary-key reads of a 2,000-row table,
open loop. Migrations and blockers use direct Postgres connections.

Documents-side wording used below, all read 2026-12-03:

- PostgreSQL 17 `runtime-config-client` (https://www.postgresql.org/docs/17/runtime-config-client.html),
  `lock_timeout`: "Abort any statement that waits longer than the specified
  amount of time while attempting to acquire a lock on a table, index, row, or
  other database object. The time limit applies separately to each lock
  acquisition attempt." and "Note that if `statement_timeout` is nonzero, it
  is rather pointless to set `lock_timeout` to the same or larger value, since
  the statement timeout would always trigger first." `statement_timeout`: "If
  multiple SQL statements appear in a single simple-query message, the timeout
  is applied to each statement separately."
- PostgreSQL 17 `explicit-locking` (https://www.postgresql.org/docs/17/explicit-locking.html):
  ACCESS SHARE "Conflicts with the `ACCESS EXCLUSIVE` lock mode only."; "Only
  an `ACCESS EXCLUSIVE` lock blocks a `SELECT` (without `FOR UPDATE/SHARE`)
  statement."; "Once acquired, a lock is normally held until the end of the
  transaction." This page has no sentence on a queue of waiting requests.
- Lock manager README, `src/backend/storage/lmgr/README` at `REL_17_STABLE`
  (https://github.com/postgres/postgres/blob/REL_17_STABLE/src/backend/storage/lmgr/README):
  a request that cannot be granted "joins the lock's wait queue" ("Normally it
  will be added to the end of the queue"), and "conflicting requests are
  granted in order of arrival".
- PgBouncer config page (https://www.pgbouncer.org/config.html, no version
  stated for these settings): `query_wait_timeout` "If the query is not
  assigned to a server during that time, the client is disconnected."
  (default 120); `query_timeout` "Queries running longer than that are
  canceled." (default 0, disabled); `server_login_retry` "During the waiting
  interval, new clients trying to connect to the failing server will get an
  error immediately without another connection attempt." (default 15);
  `server_reset_query` "When transaction pooling is used, the
  `server_reset_query` is not used".
- PostgREST v14 configuration (https://docs.postgrest.org/en/v14/references/configuration.html):
  `db-pool-acquisition-timeout` default 10, "the maximum time in seconds that
  the request will wait for the pool to free up a connection slot to the
  database"; `db-prepared-statements` and `db-channel-enabled` are to be
  `false` "when using PostgresSQL behind an external connection pooler such as
  PgBouncer working in transaction pooling mode".

Runs (each `make probe` writes one artifact; redacted copies in `out/2026-12-03/`):

- Run A, 2026-12-03 06:14 to 07:00 UTC, lab commit 6e5ca1e8 (this experiment
  uncommitted), all four modules, n = 3 per arm. Published for LQ01 only
  (`out/2026-12-03/run-2026-12-03T06-14-25-696Z.json`, 32 results, 31 pass, 1 fail).
  Its LQ02 to LQ04 results used a slow-request threshold of 3x the baseline p95
  (at least p95 + 100 ms) and flagged the control arms, which have no lock at
  all, as "not recovered" (2 of 3 repetitions): at host load 15 to 40 the
  threshold was a few hundred milliseconds. They were re-run as run B with a
  1,500 ms floor on "slow", failure-only recovery counts that need no
  threshold, and the first PostgREST error message per status. Run A's LQ02 to
  LQ04 results stay in the ignored `evidence/` and are not quoted below.
- Run B, 2026-12-03 07:02 to 07:42 UTC, lab commit 6e5ca1e8 (this experiment
  uncommitted), LQ02, LQ03 and LQ04, n = 3 per arm. Published whole
  (`out/2026-12-03/run-2026-12-03T07-02-34-708Z.json`, 34 results, 33 pass, 1
  fail). LQ01 was not re-run: its code was unchanged. Smoke runs of single arms
  at shortened phases earlier the same day are unpublished and not quoted.

## LQ01 - what `lock_timeout` bounds in a migration of K statements (run A, 2026-12-03)

Question: a migration of K `ALTER TABLE` statements in one transaction, each
on its own table, with `lock_timeout` T. For how long can readers of the first
table be blocked? Setup per cell, in `tests/lq01-lock-timeout.ts`: Postgres 17.11
alone (no pooler, no load), K tables, K blockers (each an open transaction that
read its table, so it holds ACCESS SHARE), K probe sessions (one per table,
`select count(*)` every 20 ms, latency recorded), and the migration on its
own connection. Release patterns: `stagger` releases blocker i at 0.85 x T x i
after the migration starts, so statement i waits about 0.85 T and no timeout
can fire; `last` does the same for blockers 1 to K-1 and never releases blocker
K, so statement K times out. The 0.85 factor is this module's choice (a margin
of 15% of T against jitter); the K x T bound it approaches comes from the
`lock_timeout` wording above, which the cells test rather than assume. Three
repetitions per cell, one fresh pair of tables per repetition.

Table (from `out/2026-12-03/run-2026-12-03T06-14-25-696Z.json`; "longest reader
block" is the largest probe latency in the repetition, a lower bound on the
block when the probe loop itself stalled; the last column is derived, not
measured):

| variant | pattern | K | T ms | outcome, 3 reps | migration wall ms, 3 reps | longest reader block on table 1, ms | on table K, ms | expected wall ms (derived) |
|---|---|---|---|---|---|---|---|---|
| session | stagger | 1 | 1000 | committed / committed / committed | 853 / 854 / 853 | 850 / 850 / 849 | 850 / 850 / 849 | 850 |
| session | stagger | 1 | 2000 | committed / committed / committed | 1704 / 1705 / 1703 | 1699 / 1694 / 1678 | 1699 / 1694 / 1678 | 1700 |
| session | stagger | 2 | 1000 | committed / committed / committed | 1720 / 1703 / 1702 | 1698 / 1672 / 1699 | 853 / 828 / 829 | 1700 |
| session | stagger | 2 | 2000 | committed / committed / committed | 3406 / 3414 / 3421 | 3401 / 3395 / 3382 | 1695 / 1707 / 1694 | 3400 |
| session | stagger | 3 | 1000 | committed / committed / committed | 2555 / 2554 / 2558 | 2547 / 2539 / 2547 | 827 / 845 / 844 | 2550 |
| session | stagger | 3 | 2000 | committed / committed / committed | 5104 / 5132 / 5104 | 5100 / 5113 / 5080 | 1695 / 1712 / 1670 | 5100 |
| local | stagger | 1 | 1000 | committed / committed / committed | 856 / 859 / 854 | 838 / 840 / 833 | 838 / 840 / 833 | 850 |
| local | stagger | 1 | 2000 | committed / committed / committed | 1701 / 2050 / 2111 | 1690 / 2043 / 2086 | 1690 / 2043 / 2086 | 1700 |
| local | stagger | 2 | 1000 | committed / committed / committed | 1730 / 1704 / 1735 | 1700 / 1669 / 1711 | 848 / 800 / 863 | 1700 |
| local | stagger | 2 | 2000 | committed / committed / committed | 3402 / 3403 / 3405 | 3395 / 3345 / 3394 | 1697 / 1697 / 1693 | 3400 |
| local | stagger | 3 | 1000 | committed / committed / committed | 2554 / 2554 / 2591 | 2021 / 2549 / 2575 | 845 / 834 / 828 | 2550 |
| local | stagger | 3 | 2000 | committed / committed / committed | 5102 / 5112 / 5103 | 5082 / 5109 / 5068 | 1660 / 1705 / 1688 | 5100 |
| stmt | stagger | 1 | 1000 | committed / committed / committed | 852 / 864 / 852 | 842 / 844 / 850 | 842 / 844 / 850 | 850 |
| stmt | stagger | 1 | 2000 | committed / committed / committed | 1708 / 1703 / 1704 | 1685 / 1681 / 1686 | 1685 / 1681 / 1686 | 1700 |
| stmt | stagger | 2 | 1000 | committed / committed / committed | 1702 / 1702 / 1701 | 1686 / 1684 / 1682 | 835 / 835 / 816 | 1700 |
| stmt | stagger | 2 | 2000 | committed / committed / committed | 3405 / 3414 / 3409 | 3351 / 3404 / 3385 | 1678 / 1694 / 1702 | 3400 |
| stmt | stagger | 3 | 1000 | ERR 57014 / committed / committed | 3150 / 2561 / 2555 | 3109 / 2546 / 2534 | 1397 / 854 / 804 | 2550 |
| stmt | stagger | 3 | 2000 | committed / committed / committed | 5112 / 5135 / 5103 | 5012 / 5123 / 5088 | 1645 / 1709 / 1699 | 5100 |
| multi-lock | stagger | 2 | 1000 | committed / committed / committed | 1706 / 1702 / 1705 | 1697 / 1681 / 1688 | 832 / 835 / 850 | 1700 |
| multi-lock | stagger | 3 | 1000 | committed / committed / committed | 2567 / 2554 / 2552 | 2542 / 2538 / 2527 | 851 / 818 / 845 | 2550 |
| multi-stmt | stagger | 2 | 1000 | committed / committed / committed | 1706 / 1703 / 1705 | 1699 / 1674 / 1677 | 839 / 840 / 842 | 1700 |
| multi-stmt | stagger | 3 | 1000 | committed / committed / committed | 2561 / 2554 / 2555 | 2551 / 2540 / 2543 | 826 / 850 / 829 | 2550 |
| local | last | 2 | 1000 | ERR 55P03 / ERR 55P03 / ERR 55P03 | 1856 / 1861 / 1854 | 1845 / 1853 / 1848 | 984 / 987 / 989 | 1850 |
| local | last | 2 | 2000 | ERR 55P03 / ERR 55P03 / ERR 55P03 | 3710 / 3705 / 3708 | 3686 / 3697 / 3634 | 1972 / 1982 / 1984 | 3700 |
| local | last | 3 | 1000 | ERR 55P03 / ERR 55P03 / ERR 55P03 | 2719 / 2715 / 2714 | 2713 / 2693 / 2704 | 993 / 993 / 981 | 2700 |
| local | last | 3 | 2000 | ERR 55P03 / ERR 55P03 / ERR 55P03 | 5405 / 5406 / 5407 | 5384 / 5392 / 5404 | 1997 / 1977 / 1997 | 5400 |
| stmt | last | 2 | 1000 | ERR 57014 / ERR 57014 / ERR 57014 | 1864 / 1854 / 1853 | 1859 / 1846 / 1827 | 981 / 984 / 981 | 1850 |
| stmt | last | 2 | 2000 | ERR 57014 / ERR 57014 / ERR 57014 | 3721 / 3726 / 3703 | 3711 / 3679 / 3663 | 1987 / 2001 / 1992 | 3700 |
| stmt | last | 3 | 1000 | ERR 57014 / ERR 57014 / ERR 57014 | 2726 / 2786 / 2704 | 2649 / 2768 / 2694 | 999 / 1059 / 981 | 2700 |
| stmt | last | 3 | 2000 | ERR 57014 / ERR 57014 / ERR 57014 | 5406 / 5409 / 5422 | 5389 / 5391 / 5350 | 1977 / 1992 / 2000 | 5400 |
| lt-lt-st | last | 1 | 1000 | ERR 55P03 / ERR 55P03 / ERR 55P03 | 1007 / 1010 / 1005 | 980 / 985 / 997 | 980 / 985 / 997 | 1000 |
| lt-st-lt | last | 1 | 1000 | ERR 57014 / ERR 57014 / ERR 57014 | 1077 / 1032 / 1488 | 975 / 976 / 1316 | 975 / 976 / 1316 | 1000 |

Variants: `session` is `SET lock_timeout` then the statements one by one;
`local` is `BEGIN; SET LOCAL lock_timeout; ...`; `stmt` is `SET
statement_timeout` only; `multi-lock` and `multi-stmt` send one simple-query
message `begin; alter; alter; ...; commit` after the `SET`; `lt-lt-st` is
`lock_timeout` 1000 ms with `statement_timeout` 3000 ms, `lt-st-lt` is
`statement_timeout` 1000 ms with `lock_timeout` 3000 ms (K = 1, blocker never
released).

Measured:

- Nothing in the `stagger` rows timed out, and readers of the first table were
  blocked for about as long as the whole migration: K = 3, T = 2000 ms
  committed after 5104 / 5132 / 5104 ms with `SET` and 5102 / 5112 / 5103 ms
  with `SET LOCAL`, and the first table's probe saw 5100 / 5113 / 5080 ms and
  5082 / 5109 / 5068 ms. The last table's readers saw 1695 / 1712 / 1670 ms
  (`session`). So a `lock_timeout` of 2 s that never fired had readers of table
  1 waiting about 2.5 times its value, and the figure grows with K.
- When the last statement does time out, the readers of table 1 were blocked
  for almost the whole migration, not for T: K = 3, T = 2000 ms, `SET LOCAL`,
  55P03 after 5405 / 5406 / 5407 ms; readers of table 1 blocked 5384 / 5392 /
  5404 ms, readers of table 3 blocked 1997 / 1977 / 1997 ms (the last
  statement's own wait, against T = 2000 ms). K = 2, T = 1000 ms: 55P03 after 1856 / 1861 / 1854 ms,
  table 1 readers blocked 1845 / 1853 / 1848 ms.
- `statement_timeout` without any `lock_timeout` behaves the same per
  statement and fails with SQLSTATE 57014 instead of 55P03 (`stmt`, `last`,
  K = 3, T = 2000 ms: 5406 / 5409 / 5422 ms; 3 of 3 repetitions in every `last`
  cell). Sent as one simple-query message, K = 3 statements under a 1000 ms
  `statement_timeout` committed after 2561 / 2554 / 2555 ms, so the timeout was
  not applied to the message as a whole (matches the documented wording,
  server 17.11).
- `lock_timeout` sent as one multi-statement message behaved like the
  statement-by-statement `SET LOCAL` cells (K = 3, T = 1000 ms: 2567 / 2554 /
  2552 ms).
- After `COMMIT` the session still read `lock_timeout` `1s` or `2s` where it
  had been set with `SET` (3 of 3 in each `session` cell) and `0` where it had
  been set with `SET LOCAL` (3 of 3 in each `local` cell).
- Which fires first: with `lock_timeout` 1000 ms and `statement_timeout` 3000
  ms the error was 55P03 after 1007 / 1010 / 1005 ms; with `statement_timeout`
  1000 ms and `lock_timeout` 3000 ms it was 57014 after 1077 / 1032 / 1488 ms.

One failed cell: `stmt` `stagger` K = 3, T = 1000 ms, repetition 1 ended in
57014 after 3150 ms where the cell expected a commit (repetitions 2 and 3
committed after 2561 and 2555 ms). Statement 3 started at about 1704 ms, so
its 1000 ms timeout was due at about 2704 ms; its blocker was due to release at
2550 ms, 154 ms earlier, and the error reached the client at 3150 ms, 446 ms
after the timeout was due. Reading (inference, not separated): the client
process was stalled, the release timer ran more than 154 ms late and the error
was read late, on a host at load average 15 to 40. Other cells show smaller stalls of the same
kind: `local` K = 1, T = 2000 ms, repetitions 2 and 3 committed after 2050 and
2111 ms where 1700 was expected, and `local` K = 3, T = 1000 ms, repetition 1
has a table-1 block of 2021 ms against a wall of 2554 ms (a probe loop that
started late). Recorded as a fail, not retried.

Not measured in LQ01: row-level locks, DDL other than `ADD COLUMN`, a statement
that waits for locks on more than one object, a table rewrite, the hosted
platform's role settings, any pooler (LQ04 covers `SET` through PgBouncer).

Reading, as far as these cells go: `lock_timeout` T limits each statement's
wait for its lock. The first statement's lock is held to the end of the
transaction, so the readers of the first table are blocked for the sum of the
later waits, up to about K x T (5.4 s at K = 3, T = 2 s here, with waits
staged at 0.85 T). A migration of K statements should be sized as K x T of
possible blocking, or the statements split into separate transactions.

## LQ02 - the queue behind a waiting ACCESS EXCLUSIVE (run B, 2026-12-03)

Artifact: `out/2026-12-03/run-2026-12-03T07-02-34-708Z.json` (run B, 34
results: LQ02, LQ03 and LQ04; 33 pass, 1 fail, the fail is in LQ03). LQ02 is 12
results, 4 arms x 3 repetitions, 12 pass. Host load average in run B ran from
1.5 to 13.7 (run A: 8.4 to 40.3).

Timeline per arm (seconds from the start of the load): load alone to 12; a
blocker (`select count(*), pg_sleep(25) from lq_items`, ACCESS SHARE for 25 s)
from 12; the ALTER (`alter table lq_items add column`, metadata only) at 17;
the blocker ends at 37 and the ALTER commits then; 30 s of load after the
ALTER ends. "Blocker only" is the 5 s from 12 to 17. Arms: `control` (no
blocker, no ALTER), `hold20` (no `lock_timeout`, the ALTER waits 20 s),
`lt2s` (`SET LOCAL lock_timeout` 2 s, the blocker keeps running), `hold20-st3`
(as `hold20`, with `statement_timeout` 3 s on the roles `anon` and `app_reader`;
`anon` 3 s is the hosted default recorded by data-api-capacity DC03a).

Measured, three repetitions per figure (run B):

- A holder of ACCESS SHARE alone blocked nobody. In the 5 s blocker-only
  window every request answered 200 in all three `hold20` repetitions (PostgREST
  `200:101` x 3, PgBouncer role `200:51` x 3), and the same in the other arms.
- Once the ALTER was waiting, readers queued behind it on both paths. In
  `hold20`, 0 / 0 / 0 PostgREST answers per second and 0 / 0 / 0 PgBouncer-role
  answers per second ended inside the 20 s wait. PostgREST requests sent during
  the wait: `200:219 504 PGRST003:181` / `200:218 504 PGRST003:182` /
  `200:218 504 PGRST003:182`; the 200s ended when the ALTER committed, after up
  to 19982 / 19989 / 19984 ms. The first 504 ended 11.1 / 11.1 / 11 s after the
  ALTER started (acquisition timeout 10 s). PgBouncer-role requests sent during
  the wait: `200:200` x 3, p50 9939 / 9944 / 9955 ms, longest 19933 / 19929 /
  19935 ms; none failed, they waited. The control arm in the same run: 200 for
  every request, longest 50 / 55 / 27 ms (PostgREST) and 19 / 27 / 18 ms (role).
- PostgREST's answer for a request that could not get a pool connection was
  HTTP 504 with code `PGRST003` and the message "Timed out acquiring connection
  from connection pool." (`rest_error_messages_first_seen`). The errors page of
  the PostgREST v14 docs lists PGRST003 as 504 and PGRST001 / PGRST002 as 503
  (read 2026-12-03). A 503 from this pool is therefore a 504 on v14.18.
- Pool saturation in `hold20`: PgBouncer `SHOW POOLS` (1 s samples) read
  `cl_waiting` 10 / 10 / 10 and `sv_active` 10 / 10 / 10 for both login roles
  (the pool size), `maxwait` up to 19 / 19 / 19 s (authenticator) and 18 / 18 /
  18 s (app_reader); Postgres had 21 backends waiting for the lock in every
  repetition (the ALTER, 10 per role) of 22 client backends. PostgREST's own
  gauge `pgrst_db_pool_waiting` read at most 5 / 3 / 4 while about 180 requests
  were waiting, so on this PostgREST it did not show the queue (same family of
  observation as data-api-capacity DC05; in `hold20-st3` it read 123 / 1 / 120).
- Recovery with no restart: after the commit, requests sent in the second the
  ALTER committed had a p95 of 295 ms (PostgREST) and 5 ms (role) and the next
  second 6 ms and 3 ms (`LQ02-hold20-r1` `evidence`); `cl_waiting` was 0 at 10
  and 30 s, lock waiters 0, no failed request among the 600 PostgREST and 300
  role requests sent after the end, and the 20 requests per path at the end all
  answered. Same in the other arms and repetitions.
- `lt2s`: the ALTER failed with 55P03 after 2 s (`alter_wall_s` 2 x 3); readers
  sent in those 2 s all answered 200, PostgREST p50 966 / 969 / 970 ms and
  longest 1957 / 1958 / 1977 ms, role longest 1907 / 1904 / 1905 ms, no errors.
  The pools still filled inside the 2 s (authenticator `cl_waiting` 10 / 10 /
  10; app_reader 10 / 10 / 1), with 20 / 20 / 20 backends waiting for the lock.
  The blocker kept running to 37 s and readers were unaffected by it.
- `hold20-st3`: with `statement_timeout` 3 s the readers holding a server
  connection were cancelled: `500 57014` 60 x 3 on PostgREST and `pg 57014` 60
  x 3 on the role path (message "canceling statement due to statement
  timeout"), first one 3 / 3 / 3 s (PostgREST) and 3.1 s (role) after the ALTER
  started. The pools still saturated (`cl_waiting` 10 for both roles, 21 lock
  waiters), PostgREST still returned `504 PGRST003` 137 / 137 / 138 times
  (against 181 to 182 without the statement timeout) and requests waited up to
  14908 / 14082 / 13324 ms (PostgREST) and 13930 / 13935 / 13930 ms (role).
  Each cancelled statement frees a server connection that the next queued
  client takes and waits on in turn (reading; the order of hand-over was not
  traced).

Reading: with ACCESS EXCLUSIVE waiting behind a reader, both pools of 10
filled with readers waiting for the lock within a second, every later request
queued behind them in PgBouncer's and PostgREST's queues (and, for the role
path, in the application pool), and the stack recovered within about a second
of the commit. A `lock_timeout` of 2 s bounded the reader stall to 2 s; a
`statement_timeout` on the reader roles bounded how long one reader holds a
connection and did not stop the queue. This repeats on a local stack what
data-api-capacity DC18 measured on a managed project with a lock held by a
session (managed Small and 4XL, recovery 44.9 s and 19.8 s there against a
backlog that built at a fixed 500 and 1500 requests per second); the
differences are the cause (a waiting ALTER here, a held LOCK there), the pool
sizes (10 and 20 here) and the rates (20 and 10 per second here). The
recovery times are not comparable and are not compared.

Not measured in LQ02: writes through PostgREST, other lock modes, a waiting ALTER
that is granted and then runs for seconds (ADD COLUMN here holds ACCESS
EXCLUSIVE for milliseconds), PostgREST pool and PgBouncer pool sizes other than
20 and 10, a hosted project.

## LQ03 - does the pooler recover once the lock clears, with no restart (run B, 2026-12-03)

LQ03 is 12 results, 4 arms x 3 repetitions: 11 pass, 1 fail (see the end of
this section). Same stack, load and timeline as LQ02 with: a 30 s ALTER wait
(blocker 33 s), PgBouncer `query_wait_timeout` 10 s (`SHOW CONFIG` read-back
per arm), Postgres `max_connections` 40, and per-arm client behaviour. Nothing
is restarted inside an arm; after the load stops each arm sends 20 requests per
path through fresh connections and reads PgBouncer's `SHOW SERVERS`,
`SHOW CLIENTS` and the Postgres backend count. Arms: `qwt10-patient` (client
timeout 60 s, 90 s of load after the ALTER), `qwt10-impatient3s` (client
timeout 3 s: an HTTP request is aborted, a pool client destroys its connection
with the query still running; 45 s after), `qwt10-impatient3s-login1` (the same
with `server_login_retry` 1 s, default 15), `qt5-patient` (PgBouncer
`query_timeout` 5 s, patient clients, 45 s after).

Measured (three repetitions each; "after" means requests sent after the ALTER
ended):

| arm | PostgREST during the wait | PgBouncer-role path during the wait | after the ALTER ended |
|---|---|---|---|
| `qwt10-patient` | `504 PGRST003` 366 / 365 / 366, `503 PGRST001` 17 / 19 / 19, `200` 217 / 216 / 215; first error 10.5 / 10.9 / 10.9 s after the ALTER started | `pg 08P01 query_wait_timeout` 20 x 3, `200` 280 x 3 | PostgREST `200:1800` x 3 and role `200:900` x 3: no failure |
| `qwt10-impatient3s` | `timeout` 546 / 546 / 545, `200` 54 / 54 / 55 | `pg 53300 too many clients` 257 / 257 / 247, `timeout` 43 / 43 / 53 | PostgREST no failure; role `53300` 45 / 45 / 45 sent after, last 4.5 / 4.5 / 4.5 s after the end |
| `qwt10-impatient3s-login1` | `timeout` 544 / 548 / 546 | `53300` 275 x 3, `timeout` 25 x 3 | PostgREST no failure; role `53300` 9 / 1 / 8, last 0.9 / 0.1 / 0.8 s after the end |
| `qt5-patient` | `503 PGRST002` 377 / 368 / 369, `503 PGRST001` 219 / 229 / 226 | `pg 53300` 258 / 263 / 257, `pg 08P01 query_timeout` 26 / 22 / 28, `pg 08P01` 16 / 15 / 15 | PostgREST `503 PGRST002` 246 / 254 / 253 sent after, last 12.3 / 12.7 / 12.6 s after the end; role `53300` 59 / 60 / 58, last 5.9 / 6 / 5.8 s after |

Pool and server state:

- In every arm and repetition, PgBouncer `cl_waiting` was 0 for both roles
  10 s and 30 s after the ALTER ended, Postgres had 0 backends waiting for a
  lock, and the 20 final requests per path (fresh connections) all answered:
  `final_rest_ok_of_20` and `final_pool_ok_of_20` are 20 in all 12 results. No
  arm needed a restart to answer again.
- `qwt10-patient`: PgBouncer disconnected waiting clients after 10 s, 20 per
  role per repetition (log lines `closing: query_wait_timeout` 20 per role,
  matching `pg 08P01 query_wait_timeout` 20 on the role path); PostgREST's
  `PGRST001` (message "Database client error. Retrying the connection.") 17 to
  19 times is the same cut-off seen from PostgREST's pool.
- Abandoned queries piled up on Postgres: backends waiting for the lock
  peaked at 35 and total backends at 36 in all 6 impatient repetitions and in
  the 3 `qt5-patient` repetitions, where PgBouncer, not the client, gives up
  on the query (`max_connections` 40, 3 reserved for superusers), against 21
  and 22 with patient clients (pool 10 per role plus the ALTER). In the
  impatient arm the surplus 14 is derived from 35 - 1 - 10 - 10 and fits
  PgBouncer's log, 24 lines of `closing: client disconnect while server was
  not ready` in each of the 6 impatient repetitions (the role path's destroyed
  connections): PgBouncer closes the server connection of an abandoned client
  and opens a replacement, and the abandoned query keeps waiting in Postgres.
  PgBouncer's login errors then read `server login has been failing, cached
  error: remaining connection slots are reserved for roles with the SUPERUSER
  attribute`, 302 / 302 / 292 log lines in `qwt10-impatient3s`, the cached form
  that `server_login_retry` documents. After the lock cleared, backends read 11
  at 10 s and 11 to 12 at 30 s in that arm (20 with patient clients, 2 and 3 in
  `qt5-patient`).
- `server_login_retry`: with the default 15 s the role path kept failing 4.5 s
  after the ALTER ended in 3 of 3 (45 failed requests sent after, the same count
  each time); with 1 s it failed 0.1 to 0.9 s after in 3 of 3 (1 to 9 requests).
  PgBouncer's log shows the mechanism: `server login failed` 2 / 2 / 2 times
  with the default and 25 / 24 / 25 times with 1 s during the arm (it tried
  again each second), alongside cached-error lines 302 / 302 / 292 and 266 /
  258 / 265. The lever moves the post-lock error window; why the default's
  window is 4.5 s and not 15 s was not separated (the phase of the retry timer
  at the moment the lock cleared is not recorded).
- `qt5-patient` is the longest lingering failure: PostgREST kept answering `503
  PGRST002` (message "Could not query the database for the schema cache.
  Retrying.") for 12.3 / 12.7 / 12.6 s after the ALTER ended, each answer within
  tens of milliseconds, then answered 200 with no action taken (per-second
  series in `evidence`: all 20 requests per second failing until second 42, all
  ok from 43). The PostgREST connection-pool page (read 2026-12-03) says it
  "will retry forever with exponential backoff, with a maximum backoff time of
  32 seconds between retries". Reading, a hypothesis only: the schema-cache
  retry schedule spanned the end of the lock. PostgREST's log (level `error`
  here), the retry times and the effect of `db-channel-enabled` (false here;
  the same page says retries are immediate after a connection loss when it is
  true) were not measured.

The one failed result: `LQ03-qwt10-impatient3s-login1-r1`, "PgBouncer clients
still waiting in the last 5 s". Its samples read `cl_waiting` 0 for every
second from 31 to 70 s, 1 at second 71 (authenticator, `sv_active` 1) and 0 at
72 to 74, with PostgREST's per-second p95 at 790 ms in the same stretch (second
70) and host load average 7.8 before and 12.7 after. Reading: a one-second
host or harness stall that the end-of-run check caught, not state left behind;
recorded as a fail and not retried. Run A (host load 15 to 40) flagged 4 of its
12 LQ03 results on its older, latency-based check; its artifact is not
published.

Wedge: not reproduced. What was tried, all with the stack above and no restart:
a lock held 30 s against PgBouncer cutting waiting clients (`query_wait_timeout`
10 s); clients that abandon queries (3 s) so that Postgres reaches
`max_connections`; PgBouncer's own `query_timeout` 5 s against both paths with
Postgres at `max_connections`; and the default `server_login_retry` 15 s against
1 s. Every arm recovered by itself; the slowest was PostgREST's schema-cache
`503 PGRST002` for about 12.5 s after the lock. The reported wedge lasted until
a restart; nothing here lasted past 12.7 s. Not tried: Supavisor (the hosted
pooler's code is not PgBouncer's), a lock held for minutes, `server_lifetime`
or `server_idle_timeout` changes, `max_client_conn` exhaustion, PgBouncer
session mode, an application that retries failed requests, any hosted project.

Not measured in LQ03: PostgREST's log during the arms, the schema-cache
retry times, `db-channel-enabled` true, connection counts above 40, or more than
one PostgREST instance.

## LQ04 - a short lock_timeout with a retry loop against one shot (run B, 2026-12-03)

LQ04 is 10 results: 9 arms-repetitions (3 arms x 3) and `LQ04-set-leak`; all 10
pass. Long readers (`select count(*), pg_sleep(6) from lq_items`, 2 s gap, so an
ACCESS SHARE holder 75% of the time) run under the LQ02 load; the migration
starts when the current long reader has run 1, 3.5 and 5 s (repetitions 1, 2, 3:
5, 2.5 and 1 s still to go). The same three phases in every arm.

| arm | attempts | time to commit, s | each failed attempt waited, ms | longest reader latency, PostgREST / role, ms | requests slow (over 1.5 s) or failed in the window |
|---|---|---|---|---|---|
| `oneshot` | 1 / 1 / 1 | 5 / 2.5 / 1 | none; the one attempt waited 5008 / 2509 / 1006 | 4963 / 2480 / 960 and 4913 / 2413 / 910 | PostgREST 71 / 21 / 0, role 35 / 10 / 0 (requests sent in the wait that took over 1500 ms or failed) |
| `retry-250ms` | 6 / 4 / 2 | 5 / 3 / 1 | 251 to 252 (55P03) | 222 / 212 / 217 and 171 / 163 / 165 | 0 / 0 / 0 on both paths |
| `retry-1000ms` | 3 / 2 / 2 | 5 / 2.5 / 2 | 1001 to 1007 (55P03) | 975 / 965 / 967 and 923 / 913 / 915 | 0 / 0 / 0 on both paths |

- One shot stalled readers for the whole wait: PostgREST requests sent during
  it had p50 2507 / 1249 / 460 ms, none failed, and both PgBouncer pools filled
  (`cl_waiting` 10 / 10 / 9 for the authenticator role, 10 / 10 / 0 for the
  other).
- The retry loop got the lock about when the long reader ended: 5 / 3 / 1 s
  (250 ms timeout) and 5 / 2.5 / 2 s (1000 ms) after the first attempt against
  the one shot's 5 / 2.5 / 1 s. Readers' longest latency stayed within about
  the timeout (222 ms against 250 ms; 975 ms against 1000 ms) and readers kept
  being answered during the retry window (PostgREST `rest_ok_ended_per_s_in_block`
  19.9 x 3 at 250 ms; 16 / 15.9 / 19.9 at 1000 ms; the arrival rate is 20).
- The 1000 ms timeout filled the authenticator pool in repetitions 1 and 3
  (`cl_waiting` max 10 and 9); the 250 ms timeout did not show waiting clients
  in the 1 s samples (0 x 3), which is not evidence that none waited: a 250 ms
  wait can fall between two samples.
- `LQ04-set-leak` (PgBouncer pool size 1 for the role, so two clients share
  one server connection): a client that ran `SET lock_timeout = '1234ms'`
  outside a transaction and disconnected left the next client reading
  `1234ms` (3 of 3); after `BEGIN; SET LOCAL lock_timeout = '1234ms'; COMMIT`
  the next client read `0` (3 of 3). The PgBouncer docs (read 2026-12-03) say
  `server_reset_query` "is not used" with transaction pooling.

Reading: the retry loop cost nothing in time to commit beyond the next
attempt boundary (rep 2 of `retry-250ms`: 3 s against 2.5 s) and cut the
readers' longest stall from the long reader's remainder (5 s, 2.5 s, 1 s) to
about the timeout. Each failed attempt is a 55P03 the migration runner must
treat as retryable. Three phases and three repetitions per arm; the phases
were chosen, not sampled.

Not measured in LQ04: jittered backoff, a loop with a total deadline, a long
reader that does not end inside the attempt budget (40 attempts), DDL that
needs a table rewrite, `SET` through Supavisor, a hosted project.
