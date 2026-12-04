# lock-queue

What happens to readers, to PostgREST and to a transaction-mode PgBouncer
while a migration waits for an ACCESS EXCLUSIVE lock, what `lock_timeout`
bounds in a migration of several statements, and which migration shape keeps
the damage small. Local Docker only: Postgres 17, PgBouncer 1.25.2 in
transaction mode and PostgREST 14.18, one container each, 1 GB each. No
managed project, no PAT, no OpenTofu state.

The cases behind the questions: a migration with two `ALTER TABLE` statements
and a `lock_timeout` that blocked traffic for up to twice the timeout; an
ACCESS EXCLUSIVE migration with no `lock_timeout` that queued every reader,
used up the connection pool and took dependent services down; and a pooler
that stayed unusable after the lock cleared until it was restarted.

Method: LQ02-LQ04 start a fresh stack per arm (nothing carried over, nothing
restarted inside the arm), run a steady open-loop read load (`LQ_REST_RATE`
default 20 and `LQ_POOL_RATE` default 10 requests a second; every RUNLOG figure
assumes the defaults, and LQ02's pass band assumes 20), take locks with
direct Postgres connections, and reads the result off per-request records and
once-a-second server samples. A measured `fail` is recorded, not retried.
Every arm runs LQ_REPS times (3). The host was busy with other work during the
runs (load average in each result); latencies are read against the same run's
baseline window, not across runs. LQ01 runs on one Postgres container alone
(no pooler, no load), with fresh tables per repetition; its blockers release
at 0.85 T so that each wait ends before its timeout.

## Modules

| id | question |
|---|---|
| LQ01 | What does `lock_timeout` T bound when a migration has K statements in one transaction? Readers' longest block against K and T, for `SET`, `SET LOCAL`, `statement_timeout`, one multi-statement message, and which of `lock_timeout` and `statement_timeout` fires first. |
| LQ02 | While the ALTER waits, do new readers queue behind it? PostgREST latency and its pool-timeout errors (504 `PGRST003` on this version), PgBouncer `cl_waiting`, Postgres lock waiters, and recovery time, with no `lock_timeout`, with `lock_timeout` 2 s, and with `statement_timeout` 3 s on the reader roles. |
| LQ03 | Does the pooler recover once the lock clears, with no restart? Patient and impatient clients, PgBouncer `query_wait_timeout`, `query_timeout` and `server_login_retry`, Postgres `max_connections` 40; whether a wedge can be made. |
| LQ04 | Short `lock_timeout` with a retry loop against one shot, under long readers; and whether `SET lock_timeout` through transaction-mode PgBouncer leaks to the next client. |

## Run

```
make probe                       # all four modules (about 45 minutes), writes evidence/<ts>/
make probe ONLY=LQ01             # one module
LQ_TIME_SCALE=0.3 LQ_REPS=1 make probe ONLY=LQ02   # a smoke run of shortened phases (LQ_TIME_SCALE default 1, LQ02-LQ04 only)
LQ03_ARMS=<id,...> make probe ONLY=LQ03             # a subset of arms (also LQ02_ARMS, LQ04_ARMS; LQ01_VARIANTS for LQ01)
make facts                       # measurements of the newest run as markdown
make publish-evidence RUN=evidence/<ts>/run-<stamp>.json
make unit                        # lib/*.test.ts: aggregation, config rendering, log parsing (no Docker)
make clean                       # remove containers and the network left by a killed run, .env and work/pgb configs
make all                         # make probe, then publish-evidence on the newest run
```

Needs Docker, `bun`, and the three images (pinned by digest in `lib/stack.ts`).
`make probe` writes a random password to `.env` (gitignored). Containers are
`lab369-pg`, `lab369-pgb`, `lab369-rest` on network `lab369-net`, published on
loopback ports from `LQ_BASE_PORT` (default 55482) to +3.

## Layout

- `lib/stack.ts`: the three containers, their configs, readiness waits.
- `lib/load.ts`: the open-loop generator (PostgREST requests and PgBouncer
  requests), per-request records.
- `lib/sample.ts`: once-a-second `SHOW POOLS`, `pg_stat_activity`, PostgREST
  `/metrics`.
- `lib/arm.ts`: one load arm end to end and the table cells read off it.
- `lib/pgops.ts`: the blocker (a long SELECT) and the migration.
- `lib/stats.ts`: percentiles, windows, recovery figures (pure, tested).
- `tests/lq0N-*.ts`: the four modules.

## Results

RUNLOG.md has the tables, the per-repetition figures and what was not
measured. In one line each (n = 3 per arm, local Docker, Postgres 17.11,
PgBouncer 1.25.2, PostgREST 14.18):

- LQ01: `lock_timeout` T bounds each statement's wait for its lock. In a
  transaction of K ALTERs the first table's lock is held to the end, so its
  readers were blocked up to about K x T (5.1 s for K = 3, T = 2 s, with the
  waits staged at 0.85 T and no timeout firing); `statement_timeout` behaves the same per statement and fails with
  57014 where `lock_timeout` fails with 55P03 (one `statement_timeout` cell
  failed with 57014 once, read in RUNLOG as a late timer on a loaded host).
- LQ02: a reader holding ACCESS SHARE blocked nobody; the ALTER waiting behind
  it blocked every later reader. Both PgBouncer pools of 10 filled within a
  second; PostgREST answered 504 `PGRST003` after its 10 s acquisition
  timeout; everything recovered within about a second of the commit.
- LQ03: no wedge reproduced. Every arm recovered with no restart (one
  repetition failed the end-of-run check on a single second of `cl_waiting` 1
  during a host stall; RUNLOG reads it as the host, not state left behind); the longest
  lingering failure was PostgREST's 503 `PGRST002` for about 12.5 s after the
  lock, when PgBouncer's `query_timeout` had cut its connections with Postgres
  at `max_connections`.
- LQ04: a 250 ms `lock_timeout` with a retry loop committed about when one
  shot did and held the readers' longest stall to about 220 ms against up to
  5 s; `SET lock_timeout` through transaction-mode PgBouncer reached the next
  client, `SET LOCAL` did not.
