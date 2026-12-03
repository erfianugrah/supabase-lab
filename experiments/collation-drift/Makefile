# collation-drift: what happens to text indexes when the C library or ICU under
# a Postgres data directory changes (an image bump, a restore or a replica on
# a newer image, a different CPU architecture). Local Docker only: no managed
# project, no PAT, no OpenTofu state. Each module creates its own throwaway
# containers (old image creates the data directory, the new image starts on the
# SAME data directory) and removes them before returning. `make all` is the
# reproducible path: run every module, publish the artifact.
#
# Knobs (env): CD_ARMS (comma list of arm ids from lib/rig.ts, default all),
# CD_PORT (default 55446, loopback only), CD_ROWS (rows per prefix group,
# default 1500). One arm only:  make probe ONLY=CD01,CD02 CD_ARMS=deb11-deb12
#
# Images: seven pinned by digest in lib/rig.ts (Debian 11/12/13 PG 17 and Debian
# 12 PG 15 from Docker Hub, three supabase/postgres builds from public.ecr.aws),
# two per-platform manifests of postgres:17-bookworm pinned in
# tests/cd05-architecture.ts, and lab361-pg15-bionic:1, built from
# lib/bionic-pg15.Dockerfile on first use. A missing image is pulled or built.
ROOT := $(abspath ../..)
include $(ROOT)/harness/pvlab.mk
TS := $(shell date +%Y%m%d-%H%M%S)
LOCAL_ENV := .env
ONLY ?= CD01,CD02,CD03,CD04,CD05,CD06

.PHONY: all probe facts publish-evidence clean clean-images

$(LOCAL_ENV):
	@echo "PVLAB_LOCAL_DB_PASSWORD=$$(openssl rand -hex 16)" > $(LOCAL_ENV)
	@echo "$(LOCAL_ENV) written (gitignored)"

probe: $(LOCAL_ENV)
	@mkdir -p evidence/$(TS)
	@$(HARNESS_BUILD)
	@set -a; . ./$(LOCAL_ENV); set +a; \
	$(HARNESS_RUN) --where local --experiment collation-drift \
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

# Modules clean up after themselves; this removes anything a killed run left.
clean:
	-docker rm -f -v lab361-srv lab361-sby lab361-data
	-docker network rm lab361-net
	@rm -f $(LOCAL_ENV)

# The lab's own image (about 330 MB); rebuilt on the next probe.
clean-images:
	-docker image rm lab361-pg15-bionic:1
