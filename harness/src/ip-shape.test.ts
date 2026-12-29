/**
 * No lab or caller IP address in tracked files (work-supabase-lab#454).
 *
 * Two scans plus the redactor cases that keep new artifacts clean at the source:
 *  - a full IPv6 address in ANY tracked (or add-able untracked) text file fails,
 *    except 2001:db8::/32 and the reasoned entries in IPV6_ALLOW;
 *  - an IPv4 address in an experiments/<name>/out/ artifact fails unless it is
 *    in a documentation, private, loopback or link-local range or in IPV4_ALLOW.
 * Fixtures here are invented. The IPv6 fixtures are shaped like the real leak
 * (`connect ECONNREFUSED [2406:da18:...]:5432`) but are not any host's address.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { redact } from "../scripts/publish-evidence";
import { gitLsFiles } from "./git-ls";
import { findIpv4, findIpv6, isAllowedIpv4, isAllowedIpv6, redactIpShapes } from "./ip-shape";

const ROOT = resolve(import.meta.dir, "../..");

// Invented addresses with the shape of a real database address. FIXTURES lists
// every address-shaped value this file may hold; the repo scan below also scans
// this file and fails on anything else, so a real address pasted in as a fixture
// fails the build (#454: the first draft of this file held two real ones).
const LEAK6 = "2406:da18:aaaa:bbbb:cccc:dddd:eeee:ffff";
const FIXTURES = new Set<string>([
  LEAK6,
  "2406:da18:aaaa::beef:1",
  "2406:da18:aaaa:bbbb::8015",
  "2406:da1c:1111:2222:3333:4444:5555:6666",
  "2600:1f14:1111:2222:3333:4444:5555:6666",
  // the next address after the allowlisted Workers egress, to prove exact matching
  "2a06:98c0:3600::104",
]);

describe("IPv6 shape", () => {
  test("a full address in a raw ECONNREFUSED is found and not allowed", () => {
    const found = findIpv6(`connect ECONNREFUSED [${LEAK6}]:5432`);
    expect(found.map((f) => f.value)).toEqual([LEAK6]);
    expect(isAllowedIpv6(LEAK6)).toBe(false);
  });
  test("compressed forms with at least four groups are found", () => {
    expect(findIpv6("from 2406:da18:aaaa::beef:1 now").map((f) => f.value)).toEqual(["2406:da18:aaaa::beef:1"]);
  });
  test("Node's unbracketed `<v6>:<port>` is an address plus a port, full and compressed", () => {
    const full = "2406:da1c:1111:2222:3333:4444:5555:6666";
    expect(findIpv6(`connect ECONNREFUSED ${full}:5432`).map((f) => f.value)).toEqual([full]);
    expect(findIpv6(`connect ECONNREFUSED ${LEAK6}:5432`).map((f) => f.value)).toEqual([LEAK6]);
    expect(findIpv6("connect ECONNREFUSED 2406:da18:aaaa:bbbb::8015:5432").map((f) => f.value)).toEqual(["2406:da18:aaaa:bbbb::8015"]);
    expect(redact(`connect ECONNREFUSED ${full}:5432`)).toBe("connect ECONNREFUSED <addr>:5432");
    expect(redact("connect ECONNREFUSED 2406:da18:aaaa:bbbb::8015:5432")).toBe("connect ECONNREFUSED <addr>:5432");
  });
  test("nine groups whose last is not a port, and times with a port, stay unflagged", () => {
    expect(findIpv6("a 1:2:3:4:5:6:7:8:99999 b 10:11:04:123:5432 c AA:BB:CC:DD:EE:FF:00:11:22").length).toBe(0);
  });
  test("a sentence colon after the address is not part of it", () => {
    expect(findIpv6(`peer ${LEAK6}: refused`).map((f) => f.value)).toEqual([LEAK6]);
  });
  test("times, fingerprints, truncated prefixes and lock strings are not addresses", () => {
    for (const s of [
      "at 10:11:04 and 2026:02:13:57",
      "1: 80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D",
      "AA:BB:CC:DD:EE:FF:00:11",
      "prefix 2406:da14:1772:... only",
      "2600:1f13:838:6e01: truncated",
      "lock 2406:FAIL and ::1 and fe80::1",
      "ts 10:00:01:123",
    ])
      expect(findIpv6(s).filter((f) => !isAllowedIpv6(f.value))).toEqual([]);
  });
  test("documentation prefix, loopback, link-local, unique-local and reasoned entries are allowed", () => {
    for (const a of ["2001:db8:1:2::abcd", "2001:DB8::1:2:3:4", "fe80::1:2:3:4", "fd00:1:2:3::4", "2606:4700:4700::1111", "2a06:98c0:3600::103"])
      expect(isAllowedIpv6(a)).toBe(true);
  });
  test("a neighbour of an allowlisted entry is not allowed", () => {
    expect(isAllowedIpv6("2a06:98c0:3600::104")).toBe(false);
  });
});

describe("IPv4 shape", () => {
  test("doc, private, loopback, resolvers and the Edge egress findings are allowed", () => {
    for (const a of ["192.0.2.4", "198.51.100.7", "203.0.113.9", "10.1.2.3", "172.29.0.3", "127.0.0.1", "0.0.0.0", "1.1.1.1", "13.214.168.194", "13.214.202.160", "34.227.61.74"])
      expect(isAllowedIpv4(a)).toBe(true);
  });
  test("an invented public address is not", () => {
    expect(isAllowedIpv4("52.77.8.9")).toBe(false);
    expect(isAllowedIpv4("172.32.0.1")).toBe(false);
  });
  test("dotted versions are not split into addresses", () => {
    expect(findIpv4("1.2.3.4.5 and 17.6.1.178x").map((f) => f.value)).toEqual([]);
  });
});

describe("redaction at the source", () => {
  test("publish-evidence redact() scrubs an unlisted IPv6 and keeps the port", () => {
    expect(redact(`connect ECONNREFUSED [${LEAK6}]:5432`)).toBe("connect ECONNREFUSED [<addr>]:5432");
    expect(redact(`connection to server at "h" (${LEAK6}), port 5432`)).toBe('connection to server at "h" (<addr>), port 5432');
  });
  test("publish-evidence redact() scrubs an unlisted public IPv4 and keeps the port", () => {
    expect(redact("connect ECONNREFUSED 52.77.8.9:5432")).toBe("connect ECONNREFUSED <ip>:5432");
  });
  test("documentation and allowlisted values pass through", () => {
    const keep = "a 2001:db8:1:2::abcd b 192.0.2.44 c 13.214.168.194 d 2a06:98c0:3600::103 e 127.0.0.1";
    expect(redact(keep)).toBe(keep);
  });
  test("a version string after postgres/v is not turned into an address", () => {
    expect(redact("image supabase/postgres 17.9.1.200 and v8 99.6.189.12")).toBe("image supabase/postgres 17.9.1.200 and v8 99.6.189.12");
  });
  test("the helper alone leaves IPv4 alone unless asked", () => {
    expect(redactIpShapes("x 52.77.8.9")).toBe("x 52.77.8.9");
  });
});

/** Tracked files plus untracked ones git would accept on the next `git add`. */
function files(pathspec: string[]): string[] {
  const tracked = gitLsFiles(ROOT, ["--", ...pathspec]);
  const untracked = gitLsFiles(ROOT, ["--others", "--exclude-standard", "--", ...pathspec]);
  return [...new Set(`${tracked}\n${untracked}`.split("\n").map((l) => l.trim()))].filter((l) => l && !/node_modules\//.test(l));
}

/** Text of a file, or null for a binary (a NUL byte) or a path that no longer exists. No size cap: large run outputs are where addresses land. */
function text(rel: string): string | null {
  const p = resolve(ROOT, rel);
  if (!existsSync(p) || !statSync(p).isFile()) return null;
  const buf = readFileSync(p);
  return buf.includes(0) ? null : buf.toString("utf8");
}

/** This file is scanned too; only its declared FIXTURES pass. */
const SELF = "harness/src/ip-shape.test.ts";

describe("tracked files carry no lab or caller address", () => {
  const all = files(["."]);
  test("there are files to scan", () => {
    expect(all.length).toBeGreaterThan(100);
  });
  test("no full IPv6 address outside 2001:db8::/32 and IPV6_ALLOW", () => {
    const hits: Record<string, string[]> = {};
    for (const rel of all) {
      const t = text(rel);
      if (t === null) continue;
      const ok = (a: string) => isAllowedIpv6(a) || (rel === SELF && FIXTURES.has(a));
      const bad = [...new Set(findIpv6(t).map((f) => f.value).filter((a) => !ok(a)))];
      if (bad.length) hits[rel] = bad;
    }
    expect(hits).toEqual({});
  });
  test("no IPv4 address in an out/ artifact outside the ranges and IPV4_ALLOW", () => {
    const hits: Record<string, string[]> = {};
    for (const rel of files(["experiments/*/out/**"])) {
      const t = text(rel);
      if (t === null) continue;
      const bad = [...new Set(findIpv4(t).map((f) => f.value).filter((a) => !isAllowedIpv4(a)))];
      if (bad.length) hits[rel] = bad;
    }
    expect(hits).toEqual({});
  });
});
