# Support-sweep arms (2026-12-03)

Source: an internal sweep of support, success and incident records (evidence
kept outside this repo). Cards: work-supabase-lab#361-#369.

## Rules for every lane

- Run the `searching-prior-art` sweep first (this repo's AGENTS.md key facts
  and every `experiments/*/RUNLOG.md`) and write the ledger into the RUNLOG
  header of the new experiment.
- Local arms follow `experiments/pg-minor-17-11`: throwaway containers on
  loopback, images pinned by digest, modules remove their own containers,
  `make probe` / `make facts` / `make publish-evidence`. No managed project,
  no tofu state, no cloud spend.
- Hosted arms are scaffolded (OpenTofu + test modules that self-skip without a
  ref) and NOT applied in this round: they create billable projects
  (replicas, PITR) and wait for the owner's go-ahead.
- Measured values only in RUNLOG; anything not run is "not measured".
- Public mirror: no customer, ticket, incident or internal URL anywhere.

## Lanes

| Lane | Card | Experiment | Arm |
|---|---|---|---|
| X1 | #361 | collation-drift | old image creates the data dir and text indexes, a newer image (different glibc / ICU) starts on it: mismatch warning text, datcollversion vs actual, sort-order and unique-index differences on crafted strings, amcheck before and after, what REFRESH COLLATION VERSION does without REINDEX; linux/amd64 vs arm64 |
| X2 | #362 | lock-table | failure points of pg_dump/pg_restore --single-transaction, DROP SCHEMA CASCADE and a role-ownership swap vs table count at default and raised `max_locks_per_transaction`; hosted default and settability scaffolded |
| X3 | #365 | multixact-slru | hot-parent FK inserts with subtransactions: `pg_stat_slru` miss rate vs latency at default and raised `multixact_*_buffers` |
| X4 | #368 | hnsw-plan-shapes | HNSW use under MATERIALIZED CTE, filter placement, iterative scan; pg_stat_statements entries from literal vs parameter embeddings |
| X5 | #369 | lock-queue | lock_timeout across a multi-statement migration; queue-behind ACCESS EXCLUSIVE latency for PostgREST and PgBouncer clients; recovery after the lock clears |
| X6 | #364 | rpc-serialization-retry | PostgREST versions vs an RPC raising SQLSTATE 40001: retries per request, log bytes per request, pg_multixact growth with FOR SHARE |
| X7 | #367 | extension-acl | supabase/postgres image: postgis in public vs extensions, ALTER EXTENSION SET SCHEMA, anon write via PostgREST and pg_graphql, which REVOKE works as postgres |
| X8 | #363, #366 | replica-parity, pitr-after-restore | hosted scaffolds; RPA01-RPA03 and PAR01 ran 2026-12-04 (see each RUNLOG), RPA04 and PAR02 not run; follow-ups #378, #379, #380 |
