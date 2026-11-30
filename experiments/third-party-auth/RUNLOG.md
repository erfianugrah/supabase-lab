# third-party-auth - RUNLOG

One project, no AWS, no container. The question is what changes when a customer
uses an external identity provider (Clerk / Auth0 / Firebase / Cognito / a
generic OIDC issuer) instead of Supabase Auth for sign-in. An in-process ES256
key is the "external IdP": its public JWKS is published from an Edge Function on
the project and registered as third-party auth, and it mints tokens the modules
present to the data plane. That is a faithful external issuer - Supabase never
sees the private key and GoTrue never issues these tokens - without standing up
Clerk/Auth0, which are generic OIDC and need no paid account to model.

Signing is Web Crypto ES256 (`lib/idp.ts`), the same primitive the
self-hosted-auth keygen uses; no `jose` dependency. Registration is
`POST /config/auth/third-party-auth {jwks_url}` (from self-hosted-auth SH06).

## Modules

| id    | mode        | question |
| ----- | ----------- | -------- |
| TPA01 | destructive | An external issuer's token is trusted by managed PostgREST via JWKS (a token GoTrue never issued), and the same token is refused by managed GoTrue `/auth/v1/user` - the data plane and GoTrue are different verifiers. |
| TPA02 | destructive | RLS reads the third-party claims: `owner = auth.uid()` filters on the token's `sub`, and a custom claim rides through to `auth.jwt()`. So policies key off the external subject, not a foreign key into auth.users. |
| TPA03 | destructive | GoTrue and its migrations persist under third-party auth: `auth.schema_migrations` still populated, `/auth/v1/health` still 200, and a native GoTrue token still reads the data API. TPA is additive, not a swap - which is why the migration-lock guidance still applies. |
| TPA04 | destructive | Third-party login bypasses the GoTrue sign-in rate-limit surface: N distinct external logins minted with zero `/auth/v1` calls all read the data plane, so GoTrue's anonymous/email/token buckets never enter the login path. |
| TPA05 | destructive | Storage verifies a third-party token: a private bucket whose storage.objects policies key on a custom `tenant` claim, probed with download for all seven tokens (allowed, other-tenant, claim-less, forged-signature, unknown-kid, expired, anon); list with allowed, other-tenant and forged; upload with those plus expired; signed URL with allowed, other-tenant and forged. |
| TPA06 | destructive | Realtime verifies a third-party token: private Broadcast joins and sends under realtime.messages policies keyed on the claim, Postgres Changes on an RLS table keyed on the claim, and an expiring token on an open channel (left alone, refreshed, or replaced by a forged token). |
| TPA07 | destructive | An Ed25519 (EdDSA, `kty: OKP`) `jwks_url` issuer: registration and resolved_jwks, its token on PostgREST, Storage and Realtime, forged and unknown-kid EdDSA tokens, an ES256 control issuer and the anon JWT before and after, GoTrue `/auth/v1/user` as control. |
| TPA08 | destructive | Rotating that issuer's key: JWKS {k1} -> {k1, k2} -> {k2}, polling k1 and k2 tokens on all three sides and the integration's resolved_jwks; delete and re-register if the set does not follow. |

## Why this experiment exists

Three earlier results (auth rate limits, Edge Function concurrency,
auth.users migration locks) leave one question: does using your own SDK or an
external IdP change any of them? Two claims answer it, and this experiment
proves them rather than asserting them:

- Under third-party auth the rate-limit section mostly falls away for sign-in
  (TPA04), and RLS reads the provider's claims (TPA02).
- The migration-lock guidance STILL applies, because Supabase Auth keeps running
  and migrating on the project regardless of the external IdP (TPA03). This is
  the non-obvious one and the reason it is worth a live check.

"Own client instead of supabase-js" needs no experiment: the auth-rate-limits
and auth-users-locks runs already hit the raw `/auth/v1/*` and `/rest/v1/*`
endpoints with plain fetch and an apikey header, no supabase-js, so a custom
client is the same endpoints and the same behaviour by construction.

## Run it

```
make apply                 # provision the throwaway project
make probe                 # TPA01-TPA06
make probe IDS=TPA03       # narrow it
make destroy               # tear the project down
```

Needs `make secrets-decrypt` at the repo root first. First-time issuer kid
propagation to the gateway can take ~30s, so the modules poll PostgREST up to
120s before the first acceptance.

## Validated 2026-09-08 (Pro and Free orgs, ap-southeast-1)

Ran TPA01-TPA04 on one throwaway project in a Pro org and one in a Free org,
then destroyed both. 14 pass / 0 fail per tier, identical results - third-party
auth is NOT plan-gated, it works on Free too. Evidence held locally (refs
redacted by not committing it).

| Row | Result (identical on Pro and Free) |
|---|---|
| TPA01a | external issuer registered via `POST /config/auth/third-party-auth {jwks_url}` -> `201`, id set; JWKS served 200 from the Edge Function. |
| TPA01b | a self-minted ES256 token (one GoTrue never issued) read managed PostgREST `200`, one row, accepted 5s after registration. |
| TPA01c | the same token against managed GoTrue `/auth/v1/user` -> `403`. The data plane trusts the external issuer; GoTrue does not. Different verifiers. |
| TPA02a | RLS `owner = auth.uid()` returned exactly the sub's row - `auth.uid()` resolved to the external token's `sub`, not any auth.users id. |
| TPA02b | a custom claim minted into the token round-tripped through `auth.jwt()->>'org_marker'`. Provider claims are visible to policies. |
| TPA03a | `auth.schema_migrations` = 77 rows with the external issuer registered - the migration machinery is present and Auth-owned regardless of TPA. |
| TPA03b | managed GoTrue `/auth/v1/health` -> `200` (v2.196.0) alongside the external issuer. |
| TPA03c | native GoTrue still issues (admin-create 200, password grant 200) and its token still reads PostgREST 200 - TPA is additive, not a swap. |
| TPA04a | 20/20 external logins minted with ZERO `/auth/v1` calls all read PostgREST 200 - GoTrue's sign-in rate-limit buckets never enter the third-party login path. |

Takeaway for the email: under third-party auth, the data plane trusts the
external issuer via JWKS and RLS keys off its sub (TPA01/TPA02); the sign-in
rate-limit section falls away for login (TPA04); but GoTrue and its migrations
stay on the project (TPA03), so the auth.users migration-lock guidance still
applies. All tier-independent, and it is not a paid-only feature.

## 2026-10-23 - TPA05/TPA06: Storage and Realtime verify the third-party token

One throwaway Micro project in a Pro org, ap-southeast-1, created through the
Management API (not `make apply`), probed with `PVLAB_REF` set, deleted the
same session. Lab commit 38a0f9c plus the uncommitted tree that adds
TPA05/TPA06. Three runs on that project, each with a
fresh issuer key registered and removed in the module:

| run | modules | artifact |
|---|---|---|
| 1 | TPA05 | `out/2026-10-23/run-2026-10-23T08-04-15-019Z.json` (22 pass) |
| 2 | TPA06 | `out/2026-10-23/run-2026-10-23T08-05-56-795Z.json` (20 rows, 17 pass, 3 info) |
| 3 | TPA05, TPA06 | `out/2026-10-23/run-2026-10-23T08-08-13-268Z.json` (42 rows, 39 pass, 3 info) |

So n = 2 per row (runs 1 and 3 for TPA05, runs 2 and 3 for TPA06). Every
status and body below was the same in both runs except where a row gives two
values.

The issuer is the TPA01 one: an in-process ES256 key whose JWKS an Edge
Function on the project serves, registered with `POST
/config/auth/third-party-auth {jwks_url}`. Every token carries `role:
authenticated`, `aud: authenticated` and `iss` = the jwks_url. The token set:

| token | claims | signed by |
|---|---|---|
| A | `tenant: acme` (TPA06 adds `can_write: "true"`) | the registered key |
| A2 (TPA06) | `tenant: acme` | the registered key |
| B | `tenant: globex` | the registered key |
| noclaim | no `tenant` | the registered key |
| forged | `tenant: acme`, the registered key's kid | a second, unregistered key |
| unknownkid | `tenant: acme`, the second key's own kid | the second key |
| expired | `tenant: acme`, `exp` 600 s in the past | the registered key |
| anon | the legacy anon API key JWT as bearer (TPA05), or no `access_token` in the join (TPA06) | - |

The forged and unknownkid tokens carry the same claims as A. A service that
decoded the token without checking its signature would let them through; none
did.

### Storage (TPA05)

A private bucket with `acme/a.txt` and `globex/b.txt` (written with the
service_role key) and two policies on `storage.objects` for `authenticated`:
SELECT `using` and INSERT `with check` both
`bucket_id = '<bucket>' and (storage.foldername(name))[1] = (auth.jwt()->>'tenant')`.
The `apikey` header was the legacy anon key on every call. Every probe
response whose headers were recorded (all probe rows except TPA05d-A) carried
`sb-gateway-mode=direct`, `sb-gateway-version=1`, `server=cloudflare`.

| row | request, token | status and body (verbatim) |
|---|---|---|
| TPA05a-A | `GET /storage/v1/object/authenticated/<bucket>/acme/a.txt`, A | `200 acme-secret` |
| TPA05a-B | same, B | `400 {"statusCode":"404","error":"not_found","message":"Object not found","code":"NoSuchKey"}` |
| TPA05a-noclaim | same, noclaim | `400` NoSuchKey body as B |
| TPA05a-anon | same, anon key as bearer | `400` NoSuchKey body as B |
| TPA05a-forged | same, forged | `400 {"statusCode":"403","error":"Unauthorized","message":"signature verification failed","code":"AccessDenied"}` |
| TPA05a-unknownkid | same, unknownkid | `400 {"statusCode":"403","error":"Unauthorized","message":"Key for the ES256 algorithm must be one of type CryptoKey, KeyObject, or JSON Web Key. Received an instance of Uint8Array","code":"AccessDenied"}` |
| TPA05a-expired | same, expired | `400 {"statusCode":"403","error":"Unauthorized","message":"\"exp\" claim timestamp check failed","code":"AccessDenied"}` |
| TPA05b-A-acme | `POST /storage/v1/object/list/<bucket> {prefix:"acme/"}`, A | `200`, names `["a.txt"]` |
| TPA05b-A-globex | list `globex/`, A | `200`, names `[]` |
| TPA05b-B-acme | list `acme/`, B | `200`, names `[]` |
| TPA05b-B-globex | list `globex/`, B | `200`, names `["b.txt"]` |
| TPA05b-forged-acme | list `acme/`, forged | `400` "signature verification failed" body as TPA05a-forged |
| TPA05c-A-acme | `POST /storage/v1/object/<bucket>/acme/<new>.txt`, A | `200 {"Key":"<bucket>/acme/<new>.txt","Id":"<uuid>"}` |
| TPA05c-B-acme | upload into `acme/`, B | `400 {"statusCode":"403","error":"Unauthorized","message":"new row violates row-level security policy","code":"AccessDenied"}` |
| TPA05c-B-globex | upload into `globex/`, B | `200` with Key and Id |
| TPA05c-forged-acme | upload into `acme/`, forged | `400` "signature verification failed" body |
| TPA05c-expired-acme | upload into `acme/`, expired | `400` "\"exp\" claim timestamp check failed" body |
| TPA05d-A | `POST /storage/v1/object/sign/<bucket>/acme/a.txt {expiresIn: 60}`, A | `200`; the returned signed URL fetched with no apikey and no bearer -> `200 acme-secret`; the signed URL's own token header was `{"kid":"<uuid>","alg":"HS512"}` |
| TPA05d-B | sign `acme/a.txt`, B | `400` NoSuchKey body as TPA05a-B |
| TPA05d-forged | sign `acme/a.txt`, forged | `400` "signature verification failed" body |

Which side verified: the body shape (`statusCode`/`error`/`message` plus the
S3-style `code` `NoSuchKey` or `AccessDenied`) shows Storage answered, so the
API gateway passed the forged, unknown-kid and expired tokens through and
Storage refused them (read from the response shape, not probed at the
gateway). The policy-denied tokens were verified, then filtered by RLS on the
claim: for B, download and signed-URL creation answer as if the object did
not exist, list answers `200` with an empty list, upload answers "new row
violates row-level security policy"; noclaim and anon were probed on download
only and got the same NoSuchKey.

Inference, not measured: the unknown-kid message reads as Storage finding no
JWKS key for that kid and trying a symmetric secret (a `Uint8Array`) with
ES256. The token is refused either way; the message text is not a stable
contract.

The signed URL is Storage's own credential: once created with token A, it
served the object with no third-party token, until its `expiresIn` (60 s here;
expiry was not probed). Its token is HS512, not the issuer's ES256.

Timing (TPA05-setup): PostgREST first answered `200` to a token from the new
issuer 5 s after registration in both runs (polled every 5 s), and Storage
answered `200` to token A on the first try right after that (0 s after the
PostgREST `200`, both runs).

### Realtime (TPA06)

Raw Phoenix protocol (`lib/rtws.ts`, vsn 1.0.0) on
`wss://<host>/realtime/v1/websocket?apikey=<legacy anon key>`, one socket per
case. The third-party token rides in the `phx_join` payload's `access_token`,
which the API gateway does not read as a bearer, so every reply quoted here is
Realtime's own. Policies on `realtime.messages` for `authenticated`: SELECT
`using (realtime.topic() = 'tenant:' || (auth.jwt()->>'tenant'))`, INSERT
`with check` the same AND `(auth.jwt()->>'can_write') = 'true'`. A public
warm-up join ran first (realtime-surface RT03: the day's `realtime.messages`
partition does not exist before the first join).

| row | case | Realtime's answer (verbatim) |
|---|---|---|
| TPA06a-A | private join `tenant:acme`, A | `{"status":"ok","response":{"postgres_changes":[]}}` |
| TPA06a-A2 | same, A2 | `{"status":"ok", ...}` as A |
| TPA06a-B | same, B | `{"status":"error","response":{"reason":"Unauthorized: You do not have permissions to read from this Channel topic: tenant:acme"}}` |
| TPA06a-noclaim | same, noclaim | the same "Unauthorized" reason |
| TPA06a-anon | same, no `access_token` | the same "Unauthorized" reason |
| TPA06a-forged | same, forged | `{"reason":"JwtSignatureError: Failed to validate JWT signature"}` |
| TPA06a-unknownkid | same, unknownkid | `{"reason":"JwtSignerError: Failed to generate JWT signer for key ID (kid) \"<the second key's kid>\", check your JWT secret or JWKS configuration"}` |
| TPA06a-expired | same, expired | `{"reason":"InvalidJWTToken: Token has expired 623 seconds ago"}` (624 in run 3) |
| TPA06b | `realtime.send(..., 'tenant:acme', true)` and the same to `tenant:globex`, from SQL | A received `to-acme` only, A2 `to-acme` only, B (joined `tenant:globex`) `to-globex` only |
| TPA06c-A | client Broadcast on `tenant:acme` with `ack: true`, A (`can_write: "true"`) | ack `{"status":"ok","response":{}}`; received once by A (self) and once by A2 |
| TPA06c-A2 | same, A2 (no `can_write`) | ack `{"status":"error","response":{"error":"unauthorized"}}`; received by neither |
| TPA06d-A | Postgres Changes INSERT on `public.tpa06_rows` (RLS `tenant = auth.jwt()->>'tenant'`), A | join ok, `system` "Subscribed to PostgreSQL"; of 3 acme and 3 globex rows inserted, received acme 3, globex 0 |
| TPA06d-B | same, B | join ok, subscribed; received acme 0, globex 3 |
| TPA06d-anon | same, no `access_token` | join ok, subscribed; received acme 0, globex 0 |
| TPA06d-forged | same, forged | join refused, `JwtSignatureError: Failed to validate JWT signature` |

Postgres Changes needed one canary round in both runs: one acme and one
globex row, inserted before the measured batch, reached A and B within the
2 s check window, so the first change after subscribe was not lost here.

So Realtime checks the signature, the kid and `exp` of a third-party token
at join, and its channel and row checks read the token's claims: a token from
the registered issuer with the wrong `tenant` claim was refused the private
topic, and the INSERT policy's `can_write` claim decided whether a client
Broadcast went out.

Expiry on an open channel (TPA06e, info rows): three sockets joined
`tenant:acme` with tokens that expire 30 s after mint. Times are relative to
that `exp` as computed by the test process clock.

| row | what the client did | frames on the channel | `realtime.send` 15 s after exp |
|---|---|---|---|
| TPA06e-E | nothing | at +0.0 s (run 2) and +0.4 s (run 3): a `system` frame with status `error`, extension `system`, message `Token has expired 0 seconds ago`, then `phx_close` | not received |
| TPA06e-R | pushed `access_token` with a fresh 1 h token about 10 s after mint | none (no reply to the push, no system frame) | received |
| TPA06e-F | pushed `access_token` with a forged token (registered kid, other key) about 10 s after mint | at -19.0 s (run 2) and -19.7 s (run 3): a `system` frame with status `error`, extension `system`, message `:signature_error`, then `phx_close` | not received |

Realtime closes the channel itself when the token's `exp` passes, a refresh
pushed on the open channel keeps it alive, and a forged refresh closes the
channel at the push rather than at expiry.

Timing (TPA06-setup): the first private join with token A succeeded on the
first try, right after PostgREST's first `200` (PostgREST 5 s after
registration in both runs). No error replies were seen while polling.

### What this does not settle

- Presence on a private channel (the `extension` column split in
  realtime.messages policies): not run.
- Storage TUS resumable uploads, the S3 protocol, image transformation reads:
  not run. Public buckets need no token by design.
- `iss` strictness: every token's `iss` was the registered jwks_url; a
  mismatched `iss` signed by the registered key was not tried.
- A token with no `role` claim (the docs say requests then run as `anon`):
  not run; every token here carried `role: authenticated`.
- The cross-project shape (project A's own Auth as the issuer, as in
  cross-project-auth and key-rotation) registers the same way but was not run
  here; the issuer here is a lab-held ES256 key.
- One project, one region, one Pro org, n = 2. The apikey header was the
  legacy anon key throughout; `sb_publishable_` was not tried on these paths.

Cost: one Micro project, under 20 minutes from create to delete (deleted 08:12 UTC).

## 2026-10-23 - TPA07/TPA08: an Ed25519 (EdDSA) issuer, and rotating its key

One throwaway Micro project in a Pro org, ap-southeast-1, created through the
Management API, probed with `PVLAB_REF` set, deleted the same session. Lab
commit 5461899 plus the uncommitted tree that adds TPA07/TPA08,
`lib/sides.ts`, and EdDSA support in `lib/idp.ts` (Web Crypto Ed25519: the
public JWK is `kty: OKP, crv: Ed25519, x`, `alg: EdDSA`; the signature is the
raw 64 bytes). TPA01-TPA06 used ES256 only.

Both modules use the same fixtures and probes (`lib/sides.ts`): a one-row
table readable by `authenticated` (PostgREST `GET /rest/v1/<table>`), a
private bucket with one object readable by `authenticated` (Storage `GET
/storage/v1/object/authenticated/<bucket>/a.txt`), and a realtime.messages
SELECT policy for `authenticated` on topics `<module>:*` (Realtime: a private
`phx_join` with the token as `access_token`, one long-lived socket, a fresh
topic per probe, after one public warm-up join). No policy reads a claim:
the only question is whether each verifier accepts the token. The apikey
header was the legacy anon key throughout.

### TPA07 - Ed25519 issuer end to end

| run | artifact |
|---|---|
| 1 | `out/2026-10-23/run-2026-10-23T10-34-56-646Z.json` (13 pass, 1 fail: the control's Realtime probe, see below) |
| 2 | `out/2026-10-23/run-2026-10-23T10-36-53-810Z.json` (14 pass) |
| 3 | `out/2026-10-23/run-2026-10-23T10-37-36-451Z.json` (14 pass) |

Each run registers two fresh issuers on the project, each with its JWKS
served by its own Edge Function: an ES256 control first, then an Ed25519
one. n = 3 per row except the control's Realtime probe (n = 2, runs 2 and
3). Every status and body below was the same in all three runs; only the
kids differ.

| row | what | answer (verbatim) |
|---|---|---|
| TPA07-control | ES256 issuer, its token on each side | PostgREST `200 [{"id":1}]`, Storage `200 tpa07-secret`, Realtime join ok (runs 2, 3). Run 1's Realtime probe answered `MissingPartition: Realtime was unable to find the expected messages partition`: the prober had no public warm-up join yet (realtime-surface RT03); the warm-up was added before run 2 |
| TPA07a | `POST /config/auth/third-party-auth {jwks_url}` for a JWKS holding one Ed25519 key | `201`, `type: custom`, `resolved_jwks` holding the key as served (`kty: OKP`, `crv: Ed25519`, `alg: EdDSA`, the kid, `use: sig`); 3 s later the integration listed that one kid with `resolved_at` set |
| TPA07b-rest | EdDSA token from that issuer | `200 [{"id":1}]` on the first probe |
| TPA07b-storage | same | `200 tpa07-secret` on the first probe |
| TPA07b-realtime | same | join ok on the first probe |
| TPA07c-rest | forged (registered kid, other Ed25519 key) / unknown kid | `401 {"code":"PGRST301","details":"None of the keys was able to decode the JWT",...,"message":"No suitable key or wrong key type"}` / `401 {"code":"PGRST301","details":"No suitable key was found to decode the JWT",...}` |
| TPA07c-storage | forged / unknown kid | `400 {"statusCode":"403","error":"Unauthorized","message":"signature verification failed","code":"AccessDenied"}` / `400 {"statusCode":"403","error":"Unauthorized","message":"Key for the EdDSA algorithm must be one of type CryptoKey, KeyObject, or JSON Web Key. Received an instance of Uint8Array","code":"AccessDenied"}` |
| TPA07c-realtime | forged / unknown kid | `JwtSignatureError: Failed to validate JWT signature` / `JwtSignerError: Failed to generate JWT signer for key ID (kid) "<the other key's kid>", check your JWT secret or JWKS configuration` |
| TPA07d-rest/storage/realtime | the ES256 control token again, after the Ed25519 issuer is registered | `200 [{"id":1}]`, `200 tpa07-secret`, join ok |
| TPA07d-anon-rest | legacy anon key as bearer on PostgREST, same point | `200 []` (no JWT error; anon has no read policy) |
| TPA07e | GoTrue `/auth/v1/user` with the EdDSA token | `403 {"code":403,"error_code":"bad_jwt","msg":"invalid JWT: unable to parse or verify signature, token signature is invalid: signing method EdDSA is invalid"}` |

So an Ed25519 `jwks_url` issuer registers and resolves like an ES256 one,
and PostgREST, Storage and Realtime each accept its EdDSA token and refuse a
forged or unknown-kid EdDSA token with the same messages they give for ES256
(TPA05/TPA06), with `EdDSA` in place of `ES256` in Storage's unknown-kid
text. Adding an `OKP` key to the trusted set did not break the ES256 issuer
or the legacy anon JWT on any side probed. GoTrue's refusal names the
algorithm (`signing method EdDSA is invalid`); for ES256 tokens TPA01 got
`403` too.

Timing: "first probe" means the first probe after a fixed 3 s pause that
reads the integration back, so the rows show acceptance within 3 s (PostgREST,
Storage) and 4 s (Realtime) of the register call; how much sooner was not
measured. The ES256 control, polled every 5 s from the register call,
answered PostgREST `200` at 5 s in all three runs.

### TPA08 - rotating the Ed25519 key (PARTIAL: n = 1, the session ended before round 2)

| run | what ran | artifact |
|---|---|---|
| smoke | 1 round, 30 s add and remove phases, probes one after another (~6.6 s per tick: 5 ticks in 33 s), re-register budget 180 s | `out/2026-10-23/run-2026-10-23T10-38-11-622Z.json` |
| full 1 | round 1 of 2: setup, a 600 s add phase and a 600 s remove phase, six probes per tick in parallel (~6.1 s per tick: 99 ticks in 601 s); the re-register step threw (below) and round 2 never started | `out/2026-10-23/run-2026-10-23T10-43-12-641Z.json` |

A rerun of both rounds was started and then stopped before any row was
written, when the session ended; it left no artifact. So the add and remove
phases below are n = 1 at 600 s plus the 30 s smoke, and the re-register
step is n = 1 from the smoke alone.

Sequence: one issuer whose JWKS (served by an Edge Function) holds k1 is
registered, and a k1 token is accepted on every side (full run 1: PostgREST
5 s, Storage 5 s, Realtime 3 s after registration). Then the function is
redeployed to serve {k1, k2}, and later {k2}. The URL served the new set
3 s after each redeploy call, in both phases. Times count from that moment.

| phase | side | full run 1 (600 s) |
|---|---|---|
| add: JWKS {k1, k2} | PostgREST | k2 never accepted: `401 {"code":"PGRST301","details":"No suitable key was found to decode the JWT",...}` on every tick; k1 accepted on every tick |
| | Storage | k2 never accepted: `400 {"statusCode":"403","error":"Unauthorized","message":"Key for the EdDSA algorithm must be one of type CryptoKey, KeyObject, or JSON Web Key. Received an instance of Uint8Array","code":"AccessDenied"}`; k1 accepted throughout |
| | Realtime | k2 never accepted: `JwtSignerError: Failed to generate JWT signer for key ID (kid) "<k2>", check your JWT secret or JWKS configuration`; k1 accepted throughout |
| | integration | `resolved_jwks` held k1 only, read every 5th tick over the whole phase |
| remove: JWKS {k2} | all three | k1 still accepted at 603 s on every side; k2 still refused with the same answers as the add phase |
| | integration | `resolved_jwks` still held k1 only |

The 30 s smoke showed the same on every side in both phases.

So for a `jwks_url` issuer, all three verifiers kept the key set from
registration time. A key the IdP adds is refused, and a key the IdP removes
is still accepted, for the whole of each phase (add 601 s, remove 603 s; n = 1). That matches key-rotation R02
for an `oidc_issuer_url` issuer. Re-reading of the JWKS later than 600 s
was not probed.

Re-register (smoke only, n = 1): the integration was deleted and the same
jwks_url registered again, and `resolved_jwks` then held k2 only. Polled from
the register call:

| side | k2 | k1 |
|---|---|---|
| PostgREST | accepted from 7 s | refused from 7 s (`PGRST301` "No suitable key was found") |
| Realtime | accepted on the first probe | refused on the first probe (`JwtSignerError ... "<k1>"`) |
| Storage | still refused when the 180 s budget ran out | still accepted when the budget ran out |

So in the one run of it, Storage kept the old key set for more than 180 s
after the re-register while PostgREST and Realtime changed within 7 s. When
Storage would have caught up was not measured.

The re-register step in full run 1 threw `The object is in an invalid
state.` That is WebSocket `send()` on a socket that was not open, so the
Realtime socket closed around the delete and re-register (inference: the
closure was not recorded). The tree now guards the send, catches a
Realtime probe that throws, and lists every socket reopen in the TPA08z row.
That fix ran on 2026-10-26 (below).

### What TPA07/TPA08 do not settle

- TPA08 round 2, so the rotation phases are n = 1 at 600 s.
- How long Storage takes to drop the old key after a re-register (over 180 s,
  n = 1), and whether a re-register closes open Realtime sockets.
- Whether the verifiers re-read a `jwks_url` later than 600 s, or when they
  meet an unknown kid. The phases ran 601 s and 603 s; R02 polled 20 min.
- A mixed JWKS (ES256 and Ed25519 in one issuer's set), an Ed25519 key with
  `alg` omitted, and an `oidc_issuer_url` Ed25519 issuer: not run.
- One project, one region, one Pro org.

Cost: one Micro project, 10:32 to about 11:35 UTC (created through the
Management API, deleted when the session ended).

## 2026-10-26 - TPA08 rerun: three more rotation rounds, and what a re-register does

One throwaway Micro project in a Pro org, ap-southeast-1, created through the
Management API and deleted at 07:50 UTC. Lab commit a151662 plus the
uncommitted tree (TPA07/TPA08 as written on 2026-10-23; for runs B and C,
also the instrument change below). Vantage: a laptop in Singapore, with
other agents running live work from the same machine; the times below are
tick-resolution (about 6 s), and `pmset -g log` shows no sleep between
05:43 and 07:51 UTC. Tokens carry a 3600 s TTL and no round ran longer
than about 2130 s, so no refusal below is an expiry.

| run | shape | artifact |
|---|---|---|
| A | 2 rounds; add and remove phases of up to 600 s, then a re-register polled up to 900 s | `out/2026-10-26/run-2026-10-26T05-43-47-289Z.json` |
| B | 1 round; 60 s add and remove phases, then the same re-register | `out/2026-10-26/run-2026-10-26T06-56-32-970Z.json` |
| C | 1 round; 600 s phases, then the same re-register | `out/2026-10-26/run-2026-10-26T07-14-34-517Z.json` |

Instrument change between A and B: the re-register rows now list every
distinct answer per token, and a Realtime probe that reached no verifier
(`no_socket`, or the probe threw) is counted apart instead of as a refusal.
In run A, Realtime's first k1 answer after each re-register was `no_socket
socket did not open`, and the module recorded it as k1 refused at 6 s; the
later k1 probes there were not accepted, but their answers were not kept.

### Add and remove phases

Every round matched 2026-10-23 full run 1 on every side: with JWKS {k1, k2}
k2 was never accepted (A r1 605 s, A r2 601 s, C 603 s, B 61 s), with JWKS
{k2} k1 was still accepted at the end (A r1 604 s, A r2 601 s, C 601 s, B
61 s), and `resolved_jwks` held k1 only throughout. Refusals of k2 were the
same three texts as on 2026-10-23. With that run, the phase result is n = 4
at about 600 s per phase.

### Re-register (delete the integration, register the same jwks_url)

Seconds count from the register call; each re-register was polled for 902
to 905 s. After every one, the integration read back with `resolved_jwks`
holding k2 only (runs B and C also listed exactly one integration).

| run (phases before it) | PostgREST | Storage | Realtime |
|---|---|---|---|
| A r1 (605 s + 604 s) | k1 refused from 6 s; k2 never accepted in 903 s | k2 accepted from 6 s; k1 accepted for all 903 s | k2 accepted from 6 s; k1 not accepted from 6 s (first answer `no_socket`) |
| A r2 (601 s + 601 s) | k1 refused from 6 s; k2 never accepted in 905 s | k2 never accepted; k1 accepted for all 905 s | k2 accepted from 6 s; k1 not accepted from 6 s (first answer `no_socket`) |
| B (61 s + 61 s) | k2 accepted and k1 refused from 6 s | k2 accepted from 6 s; k1 accepted for all 902 s | k2 accepted from 6 s; k1 refused from 8 s |
| C (603 s + 601 s) | k1 refused from 6 s; k2 never accepted in 902 s | k2 never accepted; k1 accepted for all 902 s | k2 accepted from 6 s; k1 refused from 8 s |

Answers, verbatim, where runs B and C recorded them:

- PostgREST, both tokens, every non-accepting answer in C: `401
  {"code":"PGRST301","details":"No suitable key was found to decode the
  JWT","hint":null,"message":"No suitable key or wrong key type"}`.
- Storage, k2 in C (the only answer, for 902 s): `400
  {"statusCode":"403","error":"Unauthorized","message":"\"alg\" (Algorithm)
  Header Parameter value not allowed","code":"AccessDenied"}`. Before the
  re-register (every add and remove phase) Storage refused k2 with the
  unknown-kid text `Key for the EdDSA algorithm must be one of type
  CryptoKey, KeyObject, or JSON Web Key. Received an instance of
  Uint8Array`.
- Realtime, k1 in B and C: `JwtSignerError: Failed to generate JWT signer
  for key ID (kid) "<k1>", check your JWT secret or JWKS configuration`.

So, after a re-register:

- Realtime moved to the new key set within 8 s in all four runs here and
  in the 2026-10-23 smoke.
- PostgREST moved within 6 s after short phases (B, and 7 s in the
  2026-10-23 smoke after 30 s phases). After 600 s phases (A r1, A r2, C) it
  refused the old key from 6 s and the new key for the whole 902 to 905 s:
  no token from this issuer was accepted on PostgREST for 15 minutes, while
  the integration listed k2. Two readings, not separated here: the time
  between the first registration and the re-register matters, or the
  outcome varies by chance. n = 3 against n = 2.
- Storage kept accepting the old key for the whole budget in all four
  (and past 180 s in the 2026-10-23 smoke). It accepted the new key from
  6 s in two (A r1, B) and refused it throughout in two (A r2, C).

The Realtime socket the prober held open was closed by the server with code
1012 at 05:44:07, 06:04:29, 06:19:30, 06:19:36 and 06:39:51 (A), 06:58:57
(B), and 07:14:54, 07:35:05 and 07:35:11 UTC (C). Those times line up with
the module's register and delete calls by the phase schedule (inference:
the calls' own times were not logged). Close code 1006 also arrived three
times mid-poll, not next to an integration change (B 07:12:50; C 07:42:38,
07:42:47).

### Not run

- Re-register polling past 905 s: when PostgREST starts accepting the new
  key after a 600 s wait, and when Storage drops the old key.
- The probe that separates the two PostgREST readings: a re-register after
  600 s with no JWKS change at all, and short and long waits alternated on
  one project.
- Other levers: a second re-register, a different `jwks_url`, a project
  restart, PostgREST's schema/config reload.
- A mixed JWKS (ES256 and Ed25519 in one issuer's set), an Ed25519 key with
  `alg` omitted, and an `oidc_issuer_url` Ed25519 issuer.
- Any other region, plan or compute size; one project per day so far.

Cost: one Micro project, 05:43 to 07:50 UTC.
