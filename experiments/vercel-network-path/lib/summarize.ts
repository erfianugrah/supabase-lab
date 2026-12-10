/**
 * bun lib/summarize.ts <run-dir>...
 * Reads the per-call JSON files written by lib/run-all.sh and prints one
 * markdown table of latency percentiles (ms) and one list of observed remote
 * addresses. A file that is not JSON (a function timeout page) prints as ERR.
 */
import { readdirSync, readFileSync } from "node:fs";

interface St { n: number; p50?: number; p95?: number; p99?: number; min?: number; max?: number }
const f = (s?: St) => (s && s.n ? `${s.p50} / ${s.p95} / ${s.p99}` : "-");

const rows: string[] = [];
const remotes: string[] = [];
for (const dir of process.argv.slice(2)) {
  for (const name of readdirSync(dir).filter((n) => n.endsWith(".json")).sort()) {
    const m = name.match(/^(.+?)-(pdx|iad)-(.+)\.json$/);
    if (!m) continue;
    const [, run, region, what] = m;
    let j: any;
    try {
      j = JSON.parse(readFileSync(`${dir}/${name}`, "utf8"));
    } catch {
      rows.push(`| ${run} | ${region} | ${what} | ERR (not JSON: ${readFileSync(`${dir}/${name}`, "utf8").split("\n")[0].slice(0, 40)}) | | | | |`);
      continue;
    }
    const r = j.result ?? {};
    if (j.op === "rest") {
      const phases = r.mode !== "warm" ? `dns ${f(r.dns_ms)}; tcp ${f(r.tcp_ms)}; tls ${f(r.tls_ms)}; first byte after tls ${f(r.request_to_first_byte_ms)}` : `first byte ${f(r.request_to_first_byte_ms)}`;
      rows.push(`| ${run} | ${region} | ${what} | ${r.total_ms?.n ?? 0} (statuses ${JSON.stringify(r.statuses)}) | ${f(r.total_ms)} | ${phases} | | |`);
      remotes.push(`${run} ${region} ${what}: ${JSON.stringify(r.remote_addresses)}`);
    } else if (j.op === "pool" && r.mode === "fresh") {
      rows.push(`| ${run} | ${region} | ${what} | ${r.connect_total_ms?.n ?? 0} (errors ${r.errors}) | connect ${f(r.connect_total_ms)} | tcp ${f(r.tcp_connect_ms)}; tls+auth ${f(r.tls_and_auth_ms)} | select 1 ${f(r.first_query_select1_ms)} | table ${f(r.second_query_table_ms)} |`);
      remotes.push(`${run} ${region} ${what}: ${JSON.stringify(r.remote_addresses)} ident ${JSON.stringify(r.ident)}`);
    } else if (j.op === "pool") {
      rows.push(`| ${run} | ${region} | ${what} | ${r.table_query_ms?.n ?? 0} (errors ${r.errors}) | connect once ${r.connect_ms} | | select 1 ${f(r.select1_ms)} | table ${f(r.table_query_ms)} |`);
      remotes.push(`${run} ${region} ${what}: ${JSON.stringify(r.remote_addresses)} ident ${JSON.stringify(r.ident)}`);
    } else if (j.op === "direct") {
      rows.push(`| ${run} | ${region} | ${what} | ${r.reachable ? "reachable" : "unreachable"} | ${r.error ? `${r.error.code}: ${r.error.message}` : r.connect_ms} | | | |`);
    } else if (j.op === "headers") {
      remotes.push(`${run} ${region} headers: ${JSON.stringify(r.headers_seen_by_postgrest)}`);
    }
  }
}
console.log("| run | region | call | n | total p50 / p95 / p99 ms | phases p50 / p95 / p99 ms | q1 | q2 |");
console.log("|---|---|---|---|---|---|---|---|");
for (const r of rows) console.log(r);
console.log("\nremote addresses and idents:");
for (const r of remotes) console.log("- " + r);
