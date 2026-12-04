# collation-drift

What happens to text indexes when the C library or ICU under a Postgres data
directory changes: an image bump, a restore or a physical replica on a newer
image, a different CPU architecture. The motivating questions, from support
patterns (no customer or incident is named here):

- index corruption seen after a platform library change;
- replicas on a newer image than their primary that report a collation
  version mismatch the primary does not;
- the claim that such a mismatch can be metadata only, because Postgres
  reports the bundled glibc version while the system one does the sorting;
- the advice that `ALTER DATABASE ... REFRESH COLLATION VERSION` needs no
  reindex.

Local Docker only. No managed project, no PAT, no OpenTofu state.

Method: the A image runs initdb and creates two databases from template0, one
libc (`en_US.utf8`) and one ICU (`en-US`), each with a text fixture and
btree and unique indexes. It is stopped with a fast shutdown, and the B image
starts on the SAME data directory (binaries and the C library replaced, data
kept). Every claim is read two ways: through the index (sequential scans and
sorts disabled, the plan recorded) and by a sequential scan and sort, which
call the comparison directly and do not read the index. A measured `fail` is
recorded, not retried; the whole battery was run three times so that any
variation from container start or autovacuum timing would show (none did, see
RUNLOG.md).

The images, chosen because the library versions are measured, not assumed
(RUNLOG has the search that found which pairs differ):

| arm id | A image | B image | what differs (measured) |
|---|---|---|---|
| `deb11-deb12` | postgres:17-bullseye | postgres:17-bookworm | glibc 2.31 to 2.36 (same sort order on the probes); ICU 67 to 72 (sort differs) |
| `deb12-deb13` | postgres:17-bookworm | postgres:17-trixie | glibc 2.36 to 2.41 (same); ICU 72 to 76 (differs) |
| `ubu1804-deb12` | Ubuntu 18.04 + PGDG 15.3 (built from `lib/bionic-pg15.Dockerfile`) | postgres:15-bookworm | glibc 2.27 to 2.36 (the 2.28 boundary: differs); ICU 60 to 72 (differs) |
| `sb176-sb1711` | supabase/postgres 17.6.1.141 | supabase/postgres 17.11.0.004 | nothing (glibc 2.40 and ICU 75.1 on both; ICU collation version 153.121) |
| `sb1711-sb1711b` | supabase/postgres 17.11.0.004 | supabase/postgres 17.11.0.018 | nothing |

## Modules

| id | claim measured |
|---|---|
| CD01 | mismatch mechanics: recorded against computed version (database and explicit collation), the exact WARNING text on connect and on first use of an explicit collation, warnings per statement, server-log lines by backend type, sort fingerprints on A and B, the libc and locale files the running backend has mapped |
| CD02 | consequences: ORDER BY through the index against a sort, point lookups through the index, a unique index admitting duplicates, `bt_index_check` / `bt_index_parent_check` with `heapallindexed`, before and after REINDEX, REINDEX of a unique index that holds duplicates |
| CD03 | what `ALTER DATABASE ... REFRESH COLLATION VERSION` (and `ALTER COLLATION ... REFRESH VERSION`) changes, with file nodes and the CD02 consequences read before and after |
| CD04 | whether a version change can be metadata only: per arm, version differs and sort identical on the probes; a constructed case (datcollversion overwritten on one image); which libc and locale data the supabase image's backend maps |
| CD05 | linux/amd64 against linux/arm64 for one image: versions, sort fingerprints, and an arm64 data directory started by an amd64 server |
| CD06 | a physical replica on a newer image than its primary: warning on the standby only, maintenance on the old primary does not help, moving the primary to the new image and repairing there does |

## Run

```
make probe                              # every module (16-18 minutes per run on the vantage in RUNLOG), writes evidence/<ts>/
make probe ONLY=CD01,CD02 CD_ARMS=deb11-deb12
make facts                              # measurements of the newest run as markdown
make publish-evidence RUN=evidence/<ts>/run-<stamp>.json
make clean                              # remove containers and the network a killed run left, and .env
make clean-images                       # remove the built Ubuntu 18.04 image
```

CD01, CD02 and CD04 run every arm in `CD_ARMS` (comma list, default all five);
CD03 runs `deb11-deb12`, `deb12-deb13` and `ubu1804-deb12`; CD05 uses its own two
images and CD06 only `deb12-deb13`, so `CD_ARMS` does not affect them.
`CD_ROWS` (default 1500) sets the rows per prefix group of the CD01-CD04
fixture; every count in RUNLOG assumes 1500. `make all` runs `make probe`, then `make publish-evidence` on the newest run.

Needs Docker with 8 GB for the VM (the size the RUNLOG runs used) and about 6 GB of images (the seven
digests pinned in `lib/rig.ts`, the two `postgres:17-bookworm` platform
manifests pinned in `tests/cd05-architecture.ts`, and the built Ubuntu 18.04
image); a missing image is pulled or built on first use. The amd64 images run
under emulation on an arm64 host.
`make probe` writes a random password to `.env` (gitignored). Containers
listen on 127.0.0.1:55446 (CD_PORT) and the standby on the next port, one
set at a time, with `--memory 1g`. Every module removes its containers, the
data volume and the network before returning.

## Results

See RUNLOG.md.
