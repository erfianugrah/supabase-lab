# lock-table: SQLSTATE 53200 "out of shared memory" (max_locks_per_transaction and
# max_pred_locks_per_transaction hints) in local Docker. No managed project, no
# PAT, no OpenTofu state. Each module starts its own throwaway containers
# (lab362-<slot>, loopback 55451-55456, --memory 1g) and removes them before
# returning. LT04 is the hosted scaffold: it self-skips without a project ref and
# is never applied by `make all`.
#
# Knobs (env): ONLY (module ids, default LT01,LT02,LT03), LT_CONFIGS (LT02
# configuration ids; a trailing * is a prefix), LT_OPS (LT02 operations), LT_MAX_TABLES,
# LT_RESTORE_TOOLS (psql[,pg_restore]), LT_REPS, LT_DATA (disk|tmpfs, default disk), LT_TMPFS_MB,
# LT_PORT_BASE, LT_SLOT (0-5: container lab362-<slot>, port 55451+slot; lets two runs coexist). One configuration only:  make probe ONLY=LT02 LT_CONFIGS=sb17-mc90-l64
ROOT := $(abspath ../..)
TS := $(shell date +%Y%m%d-%H%M%S)
LOCAL_ENV := .env
ONLY ?= LT01,LT02,LT03

.PHONY: all probe facts publish-evidence test clean

$(LOCAL_ENV):
	@echo "PVLAB_LOCAL_DB_PASSWORD=$$(openssl rand -hex 16)" > $(LOCAL_ENV)
	@echo "$(LOCAL_ENV) written (gitignored)"

probe: $(LOCAL_ENV)
	@mkdir -p evidence/$(TS)
	@cd $(ROOT)/harness && bun scripts/gen-registry.ts >/dev/null
	@set -a; . ./$(LOCAL_ENV); set +a; \
	bun $(ROOT)/harness/src/run.ts --where local --experiment lock-table \
		--only $(ONLY) --destructive --out evidence/$(TS) | tee evidence/$(TS)/console.log
	@echo "== evidence/$(TS)/ =="

# Render the newest run's measurements as markdown (quote from this, do not retype).
facts:
	@bun $(ROOT)/harness/src/run.ts --facts $$(ls -t evidence/*/run-*.json | head -1)

# Redacted copy of a run artifact plus its facts.md into out/<date>/ (committed).
publish-evidence:
	@test -n "$(RUN)" || (echo "RUN=evidence/<ts>/run-<stamp>.json required"; exit 1)
	@cd $(ROOT)/harness && bun scripts/publish-evidence.ts $(abspath $(RUN)) $(abspath .)

# Unit tests for lib/ (pure helpers; no Docker).
test:
	@cd $(ROOT) && bun test experiments/lock-table/lib

all: probe
	@$(MAKE) --no-print-directory publish-evidence RUN=$$(ls -t evidence/*/run-*.json | head -1)

# Modules clean up after themselves; this removes only this experiment's own
# containers (lab362-<slot>) if a killed run left any.
clean:
	-docker rm -f -v lab362-0 lab362-1 lab362-2 lab362-3 lab362-4 lab362-5
