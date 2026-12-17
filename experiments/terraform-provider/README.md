# terraform-provider

What the Supabase Terraform provider does on a hosted project, measured with
OpenTofu against the Management API: create round-trip, network-restriction
drift, the write-only database password, and which operations the public
API spec offers that a provider could wrap. Provider 1.12.1 is the subject;
1.11.0 (the version the lab had locked) is the control.

Each leg is a scratch copy of a module under `work/<leg>/` with its own
state. Nothing under `work/`, `evidence/`, `*.tfstate`, `*.tfvars` or `tfplan*`
is tracked (see `.gitignore`): state and plans hold project refs and keys.

## Modules

| dir | provider | shape |
|---|---|---|
| `tf/` | 1.12.1 | project, settings, 2 API keys, optional branch; password through `database_password_wo` + `_wo_version` (default) or inline (`use_wo = false`) |
| `tf-1110/` | 1.11.0 | project, settings, API keys; inline `database_password` (this version has no write-only attribute) |
| `tf-edge/` | 1.12.1 | 24 edge functions for TP04 (not covered in this write-up) |

## Arms

| id | claim measured | result (RUNLOG 2026-12-17) |
|---|---|---|
| TP01 | project + settings + branch + API keys round-trip with an empty second plan, 1.12.1 against 1.11.0 | 1.12.1 clean: apply exit 0, replan exit 0. 1.11.0: first apply exit 1 (API key `description` came back null), second apply and replan exit 0 |
| TP02 | network restriction drift cases from provider issue #491 | identical on both versions: `[/32]`, two v4 and the restore list replan clean; v6-first list and `[]` replan exit 2 |
| TP03 | write-only password stays out of state; rotation by `_wo_version` | 0 matches in state on 1.12.1 against 1 for the inline control; rotation is one in-place update, old password refused afterwards |
| TP05 | whole-spec sweep for log drain, member write, SSO and PrivateLink operations, plus entitlements per plan | see RUNLOG; the 2026-12-16 sweep, nothing re-run on 12-17 |

## Run

```bash
export TP_ORG=<team-org-slug> TP_NAME=tp-lw16-a STAMP=$(date -u +%Y%m%d)
sx SUPABASE_ACCESS_TOKEN -- make prep LEG=a TFDIR=tf        # LEG=b TFDIR=tf-1110 for the control
sx SUPABASE_ACCESS_TOKEN -- make plan LEG=a STEP=p1         # exit 2 = changes
sx SUPABASE_ACCESS_TOKEN -- make apply LEG=a STEP=p1
sx SUPABASE_ACCESS_TOKEN -- make state-counts LEG=a         # count of password matches in state
sx SUPABASE_ACCESS_TOKEN -- make netcase LEG=a CASE=c3 RESTR='["2001:db8::/32","203.0.113.1/32"]'
sx SUPABASE_ACCESS_TOKEN -- make dblogin LEG=a PWFILE=pw2   # pooler login, prints one result line
sx SUPABASE_ACCESS_TOKEN -- make teardown LEG=a
```

The database password is generated into `work/<leg>/pw` (umask 077) and read
through `TF_VAR_db_password`; no target prints it.

## Notes for the reader

- A branch resource's create wait defaults to 5m (the provider schema says so
  for `supabase_branch` only; `supabase_project` and `supabase_settings` have
  a `timeouts { create }` block whose text names no default). The module sets
  `timeouts { create = var.branch_timeout }` (20m).
- Limits of this run: n = 1 project per leg per day, the lab Team org (per the Makefile header), one
  region (ap-southeast-1), no run of 1.11.1 or other provider versions in
  between, TP04 not in this write-up.
