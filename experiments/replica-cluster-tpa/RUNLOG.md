# replica-cluster-tpa - RUNLOG

The local rung of `docs/plans/2026-10-02-replica-cluster-tpa.md` (README).
Docker Desktop on an Apple silicon Mac: a `postgres:15` primary with two
streaming standbys (`make pg-up`), and one PostgREST node per version from
`postgrest/postgrest:v11.2.0`, `v12.2.3` and `v16.6` on loopback ports. Bun
1.3.14 per the artifact's `toolVersions`. No Supabase project, nothing billed.
Redacted artifact under `out/2026-12-01/` with a `.facts.md` beside it;
numbers below are pasted from it. n = 1 for every row.

## 2026-12-01 - RC01, RC02 and RC04 on three PostgREST versions

`make pg-up`, `make probe ONLY=RC01,RC02,RC04`, `make pg-down`. RC03 was not
run (it needs a pg-router checkout, `PG_ROUTER_DIR`). Published run:
`out/2026-12-01/run-2026-12-01T07-18-54-147Z.json`, 9 pass, 0 fail.

### Two earlier runs the same day (not published)

- Run 1: 9 of 9 failed. Each node was started with `/etc/postgrest.conf`
  while its directory is mounted at `/etc/postgrest`; fixed in `lib/rig.ts`
  (3f819c9, pinned by `lib/rig.test.ts`).
- Run 2: 16.6 passed all three modules; 11.2.0 and 12.2.3 answered
  `503 PGRST002` on every request, and RC04 still graded both as pass on a
  503 baseline. Cause: readiness. The harness counted a node as up on any
  HTTP answer, and these two versions answer `503 PGRST002` until the schema
  cache has loaded (a hand-started 11.2.0 node answered 503 first and 200 a
  few seconds later; operator read, not recorded). Fixes: `waitAnswering`
  treats a 503 as not ready (`lib/docker.ts`, cases in
  `lib/docker.test.ts`), and RC04 grades nothing unless the old key's
  baseline read was a 200.

### RC01 - a JWKS with an HS256 `oct` key and an Ed25519 `OKP` key

| PostgREST | EdDSA token, registered kid | Ed25519 token from an unknown key and kid |
| --- | --- | --- |
| 11.2.0 | 200 | 401 PGRST301 "JWSError JWSInvalidSignature" |
| 12.2.3 | 200 | 401 PGRST301 "JWSError JWSInvalidSignature" |
| 16.6 | 200 | 401 PGRST301 "No suitable key or wrong key type" |

### RC02 - HS256 tokens before and after the Ed25519 key joins

| PostgREST | HS-only set: no kid / oct kid / unknown kid | Mixed set: no kid / oct kid / unknown kid |
| --- | --- | --- |
| 11.2.0 | 200 / 200 / 200 | 200 / 200 / 200 |
| 12.2.3 | 200 / 200 / 200 | 200 / 200 / 200 |
| 16.6 | 200 / 200 / 401 PGRST301 | 200 / 200 / 401 PGRST301 |

All three pass the module's question (HS256 tokens keep verifying once the
Ed25519 key is in the set). The unknown-kid column is not graded: 11.2.0 and
12.2.3 accepted an HS256 token whose `kid` names no key in the set, and 16.6
refused it. Reading, not measured: the two older versions do not pick a key
by `kid` and accept a signature any key of the right type verifies; RC01's
unknown-key refusal on those versions fits that, because no key in the set
verifies that signature. Consequence for a mixed-version cluster: a token
with a stale or wrong `kid` is accepted by the old nodes and refused by the
new ones.

### RC04 - `jwt-secret` change by reload (SIGUSR2) and by restart, 50 HS256 GETs per second

| PostgREST | Reload: first EdDSA 200 | Reload: HS256 refused | Restart: first EdDSA 200 | Restart: HS256 refused (unanswered) | Restart: refused window | Old key: baseline, refused after reload |
| --- | --- | --- | --- | --- | --- | --- |
| 11.2.0 | 1 ms | 0 of 51 | 1 ms | 8 (7) | 142 ms, 40-182 ms after the trigger | 200, 1 ms |
| 12.2.3 | 2 ms | 0 of 53 | 1 ms | 8 (7) | 154 ms, 29-183 ms after the trigger | 200, 0 ms |
| 16.6 | 1 ms | 0 of 50 | 1 ms | 7 (7) | 145 ms, 40-185 ms after the trigger | 200, 1 ms |

What the clocks start from (`tests/rc04-reload-vs-restart.ts`): the reload
column counts from when `docker kill --signal USR2` returned, so the
signal's own delivery time is not in it; the restart column counts from when
the restarted node answered again, so it is not the restart's duration. The
refused window is the trigger-relative figure, and in every version it was
over within 185 ms of `docker restart`. A reload refused nothing on any
version. The removed Ed25519 key was refused within 1 ms of the new key's
first 200 on all three, 12.2.3 included: this run used the default config
with no JWT cache setting, so CHANGELOG #4014 (old tokens kept by the JWT
cache after a reload, fixed in 12.2.9) was not in play.

### Teardown

`make pg-down` removed the trio, its volumes and the PostgREST nodes; `docker
ps -a` afterwards listed no `rc-` container. The four images stay pulled.

### Not measured

- RC05 (three managed projects, board card #360), repeats. RC03 ran later
  the same day (next section).
- The Supabase Postgres image: the trio is stock `postgres:15`.
- JWT cache settings (`jwt-cache-max-lifetime`), so not #4014 itself.
- An EdDSA token with a wrong `kid` on the older versions.

## 2026-12-01 - RC03, the key rolled out node by node behind pg-router

`make pg-up`, `make probe ONLY=RC03 PG_ROUTER_DIR=<checkout>`, `make pg-down`;
the router is pg-router at commit 4303ff5 under `wrangler dev` on 127.0.0.1
(primary = node a, replicas = b and c, read-your-writes, collapsing and rate
limiting off). Artifact: `out/2026-12-01/run-2026-12-01T08-08-09-007Z.json`,
3 pass, n = 1. The three PostgREST versions gave the same counts at every
step, so one table covers them:

| Nodes with the Ed25519 key | EdDSA GETs via router (b / c) | EdDSA POSTs via router | HS256 GETs | Direct EdDSA GET a / b / c | Circuits |
| --- | --- | --- | --- | --- | --- |
| none | 0/300 (0/150, 0/150), 401x300 | 0/50, 401x50 | 50/50 | 401 / 401 / 401 | closed |
| a | 0/300 (0/150, 0/150), 401x300 | 50/50, 201x50 | 50/50 | 200 / 401 / 401 | closed |
| a+b | 150/300 (150/150, 0/150), 200x150 401x150 | 50/50, 201x50 | 50/50 | 200 / 200 / 401 | closed |
| a+b+c | 300/300 (150/150, 150/150), 200x300 | 50/50, 201x50 | 50/50 | 200 / 200 / 200 | closed |

Each node accepted the new key 1-2 ms after its SIGUSR2 (pickup columns).
`/__admin/metrics` showed no degraded replica and every circuit closed at
every step. The prediction held: GETs succeed in proportion to the updated
replicas, POSTs follow node a alone, HS256 traffic never broke, and a refused
token stays a 401 at the client without tripping the router's breaker. The
step that updates only the primary is the worst one for reads: every EdDSA
GET fails while every write succeeds, because the replica list holds b and c
only.

Teardown: `make pg-down`; `docker ps -a` listed no `rc-` container and no
`workerd` process was left.
