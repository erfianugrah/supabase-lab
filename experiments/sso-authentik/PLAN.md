# experiments/sso-authentik - PLAN

Status: prep only (2026-12-21). Nothing in this plan has been run: no project
created, no org SSO switched on, no authentik write call made. The authentik
API token this plan needs was returning 403 when the plan was written, so the
first step of every arm is the token check (G0).

Questions, by arm:

- **SA**: project-level SAML for app users. Does a real IdP's SAML assertion
  (authentik) sign a user into a Supabase project, does an IdP attribute
  (`department`) reach the user's JWT, and does an RLS policy on it return
  different rows per department over REST? What `SigAlg` does the AuthnRequest
  carry (work-supabase-lab#338, first item)?
- **SB**: organization dashboard SSO on the Team lab org. Do SSO configuration
  edits appear in the organization audit log (work-supabase-lab#385), what role
  does auto-join give, what happens to one email in two orgs, what does a
  non-SSO invitation do (work-supabase-lab#334, org-SSO bullet)?
- **SC**: self-hosted Supabase against the same authentik, SAML and OIDC
  (work-supabase-lab#425): GoTrue env config, admin API registration, the same
  department claim.

## Prior-art ledger (searched 2026-12-21)

| store | hits | what it settles |
|---|---|---|
| supabase-lab AGENTS.md key facts | auth-providers block (AU04), self-hosted-defaults block (SD06), governed-starter-kit (SSO auto-join, not run), terraform-provider TP05 | see rows below |
| supabase-lab RUNLOGs | auth-providers AU04; replica-routing RR07m; self-hosted-defaults SD06d-f; terraform-provider TP05; governed-starter-kit 2026-11-06; audit-integrity A07, A13, A16 | same |
| lexicanum | reference/supabase-auth-providers (AU04 published), reference/supabase-self-hosted-defaults (SD06 published), guides/supabase-tenant-consolidation (SSO identities "not exercised") | same, published |
| session history (memledger, messages and ledger) | messages: tooling noise only; ledger: today's planning session only | no earlier SSO run |
| board (`vkctl match` "authentik", "SAML SSO") | the cards this plan serves, plus the token card | no earlier plan |
| Supabase docs (docs.erfi.io, read 2026-12-21) | auth-sso-saml, self-hosted-saml-sso, platform/sso, self-hosted-custom-oauth-providers | doc claims to test, below |
| authentik docs and live OpenAPI (https://<authentik>/api/v3/schema/ served without a token, version 2026.11.1, read 2026-12-21) | SAML provider, property mappings, API object shapes | object list below |
| Notion, Slack, Linear, customer threads | not searched: this plan is customer-neutral and lab-only | - |

Already measured (cite, do not re-run unless the platform changed):

- **SAML SSO provider from metadata XML, valid sign-in, replay, five refusals,
  other-domain email, IdP-initiated Response**: auth-providers AU04, 2026-10-10,
  Pro org. The IdP was the test (xml-crypto in a bun container), never
  reachable from Supabase. Reusable as the harness for the assertion side:
  `experiments/auth-providers/lib/saml-idp.mjs`, `tests/au04-saml-canary.ts`.
- **SAML through a custom-host Worker, SAML user reads RLS-scoped rows
  (`auth.uid()` = the SAML user, 0 foreign rows, `app_metadata.provider`
  `sso:<uuid>`)**: replica-routing RR07m, 2026-10-28, Pro org, lab IdP.
- **SAML entitlement**: `auth.saml_2` true on pro and team, false on free;
  `auth.platform.sso` (dashboard SSO) true on team only: terraform-provider
  TP05, 2026-12-16 (4 orgs, defaults, overrides not excluded). An earlier
  note in iap-lockdown RUNLOG saw `saml_enabled=false` "on this tier".
- **Management API surface**: v1 carries per-project SSO provider CRUD (5 ops)
  and no organization-level SSO operation; v2 invitations 402 on a Team org:
  TP05, 2026-12-16. Re-read 2026-12-21 for this plan: v1 and v2 OpenAPI
  documents have no SSO or audit path except `/v1/projects/{ref}/config/auth/sso/providers[/{provider_id}]`
  (GET, POST on the collection); the v0 document (fetched without a PAT, HTTP
  200) lists only `/v0/auth/{ref}/config` and `/v0/auth/{ref}/invite` among
  auth paths. So org SSO configuration and the org audit log have no API in
  any of the three documents; SB is operator-driven in the dashboard.
- **The platform audit log has no API path** (0 of 115 `/v1` paths): audit-integrity
  A07b. A `PATCH config/auth` is audited with actor, role, method, description,
  status, target, timestamp and no payload (A13, 2026-09-08); A16 (2026-12-09)
  extended that to password reset, network restrictions and log drains and
  reads the Dashboard by operator, via `PVLAB_AUDIT_OBSERVED`. Team plan keeps
  62 days (`security.audit_logs_days`, A07); Pro has no platform audit log.
- **Self-hosted SAML plumbing**: SD06d-f, 2026-10-23 (pin 8617532): SAML off gives 404
  `saml_provider_disabled` at `/auth/v1/sso/saml/metadata`; on (override file
  `experiments/self-hosted-defaults/compose/docker-compose.saml.yml`, 2048-bit
  RSA key) metadata entityID and ACS are `<API_EXTERNAL_URL>/sso/saml/{metadata,acs}`,
  the ACS needs no apikey, an invented IdP registered with the secret key
  yields a `SAMLRequest` redirect. A real IdP assertion was not exercised.
- **Not measured anywhere** (new work here): SigAlg of the AuthnRequest (the
  string does not occur in AU04, RR07 or SD06 code or RUNLOGs; AU04 parsed
  only `SAMLRequest` and `RelayState`); a metadata URL fetch from a real IdP
  (AU04 "not measured: metadata URL fetch and refresh"); `attribute_mapping`
  beyond email and `sub`; a department attribute in the JWT and RLS on it; a
  real vendor IdP (AU04, RR07m caveat); dashboard SSO edits in the audit log
  (audit-integrity Run 8 open item); auto-join backend role (dashboard source
  read only, governed-starter-kit 2026-11-06); a real IdP assertion against
  self-hosted GoTrue; self-hosted custom OIDC provider against a real IdP
  (AU01 covers the hosted route with a lab issuer only).

## Contradictions with the board cards

1. work-supabase-lab#338 lists the SigAlg capture among authentik-blocked
   work. It is not: the AuthnRequest is produced by Supabase before any IdP is
   involved. `POST /auth/v1/sso` with `skip_http_redirect: true` returns the
   IdP redirect URL; with HTTP-Redirect binding the signature parameters
   (`SigAlg`, `Signature`) are query parameters of that URL. SC0 (self-hosted,
   no cloud, no authentik) and SA0 (any provider registered from metadata XML,
   the AU04 rig) can read it. Only the "does the IdP accept it" half needs
   authentik (SG4).
2. The card says AU04 "reads the request". It reads the request ID only.
3. work-supabase-lab#334 lists "non-SSO invite enabling a project transfer" as
   untested. The docs now describe an invitation-type choice ("requires SSO" or
   "allows non-SSO sign-in") and say auto-join applies on every sign-in. Both
   are doc claims to test (SB), not facts.
4. The Supabase docs call dashboard SSO a Team and Enterprise feature; the
   governed-starter-kit RUNLOG notes pricing is self-inconsistent for Team
   (card yes, table "Contact Us"). TP05 shows the Team lab org has the
   `auth.platform.sso` entitlement; whether the dashboard form works on it is
   what SB1 measures.
5. The docs say attribute mapping puts custom attributes in
   `user_metadata.custom_claims`. `user_metadata` is writable by the user
   (`PUT /auth/v1/user {data}`), and the advisor flags policies reading it
   (advisor-coverage F33). A department RLS policy on that path may be
   forgeable; SA5 measures it. This is new relative to the card text.

## Authentik objects (API, base `https://<authentik>/api/v3`)

Verified against the live OpenAPI document (2026.11.1) on 2026-12-21: paths and
required fields. Values marked "recalled" are authentik defaults not read this
session: resolve them with a GET before use.

All created objects are named with the prefix `pvlab-sso-` so teardown can find
them. Token needs rights to create and delete all of these (a superuser
service account is simplest).

| object | call | fields that matter |
|---|---|---|
| token check (G0) | `GET /core/users/me/` | 200 expected; `GET /admin/version/` for the version |
| signing keypair | `GET /crypto/certificatekeypairs/?name=<authentik self-signed>` (recalled name "authentik Self-signed Certificate") | uuid used as `signing_kp`; if absent `POST /crypto/certificatekeypairs/` with `name`, `certificate_data`, `key_data` |
| SP signing cert (SG4 only) | `POST /crypto/certificatekeypairs/` | `name`, `certificate_data` (the `X509Certificate` from the SP metadata at `<project or stack>/auth/v1/sso/saml/metadata`), no `key_data`; used as the provider's `verification_kp` |
| authorization flow | `GET /flows/instances/?slug=default-provider-authorization-implicit-consent` (recalled slug) | uuid for `authorization_flow` |
| invalidation flow | `GET /flows/instances/?slug=default-provider-invalidation-flow` (recalled slug) | uuid for `invalidation_flow` |
| groups | `POST /core/groups/` | `name` (`pvlab-sso-sales`, `pvlab-sso-finance`); optional, SA2 uses user attributes first, groups second |
| users | `POST /core/users/` then `POST /core/users/{id}/set_password/` | `username`, `name`, `email` (`<name>@<lab domain>`), `is_active`, `groups`, `attributes` (`{"department": "sales"}` ...), `type: internal`, `path` |
| department mapping | `POST /propertymappings/provider/saml/` | `name`, `saml_name: "department"`, `friendly_name`, `expression`: `return request.user.attributes.get("department", "")` (the docs' mapping expression form, `request.user`) |
| default mappings | `GET /propertymappings/provider/saml/?search=authentik default SAML Mapping` | uuids of "Email", "Name", "Groups" (names doc-verified); Email attribute name is `http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress`, Groups is `http://schemas.xmlsoap.org/claims/Group` |
| SAML provider | `POST /providers/saml/` | required: `name`, `acs_url`, `authorization_flow`, `invalidation_flow`. Set: `audience` (= SP entity ID), `sp_binding: "post"` (enum redirect or post), `signing_kp`, `sign_assertion: true`, `sign_response` (SA variants), `property_mappings` [email, name, department, groups], `default_name_id_policy` (email address URN), `verification_kp` (SG4 only, null otherwise) |
| application | `POST /core/applications/` | `name`, `slug` (`pvlab-sso-app`), `provider` (the provider pk); no policy bindings, so every authentik user may use it (recalled default, SA4 checks with a user outside the groups) |
| IdP metadata | `GET /providers/saml/{id}/metadata/?download` (also public at `/application/saml/<slug>/metadata/`) | the URL Supabase fetches in SA1 (metadata URL path) |
| OIDC provider (SC only) | `POST /providers/oauth2/` + `POST /propertymappings/provider/scope/` | `name`, `authorization_flow`, `invalidation_flow`, `client_type: confidential`, `redirect_uris` (the stack's `/auth/v1/callback`), `property_mappings` incl. a scope mapping returning `{"department": ...}` |
| events (read) | `GET /events/events/?ordering=-created&action=...` | to read why authentik refused a request, SG4 |
| teardown | `DELETE /core/applications/{slug}/`, `/providers/saml/{id}/`, `/providers/oauth2/{id}/`, `/propertymappings/provider/saml/{pm_uuid}/`, `/core/users/{id}/`, `/core/groups/{uuid}/`, `/crypto/certificatekeypairs/{uuid}/` (only the one SG4 created) | reverse order of creation; list by `search=pvlab-sso-` first and delete only matches |

Driving the IdP login without a browser (G2): the SP-initiated request goes to
authentik as a redirect carrying `SAMLRequest`; follow it with a cookie jar,
complete the default authentication flow through `GET/POST /flows/executor/{flow_slug}/`
(identification stage, then password stage; challenge JSON, recalled shape:
verify on first run), then follow to the provider's endpoint
(`/application/saml/<slug>/`), which returns an HTML form auto-posting
`SAMLResponse` and `RelayState` to the ACS. Parse the form and POST it to the
ACS exactly as AU04's `postAcs` does. Fallback if the flow executor resists:
headless Chromium in the Playwright container AU02 already uses.

Authentik reaches Supabase only over the browser; Supabase reaches authentik
only for the metadata URL fetch. So the authentik host must be reachable from
Supabase's Auth servers (public HTTPS: it is) and the ACS URL must be reachable
from the machine driving the browser (any, for hosted; localhost for SC).

## SG - shared setup (once per sitting)

- **G0** token: `sx AUTHENTIK_TOKEN -- curl -H "Authorization: Bearer $AUTHENTIK_TOKEN" $AK/api/v3/core/users/me/`
  must give 200. Pass condition for starting; otherwise stop and report. Also
  record the authentik version (`/admin/version/`).
- **G1** users and mapping, created once, reused by SA and SC: users
  `pvlab-sso-alice` (department sales), `pvlab-sso-bob` (finance),
  `pvlab-sso-carol` (no department attribute), emails on a lab-controlled
  domain; the department mapping; the default mappings looked up.
- **G2** the login driver (above), written as a helper in this experiment's
  `lib/` and unit-tested offline against recorded flow responses.
- **G3** record `$AK` as `AUTHENTIK_URL` in `experiment.tfvars` equivalent
  (env, not tfvars: no OpenTofu state here, self-provisioning like
  auth-providers).
- **G4** (SigAlg, needs authentik) re-run the SA login with the provider's
  `verification_kp` set to the SP cert: authentik then validates the
  AuthnRequest signature. Three outcomes to record: accepted, refused (read the
  authentik event for the reason), or the provider ignores the signature for
  this binding. Compare with `verification_kp` null (AuthnRequest accepted
  unverified).

## SA - project-level SAML, department claim, RLS

Plan: Team (the lab Team org, `PVLAB_ORG_TEAM`, read as `ctx.orgs.team`). The
question is generic (an app on a Team-plan project with an enterprise IdP), so
the arm runs where that setup would. Legs the lab cannot mirror: a vendor IdP
other than authentik; a customer-owned IdP behind a corporate network.

Self-provisioning, like auth-providers: the module creates an `ss-*` project
via `provisionProject` (`experiments/auth-providers/lib/rig.ts`), deletes it in
`finally`. Team-org micro. Same-day deletion, `make sweep` lists leftovers
(`ss-` prefix).

| id | steps | pass / record |
|---|---|---|
| SA0 | project up; `PATCH /v1/projects/{ref}/config/auth {saml_enabled: true, site_url}`, wait for `saml_enabled` true in `/auth/v1/settings`; fetch SP metadata `GET /auth/v1/sso/saml/metadata`; register a throwaway provider from inline metadata XML (the AU04 metadata) with `POST /v1/projects/{ref}/config/auth/sso/providers`; `POST /auth/v1/sso {domain, skip_http_redirect: true}`; parse the redirect URL | record every query parameter name; `SigAlg` value if present; whether `Signature` is present; decoded AuthnRequest: `Destination`, `AssertionConsumerServiceURL`, `NameIDPolicy`, an embedded `<Signature>` element if any (POST-style signing); then delete that provider. Answers the SigAlg half of #338 without authentik. Team plan entitlement `auth.saml_2` is true, so `saml_enabled` should patch: a refusal here is itself a finding |
| SA1 | create the authentik SAML provider and application (G1 objects) with `acs_url` = `https://<ref>.supabase.co/auth/v1/sso/saml/acs`, `audience` = the SP entity ID from SA0 (`https://<ref>.supabase.co/auth/v1/sso/saml/metadata`), `sp_binding: post`; then register it with Supabase by metadata URL: `POST /v1/projects/{ref}/config/auth/sso/providers {type: saml, metadata_url: https://<authentik>/application/saml/pvlab-sso-app/metadata/, domains: [<lab domain>], attribute_mapping: {keys: {email: {name: <email URN>}, department: {name: "department", default: "none"}, groups: {name: <Group URN>, array: true}}}}` | 201 and response keys; the stored `saml.metadata_url` and entity ID; whether `GET .../sso/providers/{id}` returns the attribute mapping; metadata URL fetch from a real IdP is new (AU04 not measured). Optional variant `dedicated_scope: true` (spec field read 2026-12-21, not measured anywhere): the SP entity ID and ACS change to the provider-scoped URLs; authentik provider must then be created after Supabase gives them, so run it as SA1b with a second authentik provider |
| SA2 | sign in alice, bob, carol: `POST /auth/v1/sso {domain, skip_http_redirect}` -> drive authentik login (G2) -> ACS POST -> session | per user: status, `app_metadata.provider` = `sso:<uuid>`, `user_metadata` and `user_metadata.custom_claims` as returned by `GET /auth/v1/user`, JWT payload keys (`amr` includes `sso/saml` with the provider id: docs claim, to confirm), `auth.identities.identity_data` and `auth.users.raw_user_meta_data` via the Management API SQL endpoint (read as `postgres`). Expectation to test (docs): `custom_claims.department` = sales / finance / "none" |
| SA3 | RLS: table `public.dept_docs(id, department, title)` with rows for sales, finance, none; policy `using ((auth.jwt()->'user_metadata'->'custom_claims'->>'department') = department)` for `authenticated`; seed via `postgres`; query `GET /rest/v1/dept_docs` with each user's access token and the publishable key | rows per user; alice sees only sales, bob only finance, carol only the "none" rows (or none); unauthenticated 0; a REST call with the SAML user's token but a manipulated claim is covered by SA5 |
| SA4 | negative controls on the IdP side: a user outside any binding (no groups) still signs in or is refused by authentik (record which: it tells whether "application with no bindings" is open); an assertion for a user with a changed email; IdP-initiated sign-in at `/application/saml/pvlab-sso-app/init/` (AU04 saw IdP-initiated accepted with the lab IdP; here the IdP is real) | outcome per control; the ACS response for an IdP-initiated flow |
| SA5 | forgeability: as alice, `PUT /auth/v1/user {data: {custom_claims: {department: "finance"}}}`, refresh the session, repeat SA3; then sign in through SAML again and re-read the claim | whether the policy of SA3 returns finance rows to alice (the advisor flags this pattern); whether the next SAML login resets the claim (identity-transfer ITL2 saw `custom_claims` overwritten on a re-login for an OIDC issuer; same behaviour here is not assumed). Also try `PUT /auth/v1/user {data: {department: ...}}` top level |
| SA6 | tamper-proof variant: `security definer` function `public.sso_department()` returning `identity_data->'custom_claims'->>'department'` from `auth.identities` where `user_id = auth.uid()` and `provider like 'sso:%'`; policy uses it; repeat the SA5 forgery | forged claim ignored (identity_data is written only by the SAML sign-in, hypothesis, measured here); also the `sso_provider_id` from the `amr` entry as a tenant key (docs example) |
| SA7 | staleness: move alice to finance in authentik (PATCH the user's `attributes`), then (a) `POST /auth/v1/token?grant_type=refresh_token` and read the claim, (b) sign in through SAML again and read it | which event updates the claim; how long a department change takes to reach REST |
| SA8 | provider variants on one project: `sign_response: true` with `sign_assertion: false`, both true, neither (authentik side, `PATCH /providers/saml/{id}/`) and an unsigned assertion; digest and signature algorithm enums (rsa-sha1, rsa-sha256, rsa-sha512 from the live schema) | which combinations Supabase accepts; error text on refusals (AU04 found the five refusals indistinguishable by message, so also record the Auth log line via the logs API) |
| SA9 | teardown | `DELETE /v1/projects/{ref}`; authentik objects deleted; `make sweep` empty |

Pass for the arm: every SA2-SA3 row recorded with status codes; a failure is a
finding, not a retry. Cost: one Team-org micro project, a few hours at most,
deleted the same day.

## SB - organization dashboard SSO (Team lab org)

Owner approval on record: org SSO may be turned on in the Team lab org for this
test, and is turned off at the end. No API exists for any step below (three
OpenAPI documents read 2026-12-21), so SB is operator-driven in the dashboard,
with timestamps taken by the harness side and readings passed back verbatim
like A16 (`PVLAB_AUDIT_OBSERVED`). An agent has no logged-in dashboard
session; the owner, or a Playwright session logged in as the owner, does the
dashboard part.

Plan: Team (the only plan with the entitlement; no Enterprise org in the lab,
so Enterprise-only behaviours are not mirrored). Who is affected while it is
on: members of the Team lab org only. Before turning it on, list them
(`GET /v1/organizations/{slug}/members`) and write the list in the RUNLOG. The
docs say disabling or deleting the provider removes every SSO member
automatically and needs a non-SSO owner to exist: the owner's own account is
that non-SSO owner, so keep it signed in (second browser profile) throughout.

Authentik objects: the SAML provider and application of SA1 with `acs_url`
and `audience` taken from the dashboard's SSO form (they are `supabase.com`
side values shown after the metadata step; not known until the form is
opened), signing keypair as above, the department mapping not needed; users
`pvlab-sso-alice`, `pvlab-sso-dave` (a second SSO email), the default Email and
Name mappings. Metadata for the dashboard: the provider's metadata URL.

| id | steps | record |
|---|---|---|
| SB0 | members list; entitlements read (`GET /v1/organizations/{slug}/entitlements`: `auth.platform.sso`, `security.audit_logs_days`) ; note the time (UTC) | baseline; audit log baseline screenshot count |
| SB1 | Dashboard -> Organization -> SSO: enable, paste metadata URL, IdP-initiated only first, auto-join off. Note T1 | whether the form is available on the Team lab org (pricing page self-inconsistent); whether it demands domain verification (docs say domains are needed only for SP-initiated and do not mention DNS verification: measure); the ACS/entity values shown |
| SB2 | audit log reading after each edit, one nonce per edit carried in a value the form accepts (the provider's display name or domain list entry): (a) create the provider T1, (b) change the default role T2, (c) toggle auto-join T3, (d) add and remove a domain T4, (e) replace the metadata T5, (f) delete the provider T6 | per edit: entry exists yes/no within the log's delay, actor, action name, whether the new value or nonce is in it. This is work-supabase-lab#385. Control: the A13 `PATCH config/auth` control reappears in the same window, so an absent SSO entry is not "log was empty" |
| SB3 | IdP-initiated sign-in as `pvlab-sso-alice` via `/application/saml/<slug>/init/`; auto-join off first | what happens with no invitation: account created, no org; what alice sees |
| SB4 | auto-join on, default role Read-only, domain registered; sign in as `pvlab-sso-dave` (SP-initiated at supabase.com with the email, and IdP-initiated) | membership created? role actually assigned (the form lists Owner, Administrator, Developer, Read-only; backend unchecked until now); whether dave sees only this org; whether auto-join re-runs on a second sign-in after dave's role is changed by the owner (docs: "applies on every sign-in") |
| SB5 | one email in two orgs: the same email as `pvlab-sso-alice` signs up with a password on supabase.com and is invited to the lab Free org (second org) by the owner | two accounts (docs claim); which one the Team org's member list shows; whether the password account can open the SSO org |
| SB6 | non-SSO invitation: invite a password email to the Team org with the "allows non-SSO" invitation type, then with the SSO-required type; accept each | which succeed; the member list's identification of SSO vs non-SSO; optional SB6b: that member initiates a transfer of a throwaway project into the Team org (see org-transfer experiment for the mechanics) to answer the #334 bullet; skip if it needs a second paid org |
| SB7 | teardown: delete the provider (owner signed in elsewhere), confirm SSO members are removed, confirm the owner's membership and the org's projects intact; delete authentik objects | member list before and after; the audit entry for the deletion is SB2f |

SB cannot run unattended. Record who watched the dashboard and when.

## SC - self-hosted Supabase against authentik

Fixture: `experiments/self-hosted-defaults` (stack copy of supabase/supabase
`docker/` at pin 8617532, `make stack up`, local Docker, no cloud spend).
`experiments/self-hosted-auth` is a hosted-side privilege study and has no
compose stack: not used. The owner's separate self-hosted stack lives on
another host and is run from there; only the env block and admin calls below are portable, run there with
the same steps.

Config delta (per the self-hosting guide read 2026-12-21; the guide names
`SAML_ENABLED` and `SAML_PRIVATE_KEY` in `.env`, passed to the auth container
as `GOTRUE_SAML_ENABLED` and `GOTRUE_SAML_PRIVATE_KEY`; the lab override
`docker-compose.saml.yml` already does the second part):

- `GOTRUE_SAML_ENABLED=true`, `GOTRUE_SAML_PRIVATE_KEY` (base64 PKCS#1 DER, 2048-bit; on macOS use the guide's `ssh-keygen -m PEM` route since system openssl is LibreSSL)
- optional: `GOTRUE_SAML_ALLOW_ENCRYPTED_ASSERTIONS`, `GOTRUE_SAML_RELAY_STATE_VALIDITY_PERIOD` (default 2m, relevant when G2 is slow), `GOTRUE_SAML_RATE_LIMIT_ASSERTION`
- `API_EXTERNAL_URL` already ends in `/auth/v1` (SD06); entity ID and ACS follow
- for OIDC: `GOTRUE_CUSTOM_OAUTH_ENABLED` (guide default true), `GOTRUE_CUSTOM_OAUTH_MAX_PROVIDERS` (guide default 0 = unlimited; hosted measured 3, AU01)
- IdP registration is runtime: `POST /auth/v1/admin/sso/providers` with the secret key (SAML) and `POST /auth/v1/admin/custom-providers` (OIDC); no restart

| id | steps | record |
|---|---|---|
| SC0 | SAML on (as SD06e); register an invented IdP with inline metadata (as SD06f); `POST /auth/v1/sso {domain, skip_http_redirect: true}`; parse the redirect | the same parameter list as SA0 on self-hosted GoTrue (version from the stack's image tag): `SigAlg`, `Signature`, AuthnRequest attributes. Zero cost, no authentik. Compare with SA0: same Auth code path or not |
| SC1 | authentik provider (SAML) with `acs_url` `http://localhost:8000/auth/v1/sso/saml/acs` (the stack's `API_EXTERNAL_URL` + `/sso/saml/acs`), `audience` the stack's metadata URL; register with `metadata_url` (the guide says HTTPS is required: authentik is HTTPS; then also try inline `metadata_xml`) and the SA1 attribute mapping | 201 and the stored fields; whether the stack's Auth container can fetch the metadata URL (it needs outbound DNS) |
| SC2 | SA2 repeated through the Envoy gateway (login driver as G2, ACS POST to `http://localhost:8000/auth/v1/sso/saml/acs` with no apikey) | session; claims; `GET /auth/v1/user` with the publishable key; `auth.identities` row via `docker exec` psql |
| SC3 | SA3 and SA5-SA7 on the stack's Postgres through PostgREST | same pass criteria; any difference from hosted is a finding |
| SC4 | OIDC: authentik OAuth2 provider + application (confidential, redirect `http://localhost:8000/auth/v1/callback`), scope mapping adding `department`; register `POST /auth/v1/admin/custom-providers {provider_type: oidc, identifier: custom:ak, issuer: https://<authentik>/application/o/<slug>/, client_id, client_secret, ...}`; PKCE authorize redirect; code exchange | `user_metadata.custom_claims.department` present or not (AU01: claims reached `custom_claims` only with `custom_claims_allowlist` set, no-allowlist case not run: run both here); email_verified handling; the same forgery check SA5 |
| SC5 | SigAlg acceptance on the self-hosted side: SG4 with the stack's SP certificate | same table as SG4 |
| SC6 | teardown: `docker compose down -v` via `make clean`; authentik objects deleted | stack removed, no leftovers |

SC runs against the pinned stack. If the pin predates the guide's SAML env
names (guide read 2026-12-21; SD06 ran 2026-10-23), diff the stack's
`docker-compose.yml` first and say which commit the run used.

## Teardown and sweep (all arms)

- Hosted: every `ss-*` project deleted the same day (`DELETE /v1/projects/{ref}`);
  `make sweep` equivalent lists `ss-` projects; no paid add-ons were created.
- Org SSO: provider deleted in the dashboard, member list compared with SB0,
  `GET /v1/organizations/{slug}/members` before and after in the RUNLOG.
- Authentik: list `search=pvlab-sso-` on applications, providers, mappings,
  users, groups; delete in reverse creation order; the list afterwards is
  empty. The self-signed keypair and default flows are not ours: never delete.
- Self-hosted: `make clean`.

## Files for the sitting (not written yet)

- `tests/sa00-sigalg.ts` (SA0, SC0 share a parser in `lib/authnrequest.ts`, unit-tested offline against a captured redirect URL)
- `tests/sa01-saml-department-rls.ts` (SA1-SA8), `lib/authentik.ts` (object CRUD + login driver, unit-tested offline against the public OpenAPI schema for field names)
- `tests/sc01-self-hosted-saml.ts`, `tests/sc04-self-hosted-oidc.ts`
- SB has no test module: a runbook section in the RUNLOG with the timestamp table.
- Makefile: `include $(ROOT)/harness/pvlab.mk`, `ONLY ?= SA00,SA01`; needs `SUPABASE_ACCESS_TOKEN`, `PVLAB_ORG_TEAM`, `AUTHENTIK_URL`, `AUTHENTIK_TOKEN`.

## Open questions to settle on the first run

- G2: the flow-executor challenge shapes (recalled, not read).
- Default flow slugs and the default keypair name (recalled).
- Whether the lab Team org accepts `saml_enabled` and a provider create (entitlement says yes; AU04 and RR07m ran on Pro).
- Whether `signInWithSSO` from supabase-js adds anything over the raw `POST /auth/v1/sso` the AU04 rig uses (PKCE: AU04's ACS POST gave a session directly; RR07m's PKCE client got a `code`).
