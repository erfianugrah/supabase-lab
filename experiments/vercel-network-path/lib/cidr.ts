/**
 * CIDR membership for IPv4 and IPv6 without dependencies, and classification of
 * an address against AWS's published ip-ranges.json and Cloudflare's published
 * lists. BigInt arithmetic: an IPv6 address is 128 bits.
 */
import { isIP } from "node:net";

export function ipToBig(ip: string): { v: 4 | 6; n: bigint } {
  const fam = isIP(ip);
  if (fam === 4) {
    const p = ip.split(".").map(Number);
    return { v: 4, n: p.reduce((a, b) => (a << 8n) | BigInt(b), 0n) };
  }
  if (fam === 6) {
    // Expand "::" and an embedded IPv4 tail.
    let s = ip.toLowerCase();
    const tail = s.match(/(\d+\.\d+\.\d+\.\d+)$/);
    if (tail) {
      const q = tail[1].split(".").map(Number);
      s = s.slice(0, -tail[1].length) + ((q[0] << 8) | q[1]).toString(16) + ":" + ((q[2] << 8) | q[3]).toString(16);
    }
    const [head, rest] = s.split("::");
    const h = head ? head.split(":") : [];
    const t = rest !== undefined ? (rest ? rest.split(":") : []) : [];
    const groups = rest !== undefined ? [...h, ...Array(8 - h.length - t.length).fill("0"), ...t] : h;
    return { v: 6, n: groups.reduce((a, g) => (a << 16n) | BigInt(parseInt(g, 16)), 0n) };
  }
  throw new Error(`not an IP address: ${ip}`);
}

export function inCidr(ip: string, cidr: string): boolean {
  const [base, lenS] = cidr.split("/");
  const a = ipToBig(ip);
  const b = ipToBig(base);
  if (a.v !== b.v) return false;
  const bits = a.v === 4 ? 32n : 128n;
  const len = BigInt(lenS);
  const shift = bits - len;
  return a.n >> shift === b.n >> shift;
}

export interface AwsRanges {
  syncToken: string;
  createDate: string;
  prefixes: { ip_prefix: string; region: string; service: string; network_border_group: string }[];
  ipv6_prefixes: { ipv6_prefix: string; region: string; service: string; network_border_group: string }[];
}

export interface AwsMatch {
  prefix: string;
  region: string;
  service: string;
  network_border_group: string;
}

export function classifyAws(ip: string, ranges: AwsRanges): AwsMatch[] {
  const v4 = ipToBig(ip).v === 4;
  const list = v4 ? ranges.prefixes.map((p) => ({ prefix: p.ip_prefix, ...p })) : ranges.ipv6_prefixes.map((p) => ({ prefix: p.ipv6_prefix, ...p }));
  return list
    .filter((p) => inCidr(ip, p.prefix))
    .map((p) => ({ prefix: p.prefix, region: p.region, service: p.service, network_border_group: p.network_border_group }));
}

export function classifyList(ip: string, cidrs: string[]): string | null {
  return cidrs.find((c) => inCidr(ip, c)) ?? null;
}
