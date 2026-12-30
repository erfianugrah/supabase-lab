// Scan kept files for secrets, delete the project, confirm it is gone, delete secret files one by one.
import { existsSync, readFileSync, readdirSync, statSync, unlinkSync } from "node:fs";
import { mgmt, secret, log, sleep, STATE } from "./lib";
const SECRETS = ["project.json", "keys.json", "oldkey.json", "users.json", "pooler.json", "tpa.json", "idp.json"];
const { ref, db_pass, name } = secret("project.json");
const needles = [ref, db_pass, ...["keys.json", "oldkey.json"].flatMap((f) => Object.values<string>(secret(f))), ...Object.values<string>(secret("users.json").rolepw), secret("users.json").u1.password, secret("users.json").u2.password, secret("idp.json").priv.d, process.env.SUPABASE_ACCESS_TOKEN!].filter(Boolean);
const d = await mgmt("DELETE", `/projects/${ref}`);
log(`| teardown | DELETE project ${name} | ${d.status} at ${new Date().toISOString()} |`);
let g = 0;
for (let i = 0; i < 20; i++) { g = (await mgmt("GET", `/projects/${ref}`)).status; if (g === 404) break; await sleep(3000); }
const list = (await mgmt("GET", "/projects")).json as any[];
log(`| teardown | GET project after delete | ${g}; still in GET /projects: ${list.some((p) => p.id === ref || p.ref === ref || p.name === name)} |`);
if (g !== 404) process.exit(1);
for (const f of readdirSync(STATE)) if (statSync(`${STATE}/${f}`).isFile() && !SECRETS.includes(f)) log(`| teardown | secret scan ${f} | ${needles.filter((n) => readFileSync(`${STATE}/${f}`, "utf8").includes(n)).length} hits |`);
for (const f of SECRETS) if (existsSync(`${STATE}/${f}`)) { unlinkSync(`${STATE}/${f}`); console.log(`deleted ${f}`); }
