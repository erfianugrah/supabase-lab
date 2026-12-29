# pooler-login-burst - pool-growth arm 20261229-104411

Plan: team (lab org); region ap-southeast-1; compute 4xlarge; vantage darwin arm64, 10 cores, node v26.15.1; comparison via direct_5432.
Dedicated pooler config via API: {"ignore_startup_parameters":"options,extra_float_digits","pool_mode":"transaction","server_idle_timeout":600,"server_lifetime":3600,"query_wait_timeout":80,"reserve_pool_size":1}.
N 260 (requested 260): pool size not reported by the API; N left as requested, check the server-conn timeline for a plateau below N. Pairs 3. Burst query: SELECT pg_sleep(0.2).
Server-connection filter: backend_type = 'client backend' and pid <> pg_backend_pid() and usename = 'postgres' and coalesce(application_name, '') NOT LIKE 'plb-direct-%'
Cleanup: {"deleted":true,"delete_http":200,"verified_absent":true}. Host clock drift 1 ms.

Wait = client latency minus the in-query sleep. Server conns come from pg_stat_activity polled every 100 ms on a direct connection.

| run | kind | N | wait p50 | p95 | max (ms) | errors | pool before | peak | time to peak (ms) | time to N (ms) | open rate conns/s | probes 6543 p50/p99 | probes direct p50/p99 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | cold 1 | 260 | 876.69 | 1626.79 | 1692.75 | 0 | 1 | 32 | 323 | - | 96 | 8.74/1669.77 | 8.55/34.57 |
| 2 | warm 1 | 260 | 814.05 | 1420.15 | 1618.75 | 0 | 32 | 32 | - | - | - | 9.92/1607.89 | 8.93/42.8 |
| 3 | cold 2 | 260 | 877.3 | 1626.59 | 1692.36 | 0 | 1 | 32 | 324 | - | 95.7 | 10.15/1657.91 | 9.16/56.43 |
| 4 | warm 2 | 260 | 819.59 | 1422.28 | 1620.62 | 0 | 32 | 32 | - | - | - | 9.43/1595.33 | 9.32/45.15 |
| 5 | cold 3 | 260 | 875.96 | 1624.04 | 1689.8 | 0 | 1 | 32 | 335 | - | 92.5 | 8.93/1624.75 | 8.62/43.11 |
| 6 | warm 3 | 260 | 814.12 | 1424.8 | 1622.01 | 0 | 32 | 32 | - | - | - | 8.9/1555.12 | 8.55/50.07 |

Run 1 (cold 1) wait by arrival rank (p50/max ms): 1-26: 131.61/518.89; 27-52: 297.6/516.45; 53-78: 446.44/613.6; 79-104: 641.34/1025.37; 105-130: 824.9/1028.35; 131-156: 885.66/1215.72; 157-182: 1102.63/1259.29; 183-208: 1308.34/1459.86; 209-234: 1440.66/1528.83; 235-260: 1626.79/1692.75

Run 2 (warm 1) wait by arrival rank (p50/max ms): 1-26: 17.36/212.05; 27-52: 212.64/413.05; 53-78: 213.49/615.38; 79-104: 612.88/822.17; 105-130: 615.05/822.15; 131-156: 813.93/1418.94; 157-182: 1017.67/1421.17; 183-208: 1217.42/1420.48; 209-234: 1216.77/1618.75; 235-260: 1417.57/1618.68

Run 3 (cold 2) wait by arrival rank (p50/max ms): 1-26: 159.74/370.65; 27-52: 286.1/410.79; 53-78: 475.01/666.76; 79-104: 629.18/918.9; 105-130: 888.6/1440.97; 131-156: 1021.76/1374.9; 157-182: 1012.04/1495.7; 183-208: 1291/1626.59; 209-234: 1384.92/1658.78; 235-260: 1566.29/1692.36

Run 4 (warm 2) wait by arrival rank (p50/max ms): 1-26: 19.06/621.03; 27-52: 213.77/1422.41; 53-78: 413.77/1422.2; 79-104: 415.81/1222.77; 105-130: 613.93/1619.52; 131-156: 620.26/1619.37; 157-182: 820.16/1620.62; 183-208: 1017.79/1421.29; 209-234: 1221.75/1422.3; 235-260: 1421.04/1423.34

Run 5 (cold 3) wait by arrival rank (p50/max ms): 1-26: 218.36/444.73; 27-52: 275.04/464.45; 53-78: 467.79/1662.62; 79-104: 993.35/1500.48; 105-130: 839.7/1662.31; 131-156: 898.76/1671.88; 157-182: 846.52/1680.49; 183-208: 963.8/1641.46; 209-234: 1326.64/1689.8; 235-260: 1394.92/1656.03

Run 6 (warm 3) wait by arrival rank (p50/max ms): 1-26: 12.54/12.85; 27-52: 213.94/1425.51; 53-78: 413.76/1424.57; 79-104: 419.37/1424.46; 105-130: 814.75/1621.45; 131-156: 1017.73/1425; 157-182: 1219.86/1622.01; 183-208: 1018.38/1619.76; 209-234: 820.35/1424.34; 235-260: 1015.83/1223.07
