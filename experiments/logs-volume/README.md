# logs-volume

How much log content a project produces per client action, by log source, and
what the customer-settable Postgres logging knobs add. Logs ingest is a metered
dimension (https://supabase.com/docs/guides/platform/manage-your-usage/logs-ingest).
The levers measured here are Postgres settings, Edge Function console output,
the Auth call used (`getUser` vs `getClaims`) and request count.

Self-provisioning: every module creates its own `lv-` project and deletes it
in `finally`, LV01, LV02 and LV07 on a Pro organization (`PVLAB_ORG_PRO`), LV03-LV06 on
a Team organization by default (`PVLAB_ORG_TEAM`; `PVLAB_LV3_ORG_ROLE` to
`PVLAB_LV6_ORG_ROLE` = `team` or `pro`). No OpenTofu
state.
Measured values, their vantage and the size caveat are in `RUNLOG.md`.

Size is a proxy. Metered ingest bytes are not readable with a PAT
(observability-surface OB03c), so LV01, LV02 and LV07 report rows and the length of each
row's `event_message` plus its `log_attributes` keys and values, as returned by
the logs endpoint. Compare actions with it; do not read it as billed GB.

## Modules

| id | question | runtime |
|---|---|---|
| LV01 | rows and size per action, per source: idle background, REST GET, single vs bulk insert, Edge Function with 0 / 1 / 10 console lines, `getUser` vs `getClaims`, repeated public Storage GET (cache hits), Realtime broadcast messages and an idle subscription | ~25-28 min, one project |
| LV02 | `postgres_logs` added per REST request and per SQL statement (pooler and direct sessions) by `log_statement` (on `postgres`, `authenticator`, `anon`), `log_min_duration_statement` (on `postgres`, `authenticator`) and `pgaudit.log` (on `postgres`); `RAISE NOTICE` vs `RAISE LOG` in an RPC at defaults; whether `reset all` clears a role setting | ~14-17 min, one project |
| LV03 | can a pg_cron job snapshotting `pg_stat_statements` and `pg_stat_activity` every 30 s name the query behind a slowdown for a chosen window, and what does a snapshot cost | ~8 min (one run, 2026-11-09), one project |
| LV04 | PostgREST pool connection lifetime and when an `authenticator` role setting reaches Data API calls; `pg_terminate_backend` to apply it; snapshot cost with `pg_stat_statements` full; default-privileges revoke from anon and authenticated only; `edge_logs` per host; the provenance comment on Management API SQL | ~39 min (one run, 2026-11-10; up to ~55 if the 2400 s steady-traffic cap is reached), one project |
| LV05 | idle pool connections with no traffic; `notify pgrst, 'reload config'` vs `'reload schema'` for applying an `authenticator` setting; what `postgres_logs` keeps for a Data API statement timeout | ~15 min, one project |
| LV06 | `templates/query_history.sql` (LV03's snapshot job as one re-runnable file, `rca.top(window)`) applied, queried and removed with the Supabase CLI and a PAT only, through a `projects list` loop; `--read-only`; Data API roles on the `rca` schema | ~5 min (one run), one project |
| LV07 | a read cache in the customer's backend (lru-cache `fetch()`, ttl 5 s and 30 s) replaying one fixed trace: REST calls and `edge_logs` rows against no cache, and the TTL-bucket estimate against the live hit rate; coalescing of concurrent misses; delete-on-write; `auth.admin.getUserById` rows per call, cached and not; reads over a persistent transaction-mode pool vs a connection per read | ~15 min, one project (Pro org) |

## Run

```bash
# secrets injected per command, never exported: SUPABASE_ACCESS_TOKEN, PVLAB_ORG_PRO, PVLAB_ORG_TEAM
make -C experiments/logs-volume probe IDS=LV01      # LV01_N, LV01_IDLE_S
make -C experiments/logs-volume probe IDS=LV02      # LV02_WORK; the direct path needs IPv6
make -C experiments/logs-volume probe IDS=LV03      # PVLAB_ORG_TEAM; PVLAB_LV3_* knobs
make -C experiments/logs-volume probe IDS=LV04      # PVLAB_LV4_STEADY_MAX_S caps the pool wait
make -C experiments/logs-volume probe IDS=LV05
make -C experiments/logs-volume probe IDS=LV06      # needs the supabase CLI and jq; PVLAB_LV6_* knobs
make -C experiments/logs-volume probe IDS=LV07      # PVLAB_ORG_PRO; LV07_READS, LV07_GAP_MS, LV07_KEYS knobs
make -C experiments/logs-volume cleanup             # deletes any project named lv-*
```

Raw run artifacts go to `evidence/<stamp>/<IDS>/` (gitignored: they carry project
refs).

## Layout

- `tests/lv0*.ts` - the modules; each header names the claim (LV01, LV02 and
  LV07 also name the vantage and what they do not settle).
- `lib/lv.ts` - phase windows, the per-source footprint query and size proxy,
  a `postgres`-role pooler session and a direct session. Provisioning is
  observability-surface's `makeProject` with the `lv-` prefix.
