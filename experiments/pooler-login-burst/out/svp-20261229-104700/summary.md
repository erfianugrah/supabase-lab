# pooler-login-burst - supavisor arm 20261229-104700

Plan: team (lab org); region ap-southeast-1; compute 4xlarge; vantage darwin arm64, 10 cores, node v26.15.1; comparison via direct_5432.
Dedicated pooler config via API: {"ignore_startup_parameters":"options,extra_float_digits","pool_mode":"transaction","server_idle_timeout":600,"server_lifetime":3600,"query_wait_timeout":80,"reserve_pool_size":1}. Shared pooler mode reported: transaction; port 6543.
Cleanup: {"deleted":true,"delete_http":200,"verified_absent":true}. Host clock drift 4 ms.

Latencies are probe SELECT 1 round trips in ms, p50/p99/max, during the step. Connect ms is the load generator's login latency (worst process) p50/p95/p99/max.

| step | target | offered/s | ok/s | attempts/s | errors | connect ms p50/p95/p99/max | shared probe | dedicated probe | direct probe |
|---|---|---|---|---|---|---|---|---|---|
| V01 | dedicated | 100 | 100 | 100 | 0 | 117.1/180.8/252.2/1124.1 | 7.34/12.11/20.09 | 12.77/35.72/62.96 | 10.54/27.14/57.64 |
| V02 | shared | 100 | 100 | 100 | 0 | 40.1/46.2/48.6/152.3 | 7.45/11.2/12.38 | 9.4/17.42/28.06 | 9.11/16.67/35.46 |
| V03 | dedicated | 150 | 150 | 150 | 0 | 139.5/207/274.7/416 | 7.49/11.84/19.91 | 17.23/54.06/105.27 | 10.51/25.47/45.14 |
| V04 | shared | 150 | 150 | 150 | 0 | 49.2/55.6/59.1/96.6 | 7.44/12.08/37.59 | 9.65/19.13/52.3 | 9.54/18.92/58.83 |
| V05 | dedicated | 180 | 176.4 | 180 | 210 | 195.2/276/326/1176.3 | 7.52/11.74/215.77 | 29.82/79.34/89.33 | 10.6/22.99/47.68 |
| V06 | shared | 180 | 180 | 180 | 0 | 42.5/559.2/3062/4062.9 | 7.54/11.73/37.35 | 9.46/17.73/28.73 | 9.18/18.18/21.26 |

Load errors by text:
- 210 x dedicated: connect Unknown system error -65534 <redacted>:6543
