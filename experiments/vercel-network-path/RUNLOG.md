# RUNLOG - vercel-network-path

Prior-art ledger: README.md. Lab orgs: one Pro, one Team (plus two Free), one
PAT. Project in the Team org, Micro, `us-west-2`, Postgres 17.12. Vercel: the
lab's Hobby account, CLI 65.11.0. All times UTC, 2026-12-10. Evidence in
`evidence/20261210-vnp/` (gitignored; it carries refs, hostnames and
addresses).

## Setup - 10:44-11:08

- Project created `10:44:30` (API `created_at`; the create call returned
  `ACTIVE_HEALTHY` at once, HTTP 201), one table `vnp_probe` (10 rows, RLS,
  anon select), one RPC `vnp_hdrs()` returning `current_setting('request.headers')`.
- Data API on (default), anon legacy key; shared pooler config
  `aws-0-us-west-2.pooler.supabase.com`, port 6543 transaction (the config
  endpoint's own default); no IPv4 add-on bought.
- Vercel project `lab-vnp-<date>` on Hobby with seven sensitive production env
  vars set from stdin. First deploy (11:07:18) put `api/pdx.js` pinned to
  `pdx1` and `api/iad.js` pinned to `iad1` in ONE deployment via
  `vercel.json` `functions.<file>.regions`: Hobby accepted it (deployment
  `plan: hobby`, both functions listed with their regions; project default
  region `iad1`). The docs (functions/configuring-functions/region.md) list
  Hobby as "Single region"; what the platform accepted is two regions in one
  deployment with per-function pins. Whether it would accept a project-level
  `regions` array of two was not tried.
- `maxDuration` 60 on the first deploy: the two longest calls (200 fresh
  pooler connections from `iad1`) hit `FUNCTION_INVOCATION_TIMEOUT` at 60 s.
  Redeployed with 300 (Hobby maximum with fluid compute, docs
  `functions/configuring-functions/duration.md`).

## Prior lab facts relied on, and whether today agrees

| Fact (source) | Today |
|---|---|
| DB host and pooler hosts resolve into the project's AWS region, the API host only into Cloudflare ranges (residency-facts RUNLOG, ap-northeast-2) | Agrees for `us-west-2`: pooler CNAME `pool-tcp-us-west-2-....elb.us-west-2.amazonaws.com` with three A records in `us-west-2` EC2 ranges; DB host AAAA only, in `2600:1f14::/34` `us-west-2`; API host two A records in Cloudflare's list, no AAAA |
| Direct host is IPv6-only without the add-on (privatelink-aws key facts; Supabase docs) | Agrees: DB host has AAAA and no A record; the shared pooler host has no AAAA |
| `cf-connecting-ip` reaches SQL as the client address (security-lockdown) | Agrees from Vercel (the Vercel egress address); disagrees from the operator's Mac, see Calibration |
| `supavisor_logs` carries `peer_ip` and `app_name` (jit-db-access) | Agrees; `peer_ip` is the client's public address on `local = false` rows |
| `logs.all` removed, unified `GET /analytics/endpoints/logs` (AGENTS.md) | Agrees: `logs.all` answered "The logs.all endpoint has been removed"; `edge_logs` as a table name answered `Table "edge_logs" does not exist`, `from logs where source = 'edge_logs'` works |
| PrivateLink consumer endpoint is type `Resource` (privatelink-aws) | Agrees with the Supabase docs read today (`platform/privatelink.md`: "Under Type, select **Resources**") |

## Calibration (operator's Mac, before the Vercel runs)

A psql connection from the Mac to the pooler on 6543 and 5432 and one REST
call, then the logs. Pooler: `inet_client_addr()` returned an IPv6 address in
`2600:1f13::/36` (AWS `us-west-2`, a Supavisor node), the same value on both
ports, with `application_name` rewritten to `Supavisor`; `supavisor_logs` held
the Mac's real public address as `peer_ip` (`local` false) next to
node-to-node rows with `10.114.x.x` (`local` true). Data API: the Mac's
`/cdn-cgi/trace` on the project host and the `cf-connecting-ip` in `edge_logs`
and in the headers PostgREST sees were a Cloudflare address (`104.30.x.x`,
`request.cf.asOrganization` "Cloudflare, Inc."), not the Mac's real address
(which `www.cloudflare.com/cdn-cgi/trace` showed). Cause not established; the
address is outside the ranges Cloudflare publishes, the Mac's resolvers are
`127.0.2.2` and `127.0.2.3`, and the most likely reading is Cloudflare WARP
egress for a Cloudflare-fronted host. The Vercel runs below do not show it.

## Runs 1-2 (11:08-11:26, first project); run 3 VOID

Run 1 and run 2: `iad1` fresh-connection calls lost (run 1: `FUNCTION_INVOCATION_TIMEOUT` at 60 s; run 2:
`6543` fresh from `iad1` ended with curl exit 16, no body; `5432` fresh from `iad1` completed in 113 s).
Run 3 (the heartbeat deployment: a space every 5 s, plus a second cold-REST variant, `close`) is VOID:
its Supabase project was deleted at 11:29:47, with the run stopped at `r3-iad-pool6543-fresh`, before
its Supabase logs or its rows were read, so nothing in this file rests on it. Its files stay in
`evidence/20261210-vnp/run3/`, unsummarised. The heartbeat was exercised later, in run 4.
Raw files: `evidence/20261210-vnp/run1..run2/`.

### Q1 source addresses (runs 1-2, `logs-t1/`, `classify-1.jsonl`)

- Data API (a): `edge_logs` `request.headers.cf_connecting_ip` and the
  `request.headers` PostgREST hands to SQL both carry the Vercel function's own
  egress address, `request.cf.asOrganization` "Amazon ..." and `request.cf.colo`
  `PDX` (from `pdx1`) / `IAD` (from `iad1`). Egress addresses: `pdx1` 44.250.217.7
  (run 1), 52.13.117.81 (run 2), both in AWS `us-west-2` (ranges 44.224.0.0/11,
  52.12.0.0/15, services AMAZON and EC2); `iad1` 44.211.182.170, 3.227.249.142, both `us-east-1`.
  It changed between deployments, so it is not stable (Vercel docs: dynamic
  addresses without Static IPs). The connection itself goes to Cloudflare:
  project host resolves (from Vercel too) to 104.18.38.10 and 172.64.149.246, in
  Cloudflare's published ranges, in no AWS range.
- Pooler (b): `supavisor_logs` `peer_ip` (rows with `local` false) is the Vercel
  egress address, per `application_name` marker, both ports; `local` true rows are
  node-to-node `10.114.x.x`. `inet_client_addr()` through the pooler returns the
  pooler node, IPv6 2600:1f13:838:6e01:... (AWS `us-west-2`, 2600:1f13::/36), identical
  for Vercel and the Mac, with `application_name` rewritten to `Supavisor`; the server
  address is the DB's IPv6 (2600:1f14::/34, `us-west-2`). So Postgres sees the pooler;
  only `supavisor_logs` sees the client.
- Direct (c): unreachable from both regions. The function has no IPv6 address
  (interfaces: `lo` and one IPv4 link-local), TCP to a Cloudflare IPv6 literal and to the
  DB AAAA gave `EADDRNOTAVAIL`, the hostname gave `ENOTFOUND` (AAAA filtered). Pooler host has
  no AAAA: IPv4 only. Resolved pooler IPs 54.70.143.232, 35.160.209.8, 44.238.118.41, all `us-west-2` EC2.

### Q2 latency, function-side ms, p50 / p95 / p99 (n = 200 each; run 2 unless stated; pdx1 vs iad1; pooler connect rows measured without certificate verification, re-measured verified in Run 4)

| path | pdx1 | iad1 |
|---|---|---|
| Data API, warm connection | 25.9 / 45.0 / 54.5 | 95.5 / 124.3 / 266.8 |
| Data API, new TLS each (keep-alive-less agent) | 45.2 / 63.3 / 73.3 | 245.7 / 329.7 / 351.9 |
| pooler 6543, new connection: connect (TCP+TLS+SCRAM) | 19.2 / 27.8 / 34.0 | run 1/2 lost (timeout, exit 16) |
| pooler 5432, new connection: connect | 18.2 / 22.5 / 29.8 (TCP 2.2) | 379.1 / 419.2 / 426.3 (TCP 62.5) |
| pooler 6543, warm connection, table read | 2.4 / 3.0 / 4.2 | 66.2 / 66.5 / 67.8 |
| pooler 5432, warm connection, table read | 1.9 / 4.0 / 8.3 | 64.2 / 64.5 / 64.9 |

Run 1 agrees within a few ms where it completed. The Data API adds about 23 ms
over a pooler query from `pdx1`; from `iad1` about 29 ms over the same query.

### Q3 and Q4 (documentation, not measured)

- AWS VPC FAQ (https://aws.amazon.com/vpc/faqs/, fetched 2026-12-10): "When using public IP addresses, all communication between instances and services hosted in AWS use AWS's private network. Packets that originate from the AWS network with a destination on the AWS network stay on the AWS global network, except traffic to or from AWS China Regions and the AWS European Sovereign Cloud Region." EC2 User Guide (https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/using-instance-addressing.html): "If EC2 instances in different VPCs communicate using public IP addresses, the traffic stays in the AWS private global network and does not traverse the public internet."
- Measured support: both ends of the pooler path are AWS `us-west-2` public addresses; the Data API first hop is Cloudflare, so no AWS-network claim for it. That the pooler traffic stays on the AWS network is AWS's statement, not observed here.
- Vercel (docs.erfi.io mirror, read 2026-12-10): `static-ips.md` "Without Static IPs, outbound traffic from your deployments uses dynamic IP addresses, and Vercel doesn't publish a fixed range"; Static IPs path "Public internet from a managed NAT gateway"; `privatelink.md` "Gateway Endpoints, Gateway Load Balancer Endpoints, and Resource Endpoints are not currently supported" and "Only interface endpoints are supported"; PrivateLink needs Advanced Networking ($100/month per project, Pro and Enterprise); Secure Compute is an Enterprise add-on with VPC peering. Supabase PrivateLink (`platform/privatelink.md`): consumer endpoint "Under Type, select **Resources**" (VPC Lattice), Postgres 5432/6543 only, "doesn't carry the Data API". So by the docs a Vercel PrivateLink connection (interface endpoints only) cannot attach to Supabase's resource endpoint; reachability over a peered Secure Compute VPC was not tested.
- Egress (`platform/manage-your-usage/egress.md`): "You are charged for the network data transmitted out of the system to a connected client"; PostgREST egress is "Database Egress", pooler egress is "Shared Pooler Egress", and "we do not count database egress" for pooled traffic. No Supabase doc read mentions PrivateLink and egress billing (grep of `/docs/supabase/` for PrivateLink: no egress hit), so what PrivateLink does to egress is not documented in what was read. Vercel bills its own transfer: PrivateLink data transfer $0.04 per GB (`privatelink.md`).

### TLS (security review, 2026-12-10)

Runs 1-3 connected to the pooler with `ssl: { rejectUnauthorized: false }`, so the connect times in the run 2 table above include an unverified handshake. A security review asked for the Supabase CA to be pinned. Fixed: every pooler connection now uses `ssl: { ca: <Supabase Root 2021 CA>, rejectUnauthorized: true }` (`function/lib/ca.js`; the root was fetched 2026-12-10 and is the root of the chain the shared pooler sends and of the published prod-ca-2021.crt). Run 4 (a second project, same org, size and region, name suffix `b`) is the first run with verification. Results of the `tls` op, deployed and run 11:34 UTC from both `pdx1` and `iad1` (identical in both):

- Pinned CA, pooler hostname, port 5432: connected.
- System roots only (no pin), same hostname: refused, `self-signed certificate in certificate chain` (the pooler chain ends in a private root).
- Pinned CA, a pooler IP literal: refused, `Hostname/IP does not match certificate's altnames: Host: localhost. ...`. The name checked was `localhost.`, not the IP. Likely cause (inferred, not tested): node-postgres is given a custom `stream`, sends no servername for an IP literal, and Node then checks identity against `localhost`. So the control shows hostname verification is on and that an address in place of the hostname is refused, but not that the certificate was compared with the IP.

Fresh-connection rows with verification are in "Run 4" below.

## Run 4 - verified TLS, second project (11:34-11:43)

Second project in the same Team org, Micro, `us-west-2` (name suffix `b`), a second Vercel Hobby project, the same code with the pinned CA, `maxDuration` 300 and the 5 s heartbeat. Seeded with `seed.sql` (HTTP 201, `[]`). The pooler host the config API returned for this project is `aws-1-us-west-2.pooler.supabase.com`; run 2's project used `aws-0-us-west-2.pooler.supabase.com` (Setup above), so the two projects sit on different pooler hosts. Raw files: `evidence/20261210-vnp/run4/` (`r4-*` first pass, `r4b-*` repeat) and `run4-egress/`.

Function-side ms, p50 / p95 / p99, n = 200 each, 0 errors in every fresh row. "connect" = TCP + verified TLS + SCRAM until ready.

| row | run 4 | run 4 repeat | run 2 (unverified TLS) |
|---|---|---|---|
| pdx1 pooler 6543, connect | 18.7 / 23.9 / 26.8 | 18.2 / 20.3 / 27.6 | 19.2 / 27.8 / 34.0 |
| pdx1 pooler 5432, connect | 18.7 / 21.6 / 35.3 | 18.3 / 19.9 / 27.0 | 18.2 / 22.5 / 29.8 |
| iad1 pooler 6543, connect | 376.9 / 413.7 / 424.1 | 379.1 / 421.2 / 428.9 | lost (curl exit 16) |
| iad1 pooler 5432, connect | 376.1 / 419.0 / 423.6 | not repeated | 379.1 / 419.2 / 426.3 |
| pdx1 Data API, warm | 25.5 / 51.3 / 75.6 | 25.9 / 49.0 / 59.2 | 25.9 / 45.0 / 54.5 |
| iad1 Data API, warm | 92.0 / 181.5 / 260.9 | not repeated | 95.5 / 124.3 / 266.8 |

TCP connect p50: `pdx1` 2.4 ms, `iad1` 62.2 ms (both ports), run 2: 2.2 and 62.5.

Reading. The pooler connect times did not move beyond the spread between two runs of the same code: `pdx1` p50 18.2-18.7 ms now against 18.2-19.2 in run 2, `iad1` 376-379 against 379. Verified TLS adds nothing this method can see; the p50 spread between the two `pdx1` passes (0.5 ms) is the resolution. p95 and p99 differ by a few ms between passes (`pdx1` 5432 p99 35.3 then 27.0), so tail differences of that size are noise. The Data API row is a control (that path never had a pin): `pdx1` unchanged, `iad1` p50 unchanged but p95 181 against 124 in run 2, one pass, so a tail difference of unknown size. Limits: a different project and pooler host than run 2, one deployment, fixed run order, function-side `performance.now()` only.

`iad1` 6543 fresh row: completed in both passes, 200 of 200 connects, 111 s and 112 s wall inside the 300 s `maxDuration`, no curl exit 16. Run 2's loss at this row did not recur. Whether the heartbeat (absent in run 2; run 3, the heartbeat deployment, is void) or the different project and pooler host made the difference is not isolated.

`lib/egress.sh` ran (11:42:09-11:43:13, 64 s): 3 rounds of 12 concurrent `headers` calls per region, 20 s apart. Per region 36 calls, 11 distinct `cf-connecting-ip` values seen by PostgREST; `lib/classify.ts` against the AWS ranges downloaded today puts all `pdx1` addresses in `us-west-2` (AMAZON, EC2) and all `iad1` addresses in `us-east-1`. From this one burst pattern the egress address is not a small closed set per region.

## Cleanup - 11:29-11:30 (first project, run 1-3)

Run 3 was stopped at `r3-iad-pool6543-fresh` (its files up to `r3-pdx-pool6543-fresh` are kept, unsummarised; run 3 logs were not read). 11:29:47 Supabase project `DELETE` HTTP 200;
Vercel project deleted (`vercel project delete`, "Deleted lab-vnp-20261210"). 11:29:58 read back: `GET /v1/projects/{ref}` 404, project list holds 0 projects named `lab-vnp*`,
`vercel project ls` lists no `lab-vnp` project. The two 0600 files (database password, guard token) in the local-only agent-work dir were not removed then (the `rm` was refused by the harness); both credentials were dead. They were removed in the run 4 cleanup below.

## Cleanup - run 4 (11:43-11:45, second project)

- 11:44:08 Vercel project `lab-vnp-20261210b` deleted (`vercel project rm ... --confirm-name`; the CLI refuses `--yes` alone for a delete); read back: `vercel project ls` lists no `lab-vnp` project.
- 11:44:13 Supabase project `DELETE` HTTP 200; 11:44:18 `GET /v1/projects/{ref}` 404; project list holds 0 projects named `lab-vnp*`.
- about 11:44:20-11:44:31 the four 0600 files in the local-only agent-work dir (`db_pass`, `vnp_token`, `db_pass2`, `vnp_token2`) removed one at a time with plain `rm`, each rc 0; the directory now holds only its `.local-only` marker. The `.env.local` that `vercel link` wrote in `function/` (an OIDC token for the deleted project, gitignored) removed the same way.
