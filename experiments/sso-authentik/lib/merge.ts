/**
 * Run 9 (MG arms): fold an SSO user into an older password user with the
 * same email by writing the auth tables directly, then see what Auth does.
 *
 * Question (2026-12-30): an app has one SAML provider per tenant. A person
 * who first had a password account and later signed in through SSO has two
 * auth.users rows. The plan, in one transaction as `postgres`:
 *   1. auth.identities.user_id of the sso:<provider> identity -> the password user
 *   2. delete the password user's `email` identity
 *   3. is_sso_user = true and app_metadata.provider = sso:<provider> on it
 *   4. ban the now empty SSO user, delete both users' sessions
 * Does the next SAML sign-in open the password user, what else follows the
 * flag, and what is still keyed to the old user id?
 *
 *   MG0  setup: password users alice@ and bob@ (admin API), password sessions,
 *        SAML sign-ins (new SSO users), whoami RPC, FK inventory on auth.users
 *   MG1  merge A (alice): steps 1-4 exactly as above
 *   MG2  merge B (bob): steps 1 and 4 only (email identity kept, flag left false)
 *   MG3  after each merge: old SSO access token on /auth/v1/user and on REST,
 *        old refresh tokens, a fresh SAML sign-in, password grant, password
 *        update from the SSO session, admin create with the same email,
 *        generate_link magiclink and recovery, delete of the banned SSO user
 *
 * Needs `lib/hosted.ts up` first (HOSTED_STATE), plus PUB, PWFILE,
 * AUTHENTIK_URL, SUPABASE_ACCESS_TOKEN. Prints ids, statuses and error codes,
 * never tokens or passwords.
 *
 *   bun lib/merge.ts run
 */
import { randomBytes } from "node:crypto";
import type { Ctx } from "../../../harness/src/types";
import { mgmt } from "../../../harness/src/mgmt";
import { fetchKeys } from "../../../harness/src/platform";
import { authFetch, jwtPayload, type Rig } from "../../auth-providers/lib/rig";
import { Browser, samlSignIn, tokensFrom } from "./authentik.js";

const STATE = process.env.HOSTED_STATE ?? "hosted-state.json";
const DOMAIN = "pvlab-sso.test";
const s = (await Bun.file(STATE).json()) as { ref: string; pub: string; org: string; samlProviderId: string };
const base = (): Ctx =>
  ({ pat: process.env.SUPABASE_ACCESS_TOKEN, region: "ap-southeast-1", peers: {}, orgSlugs: [], orgs: {}, endpointIps: [] }) as unknown as Ctx;
const ctx = { ...base(), ref: s.ref, apiHost: `${s.ref}.supabase.co`, phzHost: `db.${s.ref}.supabase.co` } as Ctx;
const rig: Rig = { ctx, ref: s.ref, org: s.org, keys: await fetchKeys(ctx), provisionS: 0 };
const HOST = `https://${s.ref}.supabase.co`;
const PROV = `sso:${s.samlProviderId}`;
const pwLines = (await Bun.file(process.env.PWFILE ?? "").text()).split("\n");

async function sql(query: string): Promise<any> {
  const r = await mgmt(base(), "POST", `/projects/${s.ref}/database/query`, { query });
  if (r.status >= 300) return { error: `HTTP ${r.status}: ${r.text.slice(0, 400)}` };
  return r.json;
}
const out = (label: string, v: unknown) => console.log(label.padEnd(44), typeof v === "string" ? v : JSON.stringify(v));

interface Sess { access?: string; refresh?: string; sub?: string; email?: string; note: string }

async function samlSession(user: string): Promise<Sess> {
  const line = pwLines.find((l) => l.startsWith(`${user}=`));
  if (!line) return { note: `no password for ${user}` };
  const sso = await fetch(`${HOST}/auth/v1/sso`, {
    method: "POST",
    headers: { apikey: s.pub, "content-type": "application/json" },
    body: JSON.stringify({ domain: DOMAIN, skip_http_redirect: true }),
  });
  const url = String(((await sso.json()) as { url?: string }).url ?? "");
  const { landing, acs } = await samlSignIn(new Browser(), url, { username: user, password: line.slice(user.length + 1) });
  if (!acs) return { note: `no ACS post: landing ${landing.kind} ${landing.kind === "error" ? landing.detail : ""}` };
  const t = tokensFrom(acs.headers.get("location") ?? `${HOST}/`);
  if (!t.access) return { note: `ACS ${acs.status} ${t.error ?? ""} ${t.errorDescription ?? ""}`.slice(0, 300) };
  const p = jwtPayload(t.access);
  return { access: t.access, refresh: t.refresh, sub: String(p.sub), email: String(p.email), note: `session sub ${p.sub} email ${p.email} provider ${(p.app_metadata as any)?.provider} providers ${JSON.stringify((p.app_metadata as any)?.providers)} amr ${JSON.stringify((p.amr as any[])?.map((a) => a.method))}` };
}

async function passwordSession(email: string, password: string): Promise<Sess> {
  const r = await authFetch(rig, "POST", "/token?grant_type=password", { key: s.pub, body: { email, password } });
  if (!r.json?.access_token) return { note: `password grant ${r.status} ${r.json?.error_code ?? r.json?.error ?? ""} ${r.json?.msg ?? r.json?.error_description ?? ""}` };
  const p = jwtPayload(r.json.access_token);
  return { access: r.json.access_token, refresh: r.json.refresh_token, sub: String(p.sub), email: String(p.email), note: `password grant 200 sub ${p.sub}` };
}

async function refresh(tok?: string): Promise<string> {
  if (!tok) return "no refresh token";
  const r = await authFetch(rig, "POST", "/token?grant_type=refresh_token", { key: s.pub, body: { refresh_token: tok } });
  return r.json?.access_token ? `200 new token sub ${jwtPayload(r.json.access_token).sub}` : `${r.status} ${r.json?.error_code ?? ""} ${r.json?.msg ?? ""}`;
}

async function userEndpoint(tok?: string): Promise<string> {
  if (!tok) return "no token";
  const r = await authFetch(rig, "GET", "/user", { key: s.pub, bearer: tok });
  return r.status === 200 ? `200 id ${r.json.id} identities ${JSON.stringify((r.json.identities ?? []).map((i: any) => i.provider))}` : `${r.status} ${r.json?.error_code ?? ""} ${r.json?.msg ?? ""}`;
}

async function restWhoami(tok?: string): Promise<string> {
  if (!tok) return "no token";
  const r = await fetch(`${HOST}/rest/v1/rpc/mg_whoami`, { method: "POST", headers: { apikey: s.pub, authorization: `Bearer ${tok}`, "content-type": "application/json" }, body: "{}" });
  return `${r.status} ${(await r.text()).slice(0, 120)}`;
}

async function usersFor(email: string) {
  return sql(`select u.id, u.is_sso_user, u.banned_until is not null as banned, u.raw_app_meta_data->>'provider' as provider,
    u.raw_app_meta_data->'providers' as providers, u.encrypted_password is not null and u.encrypted_password <> '' as has_pw,
    (select jsonb_agg(i.provider order by i.provider) from auth.identities i where i.user_id = u.id) as identities,
    (select count(*) from auth.sessions x where x.user_id = u.id)::int as sessions
    from auth.users u where lower(u.email) = '${email}' order by u.created_at`);
}

async function run(): Promise<void> {
  // ---- MG0 setup ----
  out("project / provider", `${s.ref} ${PROV}`);
  const health = await authFetch(rig, "GET", "/health", { key: s.pub });
  out("auth version", String(health.json?.version));
  out("whoami fn", await sql(`create or replace function public.mg_whoami() returns uuid language sql stable as $$ select auth.uid() $$;
    revoke all on function public.mg_whoami() from public, anon; grant execute on function public.mg_whoami() to authenticated; select 1 as ok`));
  out("role of Mgmt API SQL", await sql("select current_user, session_user"));
  out("FKs to auth.users", await sql(`select conrelid::regclass::text as tbl, conname, case confdeltype when 'c' then 'cascade' when 'n' then 'set null' when 'a' then 'no action' when 'r' then 'restrict' else confdeltype::text end as on_delete
    from pg_constraint where confrelid = 'auth.users'::regclass and contype = 'f' order by 1`));
  out("user-id columns without FK (auth/storage)", await sql(`select c.table_schema||'.'||c.table_name||'.'||c.column_name as col, c.data_type
    from information_schema.columns c where c.table_schema in ('auth','storage','realtime','vault')
      and c.column_name in ('user_id','owner','owner_id','created_by')
      and not exists (select 1 from pg_constraint k join pg_attribute a on a.attrelid = k.conrelid and a.attnum = any(k.conkey)
        where k.contype = 'f' and k.confrelid = 'auth.users'::regclass and k.conrelid = (quote_ident(c.table_schema)||'.'||quote_ident(c.table_name))::regclass and a.attname = c.column_name)
    order by 1`));
  out("users_email_partial_key", await sql("select indexdef from pg_indexes where schemaname='auth' and indexname='users_email_partial_key'"));
  out("grants postgres on auth tables", await sql(`select table_name, string_agg(privilege_type, ',' order by privilege_type) as privs from information_schema.role_table_grants
    where grantee = 'postgres' and table_schema = 'auth' and table_name in ('users','identities','sessions','refresh_tokens') group by 1 order by 1`));

  const people = { A: { user: "pvlab-sso-alice", email: `alice@${DOMAIN}` }, B: { user: "pvlab-sso-bob", email: `bob@${DOMAIN}` } } as const;
  const ids: Record<string, { pw: string; sso: string; pwPass: string; pwSess: Sess; ssoSess: Sess }> = {};
  for (const k of ["A", "B"] as const) {
    const pwPass = randomBytes(18).toString("base64url");
    const c = await authFetch(rig, "POST", "/admin/users", { body: { email: people[k].email, password: pwPass, email_confirm: true } });
    out(`${k} admin create password user`, `${c.status} ${c.json?.id ?? c.text.slice(0, 200)}`);
    const pwSess = await passwordSession(people[k].email, pwPass);
    out(`${k} password session`, pwSess.note);
    const ssoSess = await samlSession(people[k].user);
    out(`${k} first SAML sign-in`, ssoSess.note);
    ids[k] = { pw: String(c.json?.id), sso: String(ssoSess.sub), pwPass, pwSess, ssoSess };
    out(`${k} users for email (before)`, await usersFor(people[k].email));
    out(`${k} REST whoami, SSO token (before)`, await restWhoami(ssoSess.access));
  }

  // ---- MG1 merge A: the plan as written ----
  const A = ids.A!;
  out(
    "MG1 merge A (one transaction)",
    await sql(`begin;
      update auth.identities set user_id = '${A.pw}', updated_at = now() where user_id = '${A.sso}' and provider = '${PROV}';
      delete from auth.identities where user_id = '${A.pw}' and provider = 'email';
      update auth.users set is_sso_user = true, raw_app_meta_data = raw_app_meta_data || jsonb_build_object('provider', '${PROV}'), updated_at = now() where id = '${A.pw}';
      update auth.users set banned_until = now() + interval '100 years', updated_at = now() where id = '${A.sso}';
      delete from auth.sessions where user_id in ('${A.pw}', '${A.sso}');
      commit;
      select 'committed' as ok`),
  );
  // ---- MG2 merge B: keep the email identity and the flag ----
  const B = ids.B!;
  out(
    "MG2 merge B (one transaction)",
    await sql(`begin;
      update auth.identities set user_id = '${B.pw}', updated_at = now() where user_id = '${B.sso}' and provider = '${PROV}';
      update auth.users set banned_until = now() + interval '100 years', updated_at = now() where id = '${B.sso}';
      delete from auth.sessions where user_id in ('${B.pw}', '${B.sso}');
      commit;
      select 'committed' as ok`),
  );

  // ---- MG3 after each merge ----
  for (const k of ["A", "B"] as const) {
    const x = ids[k]!;
    const em = people[k].email;
    out(`${k} users for email (after merge)`, await usersFor(em));
    out(`${k} old SSO access token: GET /user`, await userEndpoint(x.ssoSess.access));
    out(`${k} old SSO access token: REST whoami`, await restWhoami(x.ssoSess.access));
    out(`${k} old password access token: REST whoami`, await restWhoami(x.pwSess.access));
    out(`${k} old SSO refresh token`, await refresh(x.ssoSess.refresh));
    out(`${k} old password refresh token`, await refresh(x.pwSess.refresh));
    const again = await samlSession(people[k].user);
    out(`${k} SAML sign-in after merge`, `${again.note} | is password user: ${again.sub === x.pw}`);
    out(`${k} GET /user with new session`, await userEndpoint(again.access));
    out(`${k} password grant after merge`, (await passwordSession(em, x.pwPass)).note);
    const put = again.access ? await authFetch(rig, "PUT", "/user", { key: s.pub, bearer: again.access, body: { password: randomBytes(18).toString("base64url") } }) : undefined;
    out(`${k} PUT /user password from SSO session`, put ? `${put.status} ${put.json?.error_code ?? ""} ${put.json?.msg ?? ""}` : "no session");
    const ml = await authFetch(rig, "POST", "/admin/generate_link", { body: { type: "magiclink", email: em } });
    const mlUser = ml.json?.id ?? ml.json?.user?.id;
    out(`${k} generate_link magiclink`, `${ml.status} user ${mlUser ?? "-"} ${ml.json?.verification_type ?? ""} | is password user: ${mlUser === x.pw} ${ml.json?.error_code ?? ""} ${ml.json?.msg ?? ""}`);
    if (ml.json?.hashed_token) {
      const v = await authFetch(rig, "POST", "/verify", { key: s.pub, body: { type: ml.json.verification_type ?? "magiclink", token_hash: ml.json.hashed_token } });
      out(`${k} verify that link`, v.json?.access_token ? `200 session sub ${jwtPayload(v.json.access_token).sub}` : `${v.status} ${v.json?.error_code ?? ""} ${v.json?.msg ?? ""}`);
    }
    const rc = await authFetch(rig, "POST", "/admin/generate_link", { body: { type: "recovery", email: em } });
    out(`${k} generate_link recovery`, `${rc.status} user ${rc.json?.id ?? rc.json?.user?.id ?? "-"} ${rc.json?.error_code ?? ""} ${rc.json?.msg ?? ""}`);
    const dup = await authFetch(rig, "POST", "/admin/users", { body: { email: em, password: randomBytes(18).toString("base64url"), email_confirm: true } });
    out(`${k} admin create same email`, `${dup.status} ${dup.json?.id ?? ""} ${dup.json?.error_code ?? ""} ${dup.json?.msg ?? ""}`);
    out(`${k} users for email (after checks)`, await usersFor(em));
    const del = await authFetch(rig, "DELETE", `/admin/users/${x.sso}`);
    out(`${k} delete banned SSO user`, String(del.status));
    const third = await samlSession(people[k].user);
    out(`${k} SAML sign-in after delete`, `${third.note} | is password user: ${third.sub === x.pw}`);
    out(`${k} users for email (final)`, await usersFor(em));
  }
}

/**
 * MG4: after merge A, a magic link for the merged email created a new
 * password user (is_sso_user hides the merged user from email lookups). Can a
 * Before User Created hook refuse non-SSO sign-ups on a domain that an SSO
 * provider owns, without blocking first-time SSO users?
 */
async function hook(): Promise<void> {
  const alice = `alice@${DOMAIN}`;
  out("drop email duplicates of alice", await sql(`delete from auth.users where lower(email) = '${alice}' and is_sso_user = false returning id`));
  out(
    "hook fn",
    await sql(`create table if not exists public.mg_hook_log (id bigserial primary key, provider text, email text, decision text, at timestamptz default clock_timestamp());
    create or replace function public.mg_before_user_created(event jsonb) returns jsonb
    language plpgsql security definer set search_path = '' as $$
    declare
      prov text := coalesce(event->'user'->'app_metadata'->>'provider', '');
      em text := lower(coalesce(event->'user'->>'email', ''));
      sso_domain boolean;
    begin
      select exists (select 1 from auth.sso_domains d where lower(d.domain) = split_part(em, '@', 2)) into sso_domain;
      insert into public.mg_hook_log(provider, email, decision) values (prov, em, case when sso_domain and prov not like 'sso:%' then 'refuse' else 'allow' end);
      if sso_domain and prov not like 'sso:%' then
        return jsonb_build_object('error', jsonb_build_object('http_code', 403, 'message', 'This email domain signs in through SSO'));
      end if;
      return '{}'::jsonb;
    end $$;
    grant usage on schema public to supabase_auth_admin;
    grant execute on function public.mg_before_user_created(jsonb) to supabase_auth_admin;
    grant insert, select on public.mg_hook_log to supabase_auth_admin;
    grant usage on sequence public.mg_hook_log_id_seq to supabase_auth_admin;
    revoke execute on function public.mg_before_user_created(jsonb) from authenticated, anon, public;
    select 1 as ok`),
  );
  const patch = await mgmt(base(), "PATCH", `/projects/${s.ref}/config/auth`, {
    hook_before_user_created_enabled: true,
    hook_before_user_created_uri: "pg-functions://postgres/public/mg_before_user_created",
  });
  out("hook PATCH", String(patch.status));
  await Bun.sleep(20_000); // config reload; /settings does not report hooks
  const ml = await authFetch(rig, "POST", "/admin/generate_link", { body: { type: "magiclink", email: alice } });
  out("generate_link magiclink alice@ (SSO domain)", `${ml.status} ${ml.json?.id ?? ml.json?.user?.id ?? ""} ${ml.json?.error_code ?? ""} ${ml.json?.msg ?? ""}`);
  const otp = await authFetch(rig, "POST", "/otp", { key: s.pub, body: { email: alice, create_user: true } });
  out("POST /otp alice@ (SSO domain)", `${otp.status} ${otp.json?.error_code ?? ""} ${otp.json?.msg ?? ""}`);
  const su = await authFetch(rig, "POST", "/signup", { key: s.pub, body: { email: `zed@${DOMAIN}`, password: randomBytes(18).toString("base64url") } });
  out("POST /signup zed@ (SSO domain)", `${su.status} ${su.json?.error_code ?? ""} ${su.json?.msg ?? ""}`);
  const ctl = await authFetch(rig, "POST", "/admin/generate_link", { body: { type: "signup", email: "dave@other-domain.test", password: randomBytes(18).toString("base64url") } });
  out("control: generate_link signup other domain", `${ctl.status} ${ctl.json?.id ?? ctl.json?.user?.id ?? ""} ${ctl.json?.error_code ?? ""} ${ctl.json?.msg ?? ""}`);
  const carol = await samlSession("pvlab-sso-carol");
  out("control: first SAML sign-in carol (new SSO user)", carol.note);
  const merged = (await sql(`select u.id from auth.users u join auth.identities i on i.user_id = u.id where lower(u.email) = '${alice}' and i.provider = '${PROV}'`))?.[0]?.id;
  const al = await samlSession("pvlab-sso-alice");
  out("merged alice SAML sign-in", `${al.note} | is merged user ${merged}: ${al.sub === merged}`);
  out("hook log", await sql("select provider, email, decision from public.mg_hook_log order by id"));
  out("alice users (final)", await usersFor(alice));
}

const verb = process.argv[2] ?? "run";
if (verb === "hook") await hook();
else await run();
