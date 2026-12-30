# Arm A: Vercel app in sin1 reading Supabase in ap-southeast-1 with public Postgres closed

Throwaway Micro project on a Team-plan org and one Vercel Hobby project (`lab-plva-a`).
Secrets and results live in `$PLVA_STATE` (default `~/.local/state/agent-work/private-load-vercel-app/a`, local only).
Needs `sx`, `jq`, `psql`, `openssl`, `node` and a logged-in `vercel` CLI. All scripts run under `bash`.

Order:

1. `sx SUPABASE_ACCESS_TOKEN -- env PLVA_ORG_NAME=<org name> bash create.sh`
2. `sx SUPABASE_ACCESS_TOKEN -- bash seed.sh`
3. `bash deploy.sh` (the alias can serve the previous deployment for a few seconds afterwards)
4. A1: `. ./client.sh; jwt a; probe op=env; probe op=http -H @$STATE/h_xjwt_a; probe op=pool`
5. A2: `sx SUPABASE_ACCESS_TOKEN -- bash a2local.sh` (closes Postgres with two empty lists), then the same probes
6. A3: `restrict.sh` with `{"dbAllowedCidrs":["<egress>/32"],"dbAllowedCidrsV6":[]}`, then `bash burst.sh A3 25`,
   `bash redeploy-check.sh <label>` after another deploy
7. A4: `bash a4.sh`
8. A5: `sx SUPABASE_ACCESS_TOKEN -- bash a5.sh`, then `a5b.sh`
9. A6: `bash a6.sh stage <your ip>`; a person publishes; `bash a6.sh probe <label>`
10. A7: put the deployment URL in `$STATE/depurl`, then `bash a7.sh`
11. `sx SUPABASE_ACCESS_TOKEN -- bash teardown-supabase.sh`; `vercel project remove lab-plva-a`

Limits: Static IPs, Secure Compute and PrivateLink are not on Hobby and were not tested.
A3 is a stand-in for Static IPs using one observed egress address.
