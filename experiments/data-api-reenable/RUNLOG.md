# RUNLOG - data-api-reenable

One Supabase project, no AWS. Question: after the Data API is switched back on,
how long until it serves, what does a client see in between, and what can a
client poll to know it is back? Is the Data API unavailable for minutes after
re-enabling, and does anything show in the logs?

Prior art: http-tier-lockdown measured restore at 1-2 s through the Management
API (run 1) and ~8 s from a Dashboard click (run 2), and showed the Dashboard
toggle writes the same `db_schema` field. Neither run held the API off for longer
than 120 s, so neither could see a recovery that grows with the length of the
outage.

Both runs below ran from an uncommitted tree on top of lab commit e2f9764 (the
facts files record that commit, which does not contain this experiment). The
module code is the commit that adds this RUNLOG; it includes run 2's DA05
pre-enable check and the DA02L SQL time filter, which neither run executed in
full.

## 2026-09-24 - run 1 (Micro, ap-southeast-1, PostgREST 14.5)

Harness: `make probe-destructive ONLY=DA01,DA02,DA03,DA04,DA05` with
`PVLAB_DA_HOLDS=30,300,900`. Artifact and facts:
`out/2026-09-24/run-2026-09-24T02-58-42-654Z.{json,facts.md}`. Server-side log
extract: `out/2026-09-24/postgrest-lifecycle-da02.txt`. It starts at 03:00Z, so
it covers the end of the 300 s hold and its enable, and the whole 900 s cycle,
not the 30 s one; each message is cut at 110 characters. Its last start,
03:21:15Z, is DA03 widening the schema list.

Every recovery time below is measured from the moment the enable PATCH was sent;
switch-off times from the off PATCH; DA04's reload time from the create-table
call (three Management API query round trips included). Each sample is stamped
when its response arrived, and each HTTP path was re-sampled 250 ms after its
previous response (about 300 ms per sample in practice), the Management API
health endpoint 2 s after its previous response.

### What switching off does (DA02, server log)

After `PATCH /v1/projects/{ref}/postgrest {"db_schema": ""}` the PostgREST log
shows a process start (`Starting PostgREST 14.5...`, 03:04:55Z for the 900 s
cycle) and then:

    Failed to load the schema cache using db-schemas=pg_pgrst_no_exposed_schemas

The platform maps an empty `db_schema` to a schema that does not exist, and
PostgREST retries the load with exponential backoff: 1, 2, 4, 8, 16, then 32 s,
where it stays (27 consecutive retries at 32 s in the 900 s cycle). Clients get
`503 PGRST002 "Could not query the database for the schema cache. Retrying."` on
every path PostgREST serves; `rest_table`, `rest_rpc` and the OpenAPI root
turned 503 between 1191 and 2784 ms after the off PATCH across the three cycles.

### What switching on does (DA02)

Both enable PATCHes in the log extract (300 s and 900 s cycles) produced a fresh
`Starting PostgREST 14.5...`, followed by `Schema cache loaded in` 4.2 ms
(03:04:43Z) and 1.9 ms (03:20:00Z). Re-enabling starts a new process; it does not
wait for the next retry of the failing one, so the 32 s backoff cap does not gate
recovery. A PATCH that changes nothing (the restore in the module's `finally`,
03:20:13Z) restarts the process too.

| Hold | `rest_table` 200 | `rest_rpc` 200 | `/rest-admin/v1/ready` 200 | Management API health `ACTIVE_HEALTHY` |
|---|---|---|---|---|
| 30 s | 2136 ms | 2870 ms | 1940 ms | 2204 ms |
| 300 s | 1320 ms | 1227 ms | 1911 ms | 2842 ms |
| 900 s | 952 ms | 887 ms | 989 ms | 1204 ms |

Recovery does not grow with the length of the outage: the longest hold
recovered fastest. n=1 per hold. In the 900 s cycle every path's first
post-enable response was already 200 (no 503 seen after the PATCH), so that
row is the response time of a first request the gateway held while PostgREST
started.

### Readiness signals (DA01, DA02)

- `GET https://<ref>.supabase.co/rest-admin/v1/ready` with the service_role key
  is reachable through the gateway. It answered 200 on the healthy project
  (DA01), a bare `503` (no PostgREST error code) while off, and 200 again after
  each enable, but not always in step with the data paths. Relative to the
  slower data path in each cycle it turned 200 930 ms before `rest_rpc` (30 s
  cycle), 591 ms after `rest_table` (300 s cycle) and 37 ms after `rest_table`
  (900 s cycle, inside one sampling gap). It is PostgREST's own admin readiness
  route and reports the process's view; treat it as "the process is up", and
  confirm with a data read before sending traffic.
- `GET /v1/projects/{ref}/health?services=rest` turned `UNHEALTHY` while off and
  `ACTIVE_HEALTHY` after. At the 2 s poll interval it ranged from 666 ms ahead
  of the slower data path (30 s cycle, where its first poll already came back
  `ACTIVE_HEALTHY`) to 1522 ms behind it (300 s cycle). It shares the 120/min
  Management API budget.
- A cheap anon read (`select=id&limit=1`) is the direct signal: `503 PGRST002`
  (once, in the 300 s cycle, a bare `503`) until the cache loads, `200` after.
- `/graphql/v1` is not a usable signal here: the project created for this run
  did not have `pg_graphql` enabled, so with the Data API on it answered `200`
  with `{"errors": [{"message": "pg_graphql extension is not enabled."}]}`. The
  artifact labels that `200 not-ok`. The `off_graphql_ms` column is therefore
  meaningless (it records the first label that is not `200`, which is that
  envelope) - ignore it.
- `*_sustained_ms = never` on a non-gating path (readiness candidates, health)
  means the run stopped before that path had 10 s of unbroken success, because
  the gating paths had settled.

### Dashboard-equivalent re-enable (DA03)

Studio's switch writes `getDefaultSchemas(config.db_schema)` on enable, which
for an empty `db_schema` is `public` alone
(`apps/studio/components/interfaces/Settings/API/DataApiEnableSwitch.utils.ts`,
read 2026-09-24). DA03 replayed that write through the API on a project exposing
`public,graphql_public,da_api`. 60 s after `rest_table` had held 200 for 10 s
(about 71 s after the enable), `db_schema` read `public`; the table in `public`
answered `200`, while the extra schema and `/graphql/v1` both answered
`406 PGRST106`. Those two stay broken until the schema list is set again, so a
client that reads only the extra schema never sees the API come back. (The module's own detail label says "+60s after
Studio-equivalent enable"; the timing above is what the code does.)

The toggle calls `PATCH /platform/projects/{ref}/config/postgrest`
(`project-postgrest-config-update-mutation.ts`), a route a PAT cannot reach, with
the same body DA02 sends to `/v1/projects/{ref}/postgrest`. The recovery timing
of the Dashboard click was not measured in this run; DA06 is the manual drill
for it and was not run.

### Schema size (DA04)

3002 tables in `public` (3000 bulk tables each with a foreign key to one root
table, plus the root and the fixture table). A plain `notify pgrst, 'reload
schema'` made a new table visible in 1694 ms. After an off/on cycle (30 s off),
`rest_table` answered 200 at 1525 ms and `rest_rpc` at 1738 ms. At this size the
schema added no measurable time: 1525/1738 ms sits inside DA02's 887-2870 ms.
Larger or more function-heavy schemas were not run.

### NOTIFY reload config (DA05)

This run's DA05 rows are superseded by run 2: its third plain trial answered 200
16 ms after t0, so the API was serving at the end of that hold and the module
had not re-checked before enabling. The module now does.

### Harness bugs found on the way

The first three were fixed before run 1; DA02L was fixed after run 1 and has
not been re-run; the last is a limit of the logs endpoint.

- `PATCH /postgrest` refuses `db_pool: null`, which a fresh project reads back:
  `400 "db_pool: Invalid input: expected number, received null"`. The first
  smoke run's PATCHes all 400'd and it measured an API that never went off.
  `setSchemas` now omits a null `db_pool` (Studio does the same) and throws on
  any non-200.
- An empty `stopOn` made the observation window end at once (`every()` over an
  empty list is true), collapsing a 30 s hold to ~7 s.
- Samples stamped at send time recorded "ok at +1 ms": a request sent while
  PostgREST restarts is held and answered 200 by the new process about a second
  later. Samples are now stamped at response time.
- DA02L filtered log rows client-side after `order by timestamp asc limit 1000`
  and got the oldest rows (earlier smoke runs), so it reported 0 lines. The
  published lifecycle extract was pulled by hand with the time filter in SQL;
  the module now filters in SQL too.
- The logs stream endpoint (`/analytics/endpoints/logs`) answers `Table
  "postgrest_logs" does not exist.`; `logs.all` has it.

## 2026-09-24 - run 2 (same project): DA05 only

`make probe-destructive ONLY=DA05`, after adding the pre-enable check. Artifact:
`out/2026-09-24/run-2026-09-24T03-42-43-895Z.{json,facts.md}`. Three alternating
pairs, 60 s off each, `off_before_enable` true in all six.

| Trial | plain: `rest_table` 200 | with `notify pgrst, 'reload config'`: `rest_table` 200 |
|---|---|---|
| 1 | 1347 ms | 1767 ms |
| 2 | 1184 ms | 1342 ms |
| 3 | 1004 ms | 2581 ms |

The NOTIFY (sent through the Management query endpoint right after the enable
PATCH returned, `201` each time) did not shorten recovery; the NOTIFY arm was
slower in all three pairs. Run 1's server log is consistent with that: the
enable already starts a new PostgREST process, which reads its config and loads
the schema cache at start, so a reload has nothing left to do. Why the NOTIFY
arm came out slower is not explained by this run (n=3 pairs).

## 2026-10-23 - run 3 (fresh Micro, ap-southeast-1): DA01 and DA03 with the GraphQL fix (#129)

Purpose: prove the GraphQL signal from 5b74253 on a project that, like every new
project, starts without `pg_graphql`. DA03 now reads `pg_extension` first,
installs `pg_graphql` when absent and drops it in `finally` (DA03y). The
`graphql` probe has POSTed `{ __typename }` and labelled the errors envelope
`200 not-ok` since run 1 (`lib/reenable.ts`). One fresh project (tofu,
`micro`), `make probe ONLY=DA01,DA03 RUNNER_FLAGS=--destructive` from lab
commit 38a0f9c with a clean tree, local vantage, n=1. Artifact:
`out/2026-10-23/run-2026-10-23T07-55-04-028Z.{json,facts.md}`.

| Reading | run 1 (2026-09-24) | run 3 (2026-10-23) |
|---|---|---|
| `pg_graphql` at start | not read (the module did not check) | `no`; installed by the module, dropped after (DA03y pass) |
| DA01 `graphql` on a healthy project | `200 not-ok` | `200 not-ok` |
| DA03 `graphql` before the off switch | `200 not-ok` | `200` |
| DA03 `graphql` 60 s after `rest_table` settled | `406 PGRST106` | `406 PGRST106` |
| DA03 `extra_schema` at the same point | `406 PGRST106` | `406 PGRST106` |
| `db_schema` after the Studio-equivalent write | `public` | `public` |

What changed: run 1's DA03 never saw GraphQL served, so its `before off` column
could not show that the Studio-equivalent enable broke a working endpoint. Run
3 shows it: `200` (served) before, `406 PGRST106` after, the same code as the
extra schema. The run 1 conclusion stands: the after reading is `406 PGRST106`
without the extension (run 1) and with it (run 3), which fits PostgREST
refusing `graphql_public` once it is no longer in `db_schema` (inference from
the code; the request never reaching `pg_graphql` was not probed). DA01 still
reads `200 not-ok` because it runs before DA03 installs the extension: on a new
project the status says 200 and the body is the errors envelope run 1 recorded
(`pg_graphql extension is not enabled.`).

Timings in this run (`graphql` 973 ms, `rest_table` 1050 ms, `extra_schema`
1094 ms after the enable) sit inside DA02's 887-2870 ms; n=1, not a new
recovery figure.

privatelink-aws T22 carries the same change (POST `{ __typename }`,
`graphql_state`, `pg_graphql_installed`) and was not run: it needs the AWS
PrivateLink rig.

Teardown: `tofu destroy` 2026-10-23, the Management API answers 404 for the ref.

## What this does NOT answer

- The Dashboard click's own recovery time at DA02's standard (DA06, manual, not
  run). The only click timing on record is hand-timed and n=1: http-tier-lockdown
  run 2 (2026-08-07), see "2026-12-07 prior-art sweep" below.
- A multi-minute window. Nothing measured here produced one: every enable,
  after holds up to 900 s and with 3002 tables, served within 3 s. If a caller
  sees minutes, the candidates left are outside this run's shape - a schema far
  larger or slower to introspect than DA04's, a client that caches the 503 or
  backs off itself, or a request against a schema the toggle dropped (DA03).
- n=1 per condition in DA02 and DA04.

Teardown: `make destroy` (project deleted 2026-09-24; the Management API
answers 404 for the ref).

## 2026-12-07 - prior-art sweep and Studio code read (no new run, no project created)

Question: how long does the Dashboard Data API toggle take to go off and back on,
end to end? The sweep found a prior click timing, so no lab run was started. This
section records the ledger, a code read of the toggle at a newer commit, and one
auth probe that closes the "can a PAT replay the Dashboard route" question.

### Ledger

| Store | Hits | What it settles |
|---|---|---|
| this lab, data-api-reenable DA02 / DA05 (2026-09-24) | RUNLOG above | Management API path, `PATCH /v1/projects/{ref}/postgrest`: off visible at 1191-2784 ms after the PATCH (3 cycles), on served at 887-2870 ms (holds of 30/300/900 s, n=1 each) and 1004-1347 ms for the plain arm of DA05 (n=3) |
| this lab, http-tier-lockdown run 1 (2026-08-02) | RUNLOG lines 20-50 | origin of the "1-2 s" restore figure: `/v1` PATCH back to `public,graphql_public`; same run read the off effect as landing in 6-8 s, which DA02's 1.2-2.8 s does not match (different samplers; the gap is not explained) |
| this lab, http-tier-lockdown run 2 (2026-08-07, eu-central-2 Micro) | RUNLOG lines 78-131 | the only Dashboard click timing: off already visible at the first sample ~2 s after the click, on repopulated within ~8 s. n=1 per direction, approximate ("~"), no sampler interval and no artifact recorded; the entry itself says earlier attempts that sampled from the watcher's start were artifacts |
| this lab, DA06 | `tests/da06-dashboard-drill.ts` | manual drill (operator flips the toggle while the module samples); never run |
| lexicanum `reference/supabase-data-surface-lockdown` | rows on the lossy round trip and the `public`-alone enable | no timing for the click or for either direction found by rg for click / 1-2 s / 8 s |
| session history (memledger messages, ledger) | 0 new | only repeats of the RUNLOGs above |

Inconsistency in the lab's own record: the facts block in AGENTS.md said the
click-to-serve time is unmeasured, while the data-api-reenable header and
http-tier-lockdown run 2 carry ~2 s / ~8 s. Both are true at different standards:
a hand-timed single click exists, a DA02-style measurement (polled, repeated,
artifact on disk) does not.

### What the Dashboard toggle calls

Read at supabase/supabase `9140cc71a49e5d90fd83ce740655bb5c661ec2ff` (master,
committed 2026-12-04T23:22:09Z), files under `apps/studio`:

- `components/interfaces/Settings/API/DataApiEnableSwitch.tsx` - disable calls
  `doUpdate(false)`, which sends `db_schema: ""`. Enable first runs
  `queryUnsafeEntitiesInApi` (`DataApiEnableSwitch.utils.ts`) against the target
  schemas, `getDefaultSchemas(config.db_schema)`, which is `['public']` when the
  API is off. That is a SQL read through `executeSql`, whose endpoint is
  `POST /platform/pg-meta/{ref}/query` (`data/query-sources/query-source-registry.ts`).
  If it finds unsafe entities (tables without RLS, foreign tables, materialized
  views, views without SECURITY INVOKER) a confirm modal blocks the write until
  the user clicks; otherwise `doUpdate(true)` runs at once.
- `data/config/project-postgrest-config-update-mutation.ts` - the write is
  `PATCH /platform/projects/{ref}/config/postgrest` with `db_schema`, `max_rows`,
  `db_extra_search_path`, and `db_pool` only when it is truthy. Enable sends
  `db_schema: "public"` for a project that was off. This is the platform API, not
  the public `/v1` route; the body fields are the same ones `/v1/projects/{ref}/postgrest`
  takes.
- No other step in the toggle path: no schema create, no NOTIFY, no restart call.
  After the PATCH returns, the mutation awaits `invalidateQueries` on the
  postgrest config, lint and project config keys, and only then fires the
  "Data API enabled" / "Data API disabled" toast. The UI's "enabled" state is
  `!!config.db_schema.trim()` from `GET /platform/projects/{ref}/config/postgrest`
  (`hooks/misc/useIsDataApiEnabled.ts`), so it follows the config write, not
  PostgREST serving.
- Commits touching these files since DA03 read the switch (2026-09-24) are
  permissions, grant-wrapper, SQL-error and a type rename (2026-10-21 `fffb1e23c`,
  2026-10-26 `254e24b17`, 2026-11-03 `df742bdb3`, 2026-11-09 `c0e92057a`); their
  diffs were read for the switch and utils files (and the rename by title for
  the mutation file) and none changes the payload.
  What the platform does after the PATCH (restart of PostgREST) is server side
  and was not read; DA02's log extract is the evidence for it.

### Can a PAT replay the Dashboard route?

No. Probe 2026-12-07, with a bogus project ref so nothing is touched, lab PAT:

    GET https://api.supabase.com/platform/projects/<ref>/config/postgrest -> 401 {"message":"Unsupported access token"}
    GET https://api.supabase.com/v1/projects/<ref>/postgrest              -> 404 {"message":"Not Found"}

The `/platform` route rejects the token type before it looks at the project; `/v1`
accepts it and reports the missing project. A replay of the Dashboard's own call
needs a Dashboard session token, so the closest PAT-reachable path is the `/v1`
PATCH that DA02 and DA05 already measured. A fresh `/v1` off/on series would
re-measure DA02/DA05, not the Dashboard.

### What is still open

A Dashboard click series at DA02's standard: an operator flips the toggle off and
on five or more times while the DA06 sampler runs. DA06 as written reports only
the first enable per run, so it needs a per-cycle summary before a series is
usable. The UI's confirm modal (and the pre-enable SQL read) add operator time on
enable that no API-side measurement includes; time the click from the config
write, as http-tier-lockdown run 2 recorded.
