# sso-authentik - RUNLOG

Plan: `PLAN.md` (prep, 2026-12-21; its prior-art ledger is the ledger for this
run). This file records runs only.

## Run 1 - SC0, 2026-12-21: SigAlg of the self-hosted AuthnRequest

Arm: SC0 only. No authentik, no hosted project, no cloud spend, no IdP of any
kind: the IdP is an invented metadata document (throwaway self-signed
certificate, `entityID` `https://idp.example.com/sc0`, one HTTP-Redirect
`SingleSignOnService`, NameIDFormat emailAddress) that nothing contacts.

Vantage: Docker Desktop host (Apple silicon), requests to the stack's gateway
at `127.0.0.1:8000`. Stack: `experiments/self-hosted-defaults` fixture at
supabase/supabase commit `8617532ae1a41571d5d557cd24c6f5f2565d9230`
(`make stack`, `make pull up LAYERS=saml`; the SAML override file from SD06e,
`GOTRUE_SAML_ENABLED=true` and `GOTRUE_SAML_PRIVATE_KEY`). `API_EXTERNAL_URL`
is `http://localhost:8000/auth/v1`.

Image tags observed (`docker compose ps`): `supabase/gotrue:v2.196.0`,
`supabase/postgres:17.6.1.136`, `envoyproxy/envoy:v1.39.1`.

n: 2 requests, one per SP key (leg a: 2048-bit RSA, leg b: 4096-bit RSA). Each
leg registers one provider (`POST /auth/v1/admin/sso/providers` with the secret
key, 201), calls `POST /auth/v1/sso {domain, skip_http_redirect: true}` with
the publishable key (200, body key `url`), parses the URL, then deletes the
provider (200). One request per leg shows the value, not a distribution; the
value is a constant in code (below), which is why n=2 answers the question.

### Measured

| item | leg a (2048-bit key) | leg b (4096-bit key) |
|---|---|---|
| binding | HTTP-Redirect: the URL is the IdP's `SingleSignOnService` Location with the signature in the query string; the AuthnRequest's `ProtocolBinding` (for the response) is HTTP-POST | same |
| query parameter order | `SAMLRequest`, `RelayState`, `SigAlg`, `Signature` | same |
| `SigAlg` | `http://www.w3.org/2000/09/xmldsig#rsa-sha1` | `http://www.w3.org/2000/09/xmldsig#rsa-sha1` |
| `Signature` | present, base64 length 344 (256 bytes) | present, base64 length 684 (512 bytes) |
| `RelayState` | a UUID | a UUID |
| embedded `<Signature>` element in the AuthnRequest XML | none | none |

Decoded AuthnRequest (raw DEFLATE, then base64), leg a:

- root `samlp:AuthnRequest`, `Version` 2.0
- `ID` `id-` plus 40 hex characters, new per request
- `IssueInstant` the request time in UTC (leg a had milliseconds, leg b whole seconds; one sample each, not explained)
- `Destination` the IdP's `SingleSignOnService` Location
- `AssertionConsumerServiceURL` `http://localhost:8000/auth/v1/sso/saml/acs`
- `ProtocolBinding` `urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST`
- `saml:Issuer` `http://localhost:8000/auth/v1/sso/saml/metadata`, `Format` `urn:oasis:names:tc:SAML:2.0:nameid-format:entity`
- `samlp:NameIDPolicy` `Format` `urn:oasis:names:tc:SAML:2.0:nameid-format:persistent`, `AllowCreate` true, although the invented IdP metadata listed emailAddress as its NameIDFormat

Leg b's request had the same element and attribute values apart from `ID` and `IssueInstant`.

### What the source says (read 2026-12-21, `gh api` at the cited commits)

- supabase/auth tag `v2.196.0` = commit `0204331ca41a5b49f076b6fa3dc6c0d20b996590` (the image tag this stack ran), `internal/api/saml.go` `newSAMLServiceProvider`: calls crewjam/saml `samlsp.DefaultServiceProvider(samlsp.Options{... SignRequest: true ...})` and sets `AuthnNameIDFormat = saml.PersistentNameIDFormat`. `SignRequest` is the literal `true`; no config field feeds it.
- same commit, `internal/api/sso.go` `SingleSignOn`: `MakeAuthenticationRequest(..., HTTPRedirectBinding, HTTPPostBinding)`, then `authnRequest.Redirect(relayState, serviceProvider)`. The request's NameIDPolicy format is overwritten only when the stored SAML provider row has a non-nil `NameIDFormat`; otherwise it stays persistent.
- same commit, `go.mod`: `github.com/crewjam/saml v0.4.14`, no `replace` for it (the only `replace` is a godotenv fork).
- crewjam/saml tag `v0.4.14` = commit `b07b16cf83c4171d16da4d85608cb827f183cd79`, `samlsp/new.go` `DefaultServiceProvider`: `signatureMethod := dsig.RSASHA1SignatureMethod; if !opts.SignRequest { signatureMethod = "" }`. SHA-1 is the library's fixed choice whenever signing is on.
- crewjam/saml `v0.4.14`, `service_provider.go`: `Redirect` appends `SigAlg` = `sp.SignatureMethod` and signs the query with it. The code accepts rsa-sha1, rsa-sha256 and rsa-sha512 for `SignatureMethod`, but Auth's `newSAMLServiceProvider` never sets it beyond the `DefaultServiceProvider` value.
- supabase/auth `internal/conf/saml.go` `SAMLConfiguration` fields: `Enabled`, `PrivateKey`, `PrivateKeyNext`, `AllowEncryptedAssertions`, `RelayStateValidityPeriod`, `ExternalURL`, `RateLimitAssertion`. None selects a signature algorithm. The private key must be RSA, exponent 65537, at least 2048 bits.
- SP metadata (`saml.go`): `AuthnRequestsSigned = nil` on every SPSSODescriptor, with a comment that the IdP-initiated flow can only sign the assertion. So the SP metadata does not declare signed requests, yet every SP-initiated request is signed.

Docs were not searched for an algorithm setting in this run; the source is the
finding. A doc that says otherwise would contradict this measurement.

### The "setting that might change the algorithm" repeat

The source shows no such setting. The one input that touches signing, the SP
key, was varied: 2048-bit versus 4096-bit RSA. `SigAlg` stayed rsa-sha1; only
the signature length followed the key size. `GOTRUE_SAML_PRIVATE_KEY_NEXT`
(key rotation) was not run: the source has `PrivateKey` and `PrivateKeyNext`
as two keys on the same signing path (read, not measured).

### Not covered by this run

- Whether an IdP accepts, verifies or ignores an rsa-sha1 Redirect-binding signature (SG4 and SC5; needs authentik).
- Hosted-platform Auth (SA0): the hosted service's Auth version and any platform-side behaviour are unmeasured. Same code is likely, not shown.
- A real IdP, the assertion side, and SC1-SC6.

### Against PLAN.md

- Contradiction 1 (SigAlg readable without authentik) is confirmed: the value needed no reachable IdP.
- PLAN.md SA0 and SC0 say "`SigAlg` value if present". It is present and it is rsa-sha1. SG4 and SC5 are therefore a question about a SHA-1 signature; many IdPs and security policies treat SHA-1 as legacy (a general statement, not tested here).
- The AuthnRequest's NameIDPolicy is `persistent` by default. PLAN.md's authentik provider setting `default_name_id_policy` (email) will not match what Supabase asks for unless the Supabase provider row has a `NameIDFormat`. How the admin API sets it was not read in this run; check the provider-registration schema before SC1 and SA1 and add it to those rows.
- PLAN.md SC0 "Compare with SA0: same Auth code path or not" cannot be answered until SA0 runs.

### Teardown

Providers deleted after each leg (200 both). `make clean` removed the stack and
`work/stack`; `docker ps -a` shows no leftover containers. The generated SAML
keys and the invented-IdP certificate were in a temporary directory, removed.

## Run 2 - SC1, SC2, SC4 on the self-hosted fixture, 2026-12-21: app-user sign-in through authentik

Arm: SC1 (register the IdP), SC2 (SAML sign-in), SC4 (OIDC sign-in), on the
`experiments/self-hosted-defaults` fixture (same pin and image tags as Run 1:
`supabase/gotrue:v2.196.0`), `make stack`, `make pull up LAYERS=saml`.
Vantage: Docker Desktop host (Apple silicon), gateway at `localhost:8000`,
IdP reached over the public internet. IdP: the owner's authentik, version
2026.11.1 (`/admin/version/`). Acceptance from work-supabase-lab#425: a normal
authentik login yields a Supabase session, then `GET /auth/v1/user` with it.
No token, cookie, password or SAML response was printed or stored; the driver
logs paths, statuses and challenge names only.

Fixture note: the SAML layer needs `SAML_PRIVATE_KEY` as base64 DER PKCS#1.
`openssl rsa -traditional` does not exist in macOS LibreSSL 3.3.6 and yields an
empty key (Auth then crash-loops with "SAML private key not in PKCS#1 format");
`openssl genrsa 2048 | openssl rsa -outform DER | base64` works there.

IdP objects:

- SAML: provider and application `supabase-fixture-saml`, declared in the
  IdP's blueprint (work-supabase-lab#428). ACS
  `http://localhost:8000/auth/v1/sso/saml/acs`, audience the fixture's SP
  entity ID `http://localhost:8000/auth/v1/sso/saml/metadata`, HTTP-POST
  binding, signed assertion, signed response off, `default_name_id_policy`
  persistent, no NameID mapping, `verification_kp` null (request signatures not
  checked). Mappings: the managed Email, Name and Groups mappings plus a
  `department` mapping that returns `None` when the user has no department
  (authentik then omits the attribute).
- OIDC: runtime objects `pvlab-sso-oidc-fixture` (confidential OAuth2
  provider, redirect `http://localhost:8000/auth/v1/callback`, scopes openid,
  profile, email, plus a `department` scope mapping), application bound to the
  test-user group.
- Users `pvlab-sso-alice` (department sales), `pvlab-sso-bob` (finance),
  `pvlab-sso-carol` (none), emails on `pvlab-sso.test` (RFC 2606 reserved, no
  mailbox), in a group that is the only binding on both applications.

Driver: `lib/authentik.ts` (cookie jar; flow UIs completed through
`/api/v3/flows/executor/<slug>/`), `lib/signin.ts` (one sign-in plus
`GET /auth/v1/user`), offline tests `lib/authentik.test.ts` (5 pass).
Measured executor shape: a POST answers 302 back to the executor; the next GET
returns the next challenge; a finished flow answers the GET with a 302 and then
an `xak-flow-redirect` to the provider. Default authentication flow seen:
`ak-stage-identification`, then `ak-stage-password`; the implicit-consent
authorization flow added no challenge.

### Measured

| step | result |
|---|---|
| SC1 register by `metadata_url` (`POST /auth/v1/admin/sso/providers`, secret key) | 201. The IdP metadata URL answers 302 to an API download URL; Auth followed it and stored the XML (`metadata_xml` present), `entity_id` taken from the metadata, `attribute_mapping` echoed, `name_id_format` null |
| SC2 SAML, alice / bob / carol (n=1 each, plus bob again through the CLI) | `POST /auth/v1/sso` 200 -> IdP accepted the rsa-sha1 HTTP-Redirect AuthnRequest (unverified, `verification_kp` null) -> login -> auto-post form -> ACS 302 with a session. `GET /auth/v1/user` 200 for all; `app_metadata.provider` `sso:<provider id>`; `user_metadata.custom_claims` `{department: sales / finance / "none", groups: [<group>]}`; carol's `"none"` is the Supabase `attribute_mapping` default applied to an omitted attribute; JWT `amr` `[{method: "sso/saml", provider: <provider id>}]` |
| SC4 OIDC create (`POST /auth/v1/admin/custom-providers`, `provider_type: oidc`, identifier `custom:ak`) | 201, discovery resolved |
| SC4 first sign-in | the IdP refused `/application/o/authorize/` with `invalid_request` "The request is otherwise malformed" before any login, for every parameter combination tried. Cause: an OAuth2 provider created through the API without `grant_types` gets `[]`; the IdP's blueprint-made providers set `[authorization_code, refresh_token]`. Setting them fixed it. An IdP-side setup error, not a Supabase one |
| SC4 second sign-in, IdP's managed email scope | login and code exchange passed; `/auth/v1/callback` 302 with `error=server_error` "Error sending confirmation email". The managed authentik email scope returns `email_verified: False` (expression read from the API), so Auth treats the user as unconfirmed and mails a confirmation; the fixture has no mail host (`lookup supabase-mail: no such host`). A self-hosted stack without SMTP fails the first OIDC sign-in from a default authentik provider this way |
| SC4 third sign-in, email scope replaced by one returning `email_verified: True` | session for alice, bob, carol; `GET /auth/v1/user` 200; `provider` `custom:ak`; `amr` `[{method: "oauth"}]`; no `custom_claims` (the `department` claim was dropped) |
| SC4 with `custom_claims_allowlist: ["department"]` (`PUT .../custom-providers/custom:ak`, 200) | alice `custom_claims.department` sales; carol `department: null` (an OIDC claim set to `None` is sent as null, unlike the SAML attribute, which is omitted); matches AU01 (claims reach `custom_claims` only with the allowlist) and adds the no-allowlist case AU01 did not run |
| same email over both protocols | two `auth.users` rows per email (one SSO user, one `custom:ak` user), no linking, read with psql in the db container |

### Not covered by this run

- The homelab-cluster stack leg of work-supabase-lab#425: registering the IdP there needs
  the stack's private admin routes (cluster or port-forward), not reachable
  from this host today.
- SC3 (RLS on the claim, forgeability, staleness), SC5, SG4, the hosted SA arms.
- One sign-in per user and protocol: these are pass/fail behaviours, not timings.

### State left running

The fixture stack is up; the IdP objects above stay for the homelab-cluster leg and SC3.
Teardown list: runtime `pvlab-sso-*` objects (OIDC provider, application,
two scope mappings, three users); the blueprint objects stay.

## Run 3 - SC3 forgeability part (SA5 on self-hosted), 2026-12-21

Same fixture, IdP and users as Run 2. `lib/signin.ts ... --forge finance`:
after the sign-in, the signed-in user calls `PUT /auth/v1/user` with
`{data: {custom_claims: {department: "finance"}}}`, then refreshes its session.
alice (IdP department sales), n=2 over SAML, n=1 over OIDC.

| step | SAML user (`sso:<id>`) | OIDC user (`custom:ak`, allowlist on) |
|---|---|---|
| `PUT /auth/v1/user` by the user itself | 200, response `custom_claims` `{department: finance}` | 200, same |
| `auth.users.raw_user_meta_data` after the PUT (psql) | `finance` | not read for this leg |
| `auth.identities.identity_data` after the PUT | `sales` (unchanged) | `sales` (unchanged) |
| refreshed access token `user_metadata.custom_claims` | `{department: finance}`, 200 | not run |
| next IdP sign-in, no forge | `GET /auth/v1/user` `custom_claims.department` back to `sales`; `raw_user_meta_data` `sales` | back to `sales` |

So on self-hosted Auth v2.196.0 a mapped SAML attribute in
`user_metadata.custom_claims` is user-writable and reaches newly issued JWTs
until the user signs in through the IdP again. An RLS policy on
`auth.jwt()->'user_metadata'->'custom_claims'` is forgeable in that window.
`auth.identities.identity_data` kept the IdP value, which is the input SA6's
security-definer variant reads (that variant itself not run). The RLS query
(SC3 rows through PostgREST) and staleness (SA7) were not run. Hosted (SA5)
not run; same code is likely, not shown.

## Run 4 - SC3 RLS rows, SA6, SA7, SG4 on the self-hosted fixture, 2026-12-21

Same fixture, IdP and users as Runs 2-3. The fixture was taken down
(`make down` removes the database) and brought back, so the SSO provider was
re-registered (new provider id) and the OIDC provider re-created with
`custom_claims_allowlist: ["department"]` from the start. All reads through
the gateway with the publishable key and each user's own session
(`lib/signin.ts ... --rest`, `--forge`, `--hook`, `--provider-id`,
`--tamper-signature`). n=1 per cell: pass/fail behaviour, not timings.

Schema (psql as `postgres`): `public.dept_docs` and an identical
`public.dept_docs_idp`, rows sales x2, finance x1, none x1, RLS on, `select`
granted to `authenticated`.

- policy A on `dept_docs` (PLAN SA3): `(auth.jwt()->'user_metadata'->'custom_claims'->>'department') = department`
- policy B on `dept_docs_idp` (PLAN SA6): `(select public.sso_department()) = department`, where
  `public.sso_department()` is `security definer`, `search_path ''`, and returns
  `identity_data->'custom_claims'->>'department'` from the caller's newest
  `auth.identities` row with provider `sso:%` or `custom:%`; execute revoked from
  `public` and `anon`.

### SC3 / SA3: rows per department (departments of the rows returned)

| caller | policy A (JWT claim) | policy B (identity_data) |
|---|---|---|
| anon (publishable key, no session) | `[]` | `[]` |
| SAML alice (sales) | sales, sales | sales, sales |
| SAML bob (finance) | finance | finance |
| SAML carol (no attribute, mapping default `none`) | none | none |
| OIDC alice (allowlist on) | sales, sales | sales, sales |
| OIDC carol (claim sent as null) | `[]` | `[]` |

OIDC has no per-attribute default like the SAML `attribute_mapping`, so a user
without the attribute matches no department rows.

### SA5 / SA6: forged claim against both policies

alice, `PUT /auth/v1/user {data: {custom_claims: {department: "finance"}}}`, then
a refresh-token grant, then REST with the refreshed token:

| protocol | refreshed JWT claim | policy A | policy B |
|---|---|---|---|
| SAML | finance | finance (forged rows returned) | sales, sales |
| OIDC | finance | finance (forged rows returned) | sales, sales |

The JWT-claim policy follows the forged value on both protocols; the
`identity_data` policy does not. The next IdP sign-in reset the claim (seen
again here: the SA7 runs below started from sales).

### SA7: staleness after an IdP-side change

alice signed in as sales; between sign-in and refresh, her department was set
to finance at the IdP (`PATCH /core/users/<pk>/ attributes`, `--hook`); then a
refresh-token grant; then a fresh IdP sign-in; the attribute was set back to
sales after each protocol.

| protocol | refreshed JWT claim | A / B after refresh | after a fresh sign-in |
|---|---|---|---|
| SAML | sales (stale) | sales / sales | claim finance; A finance, B finance |
| OIDC | sales (stale) | sales / sales | claim finance; A finance, B finance |

A refresh does not contact the IdP: a department change reaches the JWT and
`identity_data` only at the user's next IdP sign-in, so on this stack a
revoked or moved user keeps the old department for as long as refresh tokens
keep the session alive. Session lifetime settings were not varied.

### SG4 / SC5: does authentik check the rsa-sha1 request signature

Setup: the fixture's SP certificate (from `/auth/v1/sso/saml/metadata`, CN
"SAML 2.0 Certificate for localhost") imported into authentik without a key
(`pvlab-sso-sp-cert`); a second SAML provider and application
(`pvlab-sso-saml-verify`, same ACS and audience) with `verification_kp` set to
it; registered on the fixture as a second SSO provider (domain
`pvlab-sso-verify.test`) and selected with `provider_id` in `POST /auth/v1/sso`.
The blueprint provider (`verification_kp` null) is the control. "Tampered" =
one character of the `Signature` query parameter changed.

| request | verifying provider | non-verifying provider (control) |
|---|---|---|
| valid rsa-sha1 signature | accepted; login; ACS session; `/user` 200 | accepted (Runs 2-4) |
| tampered signature | not refused at the SSO endpoint (302 to the login flow); after the password step the provider endpoint answered 400 and authentik logged `configuration_error` "Failed to verify signature"; no SAML response | accepted; ACS session; `/user` 200 (alice, then bob through the CLI) |

So authentik 2026.11.1 accepts Supabase's rsa-sha1 HTTP-Redirect signature when
it verifies; with no verification certificate (authentik's default) it ignores
request signatures, so the signature that Auth always adds (Run 1) protects
nothing on that side. With verification on, the check runs after the user has
authenticated, not before.

### Not covered

- Hosted Auth for every row above (SA arms, work-supabase-lab#429).
- Claim parity on the homelab stack (work-supabase-lab#434).
- Session lifetime or time-box settings in SA7; SA4 negative controls and
  IdP-initiated login; SA8 response/assertion signing variants.

## Run 5 - SA7b offboarding on the self-hosted fixture, 2026-12-21

Same fixture, IdP and users as Run 4. alice signed in; between sign-in and a
refresh-token grant, one action ran (`lib/signin.ts ... --hook`); then REST
with the refreshed token. n=1 per cell. Admin calls used the secret key
against `/auth/v1/admin/users/{id}`; the first attempt at the admin rows is
discarded (the id lookup matched two SSO users, one per SAML provider, so no
admin call was made: curl exit 3, HTTP 000).

| action between sign-in and refresh | refresh | REST after refresh | fresh IdP sign-in afterwards |
|---|---|---|---|
| authentik: deactivate the user (SAML) | 200, claims unchanged | 200, sales rows | refused at the IdP password stage |
| authentik: deactivate the user (OIDC) | 200, claims unchanged | 200, sales rows | refused at the IdP password stage |
| Supabase admin: `ban_duration: 24h` (SAML user), 200 | 400 | not reached | not run (unbanned after, 200) |
| Supabase admin: delete the user (SAML user), 200 | 400 | not reached | accepted: a new user is created and gets sales rows |

Deactivating a user at the IdP does not end their Supabase session: refresh
keeps working because it never contacts the IdP (as SA7). A ban or delete on
the Supabase side makes the next refresh fail; a delete alone does not stop
the user, because the next IdP sign-in creates a new user. Offboarding needs
both sides: block at the IdP, and ban or delete (or sign out) in Supabase.

Not covered: whether the access token issued before the ban or delete keeps
working at REST until its `exp` (not measured; PostgREST checks the JWT, not
the session row); `auth.admin.signOut`; session time-box settings; hosted.

### Run 5 addendum - the access token issued before a ban or delete

Same procedure, plus a REST read with the sign-in access token after the
admin action (`old-token-after-hook`). `JWT_EXPIRY=3600` on this stack. n=1 each.

| admin action (200) | REST with the pre-issued access token | refresh |
|---|---|---|
| ban 24h | 200, sales rows | 400 |
| delete user | 200, sales rows | 400 |

The access token keeps working at REST after the user is banned or deleted,
until its `exp` (up to an hour here): PostgREST checks the JWT signature and
claims, not the session or user row. Offboarding therefore takes effect at
the next refresh, so the worst case is the JWT lifetime. A shorter
`JWT_EXPIRY`, or an RLS check against `auth.sessions`/`auth.users`, narrows
it (neither measured).

### Run 4 policy and function definitions (read back 2026-12-21)

Read from the fixture database with `pg_policies` and `pg_get_functiondef`,
so later write-ups quote these instead of the prose description above:

```sql
create policy jwt_claim on public.dept_docs
  for select to authenticated
  using ((auth.jwt()->'user_metadata'->'custom_claims'->>'department') = department);

create or replace function public.sso_department() returns text
language sql stable security definer set search_path = ''
as $$
  select i.identity_data->'custom_claims'->>'department'
  from auth.identities i
  where i.user_id = (select auth.uid())
    and (i.provider like 'sso:%' or i.provider like 'custom:%')
  order by i.last_sign_in_at desc nulls last
  limit 1
$$;
revoke all on function public.sso_department() from public, anon;
grant execute on function public.sso_department() to authenticated;

create policy idp_claim on public.dept_docs_idp
  for select to authenticated
  using ((select public.sso_department()) = department);
```

## Run 6 - hosted SA arms and the hosted vs self-hosted matrix, 2026-12-21 (work-supabase-lab#429)

Arm: SA0, SA1, SA2, SA3, SA5, SA6, SA7, SA7b on one throwaway project in the
Team lab org (Micro, ap-southeast-1, `ss-sso-*`), created and deleted the same
sitting by `lib/hosted.ts up` / `down`. Same IdP (authentik 2026.11.1), same
users (`pvlab-sso-alice` sales, `-bob` finance, `-carol` no attribute), same
attribute mapping, same OIDC client (`pvlab-sso-oidc-fixture`, hosted callback
added for the run and removed after), same schema and policies as Run 4 (the
`SCHEMA` constant in `lib/hosted.ts` is the Run 4 read-back), same driver
(`lib/signin.ts`). The IdP SAML provider for the hosted ACS
(`pvlab-sso-hosted-saml`) is a copy of the fixture's blueprint provider with
only ACS and audience changed. n=1 per cell: pass/fail behaviour, not timings.

Harness step (`lib/hosted.ts up`): project healthy 14 s after create;
`PATCH config/auth {saml_enabled: true, site_url}` 200, settled in
`/auth/v1/settings` after 6 s; SAML provider registered with
`POST /v1/projects/{ref}/config/auth/sso/providers` (metadata URL, 201: the
302 to the IdP's download URL was followed, `metadata_xml` stored,
`name_id_format` null); custom OIDC via `POST /auth/v1/admin/custom-providers`
with the secret key (201; the v1 and v2 Management API specs have no
custom-provider route, read 2026-12-21; v0 not read).

First sign-in batch discarded: zsh passed an unquoted `$R` (the `--rest` flags)
as one argument, so no REST lines printed, and the reset of alice's
department after the SA7 SAML row failed, so the SA7 OIDC row started with
alice already in finance. Re-run under bash from a reset (alice back to sales
at the IdP, then a fresh sign-in on each protocol).

### Matrix: hosted vs self-hosted, same IdP and steps

Self-hosted = the `self-hosted-defaults` fixture, supabase/supabase pin
`8617532`, Runs 1-5. "source" = read in supabase/auth at the cited tag, not
measured.

| row | hosted (Team, Run 6) | self-hosted fixture (Runs 1-5) |
|---|---|---|
| Auth version | `v2.200.0` (`/auth/v1/health`) | `v2.196.0` (image tag) |
| SAML enable path | `PATCH /v1/projects/{ref}/config/auth {saml_enabled: true}`, 200, live in 6 s; no key handling (platform-managed SP key) | env `GOTRUE_SAML_ENABLED` + `GOTRUE_SAML_PRIVATE_KEY` (base64 DER PKCS#1) and a container restart |
| provider registration | Mgmt API `POST .../config/auth/sso/providers`, metadata URL followed through the IdP's 302, 201 | `POST /auth/v1/admin/sso/providers` with the secret key, same result (Run 2) |
| SP metadata `AuthnRequestsSigned` | absent | absent (source: nil) |
| AuthnRequest | HTTP-Redirect; params `SAMLRequest, RelayState, SigAlg, Signature`; `SigAlg` rsa-sha1; signature 344 b64 chars (2048-bit key); no embedded `<Signature>`; ProtocolBinding HTTP-POST; NameIDPolicy persistent | identical (Run 1, 2048-bit leg) |
| SAML sign-in alice/bob/carol | session; `provider` `sso:<id>`; `custom_claims` sales / finance / `"none"` (mapping default) + `groups`; `amr` `sso/saml` with provider id | identical (Run 2) |
| OIDC sign-in (`custom:ak`, allowlist `department`) | session; alice `department` sales; carol `department: null`; `amr` `oauth` | identical (Runs 2, 4) |
| `custom_oauth_enabled` in `GET config/auth` | `false`, yet `custom:ak` created and signed users in | not applicable (no Management API config on self-hosted) |
| custom OIDC provider cap | `custom_oauth_max_providers` 3 on create, 32767 after the SAML-enable PATCH; 5 more created with no refusal (6 in total) | no cap read (self-hosted config has no Mgmt value; not measured) |
| RLS rows, JWT-claim policy A | alice sales x2, bob finance, carol none, OIDC carol `[]`, anon `[]` | identical (Run 4) |
| RLS rows, `identity_data` policy B | same as A | identical (Run 4) |
| SA5 forge `PUT /auth/v1/user custom_claims.department=finance` + refresh | SAML and OIDC: PUT 200, refreshed JWT finance, policy A returns finance rows, policy B sales; the next IdP sign-in (the SA7 reset sign-in) showed `custom_claims.department` sales again; `identity_data` itself not read on hosted | identical (Run 4) |
| SA7 IdP department change, then refresh | old token and refreshed JWT stay sales on both policies; next IdP sign-in gives finance on both (SAML and OIDC) | identical (Run 4) |
| SA7b IdP deactivate mid-session | old token REST 200, refresh 200 claims unchanged, REST 200; fresh IdP sign-in refused at the password stage (SAML and OIDC) | identical (Run 5) |
| SA7b Supabase ban 24h / delete | pre-issued token REST 200 (sales rows) when read right after either (not read again near `exp`); refresh 400; after delete the next IdP sign-in creates a new user with sales rows | identical (Run 5 and addendum) |
| JWT expiry | `jwt_exp` 3600 | `JWT_EXPIRY` 3600 |
| rate limits (config values, not exercised) | `GET config/auth`: `rate_limit_email_sent` 2, `token_refresh` 150, `verify` 30, `otp` 30, `anonymous_users` 30, `web3` 30; no SSO or SAML-assertion limit in the response | compose sets no `RATE_LIMIT` vars, so source defaults (v2.196.0 `internal/conf`): email 30, token refresh 150, verify 30, otp 30, sso 30, SAML assertion 15 |
| audit log entries | `audit_log_disable_postgres: true`; `auth.audit_log_entries` 0 rows after more than 20 sign-ins plus forges, bans and deletes (matches the lab key fact: the in-database copy is off by default and the Mgmt API cannot switch it on) | source default `AuditLog.DisablePostgres` false, so entries go to the table; not counted on the fixture |
| session settings | `sessions_timebox` 0, `sessions_inactivity_timeout` 0, refresh rotation on | not read |

Result: on every behaviour row the hosted project matched the self-hosted
fixture, including both security findings: a JWT-claim RLS policy on
`user_metadata.custom_claims` follows a value the user writes, and offboarding takes effect at the next refresh, with the pre-issued access token still accepted right after (expected until `exp`, not read then). The differences are operational: Auth version, the enable and
registration path, the custom-provider cap read-back and enable flag, the
email rate limit default, and where audit entries land.

The admin calls in the SA7b hooks ran inside `signin.ts --hook`, which prints
only the hook's exit code (0); the refresh 400 after each and the unban 200
show the ban and delete took effect.

### Not covered

- SA4 (IdP-side negative controls, IdP-initiated), SA8 (response/assertion
  signing variants), SA1b (`dedicated_scope`), SG4 against the hosted SP key.
- Rate limits were read from config, not exercised; Auth log lines for audit
  events were not queried (logs query rejected the table name in this sitting).
- The dashboard org SSO (SB, work-supabase-lab#433) and the homelab stack
  (work-supabase-lab#434).

### Teardown

`lib/hosted.ts down`: project DELETE 200, `ss-` list empty 20 s later; IdP
app and provider deleted (204, search count 0); the OIDC provider's
redirect URIs back to the fixture callback only; alice active, department
sales.

## Run 7 - hosted SA4, SA8, SA1b, SG4 and exercised rate limits, 2026-12-21 (work-supabase-lab#436)

Arm: one throwaway project in the Team lab org (Micro, ap-southeast-1,
`ss-sso-*`, Auth `v2.200.0`), created by `lib/hosted.ts up` and deleted by
`down` in the same sitting (09:03-09:15 UTC). Same IdP (authentik 2026.11.1),
users, attribute mapping and driver as Run 6. New harness verbs: `variant`
(SA8), `erin` and `idp <user> email=` (SA4), `signin.ts saml-idp` (SA4
IdP-initiated), `verify` (SG4), `scoped` (SA1b), `ratelimit`, and `logs`, which
now reads Auth lines through the shared `logsQuery` helper (`from logs where
source = 'auth_logs'`; Run 6's `auth_logs` table name is refused on the
unified endpoint). Baseline before the arms: alice SP-initiated, session,
`custom_claims.department` sales, REST `dept_docs` `["sales","sales"]`. n=1
per cell. Prior art: AU04 (lab-signed Responses, no real IdP) already showed
IdP-initiated accepted, unsigned refused and an out-of-domain email accepted;
this run repeats those with a real IdP and adds the rest.

### SA4 - IdP-side controls

| control | result |
|---|---|
| a. IdP user in no group (`pvlab-sso-erin`; the application's only binding is the `supabase-sso-users` group) | refused by authentik after the password step: "Permission denied" page, no SAML Response, Supabase never contacted. So the group binding is the gate; an application with no binding was not tried |
| b. email changed at the IdP (`alice@` -> `alice.renamed@`, same domain) | same Supabase user (id unchanged, keyed by the persistent NameID); `auth.identities.identity_data.email` followed the IdP; `auth.users.email` and `GET /auth/v1/user` email stayed `alice@` |
| b2. email changed to a domain outside the provider's `domains` | signed in as the same user, same split (identity_data updated, `auth.users.email` unchanged); matches AU04 |
| c. IdP-initiated (`/application/saml/<slug>/sso/binding/init/`, empty RelayState) | accepted: ACS 302 to `site_url` with a session, same user and claims as SP-initiated, REST rows sales |

So a user renamed at the IdP keeps the old email in `auth.users` and in the
session's `email`; an app that keys on `auth.users.email` or on the JWT `email`
claim sees the old address, while `identity_data` has the new one. The email
was restored at the IdP and a final sign-in put identity_data back.

### SA8 - IdP signing variants (bob, provider `pvlab-sso-hosted-saml`)

| sign_response | sign_assertion | signature / digest | result |
|---|---|---|---|
| true | false | rsa-sha256 / sha256 | session |
| true | true | rsa-sha256 / sha256 | session |
| false | true (blueprint default) | rsa-sha1 / sha1 | session |
| false | true | rsa-sha384 / sha384 | session |
| false | true | rsa-sha512 / sha512 | session |
| false | true | rsa-sha256 / sha1 | session |
| true | false | rsa-sha1 / sha1 | session |
| false | false | rsa-sha256 / sha256 | refused: ACS 303, `error=invalid_request`, description "SAML Assertion is not valid" followed by the Response XML |

The Auth log line for the refusal names the cause that the HTTP description
does not: `400: SAML Assertion is not valid ... signature element not present`
(AU04 found the HTTP descriptions indistinguishable; the log separates them).
Hosted Auth accepted SHA-1 signatures and SHA-1 digests from the IdP. ECDSA and
DSA enums were not tried (the IdP signing key is RSA). Provider restored to
false/true, rsa-sha256/sha256.

### SG4 on hosted - does authentik check the request signature against the hosted SP key

The hosted SP certificate from `/auth/v1/sso/saml/metadata` (CN "SAML 2.0
Certificate for <ref>.supabase.co", not-after 2170-01-01; the element carries
an `xmlns` attribute, which the first regex missed) imported into authentik as
`pvlab-sso-hosted-sp-cert`; provider and app `pvlab-sso-hosted-verify` with
`verification_kp` set to it, registered as a second hosted provider (domain
`pvlab-sso-verify.test`), selected with `provider_id`.

| request | verifying provider |
|---|---|
| valid rsa-sha1 signature | accepted; ACS session; `/user` 200 |
| tampered signature | 302 into the login flow; after the password step the provider endpoint answered 400; authentik event `configuration_error` "Failed to verify signature"; no Response |
| tampered, on the non-verifying provider (control) | accepted; session |

Same as the fixture (Run 4): the hosted SP signs with rsa-sha1, authentik
verifies it when given the cert, and ignores it by default.

### SA1b - `dedicated_scope: true`

Registration (`POST .../config/auth/sso/providers` with `dedicated_scope:
true`, domain `pvlab-sso-scoped.test`) 201, `saml.dedicated_scope` true in the
response and in `GET .../sso/providers/{id}`.

| read or sign-in | result |
|---|---|
| `GET /auth/v1/sso/<scoped-id>/saml/metadata` | 200; entityID and ACS are `/auth/v1/sso/<scoped-id>/saml/metadata` and `.../saml/acs`; same certificate as the shared metadata |
| `GET /auth/v1/sso/<shared-provider-id>/saml/metadata` | 404 `sso_provider_not_found` "SSO provider does not use a dedicated scope" |
| IdP provider still set to the shared ACS and audience, SP-initiated | refused by authentik before the password step: `configuration_error` "The ACS URL in the request does not match the ACS URL configured on the provider" (the AuthnRequest carries the scoped ACS) |
| IdP provider on the scoped ACS and audience, SP-initiated | session, provider `sso:<scoped-id>`, claims as usual |
| the shared provider at the same time | session (unaffected) |
| IdP-initiated on the scoped provider | session, ACS log path `/sso/<scoped-id>/saml/acs` |
| IdP-initiated from the scoped provider's IdP app pointed at the shared ACS and audience | refused: ACS 303 `server_error` "SSO Provider does not have a SAML connection at this ACS URL" |

So a scoped provider is reachable only at its own ACS, and the IdP must be
configured after the Supabase provider exists (the URLs contain its id). One
side effect seen in `auth.users`: alice signed in through three providers in
this run and has three users with the same email, one per `sso:<id>` (no
linking across SSO providers).

### Rate limits, exercised

`lib/hosted.ts ratelimit` from one client IP, sequential requests. First burst
at 09:07 (after this sitting's sign-ins, so not a clean window): SSO 26 x 200
then 429; ACS 19 then 429. Clean burst at 09:14:12 after 6.5 min idle:

| endpoint | allowed before the first 429 | 429 body | 4 s later |
|---|---|---|---|
| `POST /auth/v1/sso` (40 sent in 3 s) | 30 | `over_request_rate_limit` "Request rate limit reached" | still 429 |
| `POST /auth/v1/sso/saml/acs`, junk `SAMLResponse` (25 sent in 1 s; each 303 `invalid_request` until limited) | 20 | same | still 429 |

`GET config/auth` exposes neither limit (Run 6). 30 matches the source default
for SSO (`v2.196.0 internal/conf`, Run 6 row); the ACS allowed 20, above that
row's source default of 15, so the hosted value differs from that default or
the bucket counts differently (not resolved: the refill window and whether the
key is per IP were not measured). The ACS limit counts failed assertions too.

### Not covered

- ECDSA/DSA signing (RSA key only); encrypted assertions; an application with
  no binding at the IdP; a shared provider's Response posted to a scoped ACS.
- Rate-limit refill window and keying (IP vs other); email, OTP and refresh
  limits not exercised.
- SB dashboard org SSO (work-supabase-lab#433), homelab stack (#434).

### Teardown

`lib/hosted.ts down` at 09:15: project DELETE 200, `ss-` list empty 20 s
later; IdP apps and providers `pvlab-sso-hosted-saml`, `-verify`, `-scoped`,
the hosted SP cert and `pvlab-sso-erin` deleted (204; search counts 0); OIDC
redirect URIs back to the fixture callback only; alice active, email
`alice@pvlab-sso.test`, department sales.

## Run 8 - SB: organization dashboard SSO on the Team lab org, 2026-12-21 (work-supabase-lab#433, #385)

Operator: the owner signed in as the org Owner (non-SSO, password) in a CDP
Chrome profile; the agent drove the dashboard through it from SB1b on
(`tools/dashboard-driver` plus small Playwright probes kept local-only) and
read members and entitlements through the Management API. A second, empty
profile was used for the SP-initiated sign-in. IdP: authentik 2026.11.1, app
and provider `pvlab-sso-dash` (copy of the fixture blueprint provider, group
binding `supabase-sso-users`); users `pvlab-sso-alice`, `-bob`, and
`pvlab-sso-dave` created for this run. Times UTC. n=1 per cell.

SB0 (09:33): org on the Team plan; entitlements `auth.platform.sso` true,
`security.audit_logs_days` 62, `audit_log_drains` true; members: Owner
(non-SSO) and Administrator (the owner's work account, `is_sso_user: true`
from a different SSO provider). No projects in the org.

### SB1 - the form

- Offered on Team. Toggles: Enable Single Sign-On, Enable SP-initiated login,
  Automatically add users to organization on sign up. Email Domains appears
  only with SP-initiated on; the default role selector (Owner, Administrator,
  Developer, Read-only, No-access; default Developer) only with auto-join on.
- Metadata by URL or uploaded file. Attribute mapping: email required;
  user_name, first_name, last_name optional; presets GSuite, Azure, Okta.
- Advanced settings holds one field, "ID-JAG Issuer" ("Required for
  enterprise-managed MCP authorization").
- The form never shows the SP values. The docs give a single platform SP,
  confirmed live: entity ID `https://alt.supabase.io/auth/v1/sso/saml/metadata`,
  ACS `https://alt.supabase.io/auth/v1/sso/saml/acs` (the IdP was set to these).
- Created 09:39:48 with uploaded metadata, IdP-initiated only, auto-join off.
  Every later save was refused client-side ("Please provide either a metadata
  XML URL or upload a metadata XML file") until the metadata was supplied
  again: the form does not reload an uploaded file. The 10:03 save therefore
  also switched the source to the metadata URL; the stored record then held
  both `metadata_xml_url` and `metadata_xml_file`.
- No domain verification: `pvlab-sso.test` (unverifiable `.test`) saved at
  10:08:21 with no DNS or ownership step.

Settings as stored (PUT response body, 10:08): `enabled`, `domains`,
`metadata_xml_url`, `metadata_xml_file`, `email_mapping`, `user_name_mapping`,
`first_name_mapping`, `last_name_mapping`, `join_org_on_signup_enabled`,
`join_org_on_signup_role`. The platform route
`/platform/organizations/{slug}/sso` refuses a PAT (401 "Unsupported access
token"); no v1/v2 route exists (plan read).

### SB3/SB4 - sign-ins and auto-join

| step | result |
|---|---|
| SB3 10:02, auto-join off, alice IdP-initiated (headless driver) | ACS 302 to `https://app.supabase.com/` with a session; user `sso:<org provider id>`; `custom_claims` `sb_sso_auto_join_org_enabled: false`, `sb_sso_auto_join_org_role: "Developer"`; no org membership |
| 10:03:25 auto-join on, role Read-only | claims on the next sign-ins: `sb_sso_auto_join_org_enabled: true`, role `Read-only`, `sb_sso_auto_join_org_slugs: [<org>]` |
| SB4 dave IdP-initiated, sign-in only | session; still not a member; `GET /platform/profile` 404 "User's profile not found", orgs `[]` |
| dave `POST /platform/profile` (what the dashboard does on first visit) 10:04:28 | 201; dave is a member, role Read-only; `GET /platform/organizations` lists only this org |
| owner changes dave to Developer (dashboard Team page, PATCH 200, 10:07) then dave signs in again (profile and orgs read) | role stays Developer: auto-join did not re-apply the default role on that path (a full dashboard page load as dave was not done) |
| bob SP-initiated from `supabase.com/dashboard/sign-in-sso` (10:09-10:12) | hCaptcha challenge first (a human solved it); then authentik login; landed on `/dashboard/organizations` showing only this org; member, Read-only. A direct `POST https://alt.supabase.io/auth/v1/sso {domain}` is refused 400 `captcha_failed` |

The membership is created at profile creation, not at the SAML sign-in.

### SB2 - organization audit log (#385)

Read in the dashboard (Organization settings, Audit Logs; no API) at 10:05
and 10:19. Each event is listed three times with the same timestamp.

| edit (UTC) | audit entry |
|---|---|
| create 09:39:48 | "Create the organization's SSO Provider", POST `/platform/organizations/:slug/sso`, 201 |
| auto-join on, role, metadata URL 10:03:25 | "Update the organization's SSO Provider", PUT, 200 |
| SP-initiated on, domain added 10:08:21 | "Update the organization's SSO Provider", PUT, 200 |
| member role change 10:07:00 | "Assign organization member with new role", PATCH `/platform/organizations/:slug/members/:gotrue_id`, 200 |
| provider deleted 10:18:36 | "Delete the organization's SSO Provider", DELETE, 200 |
| auto-join of dave 10:04:28, bob 10:12, and the removal of three members at the delete | no entry |
| SSO sign-ins | no entry |

Every SSO entry has Metadata "-": actor, method, route, status and time are
recorded, the changed values are not, so the log shows that the SSO config
changed but not what changed (default, auto-join, role, domains look the
same). Control in the same window: Run 7's project calls (17:04-17:14 SGT,
including "Deletes the given project" and "Get project api keys" with
metadata `{"reveal":"true"}`).

### Management API gates met on the way

`PATCH /v2/organizations/{slug}/members/{id}/roles` and
`POST /v2/organizations/{slug}/members/invitations` both answered 402
`payment_required` "This feature requires the Enterprise organization plan"
on this Team org; the same changes went through the dashboard (platform
routes) with 200/201.

### SB7 - teardown

Members before: Owner (non-SSO), Administrator (SSO, other provider), dave
(SSO, Developer), bob (SSO, Read-only). The delete dialog said "3
organization members who authenticate via SSO will be permanently removed"
and required typing the first domain. Deleted 10:18:33 (DELETE 200). Members
after: the Owner only. So deletion removes every member flagged as an SSO
user, including one whose SSO comes from a different provider. The owner
chose this in advance; the work account was re-invited as Administrator from
the dashboard (POST invitations 201) for the owner to accept. Org projects 0
before and after. IdP app, provider and `pvlab-sso-dave` deleted (204, search
0); both CDP browsers stopped.

### Not covered

- SB5 (one email with a password account and an SSO account) and SB6 (invite
  types that allow or require SSO), carded.
- Whether a full dashboard visit by an existing member re-applies the
  auto-join role; Enterprise-only behaviours (no Enterprise org in the lab).

## Run 9 - MG: fold an SSO user into an older password user by direct auth-table writes, hosted, 2026-12-30

Arm: one throwaway project in the Team lab org (Micro, ap-southeast-1,
`ss-sso-*`, Auth `v2.201.0`), created by `lib/hosted.ts up` and deleted by
`down` in the same sitting. Same IdP (authentik), users and
attribute mapping as Runs 6-7; driver `lib/merge.ts` (`run` for MG0-MG3,
`hook` for MG4). n=1 per cell.
Logs (local only): `~/.local/state/agent-work/sso-428/run9/`.

Question: with one SAML provider per tenant, a person who had a password
account before their tenant's SSO was set up ends up with two `auth.users`
rows for one email (no linking for SSO accounts, per the identity-linking
docs). Can the app fold the SSO user into the older user with SQL in one
transaction, and what follows from each step?

Prior art cited, not re-run: identity-transfer IT01d (a direct
`auth.identities` rewrite is followed by Auth on the next sign-in, the user
row untouched); AGENTS.md `users_email_partial_key` fact; AU06 (2026-12-28:
hook input names the provider, hook runs only on create); sso-authentik Run 6
SA7b (ban/delete: refresh refused, pre-issued token still accepted at REST);
supabase/auth source at `7912aac` (`models/linking.go`
`DetermineAccountLinking`: an existing identity is found by provider and
NameID, then `FindUserByID(identity.user_id)`; `FindUserByEmailAndAudience`
filters `is_sso_user = false`; `is_sso_user` also gates `PUT /user`
password/email/phone, one-time-token verify and passkey registration).

### MG0 - setup and inventory

| read | result |
|---|---|
| role of Management API SQL | `postgres` (current and session user) |
| `postgres` grants | `SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER` on `auth.users`, `auth.identities`, `auth.sessions`, `auth.refresh_tokens` |
| FKs to `auth.users` | `identities`, `mfa_factors`, `mfa_recovery_code_sets`, `oauth_authorizations`, `oauth_consents`, `one_time_tokens`, `sessions`, `webauthn_challenges`, `webauthn_credentials` (all on delete cascade); `scim_users` (set null) |
| user-id columns with no FK (auth, storage) | `auth.flow_state.user_id`, `auth.refresh_tokens.user_id` (varchar), `storage.buckets.owner`/`owner_id`, `storage.objects.owner`/`owner_id`, `storage.s3_multipart_uploads.owner_id`, `storage.s3_multipart_uploads_parts.owner_id` |
| `users_email_partial_key` | `UNIQUE (email) WHERE (is_sso_user = false)` |
| alice, bob before | each: password user (admin API, `email_confirm`; identity `email`; `is_sso_user` false) + SSO user from a first SAML sign-in (identity `sso:<id>`, `is_sso_user` true); one session each |

### MG1-MG3 - two merges, then the same checks

Merge A (alice), one transaction: identity `sso:<id>` `user_id` -> password
user; delete the password user's `email` identity; `is_sso_user = true` and
`raw_app_meta_data.provider = sso:<id>` on it; `banned_until = now() + 100
years` on the SSO user; delete both users' `auth.sessions`. Merge B (bob):
the identity move, the ban and the session delete only (email identity kept,
flag left false). Both committed.

| check | A (flag set, email identity deleted) | B (email identity kept, flag false) |
|---|---|---|
| old SSO access token, `GET /auth/v1/user` | 403 `session_not_found` | 403 `session_not_found` |
| old SSO access token, REST RPC `auth.uid()` | 200, the OLD SSO user id | 200, the old SSO user id |
| old password access token, REST | 200, password user id | 200 |
| old refresh tokens (both) | 400 `refresh_token_not_found` | same |
| next SAML sign-in | session for the password user (sub = its id); `app_metadata` provider `sso:<id>`, providers recomputed to `[sso:<id>]` (they stayed `[email]` until this sign-in) | session for the password user; provider stays `email`, providers `[email, sso:<id>]` |
| `GET /user` with that session | identities `[sso:<id>]` | `[email, sso:<id>]` |
| password grant, old password | 400 `invalid_credentials` (hash still stored) | 200 |
| `PUT /user {password}` from the SSO session | 422 `user_sso_managed` | 200 |
| admin `generate_link magiclink` for the email | 200, type `signup`: a NEW user (`is_sso_user` false, identity `email`); `/verify` of that link gave a session for the new user | 200, type `magiclink`, the merged user; `/verify` session for it |
| admin `generate_link recovery` | 200, resolved to the new duplicate user | the merged user |
| admin create user, same email | 422 `email_exists` (the duplicate from the magic link held the email by then; so this row does not show the email was free, the magic-link row does) | 422 `email_exists` |
| delete the banned SSO user (admin) | 200; next SAML sign-in still the password user | same |

So the identity row decides which user a SAML sign-in opens: moving it is
enough, and Auth then treats that user as the SSO account. Setting
`is_sso_user` turns the email paths away from the merged user: password
sign-in fails, and a magic link or OTP sign-up for the same email creates a
new password user, which is the duplicate the merge set out to remove.
Deleting sessions ends refresh, but access tokens already issued keep
working at REST (and anything else that only checks the JWT) until `exp`
(`jwt_exp` 3600 on this project, Run 6); only Auth's own endpoints check the
session.

### MG4 - a Before User Created hook against the duplicate

Hook (Postgres function): refuse when the email's domain is in
`auth.sso_domains` and `app_metadata.provider` does not start with `sso:`.
The magic-link duplicate from MG3 deleted first.

| call | result | hook input provider |
|---|---|---|
| admin `generate_link magiclink`, alice@ (SSO domain) | 403 with the hook's message | `email` |
| `POST /otp` `create_user: true`, alice@ | 403, same | `email` |
| `POST /signup` zed@ (SSO domain) | 403, same | `email` |
| control: admin `generate_link signup`, other domain | 200, user created | `email` (allowed) |
| control: first SAML sign-in carol@ | session, new SSO user | `sso:<id>` (allowed) |
| merged alice SAML sign-in | session for the merged (former password) user | not called |

The hook stops the email-path duplicate without blocking first-time SSO
users. It does not run for `POST /auth/v1/admin/users` (source: no hook call
in `admin.go` at `7912aac`; not exercised with the hook on).

### Not covered

- `banned_until = 'infinity'` (used a 100-year interval); MFA factors or
  passkeys on the password user before a merge (whether an SSO session then
  meets an AAL2 requirement); Storage objects or app tables owned by the SSO
  user id; PKCE flows in flight at merge time (`flow_state.user_id`); SCIM.
- Enterprise plan (no Enterprise org in the lab); local CLI stack (SAML off
  there, AU06 note).
- Access-token acceptance near `exp`.

### Teardown

`lib/hosted.ts down`: project DELETE 200, `ss-`/`au-` project list empty 20 s
later; IdP app and provider `pvlab-sso-hosted-saml` deleted (204); OIDC
redirect for the hosted callback removed (200).
