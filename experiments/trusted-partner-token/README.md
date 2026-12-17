# trusted-partner-token

Launch Week 16 (2026-12-09): database token access for Trusted Partners. A
Trusted Partner's OAuth app calls a setup route per customer project, then
connects to Postgres over SSL as a role Supabase creates for the app, with the
OAuth access token as the password. Sources (saved under
`docs/research/raw/2026-12-15-lw16/`): the partner guide
https://supabase.com/docs/guides/integrations/build-a-supabase-oauth-integration/database-token-access-for-trusted-partners
(file `src-docs-partner-token.md`), the announcement
https://supabase.com/blog/secure-database-access-for-trusted-partners, and the platform guide
https://supabase.com/docs/guides/platform/database-token-access. The arm plan is
`docs/research/raw/2026-12-15-lw16/mcp-partner-token.md` (section 3.2); test-id
prefix `T`.

Self-provisioning, no OpenTofu state. T00 creates one throwaway project (name
prefix `${PVLAB_TPT_NAME_PREFIX}`, default `tpt-lw16-`) in the Team-plan lab
org, one branch of it and one Postgres 15 project when the API allows it,
deletes all of them in `finally`, then sweeps the org for leftovers with the
prefix (the sweep is skipped when `PVLAB_TPT_FIXTURE_REF` adopts a project). Needs `SUPABASE_ACCESS_TOKEN` (lab PAT, injected with `sx`) and
`PVLAB_ORG_PRO` (slug of the Team-plan lab org).

```
sx SUPABASE_ACCESS_TOKEN -- env -u PVLAB_TPT_FIXTURE_REF PVLAB_ORG_PRO=<team-org-slug> make error-contract
```

`PVLAB_TPT_FIXTURE_REF` adopts an existing project for development re-runs
and the module never deletes an adopted project; it still creates and deletes
the branch and the Postgres 15 project. Unset it for a real run.
`PVLAB_TPT_MIN_GAP_MS` (default 700) is the minimum gap between Management API
calls in `lib/fixture.ts`, which also retries on 429.

## What the lab can and cannot reach

Becoming a Trusted Partner needs Supabase approval (a support ticket; the guide
says private alpha), the OAuth app permission is dashboard-only, and the setup
route refuses a PAT (403), a garbage or JWT-shaped bearer and no header (401);
the guide says it accepts only a partner OAuth token, and other credential
types were not sent. The lab has
no partner token, so the success path, the 409 rows (branch, Postgres below
17) and the 24-hour token expiry are unreachable and are recorded as blocked,
not guessed. What is measurable is the refusal side, and the role behaviour
the access levels map to, as a proxy.

## Modules

| id | needs | claim |
|---|---|---|
| T00 | lab PAT, Team lab org, destructive | a-b: the setup route is absent from the v0, v1 and v2 OpenAPI documents; entitlements re-read for partner-shaped keys. c-n: the route's status and `message` for a PAT, a made-up ref, malformed refs, a garbage bearer, a JWT-shaped garbage bearer (built at runtime, not a credential), no header, GET, DELETE, the `/v1/partners/` spelling and a branch ref; the rows the guide's error table covers (c-j, n) are compared
with it, k-m have no table row and are recorded as info. o: the refused calls leave SSL enforcement, JIT access and the role list unchanged. p: a Postgres 15 project (the guide's `Postgres 17 or later is required` row). z: lifecycle and leftover sweep |
| T01 | same project as T00 | proxy: what `supabase_read_only_user` (the read level's mapped role) reads and cannot do, run through the Management `query/read-only` route, whose session is that role in a read-only transaction (`set local role supabase_read_only_user` from the query route is refused, 42501) |
| T02 | same project as T00 | proxy: what a `postgres` session can do (the write level), and the `alter role current_user set` footgun |
| T03 | a partner OAuth token | token lifetime and expiry boundary; self-skips with the reason |

T01 and T02 are proxies for the role behaviour only. The partner session is a
login as an app-specific role. Here the read level runs on the read-only
route's own `supabase_read_only_user` session and the write level on a
`postgres` session, so grants the partner role carries beyond the mapped role
are not seen. The read-only route also opens a read-only transaction, so a
write refused there can be the transaction mode and not the role's privileges.
A `set role postgres` from that session was refused (42501, 2026-12-17). T01
and T02 involve no OAuth token, pooler, JIT mode or SSL; T00o only reads the
SSL-enforcement and JIT settings to show they are unchanged.

## Evidence

`make publish-evidence RUN=evidence/<ts>/run-<stamp>.json` writes a redacted
copy and its `.facts.md` into `out/<date>/`. The raw artifact carries refs and
stays in the gitignored `evidence/`. Results and the run history are in
`RUNLOG.md`.
