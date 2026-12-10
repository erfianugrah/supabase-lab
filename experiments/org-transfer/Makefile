ROOT := $(abspath ../..)
include $(ROOT)/harness/pvlab.mk
STAMP ?= $(shell date -u +%Y%m%d-%H%M%S)
IDS ?= OT01
OUT := $(CURDIR)/evidence/$(STAMP)

# Self-provisioning: OT01 builds its project with replica-parity's pair helper
# (name prefix `rpa-`) on the Pro org, moves it to the Team org and back, and
# deletes it in `finally`. No OpenTofu state.
# Environment (never written down in this repo):
#   SUPABASE_ACCESS_TOKEN   Management API PAT with access to both orgs
#   PVLAB_ORG_PRO           slug of a Pro-plan organization
#   PVLAB_ORG_TEAM          slug of a Team-plan organization
# e.g. sx SUPABASE_ACCESS_TOKEN -- env PVLAB_ORG_PRO=<slug> PVLAB_ORG_TEAM=<slug> make probe
PREFIX := rpa-

.PHONY: gen probe list unit cleanup publish-evidence gh-setup gh-project gh-repo gh-state gh-pr gh-push gh-transfer gh-teardown

gen:
	@$(HARNESS_BUILD)

unit:
	cd $(ROOT) && bun test experiments/org-transfer/lib

# OT01 ~40 min (replica setup dominates).
probe: gen
	@test -n "$$PVLAB_ORG_PRO" -a -n "$$PVLAB_ORG_TEAM" || (echo "PVLAB_ORG_PRO and PVLAB_ORG_TEAM are both required"; exit 1)
	@mkdir -p $(OUT)
	$(HARNESS_RUN) --tests $(CURDIR)/tests --where local \
	  --experiment org-transfer --only $(IDS) --destructive --out $(OUT)

list: gen
	$(HARNESS_RUN) --tests $(CURDIR)/tests --where local --list | grep OT

# ---- OT02, the GitHub arm (operator stages; see README) ----
# gh-setup: one Micro `ot02-gh-` project on the Team org (the source plan of
# the setup that prompted this arm; see AGENTS.md "Before adding an
# experiment") and one private throwaway repository holding
# github-branching's fixture apps/a on main.
# Prints the ref and repo to export as PVLAB_REF and PVLAB_ENDPOINT_REPO.
GH_OWNER ?= $(shell gh api user --jq .login 2>/dev/null)
GH_REPO ?= lab-ot02-$(STAMP)

gh-setup: gh-project gh-repo

gh-project:
	@test -n "$$PVLAB_ORG_TEAM" || (echo "PVLAB_ORG_TEAM required"; exit 1)
	@printf 'Authorization: Bearer %s\n' "$$SUPABASE_ACCESS_TOKEN" | curl -s -X POST https://api.supabase.com/v1/projects -H @- \
	  -H 'Content-Type: application/json' \
	  -d "{\"organization_slug\":\"$$PVLAB_ORG_TEAM\",\"name\":\"ot02-gh-$(STAMP)\",\"db_pass\":\"$$(uuidgen)Aa1!\",\"region\":\"ap-southeast-1\",\"desired_instance_size\":\"micro\"}" \
	  | jq -r '"PVLAB_REF=\(.id // .ref // .message)"'

# The fixture goes in through the contents API (one commit per file, made by
# GitHub), so no local commit and no signing key is involved.
FIXTURE := $(ROOT)/experiments/github-branching/fixture
gh-repo:
	@gh repo create $(GH_OWNER)/$(GH_REPO) --private --add-readme >/dev/null
	@cd $(FIXTURE) && for f in $$(rg --files apps/a); do \
	  gh api -X PUT repos/$(GH_OWNER)/$(GH_REPO)/contents/$$f -f message="ot02 fixture: $$f" -f content="$$(base64 < $$f | tr -d '\n')" >/dev/null || exit 1; done
	@echo "PVLAB_ENDPOINT_REPO=$(GH_OWNER)/$(GH_REPO)"

# One stage: OT02_STAGE=<label> make gh-state | gh-pr | gh-push | gh-transfer
gh-state: gen
	@mkdir -p $(OUT)
	$(HARNESS_RUN) --tests $(CURDIR)/tests --where local --experiment org-transfer --only OT02 --out $(OUT)
gh-pr: gen
	@mkdir -p $(OUT)
	$(HARNESS_RUN) --tests $(CURDIR)/tests --where local --experiment org-transfer --only OT02P --destructive --out $(OUT)
gh-push: gen
	@mkdir -p $(OUT)
	OT02_PUSH=1 $(HARNESS_RUN) --tests $(CURDIR)/tests --where local --experiment org-transfer --only OT02P --destructive --out $(OUT)
gh-transfer: gen
	@mkdir -p $(OUT)
	$(HARNESS_RUN) --tests $(CURDIR)/tests --where local --experiment org-transfer --only OT02T --destructive --out $(OUT)

# Teardown: the project (and its branches) and the throwaway repository.
gh-teardown:
	@printf 'Authorization: Bearer %s\n' "$$SUPABASE_ACCESS_TOKEN" | curl -s -o /dev/null -w "project DELETE %{http_code}\n" -X DELETE https://api.supabase.com/v1/projects/$$PVLAB_REF -H @-
	gh repo delete $$PVLAB_ENDPOINT_REPO --yes

# Safety net after a killed run: delete every project whose name starts with $(PREFIX).
cleanup:
	@printf 'Authorization: Bearer %s\n' "$$SUPABASE_ACCESS_TOKEN" | curl -s https://api.supabase.com/v1/projects -H @- \
	  | jq -r '.[] | select(.name | startswith("$(PREFIX)")) | .id' \
	  | while read r; do echo "deleting $$r"; \
	      printf 'Authorization: Bearer %s\n' "$$SUPABASE_ACCESS_TOKEN" | curl -s -o /dev/null -w "%{http_code}\n" -X DELETE https://api.supabase.com/v1/projects/$$r -H @-; done

publish-evidence:
	@test -n "$(RUN)" || (echo "RUN=evidence/<ts>/run-<stamp>.json required"; exit 1)
	@cd $(ROOT)/harness && bun scripts/publish-evidence.ts $(abspath $(RUN)) $(abspath .) $(if $(PUBLISH_ONLY),--only $(PUBLISH_ONLY),)
