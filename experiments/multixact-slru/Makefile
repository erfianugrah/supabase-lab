# multixact-slru: MultiXact creation from hot-parent foreign keys, SLRU block
# reads and batch latency, in local Docker. No managed project, no PAT, no
# OpenTofu state. Containers are lab365-* on 127.0.0.1:55461-55469, server
# `--memory 2g`, pgbench client `--memory 1g`; every module removes the
# containers it created before returning.
#
# Knobs (env): MX_RUNS (runs per arm, default 3), MX_SECONDS (measured seconds
# per run, default 20). Example, one module with 5 runs:
#   make probe ONLY=MX02 MX_RUNS=5
# MX02 subset: make probe ONLY=MX02 MX02_LEVELS=default,x16 MX_RUNS=10
ROOT := $(abspath ../..)
include $(ROOT)/harness/pvlab.mk
TS := $(shell date +%Y%m%d-%H%M%S)
LOCAL_ENV := .env
ONLY ?= MX00,MX01,MX02,MX03,MX04,MX05,MX06

.PHONY: all probe facts publish-evidence unit clean

$(LOCAL_ENV):
	@echo "PVLAB_LOCAL_DB_PASSWORD=$$(openssl rand -hex 16)" > $(LOCAL_ENV)
	@echo "$(LOCAL_ENV) written (gitignored)"

probe: $(LOCAL_ENV)
	@mkdir -p evidence/$(TS)
	@$(HARNESS_BUILD)
	@set -a; . ./$(LOCAL_ENV); set +a; \
	$(HARNESS_RUN) --where local --experiment multixact-slru \
		--only $(ONLY) --destructive --out evidence/$(TS) | tee evidence/$(TS)/console.log
	@echo "== evidence/$(TS)/ =="

# Render the newest run's measurements as markdown (quote from this, do not retype).
facts:
	@$(HARNESS_RUN) --facts $$(ls -t evidence/*/run-*.json | head -1)

# Redacted copy of a run artifact plus its facts.md into out/<date>/ (committed).
publish-evidence:
	@test -n "$(RUN)" || (echo "RUN=evidence/<ts>/run-<stamp>.json required"; exit 1)
	@cd $(ROOT)/harness && bun scripts/publish-evidence.ts $(abspath $(RUN)) $(abspath .)

all: probe
	@$(MAKE) --no-print-directory publish-evidence RUN=$$(ls -t evidence/*/run-*.json | head -1)

unit:
	@cd $(ROOT) && bun test experiments/multixact-slru

# Modules clean up after themselves; this removes anything a killed run left
# (containers named lab365-* only).
clean:
	-docker rm -f -v $$(docker ps -aq --filter name='^lab365-')
	@rm -f $(LOCAL_ENV)
