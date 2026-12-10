# RUNLOG - dr-reverify

Re-verification of host / AZ / region recovery, HA and capacity facts for a
paid-plan project in AWS us-west-2, board card work-supabase-lab#388. Generic
questions only (nothing customer-specific). Run unattended, 2026-12-10, from a
laptop (Singapore), Management API through `sx SUPABASE_ACCESS_TOKEN`. Raw
outputs: `evidence/` (git-ignored). Helper: `api.sh`.

Questions: A recovery (host / AZ / region), where backups live, restore into
another region and how long; B automatic failover / HA add-on / Multigres
state; C reserved or priority capacity.

## Prior-art ledger (searching-prior-art sweep)

| source | what it holds | status |
|---|---|---|
| AGENTS.md restore-paths (RP01-RP10) | restore-to-new-project not run: no clone path in OpenAPI, Dashboard clone route 401s a PAT (RP01d); `backups/restore` and `restore-point` "unavailable" on Pro and Team; PITR timings on Small | re-check |
| AGENTS.md pitr-after-restore PAR01 | three restores on one project, gap target resolves along the post-restore timeline (inference) | cited, not re-run |
| AGENTS.md region-move (2026-11-23) | logical dump/restore Singapore -> Tokyo, 1 GB 66 s / 67.8 s (file path), streamed 51.7 s; Nano not creatable on paid | cited |
| AGENTS.md multigres (2026-10-10) | local all-in-one image, 17 failovers, 0 lost acked writes, "invite-only private alpha" | re-check upstream + docs |
| AGENTS.md replica-parity RPA04 | no promote route in OpenAPI (work-supabase-lab#372) | re-read spec |
| lexicanum supabase-dr-tiers.mdx (RP01-RP07, PAR01, line ~569 restore-to-new lands in source region, W05, W06) | published synthesis | re-check below |

## 2026-12-10 11:03 UTC - platform reads (no cost)

See sections below as they are filled in.

## 2026-12-10 11:00-11:15 UTC - docs reads (docs.erfi.io mirror, source supabase / supabase-api / supabase-blog / supabase-changelog)

Page dates are not shown in the mirror; the GitHub history of the clone
mutation shows the last change 2026-11-26 (cache invalidation, no API change).

- Backups (`supabase/guides/platform/backups.md`, https://supabase.com/docs/guides/platform/backups): daily backups
  Pro 7 d, Team 14 d, Enterprise up to 30 d; PITR add-on on Pro, Team,
  Enterprise "on all compute sizes"; "if you enable PITR we will no longer
  take Daily Backups"; WAL archived every 2 minutes by default, "worst case
  RPO of two minutes"; restore: "project is inaccessible during this process
  ... downtime depends on the size of the database"; deleting a project
  removes "any backups stored in S3". PITR price 7 d $0.137/h (~$100/mo), 14 d
  $0.274/h, 28 d $0.55/h. No RTO figure, no cross-region statement for backups.
- Restore to a new project (`.../clone-project.md`, "Beta Version"): "The
  data will remain in the same region as the source project to ensure
  compliance with data residency requirements"; paid plan + physical backups;
  a restored project cannot be a clone source; time "varies largely on the
  volume of data". Studio's clone mutation
  (`apps/studio/data/projects/clone-mutation.ts`, read via gh) posts
  `/platform/database/{ref}/clone` with body keys `cloneBackupId`,
  `newProjectName`, `newDbPass`, `recoveryTimeTarget` only: no region field.
- Regions (`.../regions.md`): "Once you select a region for your project, you
  cannot change it ... migrate to a new project". General regions deploy "based
  on current infrastructure capacity". Available-regions API returns a
  `status: capacity|other` field per region (all null for the Team org today,
  evidence/avail-regions-*.json).
- Read replicas (`.../read-replicas.md`): asynchronous, read-only, "Redundancy";
  no promotion / failover wording on the page (rg for failover/promot: none).
  Create-replica body accepts regions us-east-1/us-east-2/us-west-1/us-west-2/
  ap-east-1 (docs mirror of the v1 spec, truncated enum).
- SLA (https://supabase.com/sla, read through WebFetch's summariser, no page
  date shown): 99.9% monthly per product, Enterprise plan customers; alpha and
  beta excluded; credits 10/15/20/30%, capped at 20% of 12-month fees; for
  region-scoped services the breach threshold is "more than 1% of projects in
  a single region". No RTO/RPO, no mention of availability zones. `going-into-prod.md`:
  "disks that offer 99.8-99.9% durability by default"; lower RPO -> PITR.
- Project transfer docs (`project-transfer/requirements.md` l.89,
  `troubleshooting.md` l.45-46): the transfer is refused when the target org has
  no "high availability access or capacity" or has hit its max number of HA
  projects. This is the platform's own wording that HA is an org entitlement
  with a per-org project cap.
- Multigres on Supabase (`supabase/guides/database/multigres.md`; blog
  `2026-10-29-multigres-private-alpha.md`; changelog June/July 2026 developer
  updates): "Private Alpha", request-access form, "free during the Alpha for
  organizations on a paid plan, for up to two projects"; "isn't covered by the
  uptime SLA, and Supabase isn't targeting production or mission-critical
  workloads"; three Postgres nodes across availability zones in one region,
  automatic failover "within seconds", acknowledged writes survive; chosen at
  project creation (toggle "High availability"), no managed path back; no
  Realtime, no PITR (daily backups only), fixed compute/disk/replica count,
  not with OrioleDB; the blog says projects can only be created in East US
  (N. Virginia) in the alpha; the Dashboard option appears only after an org
  is invited. `pipelines-faq.md`: Pipelines unavailable for HA projects.
  Series F post (2026-06-04): alpha "not yet production-ready. We'll get there in a few months".
- Capacity: nothing documented on reserved or priority compute. Closest hits:
  regions page ("based on current infrastructure capacity"), the
  `available-regions` response's `status: capacity|other`, HA "access or
  capacity" in transfer docs, `your-monthly-invoice.md` (fixed fees include
  HIPAA and priority *support*, not capacity), Supabase Compute private alpha
  (us-west-2 only; a separate product).

## 2026-12-10 11:03-11:15 UTC - platform reads

- Orgs under the PAT: 4 (Pro, Team, 2 Free), `GET /organizations/{slug}/entitlements` 64 rows each (evidence/entitlements-*.json).
- `instances.high_availability`: `hasAccess` false, `config {enabled:false, value:1000, unit:"projects"}` on Team, Pro and both Free orgs, identical. The key is in the API doc's feature-key enum.
- Team: `backup.retention_days` 14, `backup.restore_to_new_project` true, `project_cloning` true, `backup.schedule` false (Enterprise), `pitr.available_variants` pitr_7/14/28, `instances.read_replicas` true, `security.private_link` true (false on Pro), `project_pausing` false, `project_restore_after_expiry` true. Pro: same except retention 7, private_link false. Free: restore/clone/PITR/replicas all false.
- No entitlement key mentions capacity, reservation, priority, failover, RTO or cross-region restore.
- Live OpenAPI v1 (116 paths, was 115 on 2026-10-28) and v2 (65 paths, was 36): v2 now carries `GET /v2/projects/{ref}/database/clone/cloneable-backups` and `GET .../database/clone/status` (new since the lexicanum read; read-only, no POST to start a clone). Called live with the PAT on a fresh Team project: cloneable-backups 200 listing its one physical backup (id, project_ref, status COMPLETED); status 200 `{"data":[]}`; the status schema carries target ref and name, no region. `POST /platform/database/{ref}/clone` and `GET` of it: 401 `Unsupported access token` (unchanged from RP01d). No restore body (`restore`, `restore-pitr`, `restore-point`, `undo`, project `restore`) has a region field; create-project body has `high_availability` ("[Experimental]"), `region_selection`, no source/backup field (evidence/probes.log, openapi-v1.json, openapi-v2.json).
- `POST /v1/projects` with `high_availability:true` was NOT run: the harness's auto-mode classifier denied the probe (an unrequested create, also aimed at the Pro org). Left as a gap for the owner.
- Created projects are handed back already provisioned: `created_at` 18 min (src) and 13 min (tgt) before the POST, `ACTIVE_HEALTHY` in the 201 (3.1 s and 3.4 s), as RM01 saw.
- Another project already exists in the Team org (`lab-vnp-*`, us-west-2, today); not touched.

## 2026-12-10 11:03-11:28 UTC - tests (Team org, Micro, us-west-2 source, us-east-1 target; vantage Singapore, colo SIN; RTT to poolers 230 ms us-west-2, 307 ms us-east-1)

Source `dr-rv-*`: created 11:04:44 (201, 3.1 s, ACTIVE_HEALTHY in the response; `created_at` 18 min earlier), seeded 300,000 rows (`dr_big`, 2 indexes) + view + function, db size 293,689,011 B (294 MB), one auth user, one bucket + object, one vault secret.

- Restore to a new project via API: not possible with a PAT. `POST/GET /platform/database/{ref}/clone` 401 `Unsupported access token`; Studio's body has no region field; v2 has read-only `database/clone/cloneable-backups` (200, listed the one physical backup) and `database/clone/status` (200 `{"data":[]}`). Docs: same region only. Cross-region restore-to-new-project: not offered, and not attempted.
- In-place routes, Team org, PITR off: `backups/restore {id}` 400 "This endpoint is unavailable at the moment" (2 attempts, 11:22), `restore-point` same 400, `backups/schedule` 402 `entitlement_required` `backup.schedule` ("requires the Enterprise organization plan"), `GET /projects/{ref}/restore` 400 "not in a paused state". Same as RP04/RP09h. A fresh project lists 1 COMPLETED physical backup (before the create call).
- PITR add-on: PATCH `billing/addons` pitr_7 200 in 0.19 s; first read after it `pitr_enabled:true`, `backups:[]`, window 10:49:27 to 11:14:26 (latest bound stale on an idle project); listed price `$100/month` fixed (docs: $0.137/h). Enabled 11:24:12, disabled 11:28 (add-ons read back: `["ci_micro"]` only).
- PITR in-place restore (`pitr-test.ts`, evidence/pitr-test.jsonl, n=1, ~3.5 s sampling): marker M1 then archiver bound passed it after 87 s; M2 written after; `restore-pitr` to M1+1 s: 201 in 2.2 s. Status ACTIVE_HEALTHY at the first sample, RESTORING from 7.4 s; pooler SQL and service_role Data API read both failed from 20.2 s to 38.3 s (503 PGRST002-style, `database system is not accepting connections`), status back to ACTIVE_HEALTHY at 73.6 s (35 s after SQL). Postmaster restarted 11:27:16. Result: M1 kept, M2 gone, 300,000 rows, checksum equal, auth user / storage object / vault secret all kept. Consistent with RP02/RP07 (30 s at 10 MB, 81 s at 574 MB Small).
- Cross-region logical copy us-west-2 -> us-east-1 (`pg_dump -Fc --schema=public`, pg 17.12 client, session poolers; the 294 MB db is 8.4 MB on disk because the payload repeats md5): dump 42.7 s then 32.5 s (n=2, wire ~283 MB, ~8.7 MB/s); restore run 1 died after 535 s (`could not receive data from server: Operation timed out`, laptop DNS/network blip 11:14-11:18, void); restore run 2 (`-j4 --clean --if-exists`, one big table so -j did nothing) 332.8 s. Upload ran ~0.85 MB/s on a link that does 41 MB/s to a nearby CDN: RTT-bound (307 ms), so the restore figure is a vantage artefact, not a platform rate. Target check: 300,000 rows, checksum equal, 2 indexes, view (500 rows) and function carried; auth users 0, storage objects/buckets 0, vault secrets 0 (public-schema dump does not carry them). Not measured: an in-AWS copy (postgres_fdw from the target) - out of time budget.
- `POST /v1/projects` `high_availability:true`: Pro org denied by the harness classifier (not run). Re-run once on the Team org (owner note), us-west-2, micro: HTTP 400 `{"message":"Invalid region: us-west-2"}`, nothing created (consistent with the alpha's East-US-only statement; the entitlement refusal was not reached, us-east-1 not tried because the note says one run).
- Add-on catalogue (`billing/addons`, Team): custom_domain, compute_instance, pitr (7/14/28), ipv4, auth_mfa_phone, auth_mfa_web_authn, log_drain, etl_pipeline. No HA, capacity or reservation add-on.

## Cleanup (confirmed by reads)

11:28:27 DELETE addon pitr_7 (200; add-ons `["ci_micro"]`), DELETE source 200, DELETE target 200; 11:28:40 Team org lists only two projects that are not this run's (`lab-rtc-*`, `lab-vnp-*`), Pro org its 3 untouched ones; direct GET of both refs 404 "Resource has been removed". The HA probe created nothing. Key files with the project secrets removed from evidence/.

## Changes against the earlier lab / lexicanum results

- New: `instances.high_availability` entitlement (false everywhere, value 1000 projects); Supabase Multigres private alpha (docs + blog 2026-10-29): 3 nodes across AZs, East US (N. Virginia) only, no SLA, no PITR, no Realtime, request-access form. Lexicanum dr-tiers only covers Multigres OSS.
- New: v2 clone read routes (cloneable-backups, status); the start route is still Dashboard-only (401 for a PAT).
- New: Supabase's own post-incident text (2026-02-12, us-east-2, 3 h 42 min): "does not offer automatic cross-region failover for customer Postgres databases".
- Unchanged: backups/restore and restore-point unavailable on Team; clone same-region; PITR restore timings; retention 7/14 (docs: Enterprise up to 30).

## Multigres upstream state (gh, read 2026-12-10 ~11:10 UTC; evidence/multigres-*.{json,tsv,md})

multigres/multigres: Apache-2.0, default branch main, last push 2026-12-10 04:36 UTC, 2,731 stars, 135 open issues; one release only, `v0.1.0` (2026-05-30); README: "currently in the early stages of development". multigres/multigres-operator: tags v0.10.x-v0.11.1 (latest numbered v0.11.1, 2026-06-09) plus a rolling `current` prerelease updated today. Supabase statements: v0.1 alpha open-source-only (2026-06-04, "not yet production-ready ... a few months"); platform private alpha 2026-10-29 (see docs section). No GA statement found in docs, blog or changelog mirror (blog/changelog read through 2026-10-29; nothing newer on Multigres).

## TLS note (parent session, 2026-12-10)

The runs above connected with `rejectUnauthorized: false`. Before commit, `sql.ts` and `pitr-test.ts` were changed to pin the Supabase Root 2021 CA (`supabase-root-2021-ca.cjs`, copied from vercel-network-path); they build but were not re-run against a live project (both projects are deleted). vercel-network-path run 4 found verified and unverified TLS gave the same pooler timings.
