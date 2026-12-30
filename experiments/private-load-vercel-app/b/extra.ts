// B6 extras (key claims, DNS) and B2 corroboration from postgres_logs.
import { execFileSync } from "node:child_process";
import { mgmt, secret, log, redact, claims } from "./lib";
const { ref } = secret("project.json"); const k = secret("oldkey.json");
log(`| B6 | legacy anon JWT payload has ref claim | ${claims(k.anon).ref === ref} ; publishable key string contains ref: ${k.pub.includes(ref)} |`);
const v = (await mgmt("GET", `/projects/${ref}/vanity-subdomain`)).json.custom_domain;
for (const t of ["CNAME", "A"]) { const out = execFileSync("dig", ["+noall", "+answer", v, t], { encoding: "utf8" }); log(`| B6 | DNS ${t} of vanity host | ${out.includes(ref) ? "CONTAINS ref" : "no ref"}: ${redact(out).replace(/\s+/g, " ").slice(0, 300)} |`); }
const end = new Date(), start = new Date(end.getTime() - 3600_000);
const q = "select event_message, count(*) as n from logs where source = 'postgres_logs' and event_message like '%permission denied for table notes%' group by event_message";
const r = await mgmt("GET", `/projects/${ref}/analytics/endpoints/logs?sql=${encodeURIComponent(q)}&iso_timestamp_start=${encodeURIComponent(start.toISOString())}&iso_timestamp_end=${encodeURIComponent(end.toISOString())}`);
log(`| B2 | postgres_logs "permission denied for table notes" (whole run) | ${r.status} ${redact(JSON.stringify(r.json.result ?? r.json)).slice(0, 300)} |`);
