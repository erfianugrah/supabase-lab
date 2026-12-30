#!/usr/bin/env bash
# sx SUPABASE_ACCESS_TOKEN -- bash a5b.sh : positive control for a direct call, keyed on the address Supabase reports.
. "$(dirname "$0")/client.sh"
post() { api -X POST $MAPI/projects/$R/database/query -H 'Content-Type: application/json' -d "$(jq -n --arg q "$1" '{query:$q}')" >/dev/null; }
seen() { curl -sS -m 20 -X POST https://$R.supabase.co/rest/v1/rpc/echo_headers -H @"$STATE/h_pub" -H 'Content-Type: application/json' -d '{}' | jq -r '."cf-connecting-ip"'; }
IP=$(seen); post "delete from private.ip_allow where true; insert into private.ip_allow values ('$IP')"
for i in 1 2 3; do log "A5 local, list=$IP (the address Supabase reports for this machine; ipify reports $(curl -4 -sS -m 10 https://api.ipify.org)): by_ip=$(curl -sS -m 20 "https://$R.supabase.co/rest/v1/lab_by_ip?select=body" -H @"$STATE/h_pub" -w ' [%{http_code}]' | tr -d '\n')"; done
post "delete from private.ip_allow where true"
