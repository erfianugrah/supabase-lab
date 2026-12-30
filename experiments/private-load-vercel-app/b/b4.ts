// B4: publishable key rotation and legacy-key disable, time until the old key is refused per service.
import { writeFileSync } from "node:fs";
import { mgmt, secret, req, log, sleep, redact, STATE } from "./lib";
const { ref } = secret("project.json"); const k = secret("keys.json");
const services: [string, string][] = [["REST", "/rest/v1/notes?select=id"], ["Auth", "/auth/v1/settings"], ["Storage", "/storage/v1/bucket"]];
const hdr = (key: string): Record<string, string> => (key.startsWith("eyJ") ? { apikey: key, authorization: `Bearer ${key}` } : { apikey: key });
const once = async (key: string) => Promise.all(services.map(async ([n, p]) => { const r = await req(p, hdr(key)); return { n, status: r.status, text: redact(r.text).slice(0, 110) }; }));
const fmt = (a: any[]) => a.map((x) => `${x.n}=${x.status}`).join(" ");
async function timeRefusal(label: string, oldKey: string, change: () => Promise<{ status: number; text: string }>) {
  log(`| B4 | ${label}: baseline old key | ${fmt(await once(oldKey))} |`);
  const sent = Date.now(); const r = await change(); const t0 = Date.now();
  log(`| B4 | ${label}: change call | ${r.status} in ${t0 - sent}ms |`);
  const trace: any[] = [];
  while (Date.now() - t0 < 180000) {
    const at = (Date.now() - t0) / 1000; trace.push({ at, res: await once(oldKey) });
    const tail = trace.slice(-30);
    if (tail.length === 30 && tail.every((s) => s.res.every((x: any) => x.status !== 200))) break;
    await sleep(1000);
  }
  for (const [i, [n]] of services.entries()) {
    const refused = trace.filter((s) => s.res[i].status !== 200);
    const lastOk = [...trace].reverse().find((s) => s.res[i].status === 200);
    log(`| B4 | ${label} | ${n}: first refusal ${refused[0] ? `${refused[0].at.toFixed(1)}s ${refused[0].res[i].status} ${refused[0].res[i].text}` : "none"} | last acceptance ${lastOk ? `${lastOk.at.toFixed(1)}s` : "none after change"} | ${trace.length} polls over ${trace.at(-1).at.toFixed(0)}s |`);
  }
  writeFileSync(`${STATE}/b4-${label}.json`, JSON.stringify(trace), { mode: 0o600 });
}
const c = await mgmt("POST", `/projects/${ref}/api-keys?reveal=true`, { type: "publishable", name: "rotated" });
log(`| B4 | create second publishable key | ${c.status} |`);
for (let i = 0; i < 30; i++) { const a = await once(c.json.api_key); if (a.every((x) => x.status === 200) || i === 29) { log(`| B4 | new key | ${fmt(a)} after ${i} retries |`); break; } await sleep(1000); }
const old = ((await mgmt("GET", `/projects/${ref}/api-keys`)).json as any[]).find((x) => x.type === "publishable" && x.name === "default");
await timeRefusal("delete old publishable", k.pub, () => mgmt("DELETE", `/projects/${ref}/api-keys/${old.id}`));
log(`| B4 | new key after deletion | ${fmt(await once(c.json.api_key))} |`);
await timeRefusal("disable legacy keys (anon)", k.anon, () => mgmt("PUT", `/projects/${ref}/api-keys/legacy?enabled=false`));
log(`| B4 | legacy service_role after disable | ${fmt(await once(k.service))} |`);
log(`| B4 | new publishable after legacy disable | ${fmt(await once(c.json.api_key))} |`);
const { saveSecret } = await import("./lib"); saveSecret("keys.json", { ...k, pub: c.json.api_key });
