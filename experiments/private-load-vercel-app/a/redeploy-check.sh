#!/usr/bin/env bash
# bash redeploy-check.sh : sequential pooler probes, keeping only deployment, instance, egress and outcome.
. "$(dirname "$0")/client.sh"
for i in 1 2 3 4 5; do r=$(probe op=pool | jq -c -f "$HERE/brief.jq"); log "$1 pool: $r"; sleep 2; done
