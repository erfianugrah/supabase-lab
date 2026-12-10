#!/bin/sh
# usage: q.sh primary|standby -c "SQL" | -f file ; session pooler (5432) from the laptop (no IPv6 here)
# $1 side; password from the 0600 agent-work file
d=$(dirname "$0"); read P S < "$d/evidence/refs"; W=$HOME/.local/state/agent-work/standby-reverify
side=$1; shift
if [ "$side" = primary ]; then ref=$P; host=aws-0-us-west-2.pooler.supabase.com; else ref=$S; host=$(cat "$d/evidence/standby-pooler-host"); fi
PGHOST=$host PGPORT=5432 PGUSER=postgres.$ref PGPASSWORD=$(cat "$W/pw-$side") exec bun "$d/sql.ts" "$@"
