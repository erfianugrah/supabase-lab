# hnsw-plan-shapes: which query shapes use a pgvector HNSW index, what a tenant
# filter and iterative scans do to the answer, how pg_stat_statements and
# idx_scan see them, and how maintenance_work_mem shapes the build. Local
# Docker only: no managed project, no PAT, no OpenTofu state. Every module
# starts its own `lab368-*` container(s) on loopback ports 55471-55479, with a
# 2 GB memory limit, and removes them before returning. `make all` is the
# reproducible path: run every module, publish the artifact.
#
# Knobs (env): HPL_IMAGES (default pgvector,supabase; HP00 and HP01 run on each
# image, HP02-HP04 on the pgvector image only).
# One image only:  make probe ONLY=HP01 HPL_IMAGES=pgvector
ROOT := $(abspath ../..)
include $(ROOT)/harness/pvlab.mk
TS := $(shell date +%Y%m%d-%H%M%S)
LOCAL_ENV := .env
ONLY ?= HP00,HP01,HP02,HP03,HP04

.PHONY: all probe facts publish-evidence test clean

$(LOCAL_ENV):
	@echo "PVLAB_LOCAL_DB_PASSWORD=$$(openssl rand -hex 16)" > $(LOCAL_ENV)
	@echo "$(LOCAL_ENV) written (gitignored)"

probe: $(LOCAL_ENV)
	@mkdir -p evidence/$(TS)
	@$(HARNESS_BUILD)
	@set -a; . ./$(LOCAL_ENV); set +a; \
	$(HARNESS_RUN) --where local --experiment hnsw-plan-shapes \
		--only $(ONLY) --out evidence/$(TS) | tee evidence/$(TS)/console.log
	@echo "== evidence/$(TS)/ =="

# Render the newest run's measurements as markdown (quote from this, do not retype).
facts:
	@$(HARNESS_RUN) --facts $$(ls -t evidence/*/run-*.json | head -1)

# Redacted copy of a run artifact plus its facts.md into out/<date>/ (committed).
publish-evidence:
	@test -n "$(RUN)" || (echo "RUN=evidence/<ts>/run-<stamp>.json required"; exit 1)
	@cd $(ROOT)/harness && bun scripts/publish-evidence.ts $(abspath $(RUN)) $(abspath .)

# Unit tests of the pure helpers (no Docker).
test:
	@cd $(ROOT) && bun test experiments/hnsw-plan-shapes

all: probe
	@$(MAKE) --no-print-directory publish-evidence RUN=$$(ls -t evidence/*/run-*.json | head -1)

# Modules clean up after themselves; this removes only this experiment's named
# containers, if a killed run left any. .env holds a throwaway password.
clean:
	-docker rm -f -v lab368-hp00-pgvector lab368-hp00-supabase lab368-hp01-pgvector lab368-hp01-supabase lab368-hp02 lab368-hp03 lab368-hp04
	@$(RM) $(LOCAL_ENV)
