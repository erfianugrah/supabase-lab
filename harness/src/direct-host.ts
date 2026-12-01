/**
 * Where to connect for the direct database host (db.<ref>.supabase.co:5432).
 *
 * Without the IPv4 add-on the name has an AAAA record and no A record. On the
 * macOS lab vantage behind WARP, getaddrinfo (node `dns.lookup`, which `pg`
 * uses) answers ENOTFOUND for such a name: the system resolver is set to
 * 'Request A records' only. `dns.resolve6` (c-ares, straight to the resolver)
 * returns the AAAA, and a TCP connect to that literal works (#255, 2026-12-01).
 * So connect to the literal and keep the hostname as the TLS server name.
 *
 * When the AAAA lookup fails or is empty the hostname is returned unchanged,
 * so the connect error is the one the system resolver gives and names the host.
 * A project WITH the IPv4 add-on also has an A record; this helper still picks
 * the AAAA, so a vantage without an IPv6 route fails on such a project where
 * getaddrinfo would have used the A record.
 */
import { resolve6 } from "node:dns/promises";

export interface DirectTarget {
  /** The AAAA literal, or the hostname when none resolved. */
  host: string;
  /** For `pg` `ssl`: unverified, SNI is the hostname even when `host` is a literal. */
  ssl: { rejectUnauthorized: false; servername: string };
}

export async function directTarget(host: string, resolver: (name: string) => Promise<string[]> = resolve6): Promise<DirectTarget> {
  const addrs = await resolver(host).catch(() => [] as string[]);
  return { host: addrs[0] ?? host, ssl: { rejectUnauthorized: false, servername: host } };
}
