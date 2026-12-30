// B2: which requests reach Postgres? 50 sequential requests per type, pg_stat_statements + pg_stat_database deltas.
import { createHmac } from "node:crypto";
import { writeFileSync } from "node:fs";
import { mgmt, sql, req, secret, signIn, log, sleep, redact, STATE } from "./lib";
const { ref } = secret("project.json"); const k = secret("keys.json");
const N = 50;
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
const hsSecret = (await mgmt("GET", `/projects/${ref}/postgrest`)).json.jwt_secret as string;
const hs = (exp: number) => { const d = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ role: "authenticated", sub: secret("users.json").u1.id, iat: exp - 3600, exp })}`; return `${d}.${createHmac("sha256", hsSecret).update(d).digest("base64url")}`; };
const userJwt = await signIn("u1");
const snap = async () => {
  await sleep(2500);
  const rows = await sql(`select coalesce(r.rolname,'?') as role, s.queryid::text as id, left(regexp_replace(s.query,'\\s+',' ','g'),110) as q, s.calls::int as calls from pg_stat_statements s left join pg_roles r on r.oid=s.userid where s.dbid=(select oid from pg_database where datname=current_database())`);
  const x = (await sql(`select xact_commit::int c, xact_rollback::int r from pg_stat_database where datname=current_database()`))[0];
  return { m: new Map(rows.map((r) => [`${r.role}|${r.id}`, r])), x };
};
const raw: any[] = [];
async function measure(label: string, fn: (() => Promise<{ status: number; text: string }>) | null) {
  const a = await snap(); const t0 = Date.now(); const statuses: Record<string, number> = {}; let first = "";
  if (fn) for (let i = 0; i < N; i++) { const r = await fn(); statuses[r.status] = (statuses[r.status] ?? 0) + 1; first ||= redact(r.text).slice(0, 170); }
  else await sleep(10000);
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  const b = await snap();
  const d = [...b.m].map(([key, v]) => ({ role: v.role, q: v.q, calls: v.calls - (a.m.get(key)?.calls ?? 0) })).filter((v) => v.calls > 0 && !v.q.includes("pg_stat_"));
  const by: Record<string, number> = {}; for (const v of d) by[v.role] = (by[v.role] ?? 0) + v.calls;
  const api = d.filter((v) => ["authenticator", "anon", "authenticated", "service_role"].includes(v.role));
  raw.push({ label, statuses, secs, by, api, other: d.filter((v) => !api.includes(v)), xact: { commit: b.x.c - a.x.c, rollback: b.x.r - a.x.r }, first });
  log(`| B2 | ${label} | n=${fn ? N : 0} in ${secs}s | status ${JSON.stringify(statuses)} | api-role calls ${api.reduce((s, v) => s + v.calls, 0)} | by role ${JSON.stringify(by)} | xact commit +${b.x.c - a.x.c} rollback +${b.x.r - a.x.r} | ${first} |`);
  writeFileSync(`${STATE}/b2-raw.json`, redact(JSON.stringify(raw, null, 1)), { mode: 0o600 });
}
const get = (h: Record<string, string>, t = "notes") => () => req(`/rest/v1/${t}?select=id`, h);
const settle = async () => { await sleep(8000); await get({ apikey: k.pub })(); await get({ apikey: k.pub, authorization: `Bearer ${userJwt}` })(); };
await settle();
await measure("control (no traffic, 10s)", null);
await measure("no apikey", get({}));
await measure("malformed apikey", get({ apikey: "not-a-key" }));
await measure("publishable + expired HS256 JWT", get({ apikey: k.pub, authorization: `Bearer ${hs(Math.floor(Date.now() / 1000) - 600)}` }));
await measure("publishable + garbage JWT", get({ apikey: k.pub, authorization: "Bearer abc.def.ghi" }));
await measure("publishable, no user JWT, anon grant, RLS 0 rows", get({ apikey: k.pub }));
await sql("revoke select on public.notes from anon; notify pgrst, 'reload schema'"); await settle();
await measure("publishable, no user JWT, anon grant REVOKED", get({ apikey: k.pub }));
await sql("grant select on public.notes to anon; notify pgrst, 'reload schema'"); await settle();
await measure("valid user JWT", get({ apikey: k.pub, authorization: `Bearer ${userJwt}` }));
await measure("unknown table (publishable)", get({ apikey: k.pub }, "no_such_table"));
await measure("control 2 (no traffic, 10s)", null);
