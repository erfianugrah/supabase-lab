# edge-burst

The Edge Functions error-codes page attributes `RATE_LIMIT_EXCEEDED` to
recursive or nested function calls. Does a sustained, non-recursive burst
against ONE function draw it, and at what request rate? Self-provisioning:
EB01 creates one Micro in ap-northeast-1 through the Management API, in the org passed as `PVLAB_ORG_PRO`,
and deploys three functions (`eb-noop`, `eb-rpc`, `eb-probe`), EB99 deletes it. No OpenTofu state.

Measured results and their limits: `RUNLOG.md`.

| Module | Question |
|---|---|
| EB01 | Setup and control: project ready, both load functions answer 200 to 20 sequential invocations with `x-region: ap-northeast-1`; region and colo headers; EB01d records every response header name on a function 200, the values of `x-served-by`, `x-sb-edge-region`, `sb-gateway-version`, `server` and other non-standard headers (ids and tokens as presence only), and the hosted edge runtime version (`Deno.version` from `eb-probe`, the method edge-private-flow F1 used) |
| EB02 | No-op function: open loop at 25 to 800 req/s (120 s per step) and one 1,000-request burst; status and error-code classes per step |
| EB03 | The same for a function that makes one supabase-js `rpc()` per request |
| EB04 | Cold start: `PVLAB_EB_COLD_N` (30) invocations of `eb-probe`, each after `PVLAB_EB_COLD_GAP_S` (60) s idle, then 20 back-to-back warm invocations; client-side p50/p95/p99 cold and warm, and the share of cold answers on a fresh isolate (worker id not seen before, or age at request start under `PVLAB_EB_FRESH_MS`, 1000 ms). Same method as edge-resilience W18 with more samples and the worker age of edge-function-limits EF09. Runs before EB99 |
| EB99 | Teardown and confirm the project left `GET /projects` |

The generator (`lib/load.ts`) is open loop: requests leave on schedule
whether or not earlier ones answered, a request due while 450 are in flight is
counted as skipped rather than queued, and a step is flagged `client_limited`
when it skipped a request, missed its send schedule, left a request
without an HTTP answer, or the host was paused for more than 2 s (wall clock
minus monotonic clock); the flag marks a step as not a clean platform
measurement and does not say which side caused it. Bun's fetch queues above
256 requests in flight by default, so the Makefile raises
`BUN_CONFIG_MAX_HTTP_REQUESTS` to 512 (above the default `PVLAB_EB_CAP` of
450); raise it too if you raise `PVLAB_EB_CAP`.

## Run

```sh
export SUPABASE_ACCESS_TOKEN=...   # environment only, never argv
export PVLAB_ORG_PRO=...           # org slug; EB01a records its plan
make test                          # pure logic, no network
make run                           # EB01..EB04, about 60 minutes (EB01..EB03 about 30 in run 1, EB04 about 31)
make run IDS=EB01,EB04,EB99        # cold start only, about 35 minutes
make sweep                         # list leftovers by name prefix; DELETE=1 deletes
make publish-evidence RUN=evidence/<ts>/run-<stamp>.json
```

Knobs: `PVLAB_EB_COLD_N` (30), `PVLAB_EB_COLD_GAP_S` (60), `PVLAB_EB_FRESH_MS` (1000), `PVLAB_EB_RATES` (25,50,100,200,400,800), `PVLAB_EB_STEP_S` (120),
`PVLAB_EB_REST_S` (20), `PVLAB_EB_BURST` (1000), `PVLAB_EB_CAP` (450),
`PVLAB_EB_BURST_LANES` (`PVLAB_EB_CAP`), `PVLAB_EB_BURST_REST_S` (60),
`PVLAB_EB_STOP_PCT` (20), `PVLAB_EB_REGION` (ap-northeast-1),
`PVLAB_EB_PREFIX` (`ef-burst-`: name prefix of created projects and the scope
of `make sweep`; the Makefile sets it from `make ... PREFIX=<prefix>`).

`PVLAB_EB_REF=<ref>` reuses an existing project instead of creating one
(EB99 leaves a reused project alone; EB01a records its plan as `unknown`).
`PVLAB_EB_RAW_DIR` (unset by default; `make run` sets it to `evidence/<ts>/`)
writes one CSV per step and burst with every request (scheduled and send time,
latency, status, class, region, colo, and the inner rpc status for the rpc
arm). The CSVs sit under the gitignored `evidence/` and are not published.
