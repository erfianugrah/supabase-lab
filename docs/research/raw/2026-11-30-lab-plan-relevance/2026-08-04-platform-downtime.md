# Relevance review: docs/plans/2026-08-04-platform-downtime.md

Reviewed 2026-11-30 against main at 63c4afa (read-only; nothing in the repo was edited).

- Plan: `docs/plans/2026-08-04-platform-downtime.md` (1257 lines)
- Open checkboxes: 42 (`grep -c '^\s*- \[ \]'`), 0 ticked
- Verdict counts: SHIPPED 42, SUPERSEDED 0, OBSOLETE 0, STILL OPEN 0, UNSURE 0 (sum 42)
- Plan-level recommendation: CLOSE. Every task shipped; the only edit worth making is to the banner (see below). No remaining item needs a card.
- Status-line verdict: TRUE in substance (SHIPPED; every date matches the commits), but it cites five commit ids that do not resolve on main, and it omits one correction a literal re-executor of the plan needs.

## Status line check

The banner says: sampler and `ctx.endpoints` in 4771889, D01/D02 with the Makefile and RUNLOG in f11146c, D03/D04 in 597be6c, bite-time fix 04771e4 (2026-08-05), D05 in 91ba409 (2026-10-01).

- All five ids are pre-rewrite ids. None is reachable from main / origin/main. Four of them (4771889, f11146c, 597be6c, 04771e4) exist only under a local `refs/tmp/rewritten`; 91ba409 exists under no ref (the 8a217d4 remap moved d293251 to it, but it is not on main either). A fresh clone cannot resolve any of them.
- Current ids with identical commit titles and dates: 5897025 (sampler, ctx.endpoints, diff; 2026-08-04), b8bd1b3 (D01/D02, Makefile, RUNLOG; 2026-08-04), 7e9e0f3 (D03/D04; 2026-08-04), 822f8ba (bite-time fix; 2026-08-05), d7a8539 (D05; 2026-10-01).
- Card #348 (history rewrite of customer-estate notes, In Review) may change ids again; cite by module id and RUNLOG section when the banner is rewritten, or wait for #348 before pinning ids.
- Missing caveat: the Task 4 Step 2 code in this plan (`restProbe`, `realtimeProbe`) is the HTTP-tier version that measured the gateway 401 and a WebSocket handshake. The 2026-10-23 correction (#204; `experiments/platform-downtime/RUNLOG.md` D01 correction, `lib/probes.ts:1-12`) withdrew "REST and Realtime never failed". Data-path probes `rest_read` and `realtime_join` live in `harness/src/real-probes.ts` and `lib/setup.ts` `buildProbes` runs both kinds. One banner line pointing there stops a reader re-deriving the withdrawn result.

## What was re-run for this review (all offline, repo untouched)

- `bun test harness/src/ctx.test.ts harness/src/sampler.test.ts harness/src/diff.test.ts`: 41 pass, 0 fail.
- `bun run typecheck` was NOT re-run: no local `tsc` (bunx would fetch it). Typecheck status rests on the commits landing.
- `experiments/platform-downtime/terraform.tfstate` (gitignored, local): 0 resources, serial 10 (project destroyed).

## Deferred operations (not a checkbox)

The plan defers major upgrade, PITR restore and read-replica add/remove to "a follow-up plan". No such plan file exists, but the work moved to other experiments: major upgrade to `upgrade-integrity` (AGENTS.md upgrade-integrity key facts; card #40 holds the residual minor-upgrade window), PITR restore to `restore-paths` (cards #170, #232, #282, #329), replica operations to `replica-routing` (cards #285, #311, #315). `vkctl match --open "wire the downtime sampler into major upgrade, PITR restore, read-replica add and remove windows"` found no card at or above 0.60, which is correct: the framing is covered by the per-experiment cards above.

## Table

| line | task (short) | verdict | evidence |
| --- | --- | --- | --- |
| 111,117,158,163,186,223,228 (7) | Task 1 `ctx.endpoints`: read shape, failing test, run, add field, parse, tests, typecheck | SHIPPED | 5897025. `harness/src/ctx.ts:64` `readEndpoints`, `:181` wired in `buildCtx`; `harness/src/types.ts:90` `endpoints: Record<string, string>`; `harness/src/ctx.test.ts:118` `describe("readEndpoints")` plus the empty-value and space-separated-value cases. Tests re-run: pass. Typecheck not re-run. |
| 256,345,350,517,522 (5) | Task 2 sampler: failing tests, run, implement, run, typecheck | SHIPPED | 5897025. `harness/src/sampler.ts:127` `sampleDuring`; `harness/src/sampler.test.ts` now 12 tests (plan said 7; 5897025 shipped 8, a5e5f9a added 3 for the #211 sleep/deadline fix, 770829c added 1). Tests re-run: pass. |
| 534,548,555,570,581 (5) | Task 3 scaffold: copy donor, strip, rename project in both places, keep outputs, validate | SHIPPED | b8bd1b3. `experiments/platform-downtime/{providers,variables,supabase,outputs}.tf`, tracked `.terraform.lock.hcl`; `experiment.tfvars:1` and `variables.tf:17` both read `lab-platform-downtime`; `Makefile` `validate` target carries the `ls *.tf` guard from Step 3b. |
| 596,609 (2) | Task 3 Step 4-5: init/apply, wait for readiness | SHIPPED | One-time live steps. RUNLOG "Cost / teardown" (`RUNLOG.md:194-202`) records two Micro projects; `evidence/20260804-*` exist locally. Since 2026-10-23 `lib/setup.ts` `buildProbes` seeds the probe table and waits until the data-path probes pass before a module starts. |
| 629 (1) | Task 4 Step 1: verify each probe URL against a live project | SHIPPED | Baselines recorded in the `lib/probes.ts:14-19` header (`/rest/v1/` anon 401, `/storage/v1/bucket` 400 with apikey only and 200 with bearer, `/auth/v1/health` and `/auth/v1/settings` 200), not in RUNLOG as the plan said. |
| 647,771 (2) | Task 4 Step 2-3: probe factories, typecheck | SHIPPED | b8bd1b3. `lib/probes.ts` (`restProbe`, `authProbe`, `storageProbe`, `poolerProbe`, `realtimeProbe`), `lib/probes.test.ts`. Superseded in part by 770829c (data-path probes added beside them); see the banner caveat. |
| 788 (1) | Task 5 Step 1: get pooler host and username from the live project | SHIPPED | Done in code each run instead of once by hand: `lib/setup.ts:34` `resolvePooler` reads `GET /projects/{ref}/config/database/pooler` (`db_host`, `db_port`, `db_user`). No `PVLAB_ENDPOINT_POOLER_USER` plumbing needed. |
| 805,916 (2) | Task 5 Step 2-3: write D01, registry reachable | SHIPPED | `experiments/platform-downtime/tests/d01-restart.ts:41` (`id: "D01"`, destructive), later rewritten by 5d54a56 to read the restart signal; `harness/src/tests.generated.ts` (gitignored) lists the platform-downtime modules (6 entries) via `gen-registry.ts`. |
| 924,934 (2) | Task 5 Step 4-5: run D01, record the finding with modes | SHIPPED | `RUNLOG.md:21-60` (2026-08-04: auth 75 s HTTP 521, storage 78 s HTTP 500, pooler 158 s timeout), `:322` (2026-10-13, three runs), `:383` (2026-10-23 data-path re-measure). |
| 951,961,1002 (3) | Task 6 D02: verify endpoint and state, write module, run and record | SHIPPED | `tests/d02-restriction-flip.ts:32-72` (POST `/network-restrictions/apply`, TEST-NET-1 deny, 60 s dwell, restore in `finally`); `RUNLOG.md:61-93` (pooler `EADDRNOTALLOWED`, HTTP tier untouched, bite 1 s) and the 2026-10-23 re-run (pooler refused 60 and 61 s, data reads 0 failed samples). |
| 1021,1032,1039,1044 (4) | Task 7 D03/D04: confirm size surface, write D03, write D04, run pair | SHIPPED | 7e9e0f3. `tests/d03-resize-up.ts`, `tests/d04-resize-down.ts`, `lib/setup.ts:98` `setComputeSize` (`PATCH /billing/addons`, `compute_instance`); `RUNLOG.md:95-128` states the surface, the half-right asymmetry hypothesis and the cost/teardown note. |
| 1057,1067 (2) | Task 8 Step 1-2: copy donor Makefile, prove `--only` is mandatory | SHIPPED | `Makefile:22-30` records the measured unfiltered run list (`F01 F02 F03 F04 F05 C05* D01* D02* V04*`) and why `--only` is mandatory. |
| 1105 (1) | Task 8 Step 3: replace the probe target | SHIPPED | With evolution: `Makefile:15` hardened `REF` (20-lowercase-letter filter); `:36` `ONLY ?= D01,D02` (D03/D04/D05 are opt-in, plan said all four); `:77` `probe-destructive`; no `POOLER`/`POOLER_USER` vars (pooler resolved via API); credentials passed by environment not argv (b7a6b9d); extra `selfprov` target (#204). |
| 1173,1188 (2) | Task 8 Step 4-5: guards fire, non-destructive path safe | SHIPPED | Guards present at `Makefile:60-63` (no REF, no PAT or placeholder PAT, empty ONLY); every D-module sets `destructive: true`, and `probe` adds `--destructive` only through `probe-destructive`. The one-time "guards fire" check is not recorded in RUNLOG and was not redone (it would invoke tofu and secrets handling). |
| 1203,1209,1216 (3) | Task 9: RUNLOG as you go, AGENTS.md key facts, destroy | SHIPPED | `RUNLOG.md` (741 lines, 500 ms resolution stated at the top); `AGENTS.md:1063` "experiments/platform-downtime - key facts"; destroy: local `terraform.tfstate` has 0 resources, `tfplan-destroy` dated 2026-10-13, later selfprov runs delete their own projects. |

## Recommendation detail

1. Mark the plan done: tick or drop the 42 boxes (they were never ticked; the banner already says so).
2. Rewrite the banner ids to 5897025, b8bd1b3, 7e9e0f3, 822f8ba, d7a8539, or cite module ids and RUNLOG sections instead, and add the one-line probe-correction caveat above. Nearest card: #272 ("docs: refresh stale plan status banners", p3 To-Do, blocked on #57); its scope is plans that list cards #41 or #128 as open (w3-batches, backlog-waves), so it does not name this plan. Widen it, or let this banner fix ride the same docs: commit.
3. No new cards.
