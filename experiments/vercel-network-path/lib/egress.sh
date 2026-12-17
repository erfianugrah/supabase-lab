#!/bin/sh
# Egress address spread: BURST concurrent `headers` calls per region (a burst
# makes Vercel start more than one function instance), each reporting the
# client address PostgREST saw. Needs BASE, TOKEN_FILE, OUT. One line per call:
# region, then the cf-connecting-ip PostgREST saw.
set -eu
BURST=${BURST:-12}
ROUNDS=${ROUNDS:-3}
mkdir -p "$OUT"
IFS= read -r VNP_TOK < "$TOKEN_FILE" || [ -n "${VNP_TOK:-}" ]
one() { # region round idx
  printf 'x-vnp-token: %s\n' "$VNP_TOK" | curl -s --max-time 60 -H @- "$BASE/api/$1?op=headers&marker=egress-$2-$3" \
    | jq -r --arg r "$1" '[$r, .result.headers_seen_by_postgrest["cf-connecting-ip"], .result.headers_seen_by_postgrest["cf-ray"]] | @tsv'
}
: > "$OUT/egress.tsv"
for round in $(seq 1 "$ROUNDS"); do
  for r in pdx iad; do
    i=0
    while [ "$i" -lt "$BURST" ]; do
      one "$r" "$round" "$i" >> "$OUT/egress.tsv" &
      i=$((i + 1))
    done
    wait
  done
  sleep 20
done
sort "$OUT/egress.tsv" | awk -F'\t' '{print $1, $2}' | sort | uniq -c
