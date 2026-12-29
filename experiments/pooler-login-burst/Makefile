# pooler-login-burst: self-provisioning, no OpenTofu state. run.sh creates one
# Small project in the Team-plan lab org, runs the steps and deletes it.
#
#   make smoke    10 s steps at 0 and 50 per second (under 15 min)
#   make run      full run (about 1 hour)
#   make sweep    delete any plb-* project a dead run left behind
#   make pool-growth   round 2 arm A (cold/warm pool growth), about 30 min
#   make supavisor     round 2 arm B (shared pooler vs dedicated), about 30 min
#   make plan-arms     dry-run plans of both arms, no network
# The PAT comes from sx (SUPABASE_ACCESS_TOKEN) inside run.sh, never argv.
.PHONY: test smoke run sweep pool-growth supavisor plan-arms

test:
	@cd ../.. && bun test experiments/pooler-login-burst

smoke:
	@./run.sh --smoke

run:
	@./run.sh

sweep:
	@sx SUPABASE_ACCESS_TOKEN -- node lib/orchestrate.mjs --sweep

pool-growth:
	@./run.sh --arm pool-growth

supavisor:
	@./run.sh --arm supavisor

plan-arms:
	@./run.sh --arm pool-growth --dry-run
	@./run.sh --arm supavisor --dry-run
