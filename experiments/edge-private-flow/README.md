# edge-private-flow

A customer-owned edge (Cloudflare Worker) in front of a hosted Edge Function
that calls a private integration API with an mTLS client certificate and the
caller's Supabase JWT. Results: `RUNLOG.md`. Research behind the arms:
`docs/research/2026-11-23-edge-private-api.md`.

```
make certs                      # badssl public client cert + a throwaway CA and named-curve client cert
sx SUPABASE_ACCESS_TOKEN CLOUDFLARE_WORKERS_TOKEN=CLOUDFLARE_WORKERS_TOKEN CLOUDFLARE_ACCOUNT_ID -- make all
sx SUPABASE_ACCESS_TOKEN CLOUDFLARE_WORKERS_TOKEN=CLOUDFLARE_WORKERS_TOKEN CLOUDFLARE_ACCOUNT_ID -- make destroy
```

- `supabase/functions/relay` - the function: front-secret gate, `getClaims`,
  outbound arms (`probe`, `mtls-ca`, `mtls-echo`, `jwt-upstream`, `all`).
- `workers/front` - adds `x-gw-secret`, pins `x-region` +
  `forceFunctionRegion`, proxies `/fn/*` and `/rest/v1/*`.
- `workers/upstream` - validates the forwarded token against the project JWKS
  (stand-in for an API gateway JWT policy).
- `setup.ts` - keys, signing-key check, lab user, RLS gate on
  `request.headers`, function secrets. `probe.ts` - the matrix.
- Run 2 (`make run2`, also needs `CLOUDFLARE_EMAIL CLOUDFLARE_API_KEY`):
  `cf.ts up|down` (Cloudflare-managed-CA client cert, mTLS on the gateway
  hostname merged into the zone's list, Access service-token app),
  `workers/gateway` (mTLS + JWT gate in front of two mock process APIs),
  `setup2.ts`, `probe2.ts`. `zone-account.ts` picks the zone's account for
  wrangler.
- `certs/` and `evidence/` are gitignored (keys, tokens, refs).

Other names the scripts and Workers read, beyond the credentials on the `make`
lines (a Worker var lives in that Worker's `wrangler.toml`, not in the shell):

- `FRONT_URL` - base URL of the deployed front Worker; required by `probe.ts`,
  `probe2.ts` and `probe3.ts`. The `make probe*` targets fill it from
  `evidence/front.url`.
- `UPSTREAM_JWT_URL` - URL of the deployed `workers/upstream`; `setup.ts` stores
  it as the function secret of the same name, which the `jwt-upstream` arm
  calls (default empty, so that arm has no target). `make setup` fills it from
  `evidence/upstream.url`.
- `CF_ZONE_NAME` - Cloudflare zone for the `epf-gw`, `epf-svc`, `epf-own` and
  `epf-tun` hostnames in `cf.ts`, `cf3.ts` and `zone-account.ts` (default
  `erfi.dev`). The `routes`, `GW_HOST` and `OWN_HOST` in
  `workers/gateway/wrangler.toml` are literal hostnames, so another zone also
  means editing them.
- `GW_HOST`, `OWN_HOST` - Worker vars of `workers/gateway`: the hostnames
  (`epf-gw.<zone>`, Cloudflare-managed CA; `epf-own.<zone>`, run 3's own CA) on
  which the Worker answers 403 unless Cloudflare reports a verified client
  certificate. A request on any other hostname (the Access-protected `epf-svc`
  host) skips that gate and goes to the JWT check.
- `PIN_REGION` - Worker var of `workers/front` (`ap-southeast-1`): sent as
  `x-region` and `forceFunctionRegion` on `/fn/*` calls. Empty turns pinning
  off; `?pin=0` skips it for one request.
- `CLIENT_IP` - `publish.ts` only: comma-separated address(es) of the probing
  client, replaced with `<client-ip>` in the published copies (default none, so
  the address stays in them).
- `FRONT_SECRET` - not an input: `setup.ts` generates a new value per run,
  stores it as a function secret and in `evidence/state.json`, and `make front`
  loads it into the front Worker with `wrangler secret put`. Never set by hand,
  never printed.
