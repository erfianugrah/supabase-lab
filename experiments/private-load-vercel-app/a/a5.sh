#!/usr/bin/env bash
# sx SUPABASE_ACCESS_TOKEN -- bash a5.sh : what Supabase sees, and RLS keyed on cf-connecting-ip.
. "$(dirname "$0")/client.sh"
allow() { # allow <ip|none> : replace the one-entry allow-list
  local q="delete from private.ip_allow where true"; [ "$1" = none ] || q="$q; insert into private.ip_allow values ('$1')"
  api -X POST $MAPI/projects/$R/database/query -H 'Content-Type: application/json' -d "$(jq -n --arg q "$q" '{query:$q}')" -w ' %{http_code}' | redact; echo
}
fn() { probe "$1" | jq -c '{egress, caller_ip_at_vercel, status, seen, by_ip, error}'; }
loc() { # direct call from this machine; args are extra curl headers
  local e g; e=$(curl -sS -m 20 -X POST https://$R.supabase.co/rest/v1/rpc/echo_headers -H @"$STATE/h_pub" -H 'Content-Type: application/json' -d '{}' -w ' [%{http_code}]' "$@" | tr -d '\n')
  g=$(curl -sS -m 20 "https://$R.supabase.co/rest/v1/lab_by_ip?select=body" -H @"$STATE/h_pub" -w ' [%{http_code}]' "$@" | tr -d '\n')
  printf 'echo=%s by_ip=%s' "$(printf %s "$e" | sed -E 's/"(host|apikey|authorization|x-api-key|sb-[a-z-]+|x-forwarded-host|x-original-[a-z-]+)":"[^"]*",? *//g' | head -c 700 | redact)" "$g" | redact
}
log "A5 allow none: $(allow none)"
log "A5 fn, list empty: $(fn op=rpc)"
EG=$(probe op=env | jq -r .egress); ME=$(curl -4 -sS -m 10 https://api.ipify.org)
log "A5 allow function egress $EG: $(allow $EG)"
for i in 1 2 3; do log "A5 fn, list=egress (match): $(fn op=rpc)"; done
log "A5 local, list=egress (non-match): $(loc)"
log "A5 local spoofing cf-connecting-ip=$EG: $(loc -H "cf-connecting-ip: $EG")"
log "A5 allow end-user (this machine) $ME: $(allow $ME)"
for i in 1 2 3; do log "A5 fn, list=end-user: $(fn op=rpc)"; done
log "A5 local, list=this machine (match): $(loc)"
log "A5 allow 192.0.2.7: $(allow 192.0.2.7)"
for i in 1 2; do log "A5 fn sends cf-connecting-ip=192.0.2.7: $(fn 'op=rpc&spoof=192.0.2.7')"; done
for i in 1 2; do log "A5 local sends cf-connecting-ip=192.0.2.7: $(loc -H 'cf-connecting-ip: 192.0.2.7')"; done
log "A5 fn sends x-forwarded-for=192.0.2.7: $(fn 'op=rpc&spoof=192.0.2.7&header=x-forwarded-for')"
log "A5 local sends x-forwarded-for=192.0.2.7: $(loc -H 'x-forwarded-for: 192.0.2.7')"
allow none >/dev/null
