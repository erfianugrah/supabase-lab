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
