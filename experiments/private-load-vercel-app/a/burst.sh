#!/usr/bin/env bash
# bash burst.sh <label> [n<=60] : n concurrent op=pool probes, grouped by instance/egress/outcome.
. "$(dirname "$0")/client.sh"; n=${2:-25}; [ "$n" -le 60 ] || exit 1
for i in $(seq 1 "$n"); do probe op=pool > "$STATE/conc.$i" & done; wait
log "$1 $n concurrent: $(cat "$STATE"/conc.* | jq -cs -f "$HERE/summarise.jq")"
rm -f "$STATE"/conc.*
