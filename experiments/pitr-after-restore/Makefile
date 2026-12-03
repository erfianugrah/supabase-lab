# pitr-after-restore: self-provisioning (Management API), no OpenTofu state.
# PAR01 creates one throwaway project on the Pro org (platform default compute,
# Micro, unless PVLAB_PAR_COMPUTE is set), applies pitr_7, writes markers, runs
# two or three restore-pitr calls and deletes the project in `finally`. PAR02 is
# read-only and watches a project you name. Billable while PAR01 runs; see
# README.md for the estimate.
#
#   SUPABASE_ACCESS_TOKEN=... PVLAB_ORG_PRO=<pro-org-slug> make ledger
#   SUPABASE_ACCESS_TOKEN=... PVLAB_PEER_PAR_SUBJECT=<ref> make watch
#
# Optional:
#   PVLAB_PAR_ARMS=gap,pre[,post]    which restores run after restore #1, in order
#   PVLAB_PAR_SPACING_S=30           seconds between markers (a target needs 3 s from each neighbour)
#   PVLAB_PAR_COMPUTE=small          compute size to request (default: the platform's)
#   PVLAB_PAR_ARCHIVE_WAIT_MIN=20    bound on each wait for the quoted window to pass a marker
#   PVLAB_PAR_KEEP=1                 skip teardown (delete par-* by hand: make sweep)
#   PVLAB_PAR_EVERY_S=60 PVLAB_PAR_WATCH_MIN=30   PAR02 sampling
ROOT := $(abspath ../..)
include $(ROOT)/harness/pvlab.mk
TS := $(shell date +%Y%m%d-%H%M%S)
# Prefix of the project names PAR01 creates; `sweep` deletes by it.
PREFIX ?= par-

.PHONY: test ledger watch sweep leftovers publish-evidence

test:
	@cd $(ROOT) && bun test experiments/pitr-after-restore

# PAR01: markers, restore #1, then the arms. 45 to 90 minutes: each restore waits for
# the quoted window to pass the marker it targets (the archiver's last archive time,
# 1 to 107 s old under a writer, RP06) and takes 30 to 80 s on a small database (RP02, RP10).
ledger:
	@test -n "$$SUPABASE_ACCESS_TOKEN" || (echo "export SUPABASE_ACCESS_TOKEN"; exit 1)
	@test -n "$(PVLAB_ORG_PRO)" || (echo "export PVLAB_ORG_PRO"; exit 1)
	@$(HARNESS_BUILD)
	@mkdir -p evidence/$(TS)
	@$(HARNESS_DETACH) nohup sh -c '$(HARNESS_RUN) --where local --experiment pitr-after-restore --only PAR01 --destructive --out evidence/$(TS)' > evidence/$(TS)/run.log 2>&1 < /dev/null &
	@echo "== detached; log: evidence/$(TS)/run.log =="

# PAR02: read endpoints only; not destructive, so no --destructive.
watch:
	@test -n "$$SUPABASE_ACCESS_TOKEN" || (echo "export SUPABASE_ACCESS_TOKEN"; exit 1)
	@test -n "$(PVLAB_PEER_PAR_SUBJECT)" || (echo "export PVLAB_PEER_PAR_SUBJECT=<ref of the project to watch>"; exit 1)
	@$(HARNESS_BUILD)
	@mkdir -p evidence/$(TS)
	@$(HARNESS_RUN) --where local --experiment pitr-after-restore --only PAR02 --out evidence/$(TS)
	@echo "== evidence/$(TS)/ =="

# Delete any project left behind by a run that died before its teardown.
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
