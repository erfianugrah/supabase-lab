# pooler-login-burst: self-provisioning, no OpenTofu state. run.sh creates one
# Small project in the Team-plan lab org, runs the steps and deletes it.
#
#   make smoke    10 s steps at 0 and 50 per second (under 15 min)
#   make run      full run (about 1 hour)
#   make sweep    delete any plb-* project a dead run left behind
# The PAT comes from sx (SUPABASE_ACCESS_TOKEN) inside run.sh, never argv.
.PHONY: test smoke run sweep

test:
	@cd ../.. && bun test experiments/pooler-login-burst

smoke:
	@./run.sh --smoke

run:
	@./run.sh

sweep:
	@sx SUPABASE_ACCESS_TOKEN -- node lib/orchestrate.mjs --sweep
