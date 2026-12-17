# RUNLOG - sdk-clients

Chronological record of what was run. Org and project identifiers are not
recorded; the org class is (Team lab org). Each run provisions one throwaway
project through `POST /v1/projects` (ap-southeast-1, default compute, no
add-ons) and deletes it when the module ends. "Measured" means the run
artifact or a log under `evidence/<stamp>/`; "source reading" means the worker
read SDK source and the result is not in a retained log.

## 2026-12-17 - SDK01: Go SDK alpha and supabase-py 3.0 pre-release (lab plan lw16, card work-supabase-lab#403)

Why: Launch Week 16 ("Official Supabase SDKs", blog dated 2026-12-11) said
the Go SDK alpha verifies tokens locally with `GetClaims`, that Storage,
Edge Functions and Realtime "come in later releases", and the supabase-py v3
migration guide listed silent behaviour changes from v2. None of the three
had been run against a live project.

Shape: `make probe ARMS=GO01,PY01,GO02` through `tests/sdk01-go-python.ts`
(module `SDK01`), one run per project, vantage this lab's Mac over the public
internet. Lab commit d67e7753. The module creates the project, applies a
`practice_logs` table with RLS on (user-owned rows) plus scratch tables per
Python venv, runs the arms and deletes the project in `finally`, then sweeps
for leftover `sdk-lw16-` projects. n = 1 project per run, one trial per
probe except the 25 `GetClaims` calls and the expiry probes below.

- Final run: stamp `20261216-230537`, 2026-12-16 23:05-23:08 UTC, 10 pass /
  0 fail, `out/2026-12-16/run-2026-12-16T23-05-38-239Z.json` (redacted).
  Project healthy 12 s after create, auth answered 200 after 0.5 s, deleted
  with DELETE 200, leftover sweep found 0 `sdk-lw16-` projects.
- Raw logs of that run (gitignored, local): `evidence/20261216-230537/`
  (`go-*.log`, `py01-*.log`, `py01-edge-log.json`).

Versions:

| Part | Version |
| --- | --- |
| Go | go1.27.5 darwin/arm64 (module files say `go 1.26`) |
| supabase-go | v0.1.0-alpha.9 |
| supabase-go/auth | v0.1.0-alpha.8 |
| supabase-go/core | v0.1.0-alpha.6 |
| supabase-go/postgrest | v0.1.0-alpha.6 |
| Python | 3.13.18, one stdlib venv per SDK version |
| supabase-py | 2.34.1, 2.34.2, 3.0.0a3, 3.0.0a4, 3.0.0a5 |
| httpx | 0.28.1 |
| bun | 1.3.14 |

The plan named 2.34.1 as the v2 baseline. The worker's PyPI check on the run
day showed 2.34.2 as the default install and 3.0.0a5 as the newest
pre-release (PyPI listing, not retained in the evidence), so both were added.
The guide's claims are judged on 3.0.0a3 against 2.34.1; the other three
columns show whether later releases changed an answer.

### Run history

All six runs used the same module; each failure below was fixed before the
next run.

1. `20261216-125856`: 4 pass / 6 fail. The first admin create-user call
   returned 500 `Database error checking email` (code `unexpected_failure`)
   right after the project reported healthy; separately a harness bug in
   `emit()` raised a `TypeError` in PY01 (all four venvs exited 1).
2. `20261216-130525`: the process died on SIGHUP at the start; no project was
   created.
3. `20261216-225105`: 8 pass / 2 fail, both harness: the trailing-bits control
   was scored as a forgery, and the leftover check ran before the deleted
   project dropped out of the project list (1 left, then 0). Also fixed after
   this run: the hand-built v3 admin client used the wrong session type, and
   the expiry probe reused a token that had already been presented before
   expiry (cache confound, see GO01).
4. `20261216-225817`: 10 pass / 0 fail, but the edge-log wait loop ended early
   and the 3.0.0a5 rows were missing.
5. `20261216-230139`: 10 pass / 0 fail; the Prefer-header case was overwritten
   by a later request on the same client.
6. `20261216-230537`: 10 pass / 0 fail, the figures below. Runs 4 and 5 gave
   the same GO01, GO02 and PY01 answers.

The admin 500 in run 1 was not seen again in runs 3-6 (run 2 created no project; the module now also
waits for `/auth/v1` to answer 200 before the first admin call). Whether the
wait removed it or it was transient is not known.

### GO01: `GetClaims`, tampered tokens, RLS, expiry

Setup and sign-in (all passed): the Auth Admin API created 2 users with the
secret key (2 `POST /auth/v1/admin/users`); password sign-in with the
publishable key returned an ES256 token with `kid`, lifetime 3600 s, role
`authenticated`, `aal1`, and `sub` equal to the admin-created id.

Local verification: 25 `GetClaims` calls on one valid token sent 1 request in
total (1 JWKS fetch, 0 `/auth/v1/user` calls). Claims returned role
`authenticated`, matching `sub` and email, `expires_in` 3598 s.

Tampered tokens, `GetClaims` and PostgREST on the same strings:

| Variant | `GetClaims` | Requests sent | PostgREST |
| --- | --- | --- | --- |
| payload `sub` swapped | `ErrInvalidSignature` | 0 | 401 `PGRST301` |
| one signature char flipped (middle) | `ErrInvalidSignature` | 0 | 401 `PGRST301` |
| signature stripped | `ErrMalformedJWT` | 0 | 401 `PGRST301` |
| `alg: none` | `ErrMalformedJWT` | 0 | 401 `PGRST301` |
| `abc.def` | `ErrMalformedJWT` | 0 | 401 `PGRST301` |
| empty string | `ErrMissingJWT` | 0 | not sent |
| HS256 header, garbage signature | no local sentinel | 1 `GET /auth/v1/user` | 401 `PGRST301` |
| signature trailing bits only (control) | accepted | 0 | 200, 2 rows |

The HS256 row went to the server: Auth answered 403 `bad_jwt`. The control
changes the string but not the decoded signature bytes (the last base64url
character carries padding bits only), so accepting it is not a forgery;
PostgREST accepted it too and returned the same 2 rows.

RLS through `postgrest.Collect` with `WithAccessTokenProvider`:

| Caller | Result |
| --- | --- |
| user A | 200, 2 rows, both owned by A |
| user B | 200, 1 row, owned by B |
| user A filtering for B's rows | 200, 0 rows |
| publishable key, no user token | 401, code `42501` |
| secret key (control) | 200, 3 rows (A 2, B 1) |

The SQL cross-check counted 3 rows in `practice_logs`.

Expiry (project `jwt_exp` set to 10 s, restored to 3600 s afterwards, both
PATCH 200). Probes at 3, 10, 20, 30, 45 and 70 s after sign-in (token age past
expiry 3, 10, 20, 30, 44-45, 69-70 s):

- `GetClaims`: `ErrExpiredJWT` at every probe, 0 requests (local check).
- `GetUser` (`/auth/v1/user`): 403 `bad_jwt` at every probe.
- PostgREST accepted the expired token (200, 1 row) at 3, 10, 20 and 30 s
  past expiry, and refused it (401 `PGRST303`, "JWT expired") at 44-45 s and
  69-70 s. Tokens first presented after expiry gave the same split, so a
  cached earlier verification does not explain it.
- Runs 4, 5 and 6 agree on the pattern (run 5 accepted at 29 s). The boundary
  lies between 30 and 44 s. It was measured only at `jwt_exp` 10 s, and the
  mechanism was not identified.

Unfiltered writes (extra, not in the plan): `Update()` and `Delete()` with no
filter in the Go client send the request (1 `PATCH`, 1 `DELETE`) and the
server answers 400, code `21000`, "UPDATE/DELETE requires a WHERE clause". The
platform role setting for `authenticator` lists `supautils, safeupdate` under
`session_preload_libraries`; reading the refusal as safeupdate is an
inference from that setting and the code. The scratch table still held 3
rows afterwards.

### GO02: Storage, Functions, Realtime

`go build` of a program calling `client.Storage()`, `client.Functions()` and
`client.Realtime()` exited 1 with `undefined` for all three. The module
graph lists 15 public packages over 4 modules, none for storage, functions or
realtime. That matches the blog's "come in later releases" for alpha.9.

`net/http` fallback with a user token against Storage, RLS on
`storage.objects`:

| Call | Result |
| --- | --- |
| owner uploads into own folder | 200 |
| owner downloads it | 200 |
| other user uploads into owner's folder | 400, body `statusCode` 403, RLS violation |
| other user downloads it | 400, body 404 `not_found` |
| other user lists owner's folder | 200, `[]` |

Storage returns its own status inside a 400 response body for these denials.

### PY01: v3 migration guide against v2

Five venvs ran the same cases (45 log lines per v3 venv, 43 per v2 venv).
Guide claims that held on 3.0.0a3 against 2.34.1, with the differences:

Unfiltered writes:

- v3 (a3, a4, a5): `update()` and `delete()` with no filter raise
  `ValueError` before any request (0 requests, rows 3 -> 3).
- v2 (2.34.1, 2.34.2): both send the request (`PATCH` and `DELETE`, 400
  `21000` from the server); rows 3 -> 3.
- v3 `.all()` sends the unfiltered request on purpose and gets the same 400
  (v2 has no `.all()`: `AttributeError`). The edge log matches: v2 `nf`
  tables show 2 refused writes each, v3 `nf` tables 0, v3 `all` tables 2.
- What counts as a filter in v3: `eq`, `in_`, `match`, `or_`, `not_.eq`,
  `neq` and `gte` each sent the request. `order` + `limit` only, `range`
  only and an embedded-resource filter only raised `ValueError`.

Writes: v2 `insert()` and `update()` send `Prefer: return=representation` and
return rows; v3 sends `return=minimal` and returns `None` until `.select()`
is chained.

Builder mutability:

- A dropped `q.eq(...)` result: v2 applied the filter (`body=eq.alpha`, 1
  row back, the builder mutates in place); v3 sent no filter (3 rows back, the
  result must be reassigned).
- A reused base builder with two `in_` calls: v2 accumulated both
  (`id=in.(41)&id=in.(42)`, second result empty); v3 sent separate filters
  (second result `beta`).
- Bare `q.not_` before a filter: v2 negated the next filter (`not.eq.alpha`,
  2 rows); v3 sent a plain `eq` (1 row).

`maybe_single`: 0 rows `None`, 1 row a single object, 3 rows raise (v2
`APIError` 406; v3 `PostgrestAPIError` `PGRST116`). On a 3-row write v2
raised and all three rows had changed; v3 raised and nothing changed.

Plain http: the edge answered 301 to https on all five venvs (raw `httpx`,
no redirect following). v3 refuses to build a client for a non-loopback
`http://` URL (`ValueError`) unless `allow_insecure_http=True`. With an http
project URL and the harness's own counting httpx client injected, every venv
returned the 301 as an API error (`APIError` in v2, `PostgrestAPIError` in
v3). With the SDK's default httpx session (no injected client), 2.34.1,
2.34.2 and 3.0.0a3 followed the redirect and the query succeeded, and
3.0.0a4 and 3.0.0a5 returned the 301 as `PostgrestAPIError`. The
worker's source reading says a3 `redirects.py` keeps `apikey` and
`authorization` across a same-host http to https redirect and a4 replaced it
with a `same_origin()` check, which would make "cross-origin redirects are not
followed" true from a4. That source reading is not in a retained log and the
cross-origin case itself was not run.

Auth: v3 `client.auth` has no `admin` attribute (the case built
`SyncSupabaseAuthAdmin(url, HttpxSession(...), headers)` by hand; v2 has
`client.auth.admin`). User ids are `str` in v2 and `UUID` in v3.
`list_users()` returns a `list` in v2 and a `UserList` in v3.
`sign_in_with_password` takes a dict in v2 and keyword arguments in v3
(each form raises `TypeError` on the other version).

Options: v3 `create_client(options=...)` raises `TypeError` and
`supabase.lib.client_options` is gone (`ModuleNotFoundError`); v2 imports it.
v2 rejects a `request_timeout=` keyword with `TypeError`.

Version spread: behaviour in these cases was identical between 2.34.1 and
2.34.2, and between 3.0.0a4 and 3.0.0a5; a3 differed from a4 and a5 only in
the redirect case above. The worker's statement that 2.34.2 matches 2.34.1
"line for line" is a source diff that was not retained; the measured claim is
that no case in this run separated them.

### Module bugs vs platform findings

Harness or module bugs (fixed, not platform behaviour): the `emit()`
`TypeError`; the trailing-bits control scored as a forgery; the leftover
check racing the project list; the wrong v3 admin session type; the expiry
cache confound; the edge-log wait ending early; the overwritten Prefer-header
capture.

SDK findings (alpha.9 and the Python pre-releases): `GetClaims` verifies
locally and refuses every byte-changing tamper without a request; Go
`Update()`/`Delete()` forward an unfiltered write; the Go SDK has no Storage,
Functions or Realtime client; v3 changes the Python behaviours listed under
PY01.

Platform findings: PostgREST accepted an expired token for at least 30 s past
`exp` at `jwt_exp` 10 s while Auth refused it at 3 s; Storage reports RLS
denials as 400 with the real status in the body; the unfiltered-write refusal
comes from the database role settings, so it applies to any client.

### Does not settle

- Why PostgREST accepts a token past `exp`, and whether the 30-44 s window
  depends on `jwt_exp`. Only `jwt_exp` 10 s was run; the window's length at
  3600 s is unmeasured. Inference, not measured: a clock-skew allowance or a
  verification cache in PostgREST would fit, neither was checked.
- Not run: signing-key rotation against a cached JWKS in the Go client
  (whether `GetClaims` keeps accepting a token signed by a rotated-out key,
  and how long before it refetches).
- The admin create-user 500 from run 1 was not reproduced.
- Single project, single region, one trial per probe. Go alpha.9 and
  supabase-py 3.0.0a3-a5 are pre-releases; a later alpha can change any row.
- Swift, Flutter and Kotlin clients were out of scope.
- The cross-origin redirect behaviour and the 2.34.2 source equivalence rest
  on the worker's source reading, as stated under PY01.
