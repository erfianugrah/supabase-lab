#!/usr/bin/env bash
# Creates the Vercel project (once), sets env vars from $STATE over stdin, deploys from a copy under $STATE.
. "$(dirname "$0")/lib.sh"; D=$(cd "$(dirname "$0")" && pwd); R=$(ref)
W=$STATE/deploy; mkdir -p "$W"; cp -R "$D/function/." "$W/"; cd "$W" || exit 1
if [ ! -d .vercel ]; then
  vercel project add lab-plva-a >/dev/null 2>&1; vercel link --project lab-plva-a --yes >/dev/null 2>&1 || exit 1
  add() { vercel env add "$1" production --sensitive >/dev/null 2>&1 && echo "env $1 ok" || echo "env $1 FAILED"; }
  printf %s "$R.supabase.co" | add SB_HOST
  add SB_PUB < "$STATE/pub_key"
  add PG_POOLER_HOST < "$STATE/pooler_host"
  printf %s "postgres.$R" | add PG_POOLER_USER
  add PG_PASS < "$STATE/db_pass"
  add PROBE_TOKEN < "$STATE/probe_token"
  add MTLS_CERT < "$STATE/mtls.crt"
  add MTLS_KEY < "$STATE/mtls.key"
  printf %s "plva-a@example.com" | add DEMO_EMAIL
  add DEMO_PASS < "$STATE/user_pass"
fi
timeout 300 vercel deploy --prod --yes > "$STATE/deploy.log" 2>&1; echo "deploy exit $?"
grep -Eo 'https://[a-z0-9.-]+\.vercel\.app' "$STATE/deploy.log" | sort -u
