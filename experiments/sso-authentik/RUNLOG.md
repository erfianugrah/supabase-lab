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
