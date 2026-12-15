# #51814 Faster Config Copy for New Branches
https://github.com/orgs/supabase/discussions/51814 2026-10-15T21:55:31Z

New Supabase branches now come up already configured. Your Auth, Storage, Realtime, Data API, database, and network settings, plus your deployed Edge Functions, carry over from the parent project automatically. This is for teams that create branches from scripts, GitHub Actions, or agents. The change is rolled out to all regions.

## What changed

Branches used to come up with most of their configuration missing, so teams scripted it back in by hand. That hit hardest for teams that create branches by machine, like a CI pipeline that opens a preview environment for every pull request, or an agent that creates a branch per task. Those branches need to be usable right away.

## What's included

* Config copies from the parent project: Postgres settings, connection pooler settings, Data API, Storage, Auth, Realtime, network restrictions, and SSL enforcement
* Deployed Edge Functions are copied onto the branch
* Secrets are never copied. Pass them in at branch creation, as before
* This works the same for branches created from the Dashboard, the API, or a GitHub pull request
* A GitHub-connected branch applies your repo's `config.toml` on top of the inherited config
* Migrations run as before, and a full data copy is still something you ask for separately

## Getting started

* Engineering blog: [https://supabase.com/blog/how-a-new-branch-gets-its-config-migrations-and-functions](<https://supabase.com/blog/how-a-new-branch-gets-its-config-migrations-and-functions>)
* Docs: [https://supabase.com/docs/guides/deployment/branching](<https://supabase.com/docs/guides/deployment/branching>)
* If you create branches from a script or CI, you don't need to change anything. If you added steps to copy settings onto new branches, you can remove them.
* A branch inherits your project's settings, so check that they fit what the branch is for.

## Feedback welcome

Reply here with how your new branches come up, or what's still missing. We're continuing to work on branch speed and reliability.
