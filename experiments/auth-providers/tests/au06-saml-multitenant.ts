/**
 * AU06 - Several SAML providers in one project: per-provider domain gate,
 * trigger visibility, hook input.
 *
 * Question (2026-12-28): a project registers one SAML provider per tenant
 * (`domains` = that tenant's domain). Can a Before User Created hook refuse an email outside the provider's domains, does the hook input name
 * the provider, and can an AFTER INSERT trigger on auth.users read the new
 * auth.identities row?
 *
 * Prior art, cited not re-run: AU04 (2026-10-10, out-of-domain email signs in,
 * one provider); sso-authentik Run 7 (2026-12-21, hosted: email change at the
 * IdP updates identity_data but not auth.users.email; one email through N
 * providers gives N users); hook rejection of email signups (2026-09-03,
 * data-surface-lockdown); hook runs only on the create-account decision
 * (self-hosted, auth-end-to-end).
 *
 *   AU06a  setup: Team-org project, providers A and B (different IdP keys and
 *          domains), log table, AFTER INSERT trigger and deferred constraint
 *          trigger on auth.users, hook function (not yet enabled)
 *   AU06b  hook off: in-domain and out-of-domain first sign-ins through A;
 *          what each trigger saw
 *   AU06c  hook on: out-of-domain new user through A (expect refusal),
 *          in-domain new user through A, the AU06b out-of-domain user again
 *          (existing user: does the hook run?), same email through its own
 *          provider B, hook input provider
 *
 * The IdP is the test (lib/saml-idp.mjs), so it can assert any email; it
 * stands for a misconfigured or hostile tenant IdP.
 *
 * DESTRUCTIVE: au-* project in the Team org (deleted in `finally`). Requires
 * docker (oven/bun) and openssl.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { inflateRawSync } from "node:zlib";
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types.js";
import { mgmt } from "../../../harness/src/mgmt.js";
import { authFetch, cell, destroyProject, jwtPayload, patchAuthConfig, provisionProject, SITE_URL, type Rig } from "../lib/rig.js";

const IMAGE = "oven/bun:1";
const IDP_SCRIPT = resolve(import.meta.dir, "../lib/saml-idp.mjs");
const TENANTS = {
  A: { domain: "a-corp.pvlab.test", entity: "https://a-corp.pvlab.test/idp" },
  B: { domain: "b-corp.pvlab.test", entity: "https://b-corp.pvlab.test/idp" },
} as const;
const HOOK_URI = "pg-functions://postgres/public/au06_before_user_created";

const SETUP_SQL = `
create table public.au06_log (
  id bigserial primary key,
  at text not null,
  user_id uuid,
  email text,
  provider text,
  identities_visible int,
  detail jsonb,
  ts timestamptz default clock_timestamp()
);
revoke all on public.au06_log from anon, authenticated;

create function public.au06_after_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.au06_log(at, user_id, email, provider, identities_visible, detail)
  values ('after_insert', new.id, new.email, new.raw_app_meta_data->>'provider',
          (select count(*) from auth.identities i where i.user_id = new.id),
          jsonb_build_object('confirmed', new.email_confirmed_at is not null, 'is_sso_user', new.is_sso_user));
  return new;
end $$;
create trigger au06_after_insert after insert on auth.users
  for each row execute function public.au06_after_insert();

create function public.au06_deferred() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.au06_log(at, user_id, email, provider, identities_visible, detail)
  values ('deferred', new.id, new.email, new.raw_app_meta_data->>'provider',
          (select count(*) from auth.identities i where i.user_id = new.id),
          (select jsonb_agg(i.provider) from auth.identities i where i.user_id = new.id));
  return new;
end $$;
create constraint trigger au06_deferred after insert on auth.users
  deferrable initially deferred
  for each row execute function public.au06_deferred();

create function public.au06_before_user_created(event jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  prov text := event->'user'->'app_metadata'->>'provider';
  em text := lower(event->'user'->>'email');
  allowed boolean;
begin
  insert into public.au06_log(at, email, provider, detail)
  values ('hook', em, prov, jsonb_build_object(
    'user_keys', (select jsonb_agg(k) from jsonb_object_keys(event->'user') k),
    'app_metadata', event->'user'->'app_metadata'));
  if prov like 'sso:%' then
    select exists (
      select 1 from auth.sso_domains d
      where d.sso_provider_id = substring(prov from 5)::uuid
        and lower(d.domain) = split_part(em, '@', 2)
    ) into allowed;
    if not allowed then
      return jsonb_build_object('error', jsonb_build_object(
        'http_code', 403, 'message', 'AU06: email domain is not registered for this SSO provider'));
    end if;
  end if;
  return '{}'::jsonb;
end $$;
grant execute on function public.au06_before_user_created(jsonb) to supabase_auth_admin;
revoke execute on function public.au06_before_user_created(jsonb) from authenticated, anon, public;
`;

async function run(cmd: string[], timeoutMs = 240_000): Promise<{ code: number; out: string }> {
  const p = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe" });
  const timer = setTimeout(() => p.kill(), timeoutMs);
  const [o, e] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  const code = await p.exited;
  clearTimeout(timer);
  return { code, out: o + e };
}

interface Landing {
  status: number;
  userId?: string;
  provider?: string;
  email?: string;
  error?: string;
  errorCode?: string;
  errorDescription?: string;
  body?: string;
}

async function postAcs(acs: string, samlResponse: string, relayState: string): Promise<Landing> {
  const res = await fetch(acs, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ SAMLResponse: samlResponse, ...(relayState ? { RelayState: relayState } : {}) }).toString(),
    redirect: "manual",
    signal: AbortSignal.timeout(30_000),
  });
  const loc = res.headers.get("location");
  if (!loc) return { status: res.status, body: (await res.text()).replace(/\s+/g, " ").slice(0, 400) };
  const l = new URL(loc);
  const frag = new URLSearchParams(l.hash.replace(/^#/, ""));
  const pick = (k: string) => frag.get(k) ?? l.searchParams.get(k) ?? undefined;
  const access = pick("access_token");
  if (access) {
    const p = jwtPayload(access);
    return { status: res.status, userId: String(p.sub ?? ""), email: String(p.email ?? ""), provider: (p.app_metadata as { provider?: string } | undefined)?.provider };
  }
  return { status: res.status, error: pick("error"), errorCode: pick("error_code"), errorDescription: pick("error_description") };
}

const verdict = (l: Landing) => {
  if (l.userId) return `session (${l.provider}, ${l.email})`;
  const d = l.errorDescription ?? l.error ?? l.body ?? "";
  return `${l.status} ${l.errorCode ?? ""} ${d.slice(0, 160)}`.trim();
};

const mod: TestModule = {
  id: "AU06",
  title: "SAML multi-provider: domain gate in a Before User Created hook, trigger visibility",
  where: "local",
  requires: ["pat", "org"],
  destructive: true,
  async run(ctx: Ctx): Promise<TestResult[]> {
    const results: TestResult[] = [];
    const team = ctx.orgs.team ?? "";
    if (!team) return [{ id: "AU06", title: this.title, status: "skip", detail: "PVLAB_ORG_TEAM not set" }];
    if ((await run(["docker", "image", "inspect", IMAGE])).code !== 0) {
      return [{ id: "AU06", title: this.title, status: "skip", detail: `docker image ${IMAGE} not present` }];
    }
    let rig: Rig | undefined;
    let dir = "";
    try {
      dir = await mkdtemp(join(tmpdir(), "au06-saml-"));
      const keys: Record<string, { key: string; cert: string; b64: string }> = {};
      for (const t of ["A", "B"]) {
        const g = await run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, `${t}.key`), "-out", join(dir, `${t}.crt`), "-subj", `/CN=pvlab-idp-${t}`, "-days", "2"]);
        if (g.code !== 0) throw new Error(`openssl failed: ${g.out.slice(-200)}`);
        const cert = await Bun.file(join(dir, `${t}.crt`)).text();
        keys[t] = { key: await Bun.file(join(dir, `${t}.key`)).text(), cert, b64: cert.replace(/-----[A-Z ]+-----|\s/g, "") };
      }
      await Bun.write(join(dir, "saml-idp.mjs"), await Bun.file(IDP_SCRIPT).text());
      await writeFile(join(dir, "package.json"), JSON.stringify({ name: "w", private: true, type: "module" }));
      const inst = await run(["docker", "run", "--rm", "-v", `${dir}:/w`, "-w", "/w", IMAGE, "bun", "add", "xml-crypto"]);
      if (inst.code !== 0) throw new Error(`bun add xml-crypto failed: ${inst.out.slice(-300)}`);

      rig = await provisionProject(ctx, team, "au06", { pro: true });
      const r = rig;
      const sql = async (query: string) => mgmt(r.ctx, "POST", `/projects/${r.ref}/database/query`, { query });

      // ---- AU06a: setup ----
      const en = await patchAuthConfig(r, { saml_enabled: true, site_url: SITE_URL }, (s) => s.saml_enabled === true, 60_000);
      const providerIds: Record<string, string> = {};
      const createStatus: string[] = [];
      for (const t of ["A", "B"] as const) {
        const md =
          `<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" entityID="${TENANTS[t].entity}"><md:IDPSSODescriptor WantAuthnRequestsSigned="false" protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">` +
          `<md:KeyDescriptor use="signing"><ds:KeyInfo xmlns:ds="http://www.w3.org/2000/09/xmldsig#"><ds:X509Data><ds:X509Certificate>${keys[t]!.b64}</ds:X509Certificate></ds:X509Data></ds:KeyInfo></md:KeyDescriptor>` +
          `<md:NameIDFormat>urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress</md:NameIDFormat>` +
          `<md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="https://${TENANTS[t].domain}/sso"/></md:IDPSSODescriptor></md:EntityDescriptor>`;
        const c = await mgmt(r.ctx, "POST", `/projects/${r.ref}/config/auth/sso/providers`, {
          type: "saml",
          metadata_xml: md,
          domains: [TENANTS[t].domain],
          attribute_mapping: { keys: { email: { name: "email" }, sub: { name: "sub" } } },
        });
        providerIds[t] = String((c.json as { id?: string } | undefined)?.id ?? "");
        createStatus.push(`${t} ${c.status}${c.status === 201 ? "" : " " + c.text.slice(0, 200)}`);
      }
      const setup = await sql(SETUP_SQL);
      const spXml = await (await fetch(`https://${r.ctx.apiHost}/auth/v1/sso/saml/metadata`, { headers: { apikey: r.keys.publishable! } })).text();
      const spEntity = spXml.match(/entityID="([^"]+)"/)?.[1] ?? "";
      const acs = spXml.match(/AssertionConsumerService[^>]*Location="([^"]+)"/)?.[1] ?? `https://${r.ctx.apiHost}/auth/v1/sso/saml/acs`;
      const okSetup = Boolean(providerIds.A && providerIds.B && setup.status < 300 && spEntity);
      results.push({
        id: "AU06a",
        title: "AU06a: two SAML providers, log table, triggers on auth.users, hook function",
        status: okSetup ? "pass" : "fail",
        detail: `saml_enabled ${en.status} settled=${en.settled}; providers ${createStatus.join(", ")}; setup SQL ${setup.status}${setup.status < 300 ? "" : " " + setup.text.slice(0, 300)}`,
        measurements: { provider_a: providerIds.A ?? "", provider_b: providerIds.B ?? "", setup_sql_status: setup.status },
      });
      if (!okSetup) throw new Error("cannot continue: setup failed");

      const attempt = async (t: "A" | "B", email: string): Promise<Landing> => {
        const sso = await authFetch(r, "POST", "/sso", { key: r.keys.publishable, body: { provider_id: providerIds[t], redirect_to: SITE_URL, skip_http_redirect: true } });
        const url = String(sso.json?.url ?? "");
        if (!url) return { status: sso.status, body: sso.text.slice(0, 300) };
        const u = new URL(url);
        const relay = u.searchParams.get("RelayState") ?? "";
        const reqXml = inflateRawSync(Buffer.from(u.searchParams.get("SAMLRequest") ?? "", "base64")).toString("utf8");
        const inResponseTo = reqXml.match(/\sID="([^"]+)"/)?.[1] ?? "";
        const k = keys[t]!;
        const spec = Buffer.from(JSON.stringify({ keyPem: k.key, certPem: k.cert, otherKeyPem: k.key, issuer: TENANTS[t].entity, audience: spEntity, acs, inResponseTo, email, sub: `sub-${email}`, variant: "ok" })).toString("base64");
        const g = await run(["docker", "run", "--rm", "-e", `SPEC_B64=${spec}`, "-v", `${dir}:/w`, "-w", "/w", IMAGE, "bun", "saml-idp.mjs"]);
        const line = g.out.split("\n").find((l) => l.startsWith("RESULT:"));
        if (!line) throw new Error(`idp script: ${g.out.slice(-300)}`);
        return postAcs(acs, line.slice(7), relay);
      };
      const logFor = async (email: string) => {
        const q = await sql(`select at, provider, identities_visible, detail from public.au06_log where email = '${email}' order by id`);
        return (q.json as Array<Record<string, unknown>> | undefined) ?? [];
      };
      const fmtLog = (rows: Array<Record<string, unknown>>) =>
        rows.map((x) => `${x.at}:prov=${x.provider ?? "-"},ident=${x.identities_visible ?? "-"},${JSON.stringify(x.detail ?? {})}`).join(" ; ");

      // ---- AU06b: hook off ----
      const inA = `alice@${TENANTS.A.domain}`;
      const outA = `mallory@${TENANTS.B.domain}`;
      const b1 = await attempt("A", inA);
      const b2 = await attempt("A", outA);
      const lb1 = await logFor(inA);
      const lb2 = await logFor(outA);
      const after = lb1.find((x) => x.at === "after_insert");
      const deferred = lb1.find((x) => x.at === "deferred");
      results.push({
        id: "AU06b",
        title: "AU06b: hook off - first sign-ins through provider A; what the triggers saw",
        status: "info",
        detail: `in-domain ${inA}: ${verdict(b1)} | out-of-domain ${outA} via A: ${verdict(b2)} | log ${inA}: ${fmtLog(lb1)} | log ${outA}: ${fmtLog(lb2)}`,
        measurements: {
          in_domain_signed_in: String(Boolean(b1.userId)),
          out_of_domain_signed_in: String(Boolean(b2.userId)),
          out_of_domain_session_email: cell(b2.email),
          after_insert_identities_visible: Number(after?.identities_visible ?? -1),
          after_insert_provider: cell(after?.provider),
          after_insert_detail: cell(JSON.stringify(after?.detail ?? null)),
          deferred_identities_visible: Number(deferred?.identities_visible ?? -1),
          deferred_detail: cell(JSON.stringify(deferred?.detail ?? null)),
        },
      });

      // ---- AU06c: hook on ----
      const hk = await patchAuthConfig(r, { hook_before_user_created_enabled: true, hook_before_user_created_uri: HOOK_URI });
      await Bun.sleep(20_000); // config reload; /settings does not report hooks
      const evil = `eve@${TENANTS.B.domain}`;
      const good = `bob@${TENANTS.A.domain}`;
      const c1 = await attempt("A", evil);
      const c2 = await attempt("A", good);
      const c3 = await attempt("A", outA); // existing out-of-domain user from AU06b
      const c4 = await attempt("B", evil); // same email through its own provider
      const lc1 = await logFor(evil);
      const lc2 = await logFor(good);
      const lc3 = await logFor(outA);
      const hookRow = lc2.find((x) => x.at === "hook");
      const usersEve = await sql(`select count(*)::int as n from auth.users where email = '${evil}'`);
      results.push({
        id: "AU06c",
        title: "AU06c: hook on - out-of-domain refused? in-domain allowed? existing user? hook input",
        status: "info",
        detail: `hook PATCH ${hk.status}${hk.status < 300 ? "" : " " + hk.text} | ${evil} via A: ${verdict(c1)} | ${good} via A: ${verdict(c2)} | existing ${outA} via A: ${verdict(c3)} | ${evil} via B: ${verdict(c4)} | log ${evil}: ${fmtLog(lc1)} | log ${good}: ${fmtLog(lc2)} | log ${outA} (all): ${fmtLog(lc3)}`,
        measurements: {
          hook_patch_status: hk.status,
          out_of_domain_new_user_signed_in: String(Boolean(c1.userId)),
          out_of_domain_new_user_outcome: cell(verdict(c1)),
          in_domain_new_user_signed_in: String(Boolean(c2.userId)),
          existing_out_of_domain_user_signed_in: String(Boolean(c3.userId)),
          existing_user_hook_rows: lc3.filter((x) => x.at === "hook").length,
          same_email_own_provider_signed_in: String(Boolean(c4.userId)),
          eve_users_after: Number((usersEve.json as Array<{ n?: number }> | undefined)?.[0]?.n ?? -1),
          hook_input_provider: cell(hookRow?.provider),
          hook_input_detail: cell(JSON.stringify(hookRow?.detail ?? null)),
        },
      });
    } catch (e) {
      results.push({ id: "AU06-error", title: "AU06-error", status: "fail", detail: String((e as Error)?.stack ?? e).slice(0, 600) });
    } finally {
      const cleanup: string[] = [];
      if (rig) cleanup.push(`project delete HTTP ${await destroyProject(ctx, rig.ref)}`);
      if (dir) {
        await run(["docker", "run", "--rm", "-v", `${dir}:/w`, IMAGE, "sh", "-c", "rm -rf /w/* /w/.[!.]*"]).catch(() => undefined);
        await rm(dir, { recursive: true, force: true }).catch(() => undefined);
        cleanup.push("scratch dir removed");
      }
      results.push({ id: "AU06z", title: "AU06z: cleanup", status: cleanup.some((c) => /HTTP [45]/.test(c)) ? "fail" : "info", detail: cleanup.join("; ") });
    }
    return results;
  },
};
export default mod;
