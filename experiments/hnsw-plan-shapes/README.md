# hnsw-plan-shapes

Which query shapes let PostgreSQL use a pgvector HNSW index, what a tenant
filter and iterative scans do to the answer, what `pg_stat_statements`,
`pg_stat_activity` and the server log record when the query embedding is
inlined as a literal instead of bound as a parameter, what `idx_scan` counts
and when it resets, and how `maintenance_work_mem` shapes the index build.
Measured on public Docker images in local Docker with a synthetic dataset
(100,000 rows of `vector(384)`). No managed project, no PAT, no OpenTofu state.

Four mechanisms are measured, each on its own, on a seeded dataset: a search
whose distance is computed inside a `WITH x AS MATERIALIZED (...)` CTE can
skip the index; a tenant column filter on a global index and per-tenant
partial indexes behave differently under bound parameters; an unused-looking
index (`idx_scan` 0) can mean the statements that need it cannot use it, or
that a rebuild reset the counter; an embedding inlined as a literal is
visible in different places from a bound one. It does not reproduce any
particular workload.

## Images

| key | image | what it is |
|---|---|---|
| `pgvector` | `pgvector/pgvector:0.8.7-pg17`, pinned by digest in `lib/rig.ts` | the pgvector project's image: PostgreSQL 17.12 plus pgvector 0.8.7. Every module runs on it. |
| `supabase` | `supabase/postgres:17.12.0.006`, pinned by digest | the public Supabase image. HP00 reads its pgvector version; HP01 repeats the plan-shape arms on it. |

Both run with `shared_buffers=512MB`, `max_connections=50` (plus
`log_min_messages=fatal` on the supabase image), a 2 GB memory limit and `--shm-size 1g`
on loopback ports 55471-55479. Containers are named `lab368-*` and the rig
removes only those it created.

## Modules

| id | claim measured |
|---|---|
| HP00 | image inventory: server version, pgvector version, the HNSW and IVFFlat iterative-scan settings and their defaults, the server settings the other modules depend on |
| HP01 | plan shapes (EXPLAIN ANALYZE, BUFFERS): plain, MATERIALIZED and NOT MATERIALIZED CTE, subquery, OFFSET 0, similarity form, threshold, generic plan and `LIMIT $2`; tenant filter on one global index, with `hnsw.iterative_scan` strict and relaxed, with `hnsw.ef_search = 200`, filtered MATERIALIZED CTE; per-tenant partial indexes with a literal, a bound parameter and a generic plan; index used, latency, recall@10 against an exact scan |
| HP02 | `pg_stat_statements`: entries and stored text for two bound-parameter forms against seven literal forms (string, cast, array constructor, CTE, `EXECUTE`, `EXPLAIN`, cursor); why the array form splits into several entries; `pg_stat_activity.query` and the server log line; eviction at `pg_stat_statements.max = 100` |
| HP03 | `idx_scan` per query shape; which of 50 per-tenant partial indexes get scans; what REINDEX, DROP and CREATE, CREATE INDEX CONCURRENTLY plus a rename, VACUUM FULL and a counter reset do to the counters; clean and killed restarts |
| HP04 | HNSW build time at `maintenance_work_mem` 64MB, 256MB and 512MB with 0 and 2 parallel workers; the exact notice when the graph outgrows memory |

Dataset: 100 clusters of unit vectors (a seeded generator, `lib/data.ts`), a
tenant column assigned independently of the embedding (30% / 4% x 9 / 0.85% x
40) and a second tenant column that groups whole clusters. The vectors are
synthetic: recall figures describe this data, plan shapes, index use, sizes and
build times do not depend on the values.

## Run

```
make probe                  # all modules, both images where noted (about 21 minutes at the load of the published run), writes evidence/<ts>/
make probe ONLY=HP01 HPL_IMAGES=pgvector
make facts                  # measurements of the newest run as markdown
make publish-evidence RUN=evidence/<ts>/run-<stamp>.json
make test                   # unit tests of the pure helpers, no Docker
make clean                  # remove this experiment's containers if a killed run left any
```

Knobs (env): `HPL_IMAGES` (`pgvector`, `supabase` or both, default both),
`HPL_ECS` (force `effective_cache_size` for HP01, e.g. `HPL_ECS=4GB`),
`HPL_BUILDS` (HP04 builds per configuration, default 3).

Needs Docker and the two images (about 0.5 GB and 1.2 GB). `make probe` writes
a random password to `.env` (gitignored). Latency cells depend on the host:
the RUNLOG records the load average of the run.

## Results

See RUNLOG.md. In one line each, on 100,000 x 384 rows and 8 loads of the
pgvector image: a MATERIALIZED CTE (or an `OFFSET 0` subquery, or a
`1 - distance` ORDER BY) that computes the distance for every row used no
index and ran about 20 times slower than the plain query; a tenant filter
on a global HNSW index returned fewer than `LIMIT` rows (4% tenant: 1.5 to
1.75 rows of 10); iterative scan restored the rows; a partial index serves
only literal and custom-plan statements; a literal embedding is one
`pg_stat_statements` entry with `$1` in its text, an `ARRAY[...]` literal is
several; `idx_scan` resets on DROP plus CREATE, on a create-concurrently
rename and on a crash, and survives REINDEX, REINDEX CONCURRENTLY, VACUUM
FULL and a clean restart; a build that outgrows `maintenance_work_mem` took
4.1 times as long.
