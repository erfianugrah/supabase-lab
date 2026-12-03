# extension-acl: who owns and who can write the tables an extension creates, on
# the public supabase/postgres 17.11 image and PostgREST in local Docker. No
# managed project, no PAT, no OpenTofu state. Each module starts its own
# throwaway containers (lab367-db, and lab367-rest on the user network
# lab367-net, loopback ports 55501 and 55502, 1500m each) and removes them
# before returning. `make all` is the reproducible path: run every module,
# publish the artifact.
#
# EA06 is the hosted-project module. It self-skips without a throwaway project
# (PVLAB_REF, SUPABASE_ACCESS_TOKEN, SUPABASE_ANON_KEY, PVLAB_EXTENSION_ACL_HOSTED=1)
# and was not run. EA07 runs the advisor's lint SQL from a local copy named by
# EXTENSION_ACL_SPLINTER_SQL (read the file first) and self-skips without it.
#
# One module only:  make probe ONLY=EA02
ROOT := $(abspath ../..)
include $(ROOT)/harness/pvlab.mk
TS := $(shell date +%Y%m%d-%H%M%S)
ONLY ?= EA01,EA02,EA03,EA04,EA05,EA06,EA07

.PHONY: all probe facts unit publish-evidence clean

probe:
	@mkdir -p evidence/$(TS)
	@$(HARNESS_BUILD)
	@$(HARNESS_RUN) --where local --experiment extension-acl \
		--only $(ONLY) --destructive --out evidence/$(TS) | tee evidence/$(TS)/console.log
	@echo "== evidence/$(TS)/ =="

# Render the newest run's measurements as markdown (quote from this, do not retype).
facts:
	@$(HARNESS_RUN) --facts $$(ls -t evidence/*/run-*.json | head -1)

# Pure-function tests of lib/ (no Docker).
unit:
	@cd $(ROOT) && bun test experiments/extension-acl/lib

# Redacted copy of a run artifact plus its facts.md into out/<date>/ (committed).
publish-evidence:
	@test -n "$(RUN)" || (echo "RUN=evidence/<ts>/run-<stamp>.json required"; exit 1)
	@cd $(ROOT)/harness && bun scripts/publish-evidence.ts $(abspath $(RUN)) $(abspath .)

all: probe
	@$(MAKE) --no-print-directory publish-evidence RUN=$$(ls -t evidence/*/run-*.json | head -1)

# Modules clean up after themselves; this removes anything a killed run left.
clean:
	-docker rm -f -v lab367-rest lab367-db
	-docker network rm lab367-net
