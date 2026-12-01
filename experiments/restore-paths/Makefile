# restore-paths: self-provisioning, no OpenTofu state. Each module creates a
# throwaway project named rp-* on the org it needs and deletes it in
# `finally`. Needs SUPABASE_ACCESS_TOKEN in the environment and the org slugs:
#   PVLAB_ORG_PRO   (RP01, RP02, RP05)
#   PVLAB_ORG_FREE  (RP03; Free orgs allow 2 active projects)
#   PVLAB_ORG_TEAM  (RP04; RP04_ORG_ROLE=pro runs it on the Pro org instead)
#
# Runs from source with bun: `harness/dist/pvlab` is built for linux-x64 and
# will not start on a Mac.
ROOT := $(abspath ../..)
TS := $(shell date +%Y%m%d-%H%M%S)
OUT ?= evidence/$(TS)
PVLAB := cd $(ROOT) && bun harness/src/run.ts --tests experiments/restore-paths/tests --where local --experiment restore-paths --destructive

.PHONY: gen surface pitr pitr-micro pause daily rollback rpo size lag slots all

# The registry is generated and gitignored; regenerate after adding a module.
gen:
	cd $(ROOT)/harness && bun run gen

# RP01: Pro surface (pause, restore, clone, backups/restore, restore-pitr without PITR). Minutes, no add-on.
surface: gen
	$(PVLAB) --only RP01 --out experiments/restore-paths/$(OUT)

# RP02: PITR restore (pitr_7 on a Small project, about 10 minutes per run; RUNLOG 2026-10-20).
pitr: gen
	$(PVLAB) --only RP02 --out experiments/restore-paths/$(OUT)

# RP10: pitr_7 on a Micro project, the restart question, a second database across a PITR restore, and the project status plus a Data API read through the restore window (RP10d; 136 and 197 s per run on 2026-11-18 before the window was added, well under an hour of pitr_7; RUNLOG 2026-11-18).
pitr-micro: gen
	$(PVLAB) --only RP10 --out experiments/restore-paths/$(OUT)

# RP03: Free-plan pause/unpause, two cycles.
pause: gen
	$(PVLAB) --only RP03 --out experiments/restore-paths/$(OUT)

# RP04: daily-backup restore without PITR on a Team-org Micro project. ~4 minutes while backups/restore refuses, up to ~30 if it runs.
daily: gen
	$(PVLAB) --only RP04 --out experiments/restore-paths/$(OUT)

# RP05: what DELETE database/migrations?gte= does to schema, data and history, on production and on a git-less preview branch (RP05g, RP05i order of stored rollbacks, RP05j a failing stored rollback). R12 took 64 s with the branch before RP05i and RP05j.
rollback: gen
	$(PVLAB) --only RP05 --out experiments/restore-paths/$(OUT)

# RP06: PITR recovery point - lag of the latest recoverable instant under a light writer and idle,
# then a restore to it (Small, pitr_7 ~1 hour; RP06_PHASE_MIN per phase, default 20).
rpo: gen
	$(PVLAB) --only RP06 --out experiments/restore-paths/$(OUT)

# RP07: PITR restore time vs database size (RP07_SIZES_GB default 3,10; RP07_COMPUTE default small;
# disk grown once to RP07_DISK_GB, default 40). 36.6 to 46.5 minutes in the 2026-10-22/23 runs (R15, R18, R19, R22, R23).
size: gen
	$(PVLAB) --only RP07 --out experiments/restore-paths/$(OUT)

# RP08: PITR restore to the quoted latest instant while the WAL archiver is behind (heavy writers;
# RP08_ARMS default latest,explicit; RP08_WRITERS default 3). Small, disk grown once to RP08_DISK_GB (default 40).
lag: gen
	$(PVLAB) --only RP08 --out experiments/restore-paths/$(OUT)

# RP09: logical slots (pgoutput, wal2json via SQL, wal2json streamed with pg_recvlogical over direct IPv6)
# across resize Small->Medium->Small, read-replica create/remove and restart; then restore-point/undo.
# Needs pg_recvlogical on PATH and an IPv6 route. About 18 minutes (S1, S2); RP09_SETTLE_S (default 90) per op.
slots: gen
	$(PVLAB) --only RP09 --out experiments/restore-paths/$(OUT)

all: surface pitr pause daily rollback

.PHONY: publish-evidence

# Redacted copy of a run artifact plus its facts.md into out/<date>/ (committed).
publish-evidence:
	@test -n "$(RUN)" || (echo "RUN=evidence/<ts>/run-<stamp>.json required"; exit 1)
	@cd $(ROOT)/harness && bun scripts/publish-evidence.ts $(abspath $(RUN)) $(abspath .) $(if $(PUBLISH_ONLY),--only $(PUBLISH_ONLY),)
