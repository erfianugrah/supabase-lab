# private-load-vercel-app, arm B

Data loaded into Postgres by a job, read by a server-side app through the Data
API or the pooler. One throwaway Team-plan Micro project, created and deleted by
these scripts. Run with bun; the PAT comes from the environment.

State and raw output (mode 0600, not tracked):
`~/.local/state/agent-work/private-load-vercel-app/b` (local only; create it with mode 0700).
`results.md` there holds every result row. `pg` is installed outside the repo:

```sh
mkdir -p ~/.local/state/agent-work/private-load-vercel-app/b/deps
(cd ~/.local/state/agent-work/private-load-vercel-app/b/deps && bun add pg)
```

From this directory, in this order (`sx SUPABASE_ACCESS_TOKEN --` or any other
way of setting that variable):

| script | what it does |
|---|---|
| `LAB_ORG_NAME=<org> bun provision.ts` | create the project (refuses a non-Team org) |
| `bun keys.ts` | API keys, pooler host, readiness |
| `bun setup.ts` | schema, roles, users, lab ES256 issuer (stand-in for an enterprise IdP) |
| `bun b2.ts` | which requests reach Postgres |
| `bun b5.ts`, `bun b5-leakrows.ts` | claims over the transaction pooler |
| `bun b1.ts`, `bun b1-loader.ts` | unexposed schema and loader role |
| `bun b7.ts` | third-party issuer |
| `bun b3.ts` | shared-secret header |
| `bun b4.ts` | key rotation and legacy disable (runs about 5 minutes) |
| `bun b4-control.ts old` | what each service says to a bad key; needs `oldkey.json`, a copy of `keys.json` taken before `b4.ts` finishes |
| `bun b6.ts`, `bun extra.ts` | vanity subdomain, DNS, `postgres_logs` check |
| `bun teardown.ts` | secret scan, delete the project, confirm 404, delete secret files |

Notes:

- `b4.ts` counts any non-200 as refusal. The first run counted only 401/403 and
  missed that Storage refuses a deleted publishable key with 400.
- The pooler connection uses TLS without CA verification.
- `b5.ts` leaves a session-scoped claim on a pooler backend on purpose;
  `b5-leakrows.ts` reads it and then overwrites it.
