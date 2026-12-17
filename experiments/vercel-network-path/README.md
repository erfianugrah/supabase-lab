# vercel-network-path

An app on Vercel in `pdx1` calling a Supabase project in AWS `us-west-2`: which
source address does Supabase see on each connection path, how long does each
path take (and how does a control region compare), what can and cannot be said
about the traffic staying on the AWS network, and what Supabase documents about
egress. Self-provisioning, no OpenTofu state. Results: RUNLOG.md.

## Prior art (sweep 2026-12-10)

| Store | Hits | What it settles |
|---|---|---|
| AGENTS.md key facts | privatelink-aws (direct host IPv6-only; PrivateLink endpoint type `Resource`, VPC Lattice), org-transfer (Vercel CLI 65.11 behaviour, lab PAT scope) | the direct host needs IPv6; the PrivateLink consumer endpoint is a `Resource` endpoint |
| supabase-lab RUNLOGs | residency-facts (DB and pooler hosts resolve into the project's AWS region, API host only into Cloudflare ranges, ap-northeast-2), security-lockdown (`cf-connecting-ip` reaches SQL as the client address; hosted edge appends to `x-forwarded-for`), jit-db-access and platform-downtime (`supavisor_logs` carries `peer_ip` and `app_name`; the pooler checks the allow-list against the client address), observability-surface (`request.cf.*` keys on `edge_logs`) | which log fields to read; nothing on a Vercel caller, a us-west-2 project or latency by region |
| Lab logs endpoint | `logs.all` answers 410 since 2026-09-23; the unified ClickHouse table is `GET /v1/projects/{ref}/analytics/endpoints/logs` | queries here use `from logs where source = '...'` |
| lexicanum | supabase-aws-privatelink (PrivateLink carries Postgres only; Data API, Auth, Storage, Realtime stay public) | scope of PrivateLink |
| Session history, board | none for Vercel network path | - |
| Vendor docs (docs.erfi.io mirror, read 2026-12-10) | vercel `regions.md`, `networking.md`, `networking/static-ips.md`, `networking/privatelink.md`, `networking/secure-compute.md`, `functions/configuring-functions/region.md`; supabase `platform/privatelink.md`, `platform/manage-your-usage/egress.md`, `database/connecting-to-postgres.md` | quoted in RUNLOG.md where used |
| AWS docs (fetched 2026-12-10) | VPC FAQ and EC2 User Guide statements on public-IP traffic inside AWS | quoted in RUNLOG.md, labelled as AWS documentation |

## Calls (lib/run-all.sh, both regions, interleaved)

- `env`: runtime region, interfaces, egress address as seen by an AWS echo
  service and by Cloudflare's trace, DNS answers for the project host, the
  shared pooler host and the direct database host (A, AAAA, CNAME), IPv6
  reachability (TCP to a Cloudflare IPv6 literal and to the database's AAAA),
  and the Cloudflare trace of the project host.
- `headers`: the `request.headers` PostgREST hands to SQL (`vnp_hdrs()`).
- `rest warm` / `rest cold`: 200 sequential `GET /rest/v1/vnp_probe` on one
  keep-alive connection, and 200 on a new TCP+TLS connection each, with DNS,
  TCP, TLS and time to first byte separated by socket events. `rest close`
  (also in run-all.sh) is cold without the `connection: keep-alive` request header.
- `pool 6543` / `pool 5432`, `fresh` / `warm`: shared pooler, transaction and
  session mode; fresh = a new connection per iteration (connect = TCP, TLS and
  SCRAM until ready; then `select 1`, then a table read); warm = one
  connection, 200 `select 1` and 200 table reads. `application_name` is
  `vnp-<marker>`.
- `direct`: the `db.<ref>` host on 5432.

Timings are taken with `performance.now()` inside the function, so they are
function-to-Supabase times and exclude the client-to-Vercel leg.

Log reads (lib/logs.sh): `edge_logs` for the Data API (client-address header,
Cloudflare colo, ASN organisation, per user-agent marker) and `supavisor_logs`
for the pooler (`peer_ip`, `app_name`).

Classification (lib/classify.ts, lib/cidr.ts with unit tests): each observed
address against AWS `ip-ranges.json` (region, service) and Cloudflare's
published lists.

## Setup

`make project` (Micro, `us-west-2`, Team org), `make seed`, a Vercel Hobby
project with seven sensitive production env vars (set from stdin), `make
deploy`, `make run BASE=<alias> RUN=<label>`, `make summarize`, `make teardown`. The
database password and the function's guard token live in files outside the repo,
`$VNP_DIR/db_pass` and `$VNP_DIR/vnp_token`, kept at mode 0600 by the operator (the
Makefile only reads them); the guard token is a `x-vnp-token` header the function requires.

## Not covered

- Billing: egress is read from the docs, not measured.
- Vercel Static IPs, Secure Compute, Advanced Networking PrivateLink (Pro or
  Enterprise features; the lab account is Hobby).
- A second Supabase region, a larger compute size. (The IPv4 add-on, with the
  direct host and the dedicated pooler from `pdx1`, was measured on 2026-12-10
  through `op=dbhost`, which `lib/run-all.sh` does not call: see the RUNLOG
  "IPv4 add-on arm".)
