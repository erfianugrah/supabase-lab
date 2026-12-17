ROOT := $(abspath ../..)
TS := $(shell date +%Y%m%d-%H%M%S)
PVLAB = bun $(ROOT)/harness/src/run.ts --where local --tests $(CURDIR)/tests --experiment trusted-partner-token --out $(CURDIR)/evidence/$(TS)

# Self-provisioning, no OpenTofu state. T00 creates one throwaway project
# (name prefix $(PVLAB_TPT_NAME_PREFIX)) in the Team-plan lab org and deletes it
# in `finally`; it also sweeps leftovers with that prefix at the end.
# Needs in the environment:
#   SUPABASE_ACCESS_TOKEN   the lab token (inject with sx, never print)
#   PVLAB_ORG_PRO           slug of the Team-plan lab org (lab convention: the
#                           variable name is historical, the slug is the Team org)
export PVLAB_TPT_NAME_PREFIX ?= tpt-lw16-

.PHONY: registry error-contract

registry:
	cd $(ROOT)/harness && bun run gen

# T00 error contract of the partner setup route for a non-partner caller, and
# the proxy role arms T01-T03 on the same project.
error-contract: registry
	$(PVLAB) --only T00 --destructive

.PHONY: publish-evidence

# Redacted copy of a run artifact plus its facts.md into out/<date>/ (committed).
publish-evidence:
	@test -n "$(RUN)" || (echo "RUN=evidence/<ts>/run-<stamp>.json required"; exit 1)
	@cd $(ROOT)/harness && bun scripts/publish-evidence.ts $(abspath $(RUN)) $(abspath .) $(if $(PUBLISH_ONLY),--only $(PUBLISH_ONLY),)
