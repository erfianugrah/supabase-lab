/**
 * The keys and tokens of the local rung: an "existing" HS256 secret as an `oct`
 * JWK, a new Ed25519 issuer key (`OKP`), the two key sets PostgREST is given
 * (HS-only, and the mixed set a third-party issuer adds a key to), and the
 * tokens signed by each. Web Crypto only; the Ed25519 half is the IdP helper
 * the managed modules already use.
 */
import { generateIdp, mint, type Idp } from "../../third-party-auth/lib/idp";

const b64url = (b: Uint8Array): string => Buffer.from(b).toString("base64url");

export interface Keys {
  hsKid: string;
  hsSecret: Uint8Array<ArrayBuffer>;
  hsJwk: Record<string, unknown>;
  /** The new issuer. */
  ed: Idp;
}

export async function newKeys(): Promise<Keys> {
  const hsSecret = crypto.getRandomValues(new Uint8Array(48));
  const hsKid = `hs-${crypto.randomUUID().slice(0, 8)}`;
  return {
    hsKid,
    hsSecret,
    hsJwk: { kty: "oct", k: b64url(hsSecret), alg: "HS256", kid: hsKid, use: "sig" },
    ed: await generateIdp("EdDSA"),
  };
}

export const jwksOf = (...keys: Record<string, unknown>[]): string => JSON.stringify({ keys });
/** The key set before the change: the HS256 secret alone. */
export const hsOnlyJwks = (k: Keys): string => jwksOf(k.hsJwk);
/** The key set after it: the HS256 secret plus the Ed25519 issuer. */
export const mixedJwks = (k: Keys): string => jwksOf(k.hsJwk, k.ed.publicJwk);

export interface TokenOpts {
  sub?: string;
  ttlSeconds?: number;
}

/** An HS256 token; `kid` null leaves the header without one, a string sets it. */
export async function hsToken(k: Keys, kid: string | null, o: TokenOpts = {}): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "HS256", typ: "JWT", ...(kid === null ? {} : { kid }) };
  const payload = { sub: o.sub ?? crypto.randomUUID(), role: "authenticated", aud: "authenticated", iat: now, exp: now + (o.ttlSeconds ?? 3600) };
  const input = `${b64url(Buffer.from(JSON.stringify(header)))}.${b64url(Buffer.from(JSON.stringify(payload)))}`;
  const key = await crypto.subtle.importKey("raw", k.hsSecret, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(input));
  return `${input}.${b64url(new Uint8Array(sig))}`;
}

/** An EdDSA token from `idp` (the registered issuer, or another key for the negative control). */
export function edToken(idp: Idp, o: TokenOpts = {}): Promise<string> {
  return mint(idp, { sub: o.sub ?? crypto.randomUUID(), iss: "rc-local-issuer", ttlSeconds: o.ttlSeconds });
}

export { generateIdp };
