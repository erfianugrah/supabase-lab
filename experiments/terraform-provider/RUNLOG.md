# RUNLOG - terraform-provider

Chronological record of what was run. Org slug, project refs, keys, state and
plans are not recorded (they stay in the gitignored `work/` and `evidence/`).
Each leg creates one throwaway project in ap-southeast-1 and destroys it in
the same session. "Docs" means the provider schema or changelog named in the
line; "measured" means a log in `evidence/<date>/`.

Tooling: OpenTofu v1.13.11, provider `supabase/supabase` 1.12.1 (leg a, module
`tf/`) and 1.11.0 (leg b, module `tf-1110/`). Applies were run through the
Makefile; every step writes `evidence/<STAMP>/<leg>-<step>.log`.

## 2026-12-17 - TP01, TP02, TP03 on a fresh pair of legs; TP05 from 2026-12-16

### TP01 - create round-trip (logs `evidence/20261217/{a,b}-p1.log`, `-p2`, `-p3`)

Leg a, 1.12.1: project, settings, two API keys and one branch declared in one
apply. Apply exit 0 (5 added; project 7 s, branch 2 s, settings 5 s); the
second plan (`a-p2`) exit 0, empty. 0 password matches in state (TP03 below).

Leg b, 1.11.0: project, settings and API keys. First apply exit 1 with two
errors:

- `supabase_apikey`: "Provider produced inconsistent result after apply",
  `.description` was the configured string, now null. Docs: the provider
  changelog attributes the fix to 1.11.1 (recalled from the changelog read in
  the 2026-12-15 stocktake, not re-read today). The second apply set
  `apikey_description = null` in the leg, which sidesteps the field.
- `supabase_settings`: HTTP 500-class client error "Postgrest config update
  did not succeed within the expected time frame". It appeared on this apply
  only; the second apply created the settings in 3 s with the same input. One
  occurrence, cause not isolated.

Second apply exit 0; third plan (`b-p3`) exit 0, empty.

Yesterday's run (`evidence/20261216/a-p1.log`, 1.12.1, same module apart from
the branch timeout) differed on the branch only: `supabase_branch` was still
`COMING_UP` when the provider's 5 m wait ended, apply exit 1 "Branch Not
Ready ... timeout: 5m0s". Today the branch was ACTIVE_HEALTHY after 2 s. The
module has set `timeouts { create = "20m" }` since 12-17, so today's pass says
nothing about the knob: the branch simply came up fast. The two days cannot
be compared as a timeout test.

Branch-timeout knob (docs, `tofu providers schema -json` on 1.12.1):
`supabase_branch` has `timeouts { create }` and the description reads
"Defaults to 5m". `supabase_project`, `supabase_settings` and
`supabase_third_party_auth` also have `timeouts { create }`, but their schema
text is the generic duration-string description and names no default.
`supabase_apikey` and the two edge-function resources have no timeouts block.

### TP02 - network restriction drift (provider issue #491 cases)

`make netcase`: plan, apply, re-plan, then `GET /v1/projects/{ref}/network-restrictions`.
One leg each, same five cases in order c1 to c5, both versions. The re-plan
exit is the verdict (0 clean, 2 drift). Logs `evidence/20261217/{a,b}-cN-*.log`,
API readbacks `{a,b}-cN-api.json`, drivers `tp02-{a,b}-driver.log`.

| case | `restrictions` in config | API readback (v4 / v6) | 1.12.1 re-plan | 1.11.0 re-plan |
|---|---|---|---|---|
| c1 | `["203.0.113.1/32"]` | `[203.0.113.1/32]` / `[]` | 0 | 0 |
| c2 | `["203.0.113.1/32","198.51.100.0/24"]` | both, same order / `[]` | 0 | 0 |
| c3 | `["2001:db8::/32","203.0.113.1/32"]` | `[203.0.113.1/32]` / `[2001:db8::/32]` | 2 | 2 |
| c4 | `[]` | `[]` / `[]` | 2 | 2 |
| c5 | `["0.0.0.0/0","::/0"]` | `[0.0.0.0/0]` / `[::/0]` | 0 | 0 |

What drifts. c3: the API returns IPv4 entries before IPv6, so a config that
lists the v6 CIDR first re-plans as a reorder of the `restrictions` array
(`- "203.0.113.1/32"` first, `+ "203.0.113.1/32"` last) on every plan. c4:
after applying `[]` the state holds `restrictions = null` and the config
holds `[]`; the plan shows `null -> []` every time. The apply itself works (it cleared
both lists in the readback after c3), so the drift is state bookkeeping, not
a failed update. c5 (the restore list) is clean in both, so a
config written v4-first and without an empty list does not drift. The
1.12.1 and 1.11.0 columns are identical, including the diff text; the
2026-12-16 partial run on 1.11.0 (c1 to c5, `evidence/20261216/b-cN-*`) gave
the same five exit codes. Measured: n = 1 per case per version; the setting
is carried as a `jsonencode`d string in `supabase_settings.network`, so the
comparison is on the JSON text, which is why order matters.

### TP03 - write-only database password

Leg a, 1.12.1, `database_password_wo` + `database_password_wo_version`:

- State after the create apply and after the rotation: matches of the old and
  of the new password in `terraform.tfstate`: 0 and 0 (`grep -c -F -f`, values
  never printed). Leg b, 1.11.0 inline `database_password`: 1 match for the
  password. Control, same module family; the inline field lands in state.
- Saved plan: `tofu show -json` of the rotation plan holds the new password 1
  time and the old one 0 times (the plan carries the input variable value).
  The plan file is the one place the value is written, and it is gitignored.
  Never publish or attach a saved plan.
- Rotation: `wo_version` 1 -> 2 with a new 32-hex password in `TF_VAR_db_password`.
  Plan exit 2, `Plan: 0 to add, 1 to change, 0 to destroy`: `supabase_project`
  updated in place, `database_password_wo = (write-only attribute)` and
  `database_password_wo_version = 1 -> 2`. Apply exit 0, "Modifications
  complete after 1s". Re-plan exit 0.
- Login through the transaction pooler (`psql select 1`): the new password
  returns 1; the old one returns "password authentication failed for user
  postgres" immediately after the apply. So the apply changes the database
  role password, not just state.
- Control, leg b: changing only `var.db_password` (inline field, no version
  attribute) re-plans exit 2 with an in-place `database_password` update, so
  the inline field rotates by value and the write-only one needs the version
  bump.

Logs: `tp03-driver.log`, `a-tp03-rot.log`, `a-tp03-replan.log`, `b-tp03-ctl.log`.
Not tested: a version bump without a new password (the apply would send the
unchanged value), and what a write-only attribute does on `tofu import`.

### TP05 - whole-spec sweep (2026-12-16, `evidence/20261216-tp05/`; not re-run today)

Method: the three OpenAPI documents served at `api.supabase.com` for `/v0`,
`/v1` and `/v2` (`spec-v0.json`, `spec-v1.json`, `spec-v2.json`), operations
listed with method, path, operationId and summary (`ops-v*.tsv`: 167, 175 and
87 operations). The keyword filter was on path, operationId and summary, so a
renamed operation would be missed; coverage is the spec text, not a probe of
every route.

| area | `/v0` | `/v1` | `/v2` |
|---|---|---|---|
| log drains | list, create, update, patch, delete, test | none | list, create, update, delete |
| org member write | patch member, delete member, role put/delete | `GET` members only | invite create/delete, role patch, member delete |
| SSO | not matched | project SSO provider create/list/get/update/delete (5 ops) | not matched |
| PrivateLink | not matched | none | association list, create, two deletes |

So the claim "no log drain, member write or SSO operation in `/v1`" holds for
log drains and member write; the SSO half needs a qualifier: `/v1` carries the
per-project Auth SSO provider CRUD, and what is absent is an organization-level
SSO operation (not searched for further than the keyword filter above).
PrivateLink is in `/v2` only, as PL09 had it. For the provider, the resources
in 1.12.1 are apikey, branch, edge_function, edge_function_secrets, project,
settings and third_party_auth (plus data sources apikeys, branch,
network_bans, pooler), measured by `tofu providers schema -json`: none covers
log drains, members, SSO providers or PrivateLink, so a log drain declared in
Tofu is not possible with this provider whichever spec version serves it.

Probes with the lab PAT (`probes.txt`): `GET /v1/organizations/{slug}/members`
200; `GET /v2/organizations/{slug}/members` 200; `GET /v2/.../roles` 200;
`GET /v2/.../members/invitations` 402 "This feature requires the Enterprise
organization plan"; `/v0/.../members` and `/v0/.../roles` 401 "Unsupported
access token". Reading: `/v0` rejects a personal access token, `/v2`
invitations are plan-gated on the org we probed (the Team org, matched by the
slug in the probe file names; the other three orgs were not probed on this
route).

Entitlements (`GET` organization entitlements, `ent-1..4.json`, 64 keys each,
one org per plan: pro, team, free, free), `hasAccess` for the keys that match
the sweep:

| key | pro | team | free | free |
|---|---|---|---|---|
| `log_drains` | true | true | false | false |
| `audit_log_drains` | false | true | false | false |
| `auth.platform.sso` | false | true | false | false |
| `auth.saml_2` | true | true | false | false |
| `security.private_link` | false | true | false | false |
| `api.members.invitations` | false | false | false | false |
| `api.members.roles` | false | false | false | false |

Total `hasAccess` true: pro 50, team 58, free 19 and 19 of 64. These are the
default per plan on these four orgs; no Enterprise org was available, and an
org can carry overrides, so "false" here is "off on this org".
`api.members.invitations` false on the Team org agrees with the 402
"Enterprise" the invitations route returned for that org.

### Teardown

`make teardown LEG=a` exit 0 (5 destroyed: settings, 2 API keys, branch,
project) and `LEG=b` exit 0, logs `a-teardown.log` and `b-teardown.log`.
`GET /v1/projects` afterwards listed 6 projects, none named `tp-lw16*`; the
six belong to other experiments or other work (not touched).

### Open ends

- TP04 (24 edge functions, `tf-edge/`) has logs in `evidence/20261216/e-*.log`
  and is not written up here.
- 1.11.1 (the apikey `description` fix) was not run; the claim that it is fixed
  there rests on the changelog.
- The one-off `supabase_settings` 500 on leg b's first apply was not
  reproduced.
- c3 and c4 drift is measured, not diagnosed in provider code; a fix or a
  workaround (sort v4 before v6 in config, omit `restrictions` instead of
  `[]`) is untested beyond c1/c2/c5 being clean.
