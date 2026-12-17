ROOT := $(abspath ../..)
TS := $(shell date +%Y%m%d-%H%M%S)
PVLAB = bun $(ROOT)/harness/src/run.ts --where local --tests $(CURDIR)/tests --experiment mcp-scoped-access --out $(CURDIR)/evidence/$(TS)

# Self-provisioning, no OpenTofu state. The arms that exist today (M00, M09)
# are read-only and need no project. Needs in the environment:
#   SUPABASE_ACCESS_TOKEN   the lab token (inject with sx, never print)
#   PVLAB_ORG_PRO           slug of the Team-plan lab org (M00e reads its members)
# M01-M08 and M10 are owner-gated and have no module yet; see README.

.PHONY: registry surface

registry:
	cd $(ROOT)/harness && bun run gen

# M00 (Management API surface, metadata, entitlements, members) and M09
# (default-connection metadata). Read-only, no project.
surface: registry
	$(PVLAB) --only M00,M09

.PHONY: publish-evidence

# Redacted copy of a run artifact plus its facts.md into out/<date>/ (committed).
publish-evidence:
	@test -n "$(RUN)" || (echo "RUN=evidence/<ts>/run-<stamp>.json required"; exit 1)
	@cd $(ROOT)/harness && bun scripts/publish-evidence.ts $(abspath $(RUN)) $(abspath .) $(if $(PUBLISH_ONLY),--only $(PUBLISH_ONLY),)
