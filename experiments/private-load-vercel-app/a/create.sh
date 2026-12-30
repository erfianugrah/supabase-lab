#!/usr/bin/env bash
# sx SUPABASE_ACCESS_TOKEN -- env PLVA_ORG_NAME=<team org name> bash create.sh
. "$(dirname "$0")/lib.sh"
[ -f "$STATE/db_pass" ] || openssl rand -hex 24 | tr -d '\n' > "$STATE/db_pass"
[ -f "$STATE/probe_token" ] || openssl rand -hex 24 | tr -d '\n' > "$STATE/probe_token"
[ -f "$STATE/user_pass" ] || openssl rand -hex 16 | tr -d '\n' > "$STATE/user_pass"
slug=$(api $MAPI/organizations | jq -r --arg n "$PLVA_ORG_NAME" '.[]|select(.name==$n)|.slug // .id')
[ -n "$slug" ] || { echo "org not found"; exit 1; }
api $MAPI/organizations/$slug | jq -c '{plan}'
jq -n --arg org "$slug" --arg name "lab-plva-a-$(date -u +%Y%m%d)" --rawfile pw "$STATE/db_pass" \
  '{organization_slug:$org,name:$name,db_pass:$pw,region:"ap-southeast-1",desired_instance_size:"micro"}' > "$STATE/create.json"
api -X POST $MAPI/projects -H 'Content-Type: application/json' -d @"$STATE/create.json" -o "$STATE/project.json" -w 'create %{http_code}\n'
rm "$STATE/create.json"
jq -c '{name,region,status,message}' "$STATE/project.json"
jq -r '.ref // .id' "$STATE/project.json" | tr -d '\n' > "$STATE/ref"
