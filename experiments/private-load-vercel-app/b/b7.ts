// B7: a self-made ES256 issuer registered as third-party auth. STAND-IN for an enterprise IdP.
import { createPrivateKey, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { secret, req, signIn, log, redact, mgmt } from "./lib";
const k = secret("keys.json"); const idp = secret("idp.json"); const { ref } = secret("project.json");
const tpa = (await mgmt("GET", `/projects/${ref}/config/auth/third-party-auth`)).json as any[];
log(`| B7 | registration (self-made issuer, stand-in for enterprise IdP) | ${tpa.map((t) => `jwks_url=${!!t.jwks_url} resolved_at=${t.resolved_at != null}`)} |`);
const key = createPrivateKey({ key: idp.priv, format: "jwk" }); const other = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey;
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
const mint = (p: Record<string, unknown>, kk: KeyObject = key) => { const now = Math.floor(Date.now() / 1000); const d = `${b64({ alg: "ES256", typ: "JWT", kid: "lab-idp-1" })}.${b64({ iss: "https://lab-idp.invalid", sub: "idp-user-1", aud: "authenticated", iat: now, exp: now + 600, role: "authenticated", groups: ["ops"], ...p })}`; return `${d}.${sign("sha256", Buffer.from(d), { key: kk, dsaEncoding: "ieee-p1363" }).toString("base64url")}`; };
const past = Math.floor(Date.now() / 1000) - 600;
const cases: [string, string | null][] = [
  ["right issuer + group ops", mint({})],
  ["wrong group", mint({ groups: ["sales"] })],
  ["wrong issuer (same key)", mint({ iss: "https://other-idp.invalid" })],
  ["expired", mint({ iat: past - 600, exp: past })],
  ["no role claim (group ops)", mint({ role: undefined })],
  ["role=service_role claim (group ops)", mint({ role: "service_role" })],
  ["control: unregistered signing key", mint({}, other)],
  ["control: project GoTrue user token", await signIn("u1")],
  ["control: publishable key only", null],
];
for (const [label, t] of cases) {
  const h: Record<string, string> = { apikey: k.pub, ...(t ? { authorization: `Bearer ${t}` } : {}) };
  const w = await req("/rest/v1/rpc/whoami", h); const d = await req("/rest/v1/idp_docs?select=id", h);
  log(`| B7 | ${label} | whoami ${w.status} ${w.status === 200 ? JSON.stringify(w.json) : redact(w.text).slice(0, 150)} | idp_docs ${d.status} ${Array.isArray(d.json) ? `${d.json.length} rows` : redact(d.text).slice(0, 150)} |`);
}
for (const [label, claim] of [["role=service_role, wrong group + wrong iss, on RLS table notes", "service_role"], ["control: role=authenticated, same claims, on notes", "authenticated"], ["role=postgres claim, on notes", "postgres"]] as const) {
  const r = await req("/rest/v1/notes?select=id", { apikey: k.pub, authorization: `Bearer ${mint({ role: claim, sub: "00000000-0000-4000-8000-000000000000", groups: ["sales"], iss: "https://other-idp.invalid" })}` });
  log(`| B7 | ${label} | ${r.status} ${Array.isArray(r.json) ? `${r.json.length} rows` : redact(r.text).slice(0, 150)} |`);
}
