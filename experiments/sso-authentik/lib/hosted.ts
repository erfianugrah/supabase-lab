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
 *   bun lib/hosted.ts variant <resp 0|1> <assert 0|1> [rsa-sha1|256|384|512] [sha1|256|384|512]   SA8 IdP signing
 *   bun lib/hosted.ts erin up|down       SA4a: IdP user in no group (password to a local-only file)
 *   bun lib/hosted.ts idp <user> email=<addr>   SA4b: change the user's email at the IdP
 *   bun lib/hosted.ts verify             SG4: verifying IdP provider with the hosted SP cert, second Supabase provider
 *   bun lib/hosted.ts scoped up | scoped acs scoped|shared   SA1b: dedicated_scope provider
 *   bun lib/hosted.ts ratelimit [n_sso] [n_acs]   exercise the SSO and SAML-assertion limits
 *   bun lib/hosted.ts logs [minutes] [regex]      Auth log lines via the Mgmt API logs endpoint
 *   bun lib/hosted.ts down               delete the project and every IdP object the verbs made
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
import { fetchKeys, logsQuery } from "../../../harness/src/platform";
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
  /** #436 extra IdP providers/apps, Supabase providers and the SG4 cert, deleted by `down`. */
  extra?: { akPk?: number; akSlug?: string; supaId?: string; certUuid?: string }[];
  erinPk?: number;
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

/**
 * IdP SAML provider + application copied from the fixture blueprint provider
 * (same flows, signing key, mappings, group binding), with ACS and audience
 * set. `extra` overrides provider fields (verification_kp for SG4). Recorded in
 * state before returning so `down` can delete it.
 */
async function akProviderApp(s: State, slug: string, acs: string, audience: string, extra: Record<string, unknown>, track = true): Promise<number> {
  const fx = (await ak("GET", `/providers/saml/?search=${FIXTURE_SAML}`)).json.results?.[0];
  const prov = await ak("POST", "/providers/saml/", {
    name: slug,
    acs_url: acs,
    audience,
    sp_binding: fx.sp_binding,
    sign_assertion: fx.sign_assertion,
    sign_response: fx.sign_response,
    default_name_id_policy: fx.default_name_id_policy,
    authorization_flow: fx.authorization_flow,
    invalidation_flow: fx.invalidation_flow,
    signing_kp: fx.signing_kp,
    property_mappings: fx.property_mappings,
    ...extra,
  });
  if (prov.status !== 201) throw new Error(`IdP provider ${prov.status} ${JSON.stringify(prov.json).slice(0, 300)}`);
  if (track) {
    s.extra = [...(s.extra ?? []), { akPk: prov.json.pk, akSlug: slug }];
    await save(s);
  }
  const app = await ak("POST", "/core/applications/", { name: slug, slug, provider: prov.json.pk });
  const fxApp = (await ak("GET", `/core/applications/?slug=${FIXTURE_SAML}`)).json.results?.[0];
  const binds = (await ak("GET", `/policies/bindings/?target=${fxApp.pk}`)).json.results ?? [];
  for (const b of binds) await ak("POST", "/policies/bindings/", { target: app.json.pk, group: b.group, order: b.order, enabled: true, timeout: 30 });
  console.log("IdP provider", slug, prov.status, "app", app.status, "bindings copied", binds.length);
  return prov.json.pk;
}

/** Register an IdP app with Supabase through the Management API, by metadata URL. */
async function registerSaml(s: State, slug: string, domain: string, extra: Record<string, unknown> = {}): Promise<Record<string, any>> {
  const reg = await mgmt(base(), "POST", `/projects/${s.ref}/config/auth/sso/providers`, {
    type: "saml",
    metadata_url: `${AK}/application/saml/${slug}/metadata/`,
    domains: [domain],
    attribute_mapping: ATTRIBUTE_MAPPING,
    ...extra,
  });
  const rj = (reg.json ?? {}) as Record<string, any>;
  console.log(
    "POST config/auth/sso/providers",
    slug,
    reg.status,
    reg.status < 300 ? JSON.stringify({ keys: Object.keys(rj), entity_id: rj.saml?.entity_id, metadata_xml: !!rj.saml?.metadata_xml, name_id_format: rj.saml?.name_id_format ?? null, dedicated_scope: rj.saml?.dedicated_scope ?? null }) : reg.text.slice(0, 300),
  );
  if (reg.status >= 300) throw new Error("register failed");
  return rj;
}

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
  s.akSamlProviderPk = await akProviderApp(s, SAML_SLUG, `${host}/auth/v1/sso/saml/acs`, entityId, {}, false);
  s.akSamlAppSlug = SAML_SLUG;
  await save(s);
  s.samlProviderId = (await registerSaml(s, SAML_SLUG, DOMAIN)).id;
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
  const body = what.startsWith("email=") ? { email: what.slice(6) } : what === "deactivate" ? { is_active: false } : what === "activate" ? { is_active: true } : { attributes: attrs };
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
  for (const e of [...(s.extra ?? [])].reverse()) {
    if (e.akSlug) console.log("IdP app delete", e.akSlug, (await ak("DELETE", `/core/applications/${e.akSlug}/`)).status);
    if (e.akPk) console.log("IdP provider delete", e.akPk, (await ak("DELETE", `/providers/saml/${e.akPk}/`)).status);
    if (e.certUuid) console.log("IdP cert delete", (await ak("DELETE", `/crypto/certificatekeypairs/${e.certUuid}/`)).status);
  }
  if (s.erinPk) console.log("IdP user erin delete", (await ak("DELETE", `/core/users/${s.erinPk}/`)).status);
  if (s.akOidcRedirectAdded) {
    const op = (await ak("GET", `/providers/oauth2/?search=${OIDC_SLUG}`)).json.results?.[0];
    const uris = op.redirect_uris.filter((u: { url: string }) => u.url !== s.akOidcRedirectAdded);
    console.log("IdP OIDC redirect remove", (await ak("PATCH", `/providers/oauth2/${op.pk}/`, { redirect_uris: uris })).status);
  }
}

const ALG: Record<string, string> = {
  "rsa-sha1": "http://www.w3.org/2000/09/xmldsig#rsa-sha1",
  "rsa-sha256": "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256",
  "rsa-sha384": "http://www.w3.org/2001/04/xmldsig-more#rsa-sha384",
  "rsa-sha512": "http://www.w3.org/2001/04/xmldsig-more#rsa-sha512",
  sha1: "http://www.w3.org/2000/09/xmldsig#sha1",
  sha256: "http://www.w3.org/2001/04/xmlenc#sha256",
  sha384: "http://www.w3.org/2001/04/xmldsig-more#sha384",
  sha512: "http://www.w3.org/2001/04/xmlenc#sha512",
};

/** SA8: set the hosted IdP provider's signing flags and algorithms (authentik enum values). */
async function variant(resp: string, assertion: string, sig = "rsa-sha256", digest = "sha256"): Promise<void> {
  const s = await load();
  const body = { sign_response: resp === "1", sign_assertion: assertion === "1", signature_algorithm: ALG[sig], digest_algorithm: ALG[digest] };
  if (!body.signature_algorithm || !body.digest_algorithm) throw new Error(`unknown algorithm ${sig} / ${digest}`);
  const r = await ak("PATCH", `/providers/saml/${s.akSamlProviderPk}/`, body);
  console.log("IdP variant", JSON.stringify({ sign_response: r.json.sign_response, sign_assertion: r.json.sign_assertion, sig, digest }), r.status);
}

/** SA4a: an IdP user in no group (outside the application's only binding). Password to a local-only file. */
async function erin(what: string): Promise<void> {
  const s = await load();
  const file = `${STATE.replace(/[^/]*$/, "")}erin-password.env`;
  if (what === "down") {
    if (s.erinPk) console.log("IdP user erin delete", (await ak("DELETE", `/core/users/${s.erinPk}/`)).status);
    s.erinPk = undefined;
    await save(s);
    return;
  }
  const u = await ak("POST", "/core/users/", { username: "pvlab-sso-erin", name: "pvlab-sso-erin", email: "erin@pvlab-sso.test", is_active: true, groups: [], attributes: { department: "sales" } });
  if (u.status !== 201) throw new Error(`erin ${u.status} ${JSON.stringify(u.json).slice(0, 200)}`);
  s.erinPk = u.json.pk;
  await save(s);
  const pw = crypto.randomUUID() + crypto.randomUUID();
  const sp = await ak("POST", `/core/users/${u.json.pk}/set_password/`, { password: pw });
  await Bun.write(file, `pvlab-sso-erin=${pw}\n`);
  await chmod(file, 0o600);
  console.log("IdP user erin", u.status, "groups 0, set_password", sp.status, "pwfile", file);
}

/** SG4 on hosted: verifying IdP provider (verification_kp = the hosted SP cert), registered as a second provider. */
async function verify(): Promise<void> {
  const s = await load();
  const host = `https://${s.ref}.supabase.co`;
  const xml = await (await fetch(`${host}/auth/v1/sso/saml/metadata`)).text();
  const der = xml.match(/<(?:\w+:)?X509Certificate[^>]*>([^<]+)</)?.[1]?.replace(/\s+/g, "") ?? "";
  const entityId = xml.match(/entityID="([^"]+)"/)?.[1] ?? "";
  const pem = `-----BEGIN CERTIFICATE-----\n${der.match(/.{1,64}/g)?.join("\n")}\n-----END CERTIFICATE-----\n`;
  const kp = await ak("POST", "/crypto/certificatekeypairs/", { name: "pvlab-sso-hosted-sp-cert", certificate_data: pem });
  if (kp.status !== 201) throw new Error(`cert ${kp.status} ${JSON.stringify(kp.json).slice(0, 200)}`);
  s.extra = [...(s.extra ?? []), { certUuid: kp.json.pk }];
  await save(s);
  console.log("IdP cert from hosted SP metadata", kp.status, "subject", kp.json.cert_subject ?? "", "expiry", kp.json.cert_expiry ?? "");
  const slug = "pvlab-sso-hosted-verify";
  await akProviderApp(s, slug, `${host}/auth/v1/sso/saml/acs`, entityId, { verification_kp: kp.json.pk });
  const rj = await registerSaml(s, slug, "pvlab-sso-verify.test");
  s.extra = [...(s.extra ?? []), { supaId: rj.id }];
  await save(s);
  console.log("SG4 provider id", rj.id);
}

const meta = (t: string) => ({
  entityID: t.match(/entityID="([^"]+)"/)?.[1] ?? "",
  acs: t.match(/AssertionConsumerService[^>]*Location="([^"]+)"/)?.[1] ?? "",
  cert: t.match(/X509Certificate[^>]*>([^<]+)</)?.[1] ?? "",
});

/**
 * SA1b: a provider with dedicated_scope true. The IdP provider is created with the
 * shared ACS first (the scoped URLs exist only once Supabase has the provider id),
 * then `scoped acs scoped|shared` points it at the scoped or the shared endpoints.
 */
async function scoped(what = "up", where = "scoped"): Promise<void> {
  const s = await load();
  const host = `https://${s.ref}.supabase.co`;
  const slug = "pvlab-sso-hosted-scoped";
  const shared = meta(await (await fetch(`${host}/auth/v1/sso/saml/metadata`)).text());
  if (what === "up") {
    await akProviderApp(s, slug, shared.acs || `${host}/auth/v1/sso/saml/acs`, shared.entityID, {});
    const rj = await registerSaml(s, slug, "pvlab-sso-scoped.test", { dedicated_scope: true });
    s.extra = [...(s.extra ?? []), { supaId: rj.id }];
    await save(s);
    const get = await mgmt(base(), "GET", `/projects/${s.ref}/config/auth/sso/providers/${rj.id}`);
    console.log("GET provider", get.status, "dedicated_scope", (get.json as any)?.saml?.dedicated_scope ?? null);
    for (const [label, id] of [["scoped", rj.id], ["shared-provider", s.samlProviderId]] as const) {
      const r = await fetch(`${host}/auth/v1/sso/${id}/saml/metadata`);
      const t = await r.text();
      const m = meta(t);
      console.log(`GET /auth/v1/sso/<${label}-id>/saml/metadata`, r.status, JSON.stringify(r.status < 300 ? { entityID: m.entityID.replace(String(id), `<${label}-id>`), acs: m.acs.replace(String(id), `<${label}-id>`), cert_same_as_shared: m.cert === shared.cert } : { body: t.slice(0, 160) }));
    }
    console.log("shared metadata", JSON.stringify({ entityID: shared.entityID, acs: shared.acs }));
    return;
  }
  const e = (s.extra ?? []).find((x) => x.akSlug === slug);
  const ids = (s.extra ?? []).filter((x) => x.supaId).map((x) => x.supaId);
  const sc = meta(await (await fetch(`${host}/auth/v1/sso/${ids[ids.length - 1]}/saml/metadata`)).text());
  const t = where === "scoped" ? sc : shared;
  const r = await ak("PATCH", `/providers/saml/${e?.akPk}/`, { acs_url: t.acs, audience: t.entityID });
  console.log("IdP scoped provider ->", where, r.status);
}

/** Exercise the SSO and SAML-assertion rate limits instead of reading config. */
async function ratelimit(nSso = 40, nAcs = 25): Promise<void> {
  const s = await load();
  const host = `https://${s.ref}.supabase.co`;
  const tally = async (label: string, n: number, f: () => Promise<Response>) => {
    const counts: Record<number, number> = {};
    let first429 = 0;
    let body = "";
    const t0 = Date.now();
    for (let i = 1; i <= n; i++) {
      const r = await f();
      counts[r.status] = (counts[r.status] ?? 0) + 1;
      const t = await r.text();
      if (r.status === 429 && !first429) {
        first429 = i;
        body = t.slice(0, 160);
      }
      if (i === 1) console.log(label, "first response", r.status, t.slice(0, 160));
    }
    console.log(label, JSON.stringify({ n, counts, first429, seconds: Math.round((Date.now() - t0) / 1000), body429: body }));
  };
  await tally("POST /auth/v1/sso", nSso, () =>
    fetch(`${host}/auth/v1/sso`, { method: "POST", headers: { apikey: s.pub, "content-type": "application/json" }, body: JSON.stringify({ domain: DOMAIN, skip_http_redirect: true }) }),
  );
  await tally("POST /auth/v1/sso/saml/acs (junk SAMLResponse)", nAcs, () =>
    fetch(`${host}/auth/v1/sso/saml/acs`, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "SAMLResponse=" + encodeURIComponent(Buffer.from("<x/>").toString("base64")) }),
  );
}

/** Auth log lines from the last <minutes> whose message contains <needle>, via the shared logsQuery helper. */
async function logs(minutes = 30, needle = "saml"): Promise<void> {
  const s = await load();
  const rig = await rigFor(s);
  const since = new Date(Date.now() - minutes * 60_000).toISOString().replace("T", " ").slice(0, 19);
  const q = `select timestamp, event_message from logs where source = 'auth_logs' and timestamp > toDateTime64('${since}', 6) and positionCaseInsensitive(event_message, '${needle.replace(/'/g, "")}') > 0 order by timestamp asc limit 200`;
  const r = await logsQuery(rig.ctx, q, Math.max(1, Math.ceil(minutes / 60)));
  console.log("logs", r.status, r.rows.length, r.error);
  for (const x of r.rows as { timestamp: string; event_message: string }[]) {
    let m: any;
    try {
      m = JSON.parse(x.event_message);
    } catch {
      m = { msg: x.event_message };
    }
    console.log(String(x.timestamp).slice(11, 19), m.status ?? "", m.path ?? "", m.level ?? "", m.error_code ?? "", String(m.msg ?? "").slice(0, 120), String(m.error ?? "").slice(0, 240));
  }
}

const [verb, a1, a2, a3, a4] = process.argv.slice(2);
const verbs: Record<string, () => Promise<void>> = {
  up,
  sigalg,
  facts,
  down,
  idp: () => idp(a1, a2),
  admin: () => admin(a1, a2, a3),
  cap: () => cap(Number(a1 ?? 6)),
  variant: () => variant(a1, a2, a3, a4),
  erin: () => erin(a1 ?? "up"),
  verify,
  scoped: () => scoped(a1, a2),
  ratelimit: () => ratelimit(Number(a1 ?? 40), Number(a2 ?? 25)),
  logs: () => logs(Number(a1 ?? 30), a2),
};
if (!verbs[verb]) {
  console.error("usage: hosted.ts up|sigalg|facts|idp|admin|cap|variant|erin|verify|scoped|ratelimit|logs|down");
  process.exit(2);
}
await verbs[verb]();
