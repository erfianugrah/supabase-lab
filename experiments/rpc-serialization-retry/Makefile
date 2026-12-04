# rpc-serialization-retry: what PostgREST does when an RPC raises SQLSTATE 40001,
# measured in local Docker. No managed project, no PAT, no OpenTofu state. A
# supabase/postgres container (tmpfs data directory) and one PostgREST container
# of a pinned version at a time, on the private network lab364-net, ports
# 127.0.0.1:55491 (Postgres) and 55492 (PostgREST), 1 GB memory each.
# `make all` is the reproducible path: run every module, publish the artifact.
#
# Knobs (env):
#   RS_VERSIONS  PostgREST versions to run, comma separated (default: all five
#                pinned in lib/versions.ts); RS03 defaults to 14.18,16.6
#   RS_TRIALS    trials per arm (default 3)
#   RS_LONG      "all" runs RS01's e_wait arm on every retrying version (default: the
#                platform version only); the 120 s e_gone reads run on all of them
# One module, one version:  make probe ONLY=RS01 RS_VERSIONS=14.18
ROOT := $(abspath ../..)
include $(ROOT)/harness/pvlab.mk
TS := $(shell date +%Y%m%d-%H%M%S)
LOCAL_ENV := .env
ONLY ?= RS00,RS01,RS02,RS03,RS04

.PHONY: all probe facts publish-evidence unit clean

$(LOCAL_ENV):
	@echo "PVLAB_LOCAL_DB_PASSWORD=$$(openssl rand -hex 16)" > $(LOCAL_ENV)
	@echo "$(LOCAL_ENV) written (gitignored)"

probe: $(LOCAL_ENV)
	@mkdir -p evidence/$(TS)
	@$(HARNESS_BUILD)
	@set -a; . ./$(LOCAL_ENV); set +a; \
	$(HARNESS_RUN) --where local --experiment rpc-serialization-retry \
		--only $(ONLY) --destructive --out evidence/$(TS) | tee evidence/$(TS)/console.log
	@echo "== evidence/$(TS)/ =="

# Render the newest run's measurements as markdown (quote from this, do not retype).
facts:
	@$(HARNESS_RUN) --facts $$(ls -t evidence/*/run-*.json | head -1)

# Redacted copy of a run artifact plus its facts.md into out/<date>/ (committed).
publish-evidence:
	@test -n "$(RUN)" || (echo "RUN=evidence/<ts>/run-<stamp>.json required"; exit 1)
	@cd $(ROOT)/harness && bun scripts/publish-evidence.ts $(abspath $(RUN)) $(abspath .)

# One probe per module, each published before the next starts: the artifact is
# written when a probe ends, so a hang in a late module cannot take the earlier
# modules' results with it (the first full run lost RS01 that way, 2026-12-03).
all: $(LOCAL_ENV)
	@for m in $$(echo "$(ONLY)" | tr ',' ' '); do \
		$(MAKE) --no-print-directory probe ONLY=$$m || exit 1; \
		$(MAKE) --no-print-directory publish-evidence RUN=$$(ls -t evidence/*/run-*.json | head -1) || exit 1; \
	done

unit:
	@cd $(ROOT) && bun test experiments/rpc-serialization-retry/lib

# Removes only what this experiment created: containers labelled lab364=1 and
# the network lab364-net. A run that was killed leaves them behind.
clean:
	-docker ps -aq --filter label=lab364=1 | xargs docker rm -f -v
	-docker network rm lab364-net
	@rm -f $(LOCAL_ENV)
