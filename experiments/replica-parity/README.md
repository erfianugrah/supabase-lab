# replica-parity

Status: RPA01, RPA02 and RPA03 ran on 2026-12-04, one run each (n = 1), on
throwaway Small projects with a same-region replica; results and measurement
caveats are in `RUNLOG.md`. RPA03 arm B ran and measured nothing: the module's
check never matched the replica's settings within 6 minutes, and an unreachable
replica and an unapplied setting are not separated. Arm T of RPA03, the `restart`
arm of RPA01 and phase `late` of RPA02 did not run. RPA04 has not run (the
OpenAPI document read 2026-12-03 lists no route that promotes a replica;
work-supabase-lab#372). The pure helpers have unit tests
(`make test`). The figures in the prior-art table and the "Measured elsewhere"
list below belong to other experiments' records, not to this experiment's runs.

Does a read replica run the same sized Postgres settings as its primary, how
big is its volume next to the primary's, what does `hot_standby_feedback` do
to replay when a replica query outlasts `max_standby_streaming_delay`, and what
disk does a promoted replica end up with? Four reported claims; RPA01 to RPA03
ran once on 2026-12-04 (`RUNLOG.md`) and RPA04 has not run:

- a replica ran default planner and memory settings while its primary ran
  sized ones, and `postgres-config` overrides may not reach it;
- replica creation failed with "No space left on device" after about 3 GB of
  WAL replay, on a replica volume of about 8 to 10 GB;
- `hot_standby_feedback` on plus a long replica query against primary VACUUM
  stalls replay (RR01l measured the 30 s cancel with feedback off only);
- promoting a replica right-sizes its disk to 1.25x the database size.

Self-provisioning, no OpenTofu state: the same shape as `replica-routing`,
`restore-paths` and `compute-disk`, the experiments this one is built from.
Each module creates a throwaway `rpa-*` project on the Pro org, applies
`pitr_7` (a replica waits for a completed physical backup; sfp-platforms S07),
creates a same-region replica, measures, and removes the replica and deletes
the project in `finally`. Run from source with bun (`harness/pvlab.mk`).

A note on ids: the four questions were first numbered RP01 to RP04, which are
`restore-paths` ids (that experiment's modules are RP01 to RP10). The modules are
RPA01 to RPA04; the mapping is one to one.

## Prior art (searching-prior-art sweep, 2026-12-03)

| store | hits | what it settles |
|---|---|---|
| supabase-lab AGENTS.md, RUNLOGs | RR01l-n, RR02d, RR08g/i/k/l/m/n, RR09 run 1, RR10, sfp-platforms S07, compute-disk D03, restore-paths RP09 | the 30 s cancel with feedback off; feedback on with 1-7 s reads and with one 120 s transaction; a 0.2 s lock with feedback on under short reads; config propagation of two hot-standby parameters; replicas added after about 4 GB never served; ENOSPC on two replicas whose primaries had 24 GB; one disk change per four hours |
| lexicanum `supabase-read-replicas` | published RR01-RR13 | same; says a replica's disk size and whether it follows a primary's resize "was not read" |
| docs mirror, read 2026-12-03 | usage page, getting-started, custom-postgres-config, hot-standby (Postgres) | replica disk is 1.25x the PRIMARY'S DISK (the billing page's 8 GB primary, 10 GB replica example); a replica needs a completed physical backup and Small or above; `postgres-config` parameters with Restart: Yes restart the primary and any replicas; Postgres: feedback prevents cleanup conflicts, Access Exclusive locks taken on the primary conflict with standby queries, an idle-in-transaction lock holder is terminated, not cancelled |
| OpenAPI document, read 2026-12-03 | `read-replicas/setup`, `read-replicas/remove`, `config/database/postgres`, `config/disk`, `config/disk/util` | no promotion path; `random_page_cost` is not a key of `UpdatePostgresConfigBody`; the keys include `effective_cache_size`, `work_mem`, `maintenance_work_mem`, `shared_buffers`, `max_connections`, `max_worker_processes`, `hot_standby_feedback`, `max_standby_streaming_delay`, `restart_database` |
| session history, board | nothing earlier on these questions | no earlier run |
| supabase/supabase code search | four promotion route spellings, no match | a search, not proof that no route exists |
| work-only stores (Notion, Slack, Linear) | not searched by this worker | - |

Measured elsewhere and therefore not re-run as findings:

- RR01l/m/n: feedback off, delay 30 s (`source` default), repeatable-read replica
  transaction cancelled 6 of 6 about 30 to 32 s after UPDATE+VACUUM or an ACCESS
  EXCLUSIVE lock, replay stopped for that long. RPA03 arm A repeats it once as a
  control on a same-region pair so the feedback-on arms have a same-run baseline.
- RR08g/i/k: `PUT config/database/postgres` set `max_standby_streaming_delay` and
  `hot_standby_feedback` on both nodes by the first read 10 s later, no restart,
  6 of 6 changes; RR02d once read the old value on the replica. So "do overrides
  reach the replica" is answered for those two parameters; RPA01 asks it for the
  sizing parameters.
- RR08l/m/n: feedback on, 1 to 7 s Data API reads: 0 snapshot conflicts, reads at
  most 250 ms stale; one 120 s replica transaction: not cancelled, VACUUM left
  30,000 to 210,000 dead rows per pass; a 0.2 s lock: replay waited 3 to 5 s, no
  read cancelled (each read ended within about 7 s, under the 30 s delay).
- RR09 run 1 and RR10: replicas added after about 4 GB never served in 45 to 60
  minutes; both replicas that followed a large write logged `No space left on
  device` while their primaries had 24 GB disks; replica volume sizes not read.

## Modules

| id | question | what is new against the record |
|---|---|---|
| RPA01 | `pg_settings` on both nodes (all rows: value, unit, source, sourcefile, context): which differ, the seven named parameters side by side, the hot-standby floor parameters, same value with a different source; then `PUT config/database/postgres` with `work_mem`, `effective_cache_size`, `maintenance_work_mem` read back on both nodes every 10 s with postmaster start before and after; `random_page_cost` (not a published key) recorded verbatim; opt-in `restart` arm (`max_worker_processes` +2, `restart_database` true) | the sizing parameters on a replica; the propagation of non-standby parameters; the restart behaviour the custom-config page describes |
| RPA02 | replica filesystem against the primary's disk: at the default disk (2 GB on the 2026-12-04 run's Small primary), with the replica attached through a grow to 24 GB (does it follow), for a replica created after the grow, whether `config/disk` answers for the replica identifier, whether the replica is a listed project; a 4 GB load with both filesystems sampled every 30 s, replica row count, lowest free space, ENOSPC lines; opt-in `late` phase: a replica added after the load | the replica volume sizes RR10 left unread; whether a replica follows a resize; free space on the replica while it replays |
| RPA03 | arms A (control), B, L, Li, L10 (opt-in T): a repeatable-read replica transaction held 120 s, against UPDATE+VACUUM (A, B) or a 0.2 s ACCESS EXCLUSIVE lock (L, Li, L10) or DELETE + VACUUM (TRUNCATE) (T), feedback on or off, delay 30 s or 10 s, running or idle in transaction; per arm the replay stall, the transaction's fate and the second it ended, conflict deltas, `replay_lag`, replica xmin age, VACUUM not-yet-removable | a transaction LONGER than the delay holding a lock under feedback on; idle in transaction; a delay other than 30 s with feedback on; replay stall figures for RR08m's shape |
| RPA04 | an observer with an operator step: baseline (database size, primary disk, replica filesystem), then the operator promotes the replica; afterwards the promoted node's `config/disk`, filesystem and database size, both ratios (1.25x the primary's disk, the docs' wording; 1.25x the database size, the reported claim) | everything; no promotion path is known to the lab |

RPA04 cannot be driven by the harness. The public OpenAPI document (read
2026-12-03) has no promotion route, the docs mirror has no promotion page, and
a code search of supabase/supabase for four spellings found nothing. The
module records the identifier to promote in its log and watches for the
signature (replica entry gone from the primary's pooler config, `pg_is_in_recovery()`
false on the old entry, or the identifier listed as a project) for
`PVLAB_RPA4_WAIT_MIN`. If the owner finds a route, `PVLAB_ENDPOINT_RPA_PROMOTE_URL`
(with `{ref}` and `{replica}` substituted, PAT as Bearer) lets the module call
it. Without a promotion inside the wait the module ends as "not promoted", a
result about the lab's access.

## How each reading is taken

- Settings: a session-pooler connection to each node (`rr.ts` `sessionClient`),
  `select ... from pg_settings`. `sourcefile` is empty for roles that may not read
  it; the module records whether it was readable. The list of parameters that
  differ for reasons other than tuning (`NODE_SPECIFIC`, `lib/rpa.ts`) is fixed in
  source before any run; the differences outside it are listed in full.
- A replica's volume: node_exporter text from `https://<replica identifier>.supabase.co/customer/v1/privileged/metrics`
  (basic auth, the project's service_role key; RR09 read the replica's disk counters
  there), the `/data` mount's `node_filesystem_size_bytes` and `avail_bytes`.
  Whether the replica host answers is recorded per sample (`replica_metrics_http`).
  The primary's volume comes from the same endpoint on the project host and from
  `GET config/disk` and `config/disk/util`.
- Replay stall: a heartbeat row inserted on the primary every 250 ms, the age of
  the newest one read on the replica every 500 ms; a stall is a run of ages over
  2,000 ms (RR02's threshold, chosen, not measured). `pg_stat_replication`
  `replay_lag` and the walsender's `backend_xmin` age every second.
  `pg_stat_database_conflicts` is recorded but its reads lag (RR01), so it is
  secondary evidence.
- Disk grow: `POST config/disk` once per project, because a second change within
  four hours is refused (D03). That is why RPA02 orders its phases default disk,
  grow with the replica attached, replica created after the grow.

Not covered here: promotion of a replica by an automated path (above); a replica
in another region; more than one replica; compute sizes above Small; Data API
reads (RPA03 uses direct session transactions, so PostgREST's retry of cancelled
transactions, RR08, is out of the path); the `no_restart` deferral (the custom-config
page says a node restarting alone can fail the replica; RPA01 does not try to
cause it). Replica fetch stalls on a WAL fault are a separate question.

## Cost and approval

List prices from the docs mirror read 2026-12-03, not metered (earlier RUNLOGs
also say "not metered"): Small compute $0.0206 an hour, `pitr_7` $0.137 an hour,
disk $0.125 per GB-month beyond the 8 GB included; compute and PITR bill every
started hour; replica compute is its own line and compute credits do not apply
to it; a replica's disk is billed at 1.25x the primary's. A Small primary, a
Small replica and `pitr_7` together are about $0.18 an hour. Disk for a
few hours is cents. Rounding up to whole hours:

| target | module | Small primary | Small replica | add-ons | typical wall time | billed hours | about |
|---|---|---|---|---|---|---|---|
| `make settings` | RPA01 | 1 | 1 | `pitr_7` | 30 to 45 min, 60+ with `restart` (2026-12-04 run, default arms: 3.4 min) | 1 to 2 | $0.18 to $0.36 |
| `make volume` | RPA02 | 1, disk grown to 24 GB | 2 in turn (3 with `late`) | `pitr_7` | 90 to 150 min, +60 with `late` (2026-12-04 run, default phases: 34.4 min) | 2 to 4 | $0.36 to $0.75, plus replica compute for each extra started hour |
| `make feedback` | RPA03 | 1 | 1 | `pitr_7` | 45 to 60 min (5 arms of about 2.7 min each, plus seed, replica and two setting changes; 2026-12-04 run: 20.7 min, arm B included) | 1 to 2 | $0.18 to $0.36 |
| `make promote` | RPA04 | 1 | 1, then a promoted Small project | `pitr_7` | up to `PVLAB_RPA4_WAIT_MIN` (90) plus 30 min | 2 to 3 | $0.36 to $0.55 |

All four together are a few dollars at list price. What needs the owner's
approval before any of it runs: creating billable projects, replicas and the
`pitr_7` add-on on the Pro org; `POST config/disk` (RPA02); `PUT
config/database/postgres` on the throwaway projects (RPA01, RPA03; RPA01 `restart`
restarts both nodes); and for RPA04 a manual promotion by someone with the
access to do it (Dashboard or support), outside the harness. `PVLAB_PEER_RPA_PRIMARY`
reuses an existing primary instead (never deleted, previous overrides restored);
do not point it at a project that matters.

## Run

```bash
# SUPABASE_ACCESS_TOKEN is a PAT; PVLAB_ORG_PRO is the Pro org slug. Inject the token per command.
sx SUPABASE_ACCESS_TOKEN -- env PVLAB_ORG_PRO=<pro-org-slug> make settings    # RPA01
sx SUPABASE_ACCESS_TOKEN -- env PVLAB_ORG_PRO=<pro-org-slug> make volume      # RPA02, detached, log in evidence/<ts>/run.log
sx SUPABASE_ACCESS_TOKEN -- env PVLAB_ORG_PRO=<pro-org-slug> make feedback    # RPA03, detached
sx SUPABASE_ACCESS_TOKEN -- env PVLAB_ORG_PRO=<pro-org-slug> make promote     # RPA04, detached; promote the identifier the log names
make test                                                                     # unit tests of the pure helpers, no network
make sweep                                                                    # delete rpa-* projects left by a run that died
```

Knobs are listed in the Makefile and in each module's header; the common ones
are `PVLAB_RPA_REGION` (default ap-southeast-1), `PVLAB_RPA_ORG_ROLE` (default
pro), `PVLAB_RPA_KEEP=1` (skip teardown) and `PVLAB_RPA_REFS_FILE` (a path
outside git; when set, each project a run creates is appended to it so that
`make sweep` or a manual delete can find it after a run dies). Output lands in
`evidence/<timestamp>/` (gitignored: reports carry project refs and hostnames);
`make publish-evidence RUN=evidence/<ts>/run-<stamp>.json` writes the redacted copy.
