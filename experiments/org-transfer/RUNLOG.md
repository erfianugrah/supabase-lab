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

## OT01 run 2 - 06:59 UTC - Team-first, both moves measured, two probe defects

`evidence/20261210-065907/`. Created in the Team org, moved Team -> Pro ->
Team. Transfers HTTP 200 in 2438 ms and 1872 ms; org read back 2530 ms and
1930 ms after the call. Primary REST 0/608 and 0/606 failed, pooler writes
0/305 and 0/304, replica reads 0/305 and 0/304. Fingerprint: only `org`
changed. Two defects, not transfer effects: (1) the branch probe hit
`/rest/v1/` with the anon key and got 401 on every sample, before the
transfer too; (2) IOPS 3600 was refused on the default disk: `400 Invalid
IOPS value for gp3 volume 3600. Minimum is 3000. Max is 500 IOPS per GB or
80,000`. Fixed: branch probe on `/auth/v1/health`; disk grown to 10 GB with
IOPS 4000 in one call.

## OT01 run 3 - 07:20 UTC - 13/13 pass

`evidence/20261210-072044/`. Team-first. Replica first session connection
271 s after setup; branches healthy at 11 s; disk POST 201, IOPS read back
4000. Preview Team -> Pro valid, warning
`WARN_TARGET_ORGANIZATION_NOT_ON_USAGE_BILLING`; Pro -> Team valid, no
warnings.

| move | transfer call | org read back | primary REST | pooler write (primary) | pooler read (replica) | branch auth health |
|---|---|---|---|---|---|---|
| Team -> Pro | HTTP 200, 2569 ms | 2638 ms | 0/608 failed | 0/305 | 0/305 | 0/305 |
| Pro -> Team | HTTP 200, 2415 ms | 2496 ms | 0/608 failed | 0/305 | 0/305 | 0/305 |

Probes ran from 30 s before each call to 120 s after. Fingerprint before vs
after each move: only `org` changed. Unchanged: status, region, Postgres
version, add-ons (pitr_7, compute), disk (gp3, 10 GB, 4000 IOPS), digests of
the four API keys and of every pooler entry (primary and replica), primary
and replica `pg_postmaster_start_time()` (no restart), streaming replica
count, branch list, each branch's status, Postgres version, db host and JWT
secret digests. Branch refs are not listed by
`GET /v1/organizations/{slug}/projects` before or after.

Not covered: Enterprise as target, a cross-region replica, a 4XL-sized
database, compute above Small, a Free target.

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

## OT03 - Vercel Marketplace arm, 07:05-07:33 UTC (operator, dashboard + vercel CLI 65.11.0)

Throwaway Vercel Hobby team, one empty Vercel project. Supabase Marketplace
terms accepted interactively (`vercel integration accept-terms supabase`
refuses a non-interactive shell), then `vercel integration add supabase
--billing-plan free --meta region=sin1`: a Vercel-managed org (slug
`vercel_icfg_...`, Free) with one Nano project, connected to the Vercel
project in all environments. Free source plan, chosen for cost; the
paid-to-paid leg with a Vercel-managed source is not mirrored. Env vars were
read with `vercel env pull` per environment and compared as sha256 digests,
never printed.

Steps and readings (UTC):

| step | Vercel project env vars (Supabase/Postgres) | other readings |
|---|---|---|
| Marketplace resource created | 18 in each of Production, Preview, Development | project Third-Party Auth: one Custom OIDC entry, enabled, no issuer URL shown (the Vercel OIDC trust) |
| dashboard transfer to a new Supabase-managed Free org, confirmed about 07:21 | 07:22:07: 18 in each environment, all 18 digests unchanged | preview dialog warning only: "Transferring a Vercel-managed project will remove the linked Vercel storage from your Vercel project. To reconnect the project after the transfer, install the Supabase integration on Vercel"; Vercel resource status `Uninstalled`, still listed; Third-Party Auth empty after |
| "Install Vercel integration" from the target org, twice, Marketplace still installed | unchanged | Vercel's dialog offers "Create New Supabase Account" (default) or "Link Existing Supabase Account". Link Existing ended on Supabase's org picker defaulting to the Vercel-managed org; both attempts attached to the Vercel-managed org ("No Supabase projects found") and the target org kept showing "Install Vercel integration"; Vercel listed only the Marketplace installation |
| `vercel integration resource delete <resource> --disconnect-all` 07:28:15 | 07:28:23: 0 in every environment | the transferred project still answered `/auth/v1/health` 200 |
| `vercel integration remove supabase` | 0 | no Marketplace installation left |
| Link Existing, target org picked, project connected, about 07:30 | 18 in Production only; 0 in Preview and Development | connect screen showed no environment choice ("13 environment variables will be synced"); 7 written as Vercel `Secret` type (database password and the three Postgres URLs, JWT secret, service role key, secret key) which `vercel env pull` cannot read; the pre-transfer service_role JWT and secret key still answered REST 200 and the pre-transfer direct Postgres URL still connected (no credential rotation) |

A watcher counting Production's Supabase/Postgres vars with `vercel env ls`
every ~12 s read 18 from 07:21:55 to 07:28:08 (over six minutes after the
transfer), 0 from 07:28:21 (resource delete), 18 from 07:29:57 (reconnect)
and 0 from 07:33:19 (Vercel project deleted in teardown). Its storage
column grepped the wrong text and is discarded.

Findings (one run, Free source, Free target):
- The transfer did not touch the Vercel project's env vars: same names, same
  values, all environments. The Vercel OIDC trust (Custom OIDC third-party
  auth) was removed from the project.
- Deleting the Vercel resource (what uninstalling the Marketplace integration
  does) removed every Supabase env var from the connected Vercel project in
  every environment within 10 s, although the project had already left the
  Vercel-managed org; the transferred project itself was not touched.
- After removing the Marketplace integration, Link Existing connected the
  target org and synced Production only.
- Not established: whether Link Existing reaches the target org while the
  Marketplace integration is still installed. Both attempts landed on the
  Vercel-managed org; in the first the dialog's default ("Create New
  Supabase Account") was most likely taken, and in the second the Supabase
  org picker defaulted to the Vercel-managed org and the operator did not
  record switching it. Correction 2026-12-10 08:00 UTC: an earlier version
  of this file stated it as a finding. Asked of control plane instead of
  re-run.

Docs read 2026-12-10 (docs.erfi.io mirror, supabase
`guides/platform/project-transfer/vercel-marketplace.md`): step 1 says the
transfer "removes the linked storage resource from your Vercel project, and
the project stops accepting tokens that Vercel issued for your team"; step 2
says reconnect to restore environment variables; step 3 says uninstall after
every project moved. Measured differently here: the env vars stayed until the
uninstall; the reconnect was only seen working after the uninstall (see "Not established" above).

Also observed, not explained: the Management API PAT used for the lab got
403 on the Vercel-managed org and on the project after it moved to the
operator-created org, while the same person's dashboard session saw all
orgs; most likely the PAT is scoped to the four lab orgs (not checked).
Teardown: Vercel project deleted (CLI); Supabase project, target org and the
External integration removed by the operator in the dashboards.
