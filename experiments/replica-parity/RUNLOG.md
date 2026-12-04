# replica-parity RUNLOG

Chronological record of what was run. Project refs, org slugs and the
vantage's address are not recorded; the published artifact, once there is one,
is the redacted copy under `out/<date>/`.

## 2026-12-03 - scaffold

Status: not measured - scaffold only, not applied. No project, replica, add-on
or disk change was created, and no mutating Management API call was made.
What exists: four modules (RPA01 to RPA04), a Makefile, `lib/rpa.ts` and
`lib/pair.ts`, and unit tests of the pure helpers (`make test`). The modules
typecheck (`bun run typecheck`). Nothing here has run against the platform, so
the first live run will find module defects as well as platform behaviour;
record those separately from findings.

Questions, each a reported claim without a measurement:

- RPA01: a replica runs default planner and memory settings while its primary
  runs sized ones; `postgres-config` overrides may not reach it.
- RPA02: replica creation fails with ENOSPC after about 3 GB of WAL replay on a
  replica volume of about 8 to 10 GB.
- RPA03: `hot_standby_feedback` on plus a long replica query against primary
  VACUUM stalls replay.
- RPA04: promotion right-sizes a replica's disk to 1.25x the database size.

### Prior-art ledger (searching-prior-art, 2026-12-03)

```
store                | hits                                   | what it settles
supabase-lab         | RR01l-n, RR02d, RR08g/i/k/l/m/n,       | 30 s cancel with feedback off; feedback on with 1-7 s reads and
                     | RR09 run 1, RR10, S07, D03, RP09       | one 120 s transaction; 0.2 s lock with feedback on under short reads;
                     |                                        | two hot-standby parameters reach the replica with no restart; replicas
                     |                                        | added after ~4 GB never served; ENOSPC on two replicas whose primaries
                     |                                        | had 24 GB; one disk change per four hours
lexicanum            | supabase-read-replicas                 | same, published; replica disk size and whether it follows a resize
                     |                                        | "was not read"
docs mirror          | usage, getting-started, custom config, | replica disk 1.25x the primary's disk (8 GB primary, 10 GB replica);
(read 2026-12-03)    | Postgres hot-standby                   | restart-required parameters restart replicas; Access Exclusive locks
                     |                                        | conflict with standby queries; idle-in-transaction holder terminated
OpenAPI (2026-12-03) | read-replicas, config/*                | no promotion route; random_page_cost not a config key
session history      | 0                                      | -
board                | 363 (this work); 335 (replica fetch stall) | no earlier run on these questions
supabase/supabase    | 0 for four promotion route spellings   | a search, not proof of absence
code search          |                                        |
Notion, Slack,       | not searched by this worker            | -
Linear               |                                        |
```

Sub-questions dropped because the record answers them, and where each reappears:

- "Does a replica cancel a long query at max_standby_streaming_delay with feedback
  off": RR01l/m/n, 6 of 6. RPA03 arm A repeats it once as a same-run control.
- "Do `max_standby_streaming_delay` and `hot_standby_feedback` overrides reach the
  replica": RR08g/i/k, 6 of 6 changes, no restart. Not re-run; RPA01 asks it for
  `work_mem`, `effective_cache_size` and `maintenance_work_mem`.
- "Does feedback on stop snapshot conflicts under 1-7 s reads, and does a 120 s
  replica transaction hold back primary VACUUM": RR08l/m. Not re-run as findings;
  RPA03 arm B repeats the shape with longer holds only to give arms L, Li and
  L10 a same-run feedback-on baseline.
- "Does a replica added after about 4 GB serve": RR09 run 1, RR10 (never within
  45 to 60 minutes). RPA02 phase `late` is opt-in and asks for the volume and the
  log, not for the outcome again.

### What to record when a module first runs

- Module id, date, org plan, the exact environment knobs, the artifact path.
- RPA01: the full `differing_other_names` list and whether `sourcefile` was
  readable for the role; any `PUT` that answered other than 200.
- RPA02: the primary's `config/disk` and filesystem, the replica's filesystem
  and the HTTP status of its metrics endpoint at every sample, and whether `config/disk`
  answered for the replica identifier. If the replica host does not answer
  metrics, the replica volume is not measured: say so, do not infer it.
- RPA03: per arm, one row; the arms interact only through the table's growth
  (A, B update rows), so quote the arm order with the figures.
- RPA04: whether a promotion happened at all, by what path, and the signature
  that showed it.
- Cost: not metered unless the invoice line is read; say which.

## 2026-12-04 - first hosted runs: RPA01, RPA02 and RPA03 (one run each, n = 1)

Status: measured, except what "Not measured and not run" lists. Every figure from
these runs is pasted from the artifact or marked derived (arithmetic on artifact
figures, or on a constant named from the module source); figures from other
records, the docs mirror and module constants are cited where they appear, and an
inference is labelled as one.

### Run conditions

- Start times (artifact `startedAt`, UTC): RPA01 05:52:54, RPA03 05:53:14, RPA02
  05:53:34, in parallel with PAR01 of `pitr-after-restore` (05:52:34). Finish
  times: RPA01 05:56:21, RPA03 06:13:56, RPA02 06:27:58.
- Each replica-parity module created its own throwaway Small project
  (`size_requested` small, requested region ap-southeast-1) and its own
  same-region replica, RPA02 two replicas one after the other. With PAR01 of
  `pitr-after-restore`, four projects existed at once. Teardown deleted every
  replica-parity project (RPA01p, RPA03p, RPA02p: replica remove 204, project
  delete 200).
- Org: the lab's Team-plan org, passed through `PVLAB_ORG_PRO` (the arrangement
  the `edge-burst` runs used). The plan is the operator's statement; no RPA
  result records it. The READMEs and the module headers say "Pro org" after the
  environment variable's name.
- Run from source with bun 1.3.14 on the macOS orchestrator (`where` local), lab
  commit 88d71593, default knobs: no `PVLAB_RPA*` override, so RPA01 ran arms
  `dump,propagate`, RPA02 phases `size,grow,load` and RPA03 arms `A,B,L,Li,L10`.
- The four parallel runs shared one orchestrator and one access token.
  Orchestrator load was not recorded. No result in these artifacts carries
  `host_suspended_s`. Cost not metered.
- Artifacts (redacted, each with a `.facts.md` beside it; the facts files were
  re-rendered with `bun harness/src/run.ts --facts` on 2026-12-04, identical
  apart from one trailing newline):
  - RPA01 `out/2026-12-04/run-2026-12-04T05-52-54-353Z.json`
  - RPA03 `out/2026-12-04/run-2026-12-04T05-53-14-495Z.json`
  - RPA02 `out/2026-12-04/run-2026-12-04T05-53-34-632Z.json`
- Evidence note, RPA01 artifact: after publishing, the replica's `restore_command`
  value in the RPA01b (pg_settings) row's evidence field was replaced by
  `<redacted: platform restore command>` in the JSON (the `.facts.md` never held
  it), because its command-line form was found only in a non-public
  source. The primary's `archive_command` value was left as published: the same
  string is in the public supabase/postgres repository
  (`ansible/files/postgresql_config/custom_walg.conf`, with `archive_timeout`
  120). That JSON is therefore not the harness's byte output.

Replica creation, all four (the `read-replicas/setup` rows: RPA01c, RPA02c,
RPA02f, RPA03c): setup answered 204 on the first attempt every time, and the first
session connection to the replica came 182, 182, 182 and 181 s after the call
(polled every 15 s). No 400 wait for a completed physical backup (sfp-platforms
S07) was seen. Not the question of any module.

### RPA01 - settings parity and override propagation

Small primary, `pitr_7` (HTTP 200), same-region replica; create HTTP 201,
ACTIVE_HEALTHY after 10 s; first replica session connection after 182 s. Row ids
repeat in this artifact: RPA01b is both the add-ons row and the pg_settings row,
and RPA01c is both the replica setup row and the PUT row; the titles below name
which.

RPA01b (pg_settings), both nodes read over a session connection (`in_recovery`
primary false, replica true):

| reading | result |
|---|---|
| parameters read | 482 on the primary, 482 on the replica |
| values that differ | 8; 8 in the pre-registered node-specific list (`NODE_SPECIFIC`), 0 other |
| the 8 (artifact evidence field) | `archive_command`, `archive_mode`, `archive_timeout`, `hot_standby`, `in_hot_standby`, `primary_conninfo`, `restore_command`, `transaction_read_only` |
| same value, different source | 1: `recovery_target_timeline`, `latest (default)` on the primary, `latest` from `read-replica.conf` on the replica |
| `sourcefile` readable | yes on both nodes |
| hot-standby floor (`max_connections`, `max_worker_processes`, `max_wal_senders`, `max_prepared_transactions`, `max_locks_per_transaction`) | replica >= primary on all five |

The seven named parameters before any override: the same string on the primary
and on the replica, and the same source file on both
(`/etc/postgresql-custom/generated-optimizations.conf`):

| parameter | artifact string (both nodes) |
|---|---|
| `effective_cache_size` | `1966088kB` (setting 196608, unit 8kB; see the display defect below) |
| `work_mem` | `5120kB` |
| `random_page_cost` | `1.1` |
| `shared_buffers` | `655368kB` (read as setting 65536, unit 8kB; inferred by analogy with `effective_cache_size`, not tested) |
| `maintenance_work_mem` | `131072kB` |
| `max_connections` | `90` |
| `max_worker_processes` | `6` |

Display defect (module, not platform): `show()` in `lib/rpa.ts` prints the
setting and the unit with no separator, so a parameter whose unit is `8kB` reads
`1966088kB` for setting 196608 next to the unit 8kB. Read as kB it would be about
1.9 GiB; 196,608 x 8 kB is 1,536 MiB (derived). The same artifact supports the
split for `effective_cache_size`: the RPA01c (PUT) match test compares setting x
unit in bytes with the 1537MB it asked for and passed on both nodes, and only
196736 x 8 kB equals 1537 MiB. `shared_buffers` (`655368kB`) would split the same
way into 65536 x 8 kB, 512 MiB (derived); that split is an inference, because no
test in the run covers that parameter.

RPA01c (PUT config/database/postgres), merged over the current overrides:

| reading | result |
|---|---|
| asked | `work_mem` 13MB, `effective_cache_size` 1537MB, `maintenance_work_mem` 97MB |
| PUT | HTTP 200; the GET afterwards returned the same three values |
| first read of each node | primary matched after 10 s, replica matched after 10 s |
| postmaster start | unchanged on both (`primary_restarted` no, `replica_restarted` no); project ACTIVE_HEALTHY |
| after, both nodes | `work_mem` 13312kB, `maintenance_work_mem` 99328kB, `effective_cache_size` `1967368kB` (196736 x 8kB); source file `/etc/postgresql-custom/custom-overrides.conf` on both |

The loop reads both nodes every 10 s after the call, so 10 is its poll interval:
both nodes showed the new values at the first read, and the run does not say how
much sooner they did.

RPA01d, `PUT` with `random_page_cost` "1.1" (not a key of `UpdatePostgresConfigBody`
in the OpenAPI document): HTTP 400 `{"message":": Unrecognized key: \"random_page_cost\""}`;
afterwards `random_page_cost` read 1.1 on the primary and 1.1 on the replica, the
value the generated file already set.

Reading: the reported claim (a replica on default planner and memory settings
while its primary ran sized ones) was not reproduced. On one Small primary and a
replica attached 182 s after the setup call, all seven named parameters
(including `random_page_cost`) read the same value from the same generated file,
and an override of three of them reached both nodes by the first read with no
restart. Scope: one project, one replica created on a freshly created primary,
compute never resized with the replica attached. A resize with a replica
attached, other compute sizes and a postmaster-context override are not covered
(the `restart` arm did not run).

### RPA02 - replica volume, grow, load

Small primary at the default disk, `pitr_7` (HTTP 200). A replica's filesystem is
the `/data` mount in the node_exporter text served from the replica's own host
(`replica_metrics_http` 200 in every sample); `config/disk` and `config/disk/util`
are Management API reads. Space readings in RPA02g are
`node_filesystem_avail_bytes` (available to unprivileged users; the artifact's
keys call it "free").

RPA02d, default disk:

| reading | primary | replica |
|---|---|---|
| `config/disk` | HTTP 200, `size_gb` 2, type gp3 | HTTP 400 (`replica_config_disk_http`), size not read |
| `config/disk/util` | HTTP 200, `fs_size_gib` 1.93, `fs_avail_gib` 1.68 | HTTP 400 (`replica_util_http`) |
| `/data` from node_exporter | 1.93 GiB | 7.84 GiB, 7.65 GiB avail (`replica_free_gib`) |
| `/` from node_exporter | 9.74 GiB | 9.74 GiB |
| listed in `GET /projects` | - | no (`replica_listed_as_project`) |

The module's `replica_over_primary_fs` is 4.05 (replica `/data` over primary
`/data`, computed from unrounded byte counts). The documented figure is 1.25
(recorded in the artifact as `docs_claim_replica_over_primary`): per the docs
mirror read 2026-12-03, a replica's disk is 1.25x the primary's disk, priced with
an 8 GB primary and a 10 GB replica. That is a documented figure, not a
measurement. Earlier lab records read 2 GB for a newly created project on several
occasions (compute-disk D10 and D12, Micro, October; region-move RM02b,
2026-11-23; the heap control of orioledb OR01a) and 8 GB on the Large projects of
compute-disk D13 and on the OrioleDB project; the docs' "8 GB included" is the
plan's disk quota (compute-disk D12). This run read `size_gb` 2 on the primary and
a `/data` filesystem of 7.84 GiB on the replica, and does not reconcile them: it
read the replica's filesystem and never its provisioned size (`config/disk`
answered 400 for the replica identifier), so the ratio of provisioned sizes is not
known here.

RPA02e, `POST config/disk` to 24 GB with the replica attached:

| reading | result |
|---|---|
| POST | HTTP 201 |
| primary filesystem read grown | 302 s after the POST (`primary_grown_s`; `growDisk` polls `config/disk/util` every 15 s until the filesystem is above 21 GiB, `gb` - 3) |
| replica `/data` before the POST | 7.84 GiB (`replica_fs_gib_before`) |
| replica `/data` at every follow sample | 32.45 GiB at all ten (+1, +61, +122, +182, +243, +303, +364, +424, +484, +545 s); primary `/data` 23.59 GiB at all ten |
| `replica_followed_after_s` | 1 |

What the "+1 s" is measured from: `t0` of the follow watch is taken after
`growDisk` returned, so +1 s is 1 s after the primary's filesystem read grown,
about 303 s after the POST (derived: 302 + 1), and the last follow sample is about
847 s after it (derived: 302 + 545). The replica was not read between the POST
and the follow watch. `config/disk/util` is a five-minute sample (compute-disk
D10 record), so the 302 s is when that endpoint reported the new size and not
when the primary's filesystem grew. So the replica's growth from 7.84 to 32.45 GiB
happened some time in the first 303 s or so after the POST, and the run cannot
say whether it came before or after the primary's. The figure
`replica_followed_after_s` 1 does not date the replica's growth. Through the last
follow sample the replica's filesystem stayed at 32.45 GiB. Derived: 32.45 over
23.59 is 1.38.

RPA02f2, the replica that stayed attached through the grow removed (HTTP 204,
entry gone at the first check) and a new one created after the grow (setup 204,
first session connection 182 s):

| reading | result |
|---|---|
| primary `/data` | 23.59 GiB |
| the replica created after the grow (RPA02f), `/data` | 7.84 GiB (`new_replica_over_primary_fs` 0.33, replica `/data` over primary `/data`) |
| the replica that stayed attached through the grow, `/data` | 32.45 GiB |

One read at first connection; the replica created after the grow was not followed
afterwards except through the available-space series of RPA02g.

RPA02g, load: `rpa2_fill`, 4,200,000 rows of about 1 KB (4 GB requested), 4.09 GiB
total relation size, loaded in 141 s. The replica attached was the one created in
RPA02f: the module's `addReplica` replaced `pair.replica` and `pair.replicaId`,
and the first sample's replica avail (7.61 GiB) matches the 7.84 GiB filesystem of
the RPA02f replica, not 32.45 GiB. Avail (GiB) in the 25 samples, taken 30 to 33
s apart from the start of the load (each reading repeats in the next sample; the
741 s sample is the 141 s load plus the 10-minute catch-up wait, derived):

| sample time (s) | primary avail | replica avail |
|---|---|---|
| 0 and 31 | 23.34 | 7.61 |
| 62 and 92 | 19.62 | 4.07 |
| 123 and 153 | 16.26 | 0.52 |
| 185 to 709 (18 samples) | 15.3 | 0 |
| 741 (last) | 27.12 | 40.28 |

| reading | result |
|---|---|
| lowest avail | primary 15.3 GiB, replica 0 GiB (`replica_min_free_gib`) |
| replica metrics reads not HTTP 200 | 0 of 25 |
| `replica_rows` | `unreadable: timeout expired` of 4,200,000, after up to 10 min |
| `pg_stat_replication` on the primary (Management API SQL endpoint, run after the last sample) | HTTP 201, rows `[]`; `replica_behind_bytes` none |
| log lines (`enospc_in_logs` yes) | query keyed on the primary's ref (the project's log stream): HTTP 200, 1 row, `could not extend file "base/5/17651.3": No space left on device`; query keyed on the replica identifier: HTTP 400 `Invalid project ref` |

Reading notes for RPA02g:

- `replica_rows` is the result of the last attempt only. The catch-up loop
  retried every 20 s for 10 min and overwrote the value each time, so earlier
  attempts are not recorded. "timeout expired" is the 10 s connect timeout of a
  session-pooler connection to the replica (`connectionTimeoutMillis`), so the
  last attempt did not reach a query.
- The `pg_stat_replication` row set is what the query returned, at the end of the
  series; this run does not interpret an empty set, and the module's own
  `replica_behind_bytes` none follows from it.
- The ENOSPC line came from the log stream keyed on the primary's ref; the
  replica-identifier query was rejected, so no log of the replica itself was
  read. The line names a relation file with segment `.3` and no node, and its
  timestamp was not kept. Read as the replica's because the primary's own avail
  never read below 15.3 GiB; that is an inference.
- The last sample (741 s) reads more avail than the filesystem sizes recorded
  earlier for these hosts: 27.12 GiB avail on the primary host, whose `/data` read
  23.59 GiB, and 40.28 GiB avail on the replica host, whose `/data` read 7.84 GiB
  for the replica created after the grow (32.45 GiB for the replica removed
  earlier). So the primary's volume was larger by 741 s than when last read. The
  same holds for the replica only if the 741 s sample came from the same host as
  its earlier readings; the run used one identifier throughout and did not check
  the host. The run read no size after that and no `config/disk` for the replica,
  so the sizes and the cause are not recorded. A platform disk autoscale step is
  one candidate (compute-disk D10b recorded the first step 2 -> 8 GB, the plan
  baseline, and a later step 8 -> 12 GB, +50%, at about 90% utilisation, unbound
  by the manual cooldown), but the primary was about a third full (derived:
  (23.59 - 15.3) / 23.59 = 35%), so utilisation does not explain the primary. If
  its used space was unchanged since 709 s (23.59 - 15.3 = 8.29 GiB, derived), its
  filesystem at 741 s was about 35.4 GiB (derived: 27.12 + 8.29), which is what 36
  GB (24 GB x 1.5) would read at the 23.59 / 24 ratio. That fits a +50% step from
  the 24 GB disk (valid as an arithmetic match only past the 8 GB baseline); it
  was not tested. A replaced replica is another candidate. Neither was probed.
- The primary's avail fell by 8.04 GiB (derived: 23.34 - 15.3) for a 4.09 GiB
  relation; the remainder was not attributed (the WAL directory size was not read).
- Against the reported claim (ENOSPC on a replica volume of about 8 to 10 GB):
  the replica created after the grow, whose `/data` read 7.84 GiB, ran out of
  space (0 GiB avail by the 185 s sample) under a 4.09 GiB relation load while its
  primary's disk was 24 GB, and the log stream carried one ENOSPC line. The shape
  differs from the claim's: this replica was attached and serving before the load,
  where the claim has the replica created after the data existed (phase `late`,
  not run).

### RPA03 - hot_standby_feedback, a long replica transaction, replay

One Small pair; `rpa3_items` seeded with 1,500,000 rows (120.8 MB heap, 16.5 s).
Every arm: a repeatable-read transaction on the replica counts the table, then
holds its snapshot for 120 s (`hold_s`), started 10 s into the arm (module
constant `LEAD_S`). Arms ran in the order A, B, L, Li, L10.

Time origins differ by column. `txn ended after` runs from the transaction's own
start (10 s into the arm). Episode times and the lock note (+25.3 s) are seconds
into the arm. The heartbeat is a row the primary inserts every 250 ms; the replica
reads the age of its newest heartbeat row every 500 ms; a stall episode is a run
of reads with age over 2,000 ms, written start-end (first and last stale read)
with the largest age read in it in ms; `longest_stall_s` is the longest run's span
plus one 500 ms poll. `replay_lag_max_ms` is the primary's
`pg_stat_replication.replay_lag`; `replica_xmin_age_max` is the age of the
walsender's `backend_xmin` on the primary, in XIDs.

| arm | feedback, delay | trigger on the primary | replica transaction | txn ended after (s from the transaction's own start, 10 s into the arm), outcome | stall episodes (start-end s into the arm, max heartbeat age ms) | `longest_stall_s` | `replay_lag_max_ms` | conflict deltas | `replica_xmin_age_max` |
|---|---|---|---|---|---|---|---|---|---|
| A | off, 30 s | UPDATE writer + VACUUM | running `pg_sleep` | 31.2, SQLSTATE 40001 canceling statement due to conflict with recovery | 12.3-41.4, 30567 | 29.6 | 29823 | snapshot 1, lock 0 | none |
| B | on, 30 s | UPDATE writer + VACUUM | - | not measured (below) | - | - | - | - | - |
| L | on, 30 s | ACCESS EXCLUSIVE held 0.2 s at +25.3 s, acquired after 16 ms | running `pg_sleep` | 45.1, SQLSTATE 40001 | 0.1-0.1, 375468; 27-55.1, 30184 | 28.5 | 29270 | snapshot 0, lock 1 | 195 |
| Li | on, 30 s | same lock, acquired after 15 ms | idle in transaction | 120.3, no SQLSTATE: `Client has encountered a connection error and is not queryable` | 27.1-55.1, 30154 | 28.5 | 29399 | snapshot 0, lock 1 | 191 |
| L10 | on, 10 s | same lock, acquired after 15 ms | running `pg_sleep` | 25.2, SQLSTATE 40001 | 0.1-0.1, 11640; 27.1-34.7, 9752 | 8.1 | 9170 | snapshot 0, lock 1 | 117 |

`vacuum_not_removable_max` is 0 in A and n/a in L, Li and L10 (no writer, no
VACUUM). Bufferpin and deadlock deltas are 0 in every arm that ran. Arm T (DELETE
then VACUUM TRUNCATE) is opt-in and did not run.

Arithmetic across the rows (derived; the 10 s start is the module constant). In
arm seconds the replica transaction's end falls at 41.2 s (A), 55.1 s (L) and 35.2
s (L10), against last stale reads at 41.4, 55.1 and 34.7 s: 0.2 s after, 0 s
apart and 0.5 s before. The lock note is stamped at +25.3 s, after its 0.2 s hold,
so the lock was taken at about +25.1 s (derived); the transaction's end then falls
about 30.0 s (L) and 10.1 s (L10) after it, against delays of 30 s and 10 s.

Reading notes:

- Arm B is not measured. RPA03B (arm B) is a `fail` row with no measurements:
  `settings did not reach both nodes: PUT 200; feedback on, delay 30s; on primary
  after 10 s, replica after never s`. RR08g/i/k recorded 6 of 6 changes of these
  two parameters on both nodes by the first read, 10 s later. Here the same two
  settings were put and the module's check never saw the replica match in 6
  minutes. The check (`applySettings` in `tests/rpa03-feedback-long-query.ts`)
  polls both nodes every 10 s for 6 minutes and wraps each `readSettings` in
  `.catch(() => null)`, so a replica that could not be reached and a replica that
  was reached and showed the old values both leave `seen.replica` at `never`. The
  artifact does not say which happened, and slow or failed propagation is not
  excluded; this is not only a module defect. Arm L, next, put the same two
  settings (feedback on, delay 30 s) and both nodes passed the same check at its
  first read, 10 s after its own PUT. That shows the replica was reachable and
  showed the settings then; it does not date when they were applied, because the
  replica was not read between B's PUT and L's. B was the only arm with feedback on
  and an UPDATE writer with VACUUM every 30 s, which is the shape of the reported
  claim (feedback on plus a long replica query against primary VACUUM stalls
  replay). Nothing in this run measures that shape: the VACUUM `not removable`
  count with feedback on is n/a in the three feedback-on arms that ran. RR08m (one
  120 s transaction with feedback on: not cancelled, VACUUM left 30,000 to 210,000
  dead rows per pass) stays the only record of it.
- The first episode at 0.1 s in L (max age 375468 ms) and L10 (11640 ms) is, on the
  module schedule, a leftover from before the arm and not a stall. The staleness
  poll reads the newest `rpa3_hb` row visible on the replica, and at the start of an
  arm the heartbeat writer has not inserted yet, so the newest row is the last
  heartbeat of the last arm that ran before it: A for L (B returned before it
  started its heartbeat loop) and Li for L10. That it is a leftover rests on the
  schedule and not on a direct read: B's settings loop (up to 6 min) plus L's own
  10 s settings poll gives about 370 s for L against 375.5 s read, and L10's PUT
  and a 10 s poll give about 11 s against 11.6 s read. Li, which changed no
  settings before it (`settings unchanged`), has no such episode. So
  `heartbeat_age_max_ms` 375468 (L) and 11640 (L10) are not stall readings; the
  stall maxima are the second episodes, 30184 ms and 9752 ms. `longest_stall_s`
  takes the longest run and is not affected. A and Li have one episode each, and
  their `heartbeat_age_max_ms` (30567, 30154) are stall maxima.
- L and L10 (feedback on): the replica transaction was cancelled with 40001 and
  `confl_lock` rose by 1. In arm seconds the stall's last stale read is 0 s (L)
  and 0.5 s (L10) before the cancel. Feedback on did not prevent a lock-conflict
  cancel here. The walsender carried an xmin in L, Li and L10 (195, 191, 117 XIDs)
  and none in A, consistent with feedback active in those three arms.
- Li: the artifact's 120.3 s is when the client found the connection closed, at its
  next statement after the 120 s client-side sleep (no query was in flight, and the
  module swallows the connection's `error` events), not when it was closed. What
  the artifact shows near 55 s is the stall episode ending at 55.1 s into the arm,
  the same second as L's cancel, with `confl_lock` 1. That the standby terminated
  the idle session at about 55 s is an inference (the Postgres hot-standby page the
  README cites says an idle-in-transaction holder is terminated, not cancelled).
  Not taken: the replica's own log lines (RPA02g's log query for a replica
  identifier answered HTTP 400, so that route did not work) or a close-time record
  on the session.
- A shows a cancel at the end of a 29.6 s stall (first stale read 12.3 s into the
  arm, 2.3 s after the transaction started: derived, 12.3 - 10) with one snapshot
  conflict. The stall began before the first VACUUM the writer's 30 s schedule
  would run, so A's 31.2 s (from the transaction's start) is not directly
  comparable with RR01's "30 to 32 s after UPDATE+VACUUM". n = 1 here.

### Not measured and not run

- RPA03 arm B: ran, measured nothing (above). RPA03 arm T: not run (opt-in).
- RPA04: not run; the OpenAPI document read 2026-12-03 lists no route that
  promotes a replica (work-supabase-lab#372).
- RPA01 `restart` arm: not run (opt-in).
- RPA02 phase `late` (RPA02h, a replica created after the load): not run.
- Not covered by any module: a compute resize with the replica attached, compute
  above Small, a replica in another region, more than one replica, Data API reads
  during RPA03 (direct session transactions only).
- Order and repeat controls: every arm and module ran once; RPA03 arms interact
  through the table's growth and were run in one order.

### Module defects found in these runs (separate from the platform findings)

- `lib/rpa.ts` `show()`: setting and unit are printed with no separator
  (RPA01 artifact strings for `effective_cache_size` and `shared_buffers`).
- RPA03 `applySettings`: `readSettings(...).catch(() => null)` makes an
  unreachable replica and an unapplied setting the same outcome (arm B). Slow or
  failed propagation is not excluded either.
- RPA03: the first staleness poll of an arm reads the previous arm's last
  heartbeat, so `heartbeat_age_max_ms` can be a leftover (L, L10).
- RPA02e: `replica_followed_after_s` counts from after the primary's 302 s wait,
  and the replica is not sampled before it.
- RPA02g: the replica-identifier log query is rejected (HTTP 400), so
  `enospc_in_logs` reflects the log stream keyed on the primary's ref;
  `replica_rows` keeps only the last attempt; no size (`config/disk/util`,
  filesystem) is recorded at the end of the sample series, so the 741 s jump has
  no size beside it.
