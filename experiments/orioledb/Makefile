# orioledb: self-provisioning. The run creates one OrioleDB project, one heap
# control and three extra OrioleDB projects (feature battery, two conversion
# probes) through the Management API and deletes them in OR99 (and from a
# beforeExit / SIGINT hook). No OpenTofu state.
#
# Needs in the environment (nothing is written to disk by this Makefile):
#   SUPABASE_ACCESS_TOKEN  a PAT that can create projects in the org
#   PVLAB_ORG_PRO          slug of a Pro (or higher) organization
# Optional: PVLAB_ORG_TEAM, PVLAB_ORG_FREE (OR01c reads their entitlements),
# OR_NAME_PREFIX (project name prefix, default pvlab-orioledb), OR_REGION
# (default ap-southeast-1), OR_SIZE (default small), and the per-module knobs
# documented at the top of each tests/*.ts (OR_SIZES, OR_REPS, OR_PB_*, ...).
#
# Needs `pgbench` on PATH (OR05). Cost: five small-compute projects for the
# length of the run, plus the PITR add-on on two of them for a few minutes
# (OR09).
ROOT := $(abspath ../..)
include $(ROOT)/harness/pvlab.mk
TS := $(shell date +%Y%m%d-%H%M%S)
ONLY ?= OR01,OR02,OR03,OR04,OR05,OR06,OR07,OR08,OR09,OR10,OR99

.PHONY: all probe probe-local facts publish-evidence

all: probe

# Destructive on the projects it creates only. OR08 wedges two of them on purpose.
probe:
	@mkdir -p evidence/$(TS)
	@cd $(ROOT)/harness && bun scripts/gen-registry.ts >/dev/null
	bun $(ROOT)/harness/src/run.ts --where local --experiment orioledb \
		--only $(ONLY) --destructive --out evidence/$(TS) | tee evidence/$(TS)/console.log
	@echo "== evidence/$(TS)/ =="

# Render the newest run's measurements as markdown (quote from this, do not retype).
facts:
	@bun $(ROOT)/harness/src/run.ts --facts $$(ls -t evidence/*/run-*.json | head -1)

# Redacted copy of a run artifact plus its facts.md into out/<date>/ (committed).
publish-evidence:
	@test -n "$(RUN)" || (echo "RUN=evidence/<ts>/run-<stamp>.json required"; exit 1)
	@cd $(ROOT)/harness && bun scripts/publish-evidence.ts $(abspath $(RUN)) $(abspath .)

# OR16-OR19 and OR21: local Docker only (the public supabase/postgres OrioleDB
# image pinned in lib/local-rig.ts; no token, no org, no managed project).
# Names: lab155-or16-db, lab155-or17-db, lab155-or18-{pub,sub}, lab155-or19-{pub,sub},
# lab155-or21-{pri,restore}, plus networks lab155-or18-net / lab155-or19-net and
# volume lab155-or21-arch; each module removes its own. One module: make probe-local ONLY=OR18
# A killed run is cleaned by hand:
#   docker rm -f -v $(docker ps -aq --filter name=lab155-); docker volume rm -f lab155-or21-arch
LOCAL_ONLY ?= OR16,OR17,OR18,OR19,OR21
probe-local:
	@mkdir -p evidence/$(TS)
	@$(HARNESS_BUILD)
	@$(HARNESS_RUN) --where local --experiment orioledb \
		--only $(if $(filter command line,$(origin ONLY)),$(ONLY),$(LOCAL_ONLY)) --destructive --out evidence/$(TS) | tee evidence/$(TS)/console.log
	@echo "== evidence/$(TS)/ =="
