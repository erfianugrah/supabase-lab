// Schema, roles, two users, and the lab ES256 issuer (B7) registered early so it can propagate.
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { mgmt, sql, req, secret, saveSecret, log, sleep, short } from "./lib";
const { ref } = secret("project.json"); const k = secret("keys.json");
const pw = () => randomBytes(18).toString("base64url");
const users: any = {};
for (const u of ["u1", "u2"]) {
  const email = `${u}-${pw().slice(0, 6).toLowerCase()}@example.com`, password = pw();
  const c = await req("/auth/v1/admin/users", { apikey: k.sec, "content-type": "application/json" }, { method: "POST", body: JSON.stringify({ email, password, email_confirm: true }) });
  if (c.status >= 300) throw new Error(short(c));
  users[u] = { email, password, id: c.json.id };
}
const rolepw = { loader: pw(), app_reader: pw(), header: pw() };
saveSecret("users.json", { ...users, rolepw });
await sql(`
create table public.notes (id int generated always as identity primary key, owner uuid not null, body text);
insert into public.notes (owner, body) select '${users.u1.id}', 'u1-'||g from generate_series(1,3) g;
insert into public.notes (owner, body) select '${users.u2.id}', 'u2-'||g from generate_series(1,2) g;
alter table public.notes enable row level security;
revoke all on public.notes from anon, authenticated;
grant select on public.notes to anon, authenticated;
create policy own on public.notes for select to authenticated using (owner = (select auth.uid()));

create schema ingest;
create table ingest.events (id int generated always as identity primary key, body text);
create role loader login password '${rolepw.loader}' nobypassrls nocreatedb nocreaterole;
grant usage on schema ingest to loader;
grant select, insert on ingest.events to loader;

create role app_reader login noinherit password '${rolepw.app_reader}' nobypassrls nocreatedb nocreaterole;
grant authenticated to app_reader with inherit false, set true;

create view public.v_ingest_definer as select * from ingest.events;
create view public.v_ingest_invoker with (security_invoker = true) as select * from ingest.events;
grant select on public.v_ingest_definer, public.v_ingest_invoker to anon, authenticated, service_role;
create function public.rpc_ingest_invoker() returns setof ingest.events language sql stable security invoker set search_path = '' as 'select * from ingest.events';
create function public.rpc_ingest_definer() returns setof ingest.events language sql stable security definer set search_path = '' as 'select * from ingest.events';
grant execute on function public.rpc_ingest_invoker(), public.rpc_ingest_definer() to anon, authenticated, service_role;

create schema private;
create table private.gate (v text not null);
insert into private.gate values ('${rolepw.header}');
create function private.header_ok() returns boolean language sql stable security definer set search_path = '' as
$$ select coalesce((nullif(current_setting('request.headers', true), '')::json ->> 'x-app-secret') = (select v from private.gate), false) $$;
grant usage on schema private to authenticated, anon;
grant execute on function private.header_ok() to authenticated, anon;
create table public.gated (id int primary key, body text);
insert into public.gated values (1,'g1'),(2,'g2');
alter table public.gated enable row level security;
grant select on public.gated to anon, authenticated;
create policy needs_header on public.gated for select to authenticated using ((select private.header_ok()));

create table public.idp_docs (id int primary key, body text);
insert into public.idp_docs values (1,'ops-a'),(2,'ops-b');
alter table public.idp_docs enable row level security;
grant select on public.idp_docs to anon, authenticated;
create policy idp_group on public.idp_docs for select to public
  using ((auth.jwt()->>'iss') = 'https://lab-idp.invalid' and coalesce(auth.jwt()->'groups' ? 'ops', false));
create function public.whoami() returns json language sql stable as
$$ select json_build_object('current_user', current_user, 'iss', auth.jwt()->>'iss', 'groups', auth.jwt()->'groups', 'role_claim', auth.jwt()->>'role') $$;
grant execute on function public.whoami() to anon, authenticated;
notify pgrst, 'reload schema';
`);
log("setup SQL ok");
const b = await req("/storage/v1/bucket", { apikey: k.sec, "content-type": "application/json" }, { method: "POST", body: JSON.stringify({ id: "docs", name: "docs", public: false }) });
const o = await req("/storage/v1/object/docs/a.txt", { apikey: k.sec, "content-type": "text/plain" }, { method: "POST", body: "storage-body" });
log(`bucket ${b.status} object ${o.status}`);
await sql(`create policy docs_read on storage.objects for select to authenticated using (bucket_id = 'docs')`);

const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const pubJwk = { ...publicKey.export({ format: "jwk" }), kid: "lab-idp-1", alg: "ES256", use: "sig" };
saveSecret("idp.json", { priv: privateKey.export({ format: "jwk" }), pubJwk });
const fn = await mgmt("POST", `/projects/${ref}/functions`, { slug: "lab-jwks", name: "lab-jwks", verify_jwt: false, body: `Deno.serve(()=>new Response(JSON.stringify({keys:[${JSON.stringify(pubJwk)}]}),{headers:{'content-type':'application/json'}}))` });
log(`jwks function deploy ${fn.status}`);
const url = `https://${ref}.supabase.co/functions/v1/lab-jwks`;
for (let i = 0; i < 30 && (await req(url)).status !== 200; i++) await sleep(2000);
const reg = await mgmt("POST", `/projects/${ref}/config/auth/third-party-auth`, { jwks_url: url });
saveSecret("tpa.json", { id: reg.json?.id, registered_at: Date.now() });
log(`third-party-auth register ${reg.status} resolved=${reg.json?.resolved_at != null}`);
