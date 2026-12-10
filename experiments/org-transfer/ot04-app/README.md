# ot04-app (Vercel probe app)

A static site plus one function that report which Supabase/Postgres env vars a deployment carries
(names only). Env vars are fixed per deployment, so redeploy after every change you want to observe.

- `scripts/build-env.js` runs as the build command and writes `public/build-env.json`
  (`built_at`, `supabase_vars`): what the BUILD saw.
- `api/check.js` answers `GET /api/check` with `deployment`, `env`, `supabase_vars`, `has_url`,
  `has_key`, `auth_health` (HTTP status of the project's `/auth/v1/health`): what the RUNTIME sees.

```bash
cd experiments/org-transfer/ot04-app
vercel deploy --yes --name ot04-app              # first deploy creates the project (goes to Production)
vercel deploy --prod --yes                       # redeploy after a connect/resync/transfer step
curl -s https://<deployment-url>/api/check | jq .          # protected deployments: use `vercel curl` instead
curl -s https://<deployment-url>/build-env.json | jq .
```

Counts, digests and watcher for the project's env vars: `tools/vercel-env`. Teardown:
`vercel project rm ot04-app --confirm-name ot04-app` (`--yes` is refused), then
`tools/vercel-env/teardown-check.sh --prefix ot04`.
