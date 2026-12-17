#!/bin/sh
# Thin Management API caller for dr-reverify. Token comes from the environment
# (run under: sx SUPABASE_ACCESS_TOKEN -- sh api.sh METHOD PATH [BODY_FILE]).
# Prints "HTTP <code> <ms>ms" on stderr and the body on stdout. Never echoes the token.
m="$1"; p="$2"; b="$3"
[ -n "${SUPABASE_ACCESS_TOKEN+x}" ] || { echo "SUPABASE_ACCESS_TOKEN unset" >&2; exit 2; }
out=$(mktemp)
if [ -n "$b" ]; then
  meta=$(printf 'Authorization: Bearer %s\n' "$SUPABASE_ACCESS_TOKEN" | curl -sS --max-time 90 -o "$out" -w '%{http_code} %{time_total}' -X "$m" -H @- -H 'Content-Type: application/json' --data @"$b" "https://api.supabase.com$p")
else
  meta=$(printf 'Authorization: Bearer %s\n' "$SUPABASE_ACCESS_TOKEN" | curl -sS --max-time 90 -o "$out" -w '%{http_code} %{time_total}' -X "$m" -H @- "https://api.supabase.com$p")
fi
echo "HTTP $meta" >&2
cat "$out"; rm -f "$out"
