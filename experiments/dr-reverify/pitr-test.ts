// dr-reverify PITR timing: marker M1, wait until archived, restore-pitr to just after M1,
// sample status / pooler SQL / Data API read until all three are up, then verify.
// Env: SUPABASE_ACCESS_TOKEN (PAT), PGHOST PGPORT PGUSER PGPASSWORD, REF, SRKEY_FILE, OUT (jsonl path).
import { Client } from "pg";
import { createRequire } from "node:module";
const SUPABASE_CA: string = createRequire(import.meta.url)("./supabase-root-2021-ca.cjs");
import { appendFileSync, readFileSync } from "node:fs";

const REF = process.env.REF!;
const PAT = process.env.SUPABASE_ACCESS_TOKEN!;
const OUT = process.env.OUT!;
const SR = (JSON.parse(readFileSync(process.env.SRKEY_FILE!, "utf8")) as any[]).find((k) => k.name === "service_role").api_key as string;
const log = (o: Record<string, unknown>) => { const l = JSON.stringify({ t: new Date().toISOString(), ...o }); console.log(l); appendFileSync(OUT, l + "\n"); };
const mg = async (m: string, p: string, body?: unknown) => {
  const r = await fetch(`https://api.supabase.com${p}`, { method: m, headers: { Authorization: `Bearer ${PAT}`, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000) });
  const txt = await r.text(); let j: any; try { j = JSON.parse(txt); } catch { j = txt; } return { status: r.status, body: j };
};
async function sql(q: string, ms = 12000): Promise<any[]> {
  const c = new Client({ host: process.env.PGHOST, port: Number(process.env.PGPORT ?? 5432), user: process.env.PGUSER, password: process.env.PGPASSWORD, database: "postgres", ssl: { ca: SUPABASE_CA, rejectUnauthorized: true }, connectionTimeoutMillis: ms, statement_timeout: ms, query_timeout: ms });
  c.on("error", () => {});
  await c.connect();
  try { return (await c.query(q)).rows; } finally { await c.end().catch(() => {}); }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Phase 1: marker M1
await sql("create table if not exists public.dr_marker (id serial primary key, label text, at timestamptz default now())");
const m1 = (await sql("insert into public.dr_marker(label) values ('M1') returning extract(epoch from at) as e"))[0].e as string;
const tM1 = Math.floor(Number(m1));
log({ ev: "m1_written", tM1_unix: Number(m1) });
const b0 = (await mg("GET", `/v1/projects/${REF}/database/backups`)).body;
log({ ev: "backups_before", pitr_enabled: b0.pitr_enabled, pb: b0.physical_backup_data });

// wait until the quoted latest bound passes M1 (archiver)
let bound = 0; const wStart = Date.now();
while (Date.now() - wStart < 600000) {
  const b = (await mg("GET", `/v1/projects/${REF}/database/backups`)).body;
  bound = b.physical_backup_data?.latest_physical_backup_date_unix ?? 0;
  if (bound > tM1 + 1) { log({ ev: "bound_passed_m1", waited_s: Math.round((Date.now() - wStart) / 1000), bound, earliest: b.physical_backup_data?.earliest_physical_backup_date_unix }); break; }
  await sleep(5000);
}
if (bound <= tM1 + 1) { log({ ev: "abort_bound_never_passed_m1", bound, tM1 }); process.exit(3); }

const T = tM1 + 1; // between M1 and M2
await sleep(3000);
await sql("insert into public.dr_marker(label) values ('M2')");
const pre = (await sql("select (select count(*) from public.dr_big) big, (select count(*) from public.dr_marker) markers, pg_postmaster_start_time() pm"))[0];
log({ ev: "m2_written_pre_restore_state", pre, target_unix: T, bound_minus_target_s: bound - T });

// Phase 2: restore + sampling
const t0 = Date.now();
const rr = await mg("POST", `/v1/projects/${REF}/database/backups/restore-pitr`, { recovery_time_target_unix: T });
log({ ev: "restore_pitr_called", http: rr.status, body: rr.body, ms: Date.now() - t0 });
if (rr.status >= 300) process.exit(4);

type S = { st?: string; sql?: string; rest?: number };
const sample = async (): Promise<S> => {
  const [a, b, c] = await Promise.allSettled([
    mg("GET", `/v1/projects/${REF}`).then((r) => r.body.status as string),
    sql("select count(*)::int n from public.dr_marker", 8000).then((r) => `ok:${r[0].n}`),
    fetch(`https://${REF}.supabase.co/rest/v1/dr_small?select=id&limit=1`, { headers: { apikey: SR, Authorization: `Bearer ${SR}` }, signal: AbortSignal.timeout(8000) }).then((r) => r.status),
  ]);
  return { st: a.status === "fulfilled" ? a.value : "err", sql: b.status === "fulfilled" ? b.value : `err:${String((b.reason as Error).message).slice(0, 40)}`, rest: c.status === "fulfilled" ? c.value : 0 };
};
const first: Record<string, number | undefined> = {}; let okRun = 0; let firstFail: Record<string, number | undefined> = {};
for (let i = 0; i < 400; i++) {
  const s = await sample(); const el = Date.now() - t0;
  log({ ev: "sample", el_ms: el, ...s });
  const stOk = s.st === "ACTIVE_HEALTHY", sqlOk = !!s.sql?.startsWith("ok"), restOk = s.rest === 200;
  if (!stOk && !firstFail.st) firstFail.st = el; if (!sqlOk && !firstFail.sql) firstFail.sql = el; if (!restOk && !firstFail.rest) firstFail.rest = el;
  if (firstFail.st && stOk && !first.st) first.st = el; if (firstFail.sql && sqlOk && !first.sql) first.sql = el; if (firstFail.rest && restOk && !first.rest) first.rest = el;
  okRun = stOk && sqlOk && restOk && (firstFail.sql || firstFail.rest || firstFail.st) ? okRun + 1 : 0;
  if (okRun >= 3) break;
  await sleep(2000);
}
log({ ev: "summary", first_fail_ms: firstFail, first_ok_after_fail_ms: first });

// Phase 3: verify
const post = (await sql("select (select count(*) from public.dr_big) big, (select string_agg(label, ',' order by id) from public.dr_marker) markers, (select md5(string_agg(md5(payload), '' order by id)) from public.dr_big where id <= 5000) checksum, pg_postmaster_start_time() pm, (select count(*) from auth.users) auth_users, (select count(*) from storage.objects) storage_objects, (select count(*) from vault.secrets) vault_secrets", 60000))[0];
const b1 = (await mg("GET", `/v1/projects/${REF}/database/backups`)).body;
log({ ev: "verify", post, backups_after: b1 });
