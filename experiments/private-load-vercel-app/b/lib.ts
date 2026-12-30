// Shared helpers. SUPABASE_ACCESS_TOKEN comes from the environment, never argv.
import { appendFileSync, readFileSync, writeFileSync, chmodSync, existsSync } from "node:fs";
import { homedir } from "node:os";
export const STATE = `${homedir()}/.local/state/agent-work/private-load-vercel-app/b`;
const RESULTS = `${STATE}/results.md`;
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export function secret<T = any>(name: string): T { return JSON.parse(readFileSync(`${STATE}/${name}`, "utf8")); }
export function saveSecret(name: string, v: unknown) { writeFileSync(`${STATE}/${name}`, JSON.stringify(v), { mode: 0o600 }); chmodSync(`${STATE}/${name}`, 0o600); }
export function redact(s: string): string {
  if (existsSync(`${STATE}/project.json`)) { const p = secret("project.json"); if (p.ref) s = s.replaceAll(p.ref, "<ref>"); if (p.db_pass) s = s.replaceAll(p.db_pass, "<pw>"); }
  return s.replace(/eyJ[\w-]+\.[\w-]+\.[\w-]*/g, "<jwt>").replace(/sb_(publishable|secret)_[\w-]+/g, "sb_$1_<redacted>").replace(/sbp_\w+/g, "<pat>");
}
export function log(line: string) { const l = redact(line); console.log(l); appendFileSync(RESULTS, l + "\n", { mode: 0o600 }); }
export async function mgmt(method: string, path: string, body?: unknown) {
  const r = await fetch(`https://api.supabase.com/v1${path}`, { method, headers: { Authorization: `Bearer ${process.env.SUPABASE_ACCESS_TOKEN}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(60000) });
  const text = await r.text(); let json: any; try { json = JSON.parse(text); } catch { json = text; }
  return { status: r.status, json, text };
}
export const host = () => `https://${secret("project.json").ref}.supabase.co`;
export async function sql(query: string) {
  const r = await mgmt("POST", `/projects/${secret("project.json").ref}/database/query`, { query });
  if (r.status >= 300) throw new Error(redact(`sql ${r.status}: ${r.text}\n${query.slice(0, 200)}`));
  return r.json as any[];
}
export async function req(path: string, headers: Record<string, string> = {}, init: RequestInit = {}) {
  const r = await fetch(path.startsWith("http") ? path : host() + path, { ...init, headers, signal: AbortSignal.timeout(20000) });
  const text = await r.text(); let json: any; try { json = JSON.parse(text); } catch { json = text; }
  return { status: r.status, json, text, headers: r.headers };
}
export const short = (r: { status: number; text: string }, n = 160) => `${r.status} ${redact(r.text).slice(0, n)}`;
export async function signIn(u: "u1" | "u2") {
  const c = secret("users.json")[u];
  const r = await req("/auth/v1/token?grant_type=password", { apikey: secret("keys.json").pub, "content-type": "application/json" }, { method: "POST", body: JSON.stringify({ email: c.email, password: c.password }) });
  if (r.status !== 200) throw new Error(short(r));
  return r.json.access_token as string;
}
export const claims = (jwt: string) => JSON.parse(Buffer.from(jwt.split(".")[1]!, "base64url").toString());
// Postgres over the shared pooler. TLS without CA verification (throwaway lab project).
export async function pgClient(role: string, password: string, port = 6543) {
  const { default: pg } = await import(`${STATE}/deps/node_modules/pg/lib/index.js`);
  const { ref } = secret("project.json");
  const c = new pg.Client({ host: secret("pooler.json")[0].db_host, port, database: "postgres", user: `${role}.${ref}`, password, ssl: { rejectUnauthorized: false }, connectionTimeoutMillis: 15000, query_timeout: 20000 });
  c.on("error", () => {});
  await c.connect();
  return c;
}
export const errOf = (e: any) => `${e.code ?? ""} ${e.message}`.trim();
