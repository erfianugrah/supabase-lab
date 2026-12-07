# RUNLOG - residency-facts

One Micro project in eu-central-2 (Zurich), created via tofu on the Team org.
Zurich on purpose: the claims under test were made about a hard Swiss
residency requirement, and eu-central-2 being individually selectable is
itself one of the claims.

What this experiment is for: the data-residency doc's measured claims were
taken ad hoc on 2026-08-10 and lived only in a session transcript
("re-run any of them cheaply" with no checked-in way to do so). Each module
here is one of those claims, or one of the doc-reading claims that turned out
to be measurable after all, made re-runnable and diffable.

## Runs

### 2026-08-20 - full suite, 6 pass / 1 fail / 2 info

**R01 - the region catalogue endpoint EXISTS, and F04's negative is falsified.**
`GET /v1/projects/available-regions` answers 200, but only with
`?organization_slug=` - a bare call is a 400 ("organization_slug: Invalid
input"), which is how the first run of this module briefly "confirmed" F04.
The shape is `{ recommendations: {...}, all: { smartGroup[], specific[] } }`,
not the flat shape the doc implied. 17 specific regions + 3 smart groups
(americas, emea, apac); eu-central-2 (Zurich) present. The `recommendations`
block is the platform's capacity pick (americas/us-west-2 from a Singapore
vantage) - smart-group behavior made visible. platform-facts F04's RUNLOG
conclusion ("the set of creatable regions is documentation-only") is wrong
and needs correcting.

**R02 - smart group code rejected in the `region` field, exactly as claimed.**
`POST /v1/projects` with `"region": "emea"` -> 400
`{"message":"region: Need to use one of available regions."}`

**R03 - Cloudflare edge, caller-nearest PoP.** REST and Storage on the Zurich
project both answer `server: cloudflare` with PoP SIN from a Singapore
vantage.

**R04 - function execution is user-nearest by default, pinnable.**
`x-sb-edge-region: ap-southeast-1` unpinned, `eu-central-2` with the
`x-region` header - the doc's eu-central-1 measurement reproduces on Zurich.

**R05 - the storage cache matrix, and the doc-reading of fundamentals.md did
not survive contact.**

- Signed URLs: per-token keying CONFIRMED (repeat of one URL HITs, fresh
  token MISSes). One trap: the token embeds the expiry, so two sign calls in
  the same second with the same expiresIn return the SAME URL - vary
  expiresIn, not the wall clock.
- Private buckets: the documented per-user miss did NOT reproduce. user1
  MISS then HIT; user2's FIRST read was a HIT. The cache key is the object,
  not the user.
- **R05c, the fail that matters: a cached private object is served after the
  policy is tightened.** With a permissive policy, user1 and user2 read the
  object (populating the cache). Policy then restricted to user1 only. user3
  (never read it) gets 400/DYNAMIC - auth IS checked on a miss. user2
  (previously authorized) gets 200/HIT - on a hit, the CDN serves the bytes
  without re-evaluating the policy. Reproduced three consecutive runs. The
  object response carried `Cache-Control: no-cache` and was cached anyway.
  Exposure window is the cache TTL/eviction at each PoP, which this test did
  not bound - stated, not fudged.
- Doc consequence: "private buckets blunt the CDN leak" is wrong in both
  directions. Per-user isolation does not produce per-user misses, and policy
  revocation does not evict. For hard-residency objects the answer is not
  private buckets, it is keeping the objects off Storage (or accepting that
  any authorized reader's PoP holds a copy until eviction).

**R06 - realtime.messages IS daily-partitioned, but lazily.** On a fresh
project the table exists with ZERO partitions attached, and a SQL
`realtime.send()` warns `no partition of relation "messages" found for row`
and drops the message. Partitions are created by the Realtime service, not by
the SQL path: after one websocket client subscribes, five daily partitions
appear (2026_08_18 .. 2026_08_22 - pre-created +/-2 days around today), all
under `supabase_realtime_messages_publication`. The documented 3-day
retention is NOT observable on a minutes-old project - stated. Presence
fan-out ("sent to all connected Realtime nodes") is not observable from a
single vantage at all - stated, not probed.

**R07 - log drains have no published-API surface.** F05's enumeration method
across the whole published OpenAPI document: zero drain-configuration
operations (the only hits are analytics read endpoints). Drain configuration
is dashboard-only as far as the stable contract is concerned. The public
log-drains page states custom-endpoint requests are unsigned, so unsignedness
needed no test; whether delivery actually lands end-to-end is dashboard-gated
and untested here - stated, not probed.

### 2026-11-17 - R05 re-run, 1 pass / 1 fail / 1 info

Why: three months on, the docs page `storage/cdn/fundamentals` still says
two users of a private bucket both miss the cache (line 25 of the docs source
at HEAD, read 2026-11-17), and the 2026-08-20 result had not been re-run.
Same shape as 2026-08-20: a fresh Zurich
Micro on the Team org via `make apply`, R05 alone
(`--only R05 --destructive`), `make destroy`; vantage the macOS
orchestrator. Evidence `out/2026-11-17/run-2026-11-17T07-42-55-352Z.json`.

- R05a pass: per-token keying of signed URLs holds (repeat hits, fresh token
  misses).
- R05b info: the documented per-user miss again did not happen; user2's first
  read of the object user1 had fetched was `200/HIT`.
- R05c fail: after the policy was narrowed to user1, user2, who had read the
  cached private object before the change, still got `200/HIT`; user3, who
  had never read it, got `400/DYNAMIC`.

One run, one region; it reproduces all three 2026-08-20 rows, so the docs
sentence is still contradicted as of this date.

### 2026-12-07 - Seoul (ap-northeast-2) run

Why: every row above came from a Zurich project; Seoul is a region where
Edge placement, Realtime and the CDN may answer differently. Prior-art ledger
(AGENTS.md key facts, RUNLOGs, docs): data-api-capacity DC08 already saw
`x-region: ap-northeast-2` give `SB_REGION` ap-northeast-2 and ICN colos on
responses (2026-10-23); edge-burst EB01 and replica-routing saw `x-sb-edge-region`
and colo SIN; docs (`guides/functions/regional-invocation`) list ap-northeast-2
as a pinnable region; `guides/realtime/architecture` says Realtime is a
globally distributed cluster with a Singapore node named in its examples and
lists no regions. Nothing measured Realtime placement, S3 headers or per-PoP
caching.

Setup: one Micro in ap-northeast-2 (Postgres 17.12.0.002) on the Pro org, `make
apply REGION=ap-northeast-2 NAME=lab-residency-seoul ORG_ID=<pro-org-slug>`
(Makefile overrides added this run), destroyed with `make destroy` and the same
three. Vantage: the macOS orchestrator, `cdn-cgi/trace` colo=SIN loc=SG. No
Singapore runner: secrets.tfvars has no AWS access-key fields and both AWS key
pairs were rejected on 2026-10-10 and 2026-10-23. A Seoul-side vantage came from
the new `functions/residency-vantage` Edge Function pinned with `x-region`: an
HTTP client in the Seoul Edge region, not a Korean end user. Supabase CLI 3.5.0
needs `--yes` for a hosted deploy from a non-terminal (R04 had failed on that
before this run); deploys target only this run's probe project.

Run ids (artifacts under `evidence/<ts>/`, gitignored; published copies in
`out/2026-12-07/`): full suite 1 `run-2026-12-07T09-24-45-319Z` (R05, R06 failed
in setup: psql took pooler shard aws-0, this project is on aws-1, aws-0 answers
`(ENOTFOUND) tenant/user not found`; lib.ts now moves to the next shard on that
answer); R05+R06 `run-2026-12-07T09-27-06-356Z`; full suite 2
`run-2026-12-07T09-27-49-351Z` (all modules ran; R05c passed); R01 with
`has_seoul` `run-2026-12-07T09-30-41-732Z`; seven further R05 runs and five R12
runs below.

**1. Edge routing (R03, R08; runs 1 and 2).** REST, Storage, Auth, Realtime ping
and the direct storage host (`<ref>.storage.supabase.co`) all answered
`server: cloudflare`, PoP SIN from this machine (n = 3 per surface), same as
Zurich (R03: SIN). From the Seoul-pinned function every surface answered via PoP
ICN (n = 3 each, both runs); that function's `cdn-cgi/trace` read colo ICN loc
KR. So traffic starting in the Seoul region enters at ICN, traffic from
Singapore at SIN; the project region does not move either. Not measured: a
caller on a Korean ISP.

**2. Edge Functions (R04, R08; runs 1 and 2).** Unpinned from Singapore:
`x-sb-edge-region: ap-southeast-1` and runtime `SB_REGION`/`DENO_REGION`
ap-southeast-1 (Zurich: ap-southeast-1). `x-region: ap-northeast-2`:
`x-sb-edge-region` ap-northeast-2, `SB_REGION` and `DENO_REGION` ap-northeast-2,
egress trace ICN/KR (Zurich pinned: eu-central-2). Both claims hold, with a
second source (trace) beside the header.

**3. Storage CDN (R05 x 8 Seoul runs; R11; R12).** R05a pass in every run
(per-token keying). R05b: user2's first read of the object user1 had fetched was
200/HIT in every run, as in Zurich. `Cache-Control` on the private object:
`private, no-cache`. **R05c differed from Zurich**: Zurich failed 4 of 4 (denied
user2 200/HIT after the policy was tightened); Seoul failed 3 of 7 (denied user3
never differed: 400/DYNAMIC). R12 (5 runs, 25 reads of the denied user per
run) shows the outcome is constant within a run and PoP and varies between runs
at SIN: all 25 reads 200/HIT in run `09-33-24-019Z`; SIN 400/DYNAMIC x10 in
`09-34-06-381Z`, `09-34-42-042Z`, `09-35-18-878Z`, `09-35-54-185Z`. At ICN (the
Seoul-pinned function, token passed as a header) the denied user got 200/HIT on
10 of 10 reads in all 5 runs, and a 4 s spacing did not change SIN's answer
within a run. So a cached private object survives revocation at ICN every
time measured and at SIN sometimes; what flips SIN between runs is unknown
(not isolated). R11, public object with a fresh name: SIN MISS then HIT; first
read from the ICN-pinned function MISS then HIT at ICN (separate per-PoP
caches); the unpinned function (ran in ap-southeast-1, enters at SIN) HIT on
its first read, sharing SIN's entry with this machine. A copy therefore sits
at ICN once a reader in Korea fetches it and at SIN once anyone in Singapore
does.

**4. Headers naming where Storage and Auth are served from (R09; runs 1 and
2).** No REST, Auth, Storage, Realtime or object response header names a
region: 35 distinct header names across 7 responses; the only region value is
`x-sb-edge-region` on function responses. Platform headers: `sb-gateway-version`,
`sb-gateway-mode` (direct, on Storage and Realtime), `sb-envoy-config-version`,
`sb-project-ref`, `sb-request-id`, `x-envoy-*`, `x-smart-cdn` on public objects.
What does name the region: (a) the S3-compatible endpoint, SigV4 signed by hand
(session-token form, legacy keys): HeadBucket returns `x-amz-bucket-region:
ap-northeast-2`, GetBucketLocation returns `LocationConstraint
ap-northeast-2`, and a credential scope of us-east-1 is accepted (200) with the
same header, so the region is the project's, not the signer's; (b) DNS: the
database host and both pooler hosts resolve into AWS ap-northeast-2 (ip-ranges.json;
pooler CNAMEs end `elb.ap-northeast-2.amazonaws.com`); the public API host and
the direct storage host resolve only to Cloudflare ranges, so for them DNS
says nothing about the origin. This project's pooler is on aws-1.

**5. Realtime (R10; runs 1 and 2 agree within 3 ms).** The websocket upgrade
(101) goes through PoP SIN from this machine; no header names a region; the
join reply is `{"status":"ok","response":{"postgres_changes":[]}}` with no
system message. Broadcast ack (`ack: true`, public channel, median of 20) against
the same vantage's edge-only reference (cdn-cgi/trace) and Auth health:
this machine ack 13 ms / edge 8 / auth 138; function unpinned (ap-southeast-1)
5 / 6 / 126; function pinned ap-northeast-2 **71 / 5 / 29**. Pinned to other
regions the ack sat at the edge floor (4-8 ms) in ap-southeast-1, ap-south-1,
eu-central-1 and us-east-1 but at 73-74 ms in ap-northeast-1 and ap-northeast-2.
Calibration from those same functions (DynamoDB /ping round trips): from
ap-northeast-2 to ap-southeast-1 67 ms, to ap-northeast-1 35, to ap-south-1 126;
from ap-northeast-1 to ap-southeast-1 69. INFERENCE from latency, not an
observed node address: callers in Seoul and Tokyo reach a Realtime node about
Singapore's distance away, and callers in Singapore, Mumbai, Frankfurt and
us-east-1 reach one next to them; for this Seoul project no Realtime node in
Seoul was reached from either Seoul or Singapore. Hong Kong and Jakarta were not
calibrated. A Realtime client from Korea therefore terminates its websocket
outside Korea, on this evidence. The docs name Singapore as an example node and
publish no region list.

Not changed by region (as on Zurich): R01 (17 specific regions, `has_seoul`
yes), R02 (smart group in `region` -> 400), R06 (lazy partitions: 5 created after
one subscribe), R07 (no log-drain operation in the published API).

## Not measured, and why

- Realtime node location beyond the latency inference above (no node address
  or region header exists to read).
- What makes the SIN denied read flip between runs (CDN node, timing, entry
  state); only that ICN never flipped in 5 runs.
- A Korean-ISP caller: ICN entry is shown for an Edge Function in the Seoul
  region only.
- The 3-day partition retention (needs a 4-day-old project).
- Presence fan-out geography (needs multi-vantage websocket clients).
- Log drain e2e delivery (dashboard-gated configuration; no API surface per R07).
- Cache eviction TTL for private objects (needs a wait longer than a run).

## Cost / teardown

One Micro project on the Team org, minutes. `make destroy`. The R04 function
and R05 buckets/users are torn down with the project; R05 also cleans up
in-run. Re-provisioning per run is deliberate (F02's reasoning: a long-lived
project stops answering "what does a NEW project look like").
