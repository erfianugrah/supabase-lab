#!/bin/sh
# Poll a data branch until its project is ACTIVE_HEALTHY and the source's clone
# row is COMPLETED (or a failure state). Run under: sx SUPABASE_ACCESS_TOKEN -- sh poll.sh SRC_REF BRANCH_ID BRANCH_REF
# Appends one line per sample to evidence/w1-poll.log. Exits 0 on success, 1 on failure, 2 on timeout (40 min).
src="$1"; bid="$2"; bref="$3"; A="$(dirname "$0")/../dr-reverify/api.sh"; log="$(dirname "$0")/evidence/w1-poll.log"
end=$(( $(date +%s) + 2400 ))
while [ "$(date +%s)" -lt "$end" ]; do
  b=$(sh "$A" GET "/v1/branches/$bid" 2>/dev/null | jq -r '.status // "?"')
  # GET /v1/projects/<branch ref> answers 404 for a branch project; /v1/branches/<id> carries its status.
  p="$b"
  c=$(sh "$A" GET "/v2/projects/$src/database/clone/status" 2>/dev/null | jq -c '[.data[]?.attributes | {status, ref: .target_project.ref}]')
  line="$(date -u +%FT%TZ) branch=$b project=$p clone=$c"
  echo "$line" | tee -a "$log"
  case "$p" in
    *FAILED*) exit 1 ;;
  esac
  echo "$c" | jq -e --arg r "$bref" 'any(.[]; .ref == $r and .status == "FAILED")' >/dev/null && exit 1
  if [ "$p" = "ACTIVE_HEALTHY" ] && echo "$c" | jq -e --arg r "$bref" 'any(.[]; .ref == $r and .status == "COMPLETED")' >/dev/null; then exit 0; fi
  sleep 15
done
exit 2
