// B3: RLS that needs a shared-secret header on top of the user's JWT; Auth and Storage ignore it.
import { secret, req, signIn, log, redact } from "./lib";
const k = secret("keys.json"); const good = secret("users.json").rolepw.header;
const jwt = await signIn("u1"); const user = { apikey: k.pub, authorization: `Bearer ${jwt}` };
const variants: [string, Record<string, string>][] = [["right header", { "x-app-secret": good }], ["wrong header", { "x-app-secret": "wrong" }], ["absent", {}]];
const show = (r: any) => `${r.status} ${Array.isArray(r.json) ? `${r.json.length} rows` : redact(r.text).slice(0, 120)}`;
for (const [n, h] of variants) {
  const rest = await req("/rest/v1/gated?select=id", { ...user, ...h });
  const auth = await req("/auth/v1/user", { ...user, ...h });
  const st = await req("/storage/v1/object/authenticated/docs/a.txt", { ...user, ...h });
  log(`| B3 | valid user JWT, ${n} | REST ${show(rest)} | Auth /user ${auth.status}${auth.status === 200 ? " (user returned)" : " " + redact(auth.text).slice(0, 100)} | Storage ${st.status} ${st.status === 200 ? `body=${st.text}` : redact(st.text).slice(0, 100)} |`);
}
log(`| B3 | publishable only + right header | REST ${show(await req("/rest/v1/gated?select=id", { apikey: k.pub, "x-app-secret": good }))} | Storage ${(await req("/storage/v1/object/authenticated/docs/a.txt", { apikey: k.pub })).status} (control: policy denies anon) |`);
log(`| B3 | secret key, no header | REST ${show(await req("/rest/v1/gated?select=id", { apikey: k.sec }))} |`);
