/**
 * IP addresses by SHAPE, for the publish redactor and the tracked-file scan
 * (work-supabase-lab#454).
 *
 * The literal redaction in scripts/publish-evidence.ts only removes addresses
 * the operator names, so an address nobody listed reaches `out/`. On
 * 2026-12-29 a leak review found full IPv6 addresses of deleted lab databases in
 * run outputs, copied from raw errors such as `connect ECONNREFUSED
 * [2406:da18:...]:5432`. This module is the shape rule: one definition used
 * by the redactor (replace) and by ip-shape.test.ts (fail the build), so the
 * scan and the scrub cannot drift apart.
 *
 * An address that is meant to be there is allowed by RULE (documentation,
 * private, loopback and link-local ranges) or by an explicit entry in
 * IPV6_ALLOW / IPV4_ALLOW with a reason. Add to those deliberately; a lab
 * host's or caller's address is never an allowlist entry.
 */

const HEX_GROUP = /^[0-9a-fA-F]{1,4}$/;

/** Candidate token: hex digits and colons, not part of a longer word or dotted quad. */
const V6_CANDIDATE = /(?<![0-9A-Za-z:])[0-9A-Fa-f:]{4,}(?![0-9A-Za-z:]|\.\d)/g;

/**
 * Expand a strictly valid full or `::`-compressed IPv6 literal to 8 groups, or
 * return null. A shape that cannot be an address (times like `10:11:04:123`,
 * 12-group MAC or key fingerprints, a truncated prefix) returns null, and so does
 * an address whose groups are all two characters wide (`AA:BB:CC:DD:EE:FF:00:11`
 * is a fingerprint far more often than an address).
 */
export function expandIpv6(raw: string): number[] | null {
  const halves = raw.split("::");
  if (halves.length > 2) return null;
  const side = (s: string) => (s === "" ? [] : s.split(":"));
  const head = side(halves[0]!);
  const tail = halves.length === 2 ? side(halves[1]!) : [];
  const all = [...head, ...tail];
  if (!all.every((g) => HEX_GROUP.test(g))) return null;
  if (halves.length === 1) {
    if (head.length !== 8) return null;
  } else if (all.length > 7) return null;
  if (all.length < 4) return null;
  if (all.every((g) => g.length === 2)) return null;
  const fill = new Array<string>(8 - all.length).fill("0");
  return [...head, ...(halves.length === 2 ? fill : []), ...tail].map((g) => Number.parseInt(g, 16));
}

/** One IPv6 address found in text, with its offsets. */
export interface Found {
  value: string;
  index: number;
}

/**
 * Full IPv6 addresses (8 groups, or `::` compressed with at least 4 groups) in
 * text. A single trailing `:` (a sentence colon, `<v6>: connection refused`)
 * is not part of the address.
 */
export function findIpv6(text: string): Found[] {
  const out: Found[] = [];
  for (const m of text.matchAll(V6_CANDIDATE)) {
    let value = m[0];
    if (!expandIpv6(value) && value.endsWith(":") && !value.endsWith("::")) value = value.slice(0, -1);
    // Node prints `connect ECONNREFUSED <v6>:<port>` with no brackets, so the port reads as a group.
    // Report the address alone so redaction leaves the port: nine groups whose last is a decimal
    // port, or a compressed form whose last group is a 3-5 digit decimal port and whose remainder is
    // a valid address (two digits or fewer, `beef:1`, stay a group). A compressed address that really
    // ends in such a group keeps that one group in the clear; that is the cost of keeping ports.
    const cut = value.lastIndexOf(":");
    const last = value.slice(cut + 1);
    const prefix = value.slice(0, cut);
    const portLike = /^\d{1,5}$/.test(last) && Number(last) >= 1 && Number(last) <= 65535;
    if (portLike && !value.includes("::") && value.split(":").length === 9 && expandIpv6(prefix)) {
      out.push({ value: prefix, index: m.index! });
    } else if (portLike && value.includes("::") && last.length >= 3 && !prefix.endsWith(":") && expandIpv6(prefix)) {
      out.push({ value: prefix, index: m.index! });
    } else if (expandIpv6(value)) out.push({ value, index: m.index! });
  }
  return out;
}

/**
 * IPv6 addresses that may appear, each with the reason it is not a lab host or
 * caller. Compared case-insensitively, as the expanded value.
 */
export const IPV6_ALLOW: Record<string, string> = {
  // Cloudflare's public resolver (the IPv6 form of 1.1.1.1), queried on purpose by hostname-path.
  "2606:4700:4700::1111": "Cloudflare public DNS resolver",
  // The address a Cloudflare Worker presents as CF-Connecting-IP on cross-zone subrequests: a
  // Cloudflare-owned shared egress (2a06:98c0::/29), documented in the Cloudflare vendor text
  // quoted in docs/research/raw/2026-11-23-edge-private-api/ingress-front-door.md, and the
  // central finding of edge-private-flow H1. Not a lab host and not a caller.
  "2a06:98c0:3600::103": "Cloudflare Workers shared egress (edge-private-flow finding, vendor-documented)",
  // NAT64 (64:ff9b::/96) forms of the shared Supavisor pooler's public IPv4 A records, as the
  // pooler hostname resolved from an IPv6-only vantage in an edge-resilience error message.
  // Shared infrastructure, one per pooler node, not a project's own address.
  "64:ff9b::36a:6672": "shared pooler A record in NAT64 form (edge-resilience, ap-southeast-2)",
  "64:ff9b::dee:b77e": "shared pooler A record in NAT64 form (edge-resilience, ap-southeast-2)",
  // Invented fixture inside the AWS us-west-2 range 2600:1f14::/34, for the CIDR matcher's unit
  // test in experiments/vercel-network-path/lib/cidr.test.ts (the real address it was modelled on
  // is not kept).
  "2600:1f14:abcd:ef01:0:2:3:4": "synthetic fixture in AWS us-west-2 range (vercel-network-path cidr.test.ts)",
};

const ipv6AllowKeys = new Set(Object.keys(IPV6_ALLOW).map((a) => expandIpv6(a)!.join(":")));

/** Allowed by rule or by IPV6_ALLOW. */
export function isAllowedIpv6(addr: string): boolean {
  const g = expandIpv6(addr);
  if (!g) return true; // not an address
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // documentation, 2001:db8::/32 (RFC 3849)
  if (g.slice(0, 7).every((x) => x === 0) && (g[7] === 0 || g[7] === 1)) return true; // :: and ::1
  if ((g[0]! & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
  if ((g[0]! & 0xfe00) === 0xfc00) return true; // unique local fc00::/7
  return ipv6AllowKeys.has(g.join(":"));
}

const V4_RE = /(?<![0-9A-Za-z.])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![0-9A-Za-z]|\.\d)/g;

export function findIpv4(text: string): Found[] {
  return [...text.matchAll(V4_RE)].map((m) => ({ value: m[0], index: m.index! }));
}

/**
 * IPv4 addresses that may appear in a published artifact, each with a reason.
 * Rule-based ranges (documentation, private, loopback, link-local, 0.0.0.0)
 * are in isAllowedIpv4.
 */
export const IPV4_ALLOW: Record<string, string> = {
  // Public resolvers the DNS arms query on purpose.
  "1.1.1.1": "Cloudflare public DNS resolver",
  "8.8.8.8": "Google public DNS resolver",
  "9.9.9.9": "Quad9 public DNS resolver",
  // Edge Functions egress, an experiment's finding (edge-burst, AGENTS.md key facts).
  "13.214.168.194": "Edge Functions egress, ap-southeast-1 (edge-burst finding)",
  "13.214.202.160": "Edge Functions egress, ap-southeast-1 (edge-burst finding)",
  "34.227.61.74": "Edge Functions egress, us-east-1 (edge-burst finding)",
  // The mTLS echo's view of the Edge Function client (edge-private-flow `remote`): the same
  // class as the egress above, Supabase/AWS-owned Edge Runtime addresses, not the lab's.
  "54.179.73.206": "Edge Functions egress seen by the mTLS echo (edge-private-flow)",
  "56.10.122.236": "Edge Functions egress seen by the mTLS echo (edge-private-flow)",
  // Cloudflare anycast addresses: A records of the project API hostname (hostname-path), and
  // the Cloudflare edge hop appended to x-forwarded-for (edge-private-flow).
  "172.64.149.246": "Cloudflare anycast A record of the API host (hostname-path)",
  "104.18.38.10": "Cloudflare anycast A record of the API host (hostname-path)",
  "172.70.208.81": "Cloudflare edge hop in x-forwarded-for (edge-private-flow)",
  "162.158.88.85": "Cloudflare edge hop in x-forwarded-for (edge-private-flow)",
  "162.158.163.167": "Cloudflare edge hop in x-forwarded-for (edge-private-flow)",
  // Authoritative servers in a recorded `dig +trace` (hostname-path).
  "172.64.33.211": "neil.ns.cloudflare.com, dig +trace hop (hostname-path)",
  "185.24.64.57": "b.registrydns.co, dig +trace hop (hostname-path)",
  "198.41.0.4": "a.root-servers.net, dig +trace hop (hostname-path)",
  // Supavisor pooler public A records in an ENOTFOUND message (residency-facts, ap-northeast-2).
  "13.124.111.232": "shared pooler A record, ap-northeast-2 (residency-facts)",
  "15.165.245.138": "shared pooler A record, ap-northeast-2 (residency-facts)",
  // Version strings that are dotted quads.
  "17.6.1.178": "supabase/postgres image version",
  "17.6.1.136": "supabase/postgres image version",
  "17.6.1.141": "supabase/postgres image version",
  "17.6.1.171": "supabase/postgres image version",
  "15.14.1.178": "supabase/postgres image version",
  "1.0.1.4": "hasql-transaction version (PostgREST build)",
  "11.6.189.12": "V8 version reported by the Edge Runtime",
};

/** Allowed by rule or by IPV4_ALLOW. */
export function isAllowedIpv4(addr: string): boolean {
  const [a, b, c] = addr.split(".").map(Number) as [number, number, number, number];
  if (a === 0 && addr === "0.0.0.0") return true;
  if (a === 127) return true; // loopback
  if (a === 10) return true; // RFC 1918
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC 1918
  if (a === 192 && b === 168) return true; // RFC 1918
  if (a === 169 && b === 254) return true; // link-local
  if (a === 192 && b === 0 && c === 2) return true; // RFC 5737 TEST-NET-1
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  return Object.hasOwn(IPV4_ALLOW, addr);
}

/** Text directly before a dotted quad that marks it as a version, not an address. */
const VERSION_BEFORE = /(?:postgres|version|image|build|v8|\bv|["'=@_-])\W{0,3}$/i;

/**
 * Shape redaction: every full IPv6 address and, when `v4` is set, every IPv4
 * address that is not allowed becomes `<addr>` (IPv6) or `<ip>` (IPv4); a
 * port or surrounding brackets stay. An IPv4 quad right after `postgres `, `v`,
 * `version` and the like is a version string and is kept, so a new image tag is
 * not turned into `<ip>`. (The scan in ip-shape.test.ts has no such guess: it
 * needs IPV4_ALLOW to list a version, which is how a new one gets noticed.)
 */
export function redactIpShapes(text: string, opts: { v4?: boolean } = {}): string {
  let out = text;
  const v6 = findIpv6(out).filter((f) => !isAllowedIpv6(f.value));
  for (const f of v6.reverse()) out = out.slice(0, f.index) + "<addr>" + out.slice(f.index + f.value.length);
  if (opts.v4) {
    const v4 = findIpv4(out).filter((f) => !isAllowedIpv4(f.value) && !VERSION_BEFORE.test(out.slice(Math.max(0, f.index - 12), f.index)));
    for (const f of v4.reverse()) out = out.slice(0, f.index) + "<ip>" + out.slice(f.index + f.value.length);
  }
  return out;
}
