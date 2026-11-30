# Relevance review: 2026-08-19-tenant-cost-ledger.md

Reviewed 2026-11-30 (read-only). Plan: `docs/plans/2026-08-19-tenant-cost-ledger.md` (1886 lines).

- Open checkboxes: 64 (`grep -c '^\s*- \[ \]'`; 0 ticked). Board card work-tenant-ledger#1 says 65, off by one.
- Verdict counts: SHIPPED 7, SUPERSEDED 0, OBSOLETE 57, STILL OPEN 0, UNSURE 0 (sum 64).
- Plan-level recommendation: CLOSE. Treat the plan as archived history, rewrite the Status line (one stale blocker, Task 1 not credited), leave the 57 unbuilt boxes unticked. No new card is needed: the only cards that cover the unbuilt work are Scrapped by the owner's decision.
- Status-line verdict: mostly true, partly stale (details below).

## Basis for the OBSOLETE verdict (read this before relying on it)

OBSOLETE here means "dropped by the owner's recorded decision", not "re-evaluated on the merits today". The evidence is a decision plus blockers, and the blockers were not all permanent:

- Decision: repo erfi/tenant-ledger archived 2026-10-13, card work-tenant-ledger#1 scrapped (comment #990: "Archived 2026-10-13 by decision ... Unarchive with: fjctl repo unarchive erfi/tenant-ledger"). Cards work-supabase-lab#5 (CLI, plan Tasks 1-10) and work-supabase-lab#6 (Gatekeeper templates, Task 11) are also status `scrapped`. All three read from `vkctl show` on 2026-11-30. The Forgejo archive flag itself was not re-checked (no live API); the local clone `~/work/tenant-ledger` has `origin/main` = 2490cc2 only.
- Blocker 1, "no Gatekeeper checkout on the work Mac": still true. `~/cf-stuff` does not exist on this machine and no `policy-templates.ts` or `gatekeeper` directory exists under `$HOME` (fd, depth 6 and 8).
- Blocker 2, "M03-M07 results never written to RUNLOG": no longer true. Commit 691f59c (2026-10-13 10:51, work-supabase-lab#43, done) added `experiments/usage-metering/RUNLOG.md` section "2026-08-18 - M03 to M07, written up from the run artifacts". It lands 2h22m after the banner commit 1d2fe26 (08:29), so the banner was right when written. M03 still has no artifact (the RUNLOG says so).
- Scope context: `docs/plans/2026-10-02-bu-attribution.md` ("Scope boundary") says "No gateway, ledger service or poller is built here; the usage-metering modules (M03-M07) already cover the estimator and reconciliation mechanics." Supporting context, not the primary evidence.
- If the owner meant "blocked" rather than "dropped", the 57 rows below become STILL OPEN with no open card (`vkctl match --open` found none). Revival path: `fjctl repo unarchive erfi/tenant-ledger`, move work-tenant-ledger#1 out of scrapped, and clear blocker 1 first (Task 11 and Task 12 steps 1-3 need the Gatekeeper checkout).

## Status-line check (plan lines 3-9)

| Claim in the banner | Today (2026-11-30) |
|---|---|
| "ARCHIVED, not built" | True for the service. Task 1 (scaffold, 7 boxes) is built. |
| "never got past its scaffold (one commit, 2490cc2)" | True. `git -C ~/work/tenant-ledger log --all` shows one commit; `src/index.ts` is `export {};`. |
| "archived on Forgejo on 2026-10-13" | Card comment #990 says so; flag not re-verified live. |
| "its board cards were closed and folded into one" | Imprecise. work-tenant-ledger#1, work-supabase-lab#5 and #6 are all `scrapped`; #5 and #6 are `related` links, not folded. |
| "no Gatekeeper checkout on the work Mac" | Still true. |
| "M03-M07 results ... were never written to RUNLOG" | STALE. Written in 691f59c. |
| Not stated | Task 1 shipped (2490cc2); the plan's 64 count. |

Suggested rewrite, following the convention of `docs/plans/2026-10-13-lab-backlog-waves.md` (never tick boxes after the fact; name the commits): "Status (2026-11-30): ARCHIVED, scrapped by decision. Task 1 shipped as 2490cc2 in erfi/tenant-ledger (scaffold only); Tasks 2-12 unbuilt, boxes left unticked. Cards work-tenant-ledger#1, work-supabase-lab#5 and #6 are scrapped. Remaining blocker: no Gatekeeper checkout on the work Mac. The M03-M07 results are in experiments/usage-metering/RUNLOG.md (691f59c)." Keep the word `Status` as the banner prefix: the case-sensitive check in the backlog-waves plan (Task 16 step 2) relies on it.

## Evidence keys used in the table

- [S] scaffold commit `2490cc2` (2026-08-19 14:38) in `~/work/tenant-ledger`: files `.env.example .gitignore biome.json bun.lock package.json src/index.ts tsconfig.json`, 86 insertions, nothing else on any branch.
- [D] scrap decision: work-tenant-ledger#1 / work-supabase-lab#5 / work-supabase-lab#6 all `scrapped`; banner in 1d2fe26.
- [N] no module: the tree at `origin/main` of `~/work/tenant-ledger` has no `schema/`, `test/`, `scripts/` and `src/` holds only `index.ts`.
- [P-Mxx] a lab prototype of the same mechanics exists, so the checkbox is not shipped but the idea is already proven: `experiments/usage-metering/tests/m03-attribution-estimator.ts` (collect, report), `m05-control-plane-store.ts` (store), `m06-idempotent-rollup.ts` (events, rollup schema), `m07-invoice-reconciliation.ts` (invoice parse). Landed in fcf7986 ("M03-M07 green"), results in RUNLOG via 691f59c. A prototype is not a SHIPPED verdict because the plan's boxes name files in the separate repo.

## Table

| line | task (short) | verdict | evidence |
|---|---|---|---|
| 102 | T1 S1 create skeleton, git init | SHIPPED | [S]: repo exists with one commit. Empty `test/ schema/ scripts/` dirs are untracked, so only `src/` is visible in the clone. |
| 109 | T1 S2 write package.json | SHIPPED | [S]: `package.json` is byte-identical to the plan block (name, scripts, devDependencies). |
| 131 | T1 S3 write tsconfig.json | SHIPPED | [S]: `tsconfig.json` matches the plan block. |
| 148 | T1 S4 write biome.json | SHIPPED | [S]: `biome.json` matches the plan block. |
| 157 | T1 S5 .gitignore and .env.example | SHIPPED | [S]: `.gitignore` identical; `.env.example` identical except two comments reworded to drop "Task 12 step 3" / "Task 10" (neutral-wording pass). |
| 177 | T1 S6 bun install + typecheck | SHIPPED | [S]: `bun.lock` (41 lines) committed, so install ran. The typecheck output was not recorded anywhere; `src/index.ts` is `export {};`. |
| 182 | T1 S7 commit scaffold | SHIPPED | `2490cc2` "chore: scaffold tenant-ledger", the exact message in the plan. |
| 198 | T2 S1 schema-shape test | OBSOLETE | [D][N] no `test/schema-shape.test.ts`. |
| 225 | T2 S2 run, expect fail | OBSOLETE | [D][N] nothing to run. |
| 230 | T2 S3 write schema/schema.sql | OBSOLETE | [D][N] no `schema/`. [P-M05][P-M06] the events/rollup/store tables were proven as throwaway SQL in M05/M06 (RUNLOG 2026-08-18). |
| 365 | T2 S4 test passes | OBSOLETE | [D][N]. |
| 370 | T2 S5 commit | OBSOLETE | [D][N] `git log --all` has no second commit. |
| 388 | T3 S1 config/gw failing test | OBSOLETE | [D][N] no `test/`. |
| 441 | T3 S2 run, expect fail | OBSOLETE | [D][N]. |
| 446 | T3 S3 write src/config.ts | OBSOLETE | [D][N] `src/` is only `index.ts`. |
| 478 | T3 S4 write src/gw.ts (Management API via gateway) | OBSOLETE | [D][N]. The lab harness has its own `harness/src/mgmt.ts`, which M03-M07 use. |
| 521 | T3 S5 tests pass, typecheck | OBSOLETE | [D][N]. |
| 526 | T3 S6 commit | OBSOLETE | [D][N]. |
| 543 | T4 S1 collectors failing test | OBSOLETE | [D][N]. |
| 570 | T4 S2 run, expect fail | OBSOLETE | [D][N]. |
| 575 | T4 S3 write src/collect.ts | OBSOLETE | [D][N]. [P-M03] read-only estimator walks org projects, SKU, db size, api counts; M03 left no artifact (RUNLOG), figures come from a commit message. |
| 669 | T4 S4 tests pass | OBSOLETE | [D][N]. |
| 674 | T4 S5 commit | OBSOLETE | [D][N]. |
| 691 | T5 S1 events failing test | OBSOLETE | [D][N]. |
| 746 | T5 S2 run, expect fail | OBSOLETE | [D][N]. |
| 751 | T5 S3 write src/events.ts (idempotency keys) | OBSOLETE | [D][N]. [P-M06] idempotent rollup properties proven in SQL (replay-safe flush, late-event recompute, duplicate key rejected; RUNLOG 2026-08-18, M06a pass in the 06:39 run). |
| 830 | T5 S4 tests pass | OBSOLETE | [D][N]. |
| 835 | T5 S5 commit | OBSOLETE | [D][N]. |
| 852 | T6 S1 store failing test | OBSOLETE | [D][N]. |
| 906 | T6 S2 run, expect fail | OBSOLETE | [D][N]. |
| 911 | T6 S3 write src/store.ts (PostgREST writer) | OBSOLETE | [D][N]. [P-M05] store written via its own PostgREST with the secret key, self-inclusion proven (M05a, 4 rows read back; re-run 2026-10-13 after the Data API grants, 691f59c / 39dd53a). |
| 988 | T6 S4 tests pass | OBSOLETE | [D][N]. |
| 993 | T6 S5 commit | OBSOLETE | [D][N]. |
| 1010 | T7 S1 write src/cli.ts (poll/flush/report/ingest/reconcile) | OBSOLETE | [D][N]. `package.json` scripts `poll`/`report` point at `src/cli.ts`, which does not exist. |
| 1149 | T7 S2 verify it compiles | OBSOLETE | [D][N]. |
| 1154 | T7 S3 write scripts/integration-live.ts | OBSOLETE | [D][N] no `scripts/`. |
| 1244 | T7 S4 commit | OBSOLETE | [D][N]. |
| 1261 | T8 S1 report failing test | OBSOLETE | [D][N]. |
| 1295 | T8 S2 run, expect fail | OBSOLETE | [D][N]. |
| 1300 | T8 S3 write src/report.ts | OBSOLETE | [D][N]. [P-M03] M03 emits the per-project cost table. |
| 1364 | T8 S4 tests pass | OBSOLETE | [D][N]. |
| 1369 | T8 S5 commit | OBSOLETE | [D][N]. |
| 1388 | T9 S1 invoice parser failing test | OBSOLETE | [D][N]. |
| 1432 | T9 S2 run, expect fail | OBSOLETE | [D][N]. |
| 1437 | T9 S3 write src/invoice.ts (section-aware) | OBSOLETE | [D][N]. [P-M07] pdftotext parse gave 91 per-ref lines, 32 refs, 3 of 3 live projects matched (RUNLOG 2026-08-18); M07 artifact unpublished. The section-aware improvement is not built. Adjacent open card work-supabase-lab#36 (run M07 on a platform-plan invoice) is an experiment run, not this parser. |
| 1488 | T9 S4 tests pass, full suite | OBSOLETE | [D][N]. |
| 1493 | T9 S5 commit | OBSOLETE | [D][N]. |
| 1511 | T10 S1 write scripts/provision-store.ts | OBSOLETE | [D][N]. Needs a production ledger-store org; M05/M06 provision throwaway stores through the harness only. |
| 1610 | T10 S2 run provisioning (operator) | OBSOLETE | [D]. No production store was provisioned: no script, `.env.example` still lists `STORE_REF` empty. |
| 1615 | T10 S3 commit the script | OBSOLETE | [D][N]. |
| 1635 | T11 S1 Gatekeeper templates failing test | OBSOLETE | [D]. work-supabase-lab#6 scrapped. Gatekeeper repo not on this machine, so its tree is unverifiable; `git log -S'sb-usage-poller'` in the lab hits only the plan-adding commit b832db6. |
| 1707 | T11 S2 run, expect fail | OBSOLETE | [D]. Same as above. |
| 1712 | T11 S3 append two templates to policy-templates.ts | OBSOLETE | [D]. Same as above; blocker 1 (no Gatekeeper checkout) still holds. |
| 1745 | T11 S4 tests pass, full suite | OBSOLETE | [D]. Same as above. |
| 1750 | T11 S5 sync docs/GUIDE.md | OBSOLETE | [D]. Same as above. |
| 1754 | T11 S6 commit (inline only) | OBSOLETE | [D]. Same as above. |
| 1771 | T12 S1 register PAT as upstream token | OBSOLETE | [D]. Operator action on the gateway; needs Gatekeeper checkout. |
| 1782 | T12 S2 render poller policy from template | OBSOLETE | [D]. Depends on T11 templates, which do not exist in the lab. |
| 1796 | T12 S3 mint the poller key | OBSOLETE | [D]. Depends on T11 and S1. |
| 1805 | T12 S4 first live poll (end-to-end gate) | OBSOLETE | [D][N] no `poll` command. |
| 1810 | T12 S5 write README.md runbook | OBSOLETE | [D][N] no `README.md` in the clone. |
| 1830 | T12 S6 install on composer host | OBSOLETE | [D]. No tenant-ledger code to install. |
| 1842 | T12 S7 register composer pipeline | OBSOLETE | [D]. No `tenant-ledger-poll` work; depends on S6. |
| 1865 | T12 S8 commit README | OBSOLETE | [D][N]. |

## Board coverage

`vkctl ls work-tenant-ledger` returns one card: work-tenant-ledger#1 (p2, Scrapped, "Build the tenant cost ledger per the 2026-08-19 plan"). `vkctl match --open` on seven task phrasings (CLI build, Gatekeeper templates, store schema, invoice parser, composer pipeline, provisioning, poller key) found no open card at or above 0.60 that covers the work. The CLI phrasing matched only scrapped cards (work-supabase-lab#5 at 1.00, work-tenant-ledger#1 at 0.80); the poller-key phrasing returned one unrelated hit (batter#224, 0.63). Related but different open cards: work-supabase-lab#36 (M07 on a platform-plan invoice), work-supabase-lab#332 (egress and metering follow-ups). Neither covers building the ledger.

STILL OPEN items: none under the OBSOLETE reading. Under the "blocked, not dropped" reading: 57 items, no open card, nearest is scrapped work-tenant-ledger#1.
