# rpc-serialization-retry

What PostgREST does when an RPC raises SQLSTATE `40001` (serialization_failure)
itself, for example as a business "try again" signal: whether the request
transaction is retried, how often and for how long, what each attempt costs in
server log bytes and in `pg_multixact`, which versions do it, and what ends the
loop. The question comes from a claim that PostgREST treats `40001` as
transient, so such a function loops, fills the log volume, and (with row locks)
grows `pg_multixact`; the claim had not been tested.

Measured on the public `supabase/postgres` 17.11.0.004 image and public
`postgrest/postgrest` images of five versions (12.2.12, 13.0.8, 14.18, 16.0,
16.6), pinned by digest in `lib/versions.ts`, in local Docker. No managed
project, no PAT, no OpenTofu state. 14.18 is the version the managed Data API
reported on 2026-10-26 (data-api-capacity). What sits in front of PostgREST on
the platform (the API gateway) is not in the rig.

## Prior art (searched before building)

| store | hits | what it settles |
|---|---|---|
| this repo, AGENTS.md key facts and RUNLOGs | replica-routing RR01m/n and RR08 (replica `40001` conflicts, "PostgREST before v16 retries, issue 3673" as inference); data-api-capacity DC12 (gateway timeouts and resends); pool-series semantics for 14.18 | `40001` on a replica was seen cancelled with the code; that PostgREST retried it was inferred, never measured; the PostgREST version those runs used was not recorded |
| lexicanum (`supabase-read-replicas`) | the same inference, with PostgREST issue 3673 and the v16.0 release as sources | same |
| session history | the 2026-10-28 and 2026-11-09 read-replica write-ups | no earlier run of a function raising `40001` |
| board | an open item for the RR08 follow-up (PostgREST version and retry count on replica conflicts) | this experiment answers its retry-count half on a local rig, not on replicas |
| PostgREST source and issues, read 2026-12-03 | issue 3673, pull request 4222 (merged 2026-04-27), release v16.0 (2026-08-07), `MainTx.hs` at v14.18 and v16.0, hasql-transaction 1.1.0.1 `Sessions.hs` | where the retry lives and where it was removed; see RUNLOG for the exact files and lines |

## Modules

| id | claim measured |
|---|---|
| RS00 | image inventory: each PostgREST version's `--version`, server logging settings as shipped next to the compiled-in defaults, role timeouts, multixact freeze limit |
| RS01 | an RPC that always raises `40001`: client outcome, attempts when the client gives up and after, three-way count check, a raw socket close, terminating the backend, PostgREST killed, a pool of 2 held by loops whose clients are gone, 120 s observation, GET of a read-only function |
| RS02 | server log bytes per failed attempt and per request (`k` failures then success), loop bytes per second, other logging settings, `ALTER ROLE ... SET log_min_messages` as `postgres` |
| RS03 | MultiXactIds and `pg_multixact` directory bytes per attempt for `FOR SHARE` and `FOR KEY SHARE` before the raise: alone, with a second locker, two loops, control |
| RS04 | genuine `SERIALIZABLE` and `REPEATABLE READ` conflicts vs RAISE `40001`; RAISE with `40P01`, `40000`, `P0001`, `PT402`, `PGRST`, `23505`, `55P03`, `57014`; a `40001` caught in the function and re-raised as `PT409` |

RS01, RS02 and RS04 yield one result per PostgREST version (`RS0N-v<version>`);
RS03 runs 14.18 and 16.6 by default; RS00 is one inventory result. Knobs:
`RS_VERSIONS` (default all five versions), `RS_TRIALS` (default 3) and
`RS_LONG=all` (runs RS01's separate e_wait arm on every retrying version
instead of only the platform version).

## Run

```
make all                                     # every module, one probe each, then publish (about 30 minutes)
make probe                                   # every module in one probe, writes evidence/<ts>/
make probe ONLY=RS01 RS_VERSIONS=14.18       # one module, one version
make facts                                   # measurements of the newest run as markdown
make publish-evidence RUN=evidence/<ts>/run-<stamp>.json
make unit                                    # lib/ unit tests (no Docker)
make clean                                   # remove this experiment's containers, network and .env
```

Needs Docker, the Postgres image (1.3 GB), and the five PostgREST images
(20 to 520 MB each). `make probe` writes a random password to `.env`
(gitignored). Containers are `lab364-*` on loopback ports 55491 (Postgres) and
55492 (PostgREST), 1 GB memory each; the Postgres data directory is a tmpfs.
One module at a time; do not run two probes at once.

## Results (2026-12-03, local rig; n = 3 trials per arm except the 120 s counter reads and the what-ends-a-loop arms, one run per version; detail and artifacts in RUNLOG.md)

- A function-raised `40001` loops on PostgREST 12.2.12, 13.0.8 and 14.18: no
  answer, 7746 to 25844 attempts in the 5 s before the client gave up, and the
  loop keeps going after the client has left (counter still rising 120 s
  later). The binaries carry hasql-transaction 1.0.1.4, whose retry loop has no
  bound. PostgREST 16.0 and 16.6 answer HTTP 500 with code `40001` after one
  attempt.
- Each failed attempt writes about 800 to 960 bytes (ERROR, CONTEXT and
  STATEMENT records) at the image's logging: 2.1 to 3.1 MB of log per second
  of loop on the rig host.
- `pg_multixact` grows by one MultiXactId per attempt only when another
  transaction holds a `FOR SHARE` or `FOR KEY SHARE` lock on the same rows; a
  lone looping caller created none.
- Other SQLSTATEs (`P0001`, `PTxyz`, a custom `PGRST` error, `40P01`, `23505`)
  answer once on every version; a genuine serialization conflict is retried
  and absorbed on 12.2.12 to 14.18 and is an HTTP 500 code `40001` from 16.0.
- Loops whose clients are gone held a pool of 2 until an unrelated request got
  `504 PGRST003`; terminating the backend or killing PostgREST ended them.

Not measured: the managed gateway and the platform's PostgREST build, a hosted
project's log pipeline and volume, the freeze-age limit being reached, a
deadlock detected by the server.
