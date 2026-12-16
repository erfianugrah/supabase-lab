#!/bin/sh
# Usage: S=<source ref> T=<target ref> sx PAT1=SUPABASE_MGMT_PAT PAT0=SUPABASE_EXPERIMENTAL_PAT -- sh poll-clone.sh
# Poll a v0 clone target until ACTIVE_HEALTHY + clone COMPLETED (exit 0), FAILED (1) or 40 min (2).
[ -n "$S" ] && [ -n "$T" ] || { echo 'S and T required' >&2; exit 2; }
D=$(dirname "$0")/../dr-reverify
end=$(( $(date +%s) + 2400 ))
while [ $(date +%s) -lt $end ]; do
  p=$(SUPABASE_ACCESS_TOKEN=$PAT1 sh $D/api.sh GET /v1/projects/$T 2>/dev/null | jq -r '.status // "?"')
  c=$(SUPABASE_ACCESS_TOKEN=$PAT0 sh $D/api.sh GET /v0/database/$S/clone/status 2>/dev/null | jq -r --arg t $T '[.clones[]? | select(.target_project.ref==$t or .target_project_ref==$t) | .status] | first // (tostring)' 2>/dev/null)
  echo "$(date -u +%H:%M:%S) project=$p clone=$c"
  case "$p$c" in *FAILED*) exit 1;; esac
  [ "$p" = ACTIVE_HEALTHY ] && [ "$c" = COMPLETED ] && exit 0
  sleep 15
done
exit 2
