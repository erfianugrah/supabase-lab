ROOT := $(abspath ../..)
TS := $(shell date +%Y%m%d-%H%M%S)
PVLAB = bun $(ROOT)/harness/src/run.ts --where local --tests $(CURDIR)/tests --experiment mcp-scoped-access --out $(CURDIR)/evidence/$(TS)

# Self-provisioning, no OpenTofu state. The arms that exist today (M00, M09)
# are read-only and need no project. Needs in the environment:
#   SUPABASE_ACCESS_TOKEN   the lab token (inject with sx, never print)
#   PVLAB_ORG_PRO           slug of the Team-plan lab org (M00e reads its members)
# M01-M07 and M10 are owner-gated (README "Batch 2 sitting"); they skip until the
# local OAuth store (lib/oauth.ts) holds the client, the consents and projects A/B.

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

.PHONY: projects-up projects-branches projects-down consent batch2 m06 m07

# Batch 2 sitting (README). Projects A and B before the consents.
projects-up:
	bun scripts/projects.ts up
projects-branches:
	bun scripts/projects.ts branches
projects-down:
	bun scripts/projects.ts down

# make consent ROLE=owner|dev|readonly|readgrant [NOSTORE=1]
consent:
	bun scripts/consent.ts $(ROLE) $(if $(NOSTORE),--no-store,)

# Read and write arms against A/B (M04, M05 revert what they create).
batch2: registry
	$(PVLAB) --only M01,M02,M03,M04,M05,M10 --destructive

# Polling arms: start, then click in the dashboard and type the UTC times into the RUNLOG.
m06: registry
	$(PVLAB) --only M06
m07: registry
	$(PVLAB) --only M07 --destructive
