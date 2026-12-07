ROOT := $(abspath ../..)
include $(ROOT)/harness/pvlab.mk
# Per-run overrides, appended after the var-files so they win. A Seoul run:
#   make apply REGION=ap-northeast-2 NAME=lab-residency-seoul ORG_ID=<pro-org-slug>
# and the same three on `make destroy`. Unset, a run is the Zurich project on the
# secrets.tfvars org, exactly as before.
VARS := -var-file=$(ROOT)/secrets.tfvars -var-file=experiment.tfvars \
	$(if $(REGION),-var region=$(REGION)) $(if $(NAME),-var project_name=$(NAME)) \
	$(if $(ORG_ID),-var supabase_org_id=$(ORG_ID))
REF := $(shell tofu output -raw project_ref 2>/dev/null)
# The PAT is NOT in secrets.tfvars - it lives in the operator's env as
# SUPABASE_ACCESS_TOKEN. Fall back to the file for other setups.
TOK := $(or $(SUPABASE_ACCESS_TOKEN),$(shell grep -E '^supabase_access_token' $(ROOT)/secrets.tfvars 2>/dev/null | cut -d'"' -f2))
DBPW := $(shell grep -E '^db_password' $(ROOT)/secrets.tfvars 2>/dev/null | cut -d'"' -f2)
TS := $(shell date +%Y%m%d-%H%M%S)

.PHONY: init fmt validate apply probe probe-full diff destroy publish-evidence

init:
	tofu init

fmt:
	tofu fmt -recursive $(ROOT)

validate:
	tofu validate

apply: export TF_VAR_supabase_access_token := $(TOK)
apply:
	@test -n "$$TF_VAR_supabase_access_token" || (echo "no PAT in env or secrets.tfvars"; exit 1)
	@tofu plan $(VARS) -out=tfplan
	@tofu apply tfplan
	@echo "project_ref = $$(tofu output -raw project_ref)"

# Read-only: R01, R03, R07. Needs no project for R01/R07, but harmless with one.
probe: export SUPABASE_ACCESS_TOKEN := $(TOK)
probe: export DB_PASSWORD := $(DBPW)
probe:
	@test -n "$$SUPABASE_ACCESS_TOKEN" || (echo "no PAT in $(ROOT)/secrets.tfvars - run 'make secrets-decrypt' at the root"; exit 1)
	@$(HARNESS_BUILD)
	@mkdir -p evidence/$(TS)
	@PVLAB_REF="$(REF)" \
		$(HARNESS_RUN) --where local --only R01,R03,R07 --experiment residency-facts \
		--out evidence/$(TS)
	@echo "== evidence/$(TS)/ =="

# Everything, including the mutating modules: R02 (smart-group rejection),
# R04 (function deploy), R05 (buckets/users), R06 (pooler SQL), R08-R12 (vantage
# function, header sweep, Realtime, cross-PoP cache). ONLY=R08,R10 narrows it.
# PVLAB_ORG_SLUGS (R01) and PVLAB_ORG_TEAM (R02) come from the environment.
probe-full: export SUPABASE_ACCESS_TOKEN := $(TOK)
probe-full: export DB_PASSWORD := $(DBPW)
probe-full:
	@test -n "$(REF)" || (echo "no project_ref output - run 'make apply' first"; exit 1)
	@test -n "$$SUPABASE_ACCESS_TOKEN" || (echo "no PAT in $(ROOT)/secrets.tfvars - run 'make secrets-decrypt' at the root"; exit 1)
	@$(HARNESS_BUILD)
	@mkdir -p evidence/$(TS)
	@PVLAB_REF="$(REF)" \
		$(HARNESS_RUN) --where local --experiment residency-facts --destructive $(if $(ONLY),--only $(ONLY)) \
		--out evidence/$(TS)
	@echo "== evidence/$(TS)/ =="

diff:
	@$(HARNESS_BUILD)
	@ls -1 evidence/*/run-*.json 2>/dev/null | tail -2 | { \
		read prev; read cur; \
		test -n "$$cur" || (echo "need two runs under evidence/ - run 'make probe' twice"; exit 1); \
		echo "prev: $$prev"; echo "cur:  $$cur"; \
		$(HARNESS_RUN) --diff "$$prev,$$cur" --out evidence/diff-$(TS); }

destroy: export TF_VAR_supabase_access_token := $(TOK)
destroy:
	@tofu plan -destroy $(VARS) -out=tfplan-destroy
	@tofu apply tfplan-destroy

# Redacted copy + facts table into out/<date>/ - what RUNLOG and docs cite.
publish-evidence:
	@test -n "$(RUN)" || (echo "RUN=evidence/<ts>/run-<stamp>.json required"; exit 1)
	@cd $(ROOT)/harness && bun scripts/publish-evidence.ts $(abspath $(RUN)) $(abspath .) $(if $(PUBLISH_ONLY),--only $(PUBLISH_ONLY),)
