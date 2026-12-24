# edge-burst - RUNLOG

The Edge Functions error-codes page (read 2026-11-04) gives one cause for
`RATE_LIMIT_EXCEEDED`: "The platform detected recursive or nested function
call behavior". Does a sustained, non-recursive burst against ONE function
draw it, and at what request rate? Org and project identifiers are not
recorded; the org plan is (Team, EB01a `org_plan`; why not Pro is in the
2026-11-04 section). Each process provisions its own throwaway
Micro through `POST /v1/projects` in ap-northeast-1 and EB99 deletes it.

Why a new experiment and not edge-function-limits EF15: that experiment
runs against one OpenTofu-managed project whose region is fixed in its
`experiment.tfvars`; this question needs a project in ap-northeast-1 created
and deleted inside the run, the self-provisioning shape of cron-behaviour
and pooler-checkout.

## Modules

| id   | mode        | question |
| ---- | ----------- | -------- |
| EB01 | destructive | Setup and control: Micro in ap-northeast-1, `eb-noop` and `eb-rpc` deployed through `POST /functions/deploy` (verify_jwt false), 20 sequential invocations each with `x-region: ap-northeast-1`; `x-sb-edge-region`, cf-ray colo, header names. |
| EB02 | destructive | `eb-noop` (no I/O, small JSON): open loop at 25, 50, 100, 200, 400, 800 req/s for 120 s each, 20 s apart, then one burst of 1,000 requests through at most 450 sockets (`PVLAB_EB_BURST_LANES`; 150 in run 2). |
| EB03 | destructive | `eb-rpc` (one supabase-js 2.118.0 `rpc("eb_ping")` per request, a `select 1` SQL function): the same steps. |
| EB99 | destructive | Delete the project, confirm it left `GET /projects`. |

## Method

- Vantage: this lab's Mac in Singapore, IPv4 only, Bun 1.3.14 `fetch`,
  keep-alive HTTP/1.1 (Bun's fetch got `http=http/1.1` from
  `https://www.cloudflare.com/cdn-cgi/trace`, 2026-11-04; the project host
  was not checked). Every request: `GET
  /functions/v1/<slug>` with `x-region: ap-northeast-1`, the legacy anon key
  as `apikey` and bearer. Neither function calls another function.
- Open loop (`lib/load.ts`): request i leaves at i / rate seconds whether
  or not earlier ones answered (5 ms ticks). A request due while 450 are in
  flight is counted `skipped_at_cap`, not queued. A step is flagged
  `client_limited` when any request was skipped, the achieved send rate was
  under 95 % of the plan, the p99 send lag passed 250 ms, the host paused,
  or (since run 2, below) any request got no HTTP answer; the flag marks a
  step as not a clean platform measurement and does not say which side
  caused it. Bun's fetch queues above 256 requests in flight by default (bun
  docs, "Simultaneous connection limit"); the Makefile sets
  `BUN_CONFIG_MAX_HTTP_REQUESTS=512` so the generator's cap binds first.
- Classes: the body's `code` with the status (`429_RATE_LIMIT_EXCEEDED`,
  `503_BOOT_ERROR`, `546_WORKER_RESOURCE_LIMIT`), `html_<status>` for a
  Cloudflare page, `<status>_empty` / `<status>_other`, and `client_*` for no
  HTTP answer (`client_unreachable` = `os error 51`). `eb-rpc` answers 200
  whatever the rpc returned and reports the rpc status in its body
  (`rpc_histogram`), so a non-200 HTTP status is the platform's.
- Stop rule: a step with more than 20 % non-200 ends the ramp; the burst
  still runs. No open-loop step of either run reached it; the rule does not
  apply to the bursts (run 1: 48.3 % and 51.4 % non-200).

## 2026-12-24 - EB01d runtime read and EB04 cold start

Same org and region as the run below, a new Micro (ready 27 s), deleted by
EB99 (DELETE 200, absent from `GET /projects` at once; 0 `ef-burst-`
projects afterwards). `make run IDS=EB01,EB04,EB99`, defaults (30 cold
invocations each after 60 s of no traffic, then 20 warm back-to-back).
Evidence: `out/2026-12-24/run-2026-12-24T08-36-01-664Z.json` (4 pass, 0 fail).

- EB01d: `eb-probe` reported `supabase-edge-runtime-1.79.1 (compatible with
  Deno v2.1.4)`. 22 response headers, among them `x-served-by:
  supabase-edge-runtime`, `x-deno-execution-id`, `x-sb-edge-region`,
  `sb-gateway-version: 1`, `sb-jwt-alg: HS256`, `endpoint-load-metrics:
  application_utilization:5,named_metrics.queue_depth:5`, `server:
  cloudflare`.
- Controls: `eb-noop` 20/20 200, p50 136 ms, p95 180 ms; `eb-rpc` p50 145
  ms, p95 183 ms.
- EB04, client-side total time from this Mac:

| arm | n | p50 | p95 | p99 / max | new worker | worker < 1 s old |
|---|---|---|---|---|---|---|
| cold (60 s idle before each) | 30 | 326 ms | 18,516 ms | 19,005 ms | 11 (36.7 %) | 11 |
| warm (back-to-back) | 20 | 113 ms | 174 ms | 174 ms | 1 (5.0 %) | 3 |

- A 60 s idle gap did not retire the worker: the reported ages ran 5 ms,
  60 s, 120 s, 180 s on one worker and then a new one started; the oldest
  worker seen was 199.6 s. Split by the worker's age at request start
  (derived from the 30 per-sample lines): new-worker answers 186 to 531 ms
  (median 381 ms, n 11); answers from an existing worker median 258 ms
  (n 19), 151 to 535 ms apart from the two below.
- Two answers took 19,005 ms and 18,516 ms (samples 23 and 29), both from an
  existing worker. Its age at request start was about 18.5 s more than the
  60 s gap predicts (199.6 s after 120.8 s; 78.5 s after a 4 ms-old worker),
  so the time passed before the handler ran, not in it or in a cold boot
  (derived). Which layer held the request (gateway, supervisor, a suspended
  worker resuming) was not determined. Both still returned 200. Do not quote
  this tail as a cold-start cost.
- Rerun the same day (#446), a new Micro, EB04 now recording each sample's
  `sb-request-id` and start time and EB04d reading `function_edge_logs` and
  `function_logs` for the window (`out/2026-12-24/run-2026-12-24T09-35-49-548Z.json`,
  4 pass): runtime now `supabase-edge-runtime-1.79.1-patch.1`. Cold 30/30
  200, p50/p95/max 311/387/453 ms, new worker 8 of 30; warm p50 106 ms. No
  sample over the 5,000 ms slow threshold (`PVLAB_EB_SLOW_MS`), so the ~19 s
  stall did not recur and its layer is still unplaced. Worker ages ran 60 s,
  120 s, 180 s then a new worker in a regular cycle (no worker seen past
  181 s). The log read returned 98 `function_edge_logs` and 22
  `function_logs` rows; each edge row carries `request_id`, `execution_id`,
  `execution_time_ms` and `x_envoy_upstream_service_time`, which is what
  places a future stall.

## 2026-12-24 - EB01, EB02 re-run (dated baseline)

Org: the lab's Team-plan org through `PVLAB_ORG_PRO`. One Micro in
ap-northeast-1, PostgreSQL 17.12, ready 22 s after the create call (EB01a),
deleted by EB99 (DELETE 200); `make sweep` listed 0 `ef-burst-` projects
afterwards. `make run IDS=EB01,EB02,EB99` with default knobs (25-800 req/s
for 120 s each, one burst of 1,000 through 450 lanes). Evidence:
`out/2026-12-24/run-2026-12-24T07-43-20-254Z.json` (4 pass, 0 fail). The
runtime version and the full header set were not recorded by this run (EB01d
was added after it).

- Controls (EB01b/c, 20 sequential each): `eb-noop` 20/20 200, p50 126 ms,
  p95 162 ms; `eb-rpc` 20/20 200 (rpc 200 x 20), p50 135 ms, p95 2,104 ms.
  All answered from x-sb-edge-region ap-northeast-1, colo SIN.
- EB02 `eb-noop` steps, p50/p95/p99 ms: 25/s 119/330/817; 50/s 115/156/355;
  100/s 117/276/588; 200/s 116/168/325; 400/s 119/194/610; 800/s
  122/167/346. 0 x 429 `RATE_LIMIT_EXCEEDED` at every rate; the only
  non-200s were 8 empty-body 503s of 48,000 at 400/s (0.02 %). Same shape as
  run 1 on 2026-11-04 (p50 ~110-130 ms, a few empty 503s, no 429).
- The 1,000-request burst through 450 lanes was client-limited again: 554
  answered 200, 446 got no HTTP answer (384 client_other, 56 socket, 6
  timeout). It measures this Mac's sockets, not the platform; use 150 lanes
  as run 2 did.

## 2026-11-04 - EB01-EB03 (run 1) and EB01, EB02 at higher rates (run 2)

Harness: lab commit 9c57eea plus the uncommitted experiment. Org: the lab's
Team-plan org, passed through `PVLAB_ORG_PRO` (EB01a `org_plan` team), as
data-api-capacity DC22 did on 2026-11-03/04. The Pro org was not usable: a
smoke run on it earlier the same day (per function: one 10 s step at 5
req/s, after which the stop rule ended the ramp, then a 50-request burst;
not published, its project deleted by EB99) got HTTP 402 on every
invocation with a body naming a usage-quota restriction on that org, so
nothing about Edge Functions was measured there. One Micro per run in
ap-northeast-1, PostgreSQL 17.11, ready 20 s after the create call in both
runs (EB01a; the figure includes the SQL function and both deploys read
back), each deleted by its own EB99 (DELETE 200). `make sweep`
(lib/sweep.ts, output not published) listed 0 projects with the
`ef-burst-` prefix at 09:51:33 UTC.

- Run 1: `out/2026-11-04/run-2026-11-04T09-13-32-016Z.json` (18 results),
  09:13:32 to 09:43:59 UTC. Default knobs: 25, 50, 100, 200, 400, 800
  req/s for 120 s each, bursts of 1,000 through 450 lanes. EB02 then EB03.
- Run 2: `out/2026-11-04/run-2026-11-04T09-44-40-271Z.json` (8 results),
  09:44:40 to 09:49:53 UTC. EB01, EB02, EB99 only, with
  `PVLAB_EB_RATES=1200,1600,2400`, `PVLAB_EB_STEP_S=60` and
  `PVLAB_EB_BURST_LANES=150` (a knob added after run 1, below). Changed
  between the runs: the burst lane knob, and `client_limited` now also
  counts requests with no HTTP answer.

Controls (EB01b/c, 20 sequential invocations each): run 1 `eb-noop` 20 of
20 HTTP 200, p50 119 ms, p95 145 ms; `eb-rpc` 20 of 20 with rpc 200:20,
p50 138 ms, p95 1853 ms (with 20 samples, p95 is the slowest call). Run 2:
`eb-noop` p50 130 ms, p95 220 ms; `eb-rpc` p50 144 ms, p95 347 ms. Every
control answer carried `x-sb-edge-region: ap-northeast-1` (`edge_region`
ap-northeast-1:20); the one header-probe request per function had a cf-ray
ending in `SIN` and `server: cloudflare`. The header names on a 200 (EB01b
evidence): alt-svc, cf-cache-status, cf-ray, connection, content-encoding,
content-length, content-type, date, endpoint-load-metrics,
sb-gateway-version, sb-jwt-alg, sb-jwt-iss, sb-project-ref, sb-request-id,
server, set-cookie, strict-transport-security, vary,
x-content-type-options, x-deno-execution-id,
x-envoy-upstream-service-time, x-sb-edge-region, x-served-by. Values other
than the region, colo, server and gateway version were not recorded.

### Does a non-recursive single-function burst draw RATE_LIMIT_EXCEEDED?

Not in these runs: 0 `429 RATE_LIMIT_EXCEEDED` in every row below, and no
429 of any kind. Classes: `client_other` is a client-side error with no
HTTP answer that matched no other pattern; the artifact keeps the first
error text per class and row, and in every row with `client_other` that
text was Bun's `Unable to connect. Is the computer able to access the
url?`. `503_empty` is a 503 with an empty body.

Run 1, `eb-noop` (EB02) and `eb-rpc` (EB03), 120 s per step:

| row | asked req/s | sent | achieved send req/s | max in flight | `client_limited` | 429 RLE | classes | p50 / p95 / p99 ms |
|---|---|---|---|---|---|---|---|---|
| EB02-r025 | 25 | 3000 | 25 | 22 of 450 | no | 0 | ok:3000 | 108 / 138 / 484 |
| EB02-r050 | 50 | 6000 | 50 | 17 of 450 | no | 0 | ok:6000 | 109 / 132 / 207 |
| EB02-r100 | 100 | 12000 | 100 | 43 of 450 | no | 0 | ok:12000 | 110 / 136 / 278 |
| EB02-r200 | 200 | 24000 | 200 | 52 of 450 | no | 0 | ok:24000 | 109 / 130 / 200 |
| EB02-r400 | 400 | 48000 | 400 | 123 of 450 | no | 0 | ok:48000 | 111 / 138 / 236 |
| EB02-r800 | 800 | 96000 | 800 | 200 of 450 | no | 0 | ok:96000 | 115 / 137 / 190 |
| EB02-burst | burst | 1000 | 2079.1 | 450 of 450 | recorded no; 483 got no HTTP answer | 0 | ok:517, client_other:456, client_socket:22, client_timeout:5 | 368 / 550 / 558 (517 answered) |
| EB03-r025 | 25 | 3000 | 25 | 35 of 450 | no | 0 | ok:3000 | 129 / 179 / 711 |
| EB03-r050 | 50 | 6000 | 50 | 21 of 450 | no | 0 | ok:6000 | 133 / 176 / 274 |
| EB03-r100 | 100 | 12000 | 100 | 40 of 450 | no | 0 | ok:12000 | 133 / 180 / 270 |
| EB03-r200 | 200 | 24000 | 200 | 77 of 450 | no | 0 | ok:23996, 503_empty:4 | 132 / 170 / 273 |
| EB03-r400 | 400 | 47972 | 399.8 | 450 of 450 | yes (28 skipped at the in-flight cap) | 0 | ok:47971, 503_empty:1 | 135 / 191 / 594 |
| EB03-r800 | 800 | 95282 | 794 | 450 of 450 | yes (718 skipped at the in-flight cap) | 0 | ok:95258, client_other:24 | 139 / 195 / 372 |
| EB03-burst | burst | 1000 | 1581.7 | 450 of 450 | recorded no; 514 got no HTTP answer | 0 | client_other:514, ok:486 | 622 / 822 / 858 (486 answered) |

Run 2, `eb-noop` (EB02), 60 s per step:

| row | asked req/s | sent | achieved send req/s | max in flight | `client_limited` | 429 RLE | classes | p50 / p95 / p99 ms |
|---|---|---|---|---|---|---|---|---|
| EB02-r1200 | 1200 | 72000 | 1199.9 | 318 of 450 | no | 0 | ok:71982, 503_empty:18 | 120 / 146 / 230 |
| EB02-r1600 | 1600 | 96000 | 1599.9 | 434 of 450 | yes (24 without an HTTP answer) | 0 | ok:95976, client_other:24 | 120 / 144 / 206 |
| EB02-r2400 | 2400 | 143672 | 2394.4 | 450 of 450 | yes (328 skipped at the in-flight cap; 188 without an HTTP answer) | 0 | ok:143484, client_other:188 | 123 / 148 / 206 |
| EB02-burst | burst | 1000 | 1237.6 | 150 of 150 | no | 0 | ok:1000 | 120 / 205 / 220 |

- The highest step the client delivered without a flag was 1,200 req/s
  for 60 s against one function (run 2 EB02-r1200): 71,982 of 72,000
  answered 200. At 1,600 and 2,400 req/s the client called fetch() at
  1599.9 and 2394.4 req/s; of 96,000 and 143,672 sent, 95,976 and 143,484
  got HTTP 200 and the other 24 and 188 got no HTTP answer, so none was a
  429. Both steps are flagged `client_limited`. In run 1 the client kept
  every `eb-noop` step up to 800 req/s without a flag.
- The `eb-rpc` function reported rpc 200 on every HTTP 200 it returned
  (`rpc_histogram`, for example 200:95258 at EB03-r800).
- The run-1 bursts are dominated by connection failures: with 450 lanes
  opened at once, 483 (EB02) and 514 (EB03) of 1,000 requests got no HTTP
  answer (EB02: `client_other` 456, first text `Unable to connect`,
  `client_socket` 22, `client_timeout` 5; EB03: `client_other` 514,
  `Unable to connect`), all sent in the first 10 s bucket (each burst's
  sends spanned 0.5 s and 0.6 s); the 517 and 486 answers were all 200.
  Whether this Mac or the far end failed those connections was not
  separated; no request in either run got `os error 51`
  (`client_unreachable` 0), the error the same Mac hit with `oha` at 512
  concurrent requests in data-api-capacity DC07. The `client_limited`
  flag did not count unanswered requests then and reads `no` on both
  rows; it does since run 2. Run 2's burst through 150 lanes: 1,000 of
  1,000 HTTP 200, sent at 1237.6 req/s, p99 220 ms.
- `503_empty`: 4 (EB03-r200), 1 (EB03-r400), 18 (EB02-r1200), each row's
  in one 10 s bucket of send time (30 s, 20 s, 40 s into the step), none
  with an `x-sb-edge-region` header. Which component answered them was not
  determined. No `BOOT_ERROR`, `WORKER_RESOURCE_LIMIT` or Cloudflare HTML
  page in either run.
- The unanswered requests in run 2's 1,600 and 2,400 rows all fell in the
  first 10 s bucket (`not_ok_per_10s` 0:24 and 0:188), when the client
  is still opening sockets (timing only, cause not separated); EB03-r800's
  24 fell at 60 s.
- No `host_suspended_s` in either artifact.

Not settled by these runs:

- Rates from about 1,600 req/s up, or bursts denser than 1,000 through 150
  lanes: there the generator skipped at its 450 cap (2,400 req/s) and
  requests got `Unable to connect` when many sockets opened at once; whether
  this Mac or the far end caused the failures was not separated. The second
  vantage (a Cloudflare Worker generator) was not run.
- A limit keyed on something this setup held fixed: one client IPv4
  address, one Cloudflare colo (SIN), one function per arm, GET with no
  body, `verify_jwt` false, steps of 60 or 120 s.
- Other regions, and requests without `x-region` (not run). The Pro plan
  (the runs used the Team org). Whether the plan matters was not tested.
- These are two runs on one day; they say what the platform did on
  2026-11-04, not on other dates.
- The recursive case the docs describe is edge-function-limits EF10/EF14,
  not re-run here.
