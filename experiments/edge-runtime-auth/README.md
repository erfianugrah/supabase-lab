# edge-runtime-auth

Two platform questions about code that runs on Edge Functions, each answered on
a self-provisioned Pro-org project (created and deleted by the module, no
OpenTofu state):

- ER01: which credentials do the five `@supabase/server` auth modes (`none`,
  `user`, `secret`, `publishable`, `['user','secret']`) let through to the
  handler, on an Edge Function and on the Workers runtime? Fourteen credential
  presentations per mode: legacy anon and service_role keys, publishable and
  secret keys, a real user token, an expired one, a third-party-issuer token,
  an unregistered-key token and a legacy HS256 token. Each cell records the
  status, whether the handler ran, and which layer refused.
- ER02: an Edge Function canary that returns its build hash. How long are the
  old and new builds served side by side after a redeploy, does supabase-js
  `functions.invoke` retry a 503 the function returns, and what are the p50/p95
  over a sampling window, against an RPC twin of the same logic?
- ER03: the ER01 matrix on a Bun server (`server/bun.ts`, `Bun.serve` on
  loopback) in three env configurations, and the named-key forms of `auth`
  (`publishable:<name>`, `secret:<name>`, `:*`, an unconfigured name, arrays)
  on Bun and on an Edge Function, against a project holding one extra key of
  each kind. Also records whether a deployed function sees a key created after
  its deploy. Vercel is not covered (no credential).

The Workers-runtime leg runs the Worker bundle on workerd inside a container
and, when a Cloudflare token is supplied, also deploys it to workers.dev and
deletes it again. A run without the token has only the workerd targets.

## Run

```
sx SUPABASE_ACCESS_TOKEN -- make probe PVLAB_ORG_PRO=<pro org slug> ONLY=ER01
sx SUPABASE_ACCESS_TOKEN -- make probe PVLAB_ORG_PRO=<pro org slug> ONLY=ER02
sx SUPABASE_ACCESS_TOKEN -- make probe PVLAB_ORG_PRO=<pro org slug> ONLY=ER03
make unit      # pure logic: expectation table, drift arithmetic, percentile
```

Needs Docker for ER01's workerd leg. For the Cloudflare leg, put
`CLOUDFLARE_WORKERS_TOKEN` (Workers Scripts edit) and `CLOUDFLARE_ACCOUNT_ID` in
the environment (for example `sx CLOUDFLARE_WORKERS_TOKEN=CLOUDFLARE_WORKERS_TOKEN CLOUDFLARE_ACCOUNT_ID SUPABASE_ACCESS_TOKEN -- make probe ...`)
and have `wrangler` on PATH; the Worker is named with the prefix, receives the
keys as secrets, and is deleted at the end of the module.
`ER_PROJECT_PREFIX` names the throwaway projects and Workers (default `er-`).
`ER_PASSES` (default 2) repeats each ER03 matrix; `ER_REFS_FILE`, if set, gets
the ER03 project ref appended (keep it outside the repo). `ER_CYCLES` (default 5) and `ER_WINDOW_S` (default
600) size ER02. The harness registry is generated at build time: run
`bun harness/scripts/gen-registry.ts` after adding this directory so the runner
finds the modules.

`server/bun.ts` reads these `ER_*` variables; ER03 sets them per process on a
clean environment, so set them yourself only to start the server alone:

- `ER_ENV_PATH` - `auto` (default): the library reads `SUPABASE_*` from
  `process.env`; `override`: no `SUPABASE_*` variables, and the URL, key sets
  and JWKS are passed as the library's `env` option from the `ER_*` variables
  below.
- `ER_PORT` - loopback port (default `0`, an OS-assigned one; the server prints
  the bound port as `ER_LISTENING <port>`). The host is always `127.0.0.1`.
- `ER_URL` - project URL, used only with `ER_ENV_PATH=override` (default empty).
- `ER_PUBLISHABLE_KEYS`, `ER_SECRET_KEYS` - JSON objects of key name to key,
  used only with `override` (default `{}`). Credentials: name only, they come
  from the project's API keys at run time and stay in the environment.
- `ER_JWKS` - optional JWKS JSON, passed as the `jwks` option with `override`
  (default unset). ER03 sets it to the project's fetched JWKS when that
  endpoint answers 200; ER01 does the same for its Workers-runtime legs.

The versions under test are pinned in this directory's `package.json`:
`@supabase/server` and `@supabase/supabase-js`. ER01 runs `bun install` here
itself (the Worker bundle and the recorded `@supabase/server` version come from
this directory). The repo-root `bun run typecheck` needs only the root and
`harness/` installs: nothing under the typecheck imports a package that lives
only here. ER02 records the `supabase-js` and `functions-js` versions it
resolved; the pinned ones only if this directory was installed first.

Results and what they do and do not show: `RUNLOG.md`.
