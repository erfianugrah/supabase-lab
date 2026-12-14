#!/usr/bin/env bash
# RC (catalogue scale): measure per-connection and per-statement cost of a
# catalogue built by catalog-gen.ts. usage: catalog-measure.sh <container> <tables>
# Everything runs inside the container over the local socket, as the
# authenticated role with a JWT claim set, so RLS and auth.uid() apply.
set -euo pipefail
C=$1; N=$2
CLAIMS='{"sub":"00000000-0000-0000-0000-000000000001","role":"authenticated"}'
SETUP="set role authenticated; select set_config('request.jwt.claims', '$CLAIMS', false);"
psqlc() { docker exec -i "$C" psql -U supabase_admin -d postgres -X -q -tA "$@"; }
tn() { printf 't_%04d' "$1"; }
# CacheMemoryContext and its direct children (relcache, catcache, index info, rules);
# PG 17 has no path column, so deeper descendants are not counted.
MEM="select (select sum(total_bytes) from pg_backend_memory_contexts where name = 'CacheMemoryContext' or parent = 'CacheMemoryContext') || ' all_bytes=' || (select sum(total_bytes) from pg_backend_memory_contexts)"

echo "== A. pgbench, 4 clients, 20 s: -C (new connection per transaction) vs warm"
docker exec -i "$C" sh -c "printf 'select 1;\n' > /tmp/q1.sql; printf '%s\n' \"set role authenticated;\" \"select set_config('request.jwt.claims', '$CLAIMS', false);\" 'select count(*) from public.t_0001 where tenant_id = 3;' > /tmp/q2.sql"
for f in q1 q2; do
  for mode in -C ""; do
    docker exec "$C" pgbench -U supabase_admin -d postgres -n $mode -c 4 -j 4 -T 20 -f /tmp/$f.sql 2>&1 \
      | grep -E 'latency average|average connection time|^tps' | sed "s/^/A $f ${mode:-warm}: /"
  done
done

echo "== B. planning time (ms): tables 1-6, two statements each, 10 fresh sessions"
for s in $(seq 1 10); do
  sql="$SETUP"
  for i in 1 2 3 4 5 6; do
    for k in 1 2; do sql="$sql explain (analyze, summary, format json) select count(*) from public.$(tn $i) where tenant_id = 3;"; done
  done
  printf '%s\n' "$sql" | psqlc | grep -o '"Planning Time": [0-9.]*' | awk -v s="$s" '{print "B s" s " stmt" NR " " $3}'
done

echo "== C. backend cache memory after touching K tables (one session)"
sql="$SETUP reset role; select 'C K=base cache_bytes=' || ($MEM); set role authenticated;"
k=0
for K in 1 12 100 300 600 1200; do
  [ "$K" -gt "$N" ] && break
  while [ "$k" -lt "$K" ]; do k=$((k+1)); sql="$sql select count(*) from public.$(tn $k) where tenant_id = 3;"; done
  sql="$sql reset role; select 'C K=$K cache_bytes=' || ($MEM); set role authenticated;"
done
printf '%s\n' "$sql" | psqlc | grep '^C '

if [ "$N" -ge 1200 ]; then
  echo "== D. planning time on cold tables 1100-1101 after 600 others in the same session"
  sql="$SETUP"
  for i in $(seq 1 600); do sql="$sql select count(*) from public.$(tn $i) where tenant_id = 3;"; done
  for i in 1100 1100 1101 1101; do sql="$sql explain (analyze, summary, format json) select count(*) from public.$(tn $i) where tenant_id = 3;"; done
  printf '%s\n' "$sql" | psqlc | grep -o '"Planning Time": [0-9.]*' | awk '{print "D stmt" NR " " $3}'
fi
