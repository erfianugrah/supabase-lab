/**
 * bun lib/classify.ts <ranges-dir> <ip>...
 * Prints, per address, its AWS ip-ranges.json entries (region, service) and its
 * Cloudflare list match. <ranges-dir> holds aws-ip-ranges.json, cf-ips-v4.txt
 * and cf-ips-v6.txt as downloaded in the run (evidence/<run>/ranges).
 */
import { readFileSync } from "node:fs";
import { classifyAws, classifyList, type AwsRanges } from "./cidr";

const [dir, ...ips] = process.argv.slice(2);
if (!dir || ips.length === 0) {
  console.error("usage: bun lib/classify.ts <ranges-dir> <ip>...");
  process.exit(2);
}
const aws = JSON.parse(readFileSync(`${dir}/aws-ip-ranges.json`, "utf8")) as AwsRanges;
const cf = [...readFileSync(`${dir}/cf-ips-v4.txt`, "utf8").split("\n"), ...readFileSync(`${dir}/cf-ips-v6.txt`, "utf8").split("\n")].map((s) => s.trim()).filter(Boolean);

for (const ip of ips) {
  const a = classifyAws(ip, aws);
  const row = {
    ip,
    aws: a.length ? a.map((m) => `${m.region}/${m.service}`).join(", ") : "no match",
    aws_prefix: a[0]?.prefix ?? null,
    cloudflare: classifyList(ip, cf),
  };
  console.log(JSON.stringify(row));
}
