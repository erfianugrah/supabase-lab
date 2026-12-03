# replica-parity: self-provisioning (Management API), no OpenTofu state. Each
# module creates a Small primary on the Pro org, applies pitr_7 (a replica waits
# for a completed physical backup; sfp-platforms S07), creates a same-region read
# replica, measures, then removes the replica and deletes the project in
# `finally`. Billable while it runs; see README.md for the estimate per target.
#
#   SUPABASE_ACCESS_TOKEN=... PVLAB_ORG_PRO=<pro-org-slug> make settings
#
# Optional for every target:
#   PVLAB_RPA_REGION=ap-southeast-1   PVLAB_RPA_ORG_ROLE=pro
#   PVLAB_RPA_KEEP=1                  skip teardown (delete rpa-* by hand: make sweep)
#   PVLAB_PEER_RPA_PRIMARY=<ref>      reuse a primary in RPA01, RPA03, RPA04 (never deleted;
#                                     DB_PASSWORD in the environment, else its password is reset)
#   PVLAB_RPA_REFS_FILE=<path outside git>  appends each created ref
ROOT := $(abspath ../..)
include $(ROOT)/harness/pvlab.mk
TS := $(shell date +%Y%m%d-%H%M%S)
# Prefix of the project names the modules create; `sweep` deletes by it.
PREFIX ?= rpa-

.PHONY: test settings volume feedback promote sweep leftovers publish-evidence

test:
	@cd $(ROOT) && bun test experiments/replica-parity

# RPA01: pg_settings on both nodes, postgres-config overrides on the replica.
# About 30 to 45 minutes. Knob: PVLAB_RPA1_ARMS=dump,propagate[,restart]
settings:
	@test -n "$$SUPABASE_ACCESS_TOKEN" || (echo "export SUPABASE_ACCESS_TOKEN"; exit 1)
	@test -n "$(PVLAB_ORG_PRO)$(PVLAB_PEER_RPA_PRIMARY)" || (echo "export PVLAB_ORG_PRO"; exit 1)
	@$(HARNESS_BUILD)
	@mkdir -p evidence/$(TS)
	@$(HARNESS_RUN) --where local --experiment replica-parity --only RPA01 --destructive --out evidence/$(TS)
	@echo "== evidence/$(TS)/ =="

# RPA02: replica volume vs the primary's disk, a grow with the replica attached,
# a replica created after the grow, a load. 90 to 150 minutes (the disk grow
# waits about 5 minutes, the follow watch 10, the load and catch-up the rest).
# Knobs: PVLAB_RPA2_PHASES=size,grow,load[,late]  PVLAB_RPA2_DISK_GB (24)
#   PVLAB_RPA2_GB (4)  PVLAB_RPA2_FOLLOW_MIN (10)  PVLAB_RPA2_CATCHUP_MIN (10)  PVLAB_RPA2_SERVE_MIN (60)
volume:
	@test -n "$$SUPABASE_ACCESS_TOKEN" || (echo "export SUPABASE_ACCESS_TOKEN"; exit 1)
	@test -n "$(PVLAB_ORG_PRO)" || (echo "export PVLAB_ORG_PRO (RPA02 never reuses a primary)"; exit 1)
	@$(HARNESS_BUILD)
	@mkdir -p evidence/$(TS)
	@$(HARNESS_DETACH) nohup sh -c '$(HARNESS_RUN) --where local --experiment replica-parity --only RPA02 --destructive --out evidence/$(TS)' > evidence/$(TS)/run.log 2>&1 < /dev/null &
	@echo "== detached; log: evidence/$(TS)/run.log =="

# RPA03: hot_standby_feedback on, replica transactions longer than
# max_standby_streaming_delay. 45 to 60 minutes. Knobs: PVLAB_RPA3_ARMS=A,B,L,Li,L10[,T]
#   PVLAB_RPA3_HOLD_S (120)  PVLAB_RPA3_ROWS (1500000)
feedback:
	@test -n "$$SUPABASE_ACCESS_TOKEN" || (echo "export SUPABASE_ACCESS_TOKEN"; exit 1)
	@test -n "$(PVLAB_ORG_PRO)$(PVLAB_PEER_RPA_PRIMARY)" || (echo "export PVLAB_ORG_PRO"; exit 1)
	@$(HARNESS_BUILD)
	@mkdir -p evidence/$(TS)
	@$(HARNESS_DETACH) nohup sh -c '$(HARNESS_RUN) --where local --experiment replica-parity --only RPA03 --destructive --out evidence/$(TS)' > evidence/$(TS)/run.log 2>&1 < /dev/null &
	@echo "== detached; log: evidence/$(TS)/run.log =="

# RPA04: observer with an operator step. The log names the replica identifier to
# promote; the wait is billable (PVLAB_RPA4_WAIT_MIN, default 90). Knobs:
#   PVLAB_RPA4_GB (1)  PVLAB_ENDPOINT_RPA_PROMOTE_URL=<url with {ref} and {replica}> (a route, if one is found)
promote:
	@test -n "$$SUPABASE_ACCESS_TOKEN" || (echo "export SUPABASE_ACCESS_TOKEN"; exit 1)
	@test -n "$(PVLAB_ORG_PRO)$(PVLAB_PEER_RPA_PRIMARY)" || (echo "export PVLAB_ORG_PRO"; exit 1)
	@$(HARNESS_BUILD)
	@mkdir -p evidence/$(TS)
	@$(HARNESS_DETACH) nohup sh -c '$(HARNESS_RUN) --where local --experiment replica-parity --only RPA04 --destructive --out evidence/$(TS)' > evidence/$(TS)/run.log 2>&1 < /dev/null &
	@echo "== detached; log: evidence/$(TS)/run.log (it prints the identifier to promote) =="

# Delete any project left behind by a run that died before its teardown
# (deleting a project removes its replica).
sweep:
	@test -n "$$SUPABASE_ACCESS_TOKEN" || (echo "export SUPABASE_ACCESS_TOKEN"; exit 1)
	@printf 'Authorization: Bearer %s\n' "$$SUPABASE_ACCESS_TOKEN" | curl -s -H @- https://api.supabase.com/v1/projects \
		| jq -r '.[] | select(.name | startswith("$(PREFIX)")) | .id' \
		| while read -r ref; do echo "deleting $$ref"; printf 'Authorization: Bearer %s\n' "$$SUPABASE_ACCESS_TOKEN" | curl -s -o /dev/null -w "%{http_code}\n" -X DELETE -H @- https://api.supabase.com/v1/projects/$$ref; done

# After a run, confirm nothing is left billing:
leftovers:
	@printf 'Authorization: Bearer %s\n' "$$SUPABASE_ACCESS_TOKEN" | curl -s -H @- https://api.supabase.com/v1/projects | jq -r '.[] | select(.name | startswith("$(PREFIX)")) | .name'

publish-evidence:
	@test -n "$(RUN)" || (echo "RUN=evidence/<ts>/run-<stamp>.json required"; exit 1)
	@cd $(ROOT)/harness && bun scripts/publish-evidence.ts $(abspath $(RUN)) $(abspath .) $(if $(ONLY),--only $(ONLY),)
