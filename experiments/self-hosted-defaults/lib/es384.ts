/**
 * ES384 key material for SD17: a P-384 JWK pair, the JWT_KEYS / JWT_JWKS values
 * that add it to the rig's existing keys, and a signer for forged tokens.
 */
import { createPrivateKey, generateKeyPairSync, randomUUID, sign, verify, createPublicKey } from "node:crypto";

export interface Jwk {
  kty: string;
  kid?: string;
  crv?: string;
  alg?: string;
  key_ops?: string[];
  [k: string]: unknown;
}

export interface P384 {
  kid: string;
  /** Private JWK for Auth: sign and verify. */
  priv: Jwk;
  /** Public JWK for verifiers: verify only. */
  pub: Jwk;
}

export function genP384(kid: string = randomUUID()): P384 {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-384" });
  const j = privateKey.export({ format: "jwk" }) as { crv: string; x: string; y: string; d: string };
  const base = { kty: "EC", kid, use: "sig", alg: "ES384", ext: true, crv: j.crv, x: j.x, y: j.y };
  return { kid, priv: { ...base, key_ops: ["sign", "verify"], d: j.d }, pub: { ...base, key_ops: ["verify"] } };
}

/**
 * The rig's JWT_KEYS array with its EC keys demoted to verify-only (Auth allows
 * one signing key) and the P-384 private key appended; and its JWT_JWKS with
 * the P-384 public key appended. The old EC key stays so tokens it signed
 * (the gateway's translated sb_ keys) still verify.
 */
export function addSigningKey(jwtKeys: string, jwtJwks: string, k: P384): { jwtKeys: string; jwtJwks: string } {
  const keys = (JSON.parse(jwtKeys) as Jwk[]).map((x) => (x.kty === "EC" ? { ...x, key_ops: ["verify"] } : x));
  const jwks = JSON.parse(jwtJwks) as { keys: Jwk[] };
  return { jwtKeys: JSON.stringify([...keys, k.priv]), jwtJwks: JSON.stringify({ keys: [...jwks.keys, k.pub] }) };
}

const enc = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString("base64url");

/** A compact JWT signed ES384 with `key` (any P-384 private JWK), header `kid` as given. */
export function signEs384(payload: Record<string, unknown>, kid: string, key: Jwk): string {
  const data = `${enc({ alg: "ES384", typ: "JWT", kid })}.${enc(payload)}`;
  const sig = sign("SHA384", Buffer.from(data), { key: createPrivateKey({ key: key as never, format: "jwk" }), dsaEncoding: "ieee-p1363" });
  return `${data}.${sig.toString("base64url")}`;
}

export function verifyEs384(token: string, pub: Jwk): boolean {
  const [h, p, s] = token.split(".");
  if (!h || !p || !s) return false;
  return verify("SHA384", Buffer.from(`${h}.${p}`), { key: createPublicKey({ key: pub as never, format: "jwk" }), dsaEncoding: "ieee-p1363" }, Buffer.from(s, "base64url"));
}
