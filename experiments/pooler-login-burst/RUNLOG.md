# pooler-login-burst - RUNLOG

## Question

Does a burst of new client logins (TLS + SCRAM + `auth_query`) on the
dedicated pooler (PgBouncer, port 6543) slow queries on client connections
that are already open, while Postgres itself has headroom? And at what login
rate does that start?

## Hypotheses and predictions

- H1 (event loop): the dedicated pooler is one PgBouncer process, so login work
  (TLS handshake, SCRAM, the `auth_query` round trip) runs on the same event
  loop that relays queries for open connections. Predicts: `SELECT 1` latency
  on held 6543 connections rises with the login rate, the direct-5432 probe
  stays flat, the `tlsonly` steps (TLS handshake, no auth) show part of the
  rise, and the `reuse` steps (same query rate on persistent connections) show
  none. One per-core CPU series near 100 % during login steps.
- H2 (pool growth): PgBouncer opens one server connection at a time per pool
  (`launch_new_connection` in `src/objects.c`, "Allow only a single connection
  attempt at a time", unchanged at tags pgbouncer_1_19_1, 1_21_0, 1_25_0), so
  clients queue while the pool grows below `default_pool_size`. Predicts:
  client waiting > 0 while server connections are below the pool size, early
  in each login step. Weakly tested here: each login runs one short
  `SELECT 1` and disconnects, so few server connections are needed at once
  (smoke: 2-4 idle). A step that holds many concurrent transactions would be
  needed to test it properly.
- Null: the held-connection probe is flat at every rate; any rise is the load
  generator or the network (watch loadgen CPU and event-loop lag per step).

## Design

`run.sh` (full) or `run.sh --smoke`. One throwaway project in the Team-plan lab
org, ap-southeast-1; full run on 4XL (`PLB_SIZE` overrides), smoke on Small.
Two probe connections per path (dedicated 6543, direct 5432 or shared session
pooler) run `SELECT 1` every 100 ms in their own process. Steps: baseline (0),
`tls` new logins at 50/100/200/400/800 per s, `plaintext` (only if 6543
accepts `sslmode=disable`), `reuse` at the same rates, `tlsonly` at
200/400/800; 60 s load, 30 s rest, two repeats. Per step: Metrics API
`pgbouncer_*` scrapes (waiting, maxwait, server active/login/idle, wait-seconds
and `process_cpu_seconds_total` deltas, per-core CPU), `pg_stat_activity` on
the comparison path, loadgen CPU and event-loop lag. Output
`out/<stamp>/summary.{md,json}` (refs, passwords and the db address scrubbed);
raw evidence in the gitignored `evidence/<stamp>/`.

Vantage: the load generator is one macOS host in Singapore. Clients spread
over many hosts in the database's region would behave differently, so any
per-second figure holds for this vantage and 4XL only. Which process
`process_cpu_seconds_total` belongs to is not established.

## Prior art (searching-prior-art ledger, 2026-12-29)

- checked, none measures login bursts against held-connection latency:
  AGENTS.md key facts and RUNLOGs for pooler-checkout, medium-serverless (MS08
  dedicated-pooler CPU under pgbench, MS09), pooler-semantics,
  observability-surface (OB06e: the `pgbouncer_*` Metrics API series; no
  PgBouncer process CPU series), data-api-capacity (DC08b: waiting with free
  slots on 4XL, in PostgREST's pool, not PgBouncer).
- checked: lexicanum pages that mention PgBouncer (observability surface,
  data-api capacity, resilience runbook `EAUTHQUERY` timeout); no login-rate
  measurement.
- checked: supabase/postgres `ansible/files/pgbouncer_config/pgbouncer.ini.j2`
  (scram-sha-256, `auth_query`, `;so_reuseport = 0` commented out at line 299
  of 29a3c686); supabase-admin-api `optimizations/pgbouncer.go` (4XL
  `default_pool_size` 32, `max_client_conn` 3000); PgBouncer `src/objects.c`
  `launch_new_connection`; PgBouncer config reference for `so_reuseport` ("a
  way to get PgBouncer to use more CPU cores").
- checked: internal chat and issue tracker (session history search timed
  out). They agree the pooler runs as one process per host; no measurement of
  a login-rate threshold. Details on the board card, not here.

## Runs

### Smoke run 1 - 2026-12-29 03:31 UTC (Small, image 17.12.0.012) - FAILED, no data

The project was healthy 13 s after create, then `db.<ref>.supabase.co` gave
`getaddrinfo ENOTFOUND` for 5 minutes and no connection was made. Cleanup:
DELETE 200, absence confirmed. Cause: the known macOS vantage issue
(`dns.lookup` misses the AAAA-only db host while `dns.resolve6` works; see the
AGENTS.md vantage notes). Fix: resolve once with `resolve6`/`resolve4` and pass
the literal address to every client. Second defect: the PgBouncer version
lookup read `ansible/vars.yml`, which no longer has `pgbouncer_release` at
17.12.0.012; the image installs PgBouncer from nix
(`ansible/tasks/setup-pgbouncer.yml`) and pins it in `nix/pgbouncer.nix`
(`tag = "pgbouncer_1_26_2"` at commit 29a3c686). The resolver reads that file
first now.

### Smoke run 2 - 2026-12-29 04:41 UTC (Small, image 17.12.0.012) - pipeline OK

`out/smoke-20261229-044137/`. Healthy after 12 s; PgBouncer 1.26.2 per
`nix/pgbouncer.nix`; direct 5432 reachable (AAAA 1, A 0), so it is the
comparison path; plaintext on 6543 accepted. Five 10 s steps at 0 or 50 per s
(baseline, tls, plaintext, reuse, tlsonly): 49.9-50 ok/s, 0 load errors, 0
probe errors, 3,051 probe samples, 27 metrics scrapes, 40 metric families.
Probe round trip from this vantage is about 9 ms p50 on both paths. Cleanup:
DELETE 200, verified absent. Smoke steps are too short to read anything about
H1 or H2; per-step DB CPU was null in four of five 10 s steps (needs two
scrapes inside a step). Fixed after this run: the reuseport flag check
(matched the commented line, reported `true`), counter names
(`queries_pooled_total`, `queries_duration_seconds_total`,
`process_cpu_seconds_total`), and server active/login/idle columns in the
table.

### Full run 1 - 2026-12-29 04:45-05:28 UTC (4XL, image 17.12.0.012, PgBouncer 1.26.2) - cut off at S28

`out/20261229-044509/` (rebuilt with `orchestrate.mjs --rebuild`; the harness
session ended at 05:28 during S28 and the process was killed before its
summary and cleanup ran). Repeat 1 complete (S01-S19), repeat 2 through S27
(baseline, tls 50-800, plaintext 50-100). Comparison path direct 5432, from the
same Mac as the 6543 probe. Probe numbers are `SELECT 1` round trips from
Singapore (about 9 ms p50 idle on both paths).

| step | variant | logins/s target (ok/s) | 6543 p50/p95/p99 ms | direct p50/p95/p99 ms | samples >50 ms 6543/direct | waiting max | DB cpu % (max core) |
|---|---|---|---|---|---|---|---|
| S01 | baseline | 0 | 9.2/13.0/20.0 | 9.1/12.3/15.7 | 0/0 | 0 | 0.7 (2.2) |
| S03 | tls | 100 (100) | 12.2/22.5/31.8 | 10.0/15.5/22.3 | 2/2 | 0 | 3.3 (12.4) |
| S04 | tls | 200 (183) | 51.0/129.4/144.4 | 11.3/20.6/37.6 | 611/4 | 0 | 2.8 (15.3) |
| S23 | tls (rep 2) | 200 (182) | 57.3/138.6/161.9 | 11.4/23.3/33.3 | 669/2 | 0 | 6.3 (67.7) |
| S09 | plaintext | 200 (189) | 10.6/20.0/30.9 | 10.4/19.2/34.3 | 2/3 | 0 | 1.5 (2.9) |
| S10 | plaintext | 400 (227) | 11.2/22.1/32.0 | 10.8/21.9/32.0 | 2/3 | 0 | 1.2 (1.8) |
| S11 | plaintext | 800 (243) | 12.7/27.5/40.4 | 12.5/25.6/37.9 | 4/4 | 0 | 1.9 (3.2) |
| S17 | tlsonly | 200 (186) | 29.5/79.0/120.7 | 10.2/18.9/26.9 | 231/1 | 0 | 3.8 (40) |
| S14 | reuse | 200 q/s (200) | 8.7/12.1/15.2 | 8.7/12.5/15.6 | 0/0 | 0 | 0.2 (0.8) |
| S16 | reuse | 800 q/s (800) | 9.2/14.0/26.4 | 8.9/13.4/34.2 | 4/4 | 0 | 0.4 (1.3) |
| S05 | tls | 400 (110) | 9.8/974.7/1630.0 | 11.0/22.3/33.8 | 145/1 | 730 | 5.4 (65.7) |
| S24 | tls (rep 2) | 400 (120) | 9.8/1064.6/1780.6 | 11.1/22.9/37.4 | 124/5 | 652 | 3.3 (42.6) |

Read (H1): at about 180 new TLS logins per second the held 6543 connections
slowed by about 40-50 ms at p50 and about 125-140 ms at p99 while the direct
probe from the same host barely moved (p50 11 ms; its p99 rose to 33-38 ms,
as it also did under plaintext 200, so that part is the vantage) and Postgres
CPU stayed under 7 %. (Corrected in the audit after the control run: the p99
rise first read 110-130 ms and the direct probe "flat".) The
same login rate without TLS (SCRAM + `auth_query` still on every login) left
the probe flat, and a TLS handshake with no auth reproduced about half of the
p50 rise and most of the p99 rise. So on this setup the stall needs TLS:
authentication without TLS does not register, while the full login over TLS
(handshake plus the encrypted SCRAM exchange) costs more than the handshake
alone. (Corrected after the control run: this read first said "most of the
rise".) Repeats: tls 200 twice (S04, S23); plaintext
200-800 and tlsonly once each (repeat 2 of those was the part cut off).

Not read as pooler limits: from about 200 attempted logins per second this Mac
failed many connects locally (`connect Unknown system error -65534`,
`ENETUNREACH`, `ETIMEDOUT`), so achieved rates top out near 180 (TLS) and 240
(plaintext) and the 400/800 steps measure the vantage as much as the pooler.
In those steps the pooler also queued 650-999 clients, logged `no more
connections allowed (max_client_conn)`, and held server active at 65; the
queue was still draining into the next step (S26 waiting max 999 at 50/s with a
flat probe). Per pool (max over the run, from the `user` and `database` labels): the
`auth_query` pool (database `postgres`, user `pgbouncer`, the `auth_user`)
reached 999 clients waiting with 33 servers active against `pool_size` 32,
while the application pool (`postgres`/`postgres`) reached 121 waiting with 32
of 32 active; `max_client_conn` 3000. So in these steps most "client waiting"
was logins queued for the password lookup, not queries waiting for a server,
and the `user` label on `pgbouncer_pools_client_waiting_connections` tells the
two apart. Why 32 lookups were in flight at once (each should take well under
a millisecond in Postgres) is not established; a stalled event loop answering
late would fit, untested. H2 (one server connection opened at a time) not
exercised: waiting 0 at every rate the vantage sustained cleanly.
Metrics API resolution: scraped every 3 s, the `pgbouncer_*` counters and the
per-core CPU values changed 41 times over the run, every 60.0-63.5 s (min 60.01,
median 60.03, max 63.50). So each step's "waiting max" and DB CPU come from
about one 60 s snapshot, "waiting 0" at 200/s means 0 at that instant only, and
the CPU figure is a mean over about a minute, which cannot show one core
pinned for seconds. Same shape as the DC05 staleness note for the pool series. `process_cpu_seconds_total` was not captured in
this run.

Cleanup: not run by the harness (killed with its session; SIGHUP was not
handled). The project was still `ACTIVE_HEALTHY` at about 05:50 UTC and was
removed with `orchestrate.mjs --sweep` (DELETE 200, verified absent), so it
ran about 65 minutes. SIGHUP now triggers the same cleanup.

### Control run - 2026-12-29 05:53-06:11 UTC (4XL, image 17.12.0.012) - complete

`out/20261229-055353/`, `PLB_ARMS=controls`: one pass of baseline, tls 200
(twice, as anchors), plaintext 200/400/800, tlsonly 200/400/800 and reuse 200
on a fresh project. Same Mac, same comparison path (direct 5432). PgBouncer
version unresolved this time: the unauthenticated GitHub API hit its rate
limit, and the message carried this host's public IPv4 into `summary.json`
(scrubbed by hand; `redactIp` in `lib/project.mjs` now drops it, with a
test). Same image tag as full run 1, which resolved 1.26.2.

| step | variant | logins/s target (ok/s) | 6543 p50/p95/p99 ms | direct p50/p95/p99 ms | samples >50 ms 6543/direct | 6543 samples | DB cpu % (max core) |
|---|---|---|---|---|---|---|---|
| S01 | baseline | 0 | 8.8/13.7/17.7 | 8.5/13.4/16.3 | 2/1 | 1200 | 0.5 (1.4) |
| S02 | tls | 200 (187) | 49.0/104.5/135.7 | 9.6/14.3/23.9 | 583/4 | 1201 | 2.1 (23.7) |
| S09 | tls | 200 (182) | 47.0/97.4/111.7 | 10.0/14.4/18.0 | 557/0 | 1200 | 6.5 (48.4) |
| S03 | plaintext | 200 (190) | 9.2/12.9/15.6 | 9.0/12.6/14.8 | 0/0 | 1200 | 1.5 (2.3) |
| S04 | plaintext | 400 (227) | 9.9/14.6/19.2 | 9.7/13.9/19.2 | 1/1 | 1200 | 1.3 (2.3) |
| S05 | plaintext | 800 (252) | 9.8/15.7/23.1 | 9.6/15.5/24.0 | 0/1 | 1200 | 2.3 (5.6) |
| S06 | tlsonly | 200 (184) | 23.7/49.4/59.0 | 9.5/13.4/17.7 | 52/0 | 1200 | 2.5 (28.3) |
| S07 | tlsonly | 400 (215) | 9.5/984.5/1066.5 | 10.1/14.7/18.7 | 153/0 | 1167 | 5.8 (65.7) |
| S08 | tlsonly | 800 (256) | 9.5/960.9/1079.9 | 9.9/15.7/21.7 | 159/2 | 877 | 3.5 (47.7) |
| S10 | reuse | 200 q/s (200) | 8.5/11.5/13.5 | 8.2/11.0/12.7 | 0/0 | 1200 | 0.8 (5.2) |

Read: the full-run result holds on a second project. tls at about 185/s
raised held-connection p50 to 47-49 ms and p99 to 112-136 ms (n=4 across both
runs: S04, S23, S02, S09); plaintext stayed flat (n=2 at about 190 and 227/s,
plus 243 and 252/s once each); a TLS handshake with no auth at about
185/s raised p50 to 24 ms and p99 to 59 ms (full run 1: 30 and 121), so TLS
alone gives part of the rise. Reuse flat. Pooler waiting 0 in every step
(one 60 s snapshot each).

Repeated, and missing from the full run 1 table above: tlsonly at 215 and 256
achieved handshakes/s gave the held 6543 connections a tail near 1 s (p95
960-985 ms, p99 1067-1080 ms, 150-160 samples over 50 ms) with p50 flat at
9.5 ms, and the probe recorded fewer samples (1167 and 877 of about 1200), so
some probe queries waited long enough to skip slots. Full run 1 had the same
for tlsonly 400/800 (S18, S19: 223-225 achieved/s, p99 1084-1583 ms), and a
longer one for tls at 400/800 attempted (S05, S06, S24, S25: 110-130
achieved/s, p99 1630-2250 ms, max 3929 ms, p50 9.8 ms except S25 at 30.7
ms). The local connect failures on this Mac do not explain it: plaintext at
800 attempted had the same failure count (32,879 vs 32,610 for tlsonly 800)
and a flat probe, and the direct probe on the same address stayed at its
baseline. Why the tail clusters at 1-2 s (a stalled loop, a retransmit
timer) is not established. (Audit after the control run: this paragraph
first called the tail new and left out S06, S18, S19 and S25.)

Cleanup: DELETE 200, verified absent at 06:11 UTC (about 18 minutes).

## Round 2 arms - method (results below, 2026-12-29)

Two arms added to the same harness (`./run.sh --arm pool-growth`,
`./run.sh --arm supavisor`; `--dry-run` prints the plan with no network,
`--smoke` shrinks both). Each
creates and deletes its own throwaway project exactly like the original run,
including the SIGINT/SIGTERM/SIGHUP cleanup. Results go to
`out/pga-<stamp>/` and `out/svp-<stamp>/`; raw per-client records and the
server-connection poll go to the gitignored `evidence/`.

### Arm A - pool growth under a query burst (dedicated pooler, transaction mode)

Hypothesis (H3): when N clients that already hold pooler connections start a
transaction at the same instant and the server pool holds fewer than N server
connections, the clients wait while PgBouncer opens server connections one at
a time per pool (PgBouncer 1.26.2, `src/objects.c` around line 1885, the gate
on `new_server_list`; the `min_pool_size` top-up in `src/janitor.c` around line
479 goes through the same gate). Line numbers are from a source read recorded
in the card, not re-read here.

Prediction: cold pool - per-query wait grows with arrival order and the
server-connection count rises roughly linearly; pre-grown pool - wait near 0.

Method: open N login-only clients through 6543 (`PGA_N`, default 260, lowered
to `default_pool_size` when the Management API reports a smaller pool, and the
summary says so); they hold no server connection. Four probes keep running
(2 on 6543, 2 on direct 5432). COLD: from a direct session,
`pg_terminate_backend` on every idle `postgres` backend that is not one of the
harness's own direct sessions (every direct session sets `application_name` to
`plb-direct-*`, every pooler session to `plb-ded-*`), wait 2 s. All clients
then run `SELECT pg_sleep(0.2)` released from one barrier. WARM: 0.5 s later
the same burst on the pool the cold burst grew. Three COLD/WARM pairs
(`PGA_PAIRS`), 10 s apart. A direct connection polls the matching
`pg_stat_activity` rows every 100 ms (total, active, and how many carry a
`plb-ded-*` name). Per run the summary has wait (latency minus 200 ms) p50,
p95, max, wait by arrival rank and by completion rank, the pool timeline, time
to reach N server connections, implied open rate (growth divided by time to
the peak count), and the probes' p50/p99 inside the burst window. The pooler
settings from `GET /config/database/pgbouncer` are recorded at the start.

Assumption, unverified offline: PgBouncer server connections appear in
`pg_stat_activity` as `usename = 'postgres'` and are told apart from our own
direct sessions only by `application_name`. The summary therefore includes a
`pg_stat_activity` grouping (user, application name, state, address class) after
login and after the first burst, so the filter can be checked against what it
selects. `PGA_SRV_ADDR=local` adds a loopback-or-socket address condition.

### Arm B - shared pooler under the same TLS login bursts

Hypothesis (H4): the shared pooler (Supavisor) shows a different login-burst
profile from the dedicated PgBouncer at the same offered rate. No prediction on
direction; the arm measures it. Steps (new connection per attempt, TLS, SCRAM,
`SELECT 1`, close), 60 s each (`SVP_DUR_S`), 30 s apart, at 100, 150 and 180
attempts per second (`SVP_RATES`), interleaved: dedicated 100, shared 100,
dedicated 150, shared 150, dedicated 180, shared 180. The shared pooler is
used in transaction mode with user `postgres.<ref>`, host and port from
`GET /config/database/pooler` (`SVP_SHARED_PORT` overrides the port, default
6543). Two extra probe connections run `SELECT 1` every 100 ms on the shared
pooler beside the dedicated and direct probes, so each step reports shared,
dedicated and direct p50/p99/max, plus achieved rate, connect errors and the
login latency distribution as in the original steps.

### Vantage limits

- The Mac driving the load cannot hold much above 180 TLS logins per second
  (the original run's achieved rates plateau near 185-250 per second whatever
  the offered rate), so arm B stops at 180.
- The Metrics API refreshes about every 60 s (see above), so any pooler gauge
  is one snapshot per step; arm A relies on `pg_stat_activity` at 100 ms for the
  pool timeline, not on the Metrics API.
- Arm A needs the direct 5432 path to read `pg_stat_activity`; if it is
  unreachable from the vantage the arm stops with that message.
- Output passes through a shape redactor (addresses, supabase hostnames,
  ref-shaped tokens, known secrets) on top of the original scrub; the
  `pg_stat_activity` grouping carries an address class, never an address.

## Round 2 runs

### Smoke runs - 2026-12-29 10:40-10:43 UTC (Small, image 17.12.0.012, PgBouncer 1.26.2)

`out/smoke-pga-20261229-104030/`, `out/smoke-svp-20261229-104211/`; both
projects deleted and verified absent. The filter assumption above holds:
PgBouncer server connections show up as `usename = 'postgres'` over loopback
carrying the client's `application_name` (`plb-ded-*`), and the `auth_query`
connections as `usename = 'pgbouncer'`, which the filter leaves out. The
Management API does not return `default_pool_size` for this project, so N is
not lowered; the pool plateau shows the size instead (15 on Small). The cold
reset leaves 1 server connection, not 0: the dedicated probe takes one back
within the 2 s pause. `pg_terminate_backend` on idle server connections caused
0 probe errors (497 samples). The first launch failed before creating anything
(`node_modules` missing in a fresh worktree, carded as dotfiles#1730).

### Full run, arm A - 2026-12-29 10:44-10:47 UTC (4XL, image 17.12.0.012, PgBouncer 1.26.2)

`out/pga-20261229-104411/`; N 260 (260 opened, 0 failed), 3 cold/warm pairs,
`SELECT pg_sleep(0.2)`, project deleted and verified absent. Pooler settings
from the API: transaction mode, `reserve_pool_size` 1, `server_idle_timeout`
600, `server_lifetime` 3600, `query_wait_timeout` 80.

| pair | kind | wait p50 / p95 / max (ms) | pool before -> peak | time to peak (ms) | first 26 arrivals wait p50 (ms) |
|---|---|---|---|---|---|
| 1 | cold | 876.7 / 1626.8 / 1692.8 | 1 -> 32 | 323 | 131.6 |
| 1 | warm | 814.1 / 1420.2 / 1618.8 | 32 -> 32 | - | 17.4 |
| 2 | cold | 877.3 / 1626.6 / 1692.4 | 1 -> 32 | 324 | 159.7 |
| 2 | warm | 819.6 / 1422.3 / 1620.6 | 32 -> 32 | - | 19.1 |
| 3 | cold | 876.0 / 1624.0 / 1689.8 | 1 -> 32 | 335 | 218.4 |
| 3 | warm | 814.1 / 1424.8 / 1622.0 | 32 -> 32 | - | 12.5 |

H3 supported. In all three cold bursts the server-connection count rose in a
straight line, about 10 per 100 ms poll (2-4 at +20-33 ms, 13-14 at +122-135
ms, 23-24 at +223-235 ms, 32 at +323-335 ms), so about 10 ms per new server
connection, one after another. On the same measure (growth over time to
peak) the Small smoke run gave 66.4 connections/s, about 15 ms per connection
(one try, 14 steps at 100 ms polls; its completion ranks suggest about 11 ms),
so 4XL opened connections about 1.5x faster but still one at a time.
(Corrected 2026-12-29 after an independent check: this read first compared
Small's completion-rank figure with 4XL's poll figure and said the step "did
not shrink".) The pool stopped at 32 on 4XL, the same `pool_size` 32 the
Metrics API reported in full run 1.

Probe errors (7 lines, none inside a burst window): Postgres restarted at
10:45:49, 5 s after the project reported healthy and 21 s before the first
burst (5 lines: "the database system is shutting down", including PgBouncer's
cached `server_login_retry` error); one connect timeout at 10:46:04 while it
recovered; one "terminating connection due to administrator command" on a
dedicated probe at 10:46:43, the pair 3 cold reset hitting the probe's server
connection. Why Postgres restarted right after provisioning is not
established.

How much of the wait that explains: the cold penalty is the growth time, about
0.3 s for 31 connections, felt mostly by the first wave (first 26 arrivals
waited 132-218 ms cold against 13-19 ms warm) and adding about 60 ms at p50 and
200 ms at p95 across the burst. The rest of the wait is the pool cap: 260
clients each holding a server connection for 200 ms through 32 connections
need about 8 rounds, about 1.6 s, which is the max in both cold and warm runs.
A pool pre-grown with `min_pool_size` would remove only the first part, and
only when the pool had shrunk (idle server connections close after
`server_idle_timeout` 600 s and are recycled after `server_lifetime` 3600 s).
The slowest 6543 probes waited behind the burst for 1.56-1.67 s (about 37
probe samples per burst window, so this is the slowest one or two, not a
stable p99; p50 stayed 8.7-10.2 ms) while direct probes stayed at p99 35-56
ms, so the queueing is in the pooler, not Postgres.

### Full run, arm B - 2026-12-29 10:47-10:58 UTC (4XL, image 17.12.0.012)

`out/svp-20261229-104700/`; shared pooler in transaction mode on 6543, project
deleted and verified absent. Connect = TLS + SCRAM login + `SELECT 1`, worst
load process; probes are `SELECT 1` on held connections.

| step | target | offered/s | ok/s | errors | connect p50 / p95 / p99 (ms) | shared probe p50 | dedicated probe p50 / p99 | direct probe p50 |
|---|---|---|---|---|---|---|---|---|
| V01 | dedicated | 100 | 100 | 0 | 117.1 / 180.8 / 252.2 | 7.34 | 12.77 / 35.72 | 10.54 |
| V02 | shared | 100 | 100 | 0 | 40.1 / 46.2 / 48.6 | 7.45 | 9.4 / 17.42 | 9.11 |
| V03 | dedicated | 150 | 150 | 0 | 139.5 / 207 / 274.7 | 7.49 | 17.23 / 54.06 | 10.51 |
| V04 | shared | 150 | 150 | 0 | 49.2 / 55.6 / 59.1 | 7.44 | 9.65 / 19.13 | 9.54 |
| V05 | dedicated | 180 | 176.4 | 210 | 195.2 / 276 / 326 | 7.52 | 29.82 / 79.34 | 10.6 |
| V06 | shared | 180 | 180 | 0 | 42.5 / 559.2 / 3062 | 7.54 | 9.46 / 17.73 | 9.18 |

At 100 and 150 logins per second, which the vantage holds cleanly, the shared
pooler logged clients in at 40-49 ms p50 (p99 under 60 ms) against 117-140 ms
p50 (p99 250-275 ms) on the dedicated pooler. Held-connection round trips were
within 2-3 ms of each other at idle (shared probe 7.3-7.5 ms, dedicated 9.4-9.7
ms in the shared steps), so the gap is login work, not network distance. The
dedicated probe's p50 rose with the login rate (12.8, 17.2, 29.8 ms) while the
shared and direct probes stayed flat: logins slow down queries on held
connections in the single PgBouncer process. Why the shared pooler logs in
faster is not measured here; Supavisor caching auth secrets (no `auth_query`
round trip per login) and running on many cores would fit, untested.

180/s is the vantage edge (see "Vantage limits"): the 210 dedicated errors are
`connect Unknown system error -65534` raised on this Mac, the same local error
full run 1 hit from about 180/s, and the shared step's tail (p99 3.06 s, 310
logins in flight at the worst moment, 0 errors) is not attributed to either
side. Login rates of several hundred per second and above need an in-region
Linux load generator.
Load generator CPU stayed at 9-12% of one core and event-loop lag p99 under
7 ms in every step.
