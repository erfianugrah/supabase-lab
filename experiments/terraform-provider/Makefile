# terraform-provider: LW16 arms TP01-TP03, TP05, TP07 (supabase provider 1.12.1
# against 1.11.0). Each LEG is a scratch copy of a module under work/<leg>/
# with its own state; nothing here is committed except the modules.
#
#   export TP_ORG=<team-org-slug> TP_NAME=tp-lw16-a
#   sx SUPABASE_ACCESS_TOKEN -- make prep LEG=a
#   sx SUPABASE_ACCESS_TOKEN -- make plan LEG=a STEP=p1     # plan to file, exit 2 = changes
#   sx SUPABASE_ACCESS_TOKEN -- make apply LEG=a STEP=p1    # apply the saved plan
#   sx SUPABASE_ACCESS_TOKEN -- make teardown LEG=a
#
# Per-step variable overrides go in work/<leg>/step.auto.tfvars (gitignored).
# The database password is generated into work/<leg>/pw and read through
# TF_VAR_db_password; it is never printed. Output of every step goes to
# evidence/$(STAMP)/<leg>-<step>.log (gitignored).

LEG    ?= a
TFDIR  ?= tf
STEP   ?= step
STAMP  ?= $(shell date -u +%Y%m%d)
WORK   := work/$(LEG)
EVID   := evidence/$(STAMP)
LOG    = $(EVID)/$(LEG)-$(STEP).log
TOFU   = TF_VAR_db_password="$$(cat $(WORK)/pw)" tofu -chdir=$(WORK)

.PHONY: prep plan apply teardown state-counts
prep:
	@test -n "$(TP_ORG)" && test -n "$(TP_NAME)" || (echo "TP_ORG and TP_NAME required"; exit 1)
	@mkdir -p $(WORK) $(EVID)
	@cp $(TFDIR)/*.tf $(WORK)/
	@test -f $(WORK)/pw || (umask 077; openssl rand -hex 16 > $(WORK)/pw)
	@printf 'org_slug = "%s"\nname = "%s"\n' "$(TP_ORG)" "$(TP_NAME)" > $(WORK)/terraform.tfvars
	@$(TOFU) init -input=false > $(CURDIR)/$(EVID)/$(LEG)-init.log 2>&1; tail -3 $(EVID)/$(LEG)-init.log

plan:
	@mkdir -p $(EVID)
	@$(TOFU) plan -input=false -detailed-exitcode $(TFARGS) -out=tfplan-$(STEP) > $(CURDIR)/$(LOG) 2>&1; echo "plan exit=$$? ($(LOG))" | tee -a $(LOG)

apply:
	@mkdir -p $(EVID)
	@date -u +start=%FT%TZ > $(LOG); $(TOFU) apply -input=false $(AARGS) tfplan-$(STEP) >> $(CURDIR)/$(LOG) 2>&1; echo "apply exit=$$? $$(date -u +end=%FT%TZ)" | tee -a $(LOG)

# tofu destroy of everything in the leg's state
teardown:
	@mkdir -p $(EVID)
	@date -u +start=%FT%TZ > $(LOG); $(TOFU) destroy -input=false $(AARGS) -auto-approve >> $(CURDIR)/$(LOG) 2>&1; echo "teardown exit=$$? $$(date -u +end=%FT%TZ)" | tee -a $(LOG)

# Count (never print) lines of the generated password found in state.
state-counts:
	@echo "password matches in state: $$(grep -c -F -f $(WORK)/pw $(WORK)/terraform.tfstate)"

# TP04: PROJECT_REF=<ref> make fn-files LEG=e N=24 TAG=v1 writes N tiny
# functions (body ends in TAG) plus slugs.auto.tfvars and ref.auto.tfvars into
# the leg's work dir; `make fn-list` counts what the Management API lists with
# the tplw16- prefix.
.PHONY: fn-files fn-list
fn-files:
	@mkdir -p $(WORK)
	@for i in $$(seq 0 $$(($(N)-1))); do s=$$(printf 'tplw16-%02d' $$i); mkdir -p $(WORK)/functions/$$s; printf 'Deno.serve(() => new Response("%s-$(TAG)"));\n' $$s > $(WORK)/functions/$$s/index.ts; done
	@printf 'slugs = %s\n' "$$(jq -nc --argjson n $(N) '[range(0;$$n)|"tplw16-" + (if . < 10 then "0" else "" end) + tostring]')" > $(WORK)/slugs.auto.tfvars
	@printf 'project_ref = "%s"\n' "$(PROJECT_REF)" > $(WORK)/ref.auto.tfvars

fn-list:
	@printf 'Authorization: Bearer %s\n' "$$SUPABASE_ACCESS_TOKEN" | curl -s -H @- https://api.supabase.com/v1/projects/$(PROJECT_REF)/functions | jq -r '[.[]|select(.slug|startswith("tplw16-"))]|length'

# TP03: log in through the transaction pooler with the password in
# work/<leg>/$(PWFILE) (default pw); prints only the psql result line.
PWFILE ?= pw
.PHONY: dblogin
dblogin:
	@REF=$$($(TOFU) output -raw project_ref); \
	HOST=aws-1-ap-southeast-1.pooler.supabase.com; \
	PGPASSWORD="$$(cat $(WORK)/$(PWFILE))" PGCONNECT_TIMEOUT=15 psql "host=$$HOST port=6543 user=postgres.$$REF dbname=postgres sslmode=require" -tAc 'select 1' 2>&1 | sed "s/$$REF/<ref>/g" | tail -1

# TP02: one network-restriction case. RESTR is an HCL list, e.g.
#   make netcase LEG=a CASE=c1 RESTR='["203.0.113.1/32"]'
# plan, apply, re-plan (the drift check), then read the applied lists back.
# Needs SUPABASE_ACCESS_TOKEN in the environment (sx ... -- make netcase ...).
.PHONY: netcase
netcase:
	@printf 'restrictions = %s\n' '$(RESTR)' > $(WORK)/net.auto.tfvars
	@$(MAKE) --no-print-directory plan STEP=$(CASE)-plan
	@$(MAKE) --no-print-directory apply STEP=$(CASE)-plan
	@$(MAKE) --no-print-directory plan STEP=$(CASE)-replan
	@REF=$$($(TOFU) output -raw project_ref); printf 'Authorization: Bearer %s\n' "$$SUPABASE_ACCESS_TOKEN" | curl -s -H @- https://api.supabase.com/v1/projects/$$REF/network-restrictions > $(EVID)/$(LEG)-$(CASE)-api.json
	@jq -c '{status, cidrs: .config.dbAllowedCidrs, cidrs_v6: .config.dbAllowedCidrsV6}' $(EVID)/$(LEG)-$(CASE)-api.json
