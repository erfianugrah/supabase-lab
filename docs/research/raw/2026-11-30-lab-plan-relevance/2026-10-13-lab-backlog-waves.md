# Relevance review: docs/plans/2026-10-13-lab-backlog-waves.md

Reviewed 2026-11-30 against `main` at 63c4afa and the `work-supabase-lab` board (read-only: `vkctl show`, `vkctl match --open`, `vkctl ls --all`). No live API was called, so anything about an external advisory is quoted from a card comment, not re-read.

Open checkboxes: `grep -c '^\s*- \[ \]'` = 2 (lines 2357 and 2379). Both are accounted for below.

Commit ids are the current `main` ids. Older card comments and the plan quote pre-rewrite ids (the history was rewritten 2026-10-23 and 2026-11-13); a stray local ref `refs/tmp/rewritten` still holds pre-rewrite copies, so `git log --all` shows duplicate subjects. Only `HEAD` ids are cited.

## Verdict counts

| verdict | count |
|---|---|
| SHIPPED | 0 |
| SUPERSEDED | 0 |
| OBSOLETE | 2 |
| STILL OPEN | 0 |
| UNSURE | 0 |
| total | 2 |

## Table

| line | task (short) | verdict | evidence |
|---|---|---|---|
| 2357 | Task 18 Step 2: add the `braces` override (`"braces": "^3.0.4"`) to the governed-starter-kit app package.json | OBSOLETE | The step was skipped 2026-10-13 because the registry had no braces release past 3.0.3, and that is still true: `experiments/governed-starter-kit/app/bun.lock` pins `braces@3.0.3` and `package.json` carries no braces override. The override range `^3.0.4` is a guess at a version that does not exist, so applying the step as written would break `bun install`. Card #87's own 2026-11-30 review comment records that the advisory GHSA-vfj7-8cjw-p6xm was withdrawn (withdrawn_at 2026-10-23, read via the advisories API that day; not re-read here) and that `f7ebd6b` (2026-11-21, "dependency security updates (Dependabot + bun audit to 0)") took `bun audit` to 0 for this app. The finding that motivated the step is gone. |
| 2379 | Task 18 Step 3: install, `bun audit`, tsc, lint after the override, then commit `fix(governed-starter-kit): override braces past 3.0.3 (#87)` | OBSOLETE | Depends on Step 2 (above). The commit it would make was never made, and none is needed: `git log HEAD --grep='#87\b'` finds only the plan commits; the audit is already clean through `f7ebd6b`. |

## Plan-level judgement

Status line (line 10, "STATUS 2026-10-16: IN PROGRESS - remaining work: the live half of Task 20, Task 18 Steps 2-3 (skipped, no patched braces), W2 and the W3-W5 cards") is stale on every clause:

- Live half of Task 20: shipped. Card #128 is Done. W12 ran (card #176, commit `f0a6839`), O03 was fixed and run green (#173, `3da8cb5`), the grants are proven necessary by DD05 (#179, `750afd6`), and the second sweep of SQL-created tables landed in `b12ccc3` (#219). The explicit-GRANT edits are `56830a0`, re-run in `39dd53a`. T22 is the only module not run under the grants, and it was split to card #269 (blocked by #130).
- Task 18 Steps 2-3: obsolete, see the table.
- W2: #128 Done; #89 (the post-2026-10-30 standing-project re-run) is still To-Do on the board. Its card says nothing gates the run, and `experiments/data-api-defaults/out/` has nothing dated after 2026-10-23.
- W3-W5: every one of the 91 triage cards has a board entry. Board state now: W1 17 Done + #87 To-Do; W2 #128 Done, #89 To-Do; W3 (41) 22 Done, 2 In Review (#57, #78), 1 Scrapped (#45), 16 To-Do; W4 (22) 1 Done, 21 To-Do; W5 (8) 4 Done, 4 To-Do. That is 45 Done, 2 In Review, 1 Scrapped, 43 To-Do.

The plan owns no item that exists only here: the two open boxes are dead, and everything else is a card.

Recommendation: CLOSE (rewrite the Status line to "complete 2026-11-30: W1 and Task 20 shipped; Task 18 Steps 2-3 obsolete (advisory withdrawn, bun audit 0); W2-W5 are board cards, open ones listed on the board") and either tick the two boxes as obsolete or strike them. Separately, card #87 should be scrapped (its 2026-11-30 comment already suggests it); until then it is the one card that still points at this plan's dead step.

Notes for whoever closes it:

- #89 is the only W2 item still to run and is not tied to a date any more (due date cleared 2026-11-16).
- The W3, W4 and W5 sections of this plan are entries that were superseded by `docs/plans/2026-10-13-lab-w3-batches.md` (W3) and the board (W4, W5); see the W3 report for the W3 rollup.
