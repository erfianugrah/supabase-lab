# rpc-serialization-retry - RUNLOG

Local only: throwaway containers on one Docker Desktop VM, no managed project,
no PAT, no tofu state, no cloud spend. README.md has the question and the
method; this file is the per-run record. Measured values are separated from
what the public sources say; anything not run is labelled "not measured".
Version strings below come from tool output in the run session
(`postgrest --version`, `select version()`, `docker info`, the cited pages),
not from recall.

## Prior-art ledger (searching-prior-art sweep, 2026-12-03, before any arm was designed)

| store | hits | what it settles |
|---|---|---|
| this repo: AGENTS.md key facts, `experiments/*/RUNLOG.md` (`40001`, `serialization`, `retry`, `PGRST`, `multixact`, `mxid`) | replica-routing RR01m/n (a held replica query cancelled with `40001`, 6 of 6) and RR08 (reads longer than one 8 s statement under replica conflicts, 0 of 2,781 reads returned `40001`); data-api-capacity DC12 (gateway cuts and resends); LV04e / LV05 (logs-volume: `postgres` can `ALTER ROLE authenticator` and `pg_terminate_backend` its connections on a managed project) | `40001` on a replica was observed with the code; that PostgREST retried it was written as inference ("PostgREST before v16 does, issue 3673"), the PostgREST version those runs used was not recorded, and no run raised `40001` from a function. Nothing earlier measured multixact growth of an RPC |
| lexicanum `reference/supabase-read-replicas` | the same inference, citing PostgREST issue 3673 and the v16.0 release | same; nothing on RPC-raised `40001` |
| session history (messages, ledger) | the 2026-10-28 and 2026-11-09 replica write-ups; the 2026-12-03 brief for this experiment | no earlier run of this question |
| board | an open item for the RR08 follow-up (PostgREST version and retry count on replica conflicts) | open; the retry-count half is answered here for a local rig, not on a replica |
| PostgREST source, issues, releases, read 2026-12-03 | issue 3673; pull request 4222 (merged 2026-04-27); release v16.0 (2026-08-07); `MainTx.hs` / `Query.hs` per version; hasql-transaction 1.0.1.4 and 1.2.1; Hackage changelog of hasql-transaction | where the retry lives and where it was removed, see "Sources" |

Stores that returned nothing for the exact identifiers: session history for
`rs_raise`, `multixact`; the board for "multixact"; AGENTS.md for
`pg_multixact`. "Not found" is bounded to these stores and today's date.

Where the claim under test came from is not recorded here; the question is
stated generically in README.md.

## Sources (public)

- PostgREST issue 3673, "Surprising infinite retrying of SQL statement on a
  replica causes replication lag" (closed):
  https://github.com/PostgREST/postgrest/issues/3673
- PostgREST pull request 4222, "fix: do not retry transactions on `40001` SQL
  error", merged 2026-04-27T19:30:11Z (read with `gh pr view` and `gh pr diff`):
  https://github.com/PostgREST/postgrest/pull/4222 . Its diff swaps
  `SQL.transaction` for `SQL.transactionNoRetry` in `MainTx.hs` and the schema
  cache and config queries, and adds a replica test that expects HTTP 500 with
  code `40001`.
- PostgREST v16.0 release notes (2026-08-07): "Fix automatic transaction
  retries on `40001 (serialization_failure)` errors to prevent replication lag
  by @laurenceisla in #3673": https://github.com/PostgREST/postgrest/releases/tag/v16.0
  . No release note of v14.0 to v14.18 or v16.1 to v16.6 contains `40001` or
  `serializ` (26 release bodies grepped with `gh release view`); only the
  release notes were searched, not the commit history, so a backport that the
  notes do not mention is not excluded here (the 14.18 binary answers it, RS01).
- Request transaction call sites, raw files at the tags: v12.2.12
  `src/PostgREST/Query.hs` line 81 and v13.0.8 `src/PostgREST/Query.hs` line 88
  (`transaction = if prepared then SQL.transaction else SQL.unpreparedTransaction`);
  v14.18 `src/PostgREST/MainTx.hs` line 101 (same expression); v16.0
  `src/library/PostgREST/MainTx.hs` line 89 and v16.6 line 96
  (`SQL.transactionNoRetry isoLvl txMode ...`).
- hasql-transaction 1.0.1.4 (commit 57a6ff13fbf83172b07ba72771c73a91faf81ab4),
  `library/Hasql/Transaction/Private/Sessions.hs`: `inRetryingTransaction` is
  `fix $ \retry -> do ... Nothing -> retry`, with no counter and no delay, and
  `handleTransactionError` retries when the server error code is `"40001"` and
  rethrows anything else. `Transaction.run` calls it. Version 1.1 added the
  `"40P01"` clause (the changelog on Hackage reads "Add automatic retry on
  deadlock errors (code 40P01)"). hasql-transaction 1.2.1 exports
  `transactionNoRetry`.
  https://github.com/nikita-volkov/hasql-transaction
- Which hasql-transaction each image carries is measured (RS00), because the
  14.18 source tree's nix overlay names 1.1.0.1 and the shipped binary does not
  carry it (see RS00 below).

## Environment

Vantage: Docker Desktop on an Apple-silicon Mac, shared with other lab workers
running their own containers at the same time (RS00 `containers_running_on_host`
counts them at the start of the run). Rates in this file (attempts per second,
bytes per second) therefore move with the host's load, by up to 4x between
runs of the same arm; per-attempt quantities (log bytes, multixacts per
attempt) do not. Linux/arm64 images, nothing under emulation.

## Run history, 2026-12-03

All runs on one Docker Desktop VM (`docker info`: server 29.10.1, 10 CPUs,
7.7 GiB, kernel 7.0.14-linuxkit, aarch64; RS00 counted 5 containers running on
it at the start of the run that is cited, 11 at the start of a smoke run). Postgres:
`supabase/postgres` 17.11.0.004 (`select version()`: PostgreSQL 17.11 on
aarch64-unknown-linux-gnu), image
`public.ecr.aws/supabase/postgres:17.11.0.004@sha256:b15d862126dd2dac02da524696ccfde2dcce2ceaee0a58973b2727befe492706`,
whose manifest-list digest equals the one Docker Hub served for the
`supabase/postgres:17.11.0.004` tag the same day (`docker buildx imagetools
inspect`). `pg-minor-17-11` pinned the same tag with a different digest on
2026-10-10; the tag was not compared across the two dates. PostgREST images
(Docker Hub, pinned by manifest-list digest in `lib/versions.ts`): 12.2.12,
13.0.8, 14.18, 16.0 and 16.6, each reporting its own version from
`postgrest --version` (RS00). Data directory on a tmpfs; Postgres log on
stderr as the image ships it, read with `docker logs`.

Artifacts (redacted copies, each with a `.facts.md` beside it), all under
`out/2026-12-03/`; the modules were run one probe each:

| module | artifact | status |
|---|---|---|
| RS00 | `run-2026-12-03T07-00-26-274Z.json` | cited |
| RS01 | `run-2026-12-03T07-25-45-718Z.json` | cited (all five versions, n = 3) |
| RS01 | `run-2026-12-03T07-00-34-860Z.json` | superseded: three error-line cells are negative (12.2.12 GET arm -88311, 13.0.8 trial 3 -55510, 14.18 trial 3 -47782), because the Postgres container's docker log hit its 100 MB cap and was dropped between two reads; the sequence and rollback counts in it are valid. The re-run raised the cap to 400 MB and marks such a cell "not counted" (none was needed in the cited run) |
| RS02 | `run-2026-12-03T07-15-47-485Z.json` | cited |
| RS03 | `run-2026-12-03T07-42-35-415Z.json` | cited |
| RS03 | `run-2026-12-03T07-19-45-837Z.json` | superseded: arm C measured 0.126 to 0.129 multixacts per entry in it against 0.039 to 0.049 in the cited run (see RS03), and its `computed_days_to_freeze_max_age_at_B_rate` for 16.6 divides one entry by a few milliseconds and means nothing |
| RS04 | `run-2026-12-03T07-23-51-157Z.json` | cited |

A first attempt at the whole battery in one probe hung inside RS02 for 11
minutes (a Bun shell `docker logs` call with no child process left), was
killed, and wrote no artifact; RS01's results from that attempt were lost with
it. The rig now runs subprocesses through `Bun.spawn` with a kill timer, every
Postgres query has a `query_timeout`, modules declare `timeoutMs`, and `make
all` publishes one module at a time.

## RS00 - the images (cited artifact `run-2026-12-03T07-00-26-274Z.json`)

- Each PostgREST image reported its version: 12.2.12 (`cd3cf9e`), 13.0.8, 14.18,
  16.0, 16.6.
- **hasql-transaction in the binaries.** `docker cp` of `/bin/postgrest` out of
  a created container, then a search for the string `hasql-transaction-<version>`:
  1.0.1.4 in 12.2.12, 13.0.8 and 14.18; 1.2.1 in 16.0 and 16.6. (The 14.18
  source tree's nix overlay names 1.1.0.1; the shipped binary does not carry it.
  Whether the managed platform's PostgREST is the Docker Hub build is not
  known.)
- Logging as the image ships it, from `pg_settings`: `logging_collector` off,
  `log_destination` stderr, `log_line_prefix` `%h %m [%p] %q%u@%d ` (source:
  configuration file; compiled-in default `%m [%p] `), `log_min_messages`
  warning, `log_min_error_statement` error, `log_error_verbosity` default (all
  three at their compiled-in defaults). `log_statement` is `ddl` for the
  `postgres` and `authenticator` roles (the `supabase_admin` role carries its
  own `none`). `autovacuum_multixact_freeze_max_age` 400000000;
  `max_connections` 100.
- Role settings in the image: `anon` `statement_timeout=3s`, `authenticated`
  `statement_timeout=8s`, `authenticator` `statement_timeout=8s` and
  `lock_timeout=8s`, `service_role` none.

## RS01 - RPC that raises 40001 (cited artifact `run-2026-12-03T07-25-45-718Z.json`)

Setup: `rs_raise_40001()` does `perform nextval('public.rs_attempts')` and then
`raise exception 'try again' using errcode = '40001'`, called as `POST
/rpc/rs_raise_40001` with no JWT (role `anon`). The sequence is not rolled back,
so it counts entries into the function. n = 3 trials per version, a fresh
PostgREST container per trial.

Client outcome and attempts, arm a (the client gives up after 5 s, the counter
is then read for 8 more seconds, then PostgREST is killed):

| PostgREST | client | entries when the client gave up (3 trials) | entries in the next 8 s | counter still rising at the end of those 8 s |
|---|---|---|---|---|
| 12.2.12 | no answer, client timeout at 5.0 s, 3 of 3 | 23149-24938 | 34951-39523 | 3 of 3 |
| 13.0.8 | no answer, 3 of 3 | 18567-25844 | 27674-35493 | 3 of 3 |
| 14.18 | no answer, 3 of 3 | 7746-21044 | 29044-36463 | 3 of 3 |
| 16.0 | HTTP 500, code `40001`, after 2 to 3 ms, 3 of 3 | 1 | 0 | 0 of 3 |
| 16.6 | HTTP 500, code `40001`, after 2 to 3 ms, 3 of 3 | 1 | 0 | 0 of 3 |

`pg_stat_activity` at the end of the 8 s showed two request backends on the
retrying versions (the looping request's and the connection the unrelated
request had used) and one idle backend on 16.0 and 16.6. The looping backend
was in a different phase of its BEGIN / call / ABORT cycle at each look
(`active`, `idle`, `idle in transaction`, `idle in transaction (aborted)`), so
the state at one instant says nothing; the rising counter is the evidence.

- **Count check (three independent counts agree).** In all 9 retrying trials the
  entries counted by the sequence equal the `ERROR:  try again` lines in the
  Postgres log, and `pg_stat_database.xact_rollback` rose by the same number or
  one more (for example 14.18, trial 1: 54403 entries, 54403 log lines, 54404
  rollbacks). One failed attempt is one rollback.
- **Rate in the first 5 s**, 3 trials: 12.2.12 4630-4988 entries per second,
  13.0.8 3713-5169, 14.18 1549-4209. This host ran other containers during the
  batteries, so the rate is a host figure; the loop has no pause of its own.
- **Retry bound.** The retrying versions have no bound on the attempt count in
  these runs: 14.18 reached 864953 entries at 120 s with the client still
  waiting (arm e_wait, 1 run, client timeout at 125001 ms, no response); with
  the client gone after 5 s (arm e_gone, 1 run per version, `log_min_messages`
  set to `fatal` so the loop does not fill the host) the counters at 30 / 60 /
  90 / 120 s were 147596 / 301166 / 439718 / 593988 (12.2.12), 156182 /
  283682 / 334465 / 417810 (13.0.8) and 208741 / 439628 / 646858 / 867021
  (14.18). The source agrees (hasql-transaction 1.0.1.4 `inRetryingTransaction`
  is a `fix` loop with no counter and no delay).
- **The loop outlives the client.** In arm a the counter kept rising for the
  whole 8 s after the client gave up, in 9 of 9 retrying trials. A raw TCP
  socket closed by the client after 2 s (arm d1, one run per version, so the
  result does not depend on how `fetch` aborts) did the same: 9380 / 7301 /
  7027 entries when the socket closed and 14390 / 10294 / 7613 more in the next
  3 s (12.2.12 / 13.0.8 / 14.18); no response bytes were received.
- **Role timeouts do not end it.** The requests ran as `anon`, whose
  `statement_timeout` is 3 s; the loop ran 120 s. Each attempt is a new
  transaction, so the timer restarts. The 8 s of `authenticated` was not
  measured (no JWT was configured).
- **What ends it** (arm d, one run per retrying version): `pg_terminate_backend`
  on the request backend (1 backend terminated in each): 0 entries in the next
  2 s; PostgREST killed: 0 entries in the next 1.5 s. The first unrelated
  request after the termination answered 200 (12.2.12, 14.18) or `503
  PGRST001` after 1 ms (13.0.8); one request each, so a version difference is
  not claimed.
- **What the client sees when the loop is bounded** (arm b, `rs_flaky(k)`
  fails the first k entries then returns): k = 5 and k = 100 answered HTTP 200
  in 4 to 6 ms and 25 to 46 ms on the retrying versions, with 6 and 101
  entries (log lines 5 and 100). On 16.0 and 16.6 the same call is HTTP 500,
  code `40001`, 1 entry, in 2 to 4 ms.
- **GET** of a STABLE function raising 40001 (arm c; read-only transaction, so
  no counter; counted by `xact_rollback`, equal to the log lines): 11515 /
  12461 / 9766 rollbacks in the 3 s before the client gave up on 12.2.12 /
  13.0.8 / 14.18; 1 on 16.0 and 16.6 (HTTP 500, code `40001`).
- **Unrelated requests.** With the default pool of 10, one looping request did
  not stop an unrelated `POST /rpc/rs_ping` from answering 200 in 6 to 11 ms on
  the retrying versions (2 s into the tail, 9 of 9). With a pool of 2
  (`PGRST_DB_POOL=2`, acquisition timeout 3 s), two looping requests whose
  clients had given up after 1 s held both connections: the unrelated request
  got `504 PGRST003` after 3002 to 3004 ms in 9 of 9 trials on 12.2.12, 13.0.8
  and 14.18, and HTTP 200 in 2 to 4 ms in 6 of 6 on 16.0 and 16.6. A pool of 2
  is a local choice to make the exhaustion visible; with the default pool of 10
  the same would take ten looping requests, which was not run.
- CPU, one sample 2 s into the tail of the 14.18 trial 1: 46.43% (Postgres
  container) and 35.17% (PostgREST container) of one core, as `docker stats`
  reports.

Not measured in RS01: what the managed API gateway does with a request that
never answers and whether it closes the connection to PostgREST. For a request
queued behind a held pool, data-api-capacity DC12d recorded `504` `upstream
request timeout` after 125055 to 125066 ms, with 2 PostgREST log lines for
GET, HEAD and PATCH and 0 for `POST /rpc`; that is a different wait and is not
evidence for a looping function. Also not measured: the platform's PostgREST
build, replicas.

## RS02 - log bytes (cited artifact `run-2026-12-03T07-15-47-485Z.json`)

Measured as the growth of the Postgres container's stderr (`docker logs`), image
logging as shipped unless a row says otherwise. Each failed attempt writes
three records: ERROR, CONTEXT and STATEMENT (the whole statement PostgREST
generated).

| arm | result (n = 3 per arm, the same value in each) |
|---|---|
| `rs_flaky(k)`, retrying versions, k = 0 | 0 bytes, HTTP 200 (a successful call logs nothing at these settings) |
| k = 10 / 100 / 1000 on 13.0.8 and 14.18 | 9570 / 95700 / 957000 bytes per request, 957.0 bytes per failed entry, 10 / 100 / 1000 ERROR lines |
| k = 10 / 100 / 1000 on 12.2.12 | 9590 / 95900 / 959000 bytes, 959.0 per failed entry |
| 16.0, 16.6, any k | 957 bytes per request: one failed entry, HTTP 500 |
| `rs_raise_40001` loop for 4 s, then PostgREST killed, per entry | 802.0 (12.2.12), 800.0 (13.0.8, 14.18) bytes |
| the same loop, bytes per second in the first 4 s | 2123696-2697928 (12.2.12), 2506400-3116800 (13.0.8), 2521600-3113600 (14.18) |

The per-entry figure depends on the statement text: `rs_flaky(k)` takes a
parameter and its generated statement is longer than `rs_raise_40001()`'s. The
log lines the loops wrote equal the entries the sequence counted (checked per
trial).

Other logging settings, 14.18 only, `rs_flaky(200)`, applied with ALTER SYSTEM
(and reset after each arm):

| setting | bytes per request | per failed entry |
|---|---|---|
| as shipped (957.0 per entry from the rows above, k = 200 not run as shipped) | 191400 by multiplication, not a run | 957.0 |
| compiled-in `log_line_prefix` and `log_statement` (`%m [%p] `, none) | 171000 | 855.0 |
| `log_statement = all` | 573301 | 2866.5 |
| `log_min_error_statement = panic` (no STATEMENT record) | 43200 | 216.0 |
| `log_error_verbosity = terse` | 165400 | 827.0 |
| `alter role authenticator set log_min_messages = 'fatal'` run as `postgres`, on new PostgREST connections | 0 (`ALTER ROLE` returned ok; 0 ERROR lines) | 0 |

Computed from the loop rows, not measured: 2521600 to 3113600 bytes per second
is 9.1 to 11.2 GB per hour and 218 to 269 GB per day on this host; an
unpublished smoke run of the same loop while 11 containers ran on the host
moved 496062 bytes per second. Neither figure is a volume fill:
no run wrote into a volume of a stated size.

Not measured in RS02: the platform's log pipeline, shipping, rotation and
retention; disk usage of a managed project; `logging_collector` on.

## RS03 - pg_multixact (cited artifact `run-2026-12-03T07-42-35-415Z.json`)

Server logging `fatal` for the module (it changes no locking); n = 3 per arm,
the client gives up after 6 s, PostgREST is killed, counters read 2.5 s later.
MultiXactIds created is the rise of `mxid_age(datminmxid)`.

| arm (PostgREST 14.18) | entries (3 trials) | MultiXactIds created | per entry |
|---|---|---|---|
| A: `rs_share_raise` (FOR SHARE on 10 rows, then raise 40001), nobody else locking | 43550-46423 | 0 | 0 |
| B: the same, a separate session holds FOR SHARE on the same 10 rows in an open transaction | 45915-46413 | 45915-46413 | 1 |
| B2: `rs_keyshare_raise` (FOR KEY SHARE), session holds FOR KEY SHARE | 42843-44951 | 42843-44951 | 1 |
| C: two simultaneous requests of `rs_share_raise`, nobody else | 67062-69146 (both loops) | 2642-3373 | 0.046 |
| D: control, the holder session only, no request | 0 | 0 | n/a |
| E: `rs_share_flaky(20000)` against a FOR SHARE holder, ends by itself (HTTP 200 after 20001 entries; 2 trials) | 20001 | 20001 | 1 |

- **A second locker is what makes the multixact.** A single looping caller on
  rows nobody else locks created none in 3 of 3 trials (each 43550 to 46423
  entries), and the control created none. With another transaction holding the
  same row locks, every entry created one MultiXactId (B, B2, E: 1 per entry in
  every trial). Two looping callers overlapped often enough to create 0.046 per
  entry (2642 to 3373 per trial); the superseded first run measured 0.126 to
  0.129 for the same arm, so the overlap rate moves between runs and is not a
  constant.
- **Rate.** B and B2 created 7139 to 7733 MultiXactIds per second on this
  host. Computed, not measured: `autovacuum_multixact_freeze_max_age` is
  400000000, which at 7139 to 7733 per second is 0.6 days of such a loop (the
  artifact's `computed_days_to_freeze_max_age_at_B_B2_rates`). What happens when
  the limit is reached was not run.
- **Directory sizes (`du -sb` inside the container), arm E trial 1 and 2.**
  20001 MultiXactIds grew `pg_multixact/offsets` by 81940 and 81920 bytes (4.1
  per MultiXactId) and `pg_multixact/members` by 204820 and 196628 bytes (9.8
  to 10.2 per MultiXactId, two members each). The SLRU pages are written
  lazily, so the per-arm growth of arms A to D lags the counters; the
  directories only grow, in this run from 8252 to 2941208 bytes (members) and 1155212
  (offsets) over all arms.
- **WAL.** The insert position moved about 605 bytes per entry in arm A (no
  multixact; what the 605 consists of was not broken down) and about 661 in
  B, B2 and E (a difference of roughly 56 with a multixact). This is a side
  measurement.
- On 16.6 each request is one entry: arm A 0 MultiXactIds, B and B2 1, C 0 (n = 3
  per arm), so nothing accumulates there.

Not measured in RS03: vacuum's effect on the directories, the freeze-age limit
being reached, other row counts per call, FK-driven FOR KEY SHARE, a hosted
project.

## RS04 - genuine 40001 vs RAISE 40001 vs other codes (cited artifact `run-2026-12-03T07-23-51-157Z.json`)

n = 3 per arm and version.

| call | 12.2.12, 13.0.8, 14.18 | 16.0, 16.6 |
|---|---|---|
| `rs_raise('40001')` (RAISE in the function) | no answer inside 2.5 s, 6887 to 9553 entries per trial | HTTP 500, code `40001`, 1 entry |
| `rs_raise('40P01')` | HTTP 500, code `40P01`, 1 ms to 2 ms, 1 entry | same |
| `40000`, `55P03`, `57014` | HTTP 500 with that code, 1 entry | same |
| `P0001` (RAISE's default) | HTTP 400, code `P0001`, 1 entry | same |
| `PT402` | HTTP 402, code `PT402`, 1 entry | same |
| `SQLSTATE 'PGRST'` with JSON message and detail | HTTP 402, code `RS402` (the body's own code), 1 entry | same |
| `23505` | HTTP 409, 1 entry | same |
| 40001 caught in a nested block, re-raised as `PT409` | HTTP 409, code `PT409`, 1 entry | same |
| genuine write skew, two simultaneous `SERIALIZABLE` requests (each reads, sleeps 1 s, writes) | both HTTP 200, 3 entries in 3 of 3 trials: the loser latency 2003 to 2009 ms against 1002 to 1007 ms for the winner | one HTTP 200 and one HTTP 500 code `40001` after 1003 to 1008 ms, 2 entries, 3 of 3 |
| genuine `REPEATABLE READ` concurrent update (a row another session updated, then committed) | HTTP 200 after 1502 to 1504 ms, 2 entries, 3 of 3 | HTTP 500 code `40001` after 1503 ms, 1 entry, 3 of 3 |

- Every 200 body of the genuine-conflict calls reported the isolation level the
  function asked for (`serializable`, `repeatable read`) through
  `current_setting('transaction_isolation')`, on all five versions, so the
  function-level `SET default_transaction_isolation` took effect.
- **`40P01` was not retried by any version in the list.** hasql-transaction
  1.1 added a retry on `40P01` (its changelog); the three retrying binaries
  carry 1.0.1.4, which retries `40001` only, and a function-raised `40P01`
  answered once on all five versions. A deadlock detected by the server was not
  run (RS04 raises the code from the function); whether the same holds for one
  is not claimed.
- What stops the loop from the function side, measured: any other SQLSTATE, a
  `PTxyz` code, a custom `PGRST` error, or the nested-block catch with a
  re-raise. A genuine conflict was retried on the retrying versions in both
  conflict arms; the module did not separate a conflict raised inside the
  function from one raised at COMMIT, and did not try catching a genuine one in
  the function.

## Answers

- **Does PostgREST retry a function-raised `40001`?** Yes on 12.2.12, 13.0.8 and
  14.18, with no bound seen: no answer in 5 s (9 of 9), the counter still
  rising 120 s after the client left (1 run per version), source: an
  unbounded `fix` loop. No on 16.0 and 16.6: one attempt, HTTP 500, code `40001`.
  The release notes and pull request put the change in v16.0 and RS01 and RS04
  measured 16.0 as not retrying. Whether the managed platform runs a 14.x or 16.x
  build now was not checked here; the lab last recorded 14.18 on 2026-11-10 (logs-volume LV04; corrected in the 2026-12-03 stocktake, this line first said 2026-10-26).
- **Log volume.** 957 bytes per failed attempt of `rs_flaky` (800 for
  `rs_raise_40001`) at the image's logging, 2.1 to 3.1 MB per second of loop on
  this host; the lever measured is the log setting: no STATEMENT record 216 bytes
  per attempt, `log_min_messages = fatal` on `authenticator` 0.
- **pg_multixact.** Grows by one MultiXactId per attempt when another
  transaction holds a FOR SHARE or FOR KEY SHARE lock on the same rows, and not
  for a lone caller (0 in 3 of 3 trials, 43550 to 46423 entries each); two
  loops on the same rows created 0.046 per entry.
- **Genuine conflicts** are absorbed on the retrying versions and reach the
  client as HTTP 500 code `40001` from 16.0.
- **What ends a loop** (retrying versions): the request's Postgres backend
  terminated, or PostgREST stopped (RS01 arm d, one run per version each); the
  client leaving and the role's 3 s `statement_timeout` did not. On the
  function side, raising any SQLSTATE other than `40001` stops it (RS04).
- **Levers, with what rests on what.** Raise a different code for a business
  "try again" (`PT409` or `P0001`; RS04, measured on all five versions). Kill a
  loop with `pg_terminate_backend` on the `authenticator` backend (RS01 d2,
  local; logs-volume LV04e recorded that the `postgres` role can do this on a
  managed project, 2 of 2). Quiet the log with `alter role authenticator set
  log_min_messages` or `log_min_error_statement` (RS02, local; logs-volume
  LV04d and LV05d recorded that a role setting reaches pooled PostgREST
  connections only after they are replaced, about 1750 s, or after `notify
  pgrst, 'reload schema'`). Move to PostgREST 16.0 or later for the
  non-retrying behaviour (RS01, RS04); whether and when the managed platform
  does is not known here.
