# OT04 RUNLOG

Plan: OT04-plan.md. Card: work-supabase-lab#390. Screenshots and digest
snapshots are local only (`~/.local/state/agent-work/ot04-browser/{shots,snaps}`),
never committed. Env var values were read with `vercel env pull` per
environment, compared as sha256 digests (first 12 hex), temp files removed.

## Findings (2026-12-10; n=1 per row; Free Vercel-managed source, Hobby Vercel team, Team target org)

Scope of every line below: one run, a FREE Vercel-managed Supabase org as the
source, a Vercel Hobby team, the lab Team org as the target, deployments made
with the `vercel` CLI. Nothing here was measured on a paid source.

- Env vars kept through the transfer (R1): all 18 Supabase/Postgres vars on
  the Vercel project were unchanged (names, digests, creation time) in
  Production, Preview and Development for at least 6.7 min after the dashboard
  transfer; the resource showed as `Uninstalled` but stayed listed.
- Link Existing with the Marketplace installation still installed (R2): it
  attached the target org, but only when the target was picked in Supabase's
  org picker; the picker defaults to the Vercel-managed org. The attach created
  a second Vercel configuration beside the Marketplace installation. This
  supersedes OT03's "Not established" item for this source and target.
- Resync (R3, R7): with the Marketplace vars present the new connection's
  Resync failed twice (HTTP 500 captured on the second) and wrote nothing;
  after the Marketplace
  uninstall the same Resync returned 201 and wrote 18 variables to Production
  only (7 `sensitive`, 11 `encrypted`; Preview and Development none). The 500's
  cause was not read; a name collision with the Marketplace-owned vars is
  consistent with it, not proven.
- Dashboard uninstall (R4): Vercel > Integrations > Supabase > Manage >
  Settings > "Delete Supabase" (button hidden at an 844 px viewport; confirm by
  typing the integration slug and the team slug, plus a checkbox). The 18 vars
  were gone from all three environments between two ~8 to 10 s watcher samples.
  The dialog said the database would be deleted; the transferred project stayed
  `ACTIVE_HEALTHY` in the target org.
- Env-var gap (R5): a deployment built before the uninstall kept its vars and
  kept answering (auth_health 200) with the project env empty. A new production
  deploy and a preview promote both built with none of them (a promote
  rebuilds, it did not reuse the preview). `vercel rollback` to the earlier
  deployment worked in 3 s and left `autoAssignCustomDomains` false, after which
  later production deploys and the promote were not assigned the production
  domain.
- Removing the Link Existing installation (Settings > "Remove Supabase")
  deleted the 18 vars its Resync had written, within one watcher interval.

## Not covered

- A paid Vercel-managed source, and R6 (downgrading the Vercel-managed org after
  its projects moved): not run, the source was Free.
- An Enterprise target (the lab has none; Team stands in); more than one
  project; a Vercel Pro or Enterprise team (this one was Hobby); GitHub-built
  deployments (CLI deploys stand in).
- The cause of the Resync 500 (Vercel's error body was never read; Vercel logs
  not checked) and how to turn `autoAssignCustomDomains` back on (not tried).
- Gaps shorter than the watcher interval (~8 to 10 s) in the env-var readings;
  phase 1 read env vars once per snapshot.
- That the Vercel-managed org is gone after the uninstall: inferred from a 404
  and the dashboard list, with no before/after pair.
- Whether the transferred project adds a line to the Team org's bill (not read).

## OT04 phase 1 (2026-12-10, operator = agent driving a logged-in Chrome + vercel CLI 65.11.0)

Deviation from the plan: the source is a FREE Vercel-managed org (owner has
not chosen a paid plan), so R1 and R6 are "Free source" rows. Target is the
lab Team org (ErfiCorpZwei, Team plan), as planned. Vercel team is Hobby.

| UTC | step | reading |
|---|---|---|
| 12:51:26 | start | |
| 12:51 | `vercel deploy --yes --name ot04-app` | project `ot04-app` created in team erfianugrahs-projects, preview deployed (302 behind Vercel auth on the deployment URL) |
| 12:51:48 | `vercel integration add supabase --billing-plan free --meta region=us-west-1` | `action_required: integration_terms_acceptance_required` (non-TTY) with a verification_uri; accepted in the browser ("Accept & Install" on the terms page, then "Terms Accepted"), no payment screen |
| 12:52:26 | retry, region us-west-1 | `Error: Metadata "region" must be one of: sfo1, ca-central-1, dub1, lhr1, fra1, eu-central-2, bom1, sin1, hnd1, icn1, syd1, gru1, cle1, iad1, cdg1, arn1` (no us-west-1 id; sfo1 is the nearest) |
| 12:52:31 | `vercel integration add supabase --billing-plan free --meta region=sfo1 --name ot04-supabase --no-env-pull` | provisioned, connected to ot04-app in all environments |
| 12:53:00 | env baseline (`s2-initial`) | 18 Supabase/Postgres vars in each of Production, Preview, Development; none read back empty; `vercel env ls` type column `Config` for all 18 |
| 12:53:29 | `vercel deploy --prod` | D1 = dpl_F9vk9v5Heh1LngDwytpwWCVAEP9r, https://ot04-e5lht4na3-erfianugrahs-projects.vercel.app, alias https://ot04-app.vercel.app |
| 12:53:50 | `/api/check` on the alias | has_url true, has_key true, auth_health 200, 18 var names; `/build-env.json` built_at 12:53:38Z lists the same 18 names |

Supabase side after install: org `vercel_icfg_x4IQ65DzUZQcNFEpQiq0yXeL`
("erfianugrah's projects", Free, 1 project, Nano, project ref
ovwfqarqjtrkpjclrrpq, name ot04-supabase). Vercel resource ot04-supabase
status before transfer: connected (not re-read before the click).

### R1 - transfer Vercel-managed (Free) org -> Team org (Free source)

Dashboard: Project Settings > General > Transfer project. Dialog text
(shots/05, 07): "Possible downtime: There might be a short downtime when
transferring projects from a paid to a free organization." / "Permissions:
Depending on your role in the target organization, your level of
permissions may change after transfer." / "Features: Moving your project to
an organization with a smaller subscription plan may result in the loss of
certain features (i.e. image transformations)." After selecting the target
(ErfiCorpZwei) it added: "Transferring a Vercel-managed project will remove
the linked Vercel storage from your Vercel project. To reconnect the
project after the transfer, install the Supabase integration on Vercel" and
"Transferring the project to a paid organization allows a free upgrade to a
Micro compute size. You can manually trigger the upgrade in the Compute &
Disk section after the transfer." (not triggered). Org picker listed
ErfiCorp, ErfiCorpDrei, ErfiCorpVier, ErfiCorpZwei.

| UTC | reading |
|---|---|
| 12:55:05 | Transfer Project clicked; toast "Successfully transferred project ot04-supabase."; header shows ErfiCorpZwei (TEAM) |
| 12:55:18 | env digests (`r1-post`): 18 per environment, all digests identical to the baseline in Production, Preview and Development |
| 12:55:18 | `/api/check` on D1 alias: has_url true, auth_health 200 |
| 12:55:18 | `vercel integration resource list`: ot04-supabase status `Uninstalled`, still listed against ot04-app |
| 12:58:40 | env digests ~3.6 min after the transfer (`r1-plus5`) | 18 per environment, identical to baseline; `/api/check` on D1 has_url true, auth_health 200 |
| 13:01:48 | env digests ~6.7 min after the transfer (`r1-plus7-post-resync`) | 18 per environment, identical to baseline in all three environments; `vercel api /v10/projects/ot04-app/env` metadata: 18 vars, type `encrypted` (not Secret), targets production+preview+development, all created and updated 12:52:47Z (the Marketplace install); `/api/check` on D1 still has_url true, auth_health 200 |

R1 finding (one run, Free source, Team target): the transfer left all 18
Supabase/Postgres env vars on the Vercel project unchanged in every
environment (names, values, creation time) for at least 6.7 min, the D1
production deployment kept answering with auth_health 200, and the Vercel
resource stayed listed with status `Uninstalled`. Same as OT03 row 2 on a
Free source; the paid-source leg is still not measured (R1 "Free source").
Poll interval was one read per snapshot, not a watcher, so a short gap
inside a minute would not show.

### R2 - Link Existing with the Marketplace installation still installed

Path (12:55 to 12:59 UTC): Supabase ErfiCorpZwei org > Integrations >
"Install Vercel integration" (opens https://vercel.com/marketplace/supabase)
> Install > dialog "Install Supabase": options "Create New Supabase Account"
(default, Vercel Native) and "Link Existing Supabase Account"; selected Link
Existing (shots/11, 12) > Continue > "Connect Supabase Account": Vercel team
picker (single choice, erfianugrah's projects), All Projects > Connect
Account > Supabase page "Install Vercel integration - Choose the Supabase
organization Vercel can connect to" (shots/15). Before selecting, the
picker DEFAULTED to the Vercel-managed org "erfianugrah's projects" (same as
OT03). Opened the picker (options: erfianugrah's projects, ErfiCorp,
ErfiCorpDrei, ErfiCorpVier, ErfiCorpZwei), selected ErfiCorpZwei (shots/16,
17), clicked "Install integration" at 12:57:51.

Result: attached. The next Supabase screen was
`/dashboard/integrations/vercel/kqiknhvnmyxpyhudlyxh/marketplace/choose-project`
(organization slug = the TEAM org; header "ErfiCorpZwei"), with a NEW Vercel
configuration id icfg_VXCtq7j4YFgGa844u5d0kxpK, different from the Marketplace
installation icfg_x4IQ65DzUZQcNFEpQiq0yXeL. The screen said "13 environment
variables will be synced to your Vercel project." Chose project ot04-supabase
and Vercel project ot04-app, "Connect project" at 12:58:47 (shots/18-21).

Readings afterwards:
- Supabase ErfiCorpZwei > Integrations (shots/24): Vercel team
  "erfianugrah's projects" (TEAM), "Created 2 minutes ago", 1 project
  connection `ot04-supabase -> ot04-app`; its Manage link points at the
  Vercel configuration icfg_VXCtq7j4YFgGa844u5d0kxpK. The project's own
  Settings > Integrations page shows the same connection.
- Vercel > Integrations list (shots/23): two "Supabase" entries, one "Updated
  just now" and one "Updated 6m ago". `vercel integration installations`
  (CLI) lists only the Marketplace installation icfg_x4IQ65...; the
  `vercel integration list` resource ot04-supabase is still `Uninstalled`.
- Connection settings (Supabase Edit panel, shots/27): "Sync environment
  variables to Vercel", Production ON, Preview OFF, Development OFF, plus a
  public env var prefix field.

R2 finding (one run): while the Marketplace integration is installed, Link
Existing CAN attach the target org when the target org is picked explicitly
in Supabase's org picker; the picker's default is the Vercel-managed org, so
that default is what OT03's two attempts most likely landed on. This closes
OT03's "not established" item for a Free source and Team target.

### R3 - what the new connection wrote

Nothing. At 12:59:00, 12:59:38, 12:59:51 and 13:00:20 UTC (1 to 2 min after
"Connect project") the env vars were unchanged: 18, identical digests,
all created and updated 12:52:47Z, none with a new creation time. At 13:01:36
I clicked Manage > "Resync environment variables" on the connection in the
ErfiCorpZwei Integrations page: toast "Failed to sync environment variables:
Vercel API responded with an error" (shots/28). Re-read at 13:01:48: still
18, unchanged. The cause of the Vercel API error was not read (not in the
toast, Vercel logs not checked). Untested hypothesis: the 13 names collide
with variables owned by the Marketplace installation, which a second
installation cannot overwrite; a retry after the Marketplace removal would
test it (OT03 saw Production-only sync after the removal).

Consequence for R3 as planned: the uninstall check cannot show whether the
removal deletes variables synced by the new connection, because the new
connection owns none. Phase 2 can still run R5 and R4 against the original 18.

### Cost

Nothing billed: Vercel Hobby team, Supabase Marketplace plan `free`
(`--billing-plan free`), the project is Nano. Transferring into the Team org
moved a Nano project into a paid org; the dialog offered a free Micro
upgrade and it was not triggered. The Team org (ErfiCorpZwei) was an
existing lab org; whether a transferred project adds a line to its bill was
not read.

### Open at the end of phase 1 (13:02 UTC)

- Marketplace installation icfg_x4IQ65... still installed; Vercel resource
  ot04-supabase `Uninstalled`; 18 original env vars on ot04-app.
- Second Vercel configuration icfg_VXCtq7j4YFgGa844u5d0kxpK connected to
  ErfiCorpZwei with one project connection; its sync fails.
- Supabase project ovwfqarqjtrkpjclrrpq in ErfiCorpZwei (Team).
- Teardown not done (phase 2): `vercel project rm ot04-app`, delete the
  Supabase project, remove both Vercel installations, delete the connection.

Addendum 13:03 UTC: a second Resync with the browser's network responses
captured: `POST api.supabase.com/platform/integrations/vercel/connections/<id>/sync-envs`
-> HTTP 500 `{"message":"Vercel API responded with an error"}`. No Vercel
status or error body is exposed, so the cause (name collision with the
Marketplace-owned variables, or something else) is still unread. Env vars
re-read after it: 18, type `encrypted`, created and updated 12:52:47Z.

## OT04 phase 2

All times UTC, 2026-12-10. Evidence: agent-work/ot04-browser/{shots,snaps}
(`p2-*` shots, `snaps/watch.log`, `snaps/p2-events.log`). Env var counts are
SUPABASE/POSTGRES names per environment from `vercel env ls <env>`, read every
~8 s by `watch.sh`.

### Step 0 - preview P1 while the vars exist (13:04)

`vercel deploy` (no --prod) made two previews by mistake (first call piped
through tail, then repeated): ot04-eaipi3i12 and **P1 = ot04-jhcwtqjjy**
(dpl_ETNCJvJFUUUYTP8G8xoWjv8svLea). Both Ready. D1 production
(dpl_F9vk9v5Heh1LngDwytpwWCVAEP9r, ot04-e5lht4na3) /api/check: 18 names,
has_url true, has_key true, auth_health 200. P1 /api/check (via `vercel curl`,
previews are behind Vercel Authentication): 18 names, auth_health 200.

### R4 - uninstall the Marketplace installation from the Vercel dashboard

Path: Vercel > Integrations > Supabase (icfg_x4IQ65...) > Manage. The
installation page has no visible Uninstall control at the 844 px viewport;
the Settings tab link exists but is hidden, and its URL is
`.../~/integrations/supabase/icfg_x4IQ65.../settings` (shots/p2-02, p2-05). The
button is **"Delete Supabase"**, with the text "This integration has 1
connected database that will be automatically deleted with the integration."

Dialog (shots/p2-06, p2-07): "You're deleting Supabase, which will delete all
associated Supabase databases. Any credentials or tokens issued by these
databases will be revoked, including those referenced by environment variables
in your projects." Lists ot04-supabase "Database will be deleted", 1 project
ot04-app. Confirm by typing the integration slug "supabase" and the team slug
"erfianugrahs-projects", plus a checkbox ("not reversible ... 1 project will be
disconnected and any credentials or tokens ... permanently revoked").

Clicked Delete Supabase at 13:06:57. Network: `DELETE
/api/v1/storage/stores/store_1UhQbkLQRyNjHHvI/connections` 204, then `DELETE
/api/v1/storage/stores/integration/store_1UhQbkLQRyNjHHvI` 200.

Watcher (snaps/watch.log): 13:06:50 production=18 preview=18 development=18;
13:07:00 production=0 preview=0 development=0 (all 18 names gone from all three
environments within <= 10 s). `vercel integration installations`: "No
marketplace installations found"; `vercel integration list`: "No resources
found" (13:07).

Despite the dialog saying the database would be deleted, the Supabase project
ovwfqarqjtrkpjclrrpq survived: Management API GET 200, status ACTIVE_HEALTHY,
organization_slug kqiknhvnmyxpyhudlyxh (ErfiCorpZwei) at 13:07. It had been
transferred to the Team org before the delete.
Link Existing installation icfg_VXCtq7j4YFgGa844u5d0kxpK survived: still on the
Vercel Integrations list, and the Supabase ErfiCorpZwei Integrations page still
shows "erfianugrah's projects" with connection ot04-supabase -> ot04-app
(shots/p2-09, p2-10).
Source Vercel-managed org: GET /v1/organizations/vercel_icfg_x4IQ65... -> 404;
not in the Management API org list nor in the dashboard organizations page
(ErfiCorp, ErfiCorpDrei, ErfiCorpVier, ErfiCorpZwei only); opening
/dashboard/org/vercel_icfg_x4IQ65... shows the toast "You do not have access to
this organization" and falls back to ErfiCorpZwei (shots/p2-11, p2-12). The org
was not listed in the Management API before either, so "gone" is inferred from
the dashboard list plus the 404, not from a before/after pair.

### R5 - deploy and rollback in the gap (vars gone, 13:08)

- (a) Production had not moved: D1 (dpl_F9vk9v5...) was current. /api/check on
  https://ot04-app.vercel.app: 18 names, auth_health 200 even with the project
  env empty (the deployment keeps the vars it was built with). D1
  /build-env.json: 18 names. No rollback needed.
- (b) `vercel deploy --prod` D2 = dpl_CqXW1MFPcQLqsquq6nxGFAnJ2cMj
  (ot04-hkat917u1), 13:08:06, Ready in ~8 s, auto-assigned to ot04-app.vercel.app.
  /build-env.json: `supabase_vars: []`. /api/check: 0 names, has_url false,
  has_key false, auth_health null.
- (c) `vercel rollback` to D1 at 13:08:25: "Success! ... rolled back" (3 s).
  /api/check on the production URL: dpl_F9vk..., 18 names, has_url true,
  auth_health 200 (D1 still carries its build-time vars). Project field
  `autoAssignCustomDomains` read **false** after the rollback.
- (d) `vercel promote` P1 at 13:08:39: it did NOT reuse P1; it created a new
  production deployment dpl_EYmDhzXm1BCc8g3JXjmmZ4t9rnMY (ot04-72e82caa9,
  rebuilt, Ready ~8 s, target production). Its /api/check (via vercel curl):
  0 names, has_url false, auth_health null. The production alias stayed on D1
  (ot04-app.vercel.app /api/check still dpl_F9vk..., 18 names, auth_health 200)
  and project `targets.production` stayed D1: the rebuilt deployment was not
  assigned the domain while auto-assign was off after the rollback.

### R7 - Resync in the gap (13:09 to 13:10)

Same Resync as phase 1 (Supabase ErfiCorpZwei > Integrations > connection
ot04-supabase -> ot04-app > Manage > "Resync environment variables"), clicked
13:09:47 with the Marketplace installation removed and the project env empty:
`POST api.supabase.com/platform/integrations/vercel/connections/d85967ae.../sync-envs`
-> **HTTP 201** (phase 1, Marketplace vars present: 500). This supports the
name-collision hypothesis from phase 1; the Vercel error body was still never
read, so it is "consistent with", not proven.

Written (watch.log 13:09:54: production=18 preview=0 development=0;
`envmeta.sh`): 18 variables, **Production only**, all with
configurationId icfg_VXCtq7j4YFgGa844u5d0kxpK, created and updated 13:09:48.
Names: the same 18 as the Marketplace set (POSTGRES_URL, POSTGRES_PRISMA_URL,
POSTGRES_URL_NON_POOLING, POSTGRES_USER, POSTGRES_HOST, POSTGRES_PASSWORD,
POSTGRES_DATABASE, POSTGRES_POOLER_HOST, SUPABASE_PROJECT_REF, SUPABASE_URL,
SUPABASE_JWT_SECRET, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY,
SUPABASE_PUBLISHABLE_KEY, SUPABASE_SECRET_KEY, and the three NEXT_PUBLIC_
SUPABASE_URL / _ANON_KEY / _PUBLISHABLE_KEY). Types: **7 `sensitive` (shown as
Secret, value Hidden)**: POSTGRES_URL, POSTGRES_PRISMA_URL,
POSTGRES_URL_NON_POOLING, POSTGRES_PASSWORD, SUPABASE_JWT_SECRET,
SUPABASE_SERVICE_ROLE_KEY, SUPABASE_SECRET_KEY; 11 `encrypted` (Config).
The original Marketplace vars were all `encrypted` in all three environments.
Preview and Development: none (matches the connection's Production-ON,
Preview-OFF, Development-OFF toggles). No new Supabase project or Link-Existing
action was needed: the existing connection resynced.

D3 = `vercel deploy --prod` 13:10:08, dpl_6dsuD2weanAymhA5id2fb1N8w2ZZ
(ot04-k7wpav3sb), Ready ~10 s. `vercel curl /api/check` on D3: 18 names,
has_url true, has_key true, **auth_health 200**. The CLI reported
`productionUrl: null` and ot04-app.vercel.app kept serving D1 (dpl_F9vk...,
18 names): D3 was not auto-assigned. `autoAssignCustomDomains` is still false,
so after one `vercel rollback` the project stopped moving the production
domain on new production deploys and on promote (observed for D3 and the
promote-built deployment). How to re-enable it was not tried.

### R3 uninstall check (finally testable) - removing the Link Existing installation

13:11:05 (Vercel > Integrations > Supabase icfg_VXCtq7j4YFgGa844u5d0kxpK >
Settings > "Remove Supabase", shots/p2-14 to p2-17). Dialog: "No Installed
Supabase Resources. You don't have any connected projects." (the install was
a connected account; the dialog does not list the project connection); type
"supabase" and the team slug, tick "this will remove my Supabase connected
account". `DELETE /api/v1/integrations/configuration/icfg_VXCtq7j4YFgGa844u5d0kxpK`
-> 204. Watcher: 13:11:02 production=18; 13:11:11 production=0. So removing the
installation deleted the 18 variables its Resync had written, within 10 s.
The Supabase ErfiCorpZwei Integrations page then showed no Vercel team and no
project connection (shots/p2-18). Contrast with R4: the Marketplace
installation delete (which the dialog said would delete the database) removed
its 18 variables in <= 10 s and left the Supabase project alive.

### Teardown (13:10:52 to 13:12:26 UTC)

All read back at the time shown:
- Link Existing installation removed 13:11:05 (above). `vercel integration
  installations` 13:12 -> "No marketplace installations found" (also empty at
  13:07 after the Marketplace delete). Vercel Integrations page final: no icfg
  cards (shots/p2-20).
- Vercel project: `vercel project rm ot04-app --yes` was refused ("--yes doesn't
  approve this command", action_required); `--confirm-name ot04-app` deleted it
  at 13:11:52 as the task brief allowed. `vercel project ls` 13:12 -> "No
  projects found under erfianugrahs-projects".
- Supabase project ovwfqarqjtrkpjclrrpq: Management API DELETE 200 at 13:12:01,
  GET 404 at 13:12:06; no project named ot04* in GET /v1/projects.
- Source Vercel-managed org vercel_icfg_x4IQ65...: Management API 404 since
  13:07 and absent from the dashboard org list; the dashboard organizations page
  at 13:12 lists ErfiCorp (Pro, 3 projects), ErfiCorpDrei (Free), ErfiCorpVier
  (Free), ErfiCorpZwei (Team, no project count) (shots/p2-19). No other org or
  project was touched.
- Watcher `watch.sh` stopped (watch.stop file; no process at 13:12).
- Not cleaned up: local app dir ot04-app (no commits made), state under
  agent-work/ot04-browser.

## OT04 run 2 (Team source) phase A

Arm: same flow as run 1, but the Vercel-managed source org on the Supabase
TEAM plan. Owner approved the Team purchase 2026-12-10. All times UTC. Evidence
is local only: agent-work/ot04-browser/{shots-run2,snaps-run2}, state.json.
Run 1 (Free source) state is archived as state-run1-free.json.

| UTC | step | reading |
|---|---|---|
| 13:37:47 | start | |
| 13:38:01 | `vercel project ls` / `vercel integration installations` | both empty (run 1 teardown held) |
| 13:38:05 | stale `.vercel` link removed, `vercel deploy --yes --name ot04-app` | new project ot04-app (prj_YeCORrQQ8AbAxYJdofGEd3yt1IJK); a first deploy of a new project landed in Production (https://ot04-at8zaz5wl-erfianugrahs-projects.vercel.app, no Supabase vars), not a preview as in run 1 |
| 13:38:23 | `vercel integration add supabase --billing-plan team --meta region=sfo1 --name ot04-supabase --no-env-pull --json` | `action_required: integration_terms_acceptance_required`: the terms acceptance from run 1 did not survive the installation delete, so it had to be accepted again |
| 13:38:45 | terms page "Accept & Install" (shots-run2/01, 02) | "Terms Accepted"; `vercel integration installations` now lists icfg_7ZyuCEKXSe31qOvmLBrVWGxl (empty installation, no resource) |
| 13:38:54 | same install command retried | `action_required: integration_setup_required`: the CLI does not complete a Team install, it returns a checkout URL (`.../integrations/checkout/supabase?productSlug=supabase&planId=team&defaultResourceName=ot04-supabase&source=cli&metadata={"region":"sfo1"}&projectSlug=ot04-app`). Run 1's `--billing-plan free` completed in the CLI |
| 13:38:58 | checkout page in the browser (shots-run2/03) | "Installing into erfianugrah's projects", region San Francisco, USA (West), Public Environment Variables Prefix NEXT_PUBLIC_. Plans: Free $0/month, Pro starting at $25/month, **Team starting at $599/month** (preselected by planId=team). Team line items: New Project - Micro Compute $10/m, Supabase Team Plan $599/m, Compute Credits -$10/m. No Nano option on the Team plan (Micro is the smallest) |
| 13:39:14 | "Continue" clicked | **Add Payment Method** form (shots-run2/04): "You must have a payment method for this operation." Card number, expiry, CVC, full name, country, street address. The Vercel Hobby team has no card on file. Stopped here per the purchase rule; nothing typed |

Result: phase A is blocked before provisioning. No Supabase resource, no
Vercel-managed Supabase org and no project exist (checked 13:39: `vercel
integration list` "No resources found", Management API org list shows only
ErfiCorp, ErfiCorpDrei, ErfiCorpVier, ErfiCorpZwei, no project named ot04*).
Left behind: Vercel project ot04-app (one Production deployment, no Supabase
vars) and an empty Marketplace installation icfg_7ZyuCEKXSe31qOvmLBrVWGxl.
Nothing billed. R1, R2, R3 and R6 are not run.

What unblocks it: a payment method on the Vercel team (the owner types the
card, or upgrades the Vercel team). Then reopen the checkout URL above and
continue at step 1. Whether the Supabase Team charge appears on the Vercel
invoice for the team (Marketplace billing goes through Vercel) is read only
after the install, so the $599/month is the price shown, not a charge read.

Addendum 13:41 UTC: Vercel team Settings > Billing (shots-run2/05-billing.png)
reads "Hobby Plan - Active" and, under Payment Method, "No payment methods
added" (Add Card button). The Pro upgrade offer is shown but was not clicked.
Whether a Hobby team needs only a card or also a Pro upgrade before the
Marketplace Team plan is accepted was not tested: the checkout asked only for
a card.

### Run 2 outcome and teardown (parent session, 2026-12-10 ~13:45 UTC)

Run 2 stopped at the payment step: a Supabase Team plan through the Marketplace needs a payment method on the Vercel team, which the lab's Hobby team does not have. The owner chose not to add one, so the paid-source rows (R1 and R6 on a Team source) stay not covered. Teardown: `vercel project rm ot04-app --confirm-name ot04-app` (deleted), `vercel integration remove supabase --yes` (removed); read back `vercel project ls` = no projects, `vercel integration installations` = none. No Supabase project or Vercel-managed org was created in run 2.

## OT05 checks (PrivateLink us-west-2, sync toggles)

Two claims already sent to a customer, tested 2026-12-10 on the lab Team org
(ErfiCorpZwei, slug kqiknhvnmyxpyhudlyxh) with a Chrome driven over CDP
(tools/dashboard-driver) and the vercel CLI. n=1 per row. All times UTC.
Screenshots (local only): agent-work/ot04-browser/shots-ot05/NN-*.png, numbers below.
Lab projects only; nothing customer-specific.

### Setup (13:55)

- 13:55:03 start. `GET /v1/organizations/{slug}/entitlements`, key `security.private_link`: `hasAccess` true on the Team org only; false on ErfiCorp, ErfiCorpDrei, ErfiCorpVier. So A runs on the Team org.
- 13:55:20 `POST /v1/projects` name `lab-pl-ot05`, org Team, region us-west-2, `desired_instance_size` micro: HTTP 200, status ACTIVE_HEALTHY in the response.
- 13:55:48 `vercel deploy --yes --name lab-pl-ot05` from ot04-app: project created (Hobby team), prj_TlIlxsChkpbMW7SMKhcPCcFf11wd.

### A. Claim: "the dashboard only holds PrivateLink back in eu-central-2, so us-west-2 should be fine" (was: code read only)

| UTC | step | reading |
|---|---|---|
| 13:56 | project Settings > Integrations (shots 01) | the "AWS PrivateLink" section is offered for this us-west-2 project, with "Add connection" enabled and "No connections yet". It sits under GitHub and Vercel on the same page; no region gate shown |
| 13:56 | Add connection (shot 02) | side panel: "Enter an AWS account to connect. You'll need to accept the share in AWS." Fields: AWS account ID (12 digits), Database (Primary database), Name (optional). No price or cost text in the form |
| 13:56:35 | placeholder id 123456789012, name `lab-pl-placeholder`, submit (shots 03, 04) | `POST .../platform/projects/{ref}/privatelink/associations/aws-account` -> 201. List row shows status chip WAITING, banner "Waiting for the AWS account owner. Accept the resource share in AWS within 12 hours." No error |
| 13:56 | open the row (shot 05) | "Connection details" panel: Resource configuration ID `rcfg-...`, Resource configuration ARN and Resource share ARN both carry region `us-west-2` (vpc-lattice and ram). So Supabase created the Lattice resource configuration and sent the RAM share in us-west-2 |
| 13:57:21 | Delete, confirm dialog "This removes the PrivateLink connection ..." (shots 06, 07) | `DELETE .../associations/aws-account/123456789012` -> 200; list back to "No connections yet" |

Reading: for a Team org with the entitlement, nothing in the dashboard holds PrivateLink back in us-west-2: section offered, form accepts a placeholder account id, the connection reaches WAITING with a us-west-2 resource configuration and share. That upgrades "us-west-2 should be fine" from code read to observed up to the point where the AWS side must act.

Not covered: accepting the share in AWS and connecting through the endpoint (no AWS action allowed in this run), so end-to-end connectivity in us-west-2 is still unobserved. The eu-central-2 half of the claim was not tested. One org with the entitlement, one project. Cost: the form and the privatelink docs page (docs.erfi.io mirror) show no price; billing was not read after the connection, so "costs nothing" is not established, only that no charge was shown. Deleted in under a minute.

### B. Claim: "Preview and Development have their own toggles in the connection settings, off by default" (was: seen, never switched on)

Counts are `node tools/vercel-env/env.mjs counts` (names matching SUPABASE|POSTGRES) in ot04-app, per environment (production/preview/development).

| UTC | step | counts |
|---|---|---|
| 13:57:28 | fresh project, no integration | 0 / 0 / 0 |
| 13:57-14:00 | Supabase org Integrations > "Install Vercel integration" -> vercel.com/marketplace/supabase > Install > "Link Existing Supabase Account" (shot 10, 11) > Connect Account: team erfianugrah's projects, "Specific Projects" = lab-pl-ot05 (shots 12-15) | 0 / 0 / 0 |
| 14:00 | Supabase installer page: organization picker defaults to ErfiCorp; picked ErfiCorpZwei (Team) (shots 16-18); `POST /platform/integrations/vercel` -> 201 | |
| 14:00 | choose-project page: "13 environment variables will be synced"; Supabase project lab-pl-ot05 + Vercel project lab-pl-ot05 (shots 19-22); Connect project | |
| 14:00:42 | connected (shot 23, 24) | **18 / 0 / 0** |
| 14:01 | project Settings > Integrations > connection > Edit (shot 25) | "Sync environment variables to Vercel": Production ON, Preview OFF, Development OFF (the defaults, matches the counts above). Text: "Note: Changing these settings will not trigger a resync of environment variables." |
| 14:01:16 | Preview and Development switched ON (shot 26) | 18 / 0 / 0 |
| 14:01:38 | Save -> dialog "Sync production credentials? ... This syncs your production credentials to the Preview and Development environments" (shot 27); "Sync credentials" -> `PATCH .../integrations/vercel/connections/{id}` -> 204 (14:02:00, shot 28) | 18 / 0 / 0 at 14:01:47 and 14:02:08 (no write to Vercel from the toggle change) |
| 14:02:28 | connection menu "Manage connection" > "Resync environment variables" (shots 29, 30); `POST .../connections/{id}/sync-envs` -> 201 | **18 / 18 / 18** at the first read after (about 3 s) |

Reading: the toggles exist per connection, Preview and Development are off by default on a new connection (both the UI state and the zero preview/development counts agree), saving the toggles alone writes nothing to Vercel, and Resync with both ON fills all three environments. The Preview and Development name sets are identical to Production (same 18 names, compared by name). The dialog says these environments get the production credentials, including the service role key and database password.

Not covered: values were not compared (names only), no deployment was made after the resync, Branching was not enabled, and a Free or Pro source org was not tried (Team org only). The "13 variables" in the connect dialog and the 12 in the Vercel listing differ from the 18 matching names counted here; the extra names were not itemised.

### Teardown

- 14:03:08 Supabase dashboard "Manage connection" > "Delete connection" (dialog text: "Existing environment variables will remain unchanged", shots 31, 32): `DELETE .../connections/{id}` -> 200. Counts read once at 14:03:08: **0 / 0 / 0**, i.e. the synced variables were gone within seconds despite the dialog text (single reading, not repeated; the project was deleted two minutes later).
- 14:05:44 installation icfg_LBiv5LmQHtelvnf6q6Lh0OEd: the Vercel integration page (shots 33-37) has Configure (links to Supabase), Manage Access (project list only) and no remove control; `vercel integration remove supabase --yes` answers "No integration supabase found" and `vercel integration installations` never listed it (it is not a Marketplace installation). Removed with `DELETE /v1/integrations/configuration/{id}?teamId=...` using the CLI's stored token (not printed) -> 204; the follow-up GET returns 404 not_found. Supabase org Integrations page afterwards shows "Install Vercel integration" only (shot 39).
- 14:05:51 `vercel project rm lab-pl-ot05 --confirm-name lab-pl-ot05`: deleted; `vercel project ls` empty. Supabase project qywdxdxnimfzkjlkbjxl: `DELETE /v1/projects/{ref}` -> 200.
- 14:06:04 `tools/vercel-env/teardown-check.sh --prefix lab-pl --ref qywdxdxnimfzkjlkbjxl --no-installations`, exit 0:

```
ok      vercel projects: none named lab-pl*
ok      vercel installations: none named lab-pl*
ok      supabase projects (by name): none named lab-pl*
ok      supabase project qywdxdxnimfzkjlkbjxl: HTTP 404
teardown clean
```

Caveat on the check: `vercel installations: none` reads the Marketplace list, which never contained this external installation; its removal is shown by the 404 above. The PrivateLink connection was deleted at 13:57:21 (shot 07) before the project was deleted. Total run 13:55 to 14:06.
