# pitr-after-restore RUNLOG

Chronological record of what was run. Project refs, org slugs and the
vantage's address are not recorded; the published artifact, once there is one,
is the redacted copy under `out/<date>/`.

## 2026-12-03 - scaffold

Status: not measured - scaffold only, not applied. No project, add-on or
restore was created or called, and no mutating Management API call was made.
What exists: two modules (PAR01, PAR02), a Makefile, `lib/par.ts` and unit
tests of its pure helpers (`make test`). The modules typecheck
(`bun run typecheck`). Nothing here has run against the platform, so the first
live run will find module defects as well as platform behaviour; record those
separately from findings.

Question: after a restore (a PITR restore; an earlier daily backup cannot be
driven, RP01 and RP04), which later restore points remain selectable, and which
writes survive a second restore to a later point? Reported, not measured: a
restore does not remove the later point-in-time states.

### Prior-art ledger (searching-prior-art, 2026-12-03)

```
store                | hits                              | what it settles
supabase-lab         | RP01, RP04                        | backups/restore {id} and restore-point answer 400 "unavailable" on Pro
                     |                                   | and Team; with pitr_7 the listing is empty and the window is in
                     |                                   | physical_backup_data -> no daily-backup arm
                     | RP02 control, RP08 R29/R30, RP10c | a later restore to an instant after the first was accepted; each
                     |                                   | restore after the first started from a base backup 2 segments past the
                     |                                   | previous stop LSN on timeline 2; "nothing here picked an earlier
                     |                                   | backup or target"; a write after the target is gone
                     | RP06, RP07, RP08                  | window upper bound = archiver's last archive time (1-107 s lag under a
                     |                                   | light writer, 752 s idle); whole-second targets; ~0.8 s tail loss
                     | RP10a                             | pitr_7 on Micro answered 200
                     | RP09h                             | restore-point and undo: 400 unavailable on Pro
lexicanum            | dr-tiers, resilience-runbook,     | rg for timeline / second restore / restore point: nothing on what a
                     | platform-operation-cost           | second restore keeps
docs mirror          | Postgres runtime-config-wal       | recovery_target_timeline default latest; re-recovery to a state reached
(2026-12-03)         |                                   | after a PITR is "complex"; platform's setting not read
session history      | 0                                 | -
board                | 339 (role passwords after PITR),  | distinct questions
                     | 282 (restore to a new project)    |
Notion, Slack,       | not searched by this worker       | -
Linear               |                                   |
```

Open after the sweep: a target on the discarded span of the old timeline after
the restore (`gap`); a target before the first target (`pre`); how the window's
ends and the physical-backup count move across a restore. Dropped as measured:
a later target on the new timeline (arm `post` is opt-in, last), a write after
the target being gone.

### What to record when PAR01 first runs

- Date, org plan, compute size, the exact environment knobs, the artifact path.
- The ledger (`PAR01l`) in full, in order, with the arm order stated: arms are
  not independent trials, so a result is quoted with the state it ran on.
- Every refusal verbatim with the range it quotes; the window at each call.
- Whether the earliest end of the window moved across restore #1 (`window_earliest_move_s`
  in PAR01c) and the physical-backup count (`PAR01d`).
- The timeline Postgres reported (`timeline_id`, or "unreadable" and the recovery
  log lines instead) after each accepted restore.
- A second run with `PVLAB_PAR_ARMS=pre,gap` as the order control.
- Host sleeps: the orchestrator Mac sleeps mid-run (AGENTS.md, #211); `host_suspended_s`
  on a result voids its timings.

## 2026-12-04 - PAR01, the restore ledger (one run, n = 1)

Status: measured for PAR01; PAR02 not run. Every figure from this run is pasted
from the artifact or marked derived (arithmetic on artifact figures); figures from
other records and module constants are cited where they appear, and an inference
is labelled as one.

### Run conditions

- Started 05:52:34 UTC, finished 06:00:51 UTC (artifact `startedAt`,
  `finishedAt`), in parallel with RPA01, RPA03 and RPA02 of `replica-parity`
  (05:52:54 to 05:53:34).
- One throwaway project at the platform's default compute size (not read back;
  PAR01a is titled "platform default size"), requested region ap-southeast-1,
  `pitr_7`. The lab's Team-plan org, passed through `PVLAB_ORG_PRO` (the
  arrangement the `edge-burst` runs used); the plan is the operator's statement
  and no PAR01 result records it.
- Run from source with bun 1.3.14 on the macOS orchestrator (`where` local), lab
  commit 88d71593, default knobs: no `PVLAB_PAR_*` override, so spacing 30 s and
  arms `gap,pre` in that order. Teardown: `DELETE pitr_7` HTTP 200 and `DELETE`
  project HTTP 200 (PAR01z). Cost not metered. No result carries
  `host_suspended_s`; orchestrator load was not recorded.
- Artifact (redacted, with a `.facts.md` beside it, re-rendered with `bun
  harness/src/run.ts --facts` on 2026-12-04, identical apart from one trailing
  newline): `out/2026-12-04/run-2026-12-04T05-52-34-279Z.json`.
- Window figures are the `physical_backup_data` earliest and latest dates from
  `GET database/backups` (unix seconds), written `earliest..latest`. The platform
  answers each restore call with a status only; it does not quote a window in a
  success. The module reads `GET database/backups` immediately before each call
  and, after the restore, places the target against that earlier reading (its
  `placement` row), so "inside the window" below means inside the window the
  module read before the call.

### Before any restore (PAR01a, PAR01b)

| reading | result |
|---|---|
| `pitr_7` | HTTP 200, enabled after 0 s, window populated after 0 s; `par_marker` HTTP 201 |
| W0 | 1796363242..1796363361 (pitr true, 0 physical backups listed) |
| markers p1..p4 (database clock) | 1796363568, 1796363598, 1796363629, 1796363659 |
| window upper bound passed p4 | 76 s after p4 was written (the wait loop starts right after the p4 insert and polls every 15 s) |
| W1 | 1796363242..1796363722 (pitr true, 0 physical backups listed); the upper bound's unix value rose by 361 s from W0 |
| archiver | archived=5 failed=0 archive_timeout=2min archive_mode=on |

### The ledger (PAR01c, PAR01e, PAR01f, PAR01l)

Three restores in the order first, gap, pre. They are not independent trials:
each ran on whatever state the previous accepted restore left. Every call was
accepted on the first attempt (`restore_attempts` 1), and each target sat inside
the window the module read before the call.

| # | arm | target (unix s) | between | HTTP | window read before the call | window read after | kept | lost | timeline after |
|---|---|---|---|---|---|---|---|---|---|
| 1 | first | 1796363614 | p2 and p3 | 201 | 1796363242..1796363722 | 1796363242..1796363756 | p1,p2 | p3,p4 | 2 |
| 2 | gap | 1796363644 | p3 and p4 | 201 | 1796363242..1796363876 | 1796363242..1796363901 | p1,p2 | p3,p4,q1,q2 | 3 |
| 3 | pre | 1796363583 | p1 and p2 | 201 | 1796363242..1796363901 | 1796363242..1796363986 | p1 | p2,p3,p4,q1,q2,s2 | 4 |

Other rows of the same artifact:

- After restore #1 (PAR01d): q1 and q2 written at 1796363819 and 1796363849; the
  window's upper bound passed q2 31 s after q2 was written; W2 (just after
  restore #1) 1796363242..1796363756; W3 1796363242..1796363876. Markers `s2`
  (after restore #2) and `s3` (after restore #3) were written too
  (`labels_written` p1,p2,p3,p4,q1,q2,s2,s3); `s3` was not read back.
- The window's lower bound read 1796363242 in every reading, W0 through the window
  read after restore #3: `window_earliest_move_s` 0 for each of the three restores
  and `earliest_move_w1_w3_s` 0. Physical backups listed: 0 in every reading
  (`physical_backups_w3` 0). The upper bound's unix value rose each time, by 34, 25
  and 85 s across the three restores (`window_latest_move_s`).
- Derived: after each restore the upper bound read 2 to 3 s after the new
  postmaster's start time (756 - 754, 901 - 898, 986 - 983; postmaster start
  1796363239 -> 1796363754 -> 1796363898 -> 1796363983).
- Per restore, from the accepted call (status polled every 10 s, a Data API read
  every second, the same project): the project status read ACTIVE_HEALTHY, then
  RESTORING at 10 s, then ACTIVE_HEALTHY again at 30 s in all three
  (`status_nonhealthy_s` 20 each, resolution 10 s). The Data API read first failed
  at 3 s in all three (`HTTP 503 PGRST000`). `rest_read_first_fail_s` and
  `rest_read_last_fail_s` are the start times of the first and last failed read
  (last: 8, 7 and 8 s), and `rest_read_failed_s` runs from the first failed read to
  the next good read (7, 7 and 8 s; `summariseSeries` in `restore-timeline.ts`). In
  #3 the last failed read started at 8 s and the next good read at 11 s, which fits
  `rest_read_failed_s` 8 and the merged status and Data API strings (`timeline` in
  the artifact) reading `rest_read=down` at the 10 s status transition and `up` at
  11 s: those strings carry the latest read's state forward (inferred from
  `mergedTransitions`, not tested separately). In #1 and #2 the next good read
  came at 10 s. `postmaster_changed` true each time. Each settled inside the
  module's settle period (`window_end` settled).
- Recovery log lines (`recoveryLogLines` in restore-paths `lib/rp.ts`: the
  project's `postgres_logs` for the last hour, oldest first, at most 40 rows, each
  message cut at 140 characters, joined and cut at 1,500; read once after each
  restore). It asks for eight message patterns only (`recovery stopping`, `last
  completed transaction`, `redo done`, `archive recovery complete`, `selected new
  timeline`, `recovery target`, `starting point-in-time recovery`, `could not
  restore file`), so "no `recovery stopping` line" is absence within that filter
  and those reads, not evidence that the line was not logged. Restore #1 returned
  `selected new timeline ID: 2` alone, with no `starting point-in-time recovery`
  line. Restore #2 returned that line and `starting point-in-time recovery to WAL
  location (LSN) "0/4017DA0"`, the first such line in any read. Restore #3 returned
  those two and `starting point-in-time recovery to WAL location (LSN)
  "0/4017CA8"`. No `selected new timeline ID` line for 3 or 4 came back in any
  read, and the lines are assigned to restores by order only. That the platform's
  recovery target is an LSN where a time target would be a timestamp is an
  inference from the wording of those lines: the read after restore #1 had no start
  line to compare, and the markers' own LSNs were not recorded, so the logged LSNs
  cannot be placed against p1 to p4.
- Cross-reference, not the same project: RPA01b (pg_settings) read
  `recovery_target_timeline` as `latest (default)` on a running primary (RPA01
  artifact). That is the running server's setting, not the recovery configuration
  a restore uses, which PAR01 did not read.

### Reading the gap restore

Observed (n = 1): the gap target 1796363644 is a time between p3 (1796363629) and
p4 (1796363659), 15 s from each (derived), both written before restore #1, and 110
s before restore #1's postmaster started (derived: 1796363754 - 1796363644). The
window the module read before the call (1796363242..1796363876) contained it, the
platform answered 201, and the database came back with p1 and p2 only, the same
kept set as restore #1: p3 did not come back. The README's reading 1 (a new
timeline at each restore; written before the run) predicted this outcome among its
two for `gap` (refused, or restored to the first target's state, p3 and p4 not
back) and for `pre` (accepted, p1 kept, p2 lost). Its reading 2 (the platform
selects the old timeline: `gap` accepted, p3 kept, p4 lost, q1 and q2 lost)
predicted p3 kept, which was not seen. The window read before each call kept
covering the discarded span: W3's range includes 1796363644 and 1796363242 never
moved.

Inference, not measured: the platform resolves the target time along the
post-restore timeline. Every record on timeline 2 was written after restore #1
(after about 1796363754), so a target of 1796363644 falls between the fork and
the first commit on timeline 2, and recovery stops at the fork, which is the
state of restore #1. That would also explain why `pre`, whose target is on the
prefix both timelines share, kept p1 and lost p2. A second reading fits the
artifact equally: the platform does not keep or does not select the WAL written on
the discarded span for a later restore, whatever it does with the time. The
separating probes were not run: the LSN of each marker's insert compared with the
LSN in the log line; arm `post` (a target between q1 and q2, on the second
timeline); the restore's recovery configuration (`recovery_target_timeline` as
the restore sets it) read during a restore; and the control order
`PVLAB_PAR_ARMS=pre,gap`.

Against the reported observation (a restore does not remove the later
point-in-time states, so a target from before the restore can still be chosen):
in this run the module's pre-call window still covered, and the platform still
accepted, a target in the span the first restore discarded, and restoring to it
returned the first restore's state, so the discarded writes (p3, p4) did not come
back through that target. One restore, one target in that span.

### Not run, and what this run does not cover

- PAR02 (the read-only window watch): not run; it needs a named project.
- Arm `post` (opt-in): not run. The order control `pre,gap`: not run, so an order
  effect between the arms is not separated.
- Restoring an earlier daily backup: cannot be driven (restore-paths RP01 and
  RP04); the first restore here was a PITR restore.
- One project at the default compute size, young windows (the whole run is 8 min
  17 s, the platform's 7-day retention was not exercised), no compute resize
  between restores, no replica, no restore to a new project.
- Cost: not metered.
