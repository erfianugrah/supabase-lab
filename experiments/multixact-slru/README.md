# multixact-slru

How many MultiXact ids a hot parent row costs when many sessions lock it
(foreign-key inserts, `SELECT ... FOR SHARE`), what that does to the MultiXact
SLRU caches (`pg_stat_slru`), and what it does to per-batch latency. The
workload models a production report: about 6,400 MultiXacts a minute, a very
large count of MultiXact SLRU block accesses, and batch latency going from
15 ms to 32 ms while many sessions contend on one hot row.

Local Docker only: no managed project, no PAT, no OpenTofu state. Containers
are `lab365-*` on 127.0.0.1 (ports 55463 and up inside the assigned
55461-55469), server `--memory 2g --memory-swap 2g`, pgbench client container
`--memory 1g` sharing the server's network namespace. No CPU limit is set, and
the Docker Desktop VM is shared with other work: every run records the VM load
average and the server and client CPU mid-run (see RUNLOG.md).

Method: pgbench custom scripts (`-l` per-transaction log, exact percentiles),
5 s warm-up then 20 s measured (`MX_SECONDS`, default 20; a value under 5 falls
back to 20), n runs per arm (default 3, `MX_RUNS`; `MX02_LEVELS` picks MX02's
buffer levels from `default,x2,x4,x16,x128`, default all), arms
alternating A, B, C, A, B, C so drift favours none; fresh tables before every
run; each metric reported as "median (min-max)" over the runs. The multixact
count is read twice (the live counter `mxid_age('1'::xid)` and
`pg_control_checkpoint()` after a `CHECKPOINT` on each side) and the run is
flagged when they differ by more than 1. Rows committed against the log are
recorded as a cell (`rows_diff`), not checked by the module.

## Modules

| id | question | arms |
|---|---|---|
| MX00 | What each image is: SLRU buffer settings and `pg_stat_slru` row names on PG15 and PG17, stock and Supabase; which lock modes the generator puts in a MultiXact | stock 17, Supabase 17, stock 15, Supabase 15 |
| MX01 | Generator: MultiXact rate, member/offset SLRU blocks and batch latency for FK inserts, FK inserts with a savepoint per insert, `SELECT ... FOR SHARE`, each with and without a parent-row update; rate-limited arms near the real rate; `synchronous_commit` on | stock 17, 16 arms |
| MX02 | PG17 `multixact_member_buffers` / `multixact_offset_buffers` at 1, 2, 4, 16 and 128 times the default | stock 17, 5 containers |
| MX03 | Mitigations: no foreign key, one savepoint per batch, update on a side table, 16 parent rows, rarer updates | stock 17, 7 arms |
| MX04 | Stock `postgres` against `supabase/postgres` at defaults, PG17 and PG15 | 4 containers |
| MX05 | Hosted: do postgres-config overrides carry the buffer settings. Scaffold only, read-only, self-skips without a ref and PAT, applies nothing | none |
| MX06 | Client count (8, 16, 32, 64) against the FK-over-control latency penalty: where it starts | stock 17, 8 arms |

## Run

```
make probe                       # MX00-MX06, about 60 minutes at n = 3
make probe ONLY=MX02 MX_RUNS=5   # one module, 5 runs per arm
make facts                       # measurements of the newest run as markdown
make publish-evidence RUN=evidence/<ts>/run-<stamp>.json
make unit                        # unit tests of the pure helpers (scripts, log parser, percentiles)
make clean                       # remove lab365-* containers a killed run left, and .env
```

Needs Docker, the pinned images (digests in `lib/rig.ts`; MX00 and MX04
pull what is missing) and Bun. `make probe` writes a random password to
`.env` (gitignored). Modules remove the containers they created before they
return.

## Results

Headline (RUNLOG.md has the arms, spreads and what was not measured): on
PG17.11 a hot parent row costs one MultiXact per locking transaction (about
one member per concurrent client), and that alone changed batch latency little.
Updating the same row while foreign keys lock it, at 64 clients, gave member
SLRU block reads (about 30% of accesses) and a batch p50 2.6 to 4 times the
no-lock control in MX01, MX04 and MX06 (about 2.1 times in MX02's and MX03's
base arms); raising `multixact_member_buffers` / `multixact_offset_buffers`
to 16 times the default removed the reads and recovered about 15 to 20% of the
latency; moving the update to another row or table, or spreading over 16 parent
rows, removed the penalty. At 4,359 and 23,706 MultiXacts a minute (the
production report this models had about 6,400) there was no latency effect and
no member reads. Stock and Supabase
images behaved alike; PG15 has no buffer setting.
Prior art in this lab: `auth-users-locks` measured the lock modes of DDL on
`auth.users` (AL01-AL03) and does not touch row-level locks, MultiXacts or
the SLRU counters.
