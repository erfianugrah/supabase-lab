# lock-table

SQLSTATE 53200 `out of shared memory`, the two hints Postgres attaches to it
(`max_locks_per_transaction` for the lock table, `max_pred_locks_per_transaction`
for the predicate-lock table), and how many objects each of the operations that
hit it survives, measured on the public `supabase/postgres` images and a stock
`postgres:17-alpine` control in local Docker. No managed project, no PAT, no
OpenTofu state. The hosted half (LT04) is a scaffold that was not applied.

Four kinds of failure are modelled: a major-upgrade script step changing
ownership of every object in one transaction, a logical restore of a schema with
many tables, a database reset dropping many tables in one transaction, and a
SERIALIZABLE workload exhausting predicate locks. The question is how many
tables each of these survives at the platform's `max_connections` and at the
default and a raised `max_locks_per_transaction`, and what the error says.

Method: each configuration is one container started with the settings under
test as `-c name=value` (loopback, `--memory 1g`, image pinned by digest in
`lib/rig.ts`). A fixture of tables is built in blocks of 50 (one schema and one
owner role per block) so that "N tables" is the first N/50 blocks plus a
remainder schema built for the probe; every probe runs in a transaction that is
rolled back, so one fixture serves every operation of a configuration. The
capacity of the lock table is measured directly (advisory locks in one
transaction until 53200) and each operation's failure point is compared with
that capacity divided by the entries per table the operation takes. A failure
is recorded as a measurement; nothing is retried to green.

## Modules

| id | claim measured |
|---|---|
| LT01 | image inventory: `max_locks_per_transaction`, `max_connections`, `max_prepared_transactions`, `max_pred_locks_per_*` and the settings that enlarge MaxBackends, with `pg_settings.source` and `context`; `ALTER SYSTEM`, `ALTER ROLE` and `SET` as the superuser and as the non-superuser `postgres` role; `pending_restart`; the value after a restart |
| LT02 | tables one transaction survives before 53200: (cal) advisory-lock capacity, (a) CREATE TABLE with an identity primary key, (b) `DROP SCHEMA ... CASCADE`, (c1) `ALTER TABLE ... OWNER TO` in a loop, (c2) `REASSIGN OWNED`, (d) `pg_dump --schema-only` then `psql --single-transaction` and `pg_restore --single-transaction`, (e) `pg_dump`, (s) entries per table for a plain and a richer table shape; at `max_locks_per_transaction` 64 and 256 with `max_connections` 90 and 160, plus a PG 15 image, a stock control, a supabase 17.11 image (operation (a) and the ownership and drop operations only) and a low value of 10; capacity alone at `max_connections` 100, 240, 380, 480 and with `max_prepared_transactions` 50 |
| LT03 | SERIALIZABLE: SIReadLock rows held vs rows read (promotion), tables one session reads before 53200, S concurrent sessions sharing the pool, commits retained while another transaction is open; at `max_pred_locks_per_transaction` 10, 16, 32, 64 |
| LT04 | hosted scaffold, not applied: the default per compute size, whether `max_locks_per_transaction` can be changed through the Management API and whether the project restarts |

Result ids carry the configuration: `LT02b-sb17-mc90-l64` is operation (b) on
`sb17` (supabase/postgres 17.6.1.178), `max_connections` 90, `max_locks_per_transaction` 64.
`sb17b` is supabase/postgres 17.11.0.004, `sb15` the 15.14.1.178 image and `stock17` is `postgres:17-alpine`.

## Run

```
make probe                                   # LT01, LT02, LT03 (no single timed run; the RUNLOG runs shared a VM), writes evidence/<ts>/
make probe ONLY=LT02 LT_CONFIGS=sb17-mc90-l64
make probe ONLY=LT03 LT3_CONFIGS=sb17-mc90-p64
make probe ONLY=LT02 LT_RESTORE_TOOLS=psql,pg_restore   # default psql only; the published run A used both
make facts                                   # measurements of the newest run as markdown
make publish-evidence RUN=evidence/<ts>/run-<stamp>.json
make test                                    # unit tests of lib/ (no Docker)
make clean                                   # remove containers left by a killed run
make all                                     # make probe, then publish-evidence on the newest run
```

Knobs: `LT_OPS` (LT02 operations, default `cal,a,b,c1,c2,d,e,s`),
`LT_MAX_TABLES` (default 14000), `LT_REPS` (default 1), `LT3_TABLES` (default
`min(9000, 130 x max_pred_locks_per_transaction)`), `LT3_REPS` (default 1),
`LT_PORT_BASE` (default 55451) and `LT_TMPFS_MB` (data-directory tmpfs size in
MB with `LT_DATA=tmpfs`, default 600; no recorded run used tmpfs).

Needs Docker, the four images (three supabase/postgres images of about 1.3 GB
each and `postgres:17-alpine`) and free space in the Docker VM for the dumps. `make probe` writes a
random password to `.env` (gitignored). Containers are `lab362-<slot>` on
127.0.0.1:`LT_PORT_BASE` + slot (55451 to 55456 by default); `LT_SLOT=1` runs a second probe next to the first.
Each module removes its containers and volumes before returning. When the Docker
VM's disk is full (it was for part of 2026-12-03 and every `initdb` failed),
`LT_DATA=tmpfs` keeps the data directory in memory; the restart check in LT01
always uses disk.

## Hosted scaffold (LT04)

`tests/lt04-hosted.ts` self-skips unless `PVLAB_REF` and a PAT are set, and its
write arms need `LT04_APPLY=1` and `--destructive`. The protocol, for the owner
to run on a project that may be restarted:

1. Run R1 (read `pg_settings` for the four settings through the read-only SQL
   endpoint) and R2 (`GET /v1/projects/{ref}/config/database/postgres`) on the
   project at each compute size to be covered. `max_connections` identifies the
   size (90 / 160 / 240 / 380 / 480 for Small / Large / XL / 2XL / 4XL in other
   modules of this lab).
2. With `LT04_APPLY=1`, W1 sends `{ max_locks_per_transaction: 128 }` (192 when the value is already 128) with no
   restart flag and polls until `SHOW` reads 128, recording the HTTP status, any
   restart and the time. W2 repeats with `restart_database: true` if W1 left the
   value pending. W3 puts the original value back with `restart_database: true`,
   waits 30 s and reads the config again.
3. Whether the CLI's `supabase postgres-config update --config
   max_locks_per_transaction=...` takes the same path as the endpoint is not
   checked by the module; run the CLI once by hand and compare the project's
   restart time.

What the public documents say (read 2026-12-03, not tested): the Supabase
custom-postgres-config page lists `max_locks_per_transaction` as "CLI only",
Restart "Yes", example `--config max_locks_per_transaction=128`;
`max_pred_locks_per_transaction` and `max_prepared_transactions` are not in its
table. The live OpenAPI spec has `max_locks_per_transaction` (integer, minimum 10)
and `restart_database` in the update body.

## Results

See RUNLOG.md.
