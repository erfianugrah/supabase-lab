/**
 * Hosted half of work-supabase-lab#429: a throwaway Team-org project wired to
 * the same authentik IdP, users and steps as the self-hosted fixture runs.
 *
 *   bun lib/hosted.ts up                 create ss-sso-* project, enable SAML (Mgmt API),
 *                                        IdP SAML provider+app for the hosted ACS, register it,
 *                                        add the hosted callback to the fixture OIDC provider,
 *                                        create custom:ak, create the Run 4 schema
 *   bun lib/hosted.ts sigalg             SA0: parse one SP-initiated redirect (no IdP contact)
 *   bun lib/hosted.ts facts              Auth version, provider reads, rate limits,
 *                                        auth.audit_log_entries per action
 *   bun lib/hosted.ts idp <user> <department|none|deactivate|activate>   IdP-side change (SA7/SA7b hooks)
 *   bun lib/hosted.ts admin <ban|unban|delete> <email> [sso|custom]      Supabase-side change (SA7b hooks)
 *   bun lib/hosted.ts cap [n]            create up to n extra custom OIDC providers, report the refusal
 *   bun lib/hosted.ts down               delete the project and the IdP objects `up` made
 *
 * env: SUPABASE_ACCESS_TOKEN, PVLAB_ORG_TEAM, AUTHENTIK_URL, AUTHENTIK_TOKEN,
 * OIDC_CLIENT_ID / OIDC_CLIENT_SECRET (the fixture OIDC client, for `up`),
 * HOSTED_STATE (local-only JSON, default ./hosted-state.json; holds the
 * project ref and publishable key, never the secret key or passwords).
 * Prints statuses, ids and claim values only.
 *
 * AU05 (2026-11-12): any PATCH of config/auth lifted custom_oauth_max_providers
 * from 3 to 32767 on Pro, so `up` reads it before and after its own PATCH.
 */
import { inflateRawSync } from "node:zlib";
import { chmod } from "node:fs/promises";
import type { Ctx } from "../../../harness/src/types";
import { mgmt } from "../../../harness/src/mgmt";
import { fetchKeys } from "../../../harness/src/platform";
import { SITE_URL, authFetch, createProviderWhenResolvable, destroyProject, patchAuthConfig, provisionProject, type Rig } from "../../auth-providers/lib/rig";

const AK = (process.env.AUTHENTIK_URL ?? "").replace(/\/$/, "");
const STATE = process.env.HOSTED_STATE ?? "hosted-state.json";
const DOMAIN = "pvlab-sso.test";
const SAML_SLUG = "pvlab-sso-hosted-saml";
const FIXTURE_SAML = "supabase-fixture-saml"; // blueprint provider the hosted one copies
const OIDC_SLUG = "pvlab-sso-oidc-fixture"; // runtime OIDC provider shared with the fixture
const ATTRIBUTE_MAPPING = {
  keys: {
    email: { name: "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress" },
    department: { name: "department", default: "none" },
    groups: { name: "http://schemas.xmlsoap.org/claims/Group", array: true },
  },
};

interface State {
  ref: string;
  pub: string;
  org: string;
  createdAt: string;
  samlProviderId?: string;
  akSamlProviderPk?: number;
  akSamlAppSlug?: string;
  akOidcRedirectAdded?: string;
}

const base = (): Ctx =>
  ({ pat: process.env.SUPABASE_ACCESS_TOKEN, region: "ap-southeast-1", peers: {}, orgSlugs: [], orgs: {}, endpointIps: [] }) as unknown as Ctx;

async function ak(method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> {
  const r = await fetch(`${AK}/api/v3${path}`, {
    method,
    headers: { authorization: `Bearer ${process.env.AUTHENTIK_TOKEN}`, ...(body ? { "content-type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const t = await r.text();
  let json: any;
  try {
    json = JSON.parse(t);
  } catch {
    json = t.slice(0, 200);
  }
  return { status: r.status, json };
}

async function load(): Promise<State> {
  return (await Bun.file(STATE).json()) as State;
}
async function save(s: State): Promise<void> {
  await Bun.write(STATE, JSON.stringify(s, null, 2));
  await chmod(STATE, 0o600);
}

/** Rig for an existing project: secret key read fresh from the Mgmt API, never stored. */
async function rigFor(s: State): Promise<Rig> {
  const ctx = { ...base(), ref: s.ref, apiHost: `${s.ref}.supabase.co`, phzHost: `db.${s.ref}.supabase.co` } as Ctx;
  return { ctx, ref: s.ref, org: s.org, keys: await fetchKeys(ctx), provisionS: 0 };
}

async function sql(s: State, query: string): Promise<any> {
  const r = await mgmt(base(), "POST", `/projects/${s.ref}/database/query`, { query });
  if (r.status >= 300) throw new Error(`sql HTTP ${r.status}: ${r.text.slice(0, 300)}`);
  return r.json;
}

const authCfg = async (ref: string) => (await mgmt(base(), "GET", `/projects/${ref}/config/auth`)).json as Record<string, unknown>;

const SCHEMA = `
create table public.dept_docs (id serial primary key, department text not null, title text not null);
create table public.dept_docs_idp (id serial primary key, department text not null, title text not null);
insert into public.dept_docs (department, title) values ('sales','s1'),('sales','s2'),('finance','f1'),('none','n1');
insert into public.dept_docs_idp (department, title) values ('sales','s1'),('sales','s2'),('finance','f1'),('none','n1');
alter table public.dept_docs enable row level security;
alter table public.dept_docs_idp enable row level security;
grant select on public.dept_docs, public.dept_docs_idp to authenticated;
create policy jwt_claim on public.dept_docs
  for select to authenticated
  using ((auth.jwt()->'user_metadata'->'custom_claims'->>'department') = department);
create or replace function public.sso_department() returns text
language sql stable security definer set search_path = ''
as $$
  select i.identity_data->'custom_claims'->>'department'
  from auth.identities i
  where i.user_id = (select auth.uid())
    and (i.provider like 'sso:%' or i.provider like 'custom:%')
  order by i.last_sign_in_at desc nulls last
  limit 1
$$;
revoke all on function public.sso_department() from public, anon;
grant execute on function public.sso_department() to authenticated;
create policy idp_claim on public.dept_docs_idp
  for select to authenticated
  using ((select public.sso_department()) = department);
`;

async function up(): Promise<void> {
  const org = process.env.PVLAB_ORG_TEAM ?? "";
  if (!org || !AK || !process.env.AUTHENTIK_TOKEN || !process.env.OIDC_CLIENT_ID) throw new Error("PVLAB_ORG_TEAM, AUTHENTIK_URL, AUTHENTIK_TOKEN, OIDC_CLIENT_ID required");
  const rig = await provisionProject(base(), org, "sso", { prefix: "ss" });
  const s: State = { ref: rig.ref, pub: rig.keys.publishable!, org, createdAt: new Date().toISOString() };
  await save(s);
  console.log("project", rig.ref, "healthy after", rig.provisionS, "s");
  const host = `https://${rig.ref}.supabase.co`;

  const pre = await authCfg(rig.ref);
  console.log("before PATCH: saml_enabled", pre.saml_enabled, "custom_oauth_max_providers", pre.custom_oauth_max_providers);
  // SAML enable path on hosted: Management API config, not env.
  const en = await patchAuthConfig(rig, { saml_enabled: true, site_url: SITE_URL }, (x) => x.saml_enabled === true, 120_000);
  console.log("PATCH config/auth saml_enabled", en.status, "settled", en.settled, en.settleS, "s", en.text);
  console.log("after PATCH: custom_oauth_max_providers", (await authCfg(rig.ref)).custom_oauth_max_providers);
  const meta = await fetch(`${host}/auth/v1/sso/saml/metadata`);
  const metaXml = await meta.text();
  const entityId = metaXml.match(/entityID="([^"]+)"/)?.[1] ?? "";
  console.log("SP metadata", meta.status, "entityID", entityId, "AuthnRequestsSigned attr", /AuthnRequestsSigned=/.test(metaXml));

  // IdP: copy the fixture's blueprint provider, change ACS and audience.
  const fx = (await ak("GET", `/providers/saml/?search=${FIXTURE_SAML}`)).json.results?.[0];
  const prov = await ak("POST", "/providers/saml/", {
    name: SAML_SLUG,
    acs_url: `${host}/auth/v1/sso/saml/acs`,
    audience: entityId,
    sp_binding: fx.sp_binding,
    sign_assertion: fx.sign_assertion,
    sign_response: fx.sign_response,
    default_name_id_policy: fx.default_name_id_policy,
    authorization_flow: fx.authorization_flow,
    invalidation_flow: fx.invalidation_flow,
    signing_kp: fx.signing_kp,
    property_mappings: fx.property_mappings,
  });
  if (prov.status !== 201) throw new Error(`IdP provider ${prov.status} ${JSON.stringify(prov.json).slice(0, 300)}`);
  s.akSamlProviderPk = prov.json.pk;
  await save(s);
  const app = await ak("POST", "/core/applications/", { name: SAML_SLUG, slug: SAML_SLUG, provider: prov.json.pk });
  s.akSamlAppSlug = SAML_SLUG;
  await save(s);
  const fxApp = (await ak("GET", `/core/applications/?slug=${FIXTURE_SAML}`)).json.results?.[0];
  const binds = (await ak("GET", `/policies/bindings/?target=${fxApp.pk}`)).json.results ?? [];
  for (const b of binds) await ak("POST", "/policies/bindings/", { target: app.json.pk, group: b.group, order: b.order, enabled: true, timeout: 30 });
  console.log("IdP provider", prov.status, "app", app.status, "bindings copied", binds.length);

  // Register with Supabase through the Management API, by metadata URL.
  const reg = await mgmt(base(), "POST", `/projects/${rig.ref}/config/auth/sso/providers`, {
    type: "saml",
    metadata_url: `${AK}/application/saml/${SAML_SLUG}/metadata/`,
    domains: [DOMAIN],
    attribute_mapping: ATTRIBUTE_MAPPING,
  });
  const rj = reg.json as Record<string, any> | undefined;
  console.log("POST config/auth/sso/providers", reg.status, reg.status < 300 ? JSON.stringify({ keys: Object.keys(rj ?? {}), entity_id: rj?.saml?.entity_id, metadata_xml: !!rj?.saml?.metadata_xml, name_id_format: rj?.saml?.name_id_format ?? null }) : reg.text.slice(0, 300));
  s.samlProviderId = rj?.id;
  await save(s);

  // OIDC: same IdP client as the fixture, hosted callback added.
  const cb = `${host}/auth/v1/callback`;
  const op = (await ak("GET", `/providers/oauth2/?search=${OIDC_SLUG}`)).json.results?.[0];
  const uris = [...op.redirect_uris.filter((u: { url: string }) => u.url !== cb), { matching_mode: "strict", url: cb, redirect_uri_type: "authorization" }];
  const patch = await ak("PATCH", `/providers/oauth2/${op.pk}/`, { redirect_uris: uris });
  s.akOidcRedirectAdded = cb;
  await save(s);
  const cp = await createProviderWhenResolvable(rig, {
    provider_type: "oidc",
    identifier: "custom:ak",
    name: "authentik",
    client_id: process.env.OIDC_CLIENT_ID,
    client_secret: process.env.OIDC_CLIENT_SECRET,
    issuer: `${AK}/application/o/${OIDC_SLUG}/`,
    scopes: ["openid", "email", "profile", "department"],
    custom_claims_allowlist: ["department"],
  });
  console.log("IdP OIDC redirect add", patch.status, "| POST /auth/v1/admin/custom-providers", cp.status, cp.status < 300 ? "" : cp.text.slice(0, 300));

  await sql(s, SCHEMA);
  const pol = await sql(s, "select tablename, policyname from pg_policies where schemaname='public' order by 1");
  console.log("schema", JSON.stringify(pol));
}

async function sigalg(): Promise<void> {
  const s = await load();
  const r = await fetch(`https://${s.ref}.supabase.co/auth/v1/sso`, {
    method: "POST",
    headers: { apikey: s.pub, "content-type": "application/json" },
    body: JSON.stringify({ domain: DOMAIN, skip_http_redirect: true }),
  });
  const u = new URL(String(((await r.json()) as { url?: string }).url));
  const xml = inflateRawSync(Buffer.from(u.searchParams.get("SAMLRequest") ?? "", "base64")).toString();
  const attr = (n: string) => xml.match(new RegExp(`${n}="([^"]+)"`))?.[1];
  console.log(
    JSON.stringify(
      {
        sso_status: r.status,
        params: [...u.searchParams.keys()],
        SigAlg: u.searchParams.get("SigAlg"),
        signature_b64_len: (u.searchParams.get("Signature") ?? "").length,
        embedded_signature: /<(\w+:)?Signature[ >]/.test(xml),
        destination_is_idp: new URL(attr("Destination") ?? "http://x").host === new URL(AK || "http://y").host,
        acs: attr("AssertionConsumerServiceURL"),
        protocol_binding: attr("ProtocolBinding"),
        issuer: xml.match(/<saml:Issuer[^>]*>([^<]+)</)?.[1],
        nameid_policy: xml.match(/<samlp:NameIDPolicy[^>]*Format="([^"]+)"/)?.[1],
      },
      null,
      1,
    ),
  );
}

async function facts(): Promise<void> {
  const s = await load();
  const rig = await rigFor(s);
  const health = (await authFetch(rig, "GET", "/health", { key: s.pub })).json;
  console.log("auth health", JSON.stringify({ version: health?.version, name: health?.name }));
  const cfg = await authCfg(s.ref);
  console.log("config/auth", JSON.stringify(Object.fromEntries(Object.entries(cfg).filter(([k]) => /^rate_limit|^saml|^jwt_exp|^sessions_|^refresh_token|audit|custom_oauth/.test(k)))));
  const list = await mgmt(base(), "GET", `/projects/${s.ref}/config/auth/sso/providers`);
  const items = ((list.json as any)?.items ?? []) as any[];
  const p = items[0];
  console.log("GET sso/providers", list.status, JSON.stringify({ n: items.length, attribute_mapping: p?.saml?.attribute_mapping, metadata_url: !!p?.saml?.metadata_url, name_id_format: p?.saml?.name_id_format ?? null }));
  const cps = await authFetch(rig, "GET", "/admin/custom-providers");
  console.log("GET custom-providers", cps.status, JSON.stringify((cps.json?.providers ?? []).map((x: any) => ({ id: x.identifier, allow: x.custom_claims_allowlist }))));
  console.log("audit_log_entries", JSON.stringify(await sql(s, "select payload->>'action' as action, count(*)::int as n from auth.audit_log_entries group by 1 order by 1")));
}

async function idp(user: string, what: string): Promise<void> {
  const u = (await ak("GET", `/core/users/?username=${user}`)).json.results?.[0];
  if (!u) throw new Error(`no IdP user ${user}`);
  const attrs = { ...u.attributes };
  if (what === "none") delete attrs.department;
  else attrs.department = what;
  const body = what === "deactivate" ? { is_active: false } : what === "activate" ? { is_active: true } : { attributes: attrs };
  const r = await ak("PATCH", `/core/users/${u.pk}/`, body);
  console.log("IdP", user, what, r.status);
}

async function admin(action: string, email: string, kind = "sso"): Promise<void> {
  const s = await load();
  const rig = await rigFor(s);
  const like = kind === "custom" ? "custom:%" : "sso:%";
  const rows = (await sql(s, `select u.id from auth.users u where u.email = '${email.replace(/'/g, "")}' and u.raw_app_meta_data->>'provider' like '${like}'`)) as { id: string }[];
  if (rows.length !== 1) throw new Error(`expected one ${kind} user for ${email}, got ${rows.length}`);
  const id = rows[0].id;
  const r =
    action === "delete"
      ? await authFetch(rig, "DELETE", `/admin/users/${id}`)
      : await authFetch(rig, "PUT", `/admin/users/${id}`, { body: { ban_duration: action === "ban" ? "24h" : "none" } });
  console.log("admin", action, kind, r.status);
}

async function cap(n: number): Promise<void> {
  const s = await load();
  const rig = await rigFor(s);
  console.log("custom_oauth_max_providers", (await authCfg(s.ref)).custom_oauth_max_providers);
  const before = ((await authFetch(rig, "GET", "/admin/custom-providers")).json?.providers ?? []).length;
  let made = 0;
  for (let i = 1; i <= n; i++) {
    const r = await authFetch(rig, "POST", "/admin/custom-providers", {
      body: { provider_type: "oidc", identifier: `custom:cap-${i}`, name: `cap ${i}`, client_id: `cap-${i}`, client_secret: "x".repeat(32), issuer: `${AK}/application/o/${OIDC_SLUG}/`, scopes: ["openid"] },
    });
    if (r.status >= 300) {
      console.log("cap: existing", before, "created", made, "refused at", before + made + 1, r.status, String(r.json?.error_code ?? r.json?.code ?? ""), String(r.json?.msg ?? r.text).slice(0, 200));
      break;
    }
    made++;
  }
  if (made === n) console.log("cap: existing", before, "created", made, "no refusal");
  for (let i = 1; i <= made; i++) await authFetch(rig, "DELETE", `/admin/custom-providers/custom:cap-${i}`);
}

async function down(): Promise<void> {
  const s = await load();
  console.log("DELETE project", s.ref, await destroyProject(base(), s.ref));
  if (s.akSamlAppSlug) console.log("IdP app delete", (await ak("DELETE", `/core/applications/${s.akSamlAppSlug}/`)).status);
  if (s.akSamlProviderPk) console.log("IdP provider delete", (await ak("DELETE", `/providers/saml/${s.akSamlProviderPk}/`)).status);
  if (s.akOidcRedirectAdded) {
    const op = (await ak("GET", `/providers/oauth2/?search=${OIDC_SLUG}`)).json.results?.[0];
    const uris = op.redirect_uris.filter((u: { url: string }) => u.url !== s.akOidcRedirectAdded);
    console.log("IdP OIDC redirect remove", (await ak("PATCH", `/providers/oauth2/${op.pk}/`, { redirect_uris: uris })).status);
  }
}

const [verb, a1, a2, a3] = process.argv.slice(2);
const verbs: Record<string, () => Promise<void>> = {
  up,
  sigalg,
  facts,
  down,
  idp: () => idp(a1, a2),
  admin: () => admin(a1, a2, a3),
  cap: () => cap(Number(a1 ?? 6)),
};
if (!verbs[verb]) {
  console.error("usage: hosted.ts up|sigalg|facts|idp|admin|cap|down");
  process.exit(2);
}
await verbs[verb]();
