// B6: does a vanity subdomain hide the project ref?
import { mgmt, secret, req, log, redact, sleep, claims } from "./lib";
const { ref } = secret("project.json"); const k = secret("keys.json"); const u = secret("users.json").u1;
const has = (s: string) => (s.includes(ref) ? "CONTAINS ref" : "no ref");
const get = await mgmt("GET", `/projects/${ref}/vanity-subdomain`);
log(`| B6 | GET vanity-subdomain | ${get.status} ${redact(get.text).slice(0, 200)} |`);
const label = `lab-plva-b-${Math.random().toString(36).slice(2, 8)}`;
const av = await mgmt("POST", `/projects/${ref}/vanity-subdomain/check-availability`, { vanity_subdomain: label });
log(`| B6 | check-availability | ${av.status} ${redact(av.text).slice(0, 200)} |`);
const ac = await mgmt("POST", `/projects/${ref}/vanity-subdomain/activate`, { vanity_subdomain: label });
log(`| B6 | activate | ${ac.status} ${redact(ac.text).slice(0, 200)} |`);
if (ac.status >= 300) process.exit(0);
const vhost = `https://${label}.supabase.co`; const t0 = Date.now(); let up = 0;
while (Date.now() - t0 < 90000) { try { const r = await req(vhost + "/auth/v1/health", { apikey: k.pub }); up = r.status; if (up === 200) break; } catch {} await sleep(3000); }
log(`| B6 | vanity host /auth/v1/health | ${up} after ${((Date.now() - t0) / 1000).toFixed(0)}s |`);
await sleep(20000);
for (const [n, base] of [["vanity host", vhost], ["original host", `https://${ref}.supabase.co`]] as const) {
  const h = await req(base + "/auth/v1/health", { apikey: k.pub });
  const tok = await req(base + "/auth/v1/token?grant_type=password", { apikey: k.pub, "content-type": "application/json" }, { method: "POST", body: JSON.stringify({ email: u.email, password: u.password }) });
  const iss = tok.status === 200 ? claims(tok.json.access_token).iss : "";
  log(`| B6 | ${n}: health ${h.status}, password grant ${tok.status} | iss ${has(iss)}: ${iss.replace(ref, "<ref>")} | body ${has(tok.text)} |`);
  const spec = await req(base + "/rest/v1/", { apikey: k.sec });
  log(`| B6 | ${n}: OpenAPI root ${spec.status} | host=${redact(String(spec.json?.host))} basePath=${spec.json?.basePath} ${has(spec.text)} |`);
  const signd = await req(base + "/storage/v1/object/sign/docs/a.txt", { apikey: k.sec, "content-type": "application/json" }, { method: "POST", body: JSON.stringify({ expiresIn: 60 }) });
  log(`| B6 | ${n}: signed URL ${signd.status} | path ${signd.json?.signedURL?.split("?")[0]} ${has(signd.text)} (token payload ${signd.json?.signedURL ? has(JSON.stringify(claims(signd.json.signedURL.split("token=")[1]))) : "n/a"}) |`);
  const hdrs = JSON.stringify([...spec.headers]) + JSON.stringify([...tok.headers]) + JSON.stringify([...signd.headers]);
  log(`| B6 | ${n}: response headers (OpenAPI, token, sign) | ${has(hdrs)}${hdrs.includes(ref) ? " in " + [...spec.headers, ...tok.headers, ...signd.headers].filter(([, v]) => v.includes(ref)).map(([h2]) => h2).join(",") : ""} |`);
}
// URL builders in supabase-js are string concatenation on the client's base URL
const del = await mgmt("GET", `/projects/${ref}/vanity-subdomain`);
log(`| B6 | GET vanity-subdomain after | ${del.status} ${redact(del.text).slice(0, 200)} |`);
