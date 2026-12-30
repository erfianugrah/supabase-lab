#!/usr/bin/env bash
# bash a7.sh : does anything the browser receives contain the Supabase host, ref or key? Fetched with `vercel curl`.
. "$(dirname "$0")/client.sh"; D=$(cat "$STATE/depurl"); cd "$STATE/deploy" || exit 1
rm -rf "$STATE/a7"; mkdir -p "$STATE/a7"
get() { timeout 60 vercel curl "$1" --deployment "$D" -- -s -D "$STATE/a7/$2.headers" -o "$STATE/a7/$2.body" >/dev/null 2>&1; }
get / html; get /app.js js; get '/api/page?format=json' json
KEY=$(cat "$STATE/pub_key")
for f in "$STATE"/a7/*; do log "A7 $(basename "$f"): bytes=$(wc -c < "$f" | tr -d ' ') ref=$(grep -c "$R" "$f") supabase=$(grep -ci supabase "$f") key=$(grep -cF -f "$STATE/pub_key" "$f") sb_prefix=$(grep -c 'sb_publishable\|sb_secret\|eyJ' "$f")"; done
log "A7 html: $(head -c 200 "$STATE/a7/html.body")"
log "A7 header names: $(cut -d: -f1 "$STATE/a7/html.headers" | tr -d '\r' | tr '\n' ' ')"
printf 'https://%s.supabase.co %s' "$R" "$KEY" > "$STATE/a7/control"
log "A7 control (file that does contain them): ref=$(grep -c "$R" "$STATE/a7/control") key=$(grep -cF -f "$STATE/pub_key" "$STATE/a7/control")"
rm -rf "$STATE/a7"
