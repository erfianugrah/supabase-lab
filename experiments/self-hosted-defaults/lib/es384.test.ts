import { expect, test } from "bun:test";
import { addSigningKey, genP384, signEs384, verifyEs384 } from "./es384";

const OLD_KEYS = JSON.stringify([
  { kty: "EC", kid: "old", use: "sig", key_ops: ["sign", "verify"], alg: "ES256", crv: "P-256", x: "x", y: "y", d: "d" },
  { kty: "oct", k: "c2VjcmV0", alg: "HS256" },
]);
const OLD_JWKS = JSON.stringify({ keys: [{ kty: "EC", kid: "old", key_ops: ["verify"], alg: "ES256", crv: "P-256", x: "x", y: "y" }, { kty: "oct", k: "c2VjcmV0", alg: "HS256" }] });

test("addSigningKey leaves exactly one signing key and appends the public key to the JWKS", () => {
  const k = genP384("new-kid");
  const { jwtKeys, jwtJwks } = addSigningKey(OLD_KEYS, OLD_JWKS, k);
  const keys = JSON.parse(jwtKeys) as { kid?: string; key_ops?: string[]; crv?: string }[];
  expect(keys.filter((x) => x.key_ops?.includes("sign")).map((x) => x.kid)).toEqual(["new-kid"]);
  expect(keys.find((x) => x.kid === "old")?.key_ops).toEqual(["verify"]);
  const jwks = JSON.parse(jwtJwks).keys as Record<string, unknown>[];
  expect(jwks.map((x) => x.kid)).toEqual(["old", undefined, "new-kid"]);
  expect(jwks[2]!.d).toBeUndefined();
  expect(jwks[2]!.crv).toBe("P-384");
});

test("signEs384 verifies with its own public key and not with another P-384 key", () => {
  const a = genP384("same");
  const b = genP384("same");
  const t = signEs384({ role: "authenticated" }, "same", a.priv);
  expect(JSON.parse(Buffer.from(t.split(".")[0]!, "base64url").toString())).toEqual({ alg: "ES384", typ: "JWT", kid: "same" });
  expect(verifyEs384(t, a.pub)).toBe(true);
  expect(verifyEs384(t, b.pub)).toBe(false);
});
