ROOT := $(abspath ../..)
TS := $(shell date +%Y%m%d-%H%M%S)

# Self-provisioning: Z01 and Z02 each create one z0N-* nano project, pause it,
# sweep, restore and delete it in `finally`. No OpenTofu state. Pausing needs a
# pausable plan: a production Free org (PVLAB_ORG_FREE; 2 active projects per
# Free org) or a platform-plan org on the staging control plane
# (SUPABASE_MGMT_BASE_URL, SUPABASE_API_HOST_SUFFIX; see the README). Z01 and Z02
# take about 35 minutes each. Z03/Z04 need a parked fleet, see RUNLOG.md.
ONLY ?= Z02

.PHONY: probe sweep publish-evidence

probe:
	@test -n "$$SUPABASE_ACCESS_TOKEN" || (echo "SUPABASE_ACCESS_TOKEN not set"; exit 1)
	@test -n "$$PVLAB_ORG_FREE" || (echo "PVLAB_ORG_FREE not set"; exit 1)
	@cd $(ROOT) && bun harness/scripts/gen-registry.ts >/dev/null
	@mkdir -p evidence/$(TS)
	@PVLAB_ORG_SLUGS="$$PVLAB_ORG_FREE" caffeinate -i \
		bun $(ROOT)/harness/src/run.ts --where local --experiment s2z-wake \
		--only $(ONLY) --destructive --out evidence/$(TS)
	@echo "== evidence/$(TS)/ =="

# Confirm no z01-/z02- project is left on the org.
sweep:
	@printf 'Authorization: Bearer %s\n' "$$SUPABASE_ACCESS_TOKEN" | curl -s -H @- \
		https://api.supabase.com/v1/organizations/$$PVLAB_ORG_FREE/projects \
		| jq -r '.projects[] | select(.name | test("^z0[12]-")) | "\(.name) \(.status)"' ; echo "(empty above = clean)"

# Redacted copy of a run artifact plus its facts.md into out/<date>/ (committed).
publish-evidence:
	@test -n "$(RUN)" || (echo "RUN=evidence/<ts>/run-<stamp>.json required"; exit 1)
	@cd $(ROOT)/harness && bun scripts/publish-evidence.ts $(abspath $(RUN)) $(abspath .) $(if $(PUBLISH_ONLY),--only $(PUBLISH_ONLY),)
