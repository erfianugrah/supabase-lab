#!/usr/bin/env bash
# #445 control: does a pgoutput slot stream a large heap-only txn (streaming 'on', proto 4)?
# One container per image, local only. Usage: stream-ab.sh IMAGE NAME [extra postgres args]
set -euo pipefail
img=$1; name=$2; shift 2
export POSTGRES_PASSWORD=$(openssl rand -hex 12); export PGPASSWORD=$POSTGRES_PASSWORD; PGU=${PGU:-postgres}
docker rm -f -v "$name" >/dev/null 2>&1 || true
docker run -d --name "$name" -e POSTGRES_PASSWORD "$img" "$@" -c wal_level=logical -c logical_decoding_work_mem=64kB >/dev/null
trap 'docker rm -f -v "$name" >/dev/null 2>&1' EXIT
for i in $(seq 1 90); do docker exec "$name" pg_isready -U $PGU -h 127.0.0.1 >/dev/null 2>&1 && sleep 2 && docker exec "$name" pg_isready -U $PGU -h 127.0.0.1 >/dev/null 2>&1 && break; sleep 1; done
q() { docker exec -i -e PGPASSWORD "$name" psql -U $PGU -h 127.0.0.1 -d postgres -XAtq -v ON_ERROR_STOP=1 "$@"; }
q -c "select version()"
q -c "show shared_preload_libraries"
q -c "create table t (id int primary key, v text) using heap; create publication p for table t;"
q -c "select 'slot', lsn from pg_create_logical_replication_slot('s','pgoutput')"
q -c "insert into t select g, repeat(md5(g::text),6) from generate_series(1,20000) g"
q -c "select count(*) as msgs from pg_logical_slot_get_binary_changes('s', null, null, 'proto_version','4','streaming','on','publication_names','p')"
q -c "select 'stats', spill_txns, spill_bytes, stream_txns, stream_count, stream_bytes from pg_stat_replication_slots where slot_name='s'"
