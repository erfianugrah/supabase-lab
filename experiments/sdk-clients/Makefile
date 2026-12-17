ROOT := $(abspath ../..)
STAMP ?= $(shell date -u +%Y%m%d-%H%M%S)
ARMS ?= GO01,PY01,GO02
OUT := $(CURDIR)/evidence/$(STAMP)

# Self-provisioning: SDK01 creates one `sdk-lw16-` project in the org passed as
# PVLAB_ORG_PRO (the Team-plan lab org by lab default) and deletes it in
# `finally`. No OpenTofu state.
# Environment (never written down in this repo):
#   SUPABASE_ACCESS_TOKEN   Management API PAT
#   PVLAB_ORG_PRO           slug of the Team-plan lab organization
# Inject them per command, e.g.
#   sx SUPABASE_ACCESS_TOKEN -- env PVLAB_ORG_PRO=<slug> make probe ARMS=GO01,PY01,GO02

.PHONY: venvs gen probe cleanup publish-evidence

# Python venvs (stdlib venv, no global install): v2 and v3 clients side by side.
venvs:
	cd py && for spec in "v2:supabase==2.34.1" "2.34.2:supabase==2.34.2" "v3:--pre supabase==3.0.0a3" "3.0.0a4:--pre supabase==3.0.0a4" "3.0.0a5:--pre supabase==3.0.0a5"; do \
	  d=.venv-$${spec%%:*}; [ -d $$d ] || python3.13 -m venv $$d; \
	  $$d/bin/pip install -q $${spec#*:}; done

gen:
	cd $(ROOT) && bun harness/scripts/gen-registry.ts >/dev/null

probe: gen
	@mkdir -p $(OUT)
	cd $(ROOT) && SDK_STAMP=$(STAMP) SDK_ARMS=$(ARMS) bun harness/src/run.ts \
	  --tests experiments/sdk-clients/tests --where local \
	  --experiment sdk-clients --only SDK01 --destructive --out $(OUT)/SDK01

# Safety net after a killed run: delete every project whose name starts with
# sdk-lw16- (a name filter, so unrelated projects are untouched) and list what
# is left.
cleanup:
	@printf 'Authorization: Bearer %s\n' "$$SUPABASE_ACCESS_TOKEN" | curl -s https://api.supabase.com/v1/projects -H @- \
	  | jq -r '.[] | select(.name | startswith("sdk-lw16-")) | .id' \
	  | while read r; do echo "deleting $$r"; \
	      printf 'Authorization: Bearer %s\n' "$$SUPABASE_ACCESS_TOKEN" | curl -s -o /dev/null -w "%{http_code}\n" -X DELETE https://api.supabase.com/v1/projects/$$r -H @-; done
	@printf 'Authorization: Bearer %s\n' "$$SUPABASE_ACCESS_TOKEN" | curl -s https://api.supabase.com/v1/projects -H @- \
	  | jq -r '[.[] | select(.name | startswith("sdk-lw16-"))] | length | "sdk-lw16- projects left: \(.)"'

# Redacted copy of a run artifact plus its facts.md into out/<date>/ (committed).
publish-evidence:
	@test -n "$(RUN)" || (echo "RUN=evidence/<ts>/SDK01/run-<stamp>.json required"; exit 1)
	@cd $(ROOT)/harness && bun scripts/publish-evidence.ts $(abspath $(RUN)) $(abspath .)
