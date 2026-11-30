/**
 * A self-contained external identity provider for the TPA modules: generate an
 * ES256 (or, for TPA07/TPA08, Ed25519) key in-process, mint JWTs with it, and the plumbing to publish its
 * JWKS and register it as a Supabase third-party auth issuer. No container -
 * the point is to prove Supabase trusts an issuer that is NOT its own GoTrue,
 * and an in-process signer is exactly such an issuer.
 *
 * Signing is Web Crypto ECDSA P-256 / SHA-256, which returns the raw R||S
 * signature JWS ES256 wants (the repo already uses crypto.subtle for keygen -
 * no `jose` dependency). Ed25519 is Web Crypto too: the signature is the raw
 * 64 bytes JWS EdDSA wants (RFC 8037), the public JWK is `kty: OKP, crv:
 * Ed25519, x`. Registration is POST /config/auth/third-party-auth
 * {jwks_url}, delete is the mirror, both read from self-hosted-auth SH06.
 */
import { mgmt } from "../../../harness/src/mgmt";
import type { Ctx } from "../../../harness/src/types";
import { deployViaApi, invokeWhenLive } from "../../edge-function-limits/lib/ef";

function b64url(input: Uint8Array | string): string {
  const buf = typeof input === "string" ? Buffer.from(input, "utf8") : Buffer.from(input);
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export type IdpAlg = "ES256" | "EdDSA";

export interface Idp {
  privateKey: CryptoKey;
  publicJwk: Record<string, unknown>;
  kid: string;
  /** JWS alg; absent means ES256 (the TPA01-TPA06 shape). */
  alg?: IdpAlg;
}

/** A fresh issuer key (ES256 by default). The public half becomes the JWKS Supabase trusts. */
export async function generateIdp(alg: IdpAlg = "ES256"): Promise<Idp> {
  const kid = crypto.randomUUID();
  if (alg === "EdDSA") {
    const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const pub = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey;
    const publicJwk = { kty: pub.kty, crv: pub.crv, x: pub.x, alg: "EdDSA", kid, key_ops: ["verify"], use: "sig" };
    return { privateKey: pair.privateKey, publicJwk, kid, alg };
  }
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const pub = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey;
  const publicJwk = { kty: pub.kty, crv: pub.crv, x: pub.x, y: pub.y, alg: "ES256", kid, key_ops: ["verify"], use: "sig" };
  return { privateKey: pair.privateKey, publicJwk, kid, alg };
}

export interface Claims {
  sub: string;
  iss: string;
  role?: string;
  aud?: string;
  ttlSeconds?: number;
  extra?: Record<string, unknown>;
}

/** Mint a JWT signed by the IdP - the token an external provider hands a client. */
export async function mint(idp: Idp, c: Claims): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const alg = idp.alg ?? "ES256";
  const header = { alg, typ: "JWT", kid: idp.kid };
  const payload = {
    iss: c.iss,
    sub: c.sub,
    aud: c.aud ?? "authenticated",
    role: c.role ?? "authenticated",
    iat: now,
    exp: now + (c.ttlSeconds ?? 3600),
    ...(c.extra ?? {}),
  };
  const signingInput = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  const algo = alg === "EdDSA" ? { name: "Ed25519" } : { name: "ECDSA", hash: "SHA-256" };
  const sig = await crypto.subtle.sign(algo, idp.privateKey, new TextEncoder().encode(signingInput));
  return `${signingInput}.${b64url(new Uint8Array(sig))}`;
}

/**
 * Publish the JWKS from an Edge Function on the project; returns its URL once
 * live. Pass several keys to serve a multi-key set; calling it again with the
 * same slug redeploys (TPA08 rotates this way - poll `jwksKids` to see when
 * the URL serves the new set).
 */
export async function publishJwks(ctx: Ctx, slug: string, publicJwk: Record<string, unknown> | Record<string, unknown>[]): Promise<{ url: string; ok: boolean; status: number }> {
  const jwks = JSON.stringify({ keys: Array.isArray(publicJwk) ? publicJwk : [publicJwk] });
  const src = `Deno.serve(() => new Response(${JSON.stringify(jwks)}, { headers: { "Content-Type": "application/json" } }));\n`;
  const dep = await deployViaApi(ctx, slug, [{ name: "index.ts", content: src }], { entrypoint_path: "index.ts", name: slug, verify_jwt: false });
  const url = `https://${ctx.apiHost}/functions/v1/${slug}`;
  if (dep.status >= 300) return { url, ok: false, status: dep.status };
  const served = await invokeWhenLive(ctx, slug, 90_000);
  return { url, ok: served.status === 200, status: served.status };
}

/** The kids the JWKS URL serves right now (cache-busted), or [] on any failure. */
export async function jwksKids(url: string): Promise<string[]> {
  const res = await fetch(`${url}?t=${Date.now()}`, { signal: AbortSignal.timeout(15_000) }).catch(() => null);
  if (!res || res.status !== 200) return [];
  const j = (await res.json().catch(() => ({}))) as { keys?: { kid?: string }[] };
  return (j.keys ?? []).map((k) => String(k.kid ?? ""));
}

/**
 * One third-party-auth integration as the Management API lists it: the kids
 * and key types of its `resolved_jwks`, and `resolved_at`. Read from the list
 * endpoint (the shape key-rotation R02 and cross-project-auth X01 read).
 */
export async function getTpa(ctx: Ctx, id: string): Promise<{ status: number; found: boolean; kids: string[]; ktys: string[]; resolvedAt: string; text: string }> {
  const r = await mgmt(ctx, "GET", `/projects/${ctx.ref}/config/auth/third-party-auth`).catch(() => ({ status: 0, json: undefined, text: "" }));
  const rows = (Array.isArray(r.json) ? r.json : []) as { id?: string; resolved_jwks?: { keys?: { kid?: string; kty?: string }[] } | null; resolved_at?: string | null }[];
  const row = rows.find((x) => x.id === id);
  const keys = row?.resolved_jwks?.keys ?? [];
  return {
    status: r.status,
    found: !!row,
    kids: keys.map((k) => String(k.kid ?? "")),
    ktys: keys.map((k) => String(k.kty ?? "")),
    resolvedAt: String(row?.resolved_at ?? ""),
    text: JSON.stringify(row ?? null).slice(0, 600),
  };
}

/** Every third-party-auth integration on the project with its resolved kids (TPA08 checks for leftovers after a re-register). */
export async function listTpa(ctx: Ctx): Promise<{ status: number; rows: { id: string; kids: string[] }[] }> {
  const r = await mgmt(ctx, "GET", `/projects/${ctx.ref}/config/auth/third-party-auth`).catch(() => ({ status: 0, json: undefined, text: "" }));
  const rows = (Array.isArray(r.json) ? r.json : []) as { id?: string; resolved_jwks?: { keys?: { kid?: string }[] } | null }[];
  return { status: r.status, rows: rows.map((x) => ({ id: String(x.id ?? ""), kids: (x.resolved_jwks?.keys ?? []).map((k) => String(k.kid ?? "")) })) };
}

export async function registerTpa(ctx: Ctx, jwksUrl: string): Promise<{ status: number; id: string; body: string }> {
  const r = await mgmt(ctx, "POST", `/projects/${ctx.ref}/config/auth/third-party-auth`, { jwks_url: jwksUrl });
  const j = (r.json ?? {}) as { id?: string };
  return { status: r.status, id: j.id ?? "", body: r.text.slice(0, 300) };
}

export async function deleteTpa(ctx: Ctx, id: string): Promise<number> {
  const r = await mgmt(ctx, "DELETE", `/projects/${ctx.ref}/config/auth/third-party-auth/${id}`).catch(() => ({ status: 0 }));
  return r.status;
}

export interface HttpResult {
  status: number;
  json: unknown;
  text: string;
  code: string;
}

/** GET against the project API with an apikey and optional bearer token. */
export async function apiGet(ctx: Ctx, path: string, apikey: string, bearer?: string): Promise<HttpResult> {
  const res = await fetch(`https://${ctx.apiHost}${path}`, {
    headers: { apikey, ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
    signal: AbortSignal.timeout(20_000),
  }).catch((e) => ({ status: 0, text: async () => String(e), headers: new Headers() }) as unknown as Response);
  const text = await res.text();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  const code = (json && typeof json === "object" ? String((json as Record<string, unknown>).code ?? (json as Record<string, unknown>).error_code ?? "") : "") || "";
  return { status: res.status, json, text: text.slice(0, 300), code };
}

/** Managed GoTrue password grant - proof native Auth still issues tokens under TPA. */
export async function passwordGrant(ctx: Ctx, apikey: string, email: string, password: string): Promise<{ status: number; token: string }> {
  const res = await fetch(`https://${ctx.apiHost}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null);
  if (!res) return { status: 0, token: "" };
  const j = (await res.json().catch(() => ({}))) as { access_token?: string };
  return { status: res.status, token: j.access_token ?? "" };
}

export async function adminCreateUser(ctx: Ctx, serviceKey: string, email: string, password: string): Promise<number> {
  const res = await fetch(`https://${ctx.apiHost}/auth/v1/admin/users`, {
    method: "POST",
    headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, email_confirm: true }),
  }).catch(() => ({ status: 0 }) as Response);
  return res.status;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export interface Issuer {
  idp: Idp;
  iss: string;
  tpaId: string;
  regStatus: number;
  regBody: string;
  jwksStatus: number;
  /** seconds from registration to the first PostgREST 200 for a token from this issuer, or -1 */
  restAcceptedAfterS: number;
  restLast: string;
}

/**
 * Publish a fresh issuer's JWKS from an Edge Function, register it, and poll a
 * PostgREST read (`probePath`, a table the token may read) until the gateway
 * resolves the new kid - the TPA01 sequence as one call for later modules.
 * `tpaId` is empty when registration failed; the caller deletes it in finally.
 */
export async function setupIssuer(ctx: Ctx, slug: string, apikey: string, probePath: string, budgetMs = 180_000, alg: IdpAlg = "ES256"): Promise<Issuer> {
  const idp = await generateIdp(alg);
  const pub = await publishJwks(ctx, slug, idp.publicJwk);
  const base: Issuer = { idp, iss: pub.url, tpaId: "", regStatus: 0, regBody: "", jwksStatus: pub.status, restAcceptedAfterS: -1, restLast: "" };
  if (!pub.ok) return base;
  const reg = await registerTpa(ctx, pub.url);
  Object.assign(base, { tpaId: reg.id, regStatus: reg.status, regBody: reg.body });
  if (!reg.id) return base;
  const t0 = Date.now();
  const token = await mint(idp, { sub: crypto.randomUUID(), iss: pub.url });
  let r = await apiGet(ctx, probePath, apikey, token);
  while (Date.now() - t0 < budgetMs && r.status !== 200) {
    await sleep(5_000);
    r = await apiGet(ctx, probePath, apikey, token);
  }
  base.restLast = `${r.status} ${r.text.slice(0, 160)}`;
  if (r.status === 200) base.restAcceptedAfterS = Math.round((Date.now() - t0) / 1000);
  return base;
}
