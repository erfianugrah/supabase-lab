/**
 * Locally generated certificates for client-side verification tests (TL07).
 *
 * A client's reaction to a bad certificate can only be compared across failure
 * kinds if each kind is served on purpose and nothing else is wrong: expired,
 * not yet valid, a name that does not match, a chain to a root the client does
 * not trust, a self-signed leaf. Public test hosts (badssl.com) cover some of
 * these but not "not yet valid", and they depend on someone else's clock. Here
 * the dates are set with `openssl ca -startdate/-enddate` relative to `now`, so
 * the same run reproduces on any day.
 *
 * Plain openssl, no library, for the same reason as lib/tls.ts: the evidence a
 * reader re-runs is the command line. The recipe uses only options LibreSSL
 * 3.3 (the macOS `/usr/bin/openssl`) and OpenSSL 3+ share (a config file, not
 * `-addext`; `ca` for the dates, not `x509 -not_before`).
 */
import { $ } from "bun";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export type CertName = "valid" | "expired" | "not_yet_valid" | "wrong_host" | "other_root" | "self_signed";
export type Issuer = "root_a" | "root_b" | "self";

export interface CertSpec {
  name: CertName;
  /** Unique per cert, so a client callback that receives a leaf can be matched to the one served. */
  cn: string;
  sans: string[];
  issuer: Issuer;
  notBefore: Date;
  notAfter: Date;
}

const DAY = 86_400_000;

/**
 * The six leaves. All are in date except where the name says otherwise;
 * margins are whole days so a slow run or a clock offset of hours cannot flip
 * a verdict. `wrong_host` is trusted and in date but names another host;
 * `other_root` is fine except that its root is the one the client is not
 * given.
 */
export function certSpecs(now: Date): CertSpec[] {
  const t = now.getTime();
  const at = (days: number) => new Date(t + days * DAY);
  const mk = (name: CertName, issuer: Issuer, from: number, to: number, sans = ["DNS:localhost"]): CertSpec => ({
    name,
    cn: `tl07 ${name.replace(/_/g, " ")}`,
    sans,
    issuer,
    notBefore: at(from),
    notAfter: at(to),
  });
  return [
    mk("valid", "root_a", -1, 29),
    mk("expired", "root_a", -31, -1),
    mk("not_yet_valid", "root_a", 1, 31),
    mk("wrong_host", "root_a", -1, 29, ["DNS:wrong-host.example.test"]),
    mk("other_root", "root_b", -1, 29),
    // `req -x509` cannot backdate: this leaf is valid from the moment it is made.
    mk("self_signed", "self", 0, 29),
  ];
}

/** `openssl ca -startdate` / `-enddate` take UTCTime, YYMMDDHHMMSSZ. */
export function opensslDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getUTCFullYear() % 100)}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
}

/**
 * Config shared by `req` and `ca`; `dir` is the CA's working directory and
 * `cn` the subject. The subject lives in the config (`prompt = no`) rather
 * than in `-subj`: LibreSSL 3.3 ignores `-subj` once `prompt = no` is set and
 * silently issues `CN=unused` for everything.
 */
export function caConfig(dir: string, cn: string): string {
  return `[ ca ]
default_ca = CA_default
[ CA_default ]
dir = ${dir}
database = ${dir}/index.txt
new_certs_dir = ${dir}
serial = ${dir}/serial
default_md = sha256
policy = policy_any
unique_subject = no
copy_extensions = none
[ policy_any ]
commonName = supplied
[ req ]
distinguished_name = req_dn
prompt = no
[ req_dn ]
CN = ${cn}
[ v3_ca ]
basicConstraints = critical,CA:TRUE
keyUsage = critical,keyCertSign,cRLSign
subjectKeyIdentifier = hash
`;
}

/** Leaf extensions: a server certificate, not a CA, with exactly these names. */
export function leafExtensions(sans: string[]): string {
  return `[ leaf ]
basicConstraints = critical,CA:FALSE
keyUsage = critical,digitalSignature
extendedKeyUsage = serverAuth
subjectAltName = ${sans.join(",")}
`;
}

export interface LocalCerts {
  rootA: string;
  rootB: string;
  /** PEM paths per leaf; `self_signed` has no root. */
  leaves: Record<CertName, { cert: string; key: string }>;
  specs: CertSpec[];
}

async function openssl(...args: string[]): Promise<void> {
  const r = await $`openssl ${args}`.quiet().nothrow();
  if (r.exitCode !== 0) throw new Error(`openssl ${args.slice(0, 2).join(" ")} failed (exit ${r.exitCode}): ${r.stderr.toString().trim().slice(-300)}`);
}

async function makeRoot(base: string, id: "root_a" | "root_b"): Promise<{ dir: string; cert: string; key: string }> {
  const dir = join(base, id);
  await mkdir(dir, { recursive: true });
  const conf = join(dir, "openssl.cnf");
  await writeFile(conf, caConfig(dir, `tl07 ${id.replace("_", " ")}`));
  await writeFile(join(dir, "index.txt"), "");
  await writeFile(join(dir, "serial"), "01\n");
  const key = join(dir, "ca.key");
  const cert = join(dir, "ca.pem");
  await openssl("ecparam", "-name", "prime256v1", "-genkey", "-noout", "-out", key);
  await openssl("req", "-x509", "-new", "-key", key, "-config", conf, "-extensions", "v3_ca", "-days", "3650", "-sha256", "-out", cert);
  return { dir, cert, key };
}

/**
 * Two roots, six leaves, all under `base`. Every leaf is signed with an
 * explicit validity window; the self-signed one carries its own.
 */
export async function generate(base: string, now = new Date()): Promise<LocalCerts> {
  const roots = { root_a: await makeRoot(base, "root_a"), root_b: await makeRoot(base, "root_b") };
  const specs = certSpecs(now);
  const leaves = {} as LocalCerts["leaves"];
  for (const s of specs) {
    const key = join(base, `${s.name}.key`);
    const cert = join(base, `${s.name}.pem`);
    const ext = join(base, `${s.name}.ext`);
    await writeFile(ext, leafExtensions(s.sans));
    await openssl("ecparam", "-name", "prime256v1", "-genkey", "-noout", "-out", key);
    if (s.issuer === "self") {
      const conf = join(base, `${s.name}.cnf`);
      await writeFile(conf, `${caConfig(base, s.cn)}\n${leafExtensions(s.sans)}`);
      await openssl("req", "-x509", "-new", "-key", key, "-config", conf, "-extensions", "leaf", "-days", "29", "-sha256", "-out", cert);
    } else {
      const root = roots[s.issuer];
      const csr = join(base, `${s.name}.csr`);
      const conf = join(base, `${s.name}.cnf`);
      await writeFile(conf, caConfig(root.dir, s.cn));
      await openssl("req", "-new", "-key", key, "-config", conf, "-out", csr);
      await openssl("ca", "-batch", "-notext", "-config", conf, "-cert", root.cert, "-keyfile", root.key, "-in", csr, "-out", cert, "-extfile", ext, "-extensions", "leaf", "-startdate", opensslDate(s.notBefore), "-enddate", opensslDate(s.notAfter));
    }
    leaves[s.name] = { cert, key };
  }
  return { rootA: roots.root_a.cert, rootB: roots.root_b.cert, leaves, specs };
}
