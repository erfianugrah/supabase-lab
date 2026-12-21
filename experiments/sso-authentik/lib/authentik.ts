/**
 * G2 login driver: sign a user in at an authentik IdP without a browser.
 *
 * A cookie jar follows the IdP redirects by hand. When authentik sends the
 * browser to a flow UI (`/if/flow/<slug>/`), the same flow is driven through
 * the flow executor API (`/api/v3/flows/executor/<slug>/`), one challenge at a
 * time, until it returns a redirect. The driver then follows that redirect
 * back to the provider, which for SAML answers with an HTML form that
 * auto-posts `SAMLResponse` (and `RelayState`) to the SP, and for OIDC
 * redirects to the client's callback with `code`.
 *
 * Challenge components handled: identification, password, consent (accepted),
 * autosubmit, redirect. Anything else stops with the component name, so a new
 * stage shows up as a named failure instead of a hang.
 *
 * Secrets: the password is only sent in the executor POST body. Nothing here
 * logs bodies, cookies or the SAML response.
 */

export class CookieJar {
  private jar = new Map<string, Map<string, string>>();

  header(url: URL): string {
    const m = this.jar.get(url.host);
    return m ? [...m].map(([k, v]) => `${k}=${v}`).join("; ") : "";
  }

  store(url: URL, res: Response): void {
    const set = res.headers.getSetCookie?.() ?? [];
    if (!set.length) return;
    const m = this.jar.get(url.host) ?? new Map<string, string>();
    for (const c of set) {
      const [pair] = c.split(";");
      const i = pair.indexOf("=");
      if (i > 0) m.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
    }
    this.jar.set(url.host, m);
  }
}

export interface Step {
  method: string;
  url: string;
  status: number;
  note?: string;
}

export class Browser {
  readonly jar = new CookieJar();
  readonly steps: Step[] = [];

  async fetch(url: string, init: RequestInit = {}): Promise<Response> {
    const u = new URL(url);
    const headers = new Headers(init.headers);
    const c = this.jar.header(u);
    if (c) headers.set("cookie", c);
    const res = await fetch(u, { ...init, headers, redirect: "manual", signal: AbortSignal.timeout(30_000) });
    this.jar.store(u, res);
    this.steps.push({ method: init.method ?? "GET", url: redact(u), status: res.status });
    return res;
  }
}

/** Path only, query values dropped: steps can go in a RUNLOG. */
export function redact(u: URL): string {
  const keys = [...u.searchParams.keys()];
  return `${u.origin}${u.pathname}${keys.length ? `?${keys.join("&")}` : ""}`;
}

export interface Credentials {
  username: string;
  password: string;
}

export type Landing =
  | { kind: "saml-form"; action: string; samlResponse: string; relayState: string }
  | { kind: "redirect"; location: string }
  | { kind: "error"; status: number; detail: string };

const FLOW_UI = /^\/if\/flow\/([^/]+)\/?$/;

/** Thrown out of runFlow when authentik ends the flow with the SAML form itself. */
export class AutosubmitLanding extends Error {
  constructor(
    readonly action: string,
    readonly attrs: Record<string, string>,
  ) {
    super("autosubmit");
  }
}

/**
 * Follow `start` (the IdP URL the SP redirected to) until the IdP hands back a
 * SAML form or a redirect off the IdP host. Flow UIs on the way are completed
 * through the executor API with `creds`.
 */
export async function idpLogin(b: Browser, start: string, creds: Credentials, maxHops = 20): Promise<Landing> {
  const idpHost = new URL(start).host;
  let url = start;
  for (let hop = 0; hop < maxHops; hop++) {
    const u = new URL(url);
    if (u.host !== idpHost) return { kind: "redirect", location: url };
    const flow = u.pathname.match(FLOW_UI);
    if (flow) {
      try {
        url = await runFlow(b, u.origin, flow[1], u.search, creds);
      } catch (e) {
        if (!(e instanceof AutosubmitLanding)) throw e;
        return { kind: "saml-form", action: e.action, samlResponse: e.attrs.SAMLResponse, relayState: e.attrs.RelayState ?? "" };
      }
      continue;
    }
    const res = await b.fetch(url);
    const loc = res.headers.get("location");
    if (loc && res.status >= 300 && res.status < 400) {
      url = new URL(loc, url).toString();
      continue;
    }
    const html = await res.text();
    const form = parseSamlForm(html);
    if (form) return { kind: "saml-form", ...form };
    return { kind: "error", status: res.status, detail: html.replace(/\s+/g, " ").slice(0, 300) };
  }
  return { kind: "error", status: 0, detail: `more than ${maxHops} hops` };
}

/** Drive one flow through the executor API; returns the URL it redirects to. */
async function runFlow(b: Browser, origin: string, slug: string, search: string, creds: Credentials): Promise<string> {
  // The flow UI hands its own query string to the executor as `query`.
  const exec = `${origin}/api/v3/flows/executor/${slug}/?query=${encodeURIComponent(search.replace(/^\?/, ""))}`;
  const json = async (res: Response) => {
    const t = await res.text();
    try {
      return JSON.parse(t) as Record<string, unknown>;
    } catch {
      throw new Error(`executor ${slug}: HTTP ${res.status}, not JSON: ${t.replace(/\s+/g, " ").slice(0, 120)}`);
    }
  };
  // The executor answers a POST with a 302 back to itself; the next challenge
  // is the GET it points to.
  const post = async (body: Record<string, unknown>) => {
    const res = await b.fetch(exec, { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(body) });
    const loc = res.headers.get("location");
    if (loc && res.status >= 300 && res.status < 400) return get(new URL(loc, exec).toString());
    return json(res);
  };
  // A finished flow answers the executor GET with a 302 to its `next` target
  // instead of an xak-flow-redirect challenge.
  async function get(u: string): Promise<Record<string, unknown>> {
    const res = await b.fetch(u, { headers: { accept: "application/json" } });
    const loc = res.headers.get("location");
    if (loc && res.status >= 300 && res.status < 400) {
      const to = new URL(loc, u);
      if (to.pathname.startsWith(`/api/v3/flows/executor/${slug}/`)) return get(to.toString());
      return { component: "xak-flow-redirect", to: to.toString() };
    }
    return json(res);
  }

  let ch = await get(exec);
  for (let i = 0; i < 10; i++) {
    const comp = String(ch.component ?? "");
    b.steps[b.steps.length - 1].note = comp;
    const errs = ch.response_errors as Record<string, { string?: string }[]> | undefined;
    if (errs && Object.keys(errs).length) {
      throw new Error(`flow ${slug} ${comp}: ${Object.entries(errs).map(([k, v]) => `${k}: ${v.map((e) => e.string).join(",")}`).join("; ")}`);
    }
    switch (comp) {
      case "xak-flow-redirect":
        return new URL(String(ch.to), origin).toString();
      case "ak-stage-identification":
        // The identification stage takes the password too when the password
        // stage is merged into it (password_fields true).
        ch = await post({ component: comp, uid_field: creds.username, ...(ch.password_fields ? { password: creds.password } : {}) });
        break;
      case "ak-stage-password":
        ch = await post({ component: comp, password: creds.password });
        break;
      case "ak-stage-consent":
        ch = await post({ component: comp, token: ch.token });
        break;
      case "ak-stage-autosubmit": {
        const attrs = (ch.attrs ?? {}) as Record<string, string>;
        if (attrs.SAMLResponse) throw new AutosubmitLanding(String(ch.url), attrs);
        if (ch.url) return String(ch.url);
        throw new Error(`flow ${slug}: autosubmit without url`);
      }
      default:
        throw new Error(`flow ${slug}: unhandled challenge ${comp || JSON.stringify(ch).slice(0, 120)}`);
    }
  }
  throw new Error(`flow ${slug}: more than 10 challenges`);
}

const decodeHtml = (s: string) =>
  s
    .replace(/&quot;/g, '"')
    .replace(/&#x2B;|&#43;/gi, "+")
    .replace(/&#x3D;|&#61;/gi, "=")
    .replace(/&#x2F;|&#47;/gi, "/")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

export function parseSamlForm(html: string): { action: string; samlResponse: string; relayState: string } | undefined {
  const action = html.match(/<form[^>]*action="([^"]+)"/i)?.[1];
  const input = (name: string) =>
    html.match(new RegExp(`<input[^>]*name="${name}"[^>]*value="([^"]*)"`, "i"))?.[1] ??
    html.match(new RegExp(`<input[^>]*value="([^"]*)"[^>]*name="${name}"`, "i"))?.[1];
  const resp = input("SAMLResponse");
  if (!action || !resp) return undefined;
  return { action: decodeHtml(action), samlResponse: decodeHtml(resp), relayState: decodeHtml(input("RelayState") ?? "") };
}

/** SAML: IdP login, then POST the response to the SP's ACS. */
export async function samlSignIn(b: Browser, ssoUrl: string, creds: Credentials): Promise<{ landing: Landing; acs?: Response }> {
  const landing = await idpLogin(b, ssoUrl, creds);
  if (landing.kind !== "saml-form") return { landing };
  const acs = await b.fetch(landing.action, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ SAMLResponse: landing.samlResponse, ...(landing.relayState ? { RelayState: landing.relayState } : {}) }).toString(),
  });
  return { landing, acs };
}

/** Pull tokens out of a redirect's fragment or query. Callers must not log them. */
export function tokensFrom(location: string): { access?: string; refresh?: string; error?: string; errorDescription?: string; code?: string } {
  const l = new URL(location);
  const frag = new URLSearchParams(l.hash.replace(/^#/, ""));
  const pick = (k: string) => frag.get(k) ?? l.searchParams.get(k) ?? undefined;
  return { access: pick("access_token"), refresh: pick("refresh_token"), error: pick("error"), errorDescription: pick("error_description"), code: pick("code") };
}
