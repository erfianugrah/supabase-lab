# org-transfer

What a project transfer between organizations does to a project that carries
more than a database: a read replica, preview branches, raised disk IOPS, a
GitHub connection, a Vercel connection. Self-provisioning, no OpenTofu state.

## Prior art (sweep 2026-12-10)

| Store | Hits | What it settles |
|---|---|---|
| supabase-lab | org-consolidation runs (2026-08-03, in lexicanum), BA04 (written, never run), github-branching GB00-GB07 (2026-09-23) | claim-token transfer of plain projects keeps ref, keys, config; no outage paid to paid; 75.2 s paid to Free. GB00 shows a GitHub connection is a dashboard step. Nothing on replicas, branches or connections across a transfer |
| lexicanum | guides/supabase-org-consolidation | same; rows "A GitHub integration blocks transfer" and "Source organization is billed up to the transfer" are Documented, not tested |
| Session history | none in the lab's own sessions | - |
| Board | work-supabase-lab#334 (SSO and transfers), #387 (this experiment) | - |
| Vendor code | supabase/platform@a1be7ac `project-transfer.service.ts`, `transfer_project()` | v2 `POST /v2/projects/{ref}/transfers` and `/transfers/previews` share the service with the dashboard dialog; any GitHub connection is an error (`ERR_ACTIVE_GITHUB_CONNECTION_ON_SOURCE_PROJECT`); branches are an error only for a Free target; nothing checks replicas; the SQL moves the project, its `databases` rows and its preview-branch projects; a Vercel-managed source has its Vercel OIDC JWKS removed before the move and its Vercel resource uninstalled after |
| Vendor docs | platform/project-transfer, vercel-marketplace | replicas move to paid orgs, shut down on Free; the Vercel storage link and env vars are removed until reconnect |

The 2026-08-03 runs used the claim-token pair; the dashboard and the v2 route
run as `transfer`, which checks source Owner and target membership where a
claim does not. OT01 uses the v2 route.

## Modules

- OT01 (API only, Pro and Team orgs): Small primary with pitr_7, a same-region
  replica, two git-less preview branches and IOPS raised to 3600, created in
  the Team org and moved Team -> Pro -> Team on the v2 route. Probes primary REST (every 250 ms), a primary
  pooler write and a replica pooler read (every 500 ms), and branch REST
  (every 500 ms) from 30 s before each call to 120 s after; fingerprints the
  project before and after (org, status, region, Postgres version, add-ons,
  disk, digested keys and pooler entries, postmaster start times, streaming
  replicas, branch list, each branch's org and status).

- OT02, OT02P, OT02T (operator stages): a GitHub-connected project with an
  open PR and its preview branch, snapshotted after each dashboard step
  (connect, disconnect, reconnect in the target org) and around a v2 transfer
  and a push. `make gh-setup`, then `OT02_STAGE=<label> make gh-state`,
  `make gh-pr`, `make gh-transfer`, `make gh-push`. Results: RUNLOG.md.

- OT03 (operator, no module): a Vercel Marketplace project transferred out to
  a Supabase-managed org, the Marketplace integration removed, and the
  project reconnected with Link Existing; Vercel env vars read with the
  `vercel` CLI at each step. Needs a Vercel account and an interactive
  terminal for `vercel integration accept-terms`. Results: RUNLOG.md.

- OT04 (operator plus agent, no module): the same move with Link Existing
  tried while the Marketplace installation is still installed, the dashboard
  uninstall watched every ~8 to 10 s, and deploy, rollback and promote in the
  env-var gap on a small app (`ot04-app/`). Free Vercel-managed source, Vercel
  Hobby team, Team target, one run. Plan: OT04-plan.md. Results:
  RUNLOG-OT04.md (Findings at the top).

Not covered yet:
- Billing split between the two orgs.
- Enterprise as the target (OT04 used Team).
- A paid Vercel-managed source, and downgrading the source org after its
  projects moved (OT04 R6, not run: the source was Free).
- A Vercel Pro or Enterprise team (OT03 and OT04 used Hobby); GitHub-built
  deployments (OT04 deployed with the CLI); more than one project.
- The cause of the Resync 500 while the Marketplace vars exist (OT04: the
  error body was not read).

Settled since the first sweep: running Vercel deployments keep the env values
they were built with after the Marketplace uninstall removes them from the
project (OT04 R5, Free source); Link Existing reaches the target org with the
Marketplace integration still installed when the target is picked in the org
picker (OT04 R2, Free source, Team target).

## Run

```
sx SUPABASE_ACCESS_TOKEN -- env PVLAB_ORG_PRO=<slug> PVLAB_ORG_TEAM=<slug> make probe
```

Expected around 40 minutes, mostly replica setup (estimate, not measured
here). Teardown removes the branches, the replica and the project in
`finally`; `make cleanup` deletes leftover `rpa-` projects (the pair helper's
prefix) after a killed run.
