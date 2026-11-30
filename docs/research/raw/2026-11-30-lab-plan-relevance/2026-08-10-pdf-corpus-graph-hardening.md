# Relevance review: 2026-08-10-pdf-corpus-graph-hardening

- Plan: `docs/plans/2026-08-10-pdf-corpus-graph-hardening.md`
- Reviewed: 2026-11-30, read-only, against the lab checkout at HEAD 63c4afa
- Open checkboxes (`grep -c '^\s*- \[ \]'`): 53 (1 more is ticked: line 292)
- Verdict counts: SHIPPED 47, SUPERSEDED 1, OBSOLETE 4, STILL OPEN 1, UNSURE 0 (sum 53)
- Recommendation: CLOSE. Fix the status banner (below), and either make the one-line A1 Step 4 edit or accept the gap. No card covers A1 Step 4 (`vkctl match --open` found nothing at or above 0.60).
- Status-line verdict: mostly true, two defects. Banner reads "STATUS (stocktake 2026-10-13): checkboxes never ticked; the 2026-08-11 banner is the record (all tracks done, project destroyed)" and the 2026-08-11 banner cites commits `327301c` and `883de45`.
  - `git cat-file -t 327301c` and `883de45` both fail: the hashes predate the 2026-10/11 history rewrites and do not resolve. Current equivalents by content (my mapping, not recorded anywhere): Track A `6ac4d1d`, Tracks B1+D `981f530`, B2 `232a894`, C `90c318f`.
  - "All tracks done" is true except A1 Step 4 (header comment on the deleted probe Worker's source was never added).
  - "Project destroyed" is corroborated: RUNLOG "Teardown (2026-08-11)"; the local gitignored `experiments/pdf-corpus-graph/terraform.tfstate` has 0 resources (serial 10, mtime 2026-08-15; the .backup had 1). The 2026-08-14 rebuild in ap-southeast-2 therefore also went away. No live API was used.
  - The banner's remark that the `pggraph` Worker "remains in Cloudflare state ... dead demo page" predates the 2026-08-14 edge-cache Worker (RUNLOG "Editorial UI + edge cache"), which now serves stale answers while the project is down. Wording stale, not wrong.

Evidence note: the loop manifest `.pi/harness-pdf-corpus-graph.json` was never tracked in git (`git log --all -- .pi/harness-pdf-corpus-graph.json` is empty, no `.pi/` in the tree), so the "Loop configuration" and "Rules to add" rows rest on commit messages `f25d2fd` / `f9bcd01` / `981f530`, not on the file.

| line | task (short) | verdict | evidence |
|---|---|---|---|
| 81 | A1 S1: confirm exact Worker script name before delete | SHIPPED | `6ac4d1d` message: "Confirmed real before deleting it (it fetched example.com, 559 bytes)". |
| 89 | A1 S2: delete the open-proxy Worker, leave `pggraph` | SHIPPED | `6ac4d1d`: "Deleted ... pggraph still answers 200". |
| 90 | A1 S3: verify old URL 404s, pggraph 200s | SHIPPED | `6ac4d1d`: "the URL now 404s and pggraph still answers 200". |
| 91 | A1 S4: keep `runtimes/cloudflare-worker/`, add deploy-on-demand warning comment at top of `src/index.ts` | STILL OPEN | Directory kept (exists). Comment not added: `rg -i 'on-demand\|left running\|open proxy\|ssrf' experiments/pdf-corpus-graph/runtimes` returns nothing; `git log -S'deploy-on-demand'` hits only `6ac4d1d`, which is the commit that created this plan. `src/index.ts` still fetches any `?url=` and `wrangler.jsonc` still has `workers_dev: true`, so a casual `wrangler deploy` there recreates the open proxy. Card: none (`vkctl match --open` score below 0.60 for two phrasings). |
| 98 | A2 S1: empty and delete the public `site` bucket | SHIPPED | `6ac4d1d`: "THE PUBLIC STORAGE BUCKET from the hosting test is removed" (records that `empty` only queues and delete 409s until objects are deleted). |
| 101 | A2 S2: verify public object URL 404s | OBSOLETE | Moot: bucket deleted in `6ac4d1d`, then the whole project destroyed (RUNLOG "Teardown (2026-08-11)", ref unreachable), so there is no URL to check. An explicit 404 check was not recorded. |
| 105 | A3 S1: `shred -u /tmp/sr-key /tmp/cf-acc-id` | OBSOLETE | Both files absent on this host (`ls` returns no such file); `/tmp` is tmpfs and `981f530` records two machine reboots; the `service_role` key belonged to the project destroyed 2026-08-11. Could not check the host that originally held them. |
| 107 | A3 S2: `demo/.env` gitignored, never committed | SHIPPED | Checked today: `git check-ignore -v` -> `experiments/pdf-corpus-graph/demo/.gitignore:4:.env`; `git log --all -- '*/demo/.env'` returns 0 commits. |
| 118 | A4 S1: failing check first (RLS off on 8 tables) | SHIPPED | `6ac4d1d`: "RLS WAS OFF ON ALL EIGHT TABLES"; guard sensor `rls-enabled` added in `f25d2fd`. |
| 121 | A4 S2: enable RLS on 8 tables, no policies | SHIPPED | `experiments/pdf-corpus-graph/db/05-security.sql` lines 28-35 (8 `enable row level security`), rationale for no policies in the header; `6ac4d1d`. |
| 124 | A4 S3: re-run check, expect zero rows | SHIPPED | `f9bcd01`: rls-enabled "Proven manually - baseline PASS, RLS off on demo.edges FAIL, restored PASS". |
| 125 | A4 S4: demo works end to end, 7 RPCs still answer | SHIPPED | `6ac4d1d`: "All seven RPCs still answer afterwards, because definer functions bypass RLS". |
| 129 | A4 S5: move `pg_trgm` and `pgrouting` out of `public` into `extensions` | SHIPPED | `6ac4d1d`: both moved, RPCs re-verified. Caveat: `scripts/seed.sh` (lines 78-81) relocates only `pgrouting`; its comment says not to alter `pg_trgm` there after the `a20a6c1` rebuild found the relocation raced its creation (RUNLOG "Cold rebuild"). Where `pg_trgm` lands after a fresh `make up` was not checked (no live run); `01-schema.sql:28` creates it with no schema clause. Possible advisor `extension_in_public` WARN on rebuild; disposable project, no card. |
| 133 | A4 S6: re-run advisors; `spatial_ref_sys` the sole ERROR, recorded | SHIPPED | `6ac4d1d` (function_search_path_mutable 6 -> 0; three findings left with reasons); `05-security.sql` "NOT MOVED, deliberately" block (postgis, vector, `public.spatial_ref_sys`). |
| 137 | A4 S7: commit | SHIPPED | `6ac4d1d` "security: close the gaps the demo build opened, and enable RLS". |
| 157 | B1 S1: widen `kind` check for person/org, idempotent | SHIPPED | `experiments/pdf-corpus-graph/demo/db/06-entities-people-orgs.sql` "Step 1" (drop-and-recreate inside `do $$`); `981f530`. `08-editorial.sql` later adds `abn`. |
| 159 | B1 S2: deterministic honorific/suffix patterns using `\y` | SHIPPED | Same file "Step 2", `\y` note in the header; `981f530`. |
| 164 | B1 S3: eyeball 20 mentions, record garbage as a finding | SHIPPED | `demo/README.md` "Precision note": live sample of 24 random mentions, truncation, newline splits, sentence over-capture; `981f530`. |
| 168 | B1 S4: `build_edges(400)` and `refresh_counters()` | SHIPPED | `scripts/seed.sh` phase 4 runs `extract_people_orgs`, `build_edges(400)`, `refresh_counters()`; `981f530`: "live project extracted: 561 persons + 2284 orgs". |
| 170 | B1 S5: precision estimate in README | SHIPPED | `demo/README.md` lines 42-55 "Precision note: ... NOISY -- a measured finding". |
| 175 | B2 S1: RPC for entities in 2+ documents | SHIPPED | `demo/db/07-search.sql:42` `demo.cross_document_entities(lim int)`, granted line 60; `232a894`. |
| 178 | B2 S2: surface it as a panel above entity search | SHIPPED | `demo/src/components/Explorer.tsx`: "Cross-document entities" Section at line 407, "Entity search" at line 531; `232a894`. |
| 180 | B2 S3: verify a real cross-document hit exists first | SHIPPED | RUNLOG "cross_document_entities": "20 of 1521 entities appear in 2+ documents (18 in 2, 2 in 3)"; later 86-93 documents per councillor (RUNLOG "Editorial layer + AU corpus"). |
| 191 | C1 S1: SVG mark | SHIPPED | `demo/public/favicon.svg`; `90c318f` ("a node-and-edge mark in the house palette"). |
| 195 | C1 S2: `build_favicon_set` into `demo/public` | SHIPPED | `demo/public/` holds favicon.ico, -16/-32, apple-touch-icon, icon-192/512/maskable, site.webmanifest; `90c318f` message names `build_favicon_set`. |
| 197 | C1 S3: paste `<head>` snippet into `index.astro` | SHIPPED | `demo/src/pages/index.astro` lines 16-22 (icon, svg, 16, 32, apple-touch, manifest links). |
| 198 | C1 S4: rebuild, redeploy, hard-refresh, confirm tab icon | SHIPPED | Assets are in the tree and the page kept shipping after `90c318f` (`fe3b626`, `26effd7`; RUNLOG "Editorial UI + edge cache" records verification on the deployed domain). An explicit "tab shows it" confirmation is not recorded; low stakes. |
| 204 | C2 S1: `<Hint>` component, native `title`, dotted underline | SHIPPED | `Explorer.tsx:39` `function Hint`; `90c318f`. |
| 207 | C2 S2: annotate ratio, mentions/docs, score, depth, weight, agg cost, component, offset | SHIPPED | 21 `tip=` hints in `Explorer.tsx` (ratio line 378, docs/mentions 437-438, score 555, agg cost 687, depth 707, weight 711, offset 751 and 811; component cluster `size` line 583). |
| 213 | C2 S3: one sentence under each panel header | SHIPPED | `Section` takes a `note` prop (`Explorer.tsx:101-118`), every Section call carries one (e.g. "whether the corpus separates into topics on its own"). |
| 215 | C2 S4: headless screenshot, no overflow at 1500px and narrow | SHIPPED | `90c318f`: "rendering headless at 1500px and 760px and reading the screenshots"; later overflow fix `edbda6b` (scrollW 1310 vs clientW 1280 -> 1280 == 1280). |
| 231 | D1 S1: probe the disk addon catalogue | SHIPPED | `tests/g08-disk-ceiling.ts` (billing/addons candidates plus mandatory controls); `981f530`. |
| 234 | D1 S2: probe docs pages, record documented vs measured | SUPERSEDED | G08 itself has no docs probe. The documented ceiling is in `COMPUTE-DISK.md` section 2 "Types (doc-verified)": max size 16 TB gp3 / 60 TB io2 (`5a08770`, 2026-08-19, compute-disk experiment). Doc-read only, not measured. RUNLOG G08 text does not cross-reference it. |
| 237 | D1 S3: no resize, `status: "info"` | SHIPPED | `g08-disk-ceiling.ts:171` `status: "info"`; header says "Do NOT attempt a resize". |
| 238 | D1 S4: record "not discoverable" as the finding | SHIPPED | RUNLOG "Track D measured findings": "G08 - disk ceiling (unanswered, recorded) ... not discoverable through the Management API". |
| 247 | D2 S1: image-only fixture, verified length, `genre: scanned` | SHIPPED | `lib/fixtures.ts:94-99` slug `jfk-104-10004-10143`, `expectBytes: 415346`, `genre: "scanned"`. |
| 249 | D2 S2: run through same extraction path, expect ~0 chars | SHIPPED | `tests/g09-scanned-pdf-ocr.ts`; RUNLOG: "scanned=0.5 chars/page". |
| 251 | D2 S3: chars/page vs born-digital, a measured threshold | SHIPPED | RUNLOG: born-digital [2710.6, 3241.7] vs scanned 0.5; "documents under ~270 chars/page are image-only". |
| 255 | D2 S4: no OCR pipeline; record OCR required, `plpython3u` absent, threshold | SHIPPED | RUNLOG G09: OCR required, `plpython3u` absent "verified by query not recall". (Later the AU loader did use pdftoppm+tesseract, RUNLOG "Editorial layer + AU corpus"; that was a separate plan item G14.) |
| 264 | D3 S1: depth-3 neighbourhood at concurrency 1, 4, 16, 64 | SHIPPED | `tests/g10-traversal-concurrency.ts:23` `CONCURRENCY_LEVELS = [1, 4, 16, 64]`. |
| 266 | D3 S2: p50/p95, errors, pooler saturation, `instance_size` | SHIPPED | RUNLOG G10: p50 0.29 ms, p95 3 ms, 0 errors / 85 queries; `instance_size` carried by the module. Pooler saturation not separately reported. |
| 268 | D3 S3: record where it degrades | SHIPPED | RUNLOG G10: "No knee on a 2-vCPU medium". Scope caveat: RUNLOG "The fusion run's first real finding" later showed the synthetic 100k/400k graph does not transfer (65,721 ms at depth 3 from a degree-917 hub on the real graph; fixed with set semantics). The G10 statement is correct as scoped to that graph. |
| 270 | D3 S4: update RUNLOG, replace "say nothing about concurrency" text | SHIPPED | Phrase no longer in RUNLOG (only quoted in this plan); G10 findings at RUNLOG "Track D measured findings". The older "Open gaps" list still says G10 is open, but RUNLOG "Demo-readiness review" marks that list superseded. |
| 279 | Loop: `writeScope` adds demo/** and db/** | SHIPPED | `f25d2fd` message: "writeScope widens to demo/src, demo/db, demo/public and db/". Manifest untracked. |
| 281 | Loop: feature sensors g08/g09/g10, `expect: fail` | SHIPPED | `f25d2fd`: "Three new feature sensors (G08, G09, G10), each expect:fail"; `981f530`: "g08/09/10-probe sensors all green". |
| 284 | Loop: guard sensor `demo-builds` | SHIPPED | `f25d2fd`; `f9bcd01` fixed it (was red at baseline: type error in `demo/src/lib/api.ts`). |
| 286 | Loop: guard sensor `rls-enabled` | SHIPPED | `f25d2fd` ("deliberately the one sensor that asserts a VALUE"); proven by hand in `f9bcd01`. |
| 289 | Loop: keep `hygiene`, `no-stubs`, `g-prefix-ids`, `judge` | SHIPPED | `981f530`: "judge PASS on the full diff"; later manifests still run `no-stubs` (`docs/plans/2026-08-14-local-rung-defect-review.md` "no-stubs canary ... verify-sensors caught it"). Manifest untracked, so the other gates are not directly checkable. |
| 290 | Loop: run `loop verify-sensors` before `loop run` | SHIPPED | `f9bcd01`: verify-sensors found `demo-builds` red at baseline and the rls-enabled canary problem; earlier run `cc053a3` ("found five gates that gated nothing"). |
| 302 | Rule: never run `find /` | OBSOLETE | Lesson already recorded in RUNLOG "Method notes worth keeping" (the 40-minute budget incident). `f25d2fd` lists three rules added to the manifest and this is not among them; the manifest is untracked and its loop finished 2026-08-11. Verification limited: could not read the manifest. |
| 304 | Rule: database is remote, query `pg_available_extensions` | OBSOLETE | Same RUNLOG paragraph ("the catalogue was the only possible source of that answer"). Same limits as line 302. |
| 306 | Rule: `\y` not `\b` | SHIPPED | `f25d2fd` message ("Rules absorb ... \y not \b"); also in `06-entities-people-orgs.sql` Step 2 comment. |
| 308 | Rule: `row_number() over ()` beside an SRF, use `WITH ORDINALITY` | SHIPPED | `f25d2fd` message ("row_number() over () assigning 1 to every row beside an SRF"); `WITH ORDINALITY` first appears in `f491827`. |

## Findings outside the checkbox set

- The only live hazard left is line 91: the probe Worker source is an unauthenticated URL fetcher with `workers_dev: true` and no warning. Deleting the deployment closed the exposure; the source can reopen it.
- The documented disk ceiling (16 TB / 60 TB, `COMPUTE-DISK.md`) is not linked from the pdf-corpus-graph RUNLOG, which still reads "unanswered" for G08. Both statements are true (documented vs API-discoverable); a one-line cross-reference would join them.
