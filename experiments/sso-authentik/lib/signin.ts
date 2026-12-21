/**
 * Sign one authentik test user into a Supabase stack and read it back with
 * GET /auth/v1/user. Prints statuses, the user's provider, custom claims and
 * the JWT `amr`; never prints tokens, cookies, passwords or SAML responses.
 *
 *   bun lib/signin.ts saml <username> <base> [--domain D]
 *   bun lib/signin.ts oidc <username> <base> [--provider custom:ak]
 *   add --forge <department> to have the user PUT its own custom_claims.department (SC3/SA5)
 *   add --rest <path> (repeatable) to read PostgREST with the session, and again after a refresh
 *   add --hook '<shell cmd>' to run a command between sign-in and refresh (SA7)
 *   bun lib/signin.ts saml-idp <username> <base> [--app <authentik app slug>]   IdP-initiated (SA4); needs AUTHENTIK_URL
 *   add --probe METHOD:URL (repeatable) to call another API with the session (SB: platform profile, orgs)
 *   saml: --provider-id <uuid> instead of --domain; --tamper-signature flips one Signature character (SG4)
 *
 * env: PUB (publishable key of the stack), PWFILE (lines `<username>=<password>`,
 * a local-only file). <base> is the stack's public URL, e.g. http://localhost:8000.
 */
import { Browser, idpLogin, samlSignIn, tokensFrom } from "./authentik.js";

const [mode, user, base, ...rest] = process.argv.slice(2);
const flag = (name: string, dflt: string) => {
  const i = rest.indexOf(`--${name}`);
  return i >= 0 ? rest[i + 1] : dflt;
};
if (!["saml", "saml-idp", "oidc"].includes(mode) || !user || !base) {
  console.error("usage: signin.ts saml|oidc <username> <base> [--domain D | --provider P]");
  process.exit(2);
}
const pub = process.env.PUB ?? "";
const pwfile = process.env.PWFILE ?? "";
if (!pub || !pwfile) {
  console.error("PUB and PWFILE must be set");
  process.exit(2);
}
const line = (await Bun.file(pwfile).text()).split("\n").find((l) => l.startsWith(`${user}=`));
if (!line) {
  console.error(`no password for ${user} in PWFILE`);
  process.exit(2);
}
const creds = { username: user, password: line.slice(user.length + 1) };
const b = new Browser();
let access: string | undefined;
let refresh: string | undefined;
let ok = false;

try {
  if (mode === "saml-idp") {
    // SA4: IdP-initiated. Start at authentik's init URL; no AuthnRequest, no RelayState from the SP.
    const ak = (process.env.AUTHENTIK_URL ?? "").replace(/\/$/, "");
    const start = `${ak}/application/saml/${flag("app", "pvlab-sso-hosted-saml")}/sso/binding/init/`;
    const { landing, acs } = await samlSignIn(b, start, creds);
    console.log("landing", landing.kind, landing.kind === "error" ? landing.detail : "", landing.kind === "saml-form" ? `relayState ${landing.relayState ? "present" : "empty"}` : "");
    if (acs) {
      const loc = acs.headers.get("location") ?? "";
      const t = tokensFrom(loc || `${base}/`);
      console.log("acs", acs.status, "redirect to", loc ? new URL(loc).origin + new URL(loc).pathname : "(none)", "session", !!t.access, t.error ?? "", t.errorDescription ?? "", loc ? "" : (await acs.text()).slice(0, 200));
      access = t.access;
      refresh = t.refresh;
    }
  } else if (mode === "saml") {
    const sso = await fetch(`${base}/auth/v1/sso`, {
      method: "POST",
      headers: { apikey: pub, "content-type": "application/json" },
      body: JSON.stringify({
        ...(rest.includes("--provider-id") ? { provider_id: flag("provider-id", "") } : { domain: flag("domain", "pvlab-sso.test") }),
        skip_http_redirect: true,
      }),
    });
    let url = String(((await sso.json()) as { url?: string }).url ?? "");
    // SG4: flip one character of the HTTP-Redirect Signature before the IdP sees it.
    if (url && rest.includes("--tamper-signature")) {
      const t = new URL(url);
      const s = t.searchParams.get("Signature") ?? "";
      t.searchParams.set("Signature", s.slice(0, 10) + (s[10] === "A" ? "B" : "A") + s.slice(11));
      url = t.toString();
    }
    console.log("sso", sso.status, url ? new URL(url).pathname : "(no url)");
    const { landing, acs } = await samlSignIn(b, url, creds);
    console.log("landing", landing.kind, landing.kind === "error" ? landing.detail : "");
    if (acs) {
      const t = tokensFrom(acs.headers.get("location") ?? `${base}/`);
      console.log("acs", acs.status, "session", !!t.access, t.error ?? "", t.errorDescription ?? "");
      access = t.access;
      refresh = t.refresh;
    }
  } else {
    const a = await b.fetch(`${base}/auth/v1/authorize?provider=${encodeURIComponent(flag("provider", "custom:ak"))}`);
    const start = a.headers.get("location") ?? "";
    console.log("authorize", a.status, start ? new URL(start).pathname : "(no redirect)");
    const landing = await idpLogin(b, start, creds);
    console.log("landing", landing.kind, landing.kind === "error" ? landing.detail : "");
    if (landing.kind === "redirect") {
      const cb = await b.fetch(landing.location);
      const t = tokensFrom(cb.headers.get("location") ?? `${base}/`);
      console.log("callback", cb.status, "session", !!t.access, t.error ?? "", t.errorDescription ?? "");
      access = t.access;
      refresh = t.refresh;
    }
  }
  if (access) {
    const u = await fetch(`${base}/auth/v1/user`, { headers: { apikey: pub, authorization: `Bearer ${access}` } });
    const j = (await u.json()) as Record<string, any>;
    ok = u.status === 200;
    console.log(
      "GET /auth/v1/user",
      u.status,
      JSON.stringify({
        email: j.email,
        provider: j.app_metadata?.provider,
        custom_claims: j.user_metadata?.custom_claims,
        identities: (j.identities ?? []).map((i: { provider: string }) => i.provider),
      }),
    );
    console.log("amr", JSON.stringify(JSON.parse(Buffer.from(access.split(".")[1], "base64url").toString()).amr));
    // SB (org dashboard SSO): call other APIs with this session, e.g. --probe GET:https://api.supabase.com/platform/profile.
    // Prints status and the first 240 characters of the body; the token itself is never printed.
    for (const spec of rest.flatMap((a, i) => (a === "--probe" ? [rest[i + 1]] : []))) {
      const [method, ...u] = spec.split(":");
      const r = await fetch(u.join(":"), { method, headers: { authorization: `Bearer ${access}`, "content-type": "application/json" }, ...(method === "GET" ? {} : { body: "{}" }) });
      console.log("probe", method, new URL(u.join(":")).pathname, r.status, (await r.text()).replace(/\s+/g, " ").slice(0, 240));
    }
    // SC3/SA3: REST reads with this session; prints the departments of the rows returned.
    const restPaths = rest.flatMap((a, i) => (a === "--rest" ? [rest[i + 1]] : []));
    const readRest = async (token: string, label: string) => {
      for (const p of restPaths) {
        const r = await fetch(`${base}/rest/v1/${p}`, { headers: { apikey: pub, authorization: `Bearer ${token}` } });
        const rows = (await r.json()) as { department?: string }[] | Record<string, unknown>;
        console.log(`REST ${label} ${p.split("?")[0]}`, r.status, Array.isArray(rows) ? JSON.stringify(rows.map((x) => x.department)) : JSON.stringify(rows).slice(0, 160));
      }
    };
    await readRest(access, "sign-in");
    // SA5/SC3 forgeability: the signed-in user rewrites its own custom_claims.
    const forge = rest.includes("--forge") ? flag("forge", "") : "";
    if (forge) {
      const put = await fetch(`${base}/auth/v1/user`, {
        method: "PUT",
        headers: { apikey: pub, authorization: `Bearer ${access}`, "content-type": "application/json" },
        body: JSON.stringify({ data: { custom_claims: { department: forge } } }),
      });
      const pj = (await put.json()) as Record<string, any>;
      console.log("PUT /auth/v1/user custom_claims", put.status, JSON.stringify(pj.user_metadata?.custom_claims));
    }
    // SA7: a command between sign-in and refresh (e.g. change the user's department at the IdP).
    const hook = rest.includes("--hook") ? flag("hook", "") : "";
    if (hook) {
      const h = Bun.spawnSync(["sh", "-c", hook], { stdout: "pipe", stderr: "pipe" });
      console.log("hook exit", h.exitCode);
      // The access token issued at sign-in, used again after the hook (SA7b: does it outlive a ban?).
      await readRest(access, "old-token-after-hook");
    }
    if ((forge || hook) && refresh) {
      const r = await fetch(`${base}/auth/v1/token?grant_type=refresh_token`, {
        method: "POST",
        headers: { apikey: pub, "content-type": "application/json" },
        body: JSON.stringify({ refresh_token: refresh }),
      });
      const rj = (await r.json()) as { access_token?: string };
      const claims = rj.access_token ? JSON.parse(Buffer.from(rj.access_token.split(".")[1], "base64url").toString()) : {};
      console.log("refreshed JWT user_metadata.custom_claims", r.status, JSON.stringify(claims.user_metadata?.custom_claims));
      if (rj.access_token) await readRest(rj.access_token, "after-refresh");
    }
  }
} catch (e) {
  console.log("ERR", (e as Error).message);
}
for (const s of b.steps) console.log(" ", s.method, s.status, s.url, s.note ?? "");
process.exit(ok ? 0 : 1);
