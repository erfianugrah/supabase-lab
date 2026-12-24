/**
 * Password-hash strings for SD16, built in-process (node:crypto and Bun's
 * built-in argon2/bcrypt; no extra package). Shapes follow
 * supabase/auth internal/crypto/password.go at v2.200.0.
 */
import { createCipheriv, pbkdf2Sync, randomBytes, scryptSync } from "node:crypto";

export type Argon2Alg = "argon2id" | "argon2i" | "argon2d";

const b64 = (b: Uint8Array): string => Buffer.from(b).toString("base64");
const b64raw = (b: Uint8Array): string => b64(b).split("=").join("");

/** A real argon2 hash (Bun's implementation), PHC form `$argon2id$v=19$m=..,t=..,p=..$salt$hash`. */
export async function argon2Hash(password: string, algorithm: Argon2Alg, memoryKiB = 19456, timeCost = 2): Promise<string> {
  return Bun.password.hash(password, { algorithm, memoryCost: memoryKiB, timeCost });
}

/** A real bcrypt hash (Bun's implementation, `$2b$` prefix). */
export async function bcryptHash(password: string, cost = 10): Promise<string> {
  return Bun.password.hash(password, { algorithm: "bcrypt", cost });
}

/**
 * An argon2 string with chosen parameters and random salt and tag. Not a hash
 * of any password: used only where Auth is expected to refuse (or merely parse)
 * the string, so nothing is computed at the parameters' cost.
 */
export function argon2Shaped(alg: Argon2Alg, m: number, t: number, p: number): string {
  return `$${alg}$v=19$m=${m},t=${t},p=${p}$${b64raw(randomBytes(16))}$${b64raw(randomBytes(32))}`;
}

export interface FbScryptParams {
  salt: Buffer;
  saltSeparator: Buffer;
  signerKey: Buffer;
  /** log2 of the scrypt N (Firebase "mem_cost"); rounds is scrypt r. */
  n?: number;
  r?: number;
  p?: number;
}

/**
 * Firebase scrypt as Auth computes it: scrypt(password, salt || saltSeparator,
 * N = 2^n, r = rounds, p, 32 bytes) is the AES-256 key; the hash is the signer
 * key encrypted with AES-256-CTR under a zero IV. Std base64 with padding.
 */
export function fbscrypt(password: string, o: FbScryptParams): string {
  const n = o.n ?? 14;
  const r = o.r ?? 8;
  const p = o.p ?? 1;
  const N = 2 ** n;
  const ck = scryptSync(password, Buffer.concat([o.salt, o.saltSeparator]), 32, { N, r, p, maxmem: 256 * N * r });
  const hash = createCipheriv("aes-256-ctr", ck, Buffer.alloc(16)).update(o.signerKey);
  return `$fbscrypt$v=1,n=${n},r=${r},p=${p},ss=${b64(o.saltSeparator)},sk=${b64(o.signerKey)}$${b64(o.salt)}$${b64(hash)}`;
}

/** Same string with the separator, signer key, salt and hash in URL-safe base64 (padding kept). */
export function fbscryptUrlSafe(s: string): string {
  const m = s.match(/^(\$fbscrypt\$v=1,n=\d+,r=\d+,p=\d+,ss=)([^,]+)(,sk=)([^$]+)\$([^$]+)\$(.+)$/);
  if (!m) throw new Error("not an fbscrypt string");
  const u = (x: string): string => x.split("+").join("-").split("/").join("_");
  return `${m[1]}${u(m[2]!)}${m[3]}${u(m[4]!)}$${u(m[5]!)}$${u(m[6]!)}`;
}

/** A Firebase-style vector whose std base64 fields contain '+' or '/', so the URL-safe form differs from it. */
export function fbscryptVector(password: string): { std: string; urlSafe: string } {
  for (let i = 0; i < 200; i++) {
    const std = fbscrypt(password, { salt: randomBytes(10), saltSeparator: randomBytes(1), signerKey: randomBytes(64) });
    const urlSafe = fbscryptUrlSafe(std);
    if (urlSafe !== std) return { std, urlSafe };
  }
  throw new Error("no vector with a base64 '+' or '/' in 200 tries");
}

/** passlib-style `$pbkdf2-sha256$i$salt$hash` (adapted base64: '.' for '+', no padding). */
export function pbkdf2Shaped(password: string): string {
  const salt = randomBytes(16);
  const h = pbkdf2Sync(password, salt, 29000, 32, "sha256");
  const ab64 = (b: Buffer): string => b64raw(b).split("+").join(".");
  return `$pbkdf2-sha256$29000$${ab64(salt)}$${ab64(h)}`;
}

/** `$scrypt$ln=14,r=8,p=1$salt$hash` (passlib's scrypt layout). */
export function scryptShaped(password: string): string {
  const salt = randomBytes(16);
  const h = scryptSync(password, salt, 32, { N: 2 ** 14, r: 8, p: 1 });
  return `$scrypt$ln=14,r=8,p=1$${b64raw(salt)}$${b64raw(h)}`;
}
