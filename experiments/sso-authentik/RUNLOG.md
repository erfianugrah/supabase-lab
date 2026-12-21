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
