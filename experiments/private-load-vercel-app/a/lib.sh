# Shared by the arm A scripts. Secrets live in $STATE (0700, files 0600), never in argv.
umask 077
STATE=${PLVA_STATE:-$HOME/.local/state/agent-work/private-load-vercel-app/a}
mkdir -p "$STATE"; chmod 700 "$STATE"
ref() { cat "$STATE/ref"; }
api() { printf 'Authorization: Bearer %s\n' "$SUPABASE_ACCESS_TOKEN" | curl -sS -m 60 -H @- "$@"; }
MAPI=https://api.supabase.com/v1
