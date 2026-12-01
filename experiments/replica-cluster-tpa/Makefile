ROOT := $(abspath ../..)
include $(ROOT)/harness/pvlab.mk
TS := $(shell date +%Y%m%d-%H%M%S)

COMPOSE := docker compose -f compose/docker-compose.yml
WORK := $(abspath work)
PG_IMAGE ?= postgres:15
# Checkout of the router Worker, with `bun install` already run in it. RC03 skips
# without it; RC01, RC02 and RC04 do not need it.
PG_ROUTER_DIR ?=
ONLY ?= RC01,RC02,RC03,RC04
# Host ports: PostgREST nodes from BASE_PORT, RC03's taps from +100, the router at +200.
BASE_PORT ?= 3300
# Smoke run on one version: make probe VERSIONS=16.6
VERSIONS ?=

.PHONY: pg-up pg-down probe unit

# The Postgres trio: a primary and two physical standbys. PostgREST nodes are
# started and removed by the modules themselves.
pg-up:
	@mkdir -p $(WORK)
	PG_IMAGE=$(PG_IMAGE) $(COMPOSE) up -d --wait
	@n=0; until [ "$$(docker exec rc-pg-a psql -U postgres -d postgres -At -c "select count(*) from pg_stat_replication where state = 'streaming'")" = 2 ]; do \
		n=$$((n+1)); [ $$n -lt 60 ] || (echo "standbys are not streaming after 60 s"; exit 1); sleep 1; done
	@echo "primary rc-pg-a with standbys rc-pg-b and rc-pg-c streaming"

# Removes the trio with its volumes and any PostgREST container a run left
# behind (label rc=1). work/ (per-node config, gitignored) is left for you to
# delete; every run rewrites it.
pg-down:
	$(COMPOSE) down -v --remove-orphans
	-docker ps -aq --filter label=rc=1 | xargs docker rm -f

# Needs `make pg-up` first. RC01-RC04 are local: no project, no PAT, no spend.
probe:
	@$(HARNESS_BUILD)
	@mkdir -p $(WORK) evidence/$(TS)
	PVLAB_ENDPOINT_WORK_DIR="$(WORK)" PVLAB_ENDPOINT_ROUTER_DIR="$(if $(PG_ROUTER_DIR),$(abspath $(PG_ROUTER_DIR)),)" \
		PVLAB_ENDPOINT_BASE_PORT="$(BASE_PORT)" PVLAB_ENDPOINT_VERSIONS="$(VERSIONS)" \
		$(HARNESS_RUN) --where local --experiment replica-cluster-tpa --only $(ONLY) --out evidence/$(TS)
	@echo "== evidence/$(TS)/ =="

unit:
	@cd $(ROOT) && bun test experiments/replica-cluster-tpa/lib
