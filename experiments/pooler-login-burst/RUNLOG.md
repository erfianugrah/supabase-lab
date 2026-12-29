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
slowed by about 40-50 ms at p50 and about 110-130 ms at p99 while the direct
probe from the same host stayed flat and Postgres CPU stayed under 7 %. The
same login rate without TLS (SCRAM + `auth_query` still on every login) left
the probe flat, and a TLS handshake with no auth reproduced most of the rise.
So on this setup the stall tracks TLS handshake work in the single PgBouncer
process, not authentication. Repeats: tls 200 twice (S04, S23); plaintext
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
