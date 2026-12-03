# lock-queue: lock_timeout across a multi-statement migration, and the queue an
# ACCESS EXCLUSIVE migration builds behind itself, measured in local Docker on
# Postgres 17 + PgBouncer (transaction mode) + PostgREST. No managed project,
# no PAT, no OpenTofu state. Every arm starts a fresh stack (containers
# lab369-pg, lab369-pgb, lab369-rest on network lab369-net, loopback ports
# LQ_BASE_PORT to +3, default 55482-55485, each container capped at 1 GB) and
# removes it before returning.
#
# Knobs (env): LQ_BASE_PORT, LQ_REPS (default 3), LQ_TIME_SCALE (phase lengths,
# default 1; 0.3 for a smoke run), LQ_REST_RATE / LQ_POOL_RATE (req/s, 20 / 10),
# LQ02_ARMS / LQ03_ARMS / LQ04_ARMS (comma lists to run a subset).
ROOT := $(abspath ../..)
include $(ROOT)/harness/pvlab.mk
TS := $(shell date +%Y%m%d-%H%M%S)
LOCAL_ENV := .env
ONLY ?= LQ01,LQ02,LQ03,LQ04

.PHONY: all probe facts publish-evidence unit clean

$(LOCAL_ENV):
	@echo "PVLAB_LOCAL_DB_PASSWORD=$$(openssl rand -hex 16)" > $(LOCAL_ENV)
	@echo "$(LOCAL_ENV) written (gitignored)"

probe: $(LOCAL_ENV)
	@mkdir -p evidence/$(TS)
	@$(HARNESS_BUILD)
	@set -a; . ./$(LOCAL_ENV); set +a; \
	$(HARNESS_RUN) --where local --experiment lock-queue \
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

# Pure helpers (aggregation, config rendering, log parsing); no Docker.
unit:
	@cd $(ROOT) && bun test experiments/lock-queue

# Arms clean up after themselves; this removes anything a killed run left (own names only).
clean:
	-docker rm -f -v lab369-rest lab369-pgb lab369-pg
	-docker network rm lab369-net
	@rm -f $(LOCAL_ENV)
	@rm -f work/pgb/pgbouncer.ini work/pgb/userlist.txt
	@rmdir work/pgb work 2>/dev/null || true
