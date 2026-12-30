# Source this (bash): helpers that call the deployed probe and Supabase from this machine.
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"; HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd); R=$(ref)
BASE=${BASE:-https://lab-plva-a.vercel.app}
printf 'x-probe-token: %s\n' "$(cat "$STATE/probe_token")" > "$STATE/h_probe"
printf 'apikey: %s\n' "$(cat "$STATE/pub_key")" > "$STATE/h_pub"
jwt() { # jwt a|b : sign in from this machine, write the two header files
  jq -n --arg e "plva-$1@example.com" --rawfile p "$STATE/user_pass" '{email:$e,password:$p}' > "$STATE/s.json"
  curl -sS -m 30 "https://$R.supabase.co/auth/v1/token?grant_type=password" -H @"$STATE/h_pub" -H 'Content-Type: application/json' -d @"$STATE/s.json" | jq -r .access_token > "$STATE/t"
  printf 'x-user-jwt: %s\n' "$(cat "$STATE/t")" > "$STATE/h_xjwt_$1"
  printf 'Authorization: Bearer %s\n' "$(cat "$STATE/t")" > "$STATE/h_auth_$1"; rm "$STATE/s.json" "$STATE/t"
}
probe() { # probe 'op=..' [curl args]
  local q=$1; shift; curl -sS -m 70 "$BASE/api/probe?$q" -H @"$STATE/h_probe" "$@"; echo
}
log() { printf '%s %s\n' "$(date -u +%T)" "$*" | tee -a "$STATE/results.md"; }
mypool() { # mypool port : psql from this machine, verify-full
  node -e 'process.stdout.write(require(process.argv[1]))' "$HERE/function/lib/ca.js" > "$STATE/ca.pem"
  PGPASSWORD=$(cat "$STATE/db_pass") PGCONNECT_TIMEOUT=10 psql "host=$(cat "$STATE/pooler_host") port=$1 user=postgres.$R dbname=postgres sslmode=verify-full sslrootcert=$STATE/ca.pem" -Atc 'select current_user' 2>&1 | sed "s/$R/<ref>/g" | tr '\n' ' '; echo
}
redact() { sed "s/$R/<ref>/g"; }
