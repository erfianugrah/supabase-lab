#!/bin/sh
# Reads what Supabase logged for the probe traffic: the gateway's view of the
# Data API (edge_logs) and the shared pooler's view of Postgres clients
# (supavisor_logs). Needs SUPABASE_ACCESS_TOKEN and PVLAB_REF in the environment
# (use `sx SUPABASE_ACCESS_TOKEN -- ...`); OUT is the evidence dir. BACK is the
# window in minutes (the endpoint refuses more than 24 h).
set -eu
BACK=${BACK:-120}
q() { # name sql
  printf 'Authorization: Bearer %s\n' "$SUPABASE_ACCESS_TOKEN" | curl -s -G "https://api.supabase.com/v1/projects/$PVLAB_REF/analytics/endpoints/logs" -H @- \
    --data-urlencode "sql=$2" \
    --data-urlencode "iso_timestamp_start=$(date -u -v-"${BACK}"M +%FT%TZ)" \
    --data-urlencode "iso_timestamp_end=$(date -u -v+5M +%FT%TZ)" > "$OUT/logs-$1.json"
  echo "$1: $(jq -c '.result | length // .error' "$OUT/logs-$1.json")"
}
mkdir -p "$OUT"
# Data API: one row per (client address header, Cloudflare colo, marker); user agent is vnp/<marker>/<call>.
q edge-by-ip "select log_attributes['request.headers.cf_connecting_ip'] as cf_connecting_ip, log_attributes['request.cf.colo'] as colo, log_attributes['request.cf.asOrganization'] as as_org, splitByChar('/', log_attributes['request.headers.user_agent'])[2] as marker, log_attributes['response.status_code'] as status, count(*) as n from logs where source = 'edge_logs' and startsWith(log_attributes['request.headers.user_agent'], 'vnp/') group by cf_connecting_ip, colo, as_org, marker, status order by marker"
# Latency the gateway recorded (origin_time, microseconds in the log; read as-is), per marker.
q edge-origin-time "select splitByChar('/', log_attributes['request.headers.user_agent'])[2] as marker, log_attributes['request.cf.colo'] as colo, count(*) as n, quantile(0.5)(toFloat64OrNull(log_attributes['response.origin_time'])) as p50, quantile(0.95)(toFloat64OrNull(log_attributes['response.origin_time'])) as p95, quantile(0.99)(toFloat64OrNull(log_attributes['response.origin_time'])) as p99 from logs where source = 'edge_logs' and startsWith(log_attributes['request.headers.user_agent'], 'vnp/') group by marker, colo order by marker"
# Pooler: the authenticated client rows carry peer_ip (the client's address when local is false) and the client's application_name.
q supavisor-by-ip "select log_attributes['app_name'] as app_name, log_attributes['peer_ip'] as peer_ip, log_attributes['local'] as is_local_hop, log_attributes['mode'] as mode, count(*) as n from logs where source = 'supavisor_logs' and startsWith(log_attributes['app_name'], 'vnp-') and event_message like '%Connection authenticated%' group by app_name, peer_ip, is_local_hop, mode order by app_name"
