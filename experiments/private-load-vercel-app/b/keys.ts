import { mgmt, secret, saveSecret, log, req, sleep, sql } from "./lib";
const { ref } = secret("project.json");
let k = (await mgmt("GET", `/projects/${ref}/api-keys?reveal=true`)).json as any[];
for (const type of ["publishable", "secret"]) if (!k.some((x) => x.type === type)) await mgmt("POST", `/projects/${ref}/api-keys?reveal=true`, { type, name: "default", ...(type === "secret" ? { secret_jwt_template: { role: "service_role" } } : {}) });
k = (await mgmt("GET", `/projects/${ref}/api-keys?reveal=true`)).json;
const pick = (f: (x: any) => boolean) => k.find(f)?.api_key;
saveSecret("keys.json", { pub: pick((x) => x.type === "publishable"), sec: pick((x) => x.type === "secret"), anon: pick((x) => x.name === "anon"), service: pick((x) => x.name === "service_role") });
log(`api-keys: ${k.map((x) => `${x.type}/${x.name}`).join(", ")}`);
const pool = (await mgmt("GET", `/projects/${ref}/config/database/pooler`)).json as any[];
saveSecret("pooler.json", pool);
log(`pooler config: ${JSON.stringify(pool.map((p) => ({ type: p.database_type, host: p.db_host, port: p.db_port, mode: p.pool_mode })))}`);
for (let i = 0; i < 30; i++) {
  const r = await req("/auth/v1/health", { apikey: secret("keys.json").pub });
  const d = await req("/rest/v1/nope_table", { apikey: secret("keys.json").pub });
  log(`ready probe auth=${r.status} rest=${d.status}`);
  if (r.status === 200 && d.status === 404) break;
  await sleep(10000);
}
const v = await sql("select version() v, (select extversion from pg_extension where extname='pg_stat_statements') pss, current_setting('pg_stat_statements.track') track, current_setting('pg_stat_statements.track_utility') util, current_setting('pg_stat_statements.max') mx");
log(`db: ${JSON.stringify(v)}`);
