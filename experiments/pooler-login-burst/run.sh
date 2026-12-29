#!/usr/bin/env bash
# pooler-login-burst entry point. Unattended: creates one Small project in the
# Team-plan lab org (ap-southeast-1), runs every step, deletes the project and
# verifies it is gone, writes out/<stamp>/summary.{md,json}.
#
#   ./run.sh            full run on 4XL (PLB_SIZE overrides; about 1.3 hours)
#   ./run.sh --smoke    10 s steps at 0 and 50 per second only (under 15 min)
#   ./run.sh --arm pool-growth   round 2 arm A: query burst on a cold then warm
#                                dedicated pool (PGA_N, PGA_PAIRS, PGA_SRV_ADDR)
#   ./run.sh --arm supavisor     round 2 arm B: shared pooler login bursts next
#                                to the dedicated pooler (SVP_RATES, SVP_DUR_S)
#   add --dry-run to print the plan with no network, token or project
#
# The PAT is injected with sx when SUPABASE_ACCESS_TOKEN is not already set; it
# is never printed. PVLAB_ORG_TEAM overrides the team-org auto-detection.
set -uo pipefail
cd "$(dirname "$0")"
case " $* " in *" --dry-run "*) exec node lib/orchestrate.mjs "$@";; esac
if [ -z "${SUPABASE_ACCESS_TOKEN+x}" ] || [ -z "${SUPABASE_ACCESS_TOKEN}" ]; then
  command -v sx >/dev/null || { echo "set SUPABASE_ACCESS_TOKEN or install sx"; exit 2; }
  exec sx SUPABASE_ACCESS_TOKEN -- "$0" "$@"
fi
[ -d ../../node_modules/pg ] || { echo "run bun install at the repo root first"; exit 2; }
export PLB_STAMP="${PLB_STAMP:-$(date -u +%Y%m%d-%H%M%S)}"
prefix=""; case " $* " in *" --smoke "*) prefix="smoke-";; esac
case " $* " in *" --arm pool-growth "*) prefix="${prefix}pga-";; *" --arm supavisor "*) prefix="${prefix}svp-";; esac
mkdir -p "evidence/${prefix}${PLB_STAMP}"
# Failsafe: whatever happens to the node process, delete projects named plb-*.
trap 'node lib/orchestrate.mjs --sweep >>"evidence/${prefix}${PLB_STAMP}/run.log" 2>&1' EXIT
# caffeinate: a sleeping Mac voids every timing (see AGENTS.md, host sleep).
if command -v caffeinate >/dev/null; then
  caffeinate -i node lib/orchestrate.mjs "$@" 2>&1 | tee "evidence/${prefix}${PLB_STAMP}/run.log"
else
  node lib/orchestrate.mjs "$@" 2>&1 | tee "evidence/${prefix}${PLB_STAMP}/run.log"
fi
exit "${PIPESTATUS[0]}"
