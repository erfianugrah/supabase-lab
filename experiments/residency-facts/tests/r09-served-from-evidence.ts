/**
 * R09 - what a response, a hostname or the S3 endpoint reveals about WHERE
 * Storage, Auth and the database endpoints are served from.
 *
 * Three independent sources, each measured, none inferred from another:
 *
 *   R09a  Response headers of REST, Auth, Storage (list, public object),
 *         Realtime ping and a function. Every header name is recorded; any
 *         header whose name or value matches a region-ish pattern is listed
 *         with its value. The question is whether the platform ever says "this
 *         came from <region>" in a header.
 *   R09b  DNS: the project's public host, the direct storage host, the direct
 *         database host and the pooler hosts for the project's region, each IP
 *         classified as Cloudflare (published ranges) or AWS (published
 *         ip-ranges.json, region and service). The pooler CNAME is recorded
 *         verbatim. For Cloudflare-fronted hosts the IP says nothing about the
 *         origin region; for the database and pooler hosts it names one.
 *   R09c  Storage's S3-compatible endpoint, signed with SigV4 by hand (session
 *         token form: access key = project ref, secret = anon key, token =
 *         service_role JWT, the SS02 form; the LEGACY keys): HeadBucket, GetBucketLocation and
 *         ListBuckets with the project's region in the credential scope and
 *         with a different region. Real S3 answers a wrong region with the
 *         expected one and returns x-amz-bucket-region; this records what the
 *         platform's endpoint does.
 *
 * Asserts R09b only (the DB and pooler endpoints resolve into the project's
 * AWS region); R09a and R09c are recorded, not judged.
 * Creates one public bucket with one object and deletes it in the run.
 */
import { createHash, createHmac } from "node:crypto";
import dns from "node:dns/promises";
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { fetchKeys } from "../../../harness/src/platform";
import { VANTAGE_SLUG, ensureFunction, getKeys, h, projectRegion } from "../lib";

const BUCKET = "r09-public";
const OBJ = "probe.txt";
const REGIONISH = /(ap-northeast|seoul|\bicn\b|amazonaws|\bamz\b|\baws\b|region|\bx-sb-edge)/i;
// Header names whose values are per-request noise or credentials: listed by name only.
const NAME_ONLY = /^(set-cookie|authorization|sb-request-id|cf-ray|date|etag|content-length|age)$/i;

// ---- CIDR helpers (v4 and v6 as BigInt) ----
function ipToBig(ip: string): { v: 4 | 6; n: bigint } | null {
  if (/^\d+\.\d+\.\d+\.\d+$/.test(ip)) {
    return { v: 4, n: ip.split(".").reduce((a, o) => (a << 8n) + BigInt(o), 0n) };
  }
  if (!ip.includes(":")) return null;
  const [head, tail] = ip.split("::");
  const hs = head ? head.split(":") : [];
  const ts = tail !== undefined && tail !== "" ? tail.split(":") : [];
  const fill = tail === undefined ? 0 : 8 - hs.length - ts.length;
  const groups = [...hs, ...Array(fill).fill("0"), ...ts];
  if (groups.length !== 8) return null;
  return { v: 6, n: groups.reduce((a, g) => (a << 16n) + BigInt(`0x${g || "0"}`), 0n) };
}
function inCidr(ip: { v: 4 | 6; n: bigint }, cidr: string): number {
  const [base, len] = cidr.split("/");
  const b = ipToBig(base!);
  if (!b || b.v !== ip.v) return -1;
  const bits = ip.v === 4 ? 32n : 128n;
  const shift = bits - BigInt(len!);
  return b.n >> shift === ip.n >> shift ? Number(len) : -1;
}

interface AwsRanges {
  prefixes: Array<{ ip_prefix: string; region: string; service: string }>;
  ipv6_prefixes: Array<{ ipv6_prefix: string; region: string; service: string }>;
}

function classify(ip: string, cf: string[], aws: AwsRanges | null): string {
  const n = ipToBig(ip);
  if (!n) return "unparsed";
  if (cf.some((c) => inCidr(n, c) >= 0)) return "cloudflare";
  if (!aws) return "aws-ranges-unavailable";
  let best: { len: number; label: string } | null = null;
  const list = n.v === 4 ? aws.prefixes.map((p) => [p.ip_prefix, p.region, p.service]) : aws.ipv6_prefixes.map((p) => [p.ipv6_prefix, p.region, p.service]);
  for (const [cidr, region, service] of list as string[][]) {
    const l = inCidr(n, cidr!);
    if (l >= 0 && (!best || l > best.len)) best = { len: l, label: `aws ${region}/${service}` };
  }
  return best?.label ?? "unlisted";
}

// ---- SigV4 (header form) ----
const hmac = (k: Buffer | string, d: string) => createHmac("sha256", k).update(d).digest();
async function s3(
  ctx: Ctx,
  anon: string,
  service: string,
  region: string,
  method: string,
  path: string,
  query = "",
): Promise<{ status: number; headers: Headers; body: string }> {
  const host = ctx.apiHost;
  const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, "");
  const date = amzDate.slice(0, 8);
  const payload = createHash("sha256").update("").digest("hex");
  const hdrs: Record<string, string> = {
    host,
    "x-amz-content-sha256": payload,
    "x-amz-date": amzDate,
    "x-amz-security-token": service,
  };
  const names = Object.keys(hdrs).sort();
  const canonical = [
    method,
    path,
    query,
    ...names.map((n) => `${n}:${hdrs[n]}`),
    "",
    names.join(";"),
    payload,
  ].join("\n");
  const scope = `${date}/${region}/s3/aws4_request`;
  const sts = ["AWS4-HMAC-SHA256", amzDate, scope, createHash("sha256").update(canonical).digest("hex")].join("\n");
  const key = hmac(hmac(hmac(hmac(`AWS4${anon}`, date), region), "s3"), "aws4_request");
  const sig = createHmac("sha256", key).update(sts).digest("hex");
  const { host: _omit, ...send } = hdrs;
  const res = await fetch(`https://${host}${path}${query ? `?${query}` : ""}`, {
    method,
    headers: {
      ...send,
      authorization: `AWS4-HMAC-SHA256 Credential=${ctx.ref}/${scope}, SignedHeaders=${names.join(";")}, Signature=${sig}`,
    },
  });
  return { status: res.status, headers: res.headers, body: (await res.text()).slice(0, 240) };
}

const mod: TestModule = {
  id: "R09",
  title: "Evidence of where Storage, Auth and DB endpoints are served from",
  where: "local",
  requires: ["pat"],
  destructive: true, // bucket + object, and the echo function; cleaned up in-run
  async run(ctx: Ctx): Promise<TestResult[]> {
    const region = await projectRegion(ctx);
    const keys = await getKeys(ctx);
    if (!region || !keys.anon || !keys.service) {
      return [{ id: "R09a", title: this.title, status: "fail", detail: "missing project region or keys" }];
    }
    const base = `https://${ctx.apiHost}`;
    const svc = { apikey: keys.service, Authorization: `Bearer ${keys.service}` };
    const anon = { apikey: keys.anon, Authorization: `Bearer ${keys.anon}` };
    const results: TestResult[] = [];

    await ensureFunction(ctx, VANTAGE_SLUG); // gives a function surface to read headers from
    await fetch(`${base}/storage/v1/bucket`, {
      method: "POST",
      headers: { ...svc, "content-type": "application/json" },
      body: JSON.stringify({ id: BUCKET, name: BUCKET, public: true }),
    });
    await fetch(`${base}/storage/v1/object/${BUCKET}/${OBJ}`, {
      method: "POST",
      headers: { ...svc, "content-type": "text/plain" },
      body: `r09 ${Date.now()}`,
    });

    try {
      // ---- R09a: header sweep ----
      const probes: Record<string, { url: string; headers: Record<string, string> }> = {
        rest: { url: `${base}/rest/v1/`, headers: anon },
        auth_health: { url: `${base}/auth/v1/health`, headers: anon },
        auth_settings: { url: `${base}/auth/v1/settings`, headers: anon },
        storage_list: { url: `${base}/storage/v1/bucket`, headers: svc },
        storage_public_object: { url: `${base}/storage/v1/object/public/${BUCKET}/${OBJ}`, headers: {} },
        realtime_ping: { url: `${base}/realtime/v1/api/ping`, headers: anon },
        function: { url: `${base}/functions/v1/${VANTAGE_SLUG}?task=trace`, headers: anon },
      };
      const allNames = new Set<string>();
      const flagged: string[] = [];
      const perSurface: Record<string, string> = {};
      for (const [name, p] of Object.entries(probes)) {
        const res = await fetch(p.url, { headers: p.headers });
        await res.arrayBuffer();
        const names: string[] = [];
        res.headers.forEach((v, k) => {
          names.push(k);
          allNames.add(k);
          if (!NAME_ONLY.test(k) && (REGIONISH.test(k) || REGIONISH.test(v))) flagged.push(`${name}: ${k}=${v}`);
        });
        perSurface[`${name}_headers`] = `HTTP ${res.status}; ${names.sort().join(",")}`;
      }
      const sbNames = [...allNames].filter((n) => /^(sb-|x-sb-|x-amz|x-envoy)/i.test(n)).sort();
      results.push({
        id: "R09a",
        title: "response headers: any that name a region",
        status: "info",
        detail: flagged.length
          ? `region-ish headers: ${flagged.join(" | ")}`
          : `none of ${allNames.size} distinct header names across 7 responses carries a region-ish name or value (project region ${region}); platform headers seen: ${sbNames.join(", ")}`,
        measurements: { project_region: region, distinct_header_names: allNames.size, platform_header_names: sbNames.join(","), region_ish_matches: flagged.length, ...perSurface },
        evidence: flagged.join("\n"),
      });

      // ---- R09b: DNS to provider and region ----
      let aws: AwsRanges | null = null;
      try {
        aws = (await (await fetch("https://ip-ranges.amazonaws.com/ip-ranges.json")).json()) as AwsRanges;
      } catch {
        /* classified as aws-ranges-unavailable */
      }
      const cf: string[] = [];
      for (const f of ["ips-v4", "ips-v6"]) {
        try {
          cf.push(...(await (await fetch(`https://www.cloudflare.com/${f}`)).text()).split("\n").map((s) => s.trim()).filter(Boolean));
        } catch {
          /* leaves cloudflare unclassified */
        }
      }
      const hosts: Record<string, string> = {
        api_host: ctx.apiHost,
        storage_direct_host: `${ctx.ref}.storage.supabase.co`,
        db_direct_host: `db.${ctx.ref}.supabase.co`,
        pooler_aws0: `aws-0-${region}.pooler.supabase.com`,
        pooler_aws1: `aws-1-${region}.pooler.supabase.com`,
      };
      const dm: Record<string, string | number> = { project_region: region, aws_ranges_loaded: aws ? "yes" : "no", cf_ranges_loaded: cf.length };
      const dbRegions = new Set<string>();
      for (const [label, host] of Object.entries(hosts)) {
        const [a4, a6, cn] = await Promise.all([
          dns.resolve4(host).catch(() => [] as string[]),
          dns.resolve6(host).catch(() => [] as string[]),
          dns.resolveCname(host).catch(() => [] as string[]),
        ]);
        const classes = [...new Set([...a4, ...a6].map((ip) => classify(ip, cf, aws)))];
        dm[label] = classes.join(" | ") || "no records";
        if (cn.length) dm[`${label}_cname`] = cn.join(",");
        if (label.startsWith("db_") || label.startsWith("pooler_")) for (const c of classes) dbRegions.add(c);
      }
      const dbOk = [...dbRegions].length > 0 && [...dbRegions].every((c) => c.startsWith(`aws ${region}/`));
      results.push({
        id: "R09b",
        title: "DB and pooler endpoints resolve into the project's AWS region",
        status: dbOk ? "pass" : "fail",
        detail: dbOk
          ? `db direct host and pooler hosts classify as ${[...dbRegions].join(", ")}; public API host: ${dm.api_host}; direct storage host: ${dm.storage_direct_host}`
          : `db/pooler classes: ${[...dbRegions].join(", ") || "none"} (project region ${region})`,
        measurements: dm,
      });

      // ---- R09c: S3 endpoint and the region in the credential scope ----
      const sm: Record<string, string | number> = { project_region: region };
      const wrong = region === "us-east-1" ? "eu-west-1" : "us-east-1";
      const attempts: Array<[string, string, string, string, string]> = [
        ["head_bucket_right_region", region, "HEAD", `/storage/v1/s3/${BUCKET}`, ""],
        ["get_bucket_location_right_region", region, "GET", `/storage/v1/s3/${BUCKET}`, "location="],
        ["list_buckets_right_region", region, "GET", "/storage/v1/s3/", ""],
        ["head_bucket_wrong_region", wrong, "HEAD", `/storage/v1/s3/${BUCKET}`, ""],
        ["list_buckets_wrong_region", wrong, "GET", "/storage/v1/s3/", ""],
      ];
      // The session-token form needs the LEGACY anon and service_role JWTs; lib's
      // getKeys can return the sb_ keys, which sign nothing.
      const legacy = await fetchKeys(ctx).catch(() => null);
      if (!legacy) {
        results.push({ id: "R09c", title: "S3 endpoint", status: "skip", detail: "legacy anon/service_role keys absent" });
        return results;
      }
      const amzHeaders = new Set<string>();
      for (const [label, reg, method, path, query] of attempts) {
        const r = await s3(ctx, legacy.anon, legacy.service, reg, method, path, query);
        r.headers.forEach((_v, k) => {
          if (/^x-amz/i.test(k)) amzHeaders.add(k);
        });
        const bucketRegion = h(r.headers, "x-amz-bucket-region");
        const loc = /<LocationConstraint[^>]*>([^<]*)<\/LocationConstraint>/.exec(r.body)?.[1];
        const bodyNote = loc !== undefined ? ` LocationConstraint=${loc || "(empty)"}` : r.body ? ` body=${r.body.replace(/\s+/g, " ").slice(0, 120)}` : "";
        sm[label] = `HTTP ${r.status}${bucketRegion ? ` x-amz-bucket-region=${bucketRegion}` : ""}${bodyNote}`;
      }
      sm.x_amz_headers_seen = [...amzHeaders].sort().join(",") || "none";
      results.push({
        id: "R09c",
        title: "S3 endpoint: region in the credential scope, bucket location",
        status: "info",
        detail: `HeadBucket (credential scope ${region}): ${sm.head_bucket_right_region}; (scope ${wrong}): ${sm.head_bucket_wrong_region}; GetBucketLocation: ${sm.get_bucket_location_right_region}`,
        measurements: sm,
      });
      return results;
    } finally {
      await fetch(`${base}/storage/v1/bucket/${BUCKET}/empty`, { method: "POST", headers: svc }).catch(() => {});
      await fetch(`${base}/storage/v1/bucket/${BUCKET}`, { method: "DELETE", headers: svc }).catch(() => {});
    }
  },
};
export default mod;
