# private-load-vercel-app - RUNLOG

## Question

A job in a VPC loads Postgres over a private path, public Postgres is closed,
and a web app on Vercel reads the data through the HTTPS APIs. What still works,
what is still reachable from the internet, and which of the usual extra controls
(IP allow list, client certificate, secret header, vanity hostname, external
identity provider) do what people expect?

## Prior art (searching-prior-art ledger, 2026-12-30)

Cited, not re-run:

- PrivateLink serves 5432 and 6543 while network restrictions block the public
  shared pooler: privatelink-aws T12, T12b. That run had no public path to
  direct 5432. The public direct path timing out under restrictions:
  medium-serverless MS03 (2026-09-30). Second VPC over a transit
  gateway: T27 (certificate verification off).
- REST unaffected by network restrictions: security-lockdown S02.
- RLS keyed on `cf-connecting-ip`, spoofed header refused: security-lockdown S22, S25.
- Third-party issuer through `jwks_url`: iap-lockdown L10, L10E.
- Legacy keys refused after disabling: iap-lockdown L05.
- Vercel egress changes between deployments, no IPv6: vercel-network-path.
- No earlier lab test of the Vercel firewall or Vercel Static IPs was found.

## Setup

2026-12-30, two throwaway Micro projects in the Team-plan lab org,
ap-southeast-1, Postgres 17.12. Arm A (`a/`): a Vercel Hobby project, Node.js
functions in `sin1`, supabase REST/Auth/Storage calls and `pg` over the shared
pooler. Arm B (`b/`): bun scripts from one machine in Singapore. Requests were
sequential unless a row says otherwise. HTTPS calls from the local machine reached
Supabase from a different public address than its other traffic did; why is not
established.

## Results, arm A (the Vercel path)

| id | what ran | observed | n |
|---|---|---|---|
| A1 | function calls REST, Auth `/user`, Storage with the publishable key and a user token; restrictions open | 200 on all three, each user got only their own 2 rows; with no user token REST 200 `[]`, Auth 401, Storage 400 | 6 calls with a token, 2 without; 7 earlier calls failed on a bug in the test function and are not counted |
| A2 | both allow lists empty (all public Postgres closed) | REST, Auth, Storage unchanged at 200 from the function (3 calls) and from the local machine (3 calls); shared pooler 6543 and 5432 refused both callers with `EADDRNOTALLOWED` "address not in tenant allow_list" | 3 function calls and 2 local calls per port |
| A3a | allow only the function's current egress /32 | pooler connected from that instance on both ports; local machine still refused | 5 |
| A3b | 25 concurrent invocations, same allow list, twice | run 1: 20 instances on 20 addresses, 0 instances connected; run 2: 23 instances on 23 addresses, 1 connected | 2 x 25 |
| A3c | redeploy | new egress address, refused on both ports | 5 |
| A4 | client certificate to the project host | no CertificateRequest over TLS 1.2 or 1.3; the function's REST read was the same with and without a certificate | 1 handshake per version, 3 calls |
| A5 | which address REST sees | the function's egress in `cf-connecting-ip` and `sb-forwarded-for`, never the end user's; an RLS policy listing the end user's address returned 0 rows through the function, one listing the egress returned the row | 3 each |
| A5s | forged `cf-connecting-ip` / `x-forwarded-for` | 403 "error code: 1000" / accepted but appended before the real address, policy on `cf-connecting-ip` returned 0 rows | 2 / 1 per caller |
| A7 | rendered HTML, static JS, JSON and headers from the app searched for the project ref, `supabase`, and the key | 0 hits; a control file holding both was found | 1 |

Vercel firewall (A6), two custom rules on the Hobby project, published at
11:37:09 UTC and changed at 11:40 UTC. The app's environment variables had been
removed by then, so its API route answered 500 whenever it was reached:

| what ran | observed | n |
|---|---|---|
| deny every address outside a list; local machine on the list | static file 200, API route reached | 3 |
| rate limit of 20 requests per 60 s per IP on `/api` | requests 1-20 reached the function, 21-26 got 403 with `x-vercel-mitigated: deny`; a static file outside `/api` stayed 200; the route was reachable again 62 s later | 26 sequential, 1 run |
| local machine taken off the list | first 403 (`deny`) 1 s after publishing; one API request about 5 s later still reached the function, the 5 other requests in that check got 403 | 6 |
| same, with a forged `x-forwarded-for` naming a listed address | 403 | 3 |
| the generated deployment URL, not listed | 302 to Vercel's sign-in | 1 |

The database's direct host has only an AAAA record and the local machine had no
IPv6, so arm A shows nothing about direct 5432 under an empty list. MS03 saw it
time out under a restriction.

## Results, arm B (keys, schemas, claims)

| id | what ran | observed | n |
|---|---|---|---|
| B2a | REST with no key, or a malformed key | 401 at the gateway, 0 statements recorded for the API roles | 50 each |
| B2b | publishable key plus an expired or garbage token | 401 (PGRST303, PGRST301), 0 statements | 50 each |
| B2c | publishable key, no user token, RLS returns nothing | 200 `[]`, 101 statements as `anon` (two per request, plus one) | 50 |
| B2d | same with the `anon` grant revoked | 401 42501; 50 recorded statements, plus one failed statement per request that `pg_stat_statements` does not count | 50 |
| B2e | unknown table | 404 PGRST205, 0 statements | 50 |
| B1a | loader role with grants on an unexposed schema only | 1,000 rows loaded over the session pooler; refused on `public`, `auth`, `storage`, `set role`; could still execute 3 functions in `public`, one of them SECURITY DEFINER over its own table | 1 |
| B1b | the unexposed schema through REST | `Accept-Profile` 406 PGRST106 for publishable key, user token and secret key, also after granting the API roles | 1 per cell |
| B1c | public objects over the unexposed schema | a definer view and a definer function returned rows to all three callers with no grant on the schema; invoker versions were refused until the roles were granted | 1 per cell |
| B5a | transaction pooler, `set local role authenticated` plus transaction-local claims | 200 transactions, 20 clients, 2 users: 0 wrong rows, 0 claims left after commit, all 16 backends had served both users | 200 |
| B5b | two clients in turn used `set_config('request.jwt.claims', ..., false)` for the same user | 25 of 200 later transactions from 20 concurrent clients that set the role but no claims returned that user's rows, from 2 backends. Before the second call, 200 transactions from one sequential client returned none (that check was run by hand, no script in `b/`) | 200 and 200 |
| B5c | same query as the `postgres` login | all 5 rows of both users (`rolbypassrls`) | 1 |
| B7a | self-made ES256 issuer registered through `jwks_url` (stand-in for an enterprise identity provider) | right group: rows; wrong group: 0 rows; expired or unregistered key: 401 | 1 each |
| B7b | same key, different `iss` | admitted as `authenticated`; the policy's `iss` check returned 0 rows | 1 |
| B7c | same key, `role: service_role`, wrong group and wrong `iss` | ran as `service_role`, 5 of 5 rows on an RLS table. `role: postgres` was refused with 403 | 2 |
| B3 | the table's only policy (permissive) requires a secret request header | REST 2 rows with it, 0 without or wrong; Auth `/user` and a Storage read answered 200 in all three cases; the secret key bypassed it | 1 each |
| B4a | delete a publishable key | first refusal / last acceptance: REST 7.9 / 6.9 s, Auth 7.9 / 10.0 s, Storage 8.9 / 11.0 s (Storage refuses with 400, the others 401) | 1, polled about once a second |
| B4b | disable the legacy keys | first refusal / last acceptance: REST 25.8 / 49.8 s, Auth 2.1 / 59.1 s, Storage 4.8 / 58.0 s, alternating in between | 1 |
| B6 | vanity subdomain | answered 78 s after activation; the ref was still in the access token's `iss`, the OpenAPI root's `host`, the `sb-project-ref` response header and the legacy anon key; the original host still answered | 1 |

"0 statements" means no completed statement was recorded for `anon`,
`authenticated`, `authenticator` or `service_role`. Failed statements are not
counted there.

## What to do about it

| do | rests on |
|---|---|
| Keep the project key on the app's server. A caller without a valid key was refused before any recorded query; a caller with it and no user token cost two statements per request | B2a, B2c, A7 |
| Put office-IP rules on the app's front door. Behind a server-side app, Supabase sees the app's address | A5, A6 |
| Do not allow-list ordinary Vercel egress | A3b, A3c |
| Check `iss` in policies for external tokens, and make sure the provider can never issue `role: service_role` | B7b, B7c |
| Over a transaction pooler set claims with `is_local = true` only, and log in as a role without `bypassrls` | B5a, B5b, B5c |
| Load into an unexposed schema with a role that owns nothing else and publish through `security_invoker` views. Those views need grants on that schema, so grant only `authenticated` and put RLS on the base table | B1a, B1c |
| Revoke execute on definer functions from PUBLIC, `anon` and `authenticated` | B1a, B1c show the exposure; the revoke is a design choice, not run here |
| Treat a vanity hostname as cosmetic | B6 |
| After removing a key, probe it on each service until it is refused repeatedly; do not assume it is dead at once | B4a, B4b (n=1 each) |

## Not settled

- A6: whether the one request that passed after the first 403 was propagation
  between edge nodes. 403s seen before the rules were live carried
  `x-vercel-mitigated: challenge`, Vercel's own automatic mitigation. `a/a6.sh`
  stages and probes; publishing takes a person's approval in the CLI.
- PrivateLink itself was not re-run (no working AWS credentials for the lab).
- Not run: Vercel Static IPs, Secure Compute, Vercel PrivateLink to a load
  balancer in a VPC, a real enterprise identity provider, the
  `oidc_issuer_url` form, any load or rate-limit test against the public
  endpoint.
- What triggered Vercel's automatic challenge. It was first seen at 11:05:59 UTC
  during polling at about one request a second, 2 min 38 s after the last
  25-way burst, and was still on at 11:14:50.

## Teardown

Both Supabase projects deleted on 2026-12-30: DELETE 200, GET 404, absent from
the project list. The Vercel project was deleted the same day after the
firewall arm and is absent from the project list.
