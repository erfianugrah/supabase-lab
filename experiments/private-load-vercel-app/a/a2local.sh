#!/usr/bin/env bash
# sx SUPABASE_ACCESS_TOKEN -- bash a2local.sh : close Postgres (empty lists) and call every surface from this machine.
. "$(dirname "$0")/client.sh"
log "A2 re-close: $(bash "$HERE/restrict.sh" '{"dbAllowedCidrs":[],"dbAllowedCidrsV6":[]}')"; sleep 10
jwt a
for i in 1 2 3; do
  log "A2 local REST: $(curl -sS -m 20 -o /dev/null -w '%{http_code}' "https://$R.supabase.co/rest/v1/lab_notes?select=body" -H @"$STATE/h_pub" -H @"$STATE/h_auth_a") Auth user: $(curl -sS -m 20 -o /dev/null -w '%{http_code}' https://$R.supabase.co/auth/v1/user -H @"$STATE/h_pub" -H @"$STATE/h_auth_a") Storage: $(curl -sS -m 20 -o /dev/null -w '%{http_code}' https://$R.supabase.co/storage/v1/object/authenticated/lab/hello.txt -H @"$STATE/h_pub" -H @"$STATE/h_auth_a")"
done
log "A2 local pool 6543: $(mypool 6543)"; log "A2 local pool 5432: $(mypool 5432)"
log "A2 local direct 5432: $(PGPASSWORD=$(cat "$STATE/db_pass") PGCONNECT_TIMEOUT=10 psql "host=db.$R.supabase.co port=5432 user=postgres dbname=postgres sslmode=require" -Atc 'select 1' 2>&1 | redact | tr '\n' ' ')"
