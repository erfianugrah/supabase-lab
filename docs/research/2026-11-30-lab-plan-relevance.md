# Lab plan relevance review (2026-11-30)

Which open checkboxes in `docs/plans/` still describe real work, and which
lab cards cited by a commit are actually done. Part of the supabase-lab
stocktake (work-supabase-lab#351). One read-only reviewer per plan group
classified every open checkbox as SHIPPED, SUPERSEDED, OBSOLETE, STILL OPEN
or UNSURE with commit or file evidence; the per-plan tables are in
`raw/2026-11-30-lab-plan-relevance/`. The lead re-checked the load-bearing
claims (tenant-ledger archive and scrapped cards, stale commit ids, the
platform-facts `--only` list, the sfp `out/` artifacts and S05 claim routes,
the Worker deploy warning, the braces advisory, the #293 restriction).

## Per plan

| Plan | Open | Shipped | Superseded | Obsolete | Still open | Unsure | Recommendation |
|---|---|---|---|---|---|---|---|
| 2026-08-04-platform-downtime | 42 | 42 | 0 | 0 | 0 | 0 | close; remap 5 stale ids; note the withdrawn HTTP-tier probes (#204) |
| 2026-08-04-platform-facts-diff-and-surface | 23 | 21 | 1 | 0 | 1 | 0 | rewrite status, then close |
| 2026-08-04-pooler-semantics | 38 | 21 | 14 | 2 | 1 | 0 | rewrite status, then close |
| 2026-08-10-pdf-corpus-graph-hardening | 53 | 47 | 1 | 4 | 1 | 0 | settle the open item, fix banner ids, close |
| 2026-08-10-search-tier | 20 | 16 | 3 | 0 | 0 | 1 | close; remap 2 stale ids |
| 2026-08-14-pdf-corpus-graph-demo-readiness | 7 | 3 | 1 | 3 | 0 | 0 | close as is (already CLOSED); G12 shipped |
| 2026-08-19-tenant-cost-ledger | 64 | 7 | 0 | 57 | 0 | 0 | close as archived history (repo archived 2026-10-13, cards scrapped) |
| 2026-08-25-sfp-coverage-closure | 57 | 41 | 4 | 3 | 9 | 0 | keep; rewrite status; re-scope #3 |
| 2026-10-02-bu-attribution | 4 | 0 | 0 | 0 | 4 | 0 | keep; all four carded (#33-#36); refresh the v2-endpoints note |
| 2026-10-13-lab-backlog-waves | 2 | 0 | 0 | 2 | 0 | 0 | close; braces override moot (advisory withdrawn 2026-10-23) |
| 2026-10-13-lab-w3-batches | 19 | 5 | 1 | 0 | 13 | 0 | close with items carded; procedures stay as reference |
| **Total** | **329** | **203** | **25** | **71** | **29** | **1** | |

## Still open, uncarded

- platform-facts: `experiments/platform-facts/Makefile` runs `--only F01,F02,F03`, so `make probe` / `make diff` never cover F04-F08 (one line, or a recorded decision).
- pooler-semantics: the optional S02d row (transaction pooler, prepared protocol); only informative from an in-region vantage.
- pdf-corpus-graph: no warning at the top of `runtimes/cloudflare-worker/src/index.ts` while `wrangler.jsonc` keeps `workers_dev: true`, so a casual deploy recreates the open fetch proxy.
- sfp-coverage-closure: commit the A/B artifacts or fix the dangling `out/2026-08-25/` citations in the sfp-platforms RUNLOG and AGENTS.md; re-probe S05 against the documented claim routes (it POSTs `/projects/{ref}/claim` and `/transfer`, not documented routes; the README "bridge 404" claim rests on it); U1, U2, U4 upstream reports have no per-item card (#3 holds them as a group).
- w3-batches: no card owns the kit rebuild for the interactive session or the #158 Dashboard S3 key module; #323 should name #161 and #33.

## Cited cards (still To-Do)

| Card | Verdict | Remains |
|---|---|---|
| #292, #293, #294, #295, #343 | false cite (the commit created them as follow-ups) | the whole card; #293 is unblocked since 2026-11-09 |
| #301 | false cite | the whole card; needs a new module id (LV07 is now the backend read cache, #340) |
| #298, #329, #331, #332 | partly done | listed per card in `raw/2026-11-30-lab-plan-relevance/cited-cards.md` |

## Cross-cutting

- Plan status banners cite pre-rewrite commit ids that are not on main (reachable only via the local ref `refs/tmp/rewritten`, or in no ref): platform-downtime, platform-facts-diff-and-surface, pooler-semantics, search-tier, pdf-corpus-graph-hardening, and likely e2e-suite, editorial-graph-layer, editorial-ui. The 2026-11-13 remap (8a217d4) missed them. Cite module ids and RUNLOG sections where possible, since #348 may rewrite history again.
- Unticked boxes stay unticked with the shipping commit named (the convention in 2026-10-13-lab-backlog-waves Task 16).
