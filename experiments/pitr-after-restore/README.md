# pitr-after-restore

Status: PAR01 ran on 2026-12-04, one run (n = 1), on one throwaway project at the
platform's default compute size, with arms `gap,pre`; results and measurement
caveats are in `RUNLOG.md`. PAR02 has not run (it needs a named project), and
arm `post` and the control order `pre,gap` did not run. The pure helpers have
unit tests (`make test`). The figures in the prior-art table below belong to
other experiments' records, not to this experiment's run.

After a restore, which restore points can still be selected, and which writes
survive a second restore? One reported observation (PAR01's single run is in
`RUNLOG.md`): a restore does not remove the later point-in-time states, so a target from before
the restore can still be chosen afterwards. The other reading is that the
restore starts a new timeline and the states between the target and the restore
call are gone. Both are consistent with the platform answering `201`; the
difference is in which markers come back and which targets the platform
accepts or refuses.

Self-provisioning, no OpenTofu state: the same shape as `restore-paths` and
`compute-disk`, the experiments this one is built from (it imports the
`restore-paths` helpers `restore-paths/lib/rp.ts` and
`restore-paths/lib/restore-timeline.ts`). PAR01 creates a
throwaway `par-*` project on the Pro org, applies `pitr_7`, writes markers,
runs two or three `restore-pitr` calls and deletes the project in `finally`.
PAR02 is read-only. Run from source with bun (`harness/pvlab.mk`).

## Prior art (searching-prior-art sweep, 2026-12-03)

| store | hits | what it settles |
|---|---|---|
| supabase-lab AGENTS.md, restore-paths RUNLOG | RP01, RP04 | restoring an earlier daily backup cannot be driven: `backups/restore {id}` and `restore-point` answer `400` "This endpoint is unavailable at the moment" on Pro and Team (4 attempts over 180 s on Team); with `pitr_7` the backups listing is empty and the window is in `physical_backup_data`. This module therefore drops the daily-backup arm; the first restore is a PITR restore |
| | RP02 (control restores), RP08 R29 and R30, RP10c | a second `restore-pitr` to an instant AFTER the first restore was accepted (9 clean restores in RP02, then cycles in RP08); each restore after the first started from a base backup whose redo LSN sat 2 segments past the previous restore's stop LSN, on timeline 2 (R29 2, R30 2); "nothing here picked an earlier backup or target" (RUNLOG); a marker written after the target is gone after the restore |
| | RP06, RP07, RP08 | the window's upper bound is the archiver's last archive time (lag 1 to 107 s under a light writer, up to 752 s idle); a target is a whole unix second and acknowledged rows within about 0.8 s before it were lost; the refusal text names the range ("Recovery time target must be within range: <earliest> <= t <= <latest>") |
| | RP10a | `pitr_7` on a Micro project answered 200 (2026-11-18), so PAR01 can run on the platform's default size |
| | RP09h | `restore-point` and `undo` answer `400` unavailable on Pro; not retried here |
| lexicanum | `supabase-dr-tiers`, `supabase-resilience-runbook`, `supabase-platform-operation-cost` | an `rg` for timeline, second restore and restore point found only the Platforms guide's restore-point limit (dr-tiers); no page states what a second restore keeps |
| docs mirror, Postgres `runtime-config-wal`, read 2026-12-03 | `recovery_target_timeline` | default `latest`; "You usually only need to set this parameter in complex re-recovery situations, where you need to return to a state that itself was reached after a point-in-time recovery". What the platform sets was not read |
| board | the role-password-after-PITR and restore-to-a-new-project questions | distinct questions; not run here (the second needs a Dashboard step: RP01d, a PAT gets 401) |
| session history | 0 | - |
| work-only stores (Notion, Slack, Linear) | not searched by this worker | - |

So what is open: whether a target that existed only on the discarded span of the
old timeline (after the first target, before the restore call) is accepted after
the restore, and what it restores to; whether a target before the first target
is accepted; how the window's two ends and the physical-backup count move
across the restore. What is dropped because it is measured: an after-restore
target on the new timeline is accepted (RP02, RP08), and a write after the
first target is gone (RP02, RP10c). Arm `post` re-runs the former only on
request, as the last step, so the chain has a same-project reference.

Reading of the result, stated before any run so it cannot be bent to fit
(recalled mechanism, not read in the docs this session): a point-in-time
recovery forks a new timeline at the target, and a later recovery that follows
the newest timeline (`recovery_target_timeline` `latest`, the default) from the
fork point cannot reach WAL written on the old timeline after the fork.
- If the platform behaves that way, a `gap` target (after the first target) is
  refused or restores to the first target's state, `p3` and `p4` do not come
  back, and a `pre` target (before the first target, on the shared prefix) is
  accepted with `p1` kept and `p2` lost.
- If the platform pins or selects the old timeline, a `gap` target is accepted,
  `p3` is kept and `p4` lost, and `q1` and `q2` (written after the first
  restore) are lost.
- Anything else (a refusal that quotes a window which contains the target, a
  window whose earliest end moves forward, a restore that keeps markers from both
  paths) is a finding the module records without a verdict.

## Modules

| id | where | destructive | what it does |
|---|---|---|---|
| PAR01 | local, needs `PVLAB_ORG_PRO` | yes | the restore ledger. `a`: project, `pitr_7`, window W0, `par_marker`. `b`: markers p1..p4 spaced `PVLAB_PAR_SPACING_S` (30) apart on the database clock; wait until the quoted window's upper bound passes p4; W1. `c`: restore #1 to T1 between p2 and p3 (every restore is retried for up to 20 min while the target is past the quoted window or the call is throttled or answers 429), the project status and a Data API read on one clock through the window (RP10d method), labels that survived, window W2, the timeline Postgres reports (`pg_control_checkpoint()` when readable) and the recovery log lines. `d`: markers q1, q2 after the restore; W3. `e` onward: one restore per arm in `PVLAB_PAR_ARMS` (default `gap,pre`; opt-in `post`): `gap` targets between p3 and p4, `pre` between p1 and p2, `post` between q1 and q2; a refusal is recorded verbatim with the range it quotes; an accepted restore is followed by the label read, the window and a new marker. `l`: the ledger, one line per restore, in order. `z`: teardown |
| PAR02 | local, needs `PVLAB_PEER_PAR_SUBJECT` | no | read endpoints only: `GET database/backups` and `GET /projects/{ref}` every `PVLAB_PAR_EVERY_S` (60) for `PVLAB_PAR_WATCH_MIN` (30): how often each end of the window moves, the upper bound's age, the window width, physical backups listed, the statuses seen. Start it on a project, restore that project by hand or with `PVLAB_PAR_KEEP=1` from PAR01, and the earliest end and the physical-backup count show whether the platform keeps pre-restore history |

Arms run in order on whatever state the previous accepted restore left; the
ledger line says so. They are not independent trials. A second run with a
different `PVLAB_PAR_ARMS` order (for example `pre,gap`) is the control for
order effects. `PAR01` writes nothing but its own `par_marker` rows and never
touches another project; PAR02 writes nothing at all.

Targets are whole unix seconds at least 3 s from each neighbouring marker
(`pickTarget`): RP06 and RP08 found acknowledged rows within about 0.8 s before
a target missing, so a marker closer than that would make kept and lost a coin
toss. The database clock (`clock_timestamp()` inside the insert) stamps each
marker; the local clock does not enter a target.

Not covered: restoring an earlier daily backup (unavailable, RP01, RP04);
restore to a new project (a Dashboard step); a project with a replica (the
restore's effect on replicas is in `restore-paths` RP09 for logical slots only);
a project whose compute was resized between the restores; backup retention
beyond the first hours of a new project (every window here is young; the
platform's 7-day retention is not exercised).

## Cost and approval

List prices from the docs mirror read 2026-12-03, not metered: Micro compute
$0.01344 an hour, Small $0.0206, `pitr_7` $0.137 an hour (about $100 a month);
compute and PITR bill every started hour. PAR01 on the platform's default size
(Micro assumed; PAR01's size was not read back) is
about $0.15 an hour with `pitr_7`; `PVLAB_PAR_COMPUTE=small` is about $0.16. `PVLAB_PAR_ARCHIVE_WAIT_MIN` (default 20) bounds each wait for the window to pass a marker; `PVLAB_PAR_ORG_ROLE` (default `pro`) picks the org.

| target | module | project | add-on | typical wall time (estimate) | billed hours | about |
|---|---|---|---|---|---|---|
| `make ledger` | PAR01 | 1 (Micro assumed; size not read back on 2026-12-04) | `pitr_7` | 45 to 90 min (2026-12-04 run: 8.3 min): create about 2 min; each marker wait for the quoted window to pass it (the archiver's last archive time, up to a few minutes); each restore 30 to 80 s on a small database (RP02, RP10) plus the settle window (60 s after the last non-healthy sample, at most 15 min); three restores by default | 1 to 2 | $0.15 to $0.30 |
| `make watch` | PAR02 | none created | none | `PVLAB_PAR_WATCH_MIN` (30) | 0 | the cost of the project being watched |

Needs the owner's approval before any run: creating a billable project and the
`pitr_7` add-on on the Pro org; two or three in-place restores of that throwaway
project (each takes the database down for the settle window); for PAR02 pointing
read calls at a named project. PAR01's teardown removes `pitr_7` and deletes the
project; `make sweep` deletes `par-*` projects a dead run left.

## Run

```bash
# SUPABASE_ACCESS_TOKEN is a PAT; PVLAB_ORG_PRO is the Pro org slug. Inject the token per command.
sx SUPABASE_ACCESS_TOKEN -- env PVLAB_ORG_PRO=<pro-org-slug> make ledger          # PAR01, detached, log in evidence/<ts>/run.log
sx SUPABASE_ACCESS_TOKEN -- env PVLAB_PEER_PAR_SUBJECT=<ref> make watch           # PAR02
make test                                                                        # unit tests of the pure helpers, no network
make sweep                                                                       # delete par-* projects left by a run that died
```

Output lands in `evidence/<timestamp>/` (gitignored: reports carry project refs
and hostnames); `make publish-evidence RUN=evidence/<ts>/run-<stamp>.json`
writes the redacted copy.
