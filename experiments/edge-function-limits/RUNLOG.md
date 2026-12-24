# edge-function-limits - RUNLOG

One project, no AWS. Several separate ceilings get reported as a single "Edge
Functions limit", and most of them have different fixes. This experiment
measures each one on its own so a report says WHICH ceiling bit, on which
deploy path, with the platform's error verbatim - and, for the failures that
are not limits at all, whether the functions actually landed.

The documented figures are pinned in `lib/docs.ts` with the date they were
read (2026-09-02, re-read 2026-10-23: only the nested-call figure had
changed). Every module compares the runtime against those constants, so
`pvlab --diff` shows which side moved when they disagree.

Full write-up: https://erfi.dev/reference/supabase-edge-function-limits/

## Modules

| id   | mode        | question |
| ---- | ----------- | -------- |
| EF01 | read-only   | Do the four secrets limits declared in the published OpenAPI request schema match the docs? Is 413 a declared response of the deploy endpoint? Is `static_patterns` in the API contract? |
| EF02 | read-only   | Per org plan: does `function.max_count` match the docs table (Free 100 / Pro 1000 / Team 2000)? An override is `info`, not a fail - it is the lever. `function.size_limit_mb` recorded per plan. |
| EF03 | destructive | Secrets: reserved prefix, name length 256/257, value 24,576/24,577 chars, the same count in three-byte characters, and the 101st user secret. |
| EF04 | destructive | Function size by deploy path: API 2 MB / 8 MB, CLI `--use-api` 8 MB, CLI default 8 MB / 24 MB, CLI `--use-docker` 8 MB with Docker up, then `--use-docker` and default at 8 MB, and `--use-docker` at 2 MB, with Docker unreachable (`DOCKER_HOST` at a missing socket). Every acceptance proven by GET + invoke. Until 2026-10-19 the `--use-docker` row ran only if the 8 MB default did not land, so the 2026-09-02 run never exercised the flag. |
| EF05 | destructive | 24 API deploys 8-wide, 8 concurrent CLI processes, a same-slug race, a delete during a deploy: reported success vs landed, 409 vs 413 vs 429 kept apart, version regressions. |
| EF06 | destructive | Restrictions: HTML rewritten to text/plain, ports 25/587 blocked (443 control), Worker and node:vm unavailable, static files via API vs via CLI, `npm:sharp`. |
| EF07 | destructive | Runtime ceilings: CPU 500 ms vs 3 s, memory 64 MB vs 400 MB. Idle timeout referenced to edge-resilience W13, not re-run. |
| EF08 | destructive | The two log limits that reject nothing: a log line of 12,000 payload characters (12,019 sent with its marker) and a 150-event burst, read back through the Management API logs endpoint (`source = 'function_logs'`, with the time window the endpoint requires). |
| EF09 | destructive | Wall clock on an ACTIVE request: a stream that ticks every 5 s asks for 450 s; where the platform cuts it. Since 2026-10-23 three 450 s streams per run, the org's plan read from the Management API, and each stream stamped with its isolate's id and age. |
| EF10 | destructive | The recursive-call cap (~5000 per minute in the docs as read 2026-09-02): one minute of self-calling chains at concurrency 100, depth 2. |
| EF11 | destructive | The metadata races repeated: delete during deploy x10 with a redeploy after each; same slug 4 concurrent x5. |
| EF12 | destructive | Concurrency: no published per-project/per-function limit (per_worker policy); a CPU-exhausting request in a concurrent burst takes queued light requests down with it as 546. Control: light requests alone all 200. |
| EF13 | destructive | CPU and memory to the edge: a busy-loop ladder 1000-3000 ms and two allocation ladders (ArrayBuffer, JS heap) 128-400 MiB, three requests per rung. |
| EF14 | destructive | The nested-call budget as documented since 2026-09-23 (30 per trace per 60 s): sequential and parallel fans of 40, two traces at once, a depth-40 chain, a 62 s pause after call 30, a client-supplied `traceparent`, and a chain whose hops each fan out. |

Pure logic (docs table, spec readers, the triage classifier) is unit tested:
`make unit` (or `bun test experiments/edge-function-limits` at the root). The
classifier's tests include the strings the platform actually returned below.

## Triage order the classifier encodes (`lib/triage.ts`)

1. The error string. A limit names itself and reproduces on retry.
2. How many deploys ran in parallel. A 413 under parallelism is labelled
   `misleading-413`; a 429 is `throttled`; a 409 is `conflict` and is never
   merged with 429.
3. Whether anyone checked the functions landed rather than trusting the exit
   code. Exit 0 or 2xx with the function absent afterwards is `silent-loss`.

## EF09, EF12, EF13 re-run: 2026-12-24 (one Micro, Team-plan org, ap-southeast-1)

One project from `make apply` in the Team-plan org, then
`make -e probe-destructive ONLY=EF09,EF12,EF13`, then destroyed (the API
answered 404 for the ref afterwards). Purpose: a dated baseline of the
runtime ceilings to compare later runs against. Evidence:
`out/2026-12-24/run-2026-12-24T08-00-27-929Z.json` (8 pass, 0 fail, 0 skip).
The edge runtime version was not recorded by these modules.

- EF09 (Team, n = 3): 450 s streams were cut at 360 s, 396 s and 396 s. The
  360 s stream started on a worker that was already 35.7 s old (it had served
  EF09a); the two 396 s streams started on fresh workers (6 ms, 4 ms). Same
  ~396 s cut as the Pro project on 2026-10-23. The cut reached the Bun
  client as a `ZlibError` on the body, not as an HTTP status.
- EF13 (n = 3 per rung): CPU busy loop all ok to 1950 ms, all 546 from
  2000 ms (unchanged). ArrayBuffer ladder ok to 240 MiB, mixed at 248, all
  546 from 256; JS-heap ladder ok to 240, all 546 from 248. First refusal
  each time 546 `{"code":"WORKER_RESOURCE_LIMIT", ...}`.
- EF12 differs from 2026-09-08. EF12a control: 12 light requests alone, 12/12
  200 (same). EF12b, 12 lights in the same burst as one CPU-exhausting
  request: the heavy one 546 and lights 3 x 200, 9 x 546; on 2026-09-08 all
  12 lights answered 200 on Free, Pro and Team. EF12c, 40 CPU-exhausting
  requests at once: 34 x 546, 6 other (85 %), against 40/40 546 on
  2026-09-08. n = 1 run each; whether EF12b now cancels co-tenant lights
  reliably needs repeats before the 2026-09-08 reading below is called
  superseded.
- EF12 repeated three times the same day (#444), back to back on one fresh
  Team Micro in ap-southeast-1 (`out/2026-12-24/run-2026-12-24T09-34-51-266Z`,
  `...T09-35-18-093Z`, `...T09-35-32-780Z`). EF12a 12/12 200 each time.
  EF12b lights answering 546: 8, 1 and 0 of 12 (the heavy one 546 each
  time). EF12c 546 rate 80 %, 98 %, 100 %. Across the four runs of the day
  EF12b took down 9, 8, 1 and 0 lights: co-tenant cancellation happens on
  some bursts and not others, so neither "a heavy request only kills itself"
  nor "it takes the lights with it" holds as a rule (n = 4 on one plan and
  region; what decides it, such as how many isolates are already up, was
  not measured). The Pro-plan arm on the card was not run.

## EF09 on Free and paid, EF13, EF14: 2026-10-23 (two fresh projects, ap-southeast-1)

Two throwaway projects created through the Management API the same morning
and deleted after the runs: project 1 in the Pro org (micro), project 2 in a
Free org (the Free default size, not recorded). EF09 and EF13 read the
org's plan from the Management API into `plan`; EF14 does not, so the
project column in the table below is the operator's record for EF14. Docs
re-read the
same day: https://supabase.com/docs/guides/functions/limits and
https://supabase.com/docs/guides/functions/recursive-functions. Every figure
in `lib/docs.ts` read the same as on 2026-09-02 except the nested-call line,
which supabase/supabase#50806 (merged 2026-09-23) changed from "~5000
requests per minute" to "30 requests per trace, within a 60-second window",
budgeted "per trace, not per project".

Evidence, all in `out/2026-10-23/`:

| artifact | project | modules |
| --- | --- | --- |
| `run-2026-10-23T08-13-07-430Z.json` | 2 (Free) | EF09 |
| `run-2026-10-23T08-21-50-368Z.json` | 1 (Pro) | EF09 |
| `run-2026-10-23T08-15-52-095Z.json` | 1 (Pro) | EF13, EF14 |
| `run-2026-10-23T08-21-31-417Z.json` | 2 (Free) | EF13, EF14 |
| `run-2026-10-23T08-13-07-398Z.json` | 1 (Pro) | EF14 first run, before EF14h existed |

### Wall clock on an active request (EF09), Free and Pro, n = 3 each

- Project 2 (Free): three 450 s streams ticking every 5 s each delivered
  their last tick at 145 s (29 ticks) and the body failed at 150 s, seen by
  the client as `ZlibError` on the response stream, as on 2026-09-02. The
  30 s control completed (6 ticks).
- Project 1 (Pro): last tick at 395, 396 and 395 s (79 ticks each), body
  failed at 400, 401 and 400 s. Same shape as the single 2026-09-02 run
  (last tick 395 s).
- So the active request was cut between its last tick and the next one: in
  (145 s, 150 s] on Free and within (395 s, 401 s] on Pro, against documented
  figures of 150 s and 400 s.
- Every stream, the controls included, reported an isolate 3 to 5 ms old
  when the request arrived (`worker_age_at_start_ms`), and a different
  isolate id each time. Each request booted its own isolate, so these runs
  measure the wall clock of an isolate that served one request. The docs
  define the figure per worker ("a worker can serve multiple requests"); the
  shared warm-worker case did not arise and is still not run.

### CPU and memory to the edge (EF13), Pro and Free, n = 3 per rung

The over-limit response was the same on every refused request on both
projects but one (below): `546 {"code":"WORKER_RESOURCE_LIMIT","message":"Function failed
due to not having enough compute resources (please check logs)"}`. The
requests that answered ran on fresh isolates (`served` 1
on 103 of the 104 responses that answered 200; the exception, project 1's
ArrayBuffer 160 MiB second pass, answered on an isolate serving its second
request).

- CPU busy loop (EF13a): 1950 ms answered 200 3/3, 2000 ms answered 546
  3/3, on both projects; every rung up to 1950 passed and every rung from
  2000 to 3000 failed, none mixed. One of the 18 refusals on project 2,
  the 2250 ms rung's first pass, answered 503 instead of 546; its body was
  not kept (the module recorded only the count of distinct refusal bodies,
  2, and since this run also keeps each one). The loop's milliseconds are wall time
  inside a tight loop; they do not include any CPU the runtime may count
  for booting the isolate and evaluating the module (not measured). The bracket (1950, 2000] ms is consistent with the documented
  2 s; the probe cannot say whether the budget is exactly 2000 ms.
- Memory, ArrayBuffer (EF13b): project 1 (Pro): 240 MiB 3/3 ok, 248 MiB 0/3.
  Project 2 (Free): 240 MiB 3/3, 248 MiB 2/3, 256 MiB and above 0/3. At
  240 MiB the function's own `Deno.memoryUsage()` read heap 7 MiB and
  external 243 MiB. The two successful 248 MiB requests on Free read
  external 251 MiB with heap 7 MiB, 258 MiB in all (heap 7 + external 251),
  more than the docs' 256MB read as MiB (the docs do not say which); the
  same rung was refused 3/3 on Pro and on the third Free request. Whether
  the runtime samples memory, or counts something other than heap plus
  external, was not probed.
- Memory, JS heap (EF13c): 240 MiB ok 3/3 and 248 MiB refused 3/3 on both
  projects; at 240 MiB the reading was heap 247 to 252 MiB, external 3 MiB.
- `Deno.memoryUsage().rss` read 0 in every response; heap and external are
  populated.
- Read for both: with the runtime's own baseline (about 7 MiB of heap
  before the allocation), an allocation of about 240 MiB is the last rung
  that passed on every request. The ladder steps are 8 MiB near the edge, so
  the edge is bracketed to that step, not located.

### The nested-call budget (EF14), Pro and Free

Rows b, c, d, e, f and g ran in all three EF14 artifacts (n = 3 per row per
artifact, 9 in all); row h ran in the second Pro artifact and the Free one
(n = 3 each, 6 in all). Pro and Free gave the same outcome on every row.

- Refusal shape: the 31st function-to-function `fetch()` from one invocation
  threw inside the calling function, `RateLimitError: Rate limit exceeded for
  trace <trace id>. Retry after 57179ms.` (retry figure from the first
  artifact's EF14b1), with no HTTP response. This is the
  `Deno.errors.RateLimitError` the recursive-functions page documents; the
  2026-09-02 EF10 refusal (`429 RATE_LIMIT_EXCEEDED`, 1 s retry hint) was a
  different limiter.
- Sequential fan of 40 from one invocation (EF14b): 30 ok, calls 31 to 40
  refused, 9/9. The refused call 31 returned 2,664 to 3,981 ms after the
  fan started, with a retry hint of 56,020 to 57,337 ms. Parallel fan of 40
  (EF14d): 30 ok, 10 refused, 9/9, retry hint 59,991 to 59,996 ms. Both
  hints point at about 60 s after the first call.
- Fresh budget for a separate invocation (EF14b): each of the three back to
  back invocations, the second and third started right after the previous
  one had been refused, again got exactly 30. Two invocations at once with
  25 calls each (EF14c): 25 + 25 = 50 ok, 9/9 rounds. Not per project.
- Window (EF14f): 30 calls, a 62 s pause, then 6 more: 36/36 ok, call 31
  returned 64,215 to 65,622 ms after the fan started, 9/9. A fresh budget
  60 s on, as documented; whether the window is fixed or sliding was not
  separated.
- Self-calling chains did not share one budget (EF14e, EF14h). What ran:
  one function (`pvlab-ef14-hop`) calling itself with a plain `fetch()` GET
  and the anon key. A chain of depth 40, one nested call per hop, completed
  all 40 hop calls, 9/9. A
  chain of depth 5 whose hops each first made 10 leaf calls (60 leaf calls
  and 5 hop calls, 65 nested calls in one chain, at most 11 from any one
  invocation) completed all 65 with no refusal, 6/6. The docs' example says
  that when A calls B and B calls C, "all three calls count toward the same
  30-request budget"; a budget shared along these chains would have refused
  at 30. Not run: three distinct functions A -> B -> C,
  `supabase.functions.invoke`, and the docs' POST with a publishable key.
  Measured: the budget behaved as 30 outbound calls per calling
  invocation per 60 s. Not separated: per invocation vs per isolate (EF14
  did not record isolate ids; EF09 and EF13 found every request on a fresh
  isolate the same day).
- The "trace" in the error is not the W3C trace: the calling function
  received a `traceparent`, and the leaf received the same trace id (EF14a,
  `leaf_trace_equals_outer` 1). With a client-supplied `traceparent`, the
  function and its leaves saw the client's trace id, and two invocations
  carrying the same one each completed 20 calls, 40 in all (EF14g, 9/9). The
  id in the error message is 32 hex characters that differ from invocation
  to invocation.
- Headers a leaf received from a nested call (names only, EF14a): accept,
  accept-encoding, accept-language, baggage, cdn-loop, cf-connecting-ip,
  cf-ew-via, cf-ray, cf-visitor, cf-worker, host, sb-api-key-compatibility,
  sb-forwarded-for, sb-request-id, traceparent, user-agent, x-amzn-trace-id,
  x-forwarded-for, x-forwarded-port, x-forwarded-proto.
- EF10 (2026-09-02) chains made one nested call per invocation and two per
  chain (depth 2), so by these results they could not reach this budget; the 27 refusals it saw carried a
  different error.

Read: a fan-out of more than 30 calls from one invocation fails at call 31
with a thrown `RateLimitError`, not an HTTP status, and the retry hint is
about a minute. Spreading the same calls across invocations of a
self-calling chain was not refused at these sizes; a queue that triggers
separate invocations was not run.
The docs' per-chain example, as a self-calling chain, did not reproduce;
treat that as measured on 2026-10-23 on two projects for one function
calling itself with plain `fetch()`, not as a contract, and not as a
result for three distinct functions.

## EF04 re-run 2026-10-19 (micro, ap-southeast-1, Pro org; CLI 2.121.0, Docker present)

Evidence: `out/2026-10-19/run-2026-10-19T06-18-50-032Z.json`, 9 pass, 0
fail. One fresh project, destroyed after the run. Question: does the explicit
`--use-docker` flag do anything the default does not, and what happens on a
runner with no Docker? Rows EF04a-e repeat the 2026-09-02 results (API 2 MB
lands, API 8 MB and CLI `--use-api` 8 MB get 413, CLI default 8 MB lands, CLI
default 24 MB gets 413 on "create function").

- EF04f, CLI `--use-docker` 8 MB, Docker up: exit 0 in 6,552 ms, landed,
  invoke reports 8,388,460 bytes. stderr: `Bundling Function: ...` then
  `Deploying Function: ... (script size: 12 MB)`. Same outcome as the default.
- EF04g, CLI `--use-docker` 8 MB, Docker unreachable: exit 1 in 828 ms,
  `unexpected deploy status 413: {"message":"request entity too large"}`.
  stderr: `WARNING: Docker is not running`, then `Uploading asset (...)`. The
  explicit flag does not fail closed: the CLI fell back to server-side
  bundling and its 5 MB ceiling, the same error text as `--use-api` (EF04c).
  supabase/cli#7214 reports the same fallback on 2.121.0 for
  `--use-api=false`; its repro does not use `--use-docker` (the mutex rejects
  the two together), so these rows add `--use-docker` to it.
- EF04h, CLI default 8 MB, Docker unreachable: exit 1 in 653 ms, the same
  413 text and the same two stderr lines as EF04g. This is the documented
  fallback.
- `supabase functions deploy --help` on 2.121.0 lists `--use-api` and does
  not list `--use-docker` (read 2026-10-19, not a harness row).

Read for a customer: `--use-docker` adds nothing over "CLI with Docker
running", and does not protect a runner without Docker. A pipeline that needs
the 20 MB path has to check Docker is up before deploying and treat the
`WARNING: Docker is not running` line as a failure. Below 5 MB the fallback
is silent apart from that line: see EF04i in the second run below.

## EF04i 2026-10-19, second run (fresh project; CLI 2.121.0)

Evidence: `out/2026-10-19/run-2026-10-19T07-37-20-468Z.json`, 10 pass, 0
fail, EF04a-h repeated with the same outcomes as the first run that day.
Second fresh project, destroyed after the run.

- EF04i, CLI `--use-docker` 2 MB, Docker unreachable: exit 0 in 3,759 ms,
  stdout `"message":"Deployed Functions."`, landed, invoke reports 2,097,004
  bytes. stderr: `WARNING: Docker is not running`, then `Uploading asset
  (...)`, the same two lines as EF04g. The deploy went through the API path
  and succeeded, so a pipeline that reads only the exit code sees no failure
  at 2 MB, while 8 MB fails (EF04g); the API-path ceiling between them is the
  documented 5 MB, not probed here. One run.
- Measurement fix after both runs: `stderr_mentions_docker` (`/docker/i`)
  also matched the slug in stderr, so EF04f reads 1 with Docker up in both
  2026-10-19 artifacts. The field is replaced by `docker_not_running_warning`
  for later runs; for these two, read the evidence field's stderr instead
  (the warning appears in EF04g, h and i only).

## EF12 validated 2026-09-08 (Free + Pro + Team orgs, ap-southeast-1)

Concurrency, run on one throwaway project in each of three tiers, then all
destroyed. Identical result across tiers:

- **EF12a** - 12 light requests fired concurrently, alone: all 200. Concurrency
  on its own is not the failure.
- **EF12b** - 12 light requests in the same burst as ONE CPU-exhausting request:
  the heavy request answered 546, and all 12 lights still answered 200. So
  co-tenancy alone does NOT cancel the lights - the runtime spun up enough
  isolates to serve them while the heavy one died. This corrects the intuition
  that any request sharing an isolate with a heavy one is a casualty.
- **EF12c** - a saturating burst of 40 CPU-exhausting requests at once: 40/40
  answered 546 (100%). The queued-casualty / resource-limit cancellation shows
  up under isolate-pool saturation, not under mere co-tenancy.

UPDATE 2026-12-24: the EF12b reading below is not a rule. Four Team-plan runs
on 2026-12-24 took down 9, 8, 1 and 0 of the 12 co-tenant lights with 546
(see the 2026-12-24 section). Do not quote "kills only itself"; a heavy
request sometimes takes concurrent light requests down with it.

Read for the email: a single heavy request among light ones kills only itself;
you get mass 546s when concurrent HEAVY load exceeds the isolates the platform
will spin up. Tier-independent.

## Validated 2026-09-02 (micro, ap-southeast-1, Pro org; CLI 2.116.0, Docker present)

Full battery EF03-EF07 in one pass (evidence/20260902-135131, 21 pass / 4
fail: three findings, EF05a, EF05b and EF06b, plus one harness error, the
EF06d2 static_files glob). EF03 and EF06 were then re-run together twice:
evidence/20260902-135529 after the glob fix and the EF03c2 three-byte change
(this run exposed the secrets-count error), and evidence/20260902-135726
after the secrets-count fix; 135726 is the clean evidence for EF03 and
135529 for EF06. EF01/EF02 ran earlier the same day without a project. Fails
below are findings, not harness errors, unless marked as a correction.

### Functions per project (EF02) - plan-gated, an entitlement

- free 100, pro 1000, team 2000 on the three lab orgs, matching the docs; no
  override on any of them. The public changelog entry of 2024-07-18 set 25 /
  500 / 1000, so a report quoting 500 is reading an older figure. On the
  current table a cap of exactly 1000 identifies Pro; a report built on the
  2024 figures would call 1000 Team, so check the date of the figure before
  mapping it to a plan.
- `function.size_limit_mb` is 20 on ALL THREE plans. Size is not a plan lever.

### Function size (EF04) - set by where bundling happens, all rows pass

- API deploy 2 MB: 201, landed, invoke reports 2,097,004 bytes.
- API deploy 8 MB: **413 `request entity too large`**. The genuine size
  rejection is a 413 with that body - not the "exceeds the maximum
  deployment size" string. Nothing was created (GET 404 afterwards).
- CLI `--use-api` 8 MB: exit 1, `unexpected deploy status 413:
  {"message":"request entity too large"}` - same ceiling by construction.
- CLI default 8 MB: exit 0 after 32 s (local bundle plus upload), landed,
  invoke reports 8,388,460 bytes. The default bundled locally (Docker
  present).
- CLI default 24 MB: exit 1, `unexpected create function status 413:
  {"message":"request entity too large"}`. The local ceiling is ALSO a 413
  with the same body, on a different CLI call ("create function" rather than
  "deploy"). So a 413 by itself does not say which path was over, and a
  serial reproduction is needed before the flaky-parallel-413 is ruled in or
  out (see EF05).

### Secrets (EF03) - four limits, all at the documented boundary

- Reserved prefix: 400 `0.name: Secret name must not start with the
  SUPABASE_ prefix.`
- Name: 256 accepted, 257 refused 400 `0.name: Too big: expected string to
  have <=256 characters`.
- Value: 24,576 accepted, 24,577 refused 400 `0.value: Too big: expected
  string to have <=24576 characters`.
- The value ceiling counts CHARACTERS: 24,576 three-byte characters (73,728
  bytes) accepted. "48 KiB" is 24,576 at two bytes each, not a byte limit.
- Count: 100 user secrets stored, the 101st refused 400 `You can only store
  100 secrets per project at maximum.`
- CORRECTION recorded: once a project has had any function deployed,
  `GET /secrets` lists seven platform-managed `SUPABASE_*` entries (the project
  URL, the anon and service-role JWTs, the publishable-key and secret-key
  lists, the database URL, the JWKS). They do
  NOT count toward the 100 - a run that counted them stopped at 100 listed
  entries (93 user + 7 platform) and then had its next user secret, the 94th,
  accepted (evidence/20260902-135529). Count user secrets.

### When it is not a limit (EF05) - on a project created minutes earlier with no other functions

- **24 API deploys, 8 in flight: 24/24 answered 201, 10/24 present
  afterwards, 14 silent losses. No 429, 409 or 413 surfaced on any of the 24
  deploy responses.** Whether the verification GETs and cleanup DELETEs that
  followed were throttled is not recorded: the helpers retry through 429
  silently (see Operational notes). Not a read-timing artifact: the cleanup
  listing minutes later found exactly the functions the immediate GETs had
  found, 21 across the whole module (10 here + 9 in the CLI row + 1 same-slug
  + 1 delete-race), and none of the 14 missing ones.
- **8 concurrent CLI processes x 3 functions (`--use-api`): 8/8 exited 0,
  9/24 present, 15 exit-0-but-missing. No 429 text in any process output.**
  The public CLI issue's shape reproduces without the throttle being visible,
  so the throttle explains none of the loss here rather than "only part".
- Same-slug race: one seed deploy (version 1), then 3 rounds of 2 concurrent
  deploys: statuses 201:3 | 409:3, versions 1 -> 2 -> 3 -> 4 (one bump per
  201, none per 409), no regression, invoke 200 afterwards. **409 is the
  concurrent-same-slug signature** and stays distinct from 429.
- Delete during a deploy of the same slug: deploy 201, delete 200, function
  present and ACTIVE afterwards, invoke 200 (n=1).

### Restrictions (EF06)

- HTML: GET returning text/html arrives as `text/plain`; a POST keeps
  `text/html; charset=utf-8`. The rewrite is GET-only, as documented.
- Ports: 25 blocked (`pvlab-timeout-8000ms` - a hang, not a refusal). **587
  OPEN** on two runs (TCP connect to a public SMTP host succeeded), 465 open,
  443 control ok. The docs' "25 and 587 are not allowed" did not hold for 587
  at the TCP layer on this project; whether SMTP submission completes was not
  probed.
- Worker: `typeof Worker` undefined, construction `ReferenceError`. node:vm:
  import fails `NotCapable: Requires run access`. Both unavailable.
- Static files via the API deploy with `static_patterns`: **201, and the
  asset is missing at runtime** (`NotFound ... /source/static/hello.txt`).
  The deploy reports success and the function 500s. The restriction holds in
  its worst shape.
- Static files via CLI local bundling with `static_files` in config.toml:
  exit 0, file readable at runtime. CORRECTION recorded: `static_files`
  paths are relative to the `supabase/` directory (`./functions/<name>/...`);
  a `./supabase/functions/...` glob matched nothing and shipped a 654 B
  bundle with no error (evidence/20260902-135131).
- `npm:sharp`: bundles and deploys (201), invocation 500 with an empty body.
  Fails at run time, not at bundle time.

### Runtime ceilings (EF07)

- CPU: 500 ms busy loop -> HTTP 200; 3 s -> **546
  `{"code":"WORKER_RESOURCE_LIMIT","message":"Function failed due to not
  having enough compute resources (please check logs)"}`**.
- Memory: 64 MB -> HTTP 200; 400 MB -> the same 546 WORKER_RESOURCE_LIMIT.
  CPU and memory exhaustion are indistinguishable from the response.
- Wall clock / idle timeout: edge-resilience W13 (504 IDLE_TIMEOUT at 150 s).

## Second wave, 2026-09-02 afternoon (fresh project, evidence/20260902-172915 and evidence/20260902-174302)

Everything the first wave had left as "not run" or "one trial", except the
two items under "Still not run" below, on a second throwaway project created
and destroyed the same afternoon.

### Log limits (EF08) - both bite at exactly the documented figure

- A `console.log` of 12,019 characters was stored as its first **10,000
  characters followed by ` ....[truncated]`**; the invocation answered 200.
- 150 `console.log` calls inside one invocation: **the first 100 were stored
  (indices 000 to 099), the last 50 dropped**; the invocation answered 200.
- Reading them back: the Management API logs endpoint answered `Backend
  error! Retry your query.` to all four queries tried with neither
  `iso_timestamp_start` nor `iso_timestamp_end` (a query carrying only one of
  the two was not tried), the erfi.dev logs-endpoint guide's own SQL example
  among them; with a three-hour window the same SQL returned rows. Edge Function
  `console.log` lines live under `source = 'function_logs'`. The first EF08
  run (172915) failed on exactly this and its measurements were recovered by
  hand from the lines that had landed; the module now sends the window and
  the clean run is 174302.

### Wall clock on an active request (EF09)

- Control: a 30 s stream completed cleanly (6 ticks).
- A stream asking for 450 s, ticking every 5 s so the request was never idle,
  delivered its **last tick at 395 s (79 ticks)** and was cut before the next
  one; the client saw a truncated compressed body (Bun reported it as a zlib
  error on the response stream) rather than an HTTP error, because the headers
  had long since been sent. So the cut fell within one 5 s tick of the
  documented 400 s paid figure (the module's pass band is 15 s). W13's 504
  IDLE_TIMEOUT at 150 s is the idle rule; this is the active one. The docs
  define the figure as how long a WORKER stays active, and this was one
  request on a fresh worker; a warm worker serving several requests shares the
  400 s, so a request that starts late in that life is cut sooner into itself.
  That shared case was not run.

### The recursive-call cap (EF10) - did not bite at 22x the documented figure

- Control: one depth-2 chain (three invocations, two nested) answered 200 in
  2,794 ms.
- One minute at concurrency 100, depth 2: **59,562 chains in 64.6 s (65 in
  the rounded summary), 110,607 nested calls per minute as recorded** against
  a documented cap of ~5000. The 27 refusals below are 0.02 per cent of the
  119,124 nested calls; a cap of 5,000 per minute would have refused most of
  the run. Whether such a cap would count per chain or per project this run
  cannot separate. Outer
  statuses 200:59549 | 429:13; inner 200:59535 | 429:14 | unparsed:13. The
  only refusal seen, 27 times (13 outer, 14 inner) across 59,562 chains,
  about 119,000 nested calls and about 178,700 invocations in all, was
  `429 {"code":"RATE_LIMIT_EXCEEDED","message":"Too many requests. Re-try the
  request in 1 seconds."}`. Whatever the ~5000/min figure describes, it is
  not a ceiling a self-calling function meets at this rate on a Micro
  project; the only limiter that answered carries a 1 s retry hint, which
  reads as a per-second limiter.
- Docs moved after this run: since 2026-09-23 (supabase/supabase#50806) the
  figure is 30 function-to-function requests per trace in 60 s, and EF14
  (2026-10-23) measured that budget. EF10's depth-2 chains made one nested
  call per invocation and two per chain, and could not reach it.

### The metadata races, repeated (EF11) - still no corruption signature

- Delete during deploy, 10 rounds, delete fired 0-400 ms into the deploy:
  deploy 201 x10, delete 200 x10; afterwards 8 present-and-healthy, 2 absent
  (deploy 201 then absent, attributed to the delete that was in flight, so not
  counted as the 201-then-nothing signature); every redeploy of the slug
  afterwards 201 and invoke 200. 0 outcomes where GET said present and the
  invocation 404d, 0 version regressions.
- Same slug, 4 concurrent deploys, 5 rounds: statuses 201:9 | 409:11; the
  version is read once per round after all four settle, and it went
  1 -> 2 -> 3 -> 4 -> 5 -> 6, one bump per round even where two of the four
  answered 201; invoke 200 after every round. Two or three of every four
  concurrent deploys of one slug answer 409.
- Ten and five rounds repeat the first wave's result; they do not prove
  absence. The row stays "no corruption signature at this scale".

### Still not run

- The override's below-plan direction: no public API writes an entitlement
  row, and none of the lab orgs carries one, so "an override can hold an
  organisation below its plan figure" stays a statement about what an
  override is rather than a measurement.
- The wall clock on a FREE project (documented 150 s active): only a paid
  project was used. Run 2026-10-23 (EF09 above): cut in (145 s, 150 s], n = 3.

## Operational notes

- The lab project was created with `make apply` (4 s to ref, ~1 min to
  ACTIVE_HEALTHY) and destroyed with `make destroy` the same hour.
- Run the destructive battery detached (`setsid nohup make probe-destructive`)
  or in a shell without a command timeout: EF04's Docker rows plus EF05 take
  ~3 minutes on this machine, and a killed run leaves functions deployed.
- Running on macOS (EF04 re-run 2026-10-19): the root `secrets.tfvars` has
  `supabase_access_token` commented out (the first-run trap in AGENTS.md), so
  the Makefile's `TOK` is empty and the PAT comes from the vault. tofu needs
  `TF_VAR_supabase_access_token`, and `make -e` lets an environment `TOK`
  override the Makefile's. `dist/pvlab` is linux-x64, so the run went from
  source: `sx SUPABASE_ACCESS_TOKEN -- sh -c 'TOK="$SUPABASE_ACCESS_TOKEN" make -e
  probe-destructive ONLY=EF04 BUILD=0 RUNNER="bun $HOME/work/supabase-lab/harness/src/run.ts"'`.
  Since 30be9dc `harness/pvlab.mk` picks the source runner on macOS by itself
  (drop `BUILD=0 RUNNER=...`), and `make probe-bg` detaches through
  `$(HARNESS_DETACH)`, a perl `POSIX::setsid` fallback where `setsid(1)` is
  missing. A fresh host needs `tofu init` first.
- EF05 is built to provoke the control-plane rate limit; the deploy responses
  themselves never returned 429 on this run, and whether the follow-up GET and
  DELETE calls did is not recorded, because `landedPatiently` and
  `deleteFunction` retry through 429 silently so the verification and cleanup
  survive it. Cleanup left nothing behind on any run.
