# replica-cluster-tpa

Third-party auth (an external issuer's JWKS added to the data plane's
verifiers) on a topology of several independent PostgREST nodes behind a
read-routing router, where the nodes may run an older PostgREST major. The plan
is `docs/plans/2026-10-02-replica-cluster-tpa.md`; this directory is its local
rung, RC01-RC04. RC05 (three managed projects) and TPA07/TPA08 (managed, in
`experiments/third-party-auth`) are separate.

No Supabase project, no PAT, nothing billed: Docker on the machine that runs the
tests, and loopback ports.

| Module | Asks |
|---|---|
| RC01 | Does each PostgREST version (11.2.0, 12.2.3, 16.6) start with a JWKS holding an HS256 `oct` key and an Ed25519 `OKP` key, accept an EdDSA token, and refuse one from an unknown key? |
| RC02 | Do HS256 tokens (no `kid`, the key's `kid`, an unknown `kid`) still verify after the Ed25519 key joins the JWKS? |
| RC03 | With the new key rolled out node by node (none, a, a+b, a+b+c) behind pg-router, what share of GETs fail per node, do POSTs follow the primary, and do the 401s leave the circuit breaker closed? |
| RC04 | Is a `jwt-secret` change picked up by a SIGUSR2 reload, how fast, and what does a restart cost under steady load? Does a removed key stop being accepted after a reload? |

## Run

```sh
make pg-up                                  # primary + two standbys (Docker, postgres:15), waits until both stream
make probe                                  # RC01, RC02, RC04 (RC03 skips without PG_ROUTER_DIR)
make probe PG_ROUTER_DIR=<router checkout>  # all four; run `bun install` in the checkout first
make probe ONLY=RC01 VERSIONS=16.6          # one module, one version
make pg-down                                # trio, volumes, leftover PostgREST containers
make unit                                   # offline tests for lib/
```

The first run pulls `postgrest/postgrest:v11.2.0`, `v12.2.3` and `v16.6` (all
published for linux/arm64 and linux/amd64) and `postgres:15`. Host ports 3300
upwards are used (`BASE_PORT`). RC03 starts the router with `bun run dev` in
the checkout (`wrangler dev` on 127.0.0.1, state in a temporary directory) and
stops it at the end. RC04 sends steady load at `RC04_RATE_HZ` requests per
second (default 50, a choice for the run, not a measured figure; the report
column `rate_hz` records it).

## Layout

- `compose/` - the Postgres trio and the seed (`primary-init/`: roles, schema `api`, table `items`).
- `lib/rig.ts` - versions, ports, container names, the node config file, `docker run` argv.
- `lib/docker.ts` - the trio's state and one PostgREST node's life cycle (start, reload, restart, logs).
- `lib/jwks.ts` - the HS256 and Ed25519 keys, key sets and tokens.
- `lib/probe.ts` - HTTP probes, steady load, and the reductions the report uses.
- `lib/router.ts` - RC03's per-node taps and the router under `wrangler dev`.
- `tests/rc*.ts` - the modules.
- `work/` - gitignored: per-node config and key sets.

## Not covered

Primary failure or promotion, an operator mechanism that copies auth config to
other nodes, and any gateway that verifies JWTs itself (plan, "Not tested").
The nodes here run a stock Postgres 15, not the Supabase Postgres image.
