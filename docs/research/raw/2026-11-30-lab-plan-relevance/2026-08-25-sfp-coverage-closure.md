# Relevance review: 2026-08-25-sfp-coverage-closure

- Plan: `docs/plans/2026-08-25-sfp-coverage-closure.md` (832 lines)
- Reviewed: 2026-11-30, read-only (git history, RUNLOGs, sibling repos, `vkctl match/show/ls`; no live APIs, no experiments, no test runs)
- Open checkboxes: 57 (`grep -c '^\s*- \[ \]'` = 57)
- Verdict counts: SHIPPED 41, SUPERSEDED 4, OBSOLETE 3, STILL OPEN 9, UNSURE 0 (sum 57)
- Recommendation: KEEP, rewrite the status line, and re-scope the one carrying card. Do not close: nine boxes are real remaining work, and the status line's stated reason for the Task 16 block is not supported by the evidence (see below).
- Status-line verdict: PARTLY TRUE, STALE in four places.

Repos referenced: this repo (lab), `<lexicanum>` (public docs site) and `<erfibase>` (private sibling repo). Commit ids are current ids on main in each.

## Status-line check

The line reads: Tasks 1-15 DONE 2026-08-25 per the ledger; Task 16 (M5, M6) blocked on entitlement enablement; Task 17 (U1-U6) track-only; both carried by a board card; checkboxes never ticked.

True today:
- Tasks 1-15 ran 2026-08-25: lab 1d2239d, lexicanum a77dd3a, erfibase 9619dde.
- Task 16 and Task 17 are not done.
- An open card carries both: work-supabase-lab#3 (To-Do, p2), title "SFP coverage: re-run restore points and OAuth bridge once enabled (plan Task 16); file upstream doc reports U1-U6 (Task 17)".
- The checkboxes were never ticked. Card work-supabase-lab#70 (done) chose banners over ticks.

Stale or unsupported:
1. "Blocked on entitlement enablement" (M5, restore points). No evidence names entitlement as the gate. The restore-family routes answer the same `400 {"message":"This endpoint is unavailable at the moment"}` on every org class tried: platform plan 2026-08-24 (S03), Pro and Team 2026-09-03 (`experiments/sfp-platforms/RUNLOG.md` section "2026-09-03"), Team 2026-10-20 (restore-paths RP04), three Pro projects 2026-10-23 (RP08h/RP09h, `experiments/restore-paths/RUNLOG.md` lines 959-967), Pro 2026-11-12 (platform-facts F08d, `experiments/platform-facts/RUNLOG.md:257`). The entitlements list carries no restore-point key (sfp-platforms RUNLOG, 2026-09-03 section). No Enterprise org has been available. Honest wording: "unavailable on every org class tested; entitlement hypothesis untested".
2. "Blocked on entitlement enablement" (M6, OAuth BYO bridge). The 404s came from probes that never hit a real route. S05 (`experiments/sfp-platforms/tests/s05-project-claim.ts:86,93`) POSTs `/projects/{ref}/claim` and `/projects/{ref}/transfer`, which are not documented routes. byo-oauth O02a (`experiments/byo-oauth/RUNLOG.md:57`) POSTs `/v1/oauth/authorize/project-claim`; `<lexicanum>` guides/supabase-platform-management-api.mdx:63 and reference/supabase-multi-tenant-placement.mdx:456 give that route as GET, and the "Cannot POST" body only says no POST route exists. The real transfer pair is `POST /v1/projects/{ref}/claim-token` then `POST /v1/organizations/{slug}/project-claim/{token}` (`<lexicanum>` guides/supabase-org-consolidation.mdx:44-45); `claim-token` is in the published v1 spec (`experiments/scoped-pats/RUNLOG.md:43`) and returned a token on a free-plan org in s2z-wake (`experiments/s2z-wake/RUNLOG.md:264-265`; route in `experiments/s2z-wake/lib/write-ops.ts:51`). So "BYO bridge 404 / not enabled" (also repeated in root `README.md:89-90` and `experiments/sfp-platforms/README.md:56`) is a probe-route artifact, not a measured gate. The unfinished work is a re-probe against the real routes plus the consent drill (OAuth app registration is dashboard-only), not a wait for enablement.
3. "L1-L5 DONE" in the ledger. Lexicanum a77dd3a landed 2026-08-25, but 43bd319 (2026-10-04) and 232fa09 (2026-11-13, "Platform-plan readings are no longer part of the multi-tenant placement, shared tenancy, Management API ... pages") replaced that prose with wording restated from the public Supabase for Platforms guide. The pins still exist (moved to `<lexicanum>` tests/lib/pins.ts) but their strings changed. Ledger rows L1-L3 describe text that no longer exists.
4. H3 "DONE (control-arm artifacts + status diffs committed)". They are not in the repo: `git ls-tree -r 1d2239d` and HEAD contain no `experiments/sfp-platforms/out/` or `evidence/` path, and no reachable commit ever added one (`git log --all --name-only` finds none). `experiments/sfp-platforms/RUNLOG.md` (A/B section, "Control-arm artifact + status diff: `out/2026-08-25/ab-control-run.json` + `out/2026-08-25/AB-DIFF.tsv`") and AGENTS.md (sfp-platforms key facts: "artifacts: `out/2026-08-25/` (redacted and made trackable on 2026-09-02 ...)") cite paths that do not exist. The raw files exist only locally under gitignored `experiments/sfp-platforms/evidence/20260825-173232/`.

Also noted: the status banner is dated "stocktake 2026-10-13", before the 2026-11-13 lexicanum restatement and the 2026-11-12 restore-gate re-measurement.

## Table

Verdict key: SHIPPED, SUPERSEDED, OBSOLETE, STILL OPEN. "Process step" means a run-the-gate or red/green ritual with no artifact of its own; it is counted SHIPPED because its green commit landed, and I did not re-run any test suite.

| line | task (short) | verdict | evidence |
|---|---|---|---|
| 68 | T1 S1 add PLATFORM_MGMT constant | SHIPPED | lexicanum a77dd3a; `tests/lib/pins.ts:29` (pins moved out of tests/pins.test.ts later) |
| 76 | T1 S2 new PLATFORM_MGMT pin entry | SHIPPED | a77dd3a; entry at `tests/lib/pins.ts:352-361`. mustContain string later changed to "select customers have access" (43bd319/232fa09); the forbidden "Scale-to-zero pricing is Nano-only and gated" is still pinned |
| 92 | T1 S3 extend CONSOLIDATION pin | SHIPPED | `tests/lib/pins.ts:363-382`; mustNotContain still forbids "we could not test it on this account" and "That is untested here and is"; mustContain now "the template is accepted (`201`)" |
| 105 | T1 S4 extend SHARED pin | SHIPPED | `tests/lib/pins.ts` SHARED entry (about L393-411) still forbids "a project on a paid plan cannot be paused"; mustContain now "only on Nano instances and only to select" |
| 109 | T1 S5 extend MULTITENANT pin ("six dates") | SHIPPED | `tests/lib/pins.ts:502` "six dates", `:506` forbids "They span five dates" |
| 113 | T1 S6 run pins, expect red | SHIPPED | process step (TDD red); subsumed by the green commit a77dd3a, no artifact |
| 123 | T2 S1 replace stale scale-to-zero paragraph in platform-management-api | SUPERSEDED | a77dd3a wrote it; 43bd319 (2026-10-04) rewrote `guides/supabase-platform-management-api.mdx:173-178` to the public-guide wording ("applies to Nano instances only ... only select customers have access.[^sfp]"); 232fa09 (2026-11-13) retired platform-plan readings from the public pages. The pre-correction framing is still gone |
| 149 | T2 S2 fix `[^sfp]` footnote clause | SUPERSEDED | footnote at `guides/supabase-platform-management-api.mdx:546` is now a plain citation of the guide "(read 2026-11-13 ...)"; the platform-plan clause the plan asked for was dropped by 232fa09 |
| 153 | T2 S3 run pins | SHIPPED | process step; PLATFORM_MGMT pins exist (`tests/lib/pins.ts:352`, `:1692`) |
| 163 | T3 S1 fix `secret_jwt_template` sentence in org-consolidation | SHIPPED | a77dd3a; `guides/supabase-org-consolidation.mdx:324-330` states the template is accepted (`201`) and the claims reach the exchanged token (measured 2026-08-25, Pro org); that is the post-M1 text, not the plan's "unverified" draft |
| 183 | T3 S2 fix scale-to-zero paragraph in org-consolidation | SUPERSEDED | `guides/supabase-org-consolidation.mdx:371-377` now cites the public guide ("only select customers have access ... On Pro and Team orgs there is no idle discount"); 232fa09 removed the platform-plan reading |
| 209 | T3 S3 run pins | SHIPPED | process step; CONSOLIDATION pins at `tests/lib/pins.ts:363` |
| 219 | T4 S1 qualify shared-tenancy lede | SHIPPED | `guides/supabase-shared-tenancy.mdx:18-22`: "on Pro and Team plans a project cannot be paused. Supabase for Platforms offers scale-to-zero pricing, but only on Nano instances and only to select customers"; unqualified form pinned out. Exact plan wording ("platform plan, measured") replaced in 232fa09, finding L3 still closed |
| 244 | T4 S2 check Aside for repeated claim | SHIPPED | only scoped instances remain (`guides/supabase-shared-tenancy.mdx:3`, `:20`) |
| 248 | T4 S3 run pins | SHIPPED | process step; SHARED pins in `tests/lib/pins.ts` |
| 258 | T5 S1 provenance paragraph "six dates" | SHIPPED | `reference/supabase-multi-tenant-placement.mdx:615` "They span six dates rather than one"; pinned at `tests/lib/pins.ts:502` |
| 277 | T5 S2 annotate superseded docs-only SfP row | SUPERSEDED | the "SfP is gated, Nano-only scale-to-zero" row and the two platform-plan measured rows were replaced by one row at `reference/supabase-multi-tenant-placement.mdx:602` (guide read 2026-11-13) in 232fa09 |
| 285 | T5 S3 run full pins suite | SHIPPED | process step |
| 292 | T6 S1 full test + build gate | SHIPPED | process step; a77dd3a landed through the repo gate |
| 297 | T6 S2 lexicanum commit | SHIPPED | lexicanum a77dd3a "docs: carry the platform-plan corrections into every doc's prose" (2026-08-25), 5 files |
| 321 | T7 S1 verify authoritative counts | SHIPPED | re-read today from `claims.json`: hand-rolled 51, org-topology 65 |
| 330 | T7 S2 fix three hand-rolled counts | SHIPPED | erfibase 9619dde; `README.md:26`, `notes/supabase-tenancy-and-trust.md:138`, `labs/supabase-hand-rolled-sfp/README.md:4` all read 51 |
| 336 | T7 S3 fix org-topology headline | SHIPPED | erfibase 9619dde; `labs/supabase-org-topology/PLAN.md:7` "51/65", `RESULTS.md:4` "65 claims: 51 empirically proven" |
| 340 | T7 S4 verify no stale counts, commit | SHIPPED | erfibase 9619dde; rg for "34 claims", "43 claims", "60 claims" over README, notes and the two labs finds none |
| 357 | T8 S1 write sfp-platforms RUNLOG | SHIPPED | `experiments/sfp-platforms/RUNLOG.md` added in 1d2239d; richer than the plan template, plus the 2026-08-25 and 2026-09-03 entries |
| 405 | T8 S2 commit RUNLOG | SHIPPED | 1d2239d |
| 417 | T9 S1 root README link | SHIPPED | `README.md:86` `sfp-platforms` entry |
| 427 | T9 S2 commit | SHIPPED | 1d2239d |
| 439 | T10 S1 write A/B runner | SHIPPED | `experiments/sfp-platforms/run-ab.sh`; header documents per-arm tokens and base-URL/host overrides (the plan's "per-arm tokens + control-plane overrides") |
| 479 | T10 S2 chmod, syntax check, commit | SHIPPED | `git ls-files -s` mode 100755; 1d2239d |
| 498 | T11 S1 S14c data-plane exchange probe | SHIPPED | 1d2239d; `experiments/sfp-platforms/tests/s14-secret-jwt-template.ts` (`jwt_probe`, `?reveal=true`, `data_plane_status`, `role_bound`) |
| 595 | T11 S2 update `.pi/probe-sfp-platforms.sh` REQ line | OBSOLETE | `.pi/probe-*.sh` is gitignored local tooling (`experiments/rate-limits/RUNLOG.md:12`); no `.pi/` in this checkout and the file was never in any commit. Committed run path is `pvlab --experiment sfp-platforms --only` via `run-ab.sh`. I cannot see the local edit; it has no tracked value |
| 609 | T11 S3 typecheck | SHIPPED | process step; `run-ab.sh` builds the harness before each run and the S14 run recorded below happened |
| 614 | T11 S4 run S14 live | SHIPPED | `experiments/sfp-platforms/RUNLOG.md` "2026-08-25 - platform arm": `data_plane_status: 200`, `role_bound: 1`, `tenant_claim_present: 1`; Pro arm same |
| 623 | T11 S5 record and commit | SHIPPED | 1d2239d; `experiments/sfp-platforms/README.md` secret_jwt_template row; AGENTS.md sfp-platforms key facts. The "copy artifact into evidence/" part is local-only (evidence/ is gitignored) |
| 634 | T12 S1 run S08 live | SHIPPED | RUNLOG "2026-08-25 - platform arm": "S08: grow CONFIRMED LANDED - 201 async accept, size after poll = 8GB" |
| 640 | T12 S2 record final size | SHIPPED | README disk row ("grow to 8GB confirmed landed ... size after poll = 8GB, 2026-08-25"); AGENTS.md key facts; 1d2239d |
| 652 | T13 S1 run both arms | SHIPPED | RUNLOG "2026-08-25 - full A/B battery (platform arm vs Pro control arm)"; local `evidence/20260825-173232/AB-DIFF.tsv` and `control/run-2026-08-25T09-46-06-979Z.{json,md}` |
| 661 | T13 S2 commit artifacts and AB-DIFF | STILL OPEN | no sfp-platforms artifact or diff is in any commit (see status-line item 4); RUNLOG and AGENTS.md cite non-existent `out/2026-08-25/` paths. Either publish redacted copies from the local files via the harness publish-evidence path or fix the two citations. `vkctl match --open` "sfp-platforms RUNLOG dangling out/2026-08-25 artifacts": no card at 0.60 or above (best: work-supabase-lab#305 at 0.67, unrelated). Covered by no card |
| 670 | T13 S3 reconcile README with the fresh run | SHIPPED | README carries the A/B deltas: replica chain closed on Pro (`pitr_7` then 204), JIT invite 200 vs 500, backup schedule 402 on both; RUNLOG states every platform reading matched 2026-08-24 |
| 680 | T14 S1 verify documented replica prerequisites | SHIPPED | RUNLOG "2026-08-25 - control arm" S07 entry and README read-replicas row record compute floor then physical backup |
| 684 | T14 S2 S07 hypothesis ladder (S07d, S07e) | SHIPPED | `experiments/sfp-platforms/tests/s07-read-replicas.ts:17-19` and `:131` onward; 1d2239d |
| 748 | T14 S3 update `.pi/probe-sfp-platforms.sh` S07 REQ line | OBSOLETE | same reason as line 595: gitignored local script, never committed, absent here |
| 756 | T14 S4 build, run live, record, commit | SHIPPED | RUNLOG control and platform arm S07 entries (gate named in the 400 body; `pitr_7` then 204 on Pro; platform PITR entitlement refusal); README row; 1d2239d |
| 774 | T15 S1 provision key-rotation | SHIPPED | `experiments/key-rotation/RUNLOG.md:101-141` "First live run (2026-08-25)"; two throwaway projects |
| 783 | T15 S2 run R01-R03 | SHIPPED | same section; artifacts committed at `experiments/key-rotation/out/2026-08-25/run-2026-08-25T09-28-47-193Z.{json,md,facts.md}` |
| 791 | T15 S3 always destroy, no leaks | SHIPPED | `RUNLOG.md:3` banner "RAN LIVE 2026-08-25 ... destroyed"; `experiments/key-rotation/terraform.tfstate` holds 0 resources; `tfplan-destroy` present |
| 799 | T15 S4 record and close parked item | SHIPPED | RUNLOG section above; erfibase `labs/supabase-hand-rolled-sfp/CLOSURE-PLAN.md:145` "RAN LIVE 2026-08-25" (9619dde) |
| 807 | T16 S1 re-run S03 once restore points enabled | STILL OPEN | no org class has ever let the route through (list in status-line item 1); card work-supabase-lab#3 names it ("re-run restore points and OAuth bridge once enabled (plan Task 16)"); `vkctl match --open "re-run restore points and undo once enabled"` scores 1.00 on #3. Also carries the Enterprise restore-point/undo half of #191 per #3's description |
| 808 | T16 S2 re-run S01c/d and S05 | STILL OPEN | S01c/d share the restore-point gate (as 807). S05 needs rewriting, not waiting: re-probe the real routes (`claim-token`, `project-claim/{token}`, `GET /v1/oauth/authorize/project-claim`), see status-line item 2. Card #3 covers it by name only, with the wrong "once enabled" premise; `vkctl match --open "OAuth BYO-backend bridge project-claim route S05 re-run"`: no card at 0.60 or above; "re-run OAuth BYO bridge S05": #3 and #182 (byo-oauth consent drill) at 0.60 |
| 809 | T16 S3 update README, RUNLOG, lexicanum rows once re-run | STILL OPEN | contingent on 807/808. The lexicanum half is moot (232fa09 removed the platform-plan rows recording 400/404). Remaining: `experiments/sfp-platforms/README.md` (restore points 400, OAuth 404 rows), root `README.md:89-90`, RUNLOG. Covered by #3 (no separate card; `vkctl match --open "update README RUNLOG and lexicanum placement-doc rows that record the restore point 400 and OAuth 404"`: no card at 0.60 or above) |
| 817 | U1 Nano vs Pico naming, file upstream | STILL OPEN | draft exists in erfibase `notes/upstream-doc-reports-2026-08-25.md` (9619dde); card #3 comments (2026-10-12, 2026-11-16) record that filing is not recorded. Whether the two upstream pages still disagree was not re-checked (no live reads). `vkctl match --open "U1 Nano vs Pico naming upstream doc report"`: none at 0.60 or above; covered as a group by #3 ("file upstream doc reports U1-U6", 1.00) |
| 818 | U2 "paid projects cannot be paused" mis-scoped | STILL OPEN | draft in the same note (U2); platform-plan pause evidence is lab-side only (`experiments/sfp-platforms/README.md`, S06), the public lexicanum pages were restated to Pro/Team scope; `reference/supabase-multi-tenant-placement.mdx:587` still carries the docs-only row. No filing recorded. Match: none individually, covered by #3 as a group |
| 819 | U3 clone doc extensions contradiction and clone pg_cron | STILL OPEN | draft (U3); evidence base is stronger since: card work-supabase-lab#282 (open) already includes "pg_cron jobs firing on the clone" as a measurement item, but that is lab work, not the upstream filing. No filing recorded. Match: #282 at 0.63 for the measurement half, #3 for the filing |
| 820 | U4 signing-keys doc "revocation is automatic" | STILL OPEN | draft (U4); the claim is also pinned in public docs (`<lexicanum>` reference/supabase-auth-end-to-end.mdx:551 "true at the issuer; a third-party consumer honoured a revoked ke..."). No filing recorded. Related open lab card: work-supabase-lab#266 (TPA09, what decides whether PostgREST takes the new key after re-register). Match: none individually, #3 as a group |
| 821 | U5 migrations endpoint "contact us" gating | OBSOLETE | `<lexicanum>` reference/supabase-multi-tenant-placement.mdx:602 records a read of the guide on 2026-11-13: only three steps carry "Only select customers have access" (Nano compute, restore point, revert) and the migrations step has no such note; `POST /database/migrations` answered 200 on a Pro org. The framing the report would correct is not in the guide as read. Caveat: that read is recorded in a committed doc, not re-fetched by me; confirm with one fetch before dropping the draft |
| 822 | U6 region-migration and backup docs silent on pgsodium root key | STILL OPEN | draft (U6); the lexicanum half is done (`guides/supabase-region-migration-e2e.mdx:510-531`, `/pgsodium` retrieval; plan's own note), only the upstream report remains. No filing recorded. Related: card work-supabase-lab#310 (In Review) is about the region-migration rehearsal write-up, not this filing. Match: #3 as a group |

## STILL OPEN and card coverage

| item | boxes | card coverage |
|---|---|---|
| Restore points and undo (S03, S01c/d) | 807, 808 (part) | work-supabase-lab#3 (To-Do), by name; score 1.00 on the task text |
| OAuth BYO bridge (S05) | 808 (part), 809 | work-supabase-lab#3 by name only; premise needs rewriting (probe routes were wrong, not entitlement); the consent-drill half overlaps work-supabase-lab#182 (0.60) |
| README/RUNLOG rows after re-run | 809 | #3 (no separate card, no match at 0.60 or above) |
| Upstream filings U1, U2, U3, U4, U6 | 817, 818, 819, 820, 822 | #3 as a group ("file upstream doc reports U1-U6", 1.00); no per-item card (no match at 0.60 or above for U1, U2, U4) |
| Dangling `out/2026-08-25/` artifact citations | 661 | none (best match 0.67, unrelated) |

## Notes outside the checkbox set

- The ledger's own M4 line and `experiments/key-rotation/RUNLOG.md:125-137` say G31's exact scenario (spoke honours a revoked key it has cached) was not reproduced and needs a dedicated run. `vkctl match --open "key-rotation R03 original scenario spoke honours revoked key cached"`: no card at 0.60 or above. Nearest open card is #266 (TPA09), which asks a different question.
- Card #3's wording ("once enabled") should change to match items 1 and 2 above; the Enterprise half it absorbed from #191 stays valid.
- Suggested status line: "Tasks 1-15 done 2026-08-25 (lab 1d2239d, lexicanum a77dd3a, erfibase 9619dde); lexicanum prose later restated from public docs (43bd319, 232fa09). Open: Task 16 (restore routes 400 'unavailable' on every org class tried through 2026-11-12, no Enterprise org; S05 must be re-probed against the real claim routes), Task 17 (U1-U4, U6 drafted, not filed; U5 obsolete), and the sfp-platforms A/B artifacts the RUNLOG cites but the repo never held. Carried by work-supabase-lab#3."
