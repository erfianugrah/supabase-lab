#!/bin/sh
# usage: storage.sh <primary|standby> <cmd> [args]; key fetched per call with the Management API, never printed
d=$(dirname "$0"); read P S < "$d/evidence/refs"
side=$1; cmd=$2; shift 2; [ "$side" = primary ] && ref=$P || ref=$S
K=$(sx SUPABASE_ACCESS_TOKEN -- sh "$d/api.sh" GET "/v1/projects/$ref/api-keys?reveal=true" 2>/dev/null | jq -r '.[]|select(.name=="service_role")|.api_key')
[ -n "$K" ] || { echo "no key" >&2; exit 2; }
u=https://$ref.supabase.co/storage/v1
case $cmd in
  mkbucket) curl -sS -o - -w ' [HTTP %{http_code} %{time_total}s]\n' -X POST "$u/bucket" -H "Authorization: Bearer $K" -H "apikey: $K" -H 'Content-Type: application/json' -d "{\"id\":\"$1\",\"name\":\"$1\",\"public\":false}";;
  upload) printf '%s\n' "$3" > /tmp/stb-obj.$$; curl -sS -o - -w ' [HTTP %{http_code} %{time_total}s]\n' -X POST "$u/object/$1/$2" -H "Authorization: Bearer $K" -H "apikey: $K" -H 'Content-Type: text/plain' --data-binary @/tmp/stb-obj.$$; rm -f /tmp/stb-obj.$$;;
  get) curl -sS -o - -w ' [HTTP %{http_code} %{time_total}s]\n' "$u/object/authenticated/$1/$2" -H "Authorization: Bearer $K" -H "apikey: $K";;
  list) curl -sS -o - -w ' [HTTP %{http_code}]\n' -X POST "$u/object/list/$1" -H "Authorization: Bearer $K" -H "apikey: $K" -H 'Content-Type: application/json' -d '{"prefix":"","limit":10}';;
esac
