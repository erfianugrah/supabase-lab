# pooler-login-burst - full run 20261229-055353

Plan: team (lab org); region ap-southeast-1; compute 4xlarge; vantage darwin arm64, 10 cores, node v26.15.1; comparison via direct_5432.
Image: supabase-postgres-17.12.0.012 (Postgres 17.12.0.012); PgBouncer bundled: unresolved per n/a at supabase/postgres@n/a.
ini template (n/a): auth_type undefined, auth_query "undefined", so_reuseport enabled: undefined, default_pool_size undefined.
Dedicated pooler config via API: {"pool_mode":"transaction"}.
Comparison path: direct_5432 (direct host resolves AAAA 1, A 0; direct 5432 reachable from this vantage). Plaintext (sslmode=disable) on 6543: accepted.
Metrics API pgbouncer families seen: pgbouncer_cached_dns_names, pgbouncer_cached_dns_zones, pgbouncer_config_max_client_connections, pgbouncer_config_max_user_connections, pgbouncer_databases, pgbouncer_databases_current_connections, pgbouncer_databases_disabled, pgbouncer_databases_max_connections, pgbouncer_databases_paused, pgbouncer_databases_pool_size, pgbouncer_free_clients, pgbouncer_free_servers, pgbouncer_in_flight_dns_queries, pgbouncer_login_clients, pgbouncer_pools, pgbouncer_pools_client_active_cancel_connections, pgbouncer_pools_client_active_connections, pgbouncer_pools_client_maxwait_seconds, pgbouncer_pools_client_waiting_cancel_connections, pgbouncer_pools_client_waiting_connections, pgbouncer_pools_server_active_cancel_connections, pgbouncer_pools_server_active_connections, pgbouncer_pools_server_being_canceled_connections, pgbouncer_pools_server_idle_connections, pgbouncer_pools_server_login_connections, pgbouncer_pools_server_testing_connections, pgbouncer_pools_server_used_connections, pgbouncer_stats_client_wait_seconds_total, pgbouncer_stats_queries_duration_seconds_total, pgbouncer_stats_queries_pooled_total, pgbouncer_stats_received_bytes_total, pgbouncer_stats_sent_bytes_total, pgbouncer_stats_server_in_transaction_seconds_total, pgbouncer_stats_sql_transactions_pooled_total, pgbouncer_up, pgbouncer_used_clients, pgbouncer_used_servers, pgbouncer_users, pgbouncer_version_info, process_cpu_seconds_total.
Cleanup: {"deleted":true,"delete_http":200,"verified_absent":true}. Host clock drift 8 ms (over 2000 means the machine slept and timings are void).

Latencies are probe SELECT 1 round trips in ms as p50/p95/p99/max from the vantage (they include the network round trip); n is the 6543 sample count.

| step | variant | target/s | ok/s | errors | loadgen cpu% (lag max ms) | 6543 p50/95/99/max | cmp p50/95/99/max | >50ms 6543 / cmp | waiting max | maxwait s | wait s delta | auth backends max | active max | idle-in-txn max | DB cpu% (max core) | srv active/login/idle max | process cpu s | n |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| S01 | baseline | 0 | - | - | - | 8.81/13.74/17.67/52.45 | 8.53/13.4/16.29/52.42 | 2 / 1 | 0 | 0 | 0 | 1 | 0 | 0 | 0.5 (1.4) | 0/0/2 | - | 1200 |
| S02 | tls | 200 | 186.8 | 788 | 25.9 (38.5) | 48.97/104.5/135.69/176.32 | 9.61/14.29/23.88/100.26 | 583 / 4 | 0 | 0 | 1.207 | 24 | 0 | 0 | 2.1 (23.7) | 0/0/40 | - | 1201 |
| S03 | plaintext | 200 | 189.6 | 620 | 13.2 (14) | 9.2/12.93/15.55/37.98 | 9/12.55/14.8/32.38 | 0 / 0 | 0 | 0 | 0.001 | 24 | 1 | 0 | 1.5 (2.3) | 0/0/46 | - | 1200 |
| S04 | plaintext | 400 | 226.5 | 10405 | 20.8 (11.97) | 9.87/14.61/19.23/62.28 | 9.65/13.87/19.18/56.56 | 1 / 1 | 0 | 0 | 0.002 | 24 | 1 | 0 | 1.3 (2.3) | 0/0/11 | - | 1200 |
| S05 | plaintext | 800 | 252 | 32879 | 41 (60.92) | 9.75/15.71/23.13/41.4 | 9.6/15.52/24.03/91.54 | 0 / 1 | 0 | 0 | 0.019 | 24 | 0 | 0 | 2.3 (5.6) | 0/0/35 | - | 1200 |
| S06 | tlsonly | 200 | 184.4 | 934 | 10.4 (41.94) | 23.69/49.37/58.98/81.88 | 9.52/13.41/17.68/25.48 | 52 / 0 | 0 | 0 | 0 | 24 | 0 | 0 | 2.5 (28.3) | 0/0/35 | - | 1200 |
| S07 | tlsonly | 400 | 215.2 | 11089 | 17.3 (18.63) | 9.45/984.45/1066.5/1090.82 | 10.1/14.65/18.68/34.73 | 153 / 0 | 0 | 0 | 0.042 | 24 | 0 | 0 | 5.8 (65.7) | 0/0/3 | - | 1167 |
| S08 | tlsonly | 800 | 256.4 | 32610 | 30.4 (39.68) | 9.53/960.85/1079.87/1411.15 | 9.85/15.71/21.67/71.62 | 159 / 2 | 0 | 0 | 0 | 24 | 0 | 0 | 3.5 (47.7) | 0/0/3 | - | 877 |
| S09 | tls | 200 | 182.2 | 1062 | 24.2 (24.82) | 47.01/97.36/111.73/121.66 | 10.02/14.42/18.03/30.97 | 557 / 0 | 0 | 0 | 0.39 | 24 | 1 | 0 | 6.5 (48.4) | 0/0/45 | - | 1200 |
| S10 | reuse | 200 | 200 | 0 | 1.2 (7.4) | 8.53/11.46/13.54/17.9 | 8.22/11.01/12.73/15.39 | 0 / 0 | 0 | 0 | 0 | 21 | 0 | 0 | 0.8 (5.2) | 0/0/45 | - | 1200 |

Load errors by text:
- 1850 x tls: connect Unknown system error -65534 <redacted>:6543
- 39726 x plaintext: connect Unknown system error -65534 <redacted>:6543
- 2718 x plaintext: connect ENETUNREACH <redacted>:6543
- 1460 x plaintext: timeout expired
- 38244 x tlsonly: connect Unknown system error -65534 <redacted>:6543
- 3246 x tlsonly: connect ENETUNREACH <redacted>:6543
- 3134 x tlsonly: timeout
- 9 x tlsonly: read ECONNRESET
