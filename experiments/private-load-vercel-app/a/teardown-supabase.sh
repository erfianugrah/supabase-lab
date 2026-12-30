#!/usr/bin/env bash
# sx SUPABASE_ACCESS_TOKEN -- bash teardown-supabase.sh : delete the project, then verify.
. "$(dirname "$0")/lib.sh"; R=$(ref)
api -X DELETE $MAPI/projects/$R -o /dev/null -w 'project DELETE %{http_code}\n'
api $MAPI/projects/$R -o "$STATE/body" -w 'project GET after delete %{http_code} '; jq -c '{status,message}' "$STATE/body" | sed "s/$R/<ref>/g"
api $MAPI/projects -o "$STATE/body" -w 'projects list %{http_code} '; jq -r --arg r "$R" '"matching ref: \([.[]|select(.ref==$r or .id==$r)]|length), named lab-plva-a*: \([.[]|select(.name|startswith("lab-plva-a"))]|length)"' "$STATE/body"
