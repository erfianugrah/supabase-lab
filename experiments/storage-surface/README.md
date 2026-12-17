# storage-surface

Storage platform behaviours, measured on throwaway projects in the org
`PVLAB_ORG_PRO` names (Pro-plan lab org for SS01-SS12, Team-plan lab org for
SS13-SS21; ap-southeast-1) and, for SS03 to SS06, also on the local self-hosted stack:
the direct-SQL delete guard and what a SQL delete leaves behind, cursor versus
offset listing, the S3 endpoint's handling of special-character object keys,
and the S3 / TUS contract on large and client-side encrypted objects, managed
against self-hosted.

Self-provisioning: each module creates a project named
`ss-<tag>-<epoch>` through the Management API and deletes it in
`finally` (SS10 and SS20b `PHASE=start` keep theirs, see below). No OpenTofu state. Sources for the claims under test are public
(https://supabase.com/blog/supabase-storage-performance-security-reliability-updates,
https://supabase.com/docs/guides/storage/management/delete-objects,
https://supabase.com/docs/guides/storage/s3/authentication).

## Modules

| id | question |
|---|---|
| SS01a | `storage.prefixes` present? Which delete triggers exist, at what level? Storage server version, migration count |
| SS01b | `DELETE` on `storage.objects` / `storage.buckets` as `postgres`: refused without `storage.allow_delete_query = 'true'`? Which spellings of the setting count; Management API versus a pooler session; `TRUNCATE` |
| SS01c | With the guard off: does the backing file survive a SQL delete (orphan)? Probe: re-insert the deleted row with its original `version`; controls: API delete, and a re-insert with a different `version` |
| SS01d | List v1 (`limit`/`offset`) versus v2 (cursor) at depth, 100 per page, on 5,000, 25,000 and 100,000 rows; whole-prefix walks; DB-side time of `storage.search` versus `storage.search_v2` |
| SS02a-d | S3 key matrix (40 keys x PUT, HEAD, GET, ListObjectsV2, presigned GET, CopyObject, multipart, DELETE) with AWS SDK v3, on both hosts and on both Bun and Node |
| SS02e | The same keys through REST and supabase-js |
| SS02f | Stored names equal the requested keys |
| SS02g | PUT/GET/HEAD latency baseline |
| SS02h | Wire control: request line the SDK sends and the path its signature covers |
| SS03a-l | S3 contract on a 2 GiB object: multipart ETags and resume across processes, range reads on every read path and host, conditional reads and writes, checksums, CORS, error bodies, gzip-encoded and large objects through the CDN, SSE headers (one module, one target per run) |
| SS04a-d | TUS resumable upload of the same object: chunk sizes, resume after SIGKILL from the stored URL (and on the other host), S3 read of the result, upload URL lifetime, `x-upsert` |
| SS05a-d | A client-side AES-256-GCM object: chunk-aligned range reads decrypt, what `storage.objects` records, image render and content-type sniffing, an RLS policy on REST and on S3 with a user JWT |
| SS06 | SS03-SS05 rows diffed across targets: managed, self-hosted `file` and `s3` (MinIO) backends, and self-hosted with the storage image at the managed version |
| SS07a-b | Read only: the region catalogue for a Pro org; key-management operations in the published Management API OpenAPI document |
| SS08a-e | CDN cache state per read path on a public and a private bucket: supabase-js `download()`, public URL, `/object/authenticated`, signed URLs reused and fresh, a second user, a long `cacheControl`; a plain and a client-gzipped JSON object's bytes on the wire with and without `Accept-Encoding` |
| SS09a-d | What the CDN keeps serving: a signed URL read until `HIT` (at most 12 reads) and read again after its token expired, an object deleted behind a cached unexpired signed URL, an upsert in place on the public URL and a reused signed URL (seconds until the new bytes), and the `Cache-Control` each path returns for `cacheControl` 3600 and 31536000 |
| SS10u, SS10c | A known download load for reading the usage meter: two kept projects, the client sending `Accept-Encoding: gzip` to one and none to the other, each with N uncached reads (a new signed URL per read) and N reads of one public URL of the SS08 JSON object; wire bytes, `cf-cache-status` and `Content-Encoding` per arm. The metered values are read outside the lab |
| SS11a | How long an overwritten object stays stale on `/object/authenticated` (ranged, S3 overwrite), on another range of it, on the `download()` path of a private bucket, and through a new signed URL per read; whether `DELETE /storage/v1/cdn/<bucket>/<key>` (purge) shortens it; a public-URL control in the same window |
| SS11b-d | UploadPart concurrency 1, 4, 8, 16 on 256 MiB; a 2304 MiB object through S3 multipart (concurrency 8) and through TUS: completes, SHA-256 of a full GET, the size recorded |
| SS11e | Two clients on one TUS upload URL: overlapping PATCHes at offset 0, a HEAD and PATCH during another client's PATCH, two tus-js-client processes resuming one URL |
| SS12 | Self-hosted only: backend bytes after each delete path (REST, S3, upsert, S3 overwrite, SQL delete, aborted multipart, terminated TUS, bucket empty and delete) on the file and MinIO backends |
| SS13 | Object versioning (public alpha, Launch Week 16), Team-plan lab org: `capabilities.object_versioning`, the DISABLED / ENABLED / SUSPENDED status machine through REST and supabase-js, whether `PATCH /config/storage` has a versioning key |
| SS14 | Versioning: upload and delete per bucket status (the docs table), the "one unversioned version per path" example, reads through a delete marker |
| SS15 | Versioning: read by `versionId` (download, info, signed URL, authenticated route), restore with `move`, `copy` of a version, delete by `versionId`, stale and foreign ids |
| SS16 | Versioning x RLS: five policy variants x two users x list / read / restore / copy / remove (plain, by id, marker); effect read from a separate service-role `listV2` listing before and after, not from the call's response |
| SS17 | Versioning on a public bucket: anonymous reads of noncurrent versions by id, a deleted object still readable by id, CDN after delete by id and after a marker |
| SS18 | Versioning: `deleteBucket` with only versions and a marker, `emptyBucket` time to zero in REST, SQL and S3 views (small and 1,200 rows), recreate the name, SQL deletes of versions (detached run; two drains each wait up to 70 min, not run yet) |
| SS20 | Lifecycle policy validation: rule limits, filter, id length, replace semantics, `NoSuchLifecycleConfiguration`, policy on DISABLED / SUSPENDED / missing buckets |
| SS20b | Lifecycle expiry, two phases on one kept project: `make ss20b PHASE=start`, optional `PHASE=poll`, `PHASE=check` about 72 h later (deletes the project) |
| SS21 | S3 protocol on a versioned bucket: PutObject / DeleteObject / VersionId reads / ListObjectVersions / CopyObject / multipart / DeleteObjects / `aws s3 sync --delete` and their REST-visible effect |

Status of SS13 to SS21 (RUNLOG "2026-12-17", artifacts in `out/2026-12-16/`):
SS13, SS14, SS15, SS20 (validation half) and SS21 match the docs; SS16 differs
at one cell (a delete policy without a select policy deletes nothing, as the
storage-js docstring says and the delete-objects page does not); SS17 measured
(anonymous reads of noncurrent versions by id succeed on a public bucket).
SS18 and SS20b (the slow arms) are run separately; SS19 (billing) has no module
here. Each arm names its Storage server version in `storage_version`
(`storage_server` in SS20b; `1.109.3` and `1.112.1` both appear).

## Run

```bash
export PVLAB_ORG_PRO=<slug of a Pro org>
sx SUPABASE_ACCESS_TOKEN -- make probe            # SS01 + SS02 (about 6 min)
sx SUPABASE_ACCESS_TOKEN -- make probe MODS=SS02
sx SUPABASE_ACCESS_TOKEN -- make probe MODS=SS03  # SS03-SS05 rows on a managed project (about 45 min; about 6 GB up and 40 GB down)
sx SUPABASE_ACCESS_TOKEN -- make probe MODS=SS03 ROWS=SS03d,SS03k  # only those rows (setup and the uploads they read still run)
make -C ../self-hosted-defaults clean stack up LAYERS="storage-volume storage-limit"              # sh-file (v1.74.0)
make -C ../self-hosted-defaults clean stack up LAYERS="storage-volume storage-limit storage-image" STORAGE_IMAGE_TAG=v1.80.2   # sh-file at 1.80.2
make probe-sh                                      # the same rows on the self-hosted stack
make -C ../self-hosted-defaults clean stack up LAYERS="s3 minio-hostdir storage-limit"            # sh-s3 (MinIO)
make -C ../self-hosted-defaults clean stack up LAYERS="s3 minio-hostdir storage-limit storage-image" STORAGE_IMAGE_TAG=v1.80.2
# storage-limit raises the hard-coded FILE_SIZE_LIMIT for the 64 MiB and 2 GiB fixtures;
# minio-hostdir keeps MinIO off the small Docker VM volume (RUNLOG, "Self-hosted rig findings")
make ss06 RUNS=out/<date>/run-a.json,out/<date>/run-b.json,...            # SS06 diff
sx SUPABASE_ACCESS_TOKEN -- make probe MODS=SS07  # read only
sx SUPABASE_ACCESS_TOKEN -- make probe MODS=SS08  # read paths and compression (about 2 min, a few MB of egress)
sx SUPABASE_ACCESS_TOKEN -- make probe MODS=SS09  # expiry, delete, upsert staleness, Cache-Control (about 7 min; estimated under 1 MB of egress from the read count)
sx SUPABASE_ACCESS_TOKEN -- make probe MODS=SS10  # egress-meter load, N=600: about 1 min, about 1.1 GB on the wire; KEEPS two projects
sx SUPABASE_ACCESS_TOKEN -- make ss10-teardown REFS=<gz_ref>,<plain_ref>  # delete them after the usage read
sx SUPABASE_ACCESS_TOKEN -- make probe MODS=SS11  # overwrite staleness, purge, past-2 GiB objects, parallel parts, TUS race (about 30 min; about 5.8 GiB up, 4.5 GiB down)
make probe-sh SHMODS=SS12                          # on any self-hosted variant above: does a delete free backend space (about 5 min)
sx SUPABASE_ACCESS_TOKEN -- env PVLAB_ORG_PRO=<Team lab org slug> make probe MODS=SS13   # one module id per entry, comma-separated (MODS=SS13,SS14,SS15); SS13-SS18, SS20, SS21: one throwaway Team-org project per module, name prefix `ss-lw16-`, project lifecycle also logged to evidence/ss-lw16-projects.log
sx SUPABASE_ACCESS_TOKEN -- env PVLAB_ORG_PRO=<slug> make ss20b PHASE=start   # SS20b phase 1; PHASE=check about 72 h later
# two probes started in the same second share one evidence/<TS> dir (artifacts stay apart by their millisecond stamp); pass TS=<unique> for separate dirs (make probe MODS=SS20 TS=20261217-ss20)
make clean-fixtures                                # the 2 GiB, 256 MiB and 64 MiB fixtures, and SS11's 2304 MiB and two 64 MiB
make sweep                                         # needs SUPABASE_ACCESS_TOKEN: lists leftovers
make publish-evidence RUN=evidence/<ts>/run-<stamp>.json
```

SS03 picks its target from the run context: with `PVLAB_ENDPOINT_STACK_DIR`
and `PVLAB_ENDPOINT_GW` set (what `make probe-sh` does) it runs against the
self-hosted rig of `experiments/self-hosted-defaults`; otherwise it creates a
project. The canary scripts (`canary/upload.ts`, `canary/battery.ts`) are
given the target on stdin and run under Node, so raw responses are read
without fetch's decompression. Fixtures are generated from fixed seeds into
the gitignored `evidence/fixtures/`.

The harness runs from source here: the AWS SDK v3 is a dependency of this
experiment only (`canary/package.json`), spawned as a child process, so the
compiled registry and the root typecheck do not need it installed.

## Not covered

- Dashboard-generated S3 access keys have no API, so every S3 call uses the
  session-token form of S3 authentication (access key id = project ref, secret
  = anon key, session token = JWT). Same SigV4 code path by reasoning, not
  measured.
- The 30 s `DB_STATEMENT_TIMEOUT` and the vector `PutVector` body limit from the
  same blog post.
- Listings were measured with rows inserted by SQL (no backing objects), from
  one laptop vantage.

Results and caveats: RUNLOG.md.
