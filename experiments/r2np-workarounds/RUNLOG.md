# RUNLOG - r2np-workarounds

Can a team script a restore-to-new-project (R2NP) style copy for a DR drill
without the Dashboard? Board card work-supabase-lab#407. Generic question,
nothing customer-specific. Raw outputs: `evidence/` (git-ignored). Helpers:
`../dr-reverify/api.sh` (Management API) and `../dr-reverify/sql.ts` (SQL).

## Prior-art ledger (searching-prior-art sweep, 2026-12-15)

| source | what it holds | status |
|---|---|---|
| observability-surface OB06g (2026-10-28, 2 runs) | no clone path in v1 (115) or v2 (36) OpenAPI; create-project body has no source field; `GET /v1/projects/{ref}/clone` 404; Dashboard clone route 401 for a PAT | cited |
| restore-paths RP01d (2026-10-10) | Dashboard clone route 401 `Unsupported access token`; `project_cloning` and `backup.restore_to_new_project` entitled on Pro | cited |
| dr-reverify (2026-12-10) | v2 has read-only `database/clone/cloneable-backups` and `database/clone/status`; clone start route takes no region | cited |
| branching-nogit BN01-BN03 (2026-10-10) | branch create 201 in 0.9-1.7 s, only `with_data: false` | gap: `with_data: true` never run |
| region-move RM02 (2026-11-23) | logical dump/restore driven by the Management API + stock clients, 1 GB about 66 s Singapore -> Tokyo | cited, not re-run |
| lexicanum `reference/supabase-dr-tiers.mdx` (lines 631, 867) | lists branch `with_data` and the v2 backup download as unmeasured | gap this run closes |
| supabase/platform code (HEAD f03a3ac, read 2026-12-15) | see "Code read" | new |
| Issue tracker | an open backlog item to expose restore-to-another-project through the Management API, no PR | cited |

## Code read (supabase/platform f03a3ac, 2026-12-15)

- Dashboard start route `POST /platform/database/{ref}/clone`
  (`apps/mgmt-api/src/routes/platform/database/ref/clone.controller.ts`):
  body `cloneBackupId`, `newProjectName`, `newDbPass`, `recoveryTimeTarget`.
  No region or size: the target takes the source's region and compute, disk
  `ceil(source_gb * CLONE_DISK_SIZE_MULTIPLIER)`.
- Preconditions (`worker/src/task_handlers/docs/cloning.md`): source
  `ACTIVE_HEALTHY`, AWS only (k8s/v3 hard-blocked), `walg_enabled`, PG 15+,
  `project_cloning` entitlement, PITR add-on when a recovery time is given,
  clones of clones need `allowClonesOfClones`.
- The worker path is shared with data branches: `cloned_projects` rows with
  `metadata.base_project_id` get `CONFIGURE_BRANCH`.
- `POST /v1/projects/{ref}/branches` with `with_data: true`
  (`apps/mgmt-api/src/common/projects/project-branches.ts`): needs the
  production-branch permission and the `allowDataBranching` flag, targeted by
  user email, else 400 "Data branching is not generally available yet".
- `POST /v2/projects/{ref}/backups/download`
  (`apps/mgmt-api/src/routes/v2/projects/backups.controller.ts`): logical
  backups only; a project with physical backups gets 400 "This project uses
  non-downloadable physical backups".

## Arms

- W0: the v2 read-only clone routes on a source project.
- W1: `POST /v1/projects/{ref}/branches` with `with_data: true`: accepted for a
  plain PAT? what does the branch carry (rows written before and after the last
  backup, auth users and sign-in, Storage objects and bytes, pg_cron jobs)? how
  long? does `region` apply?
- W2: `v2 backups/download` on a physical-backup project (expect 400 per code).
- W3: logical dump/restore: cited from region-move RM02, not re-run.

## 2026-12-15 06:13-06:20 UTC - run 1 (Team org, Micro, ap-southeast-1; vantage Singapore laptop)

Source `xyzchtfyefxcirztqvhn` (`lab-r2np-src-1215`), PG 17.12.0.002.

- Create: `POST /v1/projects` 201 in 1.6 s at 06:13:57 and already
  `ACTIVE_HEALTHY`; `created_at` 05:59:22 and its first physical backup
  06:06:06, both before the request. Inference: a pre-provisioned project.
- W0: `GET /v1/projects/{ref}/database/backups`: `walg_enabled` true,
  `pitr_enabled` false, one backup (physical, COMPLETED, 06:06:06). v2
  `database/clone/cloneable-backups` 200 lists that backup; v2
  `database/clone/status` 200 `[]` before any clone.
- W2: v2 `backups/downloadable-backups` 400 "This project uses
  non-downloadable physical backups"; `POST v2 backups/download` with that
  backup id (and `type: project_backup_file_url`) 404 "Backup not found for the
  specified project". The download route is no path for a physical-backup
  project, as the code read said.
- Seed 06:14:39 (after the only backup): 1000 rows phase M1 (md5
  `e24622c2d3a400e67ce018e70cffefb5`), pg_cron job `r2np-tick` every minute,
  an auth user (admin API) with password sign-in 200, a private bucket and a
  41-byte object. M2 (10 rows) at 06:15:01.469, then the branch call, then M3.
- W1: `POST /v1/projects/{ref}/branches` `{"branch_name":"r2np-data","with_data":true}`
  with a plain PAT: 201 in 0.64 s at 06:15:01, branch project
  `giuskkugbhkpfkvowltc`. The account passes the `allowDataBranching` flag (the
  flag is per user email, so this says nothing about other accounts).
  - `GET /v1/projects/<branch ref>` answers 404 "Project not found"; status
    comes from `GET /v1/branches/{id}`.
  - The source's v2 `clone/status` listed the branch as a clone
    (`IN_PROGRESS`, then `COMPLETED`): data branches run the R2NP worker path.
  - Status (15 s polling): COMING_UP until 06:17:16, RESTORING 06:17:32,
    `ACTIVE_HEALTHY` + clone `COMPLETED` at 06:18:02: about 3 min from the call
    for an almost empty database (n=1).
  - The source's database password fails on the branch (28P01). `PATCH
    /v1/projects/<branch ref>/database/password` 200 sets one.
  - Contents: no `public` tables, 0 auth users, 0 buckets, no pg_cron; the
    database as of the 06:06 backup. The branch took the latest completed
    physical backup and replayed no WAL after it, so M1-M3 (written 8-9 min
    after the backup) are missing. A data branch is a copy of the last daily
    backup, not of the database at the call.
  - Branch 1 deleted 06:19 (`DELETE /v1/branches/{id}` 200).
- Open: whether the copy carries tables, auth, pg_cron, Storage rows and
  bytes needs a source backup that contains the seed. Team has no manual
  backup route (`backup.schedule` Enterprise-only), so the source is kept
  until the next daily backup (owner decision 2026-12-15) and W1 re-runs then.

## 2026-12-15 06:18-07:06 UTC - W1r: data branch in another region (n=1)

- `POST /v1/projects/{ref}/branches` `{"with_data":true,"region":"ap-northeast-1"}`
  from the ap-southeast-1 source: 201 in 0.60 s at 06:18:41, branch project
  `tmneoxkxonszgknzfbhi`.
- Placement honoured: `db.<branch ref>` resolved to `2406:da14:1772:...`,
  inside AWS `2406:da14::/35` (ap-northeast-1, ip-ranges.json); the source
  resolves to `2406:da18:...` (ap-southeast-1).
- The restore never finished: status RESTORING and clone `IN_PROGRESS` from
  about 06:21 until the 40-min poll cap at 07:05:41 (same-region branch: 3 min
  end to end). Likely cause, from the code read only: the clone task copies the
  WAL-G files "within the same region's bucket", so a target in another region
  has no backup to restore. Not confirmed with the owning team.
- Deleted 07:05 (`DELETE /v1/branches/{id}` 200; a later GET 404). Only the
  source remains (kept for the backup re-run).
- Takeaway: a cross-region data branch is accepted but is not a working copy;
  a DR copy into another region stays the logical route (region-move RM02).

## 2026-12-15 08:19 UTC - v0 clone route (missed in the first sweep)

- The experimental v0 spec (`https://api.supabase.com/api/v0-json`) has
  `GET|POST /v0/database/{ref}/clone` and `GET .../clone/status`; POST body
  `CloneProject` = `newProjectName`, `newDbPass` (required), `cloneBackupId`,
  `recoveryTimeTarget`: the Dashboard route's body under a v0 prefix. OB06g,
  RP01d and dr-reverify only read v1/v2, so this sweep missed it.
- With the lab's standard PAT both v0 GETs answer 401 `Unsupported access
  token`. Internal notes (2025-04 to 2026-12) say v0 takes only an "experimental PAT", available to any user.
  Not yet tested with one: needs the owner to mint an experimental token.
- PITR: one internal reading says R2NP needs PITR enabled. The docs and the code
  require PITR only when `recoveryTimeTarget` is set; W1's data branch (same
  worker path) completed with `pitr_enabled` false. Backup-id clones need no
  PITR (inference for the v0 route until tested).
- `POST /v1/projects/{ref}/database/backups/restore` (physical, in place) stays
  400 "unavailable" on Pro and Team (restore-paths RP01, dr-reverify
  2026-12-10); it is ConfigCat-gated, so a working Enterprise org is possible
  but unmeasured.

## 2026-12-15 23:41-23:49 UTC - run 2: data branch after a backup that holds the seed (n=1)

Same source; its second daily backup is 21:08:55 (id 2573530307), after the
06:14 seed. M4 (10 rows) written 23:41:33, then `POST .../branches`
`{"with_data":true}` 201 in 0.43 s at 23:41:33, branch `arnuwymtmedtsixyvkxt`.

- COMING_UP to 23:44:28, RESTORING 23:44:43, `ACTIVE_HEALTHY` + clone
  `COMPLETED` 23:45:30: about 4 min (2 MB-scale database).
- Carried: M1 1000 rows md5 `e24622c2d3a400e67ce018e70cffefb5` (matches the
  source), M2 and M3 with matching md5s; `cron_ticks` up to 23:40:00.014, 2.5 h
  after the backup. M4 (23:41:33) missing. So the copy is the backup plus WAL
  replayed to the last archived segment before the call, not the backup alone.
  This corrects run 1's reading ("copy of the last daily backup"): run 1's
  branch held nothing from the 8 min between that project's first backup and
  the call; unexplained (n=1 each; a fresh pre-provisioned project, its WAL
  archiving not yet caught up, is one candidate).
- Auth: the user row is there and password sign-in on the branch's own URL
  with its own publishable key returns 200 and a token.
- Storage: the `storage.objects` row is there, the object GET answers 400
  `NoSuchKey`: bytes are not copied (docs say the same).
- pg_cron: job `r2np-tick` active, 3 new ticks 23:46-23:48 on the branch:
  copied jobs fire at once (a known gotcha of binary restores).
- Database password: set with `PATCH /v1/projects/<branch>/database/password`
  (200); the source's password does not carry (run 1, 28P01).
- Branch deleted 23:49 (`DELETE /v1/branches/{id}` 200); only `main` listed.

Takeaway for a scripted DR drill: a `with_data` branch is a same-region copy
of the database as of the last archived WAL, scriptable with a PAT (behind the
per-user `allowDataBranching` flag), ready in minutes at this size. It is a
branch, not a standalone project, and it carries no Storage bytes. Disable
copied pg_cron jobs right after it comes up.
- Source deleted 23:50 UTC (`DELETE /v1/projects/{ref}` 200); the Team org lists no projects. The v0 clone test (experimental PAT) is still open on #407; a fresh pre-provisioned project already has a backup, so it needs no overnight wait.

## 2026-12-16 00:15 UTC - run 3: v0 clone (work-supabase-lab#407; Team org, Micro, ap-southeast-1)

Source `kyecudcwmzaxsnkquwje` (`lab-r2np-v0-1216`), PG 17.12, created 00:15:23
(`created_at` 23:56:59, pre-provisioned as in run 1). Token: an experimental
(`sbp_v0_`) PAT; the plain PAT got 401 on these routes on 2026-12-15.

- `GET /v0/database/{ref}/clone` 200: `walg_enabled` true, `pitr_enabled`
  false, `target_compute_size` micro, 3 GB, one physical backup
  2574345615 (COMPLETED 00:03:03), the same list as v1 `database/backups`.
- Seed 00:15:43 (after that backup): M1 1000 rows (md5
  `e24622c2d3a400e67ce018e70cffefb5`), pg_cron `r2np-tick`, a confirmed user
  with password sign-in 200, bucket `r2np` + 41-byte `obj.txt`. M2 (10 rows)
  just before the call, M3 (10 rows) just after.
- `POST /v0/database/{ref}/clone` `{newProjectName, newDbPass, cloneBackupId:
  2574345615}` with PITR off: 201 in 1.26 s at 00:15:59, target
  `nofxbtvctfhbjitjvkme` (micro, 3 GB). PITR is not needed for a clone from a
  backup id. v0 `clone/status` lists it `IN_PROGRESS` at 00:16:00.
- Clone poll (15 s): COMING_UP to 00:19:26, RESTORING 00:19:41,
  `ACTIVE_HEALTHY` + clone `COMPLETED` 00:20:12, 4 min 13 s after the call.
  A standalone project: own `GET /v1/projects` entry, Team org, same region,
  PG 17.12.0.002, micro, `walg_enabled` true, PITR false, 2 backups of its
  own. The `newDbPass` works on the pooler.
- Contents: the source as of backup 2574345615 only. No `r2np_marker`, 0
  auth users, 0 buckets, no pg_cron; sign-in 400, object GET 404
  NoSuchBucket. Nothing from the seed 12 min after the backup came across.
  Same as run 1 (8 min gap, data branch); run 2 (2.5 h gap) carried WAL up
  to its last archived segment. The worker's clone step forces a WAL switch
  on the source even for backup-based clones (cloning.md Phase 3 step 5),
  so why short-gap copies replay nothing is not settled (n=2).
- `recoveryTimeTarget` with PITR off: 402 "A valid PITR subscription is
  required to restore with a timestamp", no project created.
- `PATCH /v1/projects/{ref}/billing/addons` pitr_7 at 00:21:04: 200, project
  stayed `ACTIVE_HEALTHY`, `pitr_enabled` true within 20 s, window
  00:00:04-00:19:34.
- M4 (10 rows) at 00:21:35.831, M5 (10 rows) after 00:21:45. PITR clone
  `recoveryTimeTarget` 1797380499 (00:21:39): 201 in 1.19 s at 00:21:52,
  target `ksbuttxqqoyybwmyhjnr`. Expect M1-M4 and cron ticks to 00:21, no M5.
- First clone `nofxbtvctfhbjitjvkme` deleted after its checks.
- PITR clone poll: COMING_UP to 00:25:05, RESTORING 00:25:36,
  `ACTIVE_HEALTHY` + `COMPLETED` 00:26:06, 4 min 14 s after the call.
- Contents: M1 (md5 matches), M2, M3, M4 present; M5 (written after the
  target) absent, so the cut is at the requested second. Both auth users,
  password sign-in 200. `storage.objects` row present, object GET 404
  NoSuchKey (as run 2: rows copy, the S3 bytes do not). pg_cron fired on
  the copy (ticks at 00:26 and 00:27 written by the clone). PITR is not
  carried to the target (`pitr_enabled` false), although cloning.md says
  add-ons are copied.
- Cleanup: PITR clone and source deleted 00:27:52; the Team org lists no
  projects. PITR add-on lived 00:21-00:27.

### Run 3 summary

The v0 route is a scriptable R2NP: one POST with an experimental PAT, 201 in
about 1 s, a standalone project healthy in about 4 min (Micro, near-empty
database, n=1 per mode). A backup-id clone needs no PITR; a timestamp clone
needs it (402) and lands on the exact second. Either way a DR drill script
has to re-upload or copy Storage objects itself and disable or guard pg_cron
jobs on the copy. Poll helper: `poll-clone.sh`.
