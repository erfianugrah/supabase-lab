# RUNLOG - org-transfer

Prior-art ledger: README.md. Lab orgs: one Pro, one Team, under one PAT whose
account is Owner of both. All runs 2026-12-10, `ap-southeast-1`.

## OT01 run 1 - 06:36 UTC - stopped at the branch step

`evidence/20261210-063623/` (not published). Pro-first variant. Primary
created (201, healthy at the first poll), pitr_7 (200), same-region replica
(setup 204, first session connection 181 s after the call). OT01d failed:
`0/2 ACTIVE_HEALTHY after 919 s; keys 2/2`. Cause, found with a probe on
another project: `GET /v1/projects/{branch-ref}` answers 404 "Project not
found" for a preview branch, while `GET /v1/branches/{ref}` read
`ACTIVE_HEALTHY` from the first 10 s poll and the list route read
`FUNCTIONS_DEPLOYED`. The module polled the first route. Fixed: branches are
read on `/v1/branches/{ref}`, which carries no org, so the fingerprint takes
each branch's status, Postgres version and digests of its db host and JWT
secret instead, plus whether the parent's current org lists the branch ref.
Teardown: both branches DELETE 200, replica remove 204, project 200.

## OT02 - GitHub arm, 06:58-07:03 UTC

Operator stages, one Micro project created in the Team org, one private
throwaway repository holding github-branching's `apps/a` fixture (seeded
through the contents API). Connection made in the dashboard by the Owner
account: workdir `apps/a`, automatic branching on, branch limit 3, Supabase
changes only on. A second account that is Developer in the Team org saw
"Additional permissions required to add connection" and a disabled
repository picker: the connection needs a role above Developer.

| stage (UTC) | org | GitHub connection | PR branch (git, PR, status, ref digest) | v2 preview to the other org |
|---|---|---|---|---|
| connected 06:58:41 | team | present | none | valid=false, `ERR_ACTIVE_GITHUB_CONNECTION_ON_SOURCE_PROJECT`, warning `WARN_TARGET_ORGANIZATION_NOT_ON_USAGE_BILLING` |
| PR #1 opened 06:58:50 | team | present | ot02-feature, 1, `RUNNING_MIGRATIONS` (listed 40 s after the PR), `d7902646357a` | valid=false, same error |
| settled | team | present | same branch, `FUNCTIONS_DEPLOYED`, `d7902646357a` | valid=false, same error |
| disconnected (dashboard "Disable integration") | team | absent | same branch, PR 1, `FUNCTIONS_DEPLOYED`, `d7902646357a` | valid=true, no errors, same warning |
| moved 07:00:40 (OT02T, v2 transfer HTTP 200 in 1568 ms) | pro | absent | same branch, `FUNCTIONS_DEPLOYED`, `d7902646357a`; `/v1/branches/{ref}` `ACTIVE_HEALTHY` | valid=true, no warnings |
| reconnected in the Pro org (dashboard) | pro | present | same branch, PR 1, `d7902646357a` | valid=false, `ERR_ACTIVE_GITHUB_CONNECTION_ON_SOURCE_PROJECT` |
| pushed 07:02:04 (second migration on the PR's git branch) | pro | present | one branch, same ref digest `d7902646357a`, `FUNCTIONS_DEPLOYED` | valid=false |

After the push: the branch's migration history read `init, ot02_open,
ot02_push`; its newest action run (07:02:13) had clone, pull, configure,
migrate, seed, deploy, health all `EXITED`; the GitHub check "Supabase
Preview" on the PR head completed `success` at 07:02:53. So the reconnected
integration processed the push and applied it to the branch that existed
before the disconnect, without creating a second branch.

Findings (one run each, one PR, Team -> Pro):
- A GitHub connection blocks the transfer preview, with or without branches
  (measured; previously documented, not tested).
- Disabling the integration removes the connection and keeps the PR's preview
  branch: same ref, git branch, PR number and status.
- The branch moves with the project on a paid-to-paid v2 transfer and stays
  healthy; the target org's project list does not name it.
- After reconnecting in the target org, the next push to the open PR runs on
  the existing branch (git branch name match), no duplicate.

Not covered: many branches at once, a PR closed or merged while
disconnected, a branch at its limit, Enterprise as the target, persistent
branches.

Artifacts: `evidence/20261210-065841/`, `20261210-065849/`,
`20261210-070040/`, `20261210-070204/` plus the dashboard-stage snapshots
(not published yet).
