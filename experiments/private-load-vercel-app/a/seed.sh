#!/usr/bin/env bash
# sx SUPABASE_ACCESS_TOKEN -- bash seed.sh : schema, two users, one object, env values for Vercel.
. "$(dirname "$0")/lib.sh"; D=$(cd "$(dirname "$0")" && pwd); R=$(ref)
sql() { jq -n --arg q "$1" '{query:$q}' | { cat > "$STATE/q.json"; api -X POST $MAPI/projects/$R/database/query -H 'Content-Type: application/json' -d @"$STATE/q.json"; }; echo; }
sql "$(cat "$D/seed.sql")"
api "$MAPI/projects/$R/api-keys?reveal=true" -o "$STATE/keys.json"
jq -r '[.[]|select(.type=="publishable")][0].api_key' "$STATE/keys.json" | tr -d '\n' > "$STATE/pub_key"
jq -r '[.[]|select(.type=="secret")][0].api_key' "$STATE/keys.json" | tr -d '\n' > "$STATE/sec_key"
rm "$STATE/keys.json"
api $MAPI/projects/$R/config/database/pooler | jq -r '[.[]|select(.database_type=="PRIMARY")][0].db_host' | tr -d '\n' > "$STATE/pooler_host"
printf 'apikey: %s\n' "$(cat "$STATE/sec_key")" > "$STATE/h_sec"
H=https://$R.supabase.co
for u in a b; do
  jq -n --arg e "plva-$u@example.com" --rawfile p "$STATE/user_pass" '{email:$e,password:$p,email_confirm:true}' > "$STATE/u.json"
  id=$(curl -sS -m 30 $H/auth/v1/admin/users -H @"$STATE/h_sec" -H 'Content-Type: application/json' -d @"$STATE/u.json" | jq -r .id)
  echo "user $u ${id:0:8}"; sql "insert into public.lab_notes (owner, body) values ('$id','note one of $u'), ('$id','note two of $u')"
done
rm "$STATE/u.json" "$STATE/q.json"
curl -sS -m 30 -X POST $H/storage/v1/object/lab/hello.txt -H @"$STATE/h_sec" -H 'Content-Type: text/plain' --data-binary 'hello from storage'; echo
[ -f "$STATE/mtls.key" ] || openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=plva-client -keyout "$STATE/mtls.key" -out "$STATE/mtls.crt" 2>/dev/null
