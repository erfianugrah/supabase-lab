# Relevance review: docs/plans/2026-08-04-pooler-semantics.md

- Plan: `docs/plans/2026-08-04-pooler-semantics.md` (2273 lines)
- Reviewed: 2026-11-30, against `main` at 63c4afa
- Open checkboxes: 38 (`grep -c '^\s*- \[ \]'` = 38; Task 1: 5, Task 2: 6, Task 3: 2, Task 4: 3, Task 5: 4, Task 6: 5, Task 7: 5, Task 8: 5, Task 9: 3)
- Verdict counts: SHIPPED 21, SUPERSEDED 14, OBSOLETE 2, STILL OPEN 1, UNSURE 0 (total 38)
- Recommendation: close after rewriting the status line. One optional item remains (S02d, the prepared-protocol throughput row, plus an in-region throughput run), uncarded. Card it only if an in-region Medium throughput run is wanted; otherwise drop it.
- Status-line verdict: true in substance, with three corrections needed.
  1. Commit ids. The banner cites `9c8835e`, `f3f5624`, `67c95c2`, `e9858c2`, `c706650`. None is an ancestor of `main`. The first four are reachable only from the local ref `refs/tmp/rewritten`; `c706650` is in no ref. The commits on `main` are `631f522` (matrix primitive), `5b26dc2` (sbperf reader), `48c9a9d` (nine probes and S01), `c563bfb` (S02) and `b7c64c2` (medium-serverless first spin, 2026-09-30). Subjects and dates match the banner's descriptions.
  2. Scope of "never written". The banner says Task 7's Makefile was never written. `experiments/pooler-semantics/` also has no `.tf` files, so the Task 6 scaffold was never created either (its RUNLOG header says "Task 6/7 scaffold was never created"). The directory holds only `lib/features.ts`, `tests/s01-feature-matrix.ts`, `tests/s02-throughput.ts`, `RUNLOG.md` and `out/`.
  3. S02. The banner does not say S02 ran. It did, on 2026-09-30 (`out/2026-09-30/run-2026-09-30T05-25-15-855Z.json`, S02a-c, `sbperf_run_id` 1-3). The experiment's own `RUNLOG.md` still says "S02: See medium-serverless RUNLOG once run" (stale pointer; the S02 table is in `experiments/medium-serverless/RUNLOG.md`, "pooler-semantics S02").

## Evidence sources used

- Commits: `631f522`, `5b26dc2`, `48c9a9d`, `c563bfb`, `b7c64c2` (`git log -- harness/src/matrix.ts harness/src/sbperf.ts experiments/pooler-semantics`).
- Re-run in this review: `bun test harness/src/matrix.test.ts harness/src/sbperf.test.ts` -> 31 pass, 0 fail (20 + 11, the counts the plan predicts); `bunx tsc --noEmit -p harness/tsconfig.json` -> exit 0. The full `bun test harness` suite was not run.
- Registry: the generated, gitignored `harness/src/tests.generated.ts` imports `s01-feature-matrix` and `s02-throughput` under experiment `pooler-semantics`.
- Runs: `experiments/pooler-semantics/RUNLOG.md`; `experiments/medium-serverless/RUNLOG.md` ("pooler-semantics S01", "pooler-semantics S02", "2026-09-30 - close-out"); `experiments/medium-serverless/Makefile` (lines 21, 39-110); `AGENTS.md` medium-serverless key facts (lines 2855-2945).

## Checkbox table

| line | task (short) | verdict | evidence |
|---|---|---|---|
| 199 | T1 S1: write failing tests for `matrix.ts` | SHIPPED | `631f522` adds `harness/src/matrix.test.ts` (20 `test(` blocks, as the plan states). |
| 381 | T1 S2: run it, confirm it fails (module missing) | OBSOLETE | Process-only red step. Test and implementation landed in one commit (`631f522`), no record of the red run exists, and it cannot be repeated now that the module exists. |
| 386 | T1 S3: implement `matrix.ts` | SHIPPED | `631f522`; `harness/src/matrix.ts` (182 lines) exports `FeatureFailure`, `runFeatures`, `toMeasurements`, `summariseRow`, `regressionVerdict`, `parseTarget`, as the plan lists. |
| 572 | T1 S4: run the tests, expect 20 pass | SHIPPED | Re-run today: matrix and sbperf test files, 31 pass / 0 fail; matrix.test.ts holds 20 of them. |
| 577 | T1 S5: typecheck | SHIPPED | `bunx tsc --noEmit -p harness/tsconfig.json` exit 0 today. |
| 590 | T2 S1: confirm sbperf tool and flags | SUPERSEDED | The tool was renamed: `sbperf` is now `pg-analyser bench`, passed as `PVLAB_SBPERF` (`s02-throughput.ts:119`, `medium-serverless/Makefile:95`, RUNLOG.md "S02" note). The flag set was exercised for real by the 2026-09-30 S02 run. |
| 622 | T2 S2: write failing tests for `sbperf.ts` | SHIPPED | `5b26dc2` adds `harness/src/sbperf.test.ts` (11 `test(` blocks). |
| 749 | T2 S3: run it, confirm it fails | OBSOLETE | Same as line 381: process-only red step, test and code in one commit (`5b26dc2`). |
| 754 | T2 S4: implement `sbperf.ts` | SHIPPED | `5b26dc2`; `harness/src/sbperf.ts` (122 lines) exports `parseBenchJson`, `benchCaveats`, `throughputDelta`, `benchMeasurements`. The live S02 JSON carries the fields it reads (`tps_median`, `sbperf_run_id`). |
| 882 | T2 S5: run the tests, expect 11 pass | SHIPPED | Re-run today, see line 572. |
| 887 | T2 S6: whole suite and typecheck | SHIPPED | Typecheck exit 0 today. I ran only the two relevant test files, not `bun test harness` in full, so the whole-suite half is not re-verified here. |
| 918 | T3 S1: write the nine probes | SHIPPED | `48c9a9d`; `experiments/pooler-semantics/lib/features.ts` defines `pid_stable`, `prepared_first`, `prepared_reuse`, `advisory_lock`, `listen_notify`, `session_guc`, `cursor_with_hold`, `temp_table`, `explicit_txn`. All nine returned ok in the 2026-09-30 run. |
| 1121 | T3 S2: typecheck | SHIPPED | `features.ts` is imported by `tests/s01-feature-matrix.ts`, which `harness/tsconfig.json` includes (`../experiments/*/tests`); `tsc` exit 0 today. |
| 1139 | T4 S1: write S01 module | SHIPPED | `48c9a9d`; `tests/s01-feature-matrix.ts` (module id `S01`, rows S01a-d, T11 pin S01e). Ran live 2026-09-30: all modes 9/9 ok (RUNLOG.md table, `run-2026-09-30T04-41-49-837Z.json`). |
| 1358 | T4 S2: typecheck and register | SHIPPED | `tests.generated.ts` imports `s01-feature-matrix` (m377) under `pooler-semantics`; `tsc` exit 0. The registry file is generated and gitignored, as the plan requires. |
| 1368 | T4 S3: prove S01 degrades with no project | SHIPPED | Recorded in the plan's own "Dry-run status" (executed end to end against an unresolvable ref on 2026-08-04, all four degradation paths). I did not re-run the binary. The module also ran against a live project afterwards, which exercises the connect path. |
| 1405 | T5 S1: write S02 module | SHIPPED | `c563bfb`; `tests/s02-throughput.ts` (module id `S02`, `destructive: true`, rows S02a-c; `S02d` gated by the prepared flag at lines 132-139). |
| 1682 | T5 S2: typecheck, build, confirm the gate | SHIPPED | `tests.generated.ts` imports `s02-throughput` (m378); `tsc` exit 0; the module declares `requires: ["db","pgbench"]` and `destructive: true` (lines 116-117). |
| 1693 | T5 S3: prove the target loop degrades cleanly | SHIPPED | Plan "Dry-run status" records it; `reachable()` preflight is in the module (line 85 onward). Not re-run. |
| 1713 | T5 S4: prove the shell-out without a database | SHIPPED | Plan records the stub proof (argv entries, percent-encoded URL). Stronger evidence since: the real S02 run on 2026-09-30 went through `pg-analyser bench` and parsed to `tps_median` 31.34425 / 31.449556 / 31.173369. The password-in-argv hardening came later (`1646187`, `s02-throughput.ts`). |
| 1765 | T6 S1: copy the donor scaffold files | SUPERSEDED | No scaffold was created. The modules run against the medium-serverless project through that experiment's Makefile (`EXPERIMENT=pooler-semantics`, `medium-serverless/Makefile:21`). `RUNLOG.md` header says so. |
| 1779 | T6 S2: rewrite the header comment | SUPERSEDED | No `supabase.tf` exists in `experiments/pooler-semantics/`; same reason as line 1765. |
| 1804 | T6 S3: rename project in both places | SUPERSEDED | No project of its own; same reason. |
| 1824 | T6 S4: confirm outputs, do not re-add | SUPERSEDED | No `outputs.tf`; the medium-serverless project supplies `project_ref`. |
| 1834 | T6 S5: validate the copy (`tofu validate`) | SUPERSEDED | Nothing to validate; the medium-serverless `validate` target covers its own `.tf` files. |
| 1857 | T7 S1: copy the donor Makefile | SUPERSEDED | No Makefile in `experiments/pooler-semantics/`. `experiments/medium-serverless/Makefile` carries the equivalent targets: `pooler-config`, `bench-init`, `probe`, `probe-destructive`. |
| 1871 | T7 S2: prove why `--only` is mandatory | SUPERSEDED | The rule lives in the medium-serverless Makefile (comment at lines 17-19, `ONLY ?= MS01`, and the `test -n "$(ONLY)"` guard in `probe`). The standing fact does not need re-proving per experiment. |
| 1913 | T7 S3: harden the `REF` derivation | SUPERSEDED | Done in the medium-serverless Makefile (`REF := ... grep -Eo '^[a-z]{20}$$'`, lines 6-9), with the same explanatory comment. |
| 1934 | T7 S4: endpoint variables and targets | SUPERSEDED | `POOLER`, `POOLER_USER`, `POOLER_SESSION`, `SHARED_TXN`, `POOLER_TXN`, `POOLER_TXN_USER` and the `PVLAB_ENDPOINT_*` exports at `medium-serverless/Makefile:26-37` and `:91-95`. |
| 2018 | T7 S5: verify each guard fires | SUPERSEDED | Guards live in the medium-serverless Makefile (no-ref, no-PAT, placeholder-PAT, empty-ONLY). Not re-fired here (they are a precondition of a live run, which this review does not do). |
| 2069 | T8 S1: tofu apply the experiment's own project | SUPERSEDED | The run used a Medium project from medium-serverless in ap-southeast-2 (Postgres 17.6), not a Micro project of its own (medium-serverless RUNLOG.md, "2026-09-30 - first spin"). |
| 2082 | T8 S2: wait for readiness, read and record the five connection-surface values | SHIPPED | Read off the live project and recorded: `GET /config/database/pooler` and `/pgbouncer` bodies in medium-serverless MS01; endpoint table (host, port, user per mode) in `experiments/pooler-semantics/RUNLOG.md`. The three open questions in the Task 8 preamble are answered there: session mode is port 5432 on the pooler host; the dedicated pooler is a separate host (`db.<ref>.supabase.co:6543`, user `postgres` only); shared and dedicated are distinct. |
| 2118 | T8 S3: run the non-destructive matrix | SHIPPED | S01 first run 2026-09-30, `out/2026-09-30/run-2026-09-30T04-41-49-837Z.{json,facts.md}`; control row S01a 9/9 ok, so the pooled rows are interpretable. `prepared_first` ok on 6543, so the standing AGENTS.md line stands. |
| 2134 | T8 S4: pgbench init, then run the throughput group | SHIPPED | `bench-init` (medium-serverless Makefile line 72; `pgbench -i -s 10`) then S02 on 2026-09-30, `run-2026-09-30T05-25-15-855Z.json`: S02a/b/c at 31.34425 / 31.449556 / 31.173369 tps median, spread 2.8 / 0.8 / 1.1 percent. The result is round-trip-bound from Singapore (about 254 ms p50 on every path), recorded as a vantage finding (medium-serverless RUNLOG; AGENTS.md line 2939). |
| 2155 | T8 S5 (optional): S02d, transaction pooler with the prepared protocol | STILL OPEN | Code exists (`S02d`, `s02-throughput.ts:132-139`, gated by `PVLAB_BENCH_PREPARED`, line 35) but no artifact contains an S02d row; `out/2026-09-30` has S02a-c only. Run from Singapore it would again be bound by round trip, so it is only informative from an in-region vantage (RUNLOG: "reproducing it for Medium needs a Sydney vantage"). Low priority. `vkctl match --open`: no card covers it (best scores 0.43-0.44, unrelated: work-supabase-lab#331 and #332). |
| 2171 | T9 S1: write RUNLOG.md | SHIPPED | `experiments/pooler-semantics/RUNLOG.md` exists with the endpoint table, the nine features and the single-client caveat. Gap: its "S02" section is a stale pointer ("See medium-serverless RUNLOG once run") although S02 ran; the S02 table, client count, run count, protocol and spread are in medium-serverless RUNLOG.md, and `sbperf_run_id` 1-3 are in the S02 JSON. The plan's "not comparable to T20" note is not written in either RUNLOG. A one-line doc fix, not a card. |
| 2186 | T9 S2: add `experiments/pooler-semantics - key facts` section to AGENTS.md | SUPERSEDED | No such section exists. The facts landed inside the medium-serverless key-facts block instead: `AGENTS.md:2864` (S01c/S02b user override), `:2928-2930` (S01 passes 9/9 and cannot see concurrency), `:2939-2942` (S02 is round-trip-bound). `prepared_first` ok on 6543 is stated in the RUNLOG table; the per-mode matrix table lives in `experiments/pooler-semantics/RUNLOG.md`. |
| 2199 | T9 S3: destroy the experiment's project | SUPERSEDED | The experiment never had a project. The medium-serverless project was destroyed the same day (medium-serverless RUNLOG.md "2026-09-30 - close-out": "Project destroyed the same day"). |

## Adjacent open work (not a checkbox of this plan)

Card `work-supabase-lab#331` (To-Do, p3) lists "dedicated pooler transaction mode: concurrent SET/LISTEN/pipelined clients (S01 single client)". That is the follow-up the experiment's RUNLOG itself names ("S01 measures the protocol surface a single connection sees; concurrency is a separate module"). It covers the S01 caveat, not S02d.
