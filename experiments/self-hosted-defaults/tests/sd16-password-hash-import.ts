/**
 * SD16 - which password-hash formats Auth accepts through `password_hash` on
 * POST /auth/v1/admin/users, and which of them sign in.
 *
 * supabase/auth internal/crypto/password.go (v2.200.0) dispatches on the stored
 * hash's prefix: `$argon2i` and `$argon2id` (argon2d refused; caps on m, t, p),
 * `$fbscrypt` (Firebase scrypt, standard base64) and otherwise bcrypt.
 * models.NewUserWithPasswordHash parses the string at create time and returns
 * an internal error for one it cannot parse. This module sends one hash per
 * case with a known password and records the admin-create status and error
 * code, then the password grant with the right and a wrong password:
 *
 *   SD16a  bcrypt control.
 *   SD16b  argon2id (m=19456, t=2, p=1).   SD16c  argon2i, same parameters.
 *   SD16d  argon2d: create refused? If the string is stored anyway (direct SQL
 *          into auth.users), does the sign-in dispatch accept it?
 *   SD16e  Firebase scrypt, standard base64, built from fresh parameters.
 *   SD16f  the same string with URL-safe base64 (open upstream PR for it).
 *   SD16g  passlib-shaped pbkdf2-sha256 and scrypt strings: create, then the
 *          stored-by-SQL sign-in.
 *   SD16h  argon2 caps by shape only (no hash computed): m = 1048576 KiB is
 *          accepted by the create parse, m = 1048577, t = 21 and p = 17 are not.
 *   SD16i  `password` and `password_hash` together.
 *
 * Hashes come from Bun's built-in argon2 and bcrypt and from node:crypto
 * (lib/pwhash.ts; its unit test reproduces the Firebase vector in Auth's own
 * test file). Users are created with invented addresses and deleted at the
 * end. The Auth image tag the stack runs is recorded in every result. Local
 * vantage; needs `make stack up`; works against whichever image the stack runs
 * (`make up LAYERS=auth-image AUTH_IMAGE_TAG=v2.200.0` for the newer one).
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { adminCreate, adminDelete, fmtCreate, fmtGrant, passwordGrant, type Created, type Grant } from "../lib/authkit";
import { argon2Hash, argon2Shaped, bcryptHash, fbscryptVector, pbkdf2Shaped, scryptShaped } from "../lib/pwhash";
import { inspect, rigOf, sql, type Rig } from "../lib/rig";

const ID = "SD16";

interface Outcome {
  create: Created;
  right?: Grant;
  wrong?: Grant;
  /** When create refused: sign-in after the hash was written straight into auth.users. */
  forcedRight?: Grant;
}

const mod: TestModule = {
  id: ID,
  title: "Password-hash import: which formats Auth accepts on admin create and signs in with",
  where: "local",
  requires: [],
  destructive: true,

  async run(ctx: Ctx): Promise<TestResult[]> {
    const r = rigOf(ctx);
    if ("skip" in r) return [{ id: ID, title: this.title, status: "skip", detail: r.skip }];
    const rig: Rig = r.rig;
    const out: TestResult[] = [];
    const image = String((await inspect("supabase-auth"))?.Config?.Image ?? "unknown");
    const nonce = Math.random().toString(36).slice(2, 8);
    const created: string[] = [];
    let n = 0;
    const mail = (): string => `sd16-${nonce}-${n++}@example.com`;
    const plain = `Pw-${nonce}-${Math.random().toString(36).slice(2, 10)}`;
    const wrongPw = `${plain}-wrong`;

    /** Create with `hash`; if created, sign in right and wrong; if refused, store it by SQL on a throwaway bcrypt user and sign in. */
    async function attempt(hash: string, signIn = true): Promise<Outcome> {
      const email = mail();
      const c = await adminCreate(rig, { email, password_hash: hash });
      if (c.id) created.push(c.id);
      if (c.status < 300) {
        if (!signIn) return { create: c };
        return { create: c, right: await passwordGrant(rig, email, plain), wrong: await passwordGrant(rig, email, wrongPw) };
      }
      const e2 = mail();
      const ctl = await adminCreate(rig, { email: e2, password: plain });
      if (ctl.id) created.push(ctl.id);
      if (ctl.status >= 300) return { create: c };
      await sql(`update auth.users set encrypted_password = '${hash.replace(/'/g, "''")}' where id = '${ctl.id}'`);
      return { create: c, forcedRight: await passwordGrant(rig, e2, plain) };
    }

    const line = (o: Outcome): string =>
      `${o.create.status < 300 ? `create ${fmtCreate(o.create)}; sign-in right ${o.right ? fmtGrant(o.right) : "n/a"}, wrong ${o.wrong ? fmtGrant(o.wrong) : "n/a"}` : `create ${fmtCreate(o.create)} ("${o.create.msg}"); hash stored by SQL, sign-in ${o.forcedRight ? fmtGrant(o.forcedRight) : "n/a"}`}`;
    const meas = (o: Outcome): Record<string, string | number> => ({
      auth_image: image,
      create_status: o.create.status,
      create_error_code: o.create.errorCode,
      sign_in_right: o.right ? o.right.status : o.forcedRight ? `${o.forcedRight.status} (hash stored by SQL)` : "n/a",
      sign_in_wrong: o.wrong ? o.wrong.status : "n/a",
      sign_in_error_code: (o.right ?? o.forcedRight)?.errorCode ?? "n/a",
    });
    const works = (o: Outcome): boolean => o.create.status < 300 && o.right?.status === 200 && o.wrong?.status === 400;

    try {
      // a - bcrypt control
      const a = await attempt(await bcryptHash(plain));
      out.push({ id: `${ID}a`, title: "bcrypt control: create accepted, right password signs in, wrong password 400", status: works(a) ? "pass" : "fail", detail: `${image}: ${line(a)}`, measurements: meas(a) });

      // b, c - argon2id, argon2i
      for (const [id, alg] of [["b", "argon2id"], ["c", "argon2i"]] as const) {
        const o = await attempt(await argon2Hash(plain, alg));
        out.push({ id: `${ID}${id}`, title: `${alg} (m=19456, t=2, p=1): create accepted, right password signs in, wrong password 400`, status: works(o) ? "pass" : "fail", detail: `${image}: ${line(o)}`, measurements: meas(o) });
      }

      // d - argon2d
      const d = await attempt(await argon2Hash(plain, "argon2d"));
      const dSigned = d.right?.status === 200 || d.forcedRight?.status === 200;
      out.push({ id: `${ID}d`, title: "argon2d: create refused and no sign-in", status: d.create.status >= 300 && !dSigned ? "pass" : "fail", detail: `${image}: ${line(d)}`, measurements: meas(d) });

      // e, f - Firebase scrypt, std and URL-safe base64
      const fb = fbscryptVector(plain);
      const e = await attempt(fb.std);
      out.push({ id: `${ID}e`, title: "$fbscrypt with standard base64: create accepted, right password signs in, wrong password 400", status: works(e) ? "pass" : "fail", detail: `${image}: ${line(e)}`, measurements: meas(e) });
      const f = await attempt(fb.urlSafe);
      out.push({ id: `${ID}f`, title: "$fbscrypt with URL-safe base64 (same fields): outcome recorded", status: "info", detail: `${image}: ${line(f)}`, measurements: meas(f) });

      // g - pbkdf2, plain scrypt
      const g1 = await attempt(pbkdf2Shaped(plain));
      const g2 = await attempt(scryptShaped(plain));
      out.push({
        id: `${ID}g`,
        title: "pbkdf2-sha256 and plain scrypt strings: create and sign-in outcome recorded",
        status: "info",
        detail: `${image}: pbkdf2: ${line(g1)}; scrypt: ${line(g2)}`,
        measurements: { auth_image: image, pbkdf2_create_status: g1.create.status, pbkdf2_create_error_code: g1.create.errorCode, pbkdf2_sign_in: (g1.right ?? g1.forcedRight)?.status ?? "n/a", scrypt_create_status: g2.create.status, scrypt_create_error_code: g2.create.errorCode, scrypt_sign_in: (g2.right ?? g2.forcedRight)?.status ?? "n/a" },
      });

      // h - argon2 caps, by shape only
      const caps: [string, string, boolean][] = [
        ["m=1048576 (cap)", argon2Shaped("argon2id", 1048576, 2, 1), true],
        ["m=1048577", argon2Shaped("argon2id", 1048577, 2, 1), false],
        ["t=21", argon2Shaped("argon2id", 19456, 21, 1), false],
        ["p=17", argon2Shaped("argon2id", 19456, 2, 17), false],
      ];
      const hm: Record<string, string | number> = { auth_image: image };
      const hLines: string[] = [];
      let hOk = true;
      for (const [name, h, accept] of caps) {
        const o = await attempt(h, false);
        const accepted = o.create.status < 300;
        if (accepted !== accept) hOk = false;
        hm[`create_${name.replace(/[^a-z0-9]+/gi, "_")}`] = accepted ? `${o.create.status}` : `${o.create.status} ${o.create.errorCode}`;
        hLines.push(`${name} -> ${fmtCreate(o.create)}`);
      }
      out.push({ id: `${ID}h`, title: "argon2 limits at create: m=1048576 accepted; m=1048577, t=21, p=17 refused", status: hOk ? "pass" : "fail", detail: `${image}: ${hLines.join("; ")} (sign-in not attempted: the accepted string is not a hash of any password)`, measurements: hm });

      // i - password and hash together
      const both = await adminCreate(rig, { email: mail(), password: plain, password_hash: await bcryptHash(plain) });
      if (both.id) created.push(both.id);
      out.push({ id: `${ID}i`, title: "password and password_hash together: refused with 400 validation_failed", status: both.status === 400 && both.errorCode === "validation_failed" ? "pass" : "fail", detail: `${image}: create ${fmtCreate(both)} ("${both.msg}")`, measurements: { auth_image: image, create_status: both.status, create_error_code: both.errorCode } });
    } finally {
      let gone = 0;
      for (const id of created) if ([200, 204].includes(await adminDelete(rig, id))) gone++;
      out.push({ id: `${ID}-cleanup`, title: "created users deleted", status: gone === created.length ? "info" : "fail", detail: `${gone} of ${created.length} users deleted`, measurements: { users_created: created.length, users_deleted: gone } });
    }
    return out;
  },
};
export default mod;
