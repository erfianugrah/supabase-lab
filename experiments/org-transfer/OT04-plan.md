# OT04 - Vercel Marketplace re-test on a paid source (plan, 2026-12-10)

Re-runs the parts of OT03 that one Free-to-Free run left open or measured only
with the Vercel CLI, on the plans a real move uses: a paid Vercel-managed
source org and a paid Supabase-managed target (Team; the lab has no
Enterprise org, so the target leg is mirrored on Team and said so).

Prior art (cite, do not re-measure unless it is a row below): OT03 in
RUNLOG.md (Free source, Free target, 07:05-07:33 UTC 2026-12-10): the transfer
kept all 18 env vars in every environment; `vercel integration resource
delete --disconnect-all` removed all of them within 10 s; Link Existing after
the Marketplace removal synced Production only; Link Existing while the
Marketplace integration was installed is NOT established (default org picked).
Vercel docs (read 2026-12-10): instant rollback reassigns domains to an
existing deployment without a rebuild and turns off auto-assignment of
production domains; promoting a preview is a full rebuild; env var changes
apply only to new deployments.

## Rows to measure

| id | question | how | who |
|---|---|---|---|
| R1 | Does the transfer keep the Vercel project's env vars when the source is a paid Vercel-managed org? | as OT03 row 2, digests per environment | operator (dashboard transfer) + agent (digests) |
| R2 | Can Link Existing attach the TARGET org while the Marketplace integration is still installed, when the target org is picked explicitly in Supabase's org picker? | record each screen and the org picked; read which org Vercel lists afterwards | operator (browser) |
| R3 | If R2 works: does the later Marketplace uninstall remove the env vars the new connection synced? | digests before and after the uninstall | operator + agent |
| R4 | Does the Vercel DASHBOARD uninstall remove the env vars the same way the CLI resource delete did? | watcher on `vercel env ls` every ~10 s during the uninstall | operator + agent |
| R5 | In the env-var gap: does an instant rollback keep serving with its built env vars; does a new deploy and a preview promote build without them? | ot04-app: `/api/check` and `/build-env.json` on the production URL after `vercel rollback`, after `vercel deploy --prod`, after `vercel promote <preview>` | agent (CLI) |
| R6 | Where and how is the paid Vercel-managed org downgraded after its projects moved, and does it work with the integration still installed? | Vercel dashboard plan change for the Supabase resource; record the screens and the plan read back | operator |
| R7 | After the reconnect, which environments get env vars, and which are Secret type? | as OT03 row 5 | agent |

## Setup

1. Operator, TTY: `vercel integration accept-terms supabase` (refuses a
   non-interactive shell).
2. `vercel integration add supabase --billing-plan <pro|team> --meta region=sfo1`
   (us-west-1 is where the real move's projects are; check the region id the
   CLI offers). Plan per owner decision; billed to the Vercel account.
3. Deploy ot04-app (`vercel deploy`, then `--prod`), connect the Marketplace
   resource to it in all environments, redeploy so the build sees the vars.
   Check `/api/check` reports `has_url` true and `auth_health` 200 and
   `/build-env.json` lists the vars.
4. Target: a Supabase-managed org on Team (lab Team org).
5. Env vars are read with `vercel env pull` per environment and compared as
   sha256 digests, never printed.

## Order

R1 (transfer) -> R7 baseline -> R2 (Link Existing with Marketplace installed)
-> R3 if R2 attached the target, else skip -> R5 (rollback, deploy, promote in
the gap, after R4 removes the vars) -> R4 (dashboard uninstall, with the
watcher running) -> reconnect, R7 -> R6 (downgrade) -> teardown.

## Teardown

Vercel project deleted (`vercel project rm`), Supabase project and target
org deleted, Marketplace installation removed, paid plan cancelled. Record
each with a read-back and a timestamp.

## Not mirrored

Enterprise target (Team stands in), more than one project, GitHub-built
deployments (CLI deploys stand in), a Vercel Pro/Enterprise team (Hobby).
