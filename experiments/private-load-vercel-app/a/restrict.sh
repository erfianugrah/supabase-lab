#!/usr/bin/env bash
# sx SUPABASE_ACCESS_TOKEN -- bash restrict.sh            : GET network restrictions
# sx SUPABASE_ACCESS_TOKEN -- bash restrict.sh '<json>'   : POST .../apply with that body
. "$(dirname "$0")/lib.sh"; R=$(ref)
if [ -n "${1:-}" ]; then
  api -X POST $MAPI/projects/$R/network-restrictions/apply -H 'Content-Type: application/json' -d "$1" -w ' [HTTP %{http_code}]'; echo
else
  api $MAPI/projects/$R/network-restrictions -w ' [HTTP %{http_code}]'; echo
fi
