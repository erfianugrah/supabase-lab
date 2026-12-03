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
