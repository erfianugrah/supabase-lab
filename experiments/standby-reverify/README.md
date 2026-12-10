# standby-reverify

Re-verification (2026-12-10) of one sentence about regional-outage recovery:

> For a regional outage, the setup is a standby project in another region
> kept in sync with logical replication, which you can switch to. It carries
> the database, Storage objects need their own copy.

Prior measurement was edge-resilience W05 / W10 (2026-08-15, 2026-08-17).
This run repeats the replication, lag, Storage and switch legs on the lab Team
org, Micro compute, Postgres 17.12, Management API for project create and
delete. Timeline and raw numbers: `RUNLOG.md`. Raw outputs: `evidence/`
(git-ignored). Both projects are deleted (teardown section of the RUNLOG).

## Prior-art ledger

| source | what it holds | status |
|---|---|---|
| AGENTS.md key facts (W05) and `experiments/edge-resilience/RUNLOG.md` W05 | direct-host subscription works managed to managed, pooler fails with ENOIDENTIFIER, initial sync 3.1-6.5 s, lag 34-1057 ms (3 runs, ap-southeast-2 to ap-southeast-1), CREATE SUBSCRIPTION must be a single statement, dropped subscription leaves its slot | re-run here (lag, pooler, switch) in a different region pair |
| `edge-resilience` W10 and W26 as cited in lexicanum `supabase-dr-tiers.mdx` | standby answered 400 NoSuchBucket for an object that exists on the primary; download-then-upload sync under 1 s | cited, not re-run; this run adds the "publish storage.* tables" arm |
| lexicanum `reference/supabase-dr-tiers.mdx` (Tier 3, lines ~436-475, Storage bullet ~108-118) | published synthesis: 34 ms-1057 ms lag, cutover rehearsed in minutes, objects not in replication | compared below |
| docs.erfi.io `supabase/guides/database/postgres/setup-replication-external.md` | publication, slot, `CREATE SUBSCRIPTION ... create_slot=false`, direct connection only, IPv6 or IPv4 add-on | followed |
| docs.erfi.io `supabase/guides/database/replication/manual-replication-faq.md` | "Connections through the shared pooler or the dedicated pooler will not work" | shared (session) pooler tested, dedicated pooler not |
| docs.erfi.io `supabase/guides/platform/backups.md` line 23 | database backups hold only metadata for Storage API objects | cited |
| docs.erfi.io Storage guides | no page on replicating storage.* tables (grep found nothing) | gap |

## Results

- **Replication setup.** Publication `FOR TABLE public.lag_probe` plus a
  pre-created slot on the primary (us-west-2); subscription on the standby
  (us-east-1) with `create_slot=false, copy_data=true`, as the docs do it.
  The direct host `db.<ref>.supabase.co:5432` works from a managed standby
  (no IPv4 add-on involved on either side). The session pooler does not:
  CREATE SUBSCRIPTION returns CREATE in 824 ms, then nothing starts (no apply
  worker, 0 rows, slot inactive after ~40 s), and DROP SUBSCRIPTION through it
  fails with `syntax error at or near "DROP_REPLICATION_SLOT"`, so the pooler
  parses replication commands as plain SQL. The laptop running the test has no
  IPv6, so its own SQL went through the session pooler; only the
  subscription used the direct host.
- **Initial sync.** 3 seed rows visible and table state `r` within ~5.3 s of
  CREATE SUBSCRIPTION starting (upper bound, poll started late).
- **Lag, 2000 rows, 60.0 s, 30 ms spacing, commit per row** (server-side
  procedure, so client RTT is out of the write path): 2000 of 2000 arrived,
  lag = standby `arrived_at` minus primary `written_at`: min 33.8, p50 34.4,
  p95 38.2, p99 50.4, max 76.2 ms, 0 negative. The two timestamps come from
  different hosts' clocks; the 33.8 ms floor and the primary-clock-only
  `pg_stat_replication` write/replay lag (median 62.0 ms, max 68.4 ms over 49
  samples, about one RTT) agree with a one-way delay of ~31-34 ms, so any
  skew is small but was not measured separately.
- **Storage.** Bucket and object uploaded on the primary: nothing arrives.
  Standby `storage.objects` 0 rows, GET on the standby returns HTTP 400
  `NoSuchBucket`, list returns `[]`. `ALTER PUBLICATION ... ADD TABLE
  storage.objects, storage.buckets` is accepted on the primary as `postgres`,
  but the subscriber's table sync for both tables never completed (state
  `d`, `sync_error_count` 6 after ~15 s, 0 rows on the standby); the error
  text was not read. Whatever the cause, the file would not have been there
  (objects live in the project's own S3 bucket, not in the database).
- **Switch rehearsal** (client-side timings from Singapore, ~245 ms per
  query round trip, connections already open): writes stopped at T0; standby
  had the last row at T0+247 ms (first poll); md5 over all 2153 rows equal on
  both sides; `DROP SUBSCRIPTION` 776 ms (T0+1.5 s); first INSERT on the
  standby committed at T0+1.76 s; the primary's slot was removed by the DROP.
  An identity column is not carried: INSERT without an id on the standby
  failed with `duplicate key value violates unique constraint "seq_probe_pkey"`
  (5 replicated rows, sequence still at 1) until `setval(max(id))`.
- **Switch with an unreachable primary (simulated).** Pointing the
  subscription's CONNECTION at a non-existent host: `DROP SUBSCRIPTION` fails
  (`could not connect to publisher when attempting to drop replication slot`);
  `ALTER SUBSCRIPTION ... DISABLE`, `SET (slot_name = NONE)`, then DROP works
  (3 x ~245 ms) and leaves the slot behind on the primary. Proxy for an outage,
  not a real one.

## Does the sentence hold?

The database half holds as written: managed-to-managed, cross-region, direct
connection, sub-second lag (here 34-76 ms) and a switch that takes seconds of
database work. The Storage half holds: neither objects nor bucket rows reach
the standby, so the copy is a separate job.

Parts the sentence leaves out, each observed in this run unless marked:

- The subscription needs the primary's direct connection; the shared pooler
  cannot carry it.
- "Carries the database" means rows of tables in the publication. Identity
  and serial sequences are not carried (duplicate key after switch). DDL
  was applied by hand on the standby here and DDL replication was not tested
  (Postgres docs say it is not replicated: recalled, not re-checked).
- In a real outage the primary cannot be reached, so the switch is
  `DISABLE`, `slot_name = NONE`, `DROP`, not a plain DROP (simulated).
- The switch above is only the database leg. Connection strings, API keys,
  Auth settings, Edge Functions, secrets and Storage objects were not part
  of it; W05 covers token portability through third-party auth.

## Not measured

- Dedicated pooler as a source (docs say it fails; untested).
- Lag under heavier write load, large rows, long transactions, or a second
  region pair; one run, n=1, Micro compute.
- A real regional outage; the standby catching up after a primary that
  stopped with unsent WAL.
- Cause of the storage.* table sync failure (logs not read; the Management
  API logs endpoint rejected the `postgres_logs` table name).
- Initial sync time at a finer resolution than ~5.3 s.

## Files

`setup-primary.sql`, `setup-standby.sql`, `load.ts` (step 3), `sync-wait.ts`,
`storage.sh` (step 4), `prep-switch.sql`, `switch.ts` (step 5),
`outage.sql`, `outage-fix.sql`, `drop-pooler-sub.sql`, `q.sh` and `lib.ts`
(session-pooler runners), `api.sh`, `sql.ts` and `supabase-root-2021-ca.cjs`
(copied from `dr-reverify`), `log.sh`.
