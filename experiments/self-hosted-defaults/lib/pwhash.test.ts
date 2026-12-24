import { expect, test } from "bun:test";
import { argon2Hash, argon2Shaped, bcryptHash, fbscrypt, fbscryptUrlSafe, fbscryptVector } from "./pwhash";

// Vector and password from supabase/auth internal/crypto/password_test.go (v2.200.0, TestFirebaseScrypt).
const AUTH_VECTOR =
  "$fbscrypt$v=1,n=14,r=8,p=1,ss=Bw==,sk=ou9tdYTGyYm8kuR6Dt0Bp0kDuAYoXrK16mbZO4yGwAn3oLspjnN0/c41v8xZnO1n14J3MjKj1b2g6AUCAlFwMw==$C0sHCg9ek77hsg==$zKVTMvnWVw5BBOZNUdnsalx4c4c7y/w7IS5p6Ut2+CfEFFlz37J9huyQfov4iizN8dbjvEJlM5tQaJP84+hfTw==";

test("fbscrypt reproduces Auth's own test vector", () => {
  const salt = AUTH_VECTOR.split("$")[3]!;
  const sk = AUTH_VECTOR.match(/sk=([^$]+)\$/)![1]!;
  const out = fbscrypt("mytestpassword", { salt: Buffer.from(salt, "base64"), saltSeparator: Buffer.from("Bw==", "base64"), signerKey: Buffer.from(sk, "base64") });
  expect(out).toBe(AUTH_VECTOR);
});

test("fbscryptVector gives a std string and a different URL-safe string for the same fields", () => {
  const v = fbscryptVector("pw-sd14");
  expect(v.std).not.toBe(v.urlSafe);
  expect(v.urlSafe).toBe(fbscryptUrlSafe(v.std));
});

test("argon2 and bcrypt hashes carry the prefixes Auth dispatches on", async () => {
  expect(await argon2Hash("pw", "argon2id", 8, 1)).toMatch(/^\$argon2id\$v=19\$m=8,t=1,p=1\$/);
  expect(await argon2Hash("pw", "argon2i", 8, 1)).toMatch(/^\$argon2i\$v=19\$/);
  expect(await bcryptHash("pw", 4)).toMatch(/^\$2[aby]\$04\$/);
  expect(argon2Shaped("argon2id", 1048577, 2, 1)).toMatch(/^\$argon2id\$v=19\$m=1048577,t=2,p=1\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+$/);
});
