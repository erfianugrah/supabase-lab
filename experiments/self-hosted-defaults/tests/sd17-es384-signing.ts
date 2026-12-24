/**
 * SD17 - Auth signing with an ES384 (P-384) key, and whether the other services
 * accept the tokens.
 *
 * supabase/auth v2.196.0 (the rig's pin) maps the signing key's `alg` to a JWT
 * method for RS256, RS512, ES256, ES512 and EdDSA and falls back to HS256 for
 * any other value; v2.200.0 (internal/conf/jwk.go, GetSigningAlg) adds ES384.
 * The module adds a P-384 key (alg ES384, key_ops sign and verify, a fresh kid)
 * to the stack's JWT_KEYS for Auth and its public half to JWT_JWKS for
 * PostgREST, Realtime and Storage, keeping the old EC key verify-only (the
 * gateway's translated sb_ keys are signed with it) and the legacy oct key:
 *
 *   SD17a  Auth at the pinned image (v2.196.0): the alg of a password-grant
 *          access token, or the failure, with the Auth log line about it.
 *   SD17b  Auth at SD17_AUTH_IMAGE_TAG (default v2.200.0, through the
 *          compose/docker-compose.auth-image.yml layer): token header alg and
 *          kid, the P-384 key in /auth/v1/.well-known/jwks.json, the signature
 *          verified here against that JWKS entry, and GET /auth/v1/user.
 *   SD17c  that token as a Bearer to PostgREST (a table readable by
 *          `authenticated` only; the same request with the publishable key
 *          alone is the control), to Storage (GET /storage/v1/bucket) and in
 *          a Realtime join's access_token.
 *   SD17d  tokens signed by a different P-384 key, one with the real kid and
 *          one with an unknown kid, to PostgREST and Auth.
 *
 * Destructive: rewrites JWT_KEYS and JWT_JWKS in .env, recreates auth, rest,
 * realtime and storage, and in a finally block restores .env and recreates
 * those four at the pinned image (the stack is left as it started, on the
 * pinned Auth image). One table (public.sd17_probe) and the users it creates
 * are removed. Local vantage; needs `make stack up`; pulls supabase/gotrue at
 * the tag. No secret, key or token enters a result.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { adminCreate, adminDelete, fmtGrant, passwordGrant } from "../lib/authkit";
import { addSigningKey, genP384, signEs384, verifyEs384, type Jwk } from "../lib/es384";
import { joinPublic } from "../lib/realtime-join";
import { activeLayers, appendEnv, compose, healthOf, http, inspect, jsonOr, jwtParts, reload, rigOf, scrub, sh, sql, waitFor, cname, type Layer, type Rig } from "../lib/rig";

const ID = "SD17";
const TOUCHED = ["auth", "rest", "realtime", "storage"];
const TABLE = "public.sd17_probe";

async function recreate(rig: Rig, layers: Layer[], services: string[]): Promise<number> {
  const r = await compose(rig, layers, ["up", "-d", "--no-deps", "--wait", "--wait-timeout", "240", ...services], 400_000);
  await waitFor(async () => (await healthOf("supabase-auth")) === "healthy", 90_000, 2000);
  // Envoy keeps a recreated container's old address: on 2026-12-24 half the
  // requests through the gateway answered 503 until api-gw was restarted.
  await compose(rig, layers, ["restart", "api-gw"], 120_000);
  await waitFor(async () => (await healthOf("supabase-envoy")) === "healthy", 90_000, 2000);
  return r.code;
}

const bearer = (rig: Rig, token: string): Record<string, string> => ({ apikey: rig.env.SUPABASE_PUBLISHABLE_KEY ?? "", authorization: `Bearer ${token}` });

const mod: TestModule = {
  id: ID,
  title: "ES384 (P-384) signing key: Auth v2.196.0 vs v2.200.0, and acceptance by PostgREST, Storage and Realtime",
  where: "local",
  requires: [],
  destructive: true,

  async run(ctx: Ctx): Promise<TestResult[]> {
    const r = rigOf(ctx);
    if ("skip" in r) return [{ id: ID, title: this.title, status: "skip", detail: r.skip }];
    const rig: Rig = r.rig;
    const out: TestResult[] = [];
    const envFile = join(rig.dir, ".env");
    const original = readFileSync(envFile, "utf8");
    const newTag = process.env.SD17_AUTH_IMAGE_TAG || "v2.200.0";
    const base = (await activeLayers()).filter((l) => l !== "auth-image");
    const pinned = readFileSync(join(rig.dir, "docker-compose.yml"), "utf8").match(/image:\s*supabase\/gotrue:(\S+)/)?.[1] ?? "unknown";
    const key = genP384();
    const nonce = Math.random().toString(36).slice(2, 8);
    const password = `Pw-${nonce}-${Math.random().toString(36).slice(2, 10)}`;
    const users: string[] = [];
    const authImage = async (): Promise<string> => String((await inspect("supabase-auth"))?.Config?.Image ?? "unknown");
    const authLog = async (): Promise<string> => {
      const l = await sh(["docker", "logs", "--tail", "200", cname("supabase-auth")]);
      const hit = (l.out + l.err).split("\n").filter((x) => /sign|jwt|key|alg|es384|fatal|panic/i.test(x) && /error|fatal|panic|invalid|unsupported/i.test(x)).slice(-1)[0];
      return scrub(rig, (hit ?? "no matching log line").slice(0, 220));
    };
    const mkUser = async (): Promise<{ email: string; token: string; status: string } | null> => {
      const email = `sd17-${nonce}-${users.length}@example.com`;
      const c = await adminCreate(rig, { email, password });
      if (c.id) users.push(c.id);
      if (c.status >= 300) return null;
      const g = await passwordGrant(rig, email, password);
      return { email, token: g.token, status: fmtGrant(g) };
    };

    try {
      // a - pinned Auth with the P-384 key configured
      const ks = addSigningKey(rig.env.JWT_KEYS ?? "[]", rig.env.JWT_JWKS ?? '{"keys":[]}', key);
      appendEnv(rig, "JWT_KEYS", ks.jwtKeys);
      appendEnv(rig, "JWT_JWKS", ks.jwtJwks);
      const upA = await recreate(rig, base, TOUCHED);
      const imgA = await authImage();
      const healthA = await healthOf("supabase-auth");
      const email = `sd17-${nonce}-a@example.com`;
      const cA = await adminCreate(rig, { email, password });
      if (cA.id) users.push(cA.id);
      const gA = cA.status < 300 ? await passwordGrant(rig, email, password) : null;
      const pA = gA?.token ? jwtParts(gA.token) : null;
      const logA = await authLog();
      out.push({
        id: `${ID}a`,
        title: `Auth ${pinned} with an ES384 signing key: token alg or failure recorded`,
        status: "info",
        detail: `image ${imgA}; up exit ${upA}, auth ${healthA}; admin create ${cA.status}; password grant ${gA ? fmtGrant(gA) : "n/a"}; token header alg ${pA ? String(pA.header.alg) : "none"}; log: ${logA}`,
        measurements: {
          auth_image: imgA,
          auth_health: healthA,
          admin_create_status: cA.status,
          password_grant_status: gA?.status ?? "n/a",
          password_grant_error_code: gA?.errorCode ?? "n/a",
          token_alg: pA ? String(pA.header.alg) : "none",
          token_kid_is_new_key: pA ? (pA.header.kid === key.kid ? "yes" : "no") : "n/a",
          log_line: logA,
        },
      });

      // b - the newer Auth image
      appendEnv(rig, "AUTH_IMAGE_TAG", newTag);
      const layersB: Layer[] = [...base, "auth-image"];
      const upB = await recreate(rig, layersB, ["auth"]);
      const imgB = await authImage();
      const u = await mkUser();
      const parts = u?.token ? jwtParts(u.token) : null;
      const jwks = jsonOr((await http(rig, "/auth/v1/.well-known/jwks.json", { headers: { apikey: rig.env.SUPABASE_PUBLISHABLE_KEY ?? "" } })).body);
      const entry = ((jwks?.keys ?? []) as Jwk[]).find((k) => k.kid === key.kid);
      const sigOk = !!(u?.token && entry && verifyEs384(u.token, entry));
      const me = u?.token ? await http(rig, "/auth/v1/user", { headers: bearer(rig, u.token) }) : null;
      out.push({
        id: `${ID}b`,
        title: `Auth ${newTag}: token alg ES384, JWKS shows crv P-384, /auth/v1/user 200`,
        status: parts?.header.alg === "ES384" && parts.header.kid === key.kid && entry?.crv === "P-384" && sigOk && me?.status === 200 ? "pass" : "fail",
        detail: `image ${imgB}; up exit ${upB}; password grant ${u?.status ?? "n/a"}; header alg ${parts ? String(parts.header.alg) : "none"}, kid ${parts ? (parts.header.kid === key.kid ? "is the new key" : "other") : "none"}; JWKS entry crv ${entry?.crv ?? "absent"} alg ${entry?.alg ?? "absent"}; signature ${sigOk ? "verified against the JWKS entry" : "not verified"}; GET /auth/v1/user ${me?.status ?? "n/a"}`,
        measurements: {
          auth_image: imgB,
          password_grant_status: u?.status ?? "n/a",
          token_alg: parts ? String(parts.header.alg) : "none",
          jwks_entry_crv: entry?.crv ?? "absent",
          jwks_key_count: (jwks?.keys ?? []).length,
          es384_signature_verified: sigOk ? "yes" : "no",
          auth_user_status: me?.status ?? "n/a",
        },
      });

      // c - the token against REST, Storage, Realtime
      await sql(`drop table if exists ${TABLE}`);
      await sql(`create table ${TABLE} (id int primary key, note text)`);
      await sql(`insert into ${TABLE} values (1, 'sd17')`);
      await sql(`alter table ${TABLE} enable row level security`);
      await sql(`grant select on ${TABLE} to authenticated`);
      await sql(`create policy sd17_read on ${TABLE} for select to authenticated using (true)`);
      await sql(`notify pgrst, 'reload schema'`);
      const q = `/rest/v1/sd17_probe?select=id`;
      await waitFor(async () => (await http(rig, q, { headers: { apikey: rig.env.SUPABASE_PUBLISHABLE_KEY ?? "" } })).status === 200, 20_000, 1000);
      const rows = async (h: Record<string, string>): Promise<string> => {
        const x = await http(rig, q, { headers: h });
        const j = jsonOr(x.body);
        return Array.isArray(j) ? `${x.status} (${j.length} rows)` : `${x.status} ${String(j?.code ?? j?.message ?? "").slice(0, 80)}`;
      };
      let restTok = "n/a";
      let stoTok = "n/a";
      let rtTok = "n/a";
      const control = await rows({ apikey: rig.env.SUPABASE_PUBLISHABLE_KEY ?? "" });
      if (u?.token) {
        restTok = await rows(bearer(rig, u.token));
        stoTok = String((await http(rig, "/storage/v1/bucket", { headers: bearer(rig, u.token) })).status);
        rtTok = await joinPublic(rig, "sd17-public", u.token);
      }
      const stoBad = String((await http(rig, "/storage/v1/bucket", { headers: bearer(rig, "not.a.jwt") })).status);
      out.push({
        id: `${ID}c`,
        title: "the ES384 user token is accepted by PostgREST, Storage and a Realtime join",
        status: restTok.startsWith("200 (1 rows)") && stoTok === "200" && rtTok === "ok" ? "pass" : "fail",
        detail: `PostgREST (authenticated-only table) with token ${restTok}, publishable key alone ${control}; Storage GET /storage/v1/bucket with token ${stoTok}, with a malformed token ${stoBad}; Realtime join with the token as access_token: ${rtTok}`,
        measurements: { rest_with_token: restTok, rest_anon_control: control, storage_bucket_list_with_token: stoTok, storage_malformed_token_control: stoBad, realtime_join: rtTok },
      });

      // d - forged tokens
      if (u?.token && parts) {
        const other = genP384(key.kid);
        const claims = jwtParts(u.token)!.payload;
        const sameKid = signEs384(claims, key.kid, other.priv);
        const unknownKid = signEs384(claims, crypto.randomUUID(), other.priv);
        const probe = async (t: string): Promise<{ rest: string; auth: number }> => ({ rest: await rows(bearer(rig, t)), auth: (await http(rig, "/auth/v1/user", { headers: bearer(rig, t) })).status });
        const s = await probe(sameKid);
        const k = await probe(unknownKid);
        const refused = (x: { rest: string; auth: number }): boolean => !x.rest.startsWith("200") && x.auth >= 400;
        out.push({
          id: `${ID}d`,
          title: "tokens signed by another P-384 key (same kid, unknown kid) are refused by PostgREST and Auth",
          status: refused(s) && refused(k) ? "pass" : "fail",
          detail: `same kid, other key: PostgREST ${s.rest}, Auth /user ${s.auth}; unknown kid, other key: PostgREST ${k.rest}, Auth /user ${k.auth}`,
          measurements: { same_kid_rest: s.rest, same_kid_auth_user: s.auth, unknown_kid_rest: k.rest, unknown_kid_auth_user: k.auth },
        });
      } else {
        out.push({ id: `${ID}d`, title: "tokens signed by another P-384 key are refused", status: "skip", detail: "no ES384 user token from SD17b to copy claims from" });
      }
    } finally {
      await sql(`drop table if exists ${TABLE}`).catch(() => undefined);
      for (const id of users) await adminDelete(rig, id).catch(() => 0);
      writeFileSync(envFile, original);
      reload(rig);
      const up = await recreate(rig, base, TOUCHED);
      out.push({
        id: `${ID}-restore`,
        title: ".env restored; auth, rest, realtime and storage recreated at the pinned image",
        status: up === 0 ? "info" : "fail",
        detail: `up exit ${up}; auth image ${await authImage()}; users created ${users.length}`,
        measurements: { restore_up_exit: up, auth_image_after: await authImage() },
      });
    }
    return out;
  },
};
export default mod;
