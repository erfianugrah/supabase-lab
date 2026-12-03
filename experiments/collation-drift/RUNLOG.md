# collation-drift - RUNLOG

Local only: throwaway containers on one Docker Desktop VM, no managed project,
no PAT, no tofu state, no cloud spend. README.md has the questions and the
method; this file is the per-run record. Measured values are separated from
what public documents say; anything not run is labelled "not measured".
Version strings below come from tool output in the run session (`docker info`,
`select version()`, `pg_collation_actual_version`, the cited pages), not from
recall.

## Prior-art ledger (searching-prior-art sweep, 2026-12-03, before any arm was designed)

| store | hits | what it settles |
|---|---|---|
| supabase-lab AGENTS.md and RUNLOGs (`rg -n -i 'collat\|glibc\|datcollversion\|icu\|libc'`) | pg-minor-17-11 PG00, PG04, PG05; self-hosted-defaults SD11b; cli-surface CL23; redundant-writes RW01 | pg-minor-17-11 PG00: the default `postgres` database is ICU on the 17 images and libc (`en_US.UTF-8`) on the 15 images; PG04/PG05 are about ltree comparison and index advice across a minor, not about a changed C library, and are cited, not redone. self-hosted-defaults SD11b: the self-hosted PG 15 to 17 upgrade script's log shows `NOTICE:  changing version from 2.39 to 2.40` (collation) on `postgres`, `template1` and `_supabase` with no reindex step, and its "Not measured" list says index validity after that refresh (2.39 to 2.40) was not checked: CD03 measures the refresh-without-reindex question on arms where the sort order does differ. cli-surface CL23 (static read): the native stack's database artifact ships its own glibc 2.40 and loader, and Debian 11 / 12 glibc are 2.31 / 2.36; no collation measurement. redundant-writes RW01: musl against glibc timing, unrelated. No earlier module measured a collation version mismatch, an index consequence of one, or REFRESH COLLATION VERSION. |
| lexicanum (`rg -l -i 'collat\|glibc\|datcollversion\|\bicu\b'` over src/content/docs, 7 files) | supabase-postgres-major-upgrade-e2e, self-host-matrix, supabase-cli-schema-diff, postgres-redundant-writes, three unrelated | the upgrade guide repeats the ltree ICU/libc findings of pg-minor-17-11; self-host-matrix only sets `--lc-collate=C` for another service's initdb. No published page on collation version drift. |
| session history (erfi-toolkit `search_ledger`, `search_messages`, `semantic_search`) | `search_ledger` 0; `search_messages` 'datcollversion' hit this session and earlier sessions | The earlier material is not public and is not quoted here. It only shaped the questions (a replica reporting a mismatch, a mismatch triaged as cosmetic). Everything below was measured in this lab. |
| board | work-supabase-lab#361 (this card); work-pg-analyser#52 (a finding that reads datcollversion against the computed version, the consumer of these results) | no earlier lab result on the board |
| vendor docs (read 2026-12-03) | PostgreSQL wiki "Locale data changes" https://wiki.postgresql.org/wiki/Locale_data_changes; PostgreSQL 17 docs for ALTER COLLATION https://www.postgresql.org/docs/17/sql-altercollation.html and ALTER DATABASE https://www.postgresql.org/docs/17/sql-alterdatabase.html; glibc 2.28 release page https://sourceware.org/glibc/wiki/Release/2.28 | Wiki: glibc 2.28 (2018-08-01) is a major locale data update; "Using streaming replication to a standby instance" and restoring a binary backup on a system with different locale data are affected situations; `( echo "1-1"; echo "11" ) | LC_COLLATE=en_US.UTF-8 sort` sorts differently across versions. ALTER COLLATION Notes: after rebuilding the dependent objects (for example with REINDEX) the version can be refreshed; REFRESH "will update the system catalog to record the current collation version and will make the warning go away. Note that this does not actually check whether all affected objects have been rebuilt correctly." ALTER DATABASE: "REFRESH COLLATION VERSION: Update the database collation version." |
| vendor code and issues | not searched | `gh search` was not run; the PostgreSQL source was not read for the warning conditions, so "warned at connect and on first use" below is measured behaviour only |
| Notion, Slack, what a customer was told | not searched | this is a lab run with no customer question attached; nothing from those stores is used |

Gaps the sweep left, which the arms below were designed for: which glibc and
ICU releases actually change the sort order of a given set of strings (the wiki
names 2.28; nothing in the lab says which later releases differ), what
the connect-time warning looks like on the images the lab already uses, what an
index does after a change, and whether the refresh command touches anything
but the recorded version.

## 2026-12-03 - CD01 to CD06, three full runs (n = 3)

Vantage: Docker Desktop on an Apple-silicon Mac (`docker info`: server 29.10.1,
kernel 7.0.14-linuxkit, 10 CPUs, 8.2 GB for the VM), linux/arm64 images unless
a row says amd64. One server at a time on loopback port 55446, `--memory 1g`.
The artifact's `labCommit` is the repo HEAD underneath the run (this experiment
was uncommitted) and its `region` field is the harness default; neither says
anything about the run.

Artifacts (redacted copies of the raw runs, each with a `.facts.md` beside it):

- run A `out/2026-12-03/run-2026-12-03T06-39-46-298Z.json`
- run B `out/2026-12-03/run-2026-12-03T06-57-56-149Z.json`
- run C `out/2026-12-03/run-2026-12-03T07-14-30-962Z.json`

Each holds 27 results (CD01, CD02 and CD04 x 5 arms, CD04 also synthetic and 3
library listings, CD03 x 3 arms, CD05 x 4, CD06 x 1): 22 pass, 5 info (the three
CD04 library listings and the two CD05 fresh-cluster listings), 0 fail, 0 skip.
Of the 1,283 measurement cells in the 27 results, none differs in value between
the three runs (this includes the server-log line counts and the replay
positions in CD06). A pass means the measured behaviour matched the pass band
written in the module header; it does not mean the platform behaved well.

Images (the digest is the identity; tags move):

| id in `lib/rig.ts` | image | digest (first 12 of sha256) | created | server | glibc / ICU as read from the running backend (CD01) |
|---|---|---|---|---|---|
| deb11-17 | `postgres:17-bullseye` | 724a6dfcc90f | 2025-06-06 | 17.5 | glibc 2.31, ICU 67.1 (collation version 153.14) |
| deb12-17 | `postgres:17-bookworm` | 1eff563f6c86 | 2026-11-24 | 17.12 | glibc 2.36, ICU 72.1 (153.120) |
| deb13-17 | `postgres:17-trixie` | 97fb53376be3 | 2026-11-24 | 17.12 | glibc 2.41, ICU 76.1 (153.128) |
| deb12-15 | `postgres:15-bookworm` | 0cb925629e7e | 2026-11-24 | 15.20 | glibc 2.36, ICU 72.1 (153.120) |
| ubu1804-15 | `lab361-pg15-bionic:1`, built from `lib/bionic-pg15.Dockerfile` (Ubuntu 18.04 at base digest 152dc042452c, PGDG archive `15.3-1.pgdg18.04+1`) | built locally | 2026-12-03 | 15.3 | glibc 2.27, ICU 60.2 (153.80) |
| sb-17.6.1.141 | `public.ecr.aws/supabase/postgres` 17.6.1.141 | ba10e934f0a5 | 2026-06-30 | 17.6 | glibc 2.40, ICU 75.1 (153.121) |
| sb-17.11.0.004 | same repository, 17.11.0.004 | b15d862126dd | 2026-10-17 | 17.11 | glibc 2.40, ICU 75.1 (153.121) |
| sb-17.11.0.018 | same repository, 17.11.0.018 | 7c31363a3f74 | 2026-11-03 | 17.11 | glibc 2.40, ICU 75.1 (153.121) |

`postgres:17-bullseye` resolved to a 17.5 build created 2025-06-06 on
2026-12-03, so the Debian 11 to 12 arm also changes the Postgres minor (17.5 to
17.12); so does the Ubuntu arm (15.3 to 15.20). The
Debian 12 to 13 arm (17.12 to 17.12) and every supabase arm hold the minor
constant. The supabase tags above are local copies of the registry images; they
are not the digests pg-minor-17-11 pinned (that experiment used Docker Hub).

### How the arms were chosen (the library search)

The card named glibc 2.28 and "later changes" and asked for a pair whose sort
order actually differs. That was searched, with `sort` on the host images
before any module existed (shell, not committed) and then re-measured in
Postgres by CD01:

- glibc 2.31, 2.36 and 2.41 (Debian 11, 12, 13, `en_US.UTF-8`) gave the same
  order for the 9,463-string corpus and for all 259,934 code points from U+00A0
  to U+3FFFF taken one at a time (CD01 `libc_corpus_sort_same_as_a` and
  `libc_codepoint_sort_same_as_a` are `yes` on deb11-deb12 and deb12-deb13).
  No Debian-image glibc pair with a different order exists among these
  three.
- The 2.28 boundary needs a glibc older than 2.28 under a Postgres that has
  the database-level version record (the databases here are PG 15 and 17). The
  PostgreSQL wiki's distribution list (read 2026-12-03) puts Debian 8 and 9 and
  Ubuntu up to 18.04 on the old locale data and Debian 10 on the new.
  `docker manifest inspect postgres:13-stretch` and `postgres:12-stretch` found
  no such image on 2026-12-03 (whether PG 11 on Debian 9 records a glibc
  version was not checked). Ubuntu 18.04 (glibc 2.27) with PGDG's archived PG
  15.3 is the arm that crosses it (`ubu1804-deb12`). CD01 on that arm: the
  corpus sort and the code point sort differ from the A side (`no`, `no`).
- ICU differs in every Debian pair, by version string and by order (CD01
  `icu_codepoint_sort_same_as_a` is `no` on the three Debian-library arms).
  Which characters move was found by sorting every code point on each image and
  listing those whose position against "a" changed; the fixture's candidate
  prefixes are U+20A7, U+20A8, U+20C0, U+2E53 and U+1CC00 (lib/drift.ts). Each
  arm then observes which ones changed side instead of trusting the list: ICU 67
  to 72 and 60 to 72 flip U+20C0 and U+2E53; ICU 72 to 76 flips U+20A7, U+20A8
  and U+1CC00 (CD01 `icu_groups_that_changed_side`).
- The three supabase/postgres builds are all glibc 2.40 and ICU 75.1 with
  collation version 153.121, so no pair of them drifts (CD01, CD04). They are
  null arms. A supabase image pair with a real library change was not available
  locally and was not pulled (see "Not measured").

The collation version strings are not ordered by library version:
ICU 60.2 reads 153.80, 67.1 reads 153.14, 72.1 reads 153.120, 75.1 reads
153.121 and 76.1 reads 153.128 (CD01 cells `*_recorded_on_a`, `*_actual_on_b`
and `*_mapped_icu`).

### CD01 - mismatch mechanics (pass, 5 of 5 arms, 3 of 3 runs)

The warning a new connection receives on the B image, verbatim from the
artifact (`deb11-deb12`, libc database; the DETAIL numbers are the recorded
and the computed version, the HINT names the database):

    WARNING:  database "cd_libc" has a collation version mismatch
    DETAIL:  The database was created using collation version 2.31, but the operating system provides version 2.36.
    HINT:  Rebuild all objects in this database that use the default collation and run ALTER DATABASE cd_libc REFRESH COLLATION VERSION, or build PostgreSQL with the right library version.

The ICU database gives the same text with `153.14` and `153.120`. The explicit
collation (`en_US.utf8` or `und-x-icu` in `pg_catalog`, used by the second index)
raises its own warning, once per session, on the first comparison that uses it:

    WARNING:  collation "en_US.utf8" has version mismatch
    DETAIL:  The collation in the database was created using version 2.31, but the operating system provides version 2.36.
    HINT:  Rebuild all objects affected by this collation and run ALTER COLLATION pg_catalog."en_US.utf8" REFRESH VERSION, or build PostgreSQL with the right library version.

Measured, per arm and database (the cell names are in the artifact):

| what | result |
|---|---|
| recorded (`datcollversion`) against computed (`pg_database_collation_actual_version`) on B, libc database | deb11-deb12 2.31 / 2.36; deb12-deb13 2.36 / 2.41; ubu1804-deb12 2.27 / 2.36; both supabase arms 2.40 / 2.40 |
| same, ICU database | deb11-deb12 153.14 / 153.120; deb12-deb13 153.120 / 153.128; ubu1804-deb12 153.80 / 153.120; both supabase arms 153.121 / 153.121 |
| warnings on the first connection to the database | 1 on every arm whose versions differ, 0 on both supabase arms |
| the same connection's later statements on the default collation (a point lookup through the index, an ORDER BY, CREATE INDEX, DROP INDEX), each on its own new connection | 0 further warnings |
| the explicit-collation statements (a bare comparison, a lookup through the index on that collation) on a new connection | 1 warning each, on every differing arm |
| `postgres` and `template1` of the same cluster, on the differing arms | each has its own recorded version and warns on connect (1 each): the version is a per-database record (on the supabase arms they are ICU databases at 153.121 / 153.121 and do not warn) |
| B server log lines `database "cd_libc" has a collation version mismatch` after the probe | 7, all from client backends (one per connection the module opened to that database); for `cd_icu` 8: 7 client backends and 1 autovacuum worker (same on every differing arm, 0 and 0 on the supabase arms) |

The sort of the 9,463-string corpus and of the code points on B against A, and
the groups that changed side: deb11-deb12 libc same / same / none, ICU same /
different / U+20C0 and U+2E53; deb12-deb13 libc same / same / none, ICU same /
different / U+20A7, U+20A8 and U+1CC00; ubu1804-deb12 libc different /
different / all five punctuation and space prefixes, ICU same / different /
U+20C0 and U+2E53; supabase arms same / same / none for both providers.

Libraries the backend has mapped (read from its own `/proc/self/maps` with
`pg_read_file`; `docker exec` as root into the supabase container was refused
`/proc/<pid>/maps`, and that container's effective capability set had no
CAP_SYS_PTRACE): on the Debian and Ubuntu images the libc
is the image's own `libc.so.6` (or `libc-2.31.so`, `libc-2.27.so`), the locale
data is `/usr/lib/locale/locale-archive`, and `libicui18n.so.<n>` is the ICU
version in the table above. On the supabase images both are under the Nix store
(CD04 reads that further).

### CD02 - consequences (pass, 5 of 5 arms, 3 of 3 runs)

Fixture: 9,000 keys in each of `t` and `u` (6 prefix groups of 1,500), `t_bt`
on the default collation, `t_expl` on the explicit one, `u_uq` unique. "Missed"
counts keys of `t` (of 9,000) whose equality lookup through the index returns
no row; the same count by sequential scan was 0 in every case. "Order
violations" are adjacent pairs out of order under B's comparison when the
index is read in order, so a swap of whole groups shows as a few boundaries.
The duplicate probe re-inserts every 5th key (1,800 attempts) into `u`.

| arm, database | groups changed side | order violations via index (sort: 0) | lookups missed of 9,000 (seq scan: 0) | `bt_index_check` heapallindexed | duplicates admitted of 1,800 | REINDEX of `t_bt`, `t_expl` |
|---|---|---|---|---|---|---|
| deb11-deb12 libc | none | 0 | 0 | ok | 0 | ok, still clean |
| deb11-deb12 ICU | U+20C0, U+2E53 | 2 | 6,000 | XX002 item order invariant violated (`t_bt`, `t_expl`, `u_uq`) | 1,200 | ok, clean |
| deb12-deb13 libc | none | 0 | 0 | ok | 0 | ok |
| deb12-deb13 ICU | U+20A7, U+20A8, U+1CC00 | 3 | 7,176 | XX002 | 1,500 | ok, clean |
| ubu1804-deb12 libc | the five prefixes `k-`, `k_`, `k.`, `k:` and `k` plus a space | 4,500 | 8,216 | XX002 (`bt_index_parent_check`: down-link lower bound invariant violated) | 1,734 | ok, clean |
| ubu1804-deb12 ICU | U+20C0, U+2E53 | 2 | 6,000 | XX002 | 1,200 | ok, clean |
| both supabase arms, both providers | none | 0 | 0 | ok | 0 | ok |

On every arm and database the sequential-scan-plus-sort result was right and
the index result was wrong exactly where a group changed side (that is the
pass band). After the duplicates went in, `REINDEX INDEX u_uq` failed on the
three ICU arms and on the Ubuntu libc arm with `ERR 23505: could not create
unique index "u_uq"` (the duplicate keys are in the table); deleting the
duplicates (keeping the first by ctid) and repeating it succeeded, leaving
9,000 rows. The first three keys of the index-ordered output can differ from the
sort's (ICU deb11-deb12: U+20A7 prefix first by index, U+2E53 prefix first by
sort; on deb12-deb13 ICU they agree). `bt_index_parent_check` and
`bt_index_check` on `t_bt` both raised XX002 in every wrong case and both passed
in every clean case; the message differs on the Ubuntu libc arm (`down-link
lower bound invariant violated` against `item order invariant violated`).
Statements all returned; no backend hung or needed cancelling in any run
(module durations in the artifact are per module).

### CD03 - ALTER DATABASE ... REFRESH COLLATION VERSION without REINDEX (pass, 3 of 3 arms, 3 of 3 runs)

Run on the CD02 starting state (arms deb11-deb12, deb12-deb13, ubu1804-deb12;
the supabase arms have nothing to refresh). `x0` is before, `x1` after the
database refresh, `x2` after `ALTER COLLATION ... REFRESH VERSION`, `x3` after
REINDEX; each reads order violations / lookups missed of 9,000 / amcheck.

| arm, database | x0 | `ALTER DATABASE ... REFRESH COLLATION VERSION` | x1 | `ALTER COLLATION "..." REFRESH VERSION` | x2 | REINDEX of `t_bt`, `t_expl` | x3 |
|---|---|---|---|---|---|---|---|
| deb11-deb12 libc | 0 / 0 / ok | NOTICE changing version from 2.31 to 2.36; recorded now 2.36; new connection: no warning | 0 / 0 / ok | NOTICE changing version from 2.31 to 2.36 | 0 / 0 / ok | file nodes changed | 0 / 0 / ok |
| deb11-deb12 ICU | 2 / 6,000 / XX002 | NOTICE 153.14 to 153.120; no warning on a new connection; 1,200 of 1,800 duplicates still admitted afterwards | 2 / 6,000 / XX002 | NOTICE 153.14 to 153.120 | 2 / 6,000 / XX002 | file nodes changed | 0 / 0 / ok |
| deb12-deb13 ICU | 3 / 7,176 / XX002 | NOTICE 153.120 to 153.128; 1,500 duplicates admitted | 3 / 7,176 / XX002 | NOTICE 153.120 to 153.128 | 3 / 7,176 / XX002 | changed | 0 / 0 / ok |
| ubu1804-deb12 libc | 4,500 / 8,216 / XX002 | NOTICE 2.27 to 2.36; 1,734 duplicates admitted | 4,500 / 8,216 / XX002 | NOTICE 2.27 to 2.36 | 4,500 / 8,216 / XX002 | changed | 0 / 0 / ok |
| ubu1804-deb12 ICU | 2 / 6,000 / XX002 | NOTICE 153.80 to 153.120; 1,200 duplicates admitted | 2 / 6,000 / XX002 | NOTICE 153.80 to 153.120 | 2 / 6,000 / XX002 | changed | 0 / 0 / ok |

(deb12-deb13 libc is the same as deb11-deb12 libc with 2.36 to 2.41.) What the
rows show, each read from the artifact:

- The database refresh recorded the new version (`datcollversion` equals the
  computed one), and a new connection received no warning. It did not touch
  `pg_collation`: the explicit collation still read the old version
  (`2.31 (computed 2.36)` and the like) and still raised its
  first-use warning after the database refresh, until `ALTER COLLATION ... REFRESH VERSION`
  ran (then 0 warnings).
- The relation file nodes of `t_bt`, `t_expl` and `u_uq` were the same after
  both refreshes (`file_nodes_after_*_unchanged` = yes) and different after
  REINDEX (`file_nodes_after_reindex_changed` = yes): the refresh rewrote
  nothing.
- Wherever x0 was wrong, x1 and x2 were exactly as wrong (same counts), and
  the unique index kept admitting duplicates after the refresh. Only REINDEX
  moved it to 0 / 0 / ok. Where x0 was clean (the glibc 2.31 to 2.36 and
  2.36 to 2.41 libc databases) the refresh was harmless, because nothing was
  wrong.
- The documentation says the same: the refresh "will update the system catalog
  to record the current collation version and will make the warning go away.
  Note that this does not actually check whether all affected objects have been
  rebuilt correctly" (ALTER COLLATION page, read 2026-12-03). This run
  measures the consequence rather than the sentence.

### CD04 - is there a mismatch that is metadata only

Per arm and database, the class written by the module (corpus and code point
sort identical on A and B and no group changed side, against a table of 30,000
identifier-style keys with a unique index built on A: 15,000 "tie" keys, which
are 3,000 codes each written five ways differing only in punctuation or a
space ("AB-0001", "AB 0001", "AB.0001", "AB_0001", "AB0001"), and 15,000
"distinct" keys such as `user-<md5>`, `user_<md5>`, `SKU-00012-C`):

| arm, database | recorded -> computed | class | tie keys missed of 15,000 | distinct keys missed of 15,000 | order violations | amcheck | duplicates admitted (1,500 attempts per kind) |
|---|---|---|---|---|---|---|---|
| deb11-deb12 libc | 2.31 -> 2.36 | version differs, sort identical on the probes | 0 | 0 | 0 | ok | 0 |
| deb12-deb13 libc | 2.36 -> 2.41 | version differs, sort identical on the probes | 0 | 0 | 0 | ok | 0 |
| ubu1804-deb12 libc | 2.27 -> 2.36 | version differs, sort differs | 12,263 | 0 | 6,000 | XX002 | 1,279 tie, 0 distinct |
| deb11-deb12 ICU | 153.14 -> 153.120 | version differs, sort differs (code points) | 0 | 0 | 0 | ok | 0 |
| deb12-deb13 ICU | 153.120 -> 153.128 | version differs, sort differs (code points) | 0 | 0 | 0 | ok | 0 |
| ubu1804-deb12 ICU | 153.80 -> 153.120 | version differs, sort differs (code points) | 0 | 0 | 0 | ok | 0 |
| both supabase arms, both providers | equal | version same | 0 | 0 | 0 | ok | 0 |

Findings:

- Yes. On glibc 2.31 to 2.36 and 2.36 to 2.41 (PG 17, `en_US.utf8`) the
  recorded version differs from the computed one, the connect warning is
  raised, and the sort of all 9,463 corpus strings and of all 259,934 code
  points taken singly is identical, no fixture group changed side, the
  identifier table behaves correctly on B (0 of 30,000 keys missed in the
  sampled lookups, 0 order violations, 0 duplicates admitted) and amcheck is
  clean; CD02 on the same arms read the same for its fixture. That is a version
  change with no sort change on every probe used. "Identical on the
  probes" is not "identical": this run cannot rule out a difference in a
  string shape the probes lack.
- A version change is not a detector in either direction. The same libc
  record (`2.27 -> 2.36`) came with 12,263 of 15,000 tie keys missed and an
  unusable unique index, while `2.31 -> 2.36` came with none. Damage on the
  Ubuntu arm was confined to keys that differ only in punctuation or spacing:
  the 15,000 distinct keys were not affected at all (0 missed, 0 duplicates)
  consistent with glibc `en_US` ignoring punctuation at the first comparison
  level in both versions and only the tie-break among keys that agree otherwise
  changing (a one-off `sort` of `user-bb user_aa user-aa user_bb user.aa@example.com
  user-ab` printed `user_aa user-aa user.aa@example.com user-ab user_bb user-bb`
  on glibc 2.27 and `user-aa user_aa user.aa@example.com user-ab user-bb user_bb`
  on 2.36; that check was run by hand and is not in an artifact, and the
  mechanism was not isolated further).
- ICU: the version string changed on all three Debian-library arms and the code
  point order did too, yet the identifier fixture saw nothing. The code points
  found to move here (U+20A7, U+20A8, U+20C0, U+2E53, U+1CC00) do not occur in
  its keys (read from the generator in `tests/cd04-metadata-only.ts`, not by
  query). Whether an ICU change harms an index depends on whether its keys hold
  characters whose weights changed; the version string cannot say.
- Constructed case (`CD04-synthetic`): on one image (Debian 12, glibc 2.36),
  `UPDATE pg_database SET datcollversion = '1.0'` as the superuser succeeded;
  a new connection then raised `database "cd_libc" has a collation version
  mismatch ... created using collation version 1.0, but the operating system
  provides version 2.36`; the corpus sort, the lookups and amcheck were
  unchanged; `ALTER DATABASE ... REFRESH COLLATION VERSION` put 2.36 back and
  the next connection was silent. The warning keys on a string comparison of
  the two versions only. This construction is not something an upgrade does.
- The claim "Postgres reports the bundled glibc while the system one is loaded"
  was measured on the three supabase images (`CD04-libs-*`, same on all three):
  the base OS is Alpine 3.23 (musl loader `/lib/ld-musl-aarch64.so.1`, `ldd`
  reports musl; the only glibc directories found were in `/nix/store`, and no
  glibc elsewhere in the image was searched for), the backend maps
  `glibc-2.40-66/lib/libc.so.6` and
  `glibc-locales-2.40-66/lib/locale/locale-archive` from the Nix store plus
  `icu4c-75.1`, and the reported versions are 2.40 and 153.121. The libc that
  answers `gnu_get_libc_version` and the locale archive that supplies
  `en_US.utf8` carry the same glibc version, and neither is a system library.
  The image's store also holds other glibc paths (17.6.1.141 and 17.11.0.004:
  `glibc-2.39-5`, `glibc-2.40-218`, `icu4c-76.1`; 17.11.0.018: `glibc-2.42-67`)
  that the backend did not map. On the Debian and Ubuntu images the libc
  and the locale archive are the image's own (CD01 mapped paths), which fits the
  version string describing the library that sorts. This is a measurement of these three
  arm64 images in Docker: the hosted fleet's build, host and any extra library
  paths were not measured.

### CD05 - linux/amd64 against linux/arm64 (pass)

`postgres:17-bookworm`, per-platform manifests `f3f92abad8b8` (arm64) and
`c7a16500f728` (amd64) of the list digest in the table above; the host is arm64,
so amd64 ran emulated (the emulation layer was not identified) with a
300-row-per-group fixture, no timings reported.

- Fresh clusters (`CD05-native-arm64`, `CD05-emulated-amd64`): `version()`
  reports `aarch64-unknown-linux-gnu` and `x86_64-pc-linux-gnu`; recorded and
  computed versions, the explicit collation versions, the 9,463-string corpus
  fingerprint and the 259,934-code-point fingerprint are identical across the
  two (`CD05-compare`: 14 compared cells, 0 differ): libc 2.36 and ICU 153.120
  on both, in a different `libc.so.6` path (`aarch64-linux-gnu` and
  `x86_64-linux-gnu`).
- `CD05-cross-start`: the data directory the arm64 image made (with indexes)
  started under the amd64 image and accepted connections; the connect warning
  count was 0 for both databases, no group changed side, order violations and
  missed lookups were 0 and `bt_index_check` and `bt_index_parent_check` were
  ok. The server did not refuse the arm64-made data directory.

This says nothing about a hosted replica across architectures, about the
supabase image on amd64 (not pulled), or about native amd64 hardware.

### CD06 - replica on a newer image than its primary (pass)

Debian 12 primary (glibc 2.36, ICU 72.1), Debian 13 standby (glibc 2.41,
ICU 76.1), both PG 17.12; standby from `pg_basebackup -R -X stream`; 6 groups of
600 keys (3,600 rows in `t`).

- Standby, as built: connection to the libc database warns (`created using
  collation version 2.36, but the operating system provides version 2.41`) and
  so does the ICU one (`153.120` / `153.128`); the same databases on the primary
  (still on the older image) raise no warning and read 2.36 / 2.36 and
  153.120 / 153.120. The ICU database on the standby shows order violations 3,
  2,790 of 3,600 lookups missed through the index and `bt_index_check` XX002;
  the libc database shows none (no group changed side). `bt_index_parent_check`
  cannot run there (`55000: cannot acquire lock mode ShareLock on database
  objects while recovery is in progress`).
- `ALTER DATABASE ... REFRESH COLLATION VERSION` on the standby fails with
  `25006: cannot execute ALTER DATABASE in a read-only transaction`.
- REINDEX of `t_bt` and `t_expl` and the database refresh on the OLD-image
  primary succeeded and replicated, and the standby's results did not move: the
  warning stayed, the ICU database still 3 violations, 2,790 missed, XX002
  (inference from the unchanged standby results, not separately probed: the
  rebuilt index is in the old library's order and replicates as such, and the
  refresh on the primary records the primary's own, equal, version).
- The primary stopped and restarted on the NEW image on the same data
  directory: it warns on both databases and, on the ICU database, reads the same
  wrong results as the standby; REINDEX
  and REFRESH there, replayed to the standby: the standby's warning is gone,
  `datcollversion` reads 2.41 and 153.128, and its results are 0 / 0 / ok on
  both databases.

### What this says about the four support claims

| claim | measured here | rests on |
|---|---|---|
| index corruption follows a platform library change | when the change alters the order of keys that exist in the index (glibc 2.27 to 2.36 for keys that differ in punctuation; ICU moves of specific code points), the index is wrong through the planner's index path, amcheck flags it and a unique index admits duplicates (Ubuntu arm: 1,734 of 1,800 duplicate re-inserts admitted in CD02 and 12,263 of 15,000 tie keys missed in CD04; ICU arms: 1,200 to 1,500 of 1,800 duplicate re-inserts admitted). It is not wrong when the sort did not change: glibc 2.31 to 2.36 to 2.41 and the three supabase builds measured here | CD02, CD04 |
| a replica on a newer image than its primary reports a mismatch | the standby warns, the primary does not, REFRESH cannot run on the standby, and maintenance on the old-image primary does not change the standby's results; moving the primary to the new image and repairing there does | CD06 |
| the mismatch can be metadata only because the bundled glibc is reported while the system one is loaded | a mismatch can be metadata only (glibc 2.31 to 2.36 to 2.41 on the probes; a constructed one) but not for that reason on the supabase images measured: the reported version, the mapped libc and the mapped locale archive are the same bundled glibc 2.40-66, and the only glibc found in the image is in the Nix store. The hosted fleet was not measured | CD04 |
| `REFRESH COLLATION VERSION`, no reindex needed, is safe | it records the version and removes the connect warning and nothing else; wrong index results and duplicate admission persisted until REINDEX (CD03 x1, x2); safe only when the sort did not change, which the version cannot show; REINDEX of a unique index fails while duplicates exist | CD03 |

### Not measured

- Any hosted project, the hosted upgrade or restore procedure, or what the
  platform runs after an image bump.
- A supabase/postgres pair with a real library change: the three builds that
  were local are all glibc 2.40 / ICU 75.1, and no other tag was pulled (the
  self-hosted-defaults record of a 2.39 to 2.40 refresh was on a different
  pair and is cited, not repeated).
- The supabase image on linux/amd64 and native amd64 hardware.
- Other index types (GIN, GiST, hash), partitioning on text, foreign keys on
  text, expression indexes, REINDEX CONCURRENTLY, lock behaviour or timing of a
  REINDEX on a large table.
- PostgreSQL 18 and later, the builtin provider, locales other than
  `en_US`/`en-US`, and glibc releases other than 2.27, 2.31, 2.36, 2.40 and 2.41.
- Logical replication, standbys on an older image than their primary, replication
  lag under load.
- Whether any change in a string shape outside the probes exists for glibc 2.31
  to 2.41 ("identical on the probes" is the claim).
- Reports of inserts spinning on CPU after such a change were not reproduced:
  no statement in any run hung or needed cancelling, on these fixtures.
