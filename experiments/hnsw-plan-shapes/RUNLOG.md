# hnsw-plan-shapes - RUNLOG

Local only: throwaway containers on one Docker Desktop VM, no managed project,
no PAT, no tofu state, no cloud spend. README.md has the question and the
method; this file is the per-run record. Measured values are separated from
what the public documents say; anything not run is labelled "not measured".
Version strings below come from tool output in the run session (`docker info`,
`select version()`, `pg_extension`, the cited pages), not from recall.

## Prior-art ledger (searching-prior-art sweep, 2026-12-03, before any arm was designed)

| store | hits | what it settles |
|---|---|---|
| supabase-lab AGENTS.md and `experiments/*/RUNLOG.md` (`rg -n -i 'hnsw\|ivfflat\|pgvector\|iterative'`) | orioledb RUNLOG (an HNSW index and an ordered query on an OrioleDB table ran without error; the result was not checked); sqlite-edge-compare RUNLOG TD06c-TD06e (pgvector HNSW built in 2855 ms after a load, defaults, `hnsw.ef_search` 40; recall@10 0.95 to 1, ANN and exact p50 over the network 257 to 281 ms); pdf-corpus-graph G05 (30,000 x 1536, HNSW build 6950 ms and query 0.43 ms against IVFFlat 46.13 ms, recall not claimed); the AGENTS.md key-facts blocks that summarise those | nothing about plan shapes, a tenant filter, iterative scans, `pg_stat_statements`, `idx_scan` or `maintenance_work_mem`; all three are index-existence, build-time or end-to-end rows |
| lexicanum (`rg -l -i 'hnsw\|iterative_scan\|ivfflat' ~/lexicanum/src/content/docs`) | `reference/agent-memory-store` (a corpus of 644,030 rows, not a lab module: a selective filter on an HNSW scan returned 2 rows for `LIMIT 10`, iterative scan 1,618 ms against 21 ms for the materialised subset, `hnsw.ef_search` caps the rows returned, an expression index needs the cast repeated verbatim, a parallel build needs `--shm-size`, a build "spilling past a 256 MB `maintenance_work_mem` after 180,983 tuples"); `reference/postgres-entity-graphs` (G05 again); `reference/postgres-redundant-writes` (HNSW expression index and HOT) | the filter and ef_search behaviour was seen on one real corpus with unrecorded plans; this experiment re-measures it on a seeded dataset with the plans recorded. Not re-measured here: the expression-index cast rule and the `--shm-size` failure |
| session history (`search_messages` "hnsw iterative_scan", `search_ledger` "hnsw pgvector plan") | pi sessions of 2026-05-12, 2026-05-14, 2026-07-08, 2026-08-09 and 2026-08-10 quoting the pgvector README (filtered ANN returns fewer rows than `LIMIT`; `hnsw.iterative_scan` since 0.8.0); ledger 0 | recalled documentation only, no measurement |
| board (`vkctl match "hnsw plan shapes"`) | no card on this question | - |
| vendor docs and code | pgvector `README.md` at tag v0.8.0 and `CHANGELOG.md` on master, fetched 2026-12-03 (summarised by the fetch tool, so the quotes below are second-hand): iterative scans since 0.8.0 (`hnsw.iterative_scan` = `strict_order` or `relaxed_order`, `hnsw.max_scan_tuples` default 20,000, `hnsw.scan_mem_multiplier` default 1), "with approximate indexes, filtering is applied after the index is scanned", a 10% filter with `hnsw.ef_search` 40 leaves 4 rows on average, a notice "hnsw graph no longer fits into maintenance_work_mem after 100000 tuples"; Docker Hub tags for `pgvector/pgvector` and `supabase/postgres` read with the OCI tag tool | documented intent; each is labelled doc-cited-not-tested until a module below ran it |
| work stores (chat, wiki, tickets) | not searched: this experiment records platform behaviour in local Docker and nothing in it depends on an external thread | - |

Stores that returned nothing for the exact identifiers `pg_stat_statements.max`
with `dealloc`, `idx_scan` with `REINDEX`, or a MATERIALIZED CTE with a vector
distance: supabase-lab and lexicanum. HP02 and HP03 are therefore not
re-measurements of anything recorded.

## 2026-12-03 - HP00 to HP04 (runs A to H3)

Vantage: Docker Desktop on an Apple-silicon Mac (`docker info`: server 29.10.1,
10 CPUs, 7.7 GB for the VM, linux/aarch64); every image is arm64. The Mac was
shared with other sessions: the host 1-minute load average read between 12.0
and 21.0 at the start of the HP01 loads (the `host_load_1m_at_start` cell),
22.3 at the start of run A, on 10 CPUs. Latency cells are therefore inflated
and noisy; plan shapes, shared-block counts, rows returned and recall do not
depend on load. One container at a time, `--memory 2g`, `--shm-size 1g`,
loopback ports 55471-55479, containers named `lab368-*`, removed by the
module that started them.

Images (public Docker Hub, pinned in `lib/rig.ts` by manifest-list digest,
resolved 2026-12-03 with `docker pull` of the tag):

| key | image | server | pgvector | `effective_cache_size` shipped |
|---|---|---|---|---|
| `pgvector` | `pgvector/pgvector:0.8.7-pg17` | PostgreSQL 17.12 (`17.12-1.pgdg12+1` Debian package, aarch64) | 0.8.7 | 4GB |
| `supabase` | `supabase/postgres:17.12.0.006` | PostgreSQL 17.12 | 0.8.2 | 128MB |

Both run with `shared_buffers=512MB` and `max_connections=50` (flags the rig
adds; the supabase image also gets `log_min_messages=fatal`); every other
setting is the image's own (HP00 lists them). The Supabase image preloads
`pg_stat_statements, pgaudit, plpgsql, plpgsql_check, pg_cron, pg_net,
pgsodium, auto_explain, pg_tle, plan_filter, supabase_vault` and the pgvector
image preloads nothing. HP02 starts the pgvector image with
`shared_preload_libraries=pg_stat_statements`. `17.12.0.006` was the
last entry of the OCI tag listing for `supabase/postgres` sorted by version on
2026-12-03 (stable tags only); whether a hosted project runs that build, or
its pgvector version, was not looked at.

Dataset (`lib/data.ts`, seeded, identical on every load): 100,000 rows x
`vector(384)` in 100 clusters, `pg_table_size` 163,905,536 bytes (a sequential
scan reads 20,000 blocks of 8 kB),
B-tree on `tenant` 729,088 bytes, one HNSW index `items_hnsw`
(`vector_cosine_ops`, pgvector defaults m=16, ef_construction=64) of
204,808,192 bytes. Columns `tenant` (independent of the embedding: tenant 0
holds 30,000 rows, tenants 1 to 9 hold 4,000, tenants 10 to 49 hold 850) and
`tenant_c` (a tenant's rows are whole clusters). Query vectors: 12 per set,
held out from the table. Recall@10 is against an exact scan of the same filter
(`enable_indexscan` and `enable_bitmapscan` off). The vectors are synthetic;
recall describes this data.

Runs (redacted copies in `out/2026-12-03/`, each with its `.facts.md`):

| run | stamp | modules | note |
|---|---|---|---|
| A | `run-2026-12-03T06-21-13-805Z` | HP00 to HP04 | the full run; 138 results, 20.6 minutes |
| B | `run-2026-12-03T06-42-07-131Z` | HP01, both images | a second load of the dataset |
| C | `run-2026-12-03T06-43-34-337Z` | HP01, both images | third |
| E1 | `run-2026-12-03T06-45-06-159Z` | HP01, pgvector image, `HPL_ECS=128MB` | effective_cache_size set to the Supabase image's value |
| E2 | `run-2026-12-03T06-45-44-747Z` | HP01, supabase image, `HPL_ECS=4GB` | set to the pgvector image's value |
| D | `run-2026-12-03T06-46-21-869Z` | HP02, HP03 | the two modules again, with HP02d and the `stats_reset` cells added |
| G1, G2 | `run-2026-12-03T06-48-44-426Z`, `run-2026-12-03T06-50-14-164Z` | HP01, both images | adds the ANALYZE share-estimate cells |
| H1, H2, H3 | `run-2026-12-03T06-51-50-472Z`, `run-2026-12-03T06-52-39-481Z`, `run-2026-12-03T06-53-26-837Z` | HP01, pgvector image | same |

Every result is `info`; the module records, it does not judge. Smoke runs
earlier the same day (one HP00 plus HP01 run, one HP02 run that failed
because the module deallocated the driver's named statement, and standalone
scripts for HP02 to HP04 outside the harness) are in the gitignored
`evidence/` and not quoted. The artifact's `labCommit` is the repository HEAD
under the run (this experiment was uncommitted), and its `region` field is the
harness default; neither says anything about the run. Timing protocol (HP01):
per arm and query vector one discarded warm-up run and one `EXPLAIN (ANALYZE,
BUFFERS, TIMING OFF)`, then 5 timed passes over all arms in a rotating order;
`wall_ms_p50_passes` is the median over the 12 query vectors for each pass,
shown as median (min-max) of the 5 passes. The tables below give the range of
that median over the loads.

### HP00 - what the images are (run A)

| | pgvector image | supabase image |
|---|---|---|
| server_version | 17.12 (Debian 17.12-1.pgdg12+1) | 17.12 |
| pgvector available / installed | 0.8.7 / 0.8.7 | 0.8.2 / 0.8.2 |
| `vector.so` md5 (first 12) | ac976ffafd3b | a85fec9fb097 |
| `hnsw.ef_search`, `hnsw.iterative_scan` | 40, off | 40, off |
| `hnsw.max_scan_tuples`, `hnsw.scan_mem_multiplier` | 20000, 1 | 20000, 1 |
| `ivfflat.probes`, `ivfflat.iterative_scan`, `ivfflat.max_probes` | 1, off, 32768 | 1, off, 32768 |
| `maintenance_work_mem`, `work_mem` | 64MB, 4MB | 64MB, 4MB |
| `effective_cache_size` | 4GB | 128MB |
| `jit`, `max_parallel_workers_per_gather`, `max_parallel_maintenance_workers` | on, 2, 2 | on, 2, 2 |
| `track_activity_query_size` | 1kB | 1kB |
| `pg_stat_statements.max` when loaded | (not loaded) | 5000 |

Documented and now run: the iterative-scan settings exist from pgvector 0.8.0
(README at v0.8.0, read second-hand through a summarising fetch tool); both
images, at 0.8.2 and 0.8.7, have all of them with the documented defaults
(`hnsw.max_scan_tuples` 20,000, `hnsw.scan_mem_multiplier` 1).

### HP01 - plan shapes

Arm keys. Unfiltered, one global HNSW index, `LIMIT 10`:

| key | statement shape |
|---|---|
| S1 | `ORDER BY embedding <=> $1 LIMIT 10` |
| S2 | `WITH x AS MATERIALIZED (SELECT id, embedding <=> $1 AS d FROM items) SELECT id FROM x ORDER BY d LIMIT 10` |
| S3 | the same with `NOT MATERIALIZED` |
| S4 | `SELECT id FROM (SELECT id, embedding <=> $1 AS d FROM items) s ORDER BY d LIMIT 10` |
| S5 | S4 with `OFFSET 0` in the subquery |
| S6 | `WITH x AS MATERIALIZED (SELECT id FROM items ORDER BY embedding <=> $1 LIMIT 10) SELECT id FROM x` |
| S7 | `ORDER BY 1 - (embedding <=> $1) DESC LIMIT 10` |
| S8 | `WHERE embedding <=> $1 < 0.6 ORDER BY embedding <=> $1 LIMIT 10` |
| S9 | S1 as `PREPARE`, `plan_cache_mode = force_generic_plan` |
| S10 | S1 with `LIMIT $2` bound over the extended protocol |
| S11 | S1 with `LIMIT $2` as `PREPARE`, `force_generic_plan` |

Filtered, one global HNSW index plus the B-tree, `tenant = n` written as a
literal; n is 0 (`t0`, 30% of rows), 1 (`t1`, 4%) or 10 (`t10`, 0.85%). `c`
arms filter `tenant_c` and use queries from the tenant's own clusters:

| key | statement shape |
|---|---|
| F1, F1c | `WHERE tenant = n ORDER BY embedding <=> $1 LIMIT 10`, planner's choice |
| F2, F2c | with `hnsw.iterative_scan = strict_order` |
| F3, F3c | with `hnsw.iterative_scan = relaxed_order` |
| F4, F4c | with `hnsw.ef_search = 200` |
| F5 | filtered MATERIALIZED CTE with the distance column, `ORDER BY d` outside |

After `CREATE INDEX ... USING hnsw ... WHERE tenant = n` for n = 0, 1 and 10
(built 2,152, 501 and 166 ms in run A on the pgvector image, 61,448,192,
8,200,192 and 1,753,088 bytes):

| key | statement shape |
|---|---|
| F6 | as F1, tenant as a literal |
| F7 | `WHERE tenant = $2` bound over the extended protocol (custom plan) |
| F8 | `WHERE tenant = $2` as `PREPARE`, `force_generic_plan` |

Table for the pgvector image, 8 loads (A, B, C, G1, G2, H1, H2, H3). "HNSW
index used" is the plan of all 12 query vectors, one letter per load in that
order (Y: every vector used an HNSW index, N: none did; no load mixed). "Short
answers" is the number of the 12 query vectors that returned fewer than 10
rows, per load, or 0 when it was 0 in every load. Wall time is the median over
12 vectors, range of that median over the loads; the host load and the 5
passes are in the artifact. Blocks are `Shared Hit Blocks` plus `Shared Read
Blocks` of the top plan node in the EXPLAIN pass.

| arm | HNSW index used per load (Y/N, 8 loads) | index scanned | short answers per load | recall@10 mean (range) | wall p50 ms (range) | shared blocks p50 (range) |
|---|---|---|---|---|---|---|
| S1 | YYYYYYYY | hnsw | 0 | 0.842-0.933 | 1.06-1.6 | 778-810 |
| S2 | NNNNNNNN | none | 0 | 1 | 21.55-27.76 | 20000 |
| S3 | YYYYYYYY | hnsw | 0 | 0.842-0.933 | 1.07-1.62 | 778-810 |
| S4 | YYYYYYYY | hnsw | 0 | 0.842-0.933 | 1.02-1.59 | 778-810 |
| S5 | NNNNNNNN | none | 0 | 1 | 17.21-21.63 | 20000 |
| S6 | YYYYYYYY | hnsw | 0 | 0.842-0.933 | 1.07-1.7 | 778-810 |
| S7 | NNNNNNNN | none | 0 | 1 | 12.3-16.24 | 20112 |
| S8 | YYYYYYYY | hnsw | 0/0/0/0/0/1/0/1 | 0.842-0.933 | 1.05-1.5 | 778-810 |
| S9 | YYYYYYYY | hnsw | 0 | 0.842-0.933 | 0.97-1.52 | 778-810 |
| S10 | YYYYYYYY | hnsw | 0 | 0.842-0.933 | 0.96-1.56 | 778-810 |
| S11 | YYYYYYYY | hnsw | 0 | 0.842-0.933 | 0.89-1.44 | 778-810 |
| F1-t0 | YYYYYYYY | hnsw | 2/1/2/2/2/2/2/3 | 0.825-0.95 | 0.97-1.46 | 798-827 |
| F2-t0 | YYYYYYYY | hnsw | 0 | 0.833-0.958 | 1.06-1.44 | 807-831 |
| F3-t0 | YYYYYYYY | hnsw | 0 | 0.842-0.967 | 1-1.43 | 807-831 |
| F4-t0 | YYYYYYYY | hnsw | 0 | 0.992-1 | 1.4-2.09 | 1301-1334 |
| F5-t0 | NNNNNNNN | none | 0 | 1 | 11.52-16.16 | 20000 |
| F1c-t0 | YYYYYYYY | hnsw | 0/0/1/0/0/0/0/1 | 0.858-0.958 | 1.04-1.41 | 767-784 |
| F2c-t0 | YYYYYYYY | hnsw | 0 | 0.858-0.958 | 0.95-1.43 | 767-789 |
| F3c-t0 | YYYYYYYY | hnsw | 0 | 0.858-0.958 | 0.93-1.37 | 767-789 |
| F4c-t0 | YYYYYYYY | hnsw | 0 | 0.983-1 | 1.3-2.04 | 1285-1295 |
| F1-t1 | YYYYYYYY | hnsw | 12/12/12/12/12/12/12/12 | 0.133-0.167 | 1.02-1.62 | 808-840 |
| F2-t1 | YYYYYYYY | hnsw | 0 | 0.892-0.983 | 1.69-2.56 | 1621-1788 |
| F3-t1 | YYYYYYYY | hnsw | 0 | 0.942-1 | 1.71-2.74 | 1630-1789 |
| F4-t1 | YYYYYYYY | hnsw | 10/10/10/10/10/10/10/10 | 0.683-0.7 | 1.53-2.54 | 1468-1500 |
| F5-t1 | NNNNNNNN | tenant_idx | 0 | 1 | 2.94-5.22 | 3705 |
| F1c-t1 | YYYYYYYY | hnsw | 2/1/0/0/0/1/2/0 | 0.792-0.958 | 0.97-1.43 | 777-796 |
| F2c-t1 | YYYYYYYY | hnsw | 0 | 0.792-0.958 | 0.85-1.46 | 779-796 |
| F3c-t1 | YYYYYYYY | hnsw | 0 | 0.9-0.967 | 0.84-1.55 | 779-796 |
| F4c-t1 | YYYYYYYY | hnsw | 0/1/0/0/0/0/1/0 | 0.908-1 | 1.26-1.92 | 1284-1295 |
| F1-t10 | NYYNNYYN | tenant_idx ; hnsw | 0/12/12/0/0/12/12/0 | 0.017-1 | 0.84-1.54 | 808-837 |
| F2-t10 | NYYNNYYN | tenant_idx ; hnsw | 0 | 0.808-1 | 0.82-5.07 | 837-5019 |
| F3-t10 | NYYNNYYN | tenant_idx ; hnsw | 0 | 0.892-1 | 0.81-4.8 | 837-4784 |
| F4-t10 | NNNNNNNN | tenant_idx | 0 | 1 | 0.77-1.2 | 837 |
| F5-t10 | NNNNNNNN | tenant_idx | 0 | 1 | 0.75-1.25 | 837 |
| F1c-t10 | YYYYYYYY | hnsw | 0/1/0/0/0/0/1/2 | 0.825-0.983 | 0.72-1.19 | 753-796 |
| F2c-t10 | YYYYYYYY | hnsw | 0/1/0/0/0/0/1/2 | 0.825-0.983 | 0.79-1.37 | 753-816 |
| F3c-t10 | YYYYYYYY | hnsw | 0 | 0.9-0.983 | 0.76-1.14 | 753-816 |
| F4c-t10 | NNNNNNNN | tenant_c_idx | 0 | 1 | 0.84-1.58 | 1003 |
| F6-t0 | YYYYYYYY | hnsw_t0 | 0 | 1 | 0.65-1.18 | 436-460 |
| F7-t0 | YYYYYYYY | hnsw_t0 | 0 | 1 | 0.62-1 | 436-460 |
| F8-t0 | YYYYYYYY | hnsw | 2/1/2/2/2/2/2/3 | 0.825-0.95 | 0.93-1.5 | 798-827 |
| F6-t1 | YYYYYYYY | hnsw_t1 | 0 | 1 | 0.51-0.96 | 369-384 |
| F7-t1 | YYYYYYYY | hnsw_t1 | 0 | 1 | 0.51-0.76 | 369-384 |
| F8-t1 | YYYYYYYY | hnsw | 12/12/12/12/12/12/12/12 | 0.133-0.167 | 0.91-1.33 | 808-840 |
| F6-t10 | YYYYYYYY | hnsw_t10 | 0 | 0.992 | 0.5-0.85 | 610-618 |
| F7-t10 | YYYYYYYY | hnsw_t10 | 0 | 0.992 | 0.51-0.77 | 610-618 |
| F8-t10 | YYYYYYYY | hnsw | 12/12/12/12/12/12/12/12 | 0.017-0.033 | 0.97-1.31 | 808-840 |

What the table says, pgvector image (each reading names its arms and loads):

- Unfiltered shapes. S1, S3, S4, S6, S8, S9, S10 and S11 used `items_hnsw` in
  8 of 8 loads. S2 (the MATERIALIZED CTE with the distance in its select list),
  S5 (`OFFSET 0`) and S7 (`1 - distance`) used no index in 8 of 8 loads. The
  S2 plan is `Limit > [Seq Scan | Sort > CTE Scan]`: a sequential scan of the
  whole heap inside the CTE (`Buffers: shared hit=20000`, `temp written=317`
  in the run A EXPLAIN text), then a top-N sort over 100,000 rows. S5 is `Limit
  > Sort > Seq Scan` and S7 is `Limit > Gather Merge > Sort > Seq Scan`. The
  keyword is not what removes the index: S6, also MATERIALIZED, used it, and
  S3 (NOT MATERIALIZED) and S4 (no CTE) used it. What S2, S5 and S7 share is a
  distance computed for every row before the `ORDER BY ... LIMIT` can reach the
  index (a CTE fence, an `OFFSET 0` fence, an expression over the distance).
  A CTE with no keyword, referenced once, was not run.
- Cost of losing the index at 100,000 rows. Median wall time over 12 vectors:
  S1 1.06 to 1.6 ms across the 8 loads, S2 21.55 to 27.76 ms; per load the S2
  median is 16.5 to 21.9 times the S1 median (computed from the 8 artifacts).
  S2 reads 20,000 blocks against about 800 for S1. All 20,000 were shared
  hits in the run A EXPLAIN text, so this is a CPU-bound cost on a warm cache
  (100,000 distance computations in one process). It grows with the table and
  would add reads on a cold or small cache; neither was measured.
- Recall of the indexed shapes: 0.842 to 0.933 mean recall@10 over 12 vectors,
  a different value per load (each load builds a new graph); the index-free
  shapes score 1 because they are exact. The lowest single-vector recall@10
  among the 12 vectors in S1 was 0.8 in 6 of the 8 loads and 0 in loads H1 and
  H3 (one vector whose 10 results shared nothing with the exact top 10).
- Filter on one global index, independent tenant column (F1, `tenant = n`
  literal, `LIMIT 10`, `hnsw.ef_search` 40). t0 (30%): HNSW in 8 of 8 loads,
  1 to 3 of 12 vectors returned fewer than 10 rows (mean rows per vector 9.67
  to 9.92), a median of 18 to 19 rows discarded by the index filter per query,
  recall@10 0.825 to 0.95. t1 (4%): HNSW in 8 of 8 loads, every one of the 12
  vectors returned fewer than 10 rows, mean rows per vector 1.5 to 1.75,
  recall@10 0.133 to 0.167, a median of 38 to 39 discarded by the filter. The pgvector README's rule of thumb (rows kept =
  `ef_search` x the share of rows the filter matches) predicts 12, 1.6 and
  0.34 rows for 30%, 4% and 0.85% of rows; measured means 9.67 to 9.92 (the
  limit is 10), 1.5 to 1.75 and 0.17 to 0.33 (t10 on the HNSW plan, loads B,
  C, H1, H2).
- t10 (0.85%) has no stable plan. F1-t10 used the B-tree `items_tenant_idx`
  (exact, `Limit > Sort > Bitmap Heap Scan`, 10 rows, recall 1, p50 0.84 to 1.54
  ms) in loads A, G1, G2 and H3 and the HNSW index in loads B, C, H1 and H2,
  where all 12 vectors returned fewer than 10 rows (mean rows 0.17 to 0.33,
  recall@10 0.017 to 0.033). The loads are the same data and the same SQL.
  The estimated share of tenant 10 that ANALYZE stored (`pg_stats`
  `most_common_freqs`; the true share is 0.0085) was recorded in the last five
  loads: 0.00823 (G1) and 0.00833 (G2) and 0.00793 (H3) gave the B-tree;
  0.00863 (H1) and 0.00873 (H2) gave HNSW. That separates the five loads
  without overlap; it is five points from uncontrolled loads, so the reading
  "the plan flips with the ANALYZE sample's estimate of the filter share" is a
  fit, not an isolated cause. The same SQL returning exact rows in one load and
  0.2 rows on average in the next is measured.
- Iterative scan (F2 strict_order, F3 relaxed_order). t1: 12 of 12 vectors
  return 10 rows in 8 of 8 loads, recall@10 0.892 to 0.983 (strict) and 0.942
  to 1 (relaxed), a median of 219 to 252 (strict) and 228 to 256 (relaxed)
  rows discarded by the filter per query, 1,621 to 1,789 shared blocks against
  808 to 840 for F1, wall p50 1.69 to 2.74 ms against 1.02 to 1.62 ms. On the
  B-tree plan for t10 (loads A, G1, G2, H3) the setting changes nothing: F2-t10
  and F3-t10 took the same plan and 837 blocks as F1-t10. On the HNSW plan for
  t10 (loads B, C, H1, H2) F2 and F3 return 10 rows for all 12 vectors and read
  4,449 to 5,019 blocks at wall p50 3.9 to 5.07 ms, recall@10 0.808 to 0.875
  (strict) and 0.892 to 0.917 (relaxed), against 837 blocks, recall 1 and about
  0.8 to 1.3 ms for the B-tree plan. Recall under iterative scan is not 1: the
  index is approximate.
- `hnsw.ef_search = 200` (F4). t0: recall 0.992 to 1, about 1,300 blocks. t1:
  still HNSW, 10 of 12 vectors short, mean rows 6.83 to 7, recall 0.683 to
  0.7. t10: the planner used the B-tree in 8 of 8 loads, including the loads
  where F1 had chosen HNSW, so raising `ef_search` changed the plan.
- MATERIALIZED CTE with the filter (F5): exact (recall 1), no HNSW index.
  t0: a sequential scan of 20,000 blocks, 11.52 to 16.16 ms. t1 and t10: the
  tenant B-tree (`items_tenant_idx`), 3,705 blocks and 2.94 to 5.22 ms for
  t1, 837 blocks and 0.75 to 1.25 ms for t10. The filter shrinks what the
  fence has to compute, which is why this shape was exact and fast for small
  tenants and 10.8 to 13.5 times slower than F1 (per-load ratio of the wall
  medians) for the 30% tenant.
- Correlated tenant (`c` arms; a tenant's queries come from its own
  clusters). Fewer short answers and higher recall than the independent
  column for the same share: F1c-t1 0 to 2 of 12 vectors short, recall 0.792
  to 0.958. Not clean: in some loads 1 to 2 vectors returned fewer than 10
  rows or none of the exact top 10 although the query sits inside the
  tenant's own cluster. F2c-t1 (strict) had the same mean recall as F1c-t1 in
  loads A, B and C (0.792, 0.875, 0.95); F3c-t1 (relaxed) was higher in A and B
  (0.9, 0.95). Why was not examined; clustered synthetic data with sparse
  links between clusters is one reading, not tested.
- Partial indexes (F6 literal tenant, F7 bound tenant parameter, custom
  plan). The matching partial index (`items_hnsw_t0`, `_t1`, `_t10`) was the
  only index scanned in 8 of 8 loads, 0 short answers, recall@10 1 for t0
  and t1 and 0.992 for t10, 369 to 618 blocks, wall p50 0.5 to 1.18 ms. F8
  (the same statement as PREPARE with `force_generic_plan`) did not use the
  partial index: it scanned `items_hnsw` with the filter after the scan and
  reproduced F1's short answers (t1: 12 of 12 vectors short, recall 0.133
  to 0.167; t10: 12 of 12 short, recall 0.017 to 0.033).
- Named PREPARE under the default `plan_cache_mode` (`HP01-auto-<img>`, tenant
  10, 12 executions of one statement with one vector): all 12 executions
  scanned `items_hnsw_t10`; no switch to a generic plan within 12 executions
  in any of the 8 pgvector-image loads or in run A on the supabase image.
  Executions 13 onward were not run.
- Index size, 50 partial indexes against one global index: see HP03b below.

Table for the supabase image (`effective_cache_size` 128MB as shipped), 5
loads (A, B, C, G1, G2). Same columns:

| arm | HNSW index used per load (Y/N, 5 loads) | index scanned | short answers per load | recall@10 mean (range) | wall p50 ms (range) | shared blocks p50 (range) |
|---|---|---|---|---|---|---|
| S1 | YYYYY | hnsw | 0 | 0.908-0.933 | 0.98-1.52 | 775-788 |
| S2 | NNNNN | none | 0 | 1 | 22.7-25.57 | 20000 |
| S3 | YYYYY | hnsw | 0 | 0.908-0.933 | 1.07-1.42 | 775-788 |
| S4 | YYYYY | hnsw | 0 | 0.908-0.933 | 1-1.34 | 775-788 |
| S5 | NNNNN | none | 0 | 1 | 18.23-23.95 | 20000 |
| S6 | YYYYY | hnsw | 0 | 0.908-0.933 | 1.07-1.46 | 775-788 |
| S7 | NNNNN | none | 0 | 1 | 12.86-18.72 | 20112 |
| S8 | YYYYY | hnsw | 0 | 0.908-0.933 | 1-1.4 | 775-788 |
| S9 | YYYYY | hnsw | 0 | 0.908-0.933 | 0.99-1.37 | 775-788 |
| S10 | YYYYY | hnsw | 0 | 0.908-0.933 | 1.01-1.3 | 775-788 |
| S11 | NNNNN | none | 0 | 1 | 12.09-16.4 | 20114 |
| F1-t0 | YYYYY | hnsw | 2/2/2/2/2 | 0.925-0.942 | 1.09-1.3 | 797-805 |
| F2-t0 | YYYYY | hnsw | 0 | 0.933-0.95 | 1.09-1.31 | 798-816 |
| F3-t0 | YYYYY | hnsw | 0 | 0.942-0.958 | 1.1-1.42 | 798-816 |
| F4-t0 | YYYYY | hnsw | 0 | 0.983-1 | 1.49-1.83 | 1305-1319 |
| F5-t0 | NNNNN | none | 0 | 1 | 14.13-17.42 | 20000 |
| F1c-t0 | YYYYY | hnsw | 1/0/0/0/1 | 0.858-0.958 | 0.99-1.25 | 765-781 |
| F2c-t0 | YYYYY | hnsw | 0 | 0.858-0.958 | 1-1.32 | 765-789 |
| F3c-t0 | YYYYY | hnsw | 0 | 0.858-0.958 | 0.96-1.2 | 765-789 |
| F4c-t0 | YYYYY | hnsw | 0 | 0.908-1 | 1.29-1.64 | 1282-1292 |
| F1-t1 | YYYYY | hnsw | 12/12/12/12/12 | 0.167 | 1.03-1.21 | 805-818 |
| F2-t1 | YYYYY | hnsw | 0 | 0.975-0.983 | 1.74-2.01 | 1618-1737 |
| F3-t1 | YYYYY | hnsw | 0 | 1 | 1.74-2.57 | 1619-1743 |
| F4-t1 | YYYYY | hnsw | 10/10/10/10/10 | 0.7 | 1.54-1.89 | 1466-1486 |
| F5-t1 | NNNNN | tenant_idx | 0 | 1 | 3.11-4.26 | 3705 |
| F1c-t1 | YYYYY | hnsw | 0/1/0/0/0 | 0.875-0.958 | 0.99-1.28 | 780-794 |
| F2c-t1 | YYYYY | hnsw | 0 | 0.875-0.958 | 0.85-1.27 | 780-794 |
| F3c-t1 | YYYYY | hnsw | 0 | 0.933-0.958 | 0.82-1.37 | 780-794 |
| F4c-t1 | YYYYY | hnsw | 0 | 0.983-1 | 1.3-1.86 | 1281-1306 |
| F1-t10 | NNNNN | tenant_idx | 0 | 1 | 0.75-1.37 | 837 |
| F2-t10 | NNNNN | tenant_idx | 0 | 1 | 0.71-1.01 | 837 |
| F3-t10 | NNNNN | tenant_idx | 0 | 1 | 0.7-1.57 | 837 |
| F4-t10 | NNNNN | tenant_idx | 0 | 1 | 0.72-1.2 | 837 |
| F5-t10 | NNNNN | tenant_idx | 0 | 1 | 0.78-1.19 | 837 |
| F1c-t10 | NNNNN | tenant_c_idx | 0 | 1 | 0.92-1.55 | 1003 |
| F2c-t10 | NNNNN | tenant_c_idx | 0 | 1 | 0.82-1.45 | 1003 |
| F3c-t10 | NNNNN | tenant_c_idx | 0 | 1 | 0.82-1.48 | 1003 |
| F4c-t10 | NNNNN | tenant_c_idx | 0 | 1 | 0.8-1.68 | 1003 |
| F6-t0 | YYYYY | hnsw_t0 | 0 | 0.917-1 | 0.75-0.97 | 436-442 |
| F7-t0 | YYYYY | hnsw_t0 | 0 | 0.917-1 | 0.72-0.86 | 436-442 |
| F8-t0 | YYYYY | hnsw | 2/2/2/2/2 | 0.925-0.942 | 0.99-1.32 | 797-805 |
| F6-t1 | YYYYY | hnsw_t1 | 0 | 1 | 0.67-0.84 | 370-396 |
| F7-t1 | YYYYY | hnsw_t1 | 0 | 1 | 0.6-0.73 | 370-396 |
| F8-t1 | YYYYY | hnsw | 12/12/12/12/12 | 0.167 | 1.01-1.25 | 805-818 |
| F6-t10 | YYYYY | hnsw_t10 | 0 | 0.992 | 0.55-0.77 | 608-615 |
| F7-t10 | YYYYY | hnsw_t10 | 0 | 0.992 | 0.54-0.73 | 608-615 |
| F8-t10 | YYYYY | hnsw | 12/12/12/12/12 | 0.025-0.033 | 1.03-1.26 | 805-818 |

What the supabase-image table says, against the pgvector image:

- The same shapes use and do not use the index (S1 to S10 identical, S2, S5
  and S7 with no index), the same filtered arms short-answer (F1-t1: 12 of 12
  vectors in 5 of 5 loads; F8-t1 and F8-t10 likewise), and the partial index
  arms behave alike (F6, F7 use the matching partial index, F8 does not).
- Two differences, both in 5 of 5 loads. S11 (`LIMIT $2` under a generic plan)
  used no index on the supabase image (`Limit > Gather Merge > Sort > Seq
  Scan`, 20,114 blocks, wall p50 12.09 to 16.4 ms) and used `items_hnsw` on
  the pgvector image. And the planner took the B-tree for t10 in the
  `tenant_c` arms (F1c-t10 to F4c-t10: `items_tenant_c_idx`) and in F1-t10 in
  5 of 5 loads, where the pgvector image took HNSW for F1c-t10 in 8 of 8 loads.
- The two images differ in pgvector (0.8.2 against 0.8.7) and in
  `effective_cache_size` (128MB against 4GB). Runs E1 and E2 swap the second
  setting. E1, pgvector image at 128MB: S11 used no index (`none`), F1c-t10 used
  `items_tenant_c_idx`, S9 used HNSW. E2, supabase image at 4GB: S11 used
  `items_hnsw` and F1c-t10 used `items_hnsw` (0 short answers, recall 0.975).
  Both differences follow the setting in both directions. One load each:
  the claim is that `effective_cache_size` moves them, not that the pgvector
  version has no effect, and a version effect on other arms was not looked for.
  Why a generic-plan `LIMIT $2` plan depends on `effective_cache_size` was not
  examined.

Not run in HP01: a cold cache (the heap is shared hits throughout), a table
larger than `shared_buffers`, concurrent clients, `hnsw.max_scan_tuples` and
`hnsw.scan_mem_multiplier` other than their defaults, `LIMIT` other than 10,
an expression index on a cast (prior art: lexicanum agent-memory-store), a
CTE with no keyword, partitioning per tenant, `halfvec`, IVFFlat.

### HP02 - pg_stat_statements, pg_stat_activity, the server log (run D, run A agrees)

pgvector image, `shared_preload_libraries=pg_stat_statements`,
`pg_stat_statements.max=100`, `track_planning=on`, table of the first 20,000
rows with an HNSW index. PostgreSQL 17.12: the constant-list squashing of
PostgreSQL 18 is not in play.

HP02a: 200 executions per form (20 vectors x 10), `pg_stat_statements_reset()`
before each, 3 rounds in a rotating order. `entries` counts rows of the view
for the form's statements (the module's own probes excluded); times are the
view's `mean_plan_time` and `mean_exec_time` and the client wall time per call,
median (min-max) over the 3 rounds.

| form | entries | stored text (chars) | text file bytes | plan ms | exec ms | wall ms per call |
|---|---|---|---|---|---|---|
| `$1`, unnamed (extended protocol) | 1 | 55 | 238 | 0.017 (0.015-0.023) | 0.238 (0.236-0.311) | 0.693 (0.66-0.879) |
| `$1`, named prepared statement | 1 | 55 | 238 | 0.012 (0.012-0.012) | 0.238 (0.224-0.353) | 0.644 (0.596-1.147) |
| `'[...]'` string literal | 1 | 55 | 238 | 0.015 (0.014-0.036) | 0.261 (0.228-0.368) | 0.719 (0.667-1.373) |
| `'[...]'::vector` | 1 | 63 | 246 | 0.016 (0.014-0.033) | 0.248 (0.226-0.373) | 0.737 (0.6-1.222) |
| `(ARRAY[n, n, ...]::real[])::vector` | 6 | 1,891 | 11,534 | 0.113 (0.099-0.154) | 0.236 (0.221-0.254) | 0.884 (0.771-0.997) |
| literal in a MATERIALIZED CTE | 1 | 105 | 288 | 0.033 (0.023-0.035) | 4.192 (4.001-5.081) | 5.123 (4.617-6.35) |
| `PREPARE` once, `EXECUTE p('[...]')` | 1 | 72 | 269 | 0.014 (0.013-0.052) | 0.249 (0.223-0.303) | 0.69 (0.569-0.787) |
| `EXPLAIN (ANALYZE) ... '[...]'` | 1 | 85 | 268 | n/a | 0.296 (0.252-0.37) | 0.771 (0.642-1.023) |
| `DECLARE c CURSOR FOR ... '[...]'`, `CLOSE` | 2 | 11 to 80 | 288 | n/a | 0.014 (0.01-0.025) | 1.476 (1.174-1.906) |

- A string literal, a cast literal, a literal in a CTE, `EXECUTE` with a
  literal, `EXPLAIN` and `DECLARE CURSOR` each gave 1 entry for 200 calls
  (the cursor form gave 2: the DECLARE and the CLOSE), with the embedding
  replaced by `$1` in the stored text (`embedding_digits_in_stored_query` no
  in every row). Stored text is 55 to 105 chars, the same order as the bound
  parameter form (55). In run A the same rows read 1 entry each. A literal
  embedding therefore did not multiply entries and did not put its digits
  into `pg_stat_statements`.
- The `ARRAY[...]` form gave 6 entries for 200 calls, with a single stored
  text of 1,891 chars (`ARRAY[$1,$2,$3,...`) and a text file 11,534 bytes
  against 238. HP02d isolates why: over the same 20 vectors, array elements
  written with a decimal point everywhere gave 1 entry; one integer-formatted
  element (`0`) at a different position per vector gave 20 entries; the
  shortest-representation formatting used in HP02a gave 6, equal to the 6
  distinct sets of integer-formatted element positions among the 20 vectors.
  Entries here follow the pattern of integer against decimal constants, and
  one stored text hides that the entries differ. Planning cost of the array
  form is higher: mean plan 0.099 to 0.154 ms against 0.012 to 0.052 for the
  other forms; the execution mean is the same.
- Bound against literal cost: unnamed parameter, string literal and cast
  literal had wall medians 0.693, 0.719 and 0.737 ms with ranges that overlap
  (0.66 to 1.373 ms across them); no difference is measured. A named
  statement 0.644 ms (0.596-1.147) overlaps too.
- `pg_stat_activity.query` for a statement blocked behind a table lock
  (HP02b, `track_activity_query_size` 1kB): the bound-parameter statement
  shows 55 chars (the vector travels as a bound value of 2,841 chars and is
  not in the view); the string-literal statement of 2,896 chars shows 1,023
  chars. So a monitor reading `pg_stat_activity` sees a truncated literal and
  no parameter value.
- Server log under `log_min_duration_statement = 0`: both forms put the whole
  vector in the log. The longest `duration: ... statement:` / `execute`
  line was 2,966 chars, and the longest `DETAIL: parameters: $1 = '[...'`
  line (the parameter form) 2,902 chars (`log_parameter_max_length` -1, the
  default, logs values in full). The cells `log_lines_mentioning_form_*` in the artifact count the
  `SET application_name` statement and carry no information.

HP02c, eviction at `pg_stat_statements.max` = 100 (the step rows are run A;
run D ends at the same values: `dealloc` 31, 97 view rows, the 1,260-call and
3-call statements present, the 1-call statement evicted):

| step | measured |
|---|---|
| 100 statements that differ only in a column alias | 1 entry (aliases are not part of the statement identity) |
| a statement run 1,260 times, one run 3 times, one run once, then 400 statements each run once (`WHERE tenant IN (<i constants>)`, i = 1 to 400; PostgreSQL 17 keeps one entry per list length) | after 50 distinct: 57 view rows, `dealloc` 0; after 100: 97 rows, `dealloc` 1; after 150: `dealloc` 6; after 200: 11; after 300: 21; after 400: 31, 97 rows |
| the statement run 1,260 times | present at every step, `calls` 1,260 |
| the statement run 3 times | present at every step, `calls` 3 |
| the statement run once | present at 150 distinct, evicted at 200 and after |

`dealloc` is `pg_stat_statements_info.dealloc`, the count of sweeps that
dropped entries. The statements run 1,260 and 3 times survived 400 one-call
statements; the statement run once did not, and its row is gone from the view
(the module did not read what an evicted statement's later re-entry shows).
A nonzero `dealloc` therefore means some statements have no row: 31 sweeps
here. Whether `pg_stat_statements.max` can be changed on a hosted project was
not checked.

### HP03 - idx_scan (run A; run D, the same module again, gave the same counters and OIDs)

pgvector image, full dataset, `items_hnsw`, `items_tenant_idx`,
`items_tenant_c_idx` and 50 partial indexes `items_hnsw_t0` to `items_hnsw_t49`
(`WHERE tenant = n`). Counters read from a second connection after the
workload connection ran `pg_stat_force_next_flush()`.

HP03a, 20 executions per shape, delta of `idx_scan` per index:

| shape | delta |
|---|---|
| S1 plain | `items_hnsw` +20 |
| S3 NOT MATERIALIZED CTE | `items_hnsw` +20 |
| S2 MATERIALIZED CTE with the distance column | none |
| S5 `OFFSET 0` subquery | none |
| S7 `1 - distance` | none |
| T1 tenant as a literal (tenants 0 to 9, 2 vectors each) | `items_hnsw_t0` to `items_hnsw_t9` +2 each, nothing else |
| T2 tenant as a bound parameter, custom plan | the same: t0 to t9 +2 each |
| T3 tenant parameter, `force_generic_plan` | `items_hnsw` +20, no partial index |
| X1 `EXPLAIN` without ANALYZE of S1 | none |
| X2 `EXPLAIN (ANALYZE)` of S1 | `items_hnsw` +20 |

A shape that cannot use the index leaves `idx_scan` unchanged, so an index
that serves such queries and no others reads `idx_scan` 0 while the table is
being searched by sequential scan (S2, S5, S7). Plain `EXPLAIN` does not count
a scan; `EXPLAIN ANALYZE` does.

HP03b, after the HP03a workload: 10 of the 50 partial indexes (t0 to t9) had
`idx_scan` > 0, 40 had 0. Sizes: the 10 scanned 135,249,920 bytes, the 40
never scanned 70,123,520 bytes, all 50 together 205,373,440 bytes, against
204,808,192 bytes for the one global index (`idx_scan` 80 = the 20 + 20 + 20 +
20 of S1, S3, T3 and X2). Fifty partial indexes cost about as much as one
global index over the same rows; the partial indexes never scanned are the
ones whose tenants the workload did not query with a literal or a custom-plan
parameter.

HP03c, `items_hnsw` before and after one operation (each preceded by 5 scans;
`pg_stat_database.stats_reset` from run D):

| operation | `idx_scan` before to after | index OID | `last_idx_scan` | `pg_stat_database.stats_reset` |
|---|---|---|---|---|
| `REINDEX INDEX` | 85 to 85 | same (16721) | kept | never to never |
| `REINDEX INDEX CONCURRENTLY` | 90 to 90 | changed (16721 to 16778) | kept | never to never |
| `DROP INDEX`, then `CREATE INDEX` of the same name | 95 to 0 | changed (16778 to 16779) | null | never to never |
| `CREATE INDEX CONCURRENTLY` a twin, `DROP INDEX` the old, `RENAME` the twin | 5 to 0 | changed (16779 to 16780) | null | never to never |
| `VACUUM FULL items` | 5 to 5 | same (16780) | kept | never to never |
| `pg_stat_reset_single_table_counters('items_hnsw')` | 10 to 0 | same | null | never to 2026-12-03 06:48:33 UTC |

Every row changed the file (`relfilenode_changed` yes) except the counter
reset. `REINDEX CONCURRENTLY` swaps in a new index with a new OID and kept the
counters; the manual create-concurrently-and-rename route created a new index
with zeroed counters. The single-table reset moved the database's
`stats_reset` from never to its own time; the other rows did not. In run A
(which lacks the `stats_reset` cells) the `idx_scan` and OID cells are the
same.

HP03d, restarts (items_hnsw `idx_scan` before to after):

| how | `idx_scan` | `pg_stat_database.stats_reset` | server log |
|---|---|---|---|
| clean: SIGINT fast shutdown, start | 5 to 5 (partial t0: 4 to 4) | unchanged | no recovery |
| killed: SIGKILL of the container, start | 10 to 0 (partial t0: 4 to 0) | set to never | crash recovery in the log |

After the crash-recovery start every counter read 0 and `stats_reset` was
NULL ("never"). This agrees with the rule that cumulative statistics reset
after an unclean start (stated in the PostgreSQL monitoring-stats page, as
recorded in the pg-analyser notes; not re-read here) and adds the
clean-restart row, which kept them.

Not measured in HP03: PostgreSQL 18 and later (statistics views changed), a
replica's counters, `idx_scan` after a failover or a hosted project's
maintenance restart, and the effect of `pg_upgrade` on counters.

### HP04 - build time against maintenance_work_mem (run A)

pgvector image, 100,000 rows x 384 dimensions, `pg_table_size` 163,905,536 bytes, index
204,808,192 bytes in every configuration. Builds interleaved over the six
configurations in a rotating order (3 builds each, the index dropped after
each).

| `maintenance_work_mem` | workers | build s, median (min-max) | build ms per run in order | notice | workers seen | peak container MiB |
|---|---|---|---|---|---|---|
| 64MB | 0 | 120.5 (114.1-185.9) | 185,948 120,477 114,124 | 3 of 3 builds | 0 | 551 |
| 64MB | 2 | 54.9 (48.8-69.6) | 69,572 54,895 48,830 | 3 of 3 | 2 | 556 |
| 256MB | 0 | 32.6 (27.9-33.7) | 32,576 27,855 33,657 | none | 0 | 686 |
| 256MB | 2 | 14.0 (12.9-17.5) | 17,514 12,946 14,018 | none | 2 | 742 |
| 512MB | 0 | 29.4 (28.7-34.1) | 28,747 29,415 34,110 | none | 0 | 695 |
| 512MB | 2 | 13.0 (12.3-13.4) | 13,034 12,316 13,386 | none | 2 | 1,006 |

The notice, verbatim from the first build at 64MB with no workers:

```
NOTICE:  hnsw graph no longer fits into maintenance_work_mem after 29805 tuples
DETAIL:  Building will take significantly more time.
HINT:  Increase maintenance_work_mem to speed up builds.
```

With 2 workers the same text came after 28355 tuples. The pgvector README
shows the same message with 100000 in place of the tuple count; the text
matched, the count depends on the setting and the row width. 64MB divided by
29,805 tuples is about 2,252 bytes per tuple (derived arithmetic, not a
measurement of pgvector's memory use); at 100,000 tuples that is about 225 MB,
which is consistent with no notice at 256MB and a notice at 64MB.

- Spilling out of `maintenance_work_mem` made the build 4.1 times slower serial
  (120.5 s against 29.4 s at 512MB) and 4.2 times slower with 2 workers (54.9 s
  against 13.0 s); the notice's own detail says the same in words. 256MB and
  512MB differ by 1.1 times serial and 1.1 times parallel, inside the spread.
  The reason for the slowdown was not isolated.
- Two parallel workers cut the build to 0.43 to 0.46 of the serial time at each
  setting (2.2 to 2.3 times faster), not to a third. The limiter was not
  identified; the host ran at load 12 to 22 on 10 CPUs, so CPU competition is a
  reading, not a measurement.
- `workers seen` is the most `parallel worker` backends in `pg_stat_activity`
  (sampled every 250 ms) during the builds: 0 with `max_parallel_maintenance_workers` 0
  and 2 with 2, so the parallel builds did launch their workers. The index
  size is identical to the byte in all six configurations.
- Container memory by `docker stats` (sampled about once per second, the cgroup
  figure Docker reports) peaked at 551 to 1,006 MiB against a 2 GiB limit and
  `shared_buffers` 512MB; `--shm-size 1g` was set, so the 64MB `/dev/shm`
  failure of the prior-art page (agent-memory-store) was not exercised.
- Recall@10 of the last build in each configuration, 12 vectors: 0.933, 0.85,
  0.917, 0.925, 0.925 and 0.833 in table order; the configurations do not
  separate on recall at this sample (run-to-run variation of the same
  setting in HP01 spans 0.842 to 0.933).
- The first build of the 64MB serial configuration (185.9 s) is slower than
  its next two (120.5 and 114.1 s); builds in rotation order started with it.
  Whether that is a warm-up effect or load was not separated.

Not measured in HP04: another row count or dimension, `CREATE INDEX
CONCURRENTLY`, a build that exceeds the container memory limit, and
`halfvec` or `bit` columns.

## Not measured, collected

- Real embeddings: all recall figures are for a seeded clustered mixture.
- Table sizes other than 100,000 rows x 384 dimensions; a table larger than
  `shared_buffers`; a cold cache.
- Concurrent clients, `pgbench`-style throughput, replicas.
- `hnsw.max_scan_tuples`, `hnsw.scan_mem_multiplier`, `hnsw.ef_search` values
  other than 40 and 200, `LIMIT` other than 10, IVFFlat and its iterative scan.
- A CTE with no keyword; an expression index on a cast; partitioning per
  tenant; `halfvec`.
- PostgreSQL 18 or newer; pgvector versions other than 0.8.2 and 0.8.7; any
  hosted project's settings, compute size, `pg_stat_statements.max` or
  restart behaviour.
- The planner statistics reading for the t10 plan flip (5 loads with the
  share estimate, not controlled); why `effective_cache_size` changes the
  generic-plan `LIMIT $2` choice; why correlated-tenant queries sometimes
  return none of the exact top 10.
- Whether a literal embedding costs anything beyond the 0.1 ms of planning
  the ARRAY form showed; the string-literal forms were within the noise of the
  bound-parameter form.

## Consequences for pg-analyser (reasoned from the rows above, not new measurements)

- A top statement that carries `<=>`, `<->` or `<#>` inside a CTE or a
  subquery select list, or `1 - (... <=> ...)` in `ORDER BY`, is a candidate
  for the no-index shapes (S2, S5, S7); `shared_blks_hit + shared_blks_read`
  per call near the table's block count (here 20,000 of 20,000) would confirm
  it. HP01 read blocks from EXPLAIN, not from `pg_stat_statements`.
- An HNSW index with `idx_scan` 0 is not unused when the statements that need
  it use a no-index shape (HP03a). Per-tenant partial indexes are scanned only
  by statements whose planner can match the predicate: a literal or a custom
  plan; a generic plan does not (HP01 F8, HP03a T3).
- `idx_scan` resets on `DROP`/`CREATE`, on create-concurrently-and-rename and
  on a crash restart; it survives `REINDEX`, `REINDEX CONCURRENTLY`,
  `VACUUM FULL` and a clean restart (HP03c, HP03d). A scheduled rebuild by
  the first two routes makes a fresh index look unused; compare with
  `pg_stat_database.stats_reset` and `last_idx_scan`.
- A literal string embedding cannot be told from a bound one in
  `pg_stat_statements` (both store `$1`); an `ARRAY[...]` literal shows as
  `$1, $2, ...` with a long text and, for integer-formatted elements, several
  entries (HP02a, HP02d). `pg_stat_activity` truncates a literal at
  `track_activity_query_size` (1,023 chars here).
- A tenant filter on a global HNSW index returns fewer than `LIMIT` rows by
  about `ef_search` x share (HP01 F1), and which plan runs for a small tenant
  can change between two loads of the same data (HP01 F1-t10). Iterative scan
  restored 10 rows at about twice the blocks of F1 for 4%, and on the HNSW plan
  for 0.85% read 4,449 to 5,019 blocks against 837 for the B-tree plan
  (3.9 to 5.07 ms against about 0.8 to 1.3 ms).
- An HNSW build that prints "hnsw graph no longer fits into
  maintenance_work_mem" took about 4 times as long here (HP04).
