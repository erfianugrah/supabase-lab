import { $ } from "bun";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { certSpecs, generate, leafExtensions, opensslDate, type CertName, type LocalCerts } from "./localcerts";
import { parseCertText } from "./tls";

const NOW = new Date("2026-12-01T06:30:00Z");

describe("opensslDate", () => {
  test("UTCTime, zero padded", () => {
    expect(opensslDate(new Date("2026-01-02T03:04:05Z"))).toBe("260102030405Z");
    expect(opensslDate(NOW)).toBe("261201063000Z");
  });
});

describe("certSpecs", () => {
  const specs = certSpecs(NOW);
  const by = (n: CertName) => specs.find((s) => s.name === n)!;
  test("each failure kind is exactly one thing wrong", () => {
    expect(by("valid").notBefore < NOW && by("valid").notAfter > NOW).toBe(true);
    expect(by("expired").notAfter < NOW).toBe(true);
    expect(by("not_yet_valid").notBefore > NOW).toBe(true);
    expect(by("wrong_host").sans).toEqual(["DNS:wrong-host.example.test"]);
    expect(by("wrong_host").issuer).toBe("root_a");
    expect(by("other_root").issuer).toBe("root_b");
    expect(by("self_signed").issuer).toBe("self");
  });
  test("CNs are unique, so a callback's leaf can be matched to the one served", () => {
    expect(new Set(specs.map((s) => s.cn)).size).toBe(specs.length);
  });
  test("whole-day margins on every date that matters", () => {
    for (const s of specs.filter((x) => x.issuer !== "self")) {
      expect(Math.abs(s.notBefore.getTime() - NOW.getTime()) % 86_400_000).toBe(0);
      expect(Math.abs(s.notAfter.getTime() - NOW.getTime()) % 86_400_000).toBe(0);
    }
  });
});

describe("leafExtensions", () => {
  test("a server certificate that is not a CA, with exactly the given names", () => {
    const t = leafExtensions(["DNS:localhost", "DNS:other.test"]);
    expect(t).toContain("CA:FALSE");
    expect(t).toContain("subjectAltName = DNS:localhost,DNS:other.test");
  });
});

// The real thing: drive openssl (LibreSSL on macOS /usr/bin, OpenSSL on Linux)
// and ask openssl itself what it thinks of each certificate.
describe("generate", () => {
  let dir = "";
  let certs: LocalCerts;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "tl07-test-"));
    certs = await generate(dir, new Date());
  });
  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  /** The `error N at 0 depth lookup` code openssl verify reports for the leaf, or 0 for OK. */
  async function verifyCode(name: CertName, root: string): Promise<number> {
    const r = await $`openssl verify -CAfile ${root} ${certs.leaves[name].cert}`.quiet().nothrow();
    const out = r.stdout.toString() + r.stderr.toString();
    const m = /error (\d+) at 0 depth lookup/.exec(out);
    if (m) return Number(m[1]);
    return /: OK/.test(out) ? 0 : -1;
  }

  // LibreSSL 3.3 ignores -subj under `prompt = no` and issued CN=unused for
  // every certificate: the two roots were then indistinguishable.
  test("every certificate carries its own subject, and the roots differ", async () => {
    const subject = async (f: string) => (await $`openssl x509 -noout -subject -nameopt RFC2253 -in ${f}`.quiet()).stdout.toString().trim().replace(/^subject=\s*/, "");
    for (const s of certs.specs) expect(await subject(certs.leaves[s.name].cert)).toBe(`CN=${s.cn}`);
    const a = await subject(certs.rootA);
    const b = await subject(certs.rootB);
    expect(a).not.toBe(b);
    expect(a).toContain("tl07 root a");
  });
  test("valid verifies against root A", async () => {
    expect(await verifyCode("valid", certs.rootA)).toBe(0);
  });
  test("expired fails as expired (10)", async () => {
    expect(await verifyCode("expired", certs.rootA)).toBe(10);
  });
  test("not yet valid fails as not yet valid (9)", async () => {
    expect(await verifyCode("not_yet_valid", certs.rootA)).toBe(9);
  });
  test("a leaf from root B does not verify against root A (20), and does against root B", async () => {
    expect(await verifyCode("other_root", certs.rootA)).toBe(20);
    expect(await verifyCode("other_root", certs.rootB)).toBe(0);
  });
  test("the self-signed leaf is not chained to either root (18 or 20)", async () => {
    expect([18, 20]).toContain(await verifyCode("self_signed", certs.rootA));
  });
  test("names and dates come out as specified", async () => {
    const text = async (n: CertName) => (await $`openssl x509 -noout -text -in ${certs.leaves[n].cert}`.quiet()).stdout.toString();
    const now = new Date();
    const valid = parseCertText(await text("valid"), now);
    expect(valid.sans).toEqual(["localhost"]);
    expect(valid.lifetimeDays).toBe(30);
    expect(valid.daysLeft).toBeGreaterThanOrEqual(28);
    expect(parseCertText(await text("expired"), now).daysLeft).toBeLessThan(0);
    expect(parseCertText(await text("wrong_host"), now).sans).toEqual(["wrong-host.example.test"]);
    const future = parseCertText(await text("not_yet_valid"), now);
    expect(new Date(future.notBefore) > now).toBe(true);
  });
  test("the leaf is a server certificate, not a CA", async () => {
    const t = (await $`openssl x509 -noout -text -in ${certs.leaves.valid.cert}`.quiet()).stdout.toString();
    expect(t).toContain("CA:FALSE");
    expect(t).toMatch(/TLS Web Server Authentication/);
  });
});
