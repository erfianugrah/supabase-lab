ROOT := $(abspath ../..)
STAMP ?= $(shell date -u +%Y%m%d)
OUT := $(CURDIR)/evidence/$(STAMP)-vnp

# Self-provisioning, no OpenTofu state: one Micro project in us-west-2 on the Team
# org and one Vercel project on a Hobby account with two functions (pdx1, iad1).
# Environment (never written down in this repo):
#   SUPABASE_ACCESS_TOKEN   Management API PAT with access to the Team org
#   PVLAB_ORG_TEAM          slug of a Team-plan organization
#   PVLAB_REF               the project ref `make project` printed
#   VNP_DIR                 0600 files db_pass and vnp_token live here (outside the repo)
#   The Vercel CLI must be logged in (`vercel whoami`).
# e.g. sx SUPABASE_ACCESS_TOKEN -- env PVLAB_ORG_TEAM=<slug> VNP_DIR=$$HOME/.local/state/agent-work/vercel-network-path make project

.PHONY: unit project seed deploy run summarize classify logs teardown

unit:
	cd $(ROOT) && bun test experiments/vercel-network-path/lib

# Creates lab-vnp-<date>, Micro, us-west-2, db password from $(VNP_DIR)/db_pass.
project:
	@test -n "$$PVLAB_ORG_TEAM" -a -f "$$VNP_DIR/db_pass" || (echo "PVLAB_ORG_TEAM and VNP_DIR/db_pass required"; exit 1)
	@printf 'Authorization: Bearer %s\n' "$$SUPABASE_ACCESS_TOKEN" | curl -s -X POST https://api.supabase.com/v1/projects -H @- \
	  -H 'Content-Type: application/json' \
	  -d "$$(jq -n --arg org "$$PVLAB_ORG_TEAM" --arg name "lab-vnp-$(STAMP)" --rawfile pw "$$VNP_DIR/db_pass" '{organization_slug:$$org,name:$$name,db_pass:$$pw,region:"us-west-2",desired_instance_size:"micro"}')" \
	  | jq -r '"PVLAB_REF=\(.id // .ref // .message)"'

# The probe table, the anon read policy and the header-echo RPC.
seed:
	@test -n "$$PVLAB_REF" || (echo "PVLAB_REF required"; exit 1)
	@printf 'Authorization: Bearer %s\n' "$$SUPABASE_ACCESS_TOKEN" | curl -s -X POST https://api.supabase.com/v1/projects/$$PVLAB_REF/database/query -H @- \
	  -H 'Content-Type: application/json' -d "$$(jq -n --rawfile q seed.sql '{query:$$q}')"

# Vercel: `vercel project create`, then the env vars from stdin (SB_HOST, SB_ANON,
# PG_POOLER_HOST, PG_POOLER_USER, PG_DB_HOST, PG_PASS, VNP_TOKEN as sensitive
# production vars), then this. Hobby accepted per-function regions in one deploy.
deploy:
	cd function && vercel deploy --prod --yes

# BASE is the production alias printed by `make deploy`; both regions, all ops.
run:
	@test -n "$$BASE" -a -f "$$VNP_DIR/vnp_token" || (echo "BASE and VNP_DIR/vnp_token required"; exit 1)
	@mkdir -p $(OUT)
	TOKEN_FILE=$$VNP_DIR/vnp_token OUT=$(OUT)/$(RUN) sh lib/run-all.sh $(RUN)

summarize:
	cd $(ROOT) && bun experiments/vercel-network-path/lib/summarize.ts $(OUT)/$(RUN)

# classify IPS="44.250.217.7 ..." against the ranges downloaded into evidence/<run>/ranges.
classify:
	cd $(ROOT) && bun experiments/vercel-network-path/lib/classify.ts $(OUT)/ranges $(IPS)

# Teardown: the Vercel project (name confirmation required) and the Supabase project.
teardown:
	vercel project remove lab-vnp-$(STAMP) --yes
	@printf 'Authorization: Bearer %s\n' "$$SUPABASE_ACCESS_TOKEN" | curl -s -o /dev/null -w "project DELETE %{http_code}\n" -X DELETE https://api.supabase.com/v1/projects/$$PVLAB_REF -H @-
