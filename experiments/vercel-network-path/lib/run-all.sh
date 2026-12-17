#!/bin/sh
# Calls every probe op in both regions, interleaved, and writes one JSON file
# per call into $OUT. Needs BASE (https://<alias>), TOKEN_FILE (0600 file with
# the function's x-vnp-token) and OUT. The token goes to curl on stdin, never argv.
# Usage: BASE=... TOKEN_FILE=... OUT=... sh lib/run-all.sh <run-label>
set -eu
RUN=${1:?run label}
mkdir -p "$OUT"
IFS= read -r VNP_TOK < "$TOKEN_FILE" || [ -n "${VNP_TOK:-}" ]
call() { # region op-query outfile
  printf 'x-vnp-token: %s\n' "$VNP_TOK" | curl -s --max-time 400 -H @- "$BASE/api/$1?$2" > "$OUT/$3.json" || echo "curl exit $? for $3" >&2
  printf '%s %s %s\n' "$(date -u +%FT%TZ)" "$3" "$(jq -r '.wallMs // "ERR"' "$OUT/$3.json" 2>/dev/null || echo ERR)"
}
for spec in "env:op=env" \
  "headers:op=headers&marker=${RUN}-hdrs" \
  "rest-warm:op=rest&mode=warm&n=200&marker=${RUN}-rw" \
  "rest-cold:op=rest&mode=cold&n=200&marker=${RUN}-rc" \
  "rest-close:op=rest&mode=close&n=200&marker=${RUN}-rx" \
  "pool6543-fresh:op=pool&port=6543&mode=fresh&n=200&marker=${RUN}-p6f" \
  "pool6543-warm:op=pool&port=6543&mode=warm&n=200&marker=${RUN}-p6w" \
  "pool5432-fresh:op=pool&port=5432&mode=fresh&n=200&marker=${RUN}-p5f" \
  "pool5432-warm:op=pool&port=5432&mode=warm&n=200&marker=${RUN}-p5w" \
  "direct:op=direct&marker=${RUN}-dir"; do
  name=${spec%%:*}; qs=${spec#*:}
  for r in pdx iad; do call "$r" "$qs" "${RUN}-${r}-${name}"; done
done
