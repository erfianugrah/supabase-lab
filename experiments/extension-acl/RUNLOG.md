# extension-acl - RUNLOG

Local only: throwaway containers on one Docker Desktop VM, no managed project,
no PAT, no tofu state, no cloud spend. README.md has the question and the
method; this file is the per-run record. Measured values are separated from
what the public documents say; anything not run is labelled "not run" or
"not measured". Version strings below come from tool output in the run session
(`docker info`, `docker image inspect`, `select version()`, the cited pages),
not from recall.

## Prior-art ledger (searching-prior-art sweep, 2026-12-03, before designing the arms)

| store | hits | what it settles |
|---|---|---|
| this lab: AGENTS.md key facts and every RUNLOG (`rg -n -i 'spatial_ref_sys\|postgis\|extension-owned\|deptype\|default privileges'`) | security-lockdown S22d; data-api-defaults DD01a to DD01d; advisor-coverage F26; pdf-corpus-graph and pg17-extensions (installs of postgis, pgrouting and timescaledb, no ACL read); pg-minor-17-11 (one line on PostGIS operators) | S22d (2026-09): a pg_tle-installed extension's functions and its table in schema `hdr` were not named by any advisor lint except `extension_in_public`, against same-run plain-SQL controls that were. DD01 (2026-10-10, hosted): `pg_default_acl` for `postgres` in `public` gave anon `arwdDxtm`, and the opt-in `alter default privileges for role postgres ... revoke` closed new tables. Nothing in the lab reads `spatial_ref_sys` or an extension table's ACL, owner or write path. |
| lexicanum pages (`rg -l` over `src/content/docs`) | the data-surface lockdown reference cites S22d; other pages cite default privileges | no page covers extension-owned table ACLs |
| Supabase docs: the PostGIS guide (`apps/docs/content/guides/database/extensions/postgis.mdx` in github.com/supabase/supabase, read 2026-12-03) | a Troubleshooting section: the advisor may report that `public.spatial_ref_sys` grants write access to `anon` and `authenticated` and that it "can't be fixed by enabling RLS because your project's `postgres` role doesn't own the table"; PostGIS is "no longer relocatable"; the ways out are drop and re-create, or a support-run block that sets `extrelocatable = true` around `ALTER EXTENSION postgis SET SCHEMA extensions` | doc-cited until this run. The linked troubleshooting article (supabase.com/docs/guides/troubleshooting/security-advisor-flags-spatial_ref_sys-and-other-postgis-objects-in-the-public-schema-f9d408) was read as a page summary on 2026-12-03, not quoted. |
| upstream issues and code (`gh search issues --repo supabase/supabase`, `gh api` on supabase/splinter) | supabase/supabase issue 47206 (open, last updated 2026-11-01): the advisor flags `spatial_ref_sys` with "RLS Disabled" and the user cannot enable RLS; splinter.sql at commit cc529aa (2026-11-17) | the advisor does lint this table, which contradicts the wide reading of S22d; EA07a reproduces it locally |
| other stores searched (earlier tool sessions, task tracking) | nothing that settles it | - |

A claim already measured goes in as "measured, <module id>, <date>". EA01 and
EA03a re-run, as modules, a set of statements that were first run by hand on
the same image tag earlier on 2026-12-03; the artifact below is the lab's record
of them.

## 2026-12-24 - EA01 to EA05 on supabase/postgres 17.12.0.013 (n = 1); EA06, EA07 not run

Image pin moved in `lib/rig.ts` from 17.11.0.018 to
`public.ecr.aws/supabase/postgres:17.12.0.013@sha256:1609fec2...` (newest
17.x on Docker Hub on 2026-12-24, PostgreSQL 17.12); PostgREST stays v14.18.
Purpose: a dated reading on the newest image, to compare a later image
against. Evidence: `out/2026-12-24/run-2026-12-24T08-32-18-514Z.json` (EA01
to EA04, EA07 skipped) and `run-2026-12-24T08-38-56-782Z.json` (EA05 alone:
in the first run its container died in initdb with "No space left on device"
in the Docker VM; 12.2 GB of anonymous volumes were pruned and EA05 re-run).

- Every assertion that passed on 17.11.0.018 passed again. EA01: PostGIS
  in `public` gives `spatial_ref_sys` owner `supabase_admin`, anon
  `arwdDxtm`, RLS off. EA02: 11 of 11 anon writes took effect through
  PostgREST and pg_graphql. EA03: `REVOKE` as `postgres` still a no-op
  ("no privileges could be revoked"); RLS on or the extension moved stops the
  writes. EA04: PostGIS 3.3.7 again, `ALTER EXTENSION postgis UPDATE` has no
  path from 3.3.7.
- EA05: 64 of 72 extensions created, 9 anon-writable tables (7 in `public`)
  from 5 extensions, the same counts as 2026-12-03.
- So nothing in the 17.11.0.018 -> 17.12.0.013 image changed the ACL of
  extension-owned tables. The pg_net grantor change in that range
  (supabase/postgres PR 2628) is not covered by these modules.
- EA07 skipped: `EXTENSION_ACL_SPLINTER_SQL` unset. EA06 (hosted) not run.

## 2026-12-03 - EA01 to EA05 and EA07, one full run (n = 1); EA06 not run

Vantage: Docker Desktop on an Apple-silicon Mac (`docker info`: server 29.10.1,
kernel 7.0.14-linuxkit, 10 CPUs, 8.2 GB for the VM), linux/arm64 images, bun
1.3.14. Other containers from unrelated work shared the VM during the run. Two
containers at most from this experiment (`lab367-db`, `lab367-rest`, 1500 MB
each, loopback ports 55501 and 55502); none were left afterwards (`docker ps
-a`, `docker network ls`).

Images, pinned by digest in `lib/rig.ts` (`docker image inspect --format
'{{index .RepoDigests 0}}'`, 2026-12-03, tags already in the local cache):

| image | tag | digest | server |
|---|---|---|---|
| supabase/postgres (public.ecr.aws) | 17.11.0.018 | sha256:7c31363a3f7434ff14945f1b8a4880e6eca8b362e197e88b87c476c77aa3cf8c | 17.11 (`select version()`: aarch64-unknown-linux-gnu); PostGIS 3.3.7, pg_graphql 1.6.2 |
| postgrest/postgrest | v14.18 | sha256:c7cd7e265a85b05248abf53f4473fcec7e327c282d0bd0cf60f1551996d09fcf | - |

Artifact (a redacted copy of the raw run, with its `.facts.md`):
`out/2026-12-03/run-2026-12-03T06-31-30-455Z.json`. It holds 20 results: 15
pass, 0 fail, 1 skip (EA06), 4 info (EA01a, EA05, EA05b, EA07a). The artifact's
`labCommit` is the repo HEAD underneath the run (this experiment was
uncommitted), and its `region` field is the harness default; neither says
anything about the run. Single-module runs earlier the same day, made while the
modules were written, are in the gitignored `evidence/` and are unpublished and
not quoted; three of them changed what the modules do and are listed under
"What changed during development".

The rig is the image's own init (roles, default privileges, supautils, the
PostgREST event triggers) plus three setup steps the image does not do: the
`authenticator` role has no password in the image (the self-hosted compose file
sets it from a mounted `roles.sql`), so the rig sets one as `supabase_admin`;
pg_graphql is not installed in the image's `postgres` database, so the rig runs
`create extension pg_graphql` as `postgres`; and PostgREST gets
`PGRST_DB_SCHEMAS=public,graphql_public`, which is not read from a hosted
project. In EA03 and EA04 PostgREST instead reads `pgrst.db_schemas` from the
authenticator role (seeded as `supabase_admin` with the same two schemas) so a
module can change it from SQL; whether a hosted PostgREST reads its exposed
schemas from that setting is not measured.

Sources the documents-side statements come from:

- the Supabase PostGIS guide named in the ledger (Troubleshooting, "Moving
  `PostGIS` to a different schema"), read through the docs mirror on 2026-12-03
- supabase/supabase issue 47206, read with `gh issue view` on 2026-12-03
- splinter.sql: the local copy EA07 ran is sha256 b6f59412...292841c, whose
  header says "main branch @ 2026-07-03"; upstream at commit cc529aa
  (2026-11-17) differs from it in the level and remediation of lints 0020 and
  0021 and by one added lint (autovacuum_disabled), read by diff on
  2026-12-03; the 0013 lint is identical in both
- the Postgres documentation was not re-read for this run

### EA01 - baseline ACL of the tables PostGIS creates in public

EA01a (image): `postgres` is not a superuser (`rolsuper/createrole/bypassrls`
f/t/t) and is not a member of `supabase_admin`, but is a member of
`supabase_privileged_role`; `supautils.privileged_extensions_superuser` is
`supabase_admin`, and `postgis` is in `supautils.privileged_extensions`.
`pg_default_acl` in `public`: for role `supabase_admin`, tables
`{postgres=arwdDxtm/supabase_admin,anon=...,authenticated=...,service_role=...}`
(each `arwdDxtm`), sequences `rwU`, functions `X`; the same shape for role
`postgres`. Schema `extensions` is owned by `postgres`.

EA01b, `create extension postgis schema public` run as `postgres` (pass):

| relation | kind | owner | RLS | relacl |
|---|---|---|---|---|
| `public.spatial_ref_sys` | table | supabase_admin | off | `{supabase_admin=arwdDxtm/supabase_admin,postgres=arwdDxtm/supabase_admin,anon=arwdDxtm/supabase_admin,authenticated=arwdDxtm/supabase_admin,service_role=arwdDxtm/supabase_admin,=r/supabase_admin}` |
| `public.geometry_columns`, `public.geography_columns` | view | supabase_admin | off | the same string |

- The extension row: version 3.3.7, owner `supabase_admin`, schema `public`,
  `extrelocatable` false. The only grantor in any ACL is `supabase_admin`.
- `has_table_privilege` for anon, authenticated and service_role on
  `spatial_ref_sys` (select/insert/update/delete/truncate): `t/t/t/t/t` for all
  three. The table has 8500 rows and the check constraint
  `CHECK (((srid > 0) AND (srid <= 998999)))`.
- `public.st_estimatedextent`: 3 overloads, SECURITY DEFINER, executable by anon.
- The `=r/supabase_admin` entry (PUBLIC read) comes with the extension, not with
  the default privileges (the default ACL has no PUBLIC entry; in schema
  `extensions` the same entry is the only grant besides `postgres`, EA04a). That
  attribution is from the two ACL strings, not from reading the PostGIS script.

EA01c, control: a table the `postgres` role creates in `public` has owner
`postgres` and the ACL `{postgres=arwdDxtm/postgres,anon=arwdDxtm/postgres,...}`
(anon `arwdDxtm`, the same exposure), but `postgres` can `enable row level
security` on it (ok) and `revoke all ... from anon, authenticated, public` (ok,
no notice, the anon entry is gone afterwards). The difference between the
control and `spatial_ref_sys` is the owner and the grantor, not what anon holds.

EA01d, the Data API opt-in applied (pass): after the two `alter default
privileges for role postgres in schema public revoke ...` statements of the
public rollout notice (as in data-api-defaults DD01c), `pg_default_acl` for
`postgres` tables reads anon `Dxtm`, and a new `postgres` table has anon `Dxtm`.
`drop extension postgis cascade` then `create extension postgis schema public`
as `postgres` still gives `spatial_ref_sys` anon `arwdDxtm`, because the
statements name role `postgres` and the extension's table is created by
`supabase_admin`, whose default ACL is unchanged. On a hosted project that took
the opt-in this is a reading of the image's defaults, not of the project: EA06
would measure it.

### EA02 - anon and authenticated writes to public.spatial_ref_sys

EA02a (pass): 11 of 11 write requests took effect.

| request (role) | measured |
|---|---|
| PostgREST POST of a new row (anon) | 201, 1 row |
| PATCH a seeded row (anon) | 200, 1 row |
| PATCH SRID 4326 with `auth_name` set to the value it holds (anon) | 200, 1 row; the value read before and after is `[{"auth_name":"EPSG"}]` both times |
| DELETE a seeded row (anon) | 200, 1 row |
| POST and DELETE of a seeded row (authenticated) | 201 and 200, 1 row each |
| pg_graphql through SQL (`set role anon; select graphql.resolve(...)`): insert, update, delete | `affectedCount=1` each; the read-back of the inserted row returns 1 edge |
| pg_graphql through `POST /rpc/graphql` on the graphql_public profile: insert, delete | 200 with `affectedCount=1` each |

Every PATCH and DELETE targets a row seeded as `supabase_admin` first, so it is
meaningful even when the INSERT before it was refused (see "What changed during
development"). The module's rows (SRIDs 990367 to 990376) were deleted as
`supabase_admin`; 0 were left. pg_graphql's field names are the uninflected
ones (`insertIntospatial_ref_sysCollection`, `updatespatial_ref_sysCollection`,
`deleteFromspatial_ref_sysCollection`, `spatial_ref_sysCollection`); the
`public` schema comment is "standard public schema".

EA02b, control (pass): a postgres-owned table `ea02_locked` with
`revoke all ... from anon, authenticated, public` answers anon's POST and GET
with `401 42501 permission denied for table ea02_locked` in the same rig.

EA02c (pass): the counters of `pg_stat_user_tables` for `spatial_ref_sys` were
`8500/0/0` (n_tup_ins/upd/del) before the writes. The module issued 10 inserts
(4 API requests, 6 seeds as supabase_admin), 3 updates and 10 deletes (4 API
requests, 6 cleanup rows). Read 3 s after the last write the deltas were
`7/1/7`; read 15 s after they were `10/3/10`. Idle pooled backends flushing
late is the likely cause of the 3 s gap; this run did not isolate it, so a
counter read soon after a write can undercount.

### EA03 - what the postgres role can do about it

EA03a (pass), statements as `postgres` on `public.spatial_ref_sys`:

| statement | measured |
|---|---|
| `revoke all ... from anon, authenticated, public` | ok, `WARNING: no privileges could be revoked for "spatial_ref_sys"` (12 notices in all); anon still holds INSERT |
| `revoke insert, update, delete, truncate ... from anon, authenticated` | the same warning; anon still holds INSERT |
| `revoke all ... from anon granted by supabase_admin` | `ERR 0A000: grantor must be current user` |
| `set role supabase_admin` | `ERR 42501: permission denied to set role "supabase_admin"` |
| `alter default privileges for role supabase_admin in schema public revoke all on tables from anon, authenticated, service_role` | `ERR 42501: permission denied to change default privileges` |
| `alter table ... enable row level security` | `ERR 42501: must be owner of table spatial_ref_sys` |
| `create policy ... on spatial_ref_sys` | the same error |
| `alter table ... owner to postgres` | the same error |
| `alter extension postgis set schema extensions` | `ERR 0A000: extension "postgis" does not support SET SCHEMA` |
| `update pg_extension set extrelocatable = true where extname = 'postgis'` | `ERR 42501: permission denied for table pg_extension` |
| `revoke usage on schema public from anon, authenticated` (in a transaction, rolled back) | ok, and `has_schema_privilege('anon','public','usage')` stays true inside it |

The last row: `public`'s ACL carries a PUBLIC entry (`=U/pg_database_owner`,
EA01a), so a revoke from anon alone changes nothing; that reading was not
separated by a revoke from PUBLIC, which was not run. After all of these the
EA02 write set was repeated: 11 of 11 still took effect.

EA03b (pass), narrowing PostgREST's exposed schemas from SQL: as `postgres`,
`alter role authenticator set pgrst.db_schemas = 'graphql_public'` plus
`pg_notify('pgrst', 'reload config')` and `'reload schema'` is accepted. While
it was in force REST answered `404 PGRST205 Could not find the table
'graphql_public.spatial_ref_sys' in the schema cache` to every request (0 of 6
REST writes took effect), and the 5 pg_graphql writes (3 through SQL, 2
through `POST /rpc/graphql`) still took effect (5 of 5). Restoring the setting
brought REST back (`200 rows=1`). It closes the REST path for every table in
`public`, not for this table.

EA03c (pass), a trigger created by `postgres`: a plpgsql function that raises
`42501` when `current_user` is anon or authenticated, with a row-level BEFORE
INSERT OR UPDATE OR DELETE trigger and a BEFORE TRUNCATE trigger on the table,
both created without error. With them: 0 of 11 write requests took effect;
anon's TRUNCATE (in a rolled-back transaction) failed with the trigger's
error; the `postgres` role's own insert and delete worked. `postgres` then got
`ERR 42501: must be owner of relation spatial_ref_sys` for `drop trigger` and
`must be owner of table spatial_ref_sys` for `alter table ... disable trigger`
(by name and `disable trigger user`). `drop function ... cascade` on the
function it owns returned ok (`NOTICE: drop cascades to 2 other objects`), left
0 triggers on the table, and the 11 writes took effect again. The trigger
leaves the grant in place; it is removable by `postgres` through its function.

EA03d (pass): `drop extension postgis cascade` as `postgres` returned ok on a
table with 8500 rows; the table was gone, REST answered `404 42P01 relation
"public.spatial_ref_sys" does not exist`, and the pg_graphql field answered
`Unknown field "spatial_ref_sysCollection" on type Query`.

EA03e (pass), with PostGIS re-created in `public`, run as `supabase_admin`
(which the rig can do and a hosted customer cannot):

- `alter table ... enable row level security` with no policy: ok; 0 of 11
  writes took effect (the POST answered `401 42501 new row violates row-level
  security policy for table "spatial_ref_sys"`); anon's REST read answered `200
  rows=0`; and a PostGIS call by anon that reads the table failed:
  `st_transform(st_setsrid(st_makepoint(1,1),4326),990401)` went from `POINT(1
  1)` to `ERR XX000: Cannot find SRID (4326) in spatial_ref_sys`. RLS without a
  read policy therefore breaks anon's use of PostGIS reprojection.
- `revoke insert, update, delete, truncate ... from anon, authenticated`: ok, no
  notice; ACL entries become `anon=rxtm/supabase_admin` and
  `authenticated=rxtm/supabase_admin`; 0 of 11 writes took effect (REST
  `401 42501 permission denied for table spatial_ref_sys`; the GraphQL mutation
  fields disappear, `Unknown field "insertIntospatial_ref_sysCollection" on type
  Mutation`); anon's reads and the `st_transform` call still worked.
- `alter default privileges for role supabase_admin in schema public revoke all
  on tables from anon, authenticated, service_role`: ok;
  `pg_default_acl` for that role becomes `{postgres=arwdDxtm/supabase_admin}`;
  then as `postgres` drop and re-create in `public` gives
  `{supabase_admin=arwdDxtm/supabase_admin,postgres=arwdDxtm/supabase_admin,=r/supabase_admin}`
  (anon none, PUBLIC `r`) and anon's POST answered `401 42501`.

### EA04 - PostGIS in schema extensions by two routes

EA04a (pass), drop and re-create as `postgres`. Before: a user table
`ea04_places(id, name, geom geometry(Point,4326))` with 3 rows and a user row
with SRID 990402 in `spatial_ref_sys`. `drop extension postgis cascade`: ok,
`NOTICE: drop cascades to column geom of table ea04_places`; afterwards the
table has `id:integer, name:text`, still 3 rows, and the SRID row is gone with
its table. Re-created in `extensions`: owner `supabase_admin`, relacl
`{supabase_admin=arwdDxtm/supabase_admin,postgres=a*r*w*d*D*x*t*m*/supabase_admin,=r/supabase_admin}`
(anon none, PUBLIC `r`), `has_table_privilege` for anon, authenticated and
service_role `t/f/f/f/f`, 8500 rows; `pg_default_acl` for `supabase_admin` in
`extensions` is `{postgres=a*r*w*d*D*x*t*m*/supabase_admin}`. REST: `404 42P01`
on the default profile and `406 PGRST106 Invalid schema: extensions` with
`Accept-Profile: extensions`; 0 of 11 writes took effect (pg_graphql: the
mutation fields are absent; the collection field resolves for reads).

EA04b (pass), the support route as `supabase_admin`, with PostGIS first
re-created in `public` and the same fixtures:

- The docs' block, statement by statement inside `begin`: `update pg_extension
  set extrelocatable = true` ok, `alter extension postgis set schema extensions`
  ok, then `alter extension postgis update to "next"` failed with `ERR 22023:
  extension "postgis" has no update path from version "3.3.7" to version
  "next"`; after `rollback` the extension was still in `public`,
  `relocatable=false`, with the 3 rows, the geometry column and the SRID row
  intact. On this image the block as written does not complete. (The docs'
  recipe may target another PostGIS version; the hosted version is not
  measured.)
- The block without that step (`... set schema extensions; alter extension
  postgis update;` with `NOTICE: version "3.3.7" of extension "postgis" is
  already installed`, then `extrelocatable = false`, `commit`): ok. Afterwards:
  extension schema `extensions`, `relocatable=false`; the user table keeps its
  geometry column, 3 rows and the SRID row; `spatial_ref_sys` is in `extensions`
  with the ACL it had in `public`: anon `arwdDxtm`, grantor `supabase_admin`,
  `has_table_privilege` `t/t/t/t/t` for anon, authenticated and service_role.
  `extensions.postgis_version()` works; `extensions.postgis_full_version()`
  fails with `ERR 42883: function public.postgis_lib_version() does not exist`,
  so at least that plpgsql function still names the old schema.
- Exposure: anon has USAGE on schema `extensions`. PostgREST on the default
  exposure answered `406 PGRST106 Invalid schema: extensions` to the table, so
  0 of 6 REST writes took effect; pg_graphql took 5 of 5 (3 through SQL, 2
  through `POST /rpc/graphql`). This reproduces "anon writes `extensions.spatial_ref_sys`
  over GraphQL after PostGIS was moved to `extensions`", and it does so only
  on this route, not on EA04a's.

Correction, 2026-12-11 (the 2026-12-03 entry above stands as run): the "docs'
block" in the first bullet was not the docs' block. The docs source,
supabase/supabase `apps/docs/content/guides/database/extensions/postgis.mdx`
line 541 (blob 534c93f, commit 396358c, read 2026-12-11), says
`UPDATE TO "<POSTGIS_VERSION>next";`. The docs.erfi.io mirror renders it as
`UPDATE TO "next"` (mirror line 490), dropping the placeholder, and
`tests/ea04-recreate-relocate.ts` ran that literal (`alter extension postgis
update to "next"`). So the `22023` result tests a statement the docs do not
contain, and "the block as written does not complete" and "the docs' recipe may
target another PostGIS version" should read: not tested. Still valid as
measured: the block without that step (second bullet) and the exposure bullet,
for the state that modified block leaves. Not measured: the real block with the
placeholder filled in (presumably `UPDATE TO "3.3.7next"` on this image's
PostGIS 3.3.7; the docs source does not say what to fill in), whether it
completes, and whether the state it leaves differs from the second bullet (the
`postgis_full_version()` failure in particular). Re-test needed on the same
image before the support route is called measured. The module's pass verdict
covers the relocated state, not the block.

EA04c (pass): with `extensions` added to the exposed schemas (`alter role
authenticator set pgrst.db_schemas = 'public, graphql_public, extensions'` as
`supabase_admin`, the same role-setting mechanism as EA03b), 11 of 11 writes
took effect with `Accept-Profile` and `Content-Profile` set to `extensions`
(REST 201 and 200). This shows what an exposed `extensions` schema would add; a
project that exposes it for another reason is not measured.

EA04d (pass), `postgres` in the EA04b state: `revoke all on table
extensions.spatial_ref_sys from anon, authenticated, public` gives the same
warning and anon keeps INSERT. `revoke usage on schema extensions from anon,
authenticated` (`postgres` owns the schema) is ok and closes pg_graphql for the
table (0 of 11 writes; the fields become `Unknown field`), and while it is in
force anon gets `ERR 42501: permission denied for schema extensions` from
`select extensions.uuid_generate_v4()`, from a plpgsql function in `public`
that calls it and from a SQL function that calls it. An insert by anon into a
`public` table whose column default is `extensions.uuid_generate_v4()` still
worked (reading, not separated: the default's function is resolved when the
table is created, so no schema lookup happens at insert time). After
`grant usage on schema extensions to anon, authenticated` the 5 GraphQL writes
and all four calls worked again.

### EA05 - other extensions created in public

72 extensions in the image's `pg_available_extensions` (78) were not already
installed (the image has pg_graphql, pg_stat_statements, pgcrypto, plpgsql,
supabase_vault, uuid-ossp after the rig's setup); each was created as
`postgres` with `create extension "<name>" schema public cascade`: 64 were
created and 8 failed with `42501 permission denied to create extension`
(file_fdw, intagg, pageinspect, pg_freespacemap, pg_surgery, pg_visibility,
wal2json, xml2). After each, the extension and anything its CASCADE added were
dropped and the number of relations in `public` was back at baseline (no
cleanup problems). 20 of the 64 own at least one relation (67 distinct
relations, from 17 extensions once CASCADE-added ones are attributed to their
owner).

Tables with RLS off on which anon holds INSERT, UPDATE or DELETE: 9, from 5
extensions (the catalog reading of EA05; the Data API probe is EA05b):

| table | extension | owner | anon | reachable over |
|---|---|---|---|---|
| `public.spatial_ref_sys` | postgis (and the extensions that CASCADE it: pgrouting, postgis_raster, postgis_sfcgal, postgis_tiger_geocoder, postgis_topology) | supabase_admin | rawd | PostgREST and pg_graphql (EA02) |
| `public.us_gaz`, `public.us_lex`, `public.us_rules` | address_standardizer_data_us | supabase_admin | rawd | PostgREST (GET 200; POST of `{}` 201, rolled back) and pg_graphql (collection field resolves) |
| `public.part_config`, `public.part_config_sub` | pg_partman | postgres | rawd | PostgREST (GET 200; POST of `{}` 400 23502, i.e. authorised and refused by a NOT NULL) and pg_graphql (resolves) |
| `public.wrappers_fdw_stats` | wrappers | supabase_admin | rawd | PostgREST (GET 200; POST 400 23502) and pg_graphql (resolves) |
| `net._http_response`, `net.http_request_queue` | pg_net | supabase_admin | rawd | anon has USAGE on schema `net`; PostgREST `406 PGRST106 Invalid schema: net`; the pg_graphql collection fields named after the tables answered `Unknown field` (the field names tried may not be the names pg_graphql uses for tables in `net`) |

Other findings of the survey (anon column: select, insert, update, delete):

- 11 views in `public` carry anon `rawd`: hypopg (2), pg_buffercache,
  pg_stat_monitor, pg_partman's `table_privs`, pgtap (2), `geometry_columns`,
  `geography_columns`, `raster_columns` and `raster_overviews`. Whether a write
  through them is possible was not probed; PostGIS's own two are views over
  catalogs.
- pgsodium (5 relations), pg_repack (2), pgmq (`pgmq.meta`) and the 34 tables of
  postgis_tiger_geocoder in `tiger`: anon holds no privilege, or `r` only on
  some of the `tiger` tables, and has no USAGE on `tiger`, `repack` or `pgmq`.
- pg_cron: `cron.job` is `r---` and `cron.job_run_details` is `r--d`, both with
  RLS on and anon without USAGE on `cron`.
- pg_tle (`pgtle.feature_info`) and postgis_topology (`topology.layer`,
  `topology.topology`): anon `r---`, with USAGE on the schema.

EA05b ran PostgREST with `PGRST_DB_TX_END=rollback`, so its POSTs left no rows;
`us_gaz`, `us_lex` and `us_rules` accepted an empty object (201).

### EA06 - hosted project

Not run. The module self-skips without a throwaway project
(`PVLAB_REF`, `SUPABASE_ACCESS_TOKEN`, `SUPABASE_ANON_KEY`) and an explicit
opt-in (`PVLAB_EXTENSION_ACL_HOSTED=1`); in this run it was skipped by the
capability gate (`missing capability: pat, anon-key`). `lib/hosted-skip.test.ts`
covers each skip reason. What it would answer that the local rig cannot: the
role the Management API's SQL endpoint runs as, the default privileges of
`supabase_admin` on a project that took the Data API default, the hosted
PostGIS version, and the same write requests through the project's gateway.

### EA07 - what the advisor's lint SQL says

EA07a (info): the local copy of splinter.sql (sha256
b6f5941265cf21093f807f3707bc48ae651a49e9b50d6b0ed9a4165f7292841c, 73,774 bytes)
run as `supabase_admin` with `pgrst.db_schemas` set to `public, graphql_public`,
with a postgres-owned RLS-off table `ea07_control` in `public` as the positive
control:

| state | lints returned | naming PostGIS's objects |
|---|---|---|
| PostGIS in `public` | 9 | `rls_disabled_in_public` (`public.spatial_ref_sys`, ERROR), `extension_in_public` (WARN), `anon_security_definer_function_executable` and `authenticated_security_definer_function_executable` (WARN, each for the three overloads of `public.st_estimatedextent`); the control is named by `rls_disabled_in_public` |
| dropped and re-created in `extensions` | 1 (the control) | none |
| relocated to `extensions` (anon keeps INSERT, UPDATE, DELETE) | 1 (the control) | none |

So on this lint SQL the extension-owned table in `public` is named like any
other, and the table that is writable by anon in `extensions` after the
support route is not named at all. Reading the lint (source-read, not a
measurement): 0013 `rls_disabled_in_public` requires the table's schema to be
in `pgrst.db_schemas` and excludes a list of schemas by name that includes
`extensions`, `net`, `pgsodium`, `tiger`, `topology` and `vault`. Whether the
hosted advisor runs this version, with this setting, is not measured.

## Correction to S22d

security-lockdown S22d (2026-09) records "the security advisor does not lint
extension-owned objects", measured with a pg_tle-installed extension whose
objects were in schema `hdr`. EA07a shows two lints that do name extension-owned
objects (0013 for a table, the security-definer lints for functions) when the
object is in `public`. What S22d's `hdr` objects share with the unlinted
`extensions`-schema table here is the schema (outside `public`), not the
extension membership; S22d's plain-SQL controls were in `public` and did not
isolate that, and its RUNLOG does not record the project's exposed-schema list,
so this is a likely reading, not a separated one. Other lints in splinter do
exclude extension-owned functions with a `pg_depend` test (source-read). The
S22d line would be more exact as "did not name the objects of a pg_tle
extension in a schema other than `public`"; the S22d RUNLOG entry itself was not
edited by this experiment.

## What changed during development (2026-12-03, unpublished smoke runs)

- EA02 and EA03's first PATCH and DELETE targeted the row the POST had just
  created. Under a refusing trigger or RLS the POST created nothing, so the
  PATCH and DELETE matched 0 rows and counted as "took effect" at HTTP 200 (a
  `200 affectedCount=0` GraphQL cell was counted too). Both were fixed: PATCH
  and DELETE now target rows seeded as `supabase_admin`, and `wrote()` reads
  `affectedCount=0` and `rows=0` as no write. The artifact above is from the
  fixed modules.
- EA04d first asserted that `revoke usage on schema extensions` would break a
  column default calling `extensions.uuid_generate_v4()`. It does not; the
  breakage is in SQL and plpgsql functions and direct calls that name the
  function (EA04d). The assertion was changed to the measured behaviour.
- The doc-cited trigger remedy (a trigger cannot be dropped by `postgres`)
  was checked for the one thing it implies: DROP FUNCTION ... CASCADE by the
  function's owner removes the trigger (EA03c).

## What to do about it

| Practice | Rests on |
|---|---|
| Create PostGIS with `create extension postgis schema extensions`, never in `public`: the table then has no anon write grant and the Data API cannot write it | EA01b (public: anon `arwdDxtm`), EA04a (extensions: anon none, 0 of 11 writes) |
| If PostGIS is in `public` and the `postgres` role is all you have, `revoke` does nothing and RLS and policies are refused; plan for drop and re-create, which removes the geometry columns of your tables and any rows you added to `spatial_ref_sys`: back up first, re-add the columns after | EA03a, EA04a (`NOTICE: drop cascades to column geom`, user SRID row gone) |
| After asking the platform to relocate PostGIS (support route), check the ACL in the new schema: the grant moves with the table, so anon can still write it over pg_graphql, and the advisor does not name it | EA04b, EA07a (local lint SQL) |
| To close the write grant the platform's role must act: revoke INSERT, UPDATE, DELETE and TRUNCATE from anon and authenticated (reads and PostGIS calls keep working), or alter its default privileges so a re-created extension gets none. Enabling RLS with no policy also blocks anon's PostGIS reprojection | EA03e |
| Detect a write: read `has_table_privilege('anon', '<schema>.spatial_ref_sys', 'insert')`, and the table's `n_tup_ins`, `n_tup_upd` and `n_tup_del` (read them at least 15 s after the traffic; at 3 s they undercounted) | EA01b, EA02c |
| If you cannot get the platform to act, a trigger that raises for anon and authenticated closes both paths for the table while the grant stays; you can remove it by dropping its function with CASCADE. A design choice, not a fix of the grant | EA03c |
| Revoking USAGE on schema `extensions` from anon and authenticated closes pg_graphql for tables there, and breaks anon's direct calls and SQL or plpgsql functions that name `extensions.*` functions. A design choice with wide side effects; test your own functions first | EA04d |
| Narrowing PostgREST's exposed schemas does not close pg_graphql, and in `public` it removes every table from REST; do not use it as a fix for one table | EA03b |
| The Data API opt-in (`alter default privileges for role postgres ... revoke`) does not change tables an extension creates in `public`: audit them after enabling extensions | EA01d, EA05 |
| For other extensions in `public`: 7 tables from 4 extensions (address_standardizer_data_us, pg_partman, postgis, wrappers) are anon-writable on this image and reachable over REST and pg_graphql. The two pg_partman tables are owned by `postgres`, so a revoke or RLS by the project owner should work there (inferred from EA01c's control, not run on those tables) | EA05, EA05b, EA01c |

## Not run or not measured

- A hosted project (EA06): the hosted role behind the SQL endpoint, hosted
  default privileges for `supabase_admin`, the hosted PostGIS and splinter
  versions, the gateway in front of PostgREST and pg_graphql, and whether a
  hosted PostgREST reads `pgrst.db_schemas` from the authenticator role.
- The platform's real support procedure for relocating PostGIS and the
  dashboard's disable and enable flow; EA04 runs the docs' block and a
  DROP and CREATE as stand-ins.
- Dump and restore of an extension-owned table's ACL (does `pg_dump` carry the
  anon grant into the restored schema).
- Another image, another Postgres major or another PostGIS version (only
  17.11.0.018 with PostGIS 3.3.7; PG 15 was not run).
- Relations an extension creates later (at first use, from a worker, or on
  update); extension versions other than the image default.
- pg_graphql introspection (`__schema`, `__type`) answered `Unknown field` on
  pg_graphql 1.6.2 through `graphql.resolve`; not investigated, so existence
  of a field was probed by querying it.
- The GraphQL names of tables in schema `net`; `revoke usage on schema public
  from PUBLIC`; the advisor's result on a hosted project.
- Repeat runs: the artifact is one full run (n = 1).
