/**
 * Sign one authentik test user into a Supabase stack and read it back with
 * GET /auth/v1/user. Prints statuses, the user's provider, custom claims and
 * the JWT `amr`; never prints tokens, cookies, passwords or SAML responses.
 *
 *   bun lib/signin.ts saml <username> <base> [--domain D]
 *   bun lib/signin.ts oidc <username> <base> [--provider custom:ak]
 *   add --forge <department> to have the user PUT its own custom_claims.department (SC3/SA5)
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
if (!["saml", "oidc"].includes(mode) || !user || !base) {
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
  if (mode === "saml") {
    const sso = await fetch(`${base}/auth/v1/sso`, {
      method: "POST",
      headers: { apikey: pub, "content-type": "application/json" },
      body: JSON.stringify({ domain: flag("domain", "pvlab-sso.test"), skip_http_redirect: true }),
    });
    const url = String(((await sso.json()) as { url?: string }).url ?? "");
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
      if (refresh) {
        const r = await fetch(`${base}/auth/v1/token?grant_type=refresh_token`, {
          method: "POST",
          headers: { apikey: pub, "content-type": "application/json" },
          body: JSON.stringify({ refresh_token: refresh }),
        });
        const rj = (await r.json()) as { access_token?: string };
        const claims = rj.access_token ? JSON.parse(Buffer.from(rj.access_token.split(".")[1], "base64url").toString()) : {};
        console.log("refreshed JWT user_metadata.custom_claims", r.status, JSON.stringify(claims.user_metadata?.custom_claims));
      }
    }
  }
} catch (e) {
  console.log("ERR", (e as Error).message);
}
for (const s of b.steps) console.log(" ", s.method, s.status, s.url, s.note ?? "");
process.exit(ok ? 0 : 1);
