# extension-acl

Who owns the tables an extension creates on a Supabase Postgres image, who can
write them through the Data API, which of those grants the `postgres` role can
change, and what moving PostGIS out of `public` does to them. The worked case
is PostGIS's `spatial_ref_sys`; EA05 repeats the catalog reading for every other
extension in the image.

Measured on the public `public.ecr.aws/supabase/postgres:17.11.0.018` image and
`postgrest/postgrest:v14.18` in local Docker (both pinned by digest in
`lib/rig.ts`). No managed project, no PAT, no OpenTofu state. A hosted project
may differ in version, settings and platform roles; EA06 is the module for that
and it was not run.

Method: each module starts a throwaway database container (and, where it sends
HTTP, a PostgREST container on a user network), reads the catalog, runs the
statements a project owner could run as the `postgres` role, sends the requests
a client holding the anon key could send (JWTs for the roles `anon` and
`authenticated`, signed with a throwaway secret), and removes the containers. A
control sits beside each claim: a table the `postgres` role owns, or a table
with its grant revoked, so that a 2xx or a 42501 is not an artefact of the rig.
Every row a module writes is deleted afterwards as `supabase_admin` and the
count left is recorded. A measured `fail` is recorded, not retried.

## Modules

| id | claim measured |
|---|---|
| EA01 | `create extension postgis schema public` as `postgres`: owner, relacl and RLS of `spatial_ref_sys`, `geometry_columns`, `geography_columns`; a plain table the `postgres` role creates as control; the same extension after the Data API opt-in `alter default privileges ... revoke` for role `postgres` |
| EA02 | anon and authenticated writes to `public.spatial_ref_sys` over PostgREST (POST, PATCH, DELETE, and a PATCH that rewrites an authority row with its own value) and over pg_graphql (through SQL and through `POST /rpc/graphql`); a negative control; the table's own `pg_stat_user_tables` counters afterwards |
| EA03 | what the `postgres` role can do about it: REVOKE (no-op), REVOKE GRANTED BY, SET ROLE, ALTER DEFAULT PRIVILEGES, RLS, policy, owner, SET SCHEMA, `pg_extension` update, narrowing PostgREST's exposed schemas, a blocking trigger, DROP EXTENSION; and what needs `supabase_admin` |
| EA04 | PostGIS in schema `extensions` by two routes: drop and re-create as `postgres`, and the support route (an `extrelocatable` flip around `ALTER EXTENSION ... SET SCHEMA`, run as `supabase_admin`); ACL, what is kept, API exposure; remedies for `postgres` afterwards |
| EA05 | every other extension in the image, created in `public` one at a time: which relations anon can write, who owns them, whether the Data API reaches them |
| EA06 | the same on a hosted project; self-skips without a throwaway project and an explicit opt-in; NOT RUN |
| EA07 | what the advisor's lint SQL (splinter) says about PostGIS's objects in the three states, from a local copy of `splinter.sql`; self-skips without one |

## Run

```
make unit                   # pure-function tests of lib/ (no Docker)
make probe                  # every module (81 s in the 2026-12-03 run, images cached); writes evidence/<ts>/
make probe ONLY=EA02
EXTENSION_ACL_SPLINTER_SQL=/path/to/splinter.sql make probe ONLY=EA07
make facts                  # measurements of the newest run as markdown
make publish-evidence RUN=evidence/<ts>/run-<stamp>.json
make clean                  # remove containers left by a killed run
```

Needs Docker and the two images (about 1.2 GB and 0.5 GB). Containers are
`lab367-db` (127.0.0.1:55501), `lab367-rest` (127.0.0.1:55502) and the network
`lab367-net`, 1500 MB each; each module removes them before it returns.
Passwords and the JWT secret are generated per run and passed to the containers
through the docker client's environment.

## Results

See RUNLOG.md.
