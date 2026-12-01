import { describe, expect, test } from "bun:test";
import { edToken, generateIdp, hsOnlyJwks, hsToken, mixedJwks, newKeys } from "./jwks";

const parts = (t: string) => t.split(".") as [string, string, string];
const json = (p: string) => JSON.parse(Buffer.from(p, "base64url").toString("utf8")) as Record<string, unknown>;

describe("key sets", () => {
  test("HS-only holds one oct key; mixed adds the Ed25519 OKP key, public half only", async () => {
    const k = await newKeys();
    const hs = JSON.parse(hsOnlyJwks(k)).keys as Record<string, unknown>[];
    const mixed = JSON.parse(mixedJwks(k)).keys as Record<string, unknown>[];
    expect(hs.map((x) => x.kty)).toEqual(["oct"]);
    expect(mixed.map((x) => x.kty)).toEqual(["oct", "OKP"]);
    expect(mixed[1]).toMatchObject({ crv: "Ed25519", alg: "EdDSA", kid: k.ed.kid });
    expect(mixed[1]).not.toHaveProperty("d");
    expect(Buffer.from(String(hs[0]!.k), "base64url").length).toBe(48);
  });
});

describe("tokens", () => {
  test("HS256 token verifies with the oct secret, with and without a kid in the header", async () => {
    const k = await newKeys();
    const key = await crypto.subtle.importKey("raw", k.hsSecret, { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    for (const kid of [null, k.hsKid, "other"]) {
      const [h, p, s] = parts(await hsToken(k, kid));
      expect(await crypto.subtle.verify("HMAC", key, Buffer.from(s, "base64url"), new TextEncoder().encode(`${h}.${p}`))).toBe(true);
      expect(json(h).alg).toBe("HS256");
      expect("kid" in json(h)).toBe(kid !== null);
      expect(json(p)).toMatchObject({ role: "authenticated", aud: "authenticated" });
    }
  });

  test("EdDSA token verifies with the published JWK and carries the issuer kid", async () => {
    const k = await newKeys();
    const [h, p, s] = parts(await edToken(k.ed));
    const pub = await crypto.subtle.importKey("jwk", k.ed.publicJwk as JsonWebKey, { name: "Ed25519" }, false, ["verify"]);
    expect(await crypto.subtle.verify({ name: "Ed25519" }, pub, Buffer.from(s, "base64url"), new TextEncoder().encode(`${h}.${p}`))).toBe(true);
    expect(json(h)).toMatchObject({ alg: "EdDSA", kid: k.ed.kid });
    expect(json(p).role).toBe("authenticated");
  });

  test("a token from another Ed25519 key does not verify with the published one, though it is well formed", async () => {
    const k = await newKeys();
    const other = await generateIdp("EdDSA");
    const [h, p, s] = parts(await edToken(other));
    const pub = await crypto.subtle.importKey("jwk", k.ed.publicJwk as JsonWebKey, { name: "Ed25519" }, false, ["verify"]);
    expect(await crypto.subtle.verify({ name: "Ed25519" }, pub, Buffer.from(s, "base64url"), new TextEncoder().encode(`${h}.${p}`))).toBe(false);
    expect(json(h).kid).not.toBe(k.ed.kid);
  });

  test("ttl sets exp", async () => {
    const k = await newKeys();
    const p = json(parts(await hsToken(k, null, { ttlSeconds: 60 }))[1]);
    expect(Number(p.exp) - Number(p.iat)).toBe(60);
  });
});
