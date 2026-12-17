/**
 * Platform OAuth (Management API) for the owner-gated M arms.
 *
 * Everything secret lives in ONE local dotenv store, never in the repo and never
 * on argv: `~/.local/state/agent-work/mcp-scoped-access/oauth.env` (mode 0600,
 * local only; register it with `secretctl register 'optional dotenv:<path>'` so the
 * output guard masks its values). Keys:
 *
 *   PVLAB_MCPOA_CLIENT_ID, PVLAB_MCPOA_CLIENT_SECRET   the staging app (dashboard)
 *   PVLAB_MCPOA_<ROLE>_REFRESH                         one per consent (scripts/consent.ts)
 *   PVLAB_MCPOA_PEER_A, PVLAB_MCPOA_PEER_B             project refs (scripts/projects.ts)
 *
 * A refresh ROTATES the refresh token and invalidates the old one at once
 * (byo-oauth O01c, 2026-08-18), so `accessToken()` writes the new one back before
 * returning. Two processes refreshing the same role at once would strand one of
 * them: modules run sequentially, and each process refreshes a role once and keeps
 * the access token (24 h) in memory.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createHash, randomBytes } from "node:crypto";

export const API = "https://api.supabase.com";
export const MCP = "https://mcp.supabase.com/mcp";
export const REDIRECT = "http://localhost:54321/callback";
export const STORE = process.env.PVLAB_MCPOA_STORE || join(homedir(), ".local/state/agent-work/mcp-scoped-access/oauth.env");

/** Roles a consent can be stored under. `readgrant` is a grant with database:read only (M04 arm 1). */
export const ROLES = ["owner", "dev", "readonly", "readgrant"] as const;
export type Role = (typeof ROLES)[number];

export function loadStore(path = STORE): Record<string, string> {
  if (!existsSync(path)) return {};
  const out: Record<string, string> = {};
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m?.[1] && m[2] !== undefined) out[m[1]] = m[2].replace(/^"(.*)"$/, "$1");
  }
  return out;
}

export function saveStore(kv: Record<string, string>, path = STORE): void {
  mkdirSync(dirname(path), { recursive: true });
  const marker = join(dirname(path), ".local-only");
  if (!existsSync(marker)) writeFileSync(marker, "OAuth client secret and refresh tokens for the LW16 batch 2 sitting.\ncard: work-supabase-lab#404\n");
  const body = Object.entries(kv)
    .filter(([, v]) => v !== "")
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
  writeFileSync(path, body + "\n", { mode: 0o600 });
  chmodSync(path, 0o600);
}

export function setKeys(patch: Record<string, string>, path = STORE): void {
  saveStore({ ...loadStore(path), ...patch }, path);
}

export const refreshKey = (role: Role): string => `PVLAB_MCPOA_${role.toUpperCase()}_REFRESH`;

export function pkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

export function authorizeUrl(o: { clientId: string; challenge: string; state: string; scope?: string; org?: string; projectRef?: string }): string {
  const q = new URLSearchParams({
    client_id: o.clientId,
    redirect_uri: REDIRECT,
    response_type: "code",
    code_challenge: o.challenge,
    code_challenge_method: "S256",
    state: o.state,
  });
  if (o.scope) q.set("scope", o.scope);
  if (o.org) q.set("organization_slug", o.org);
  if (o.projectRef) q.set("project_ref", o.projectRef);
  return `${API}/v1/oauth/authorize?${q}`;
}

/** What a token response says about the grant. accessToken/refreshToken are held in memory only. */
export interface Grant {
  status: number;
  accessToken?: string;
  refreshToken?: string;
  expiresIn?: number;
  scope?: string;
  /** null = every project the grant covers; undefined = field not returned */
  projectRefs?: string[] | null;
  error?: string;
  keys: string;
}

async function tokenCall(body: Record<string, string>, clientId: string, clientSecret: string): Promise<Grant> {
  try {
    const res = await fetch(`${API}/v1/oauth/token`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`,
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
        "User-Agent": "pvlab-lw16/1.0",
      },
      body: new URLSearchParams(body),
      signal: AbortSignal.timeout(30_000),
    });
    const text = await res.text();
    let j: Record<string, unknown> = {};
    try {
      j = JSON.parse(text);
    } catch {
      /* not json */
    }
    return {
      status: res.status,
      accessToken: typeof j.access_token === "string" ? j.access_token : undefined,
      refreshToken: typeof j.refresh_token === "string" ? j.refresh_token : undefined,
      expiresIn: typeof j.expires_in === "number" ? j.expires_in : undefined,
      scope: typeof j.scope === "string" ? j.scope : undefined,
      projectRefs: "project_refs" in j ? (j.project_refs as string[] | null) : undefined,
      error: res.status >= 400 ? String(j.message ?? j.error ?? text).slice(0, 200) : undefined,
      keys: Object.keys(j).sort().join(","),
    };
  } catch (e) {
    return { status: 0, error: e instanceof Error ? e.message : String(e), keys: "" };
  }
}

export function exchangeCode(code: string, verifier: string, store = loadStore()): Promise<Grant> {
  return tokenCall(
    { grant_type: "authorization_code", code, redirect_uri: REDIRECT, code_verifier: verifier },
    store.PVLAB_MCPOA_CLIENT_ID ?? "",
    store.PVLAB_MCPOA_CLIENT_SECRET ?? "",
  );
}

const cache = new Map<Role, Grant>();

/**
 * A fresh access token for a role, refreshing once per process. The rotated
 * refresh token is written back to the store before this returns. With no
 * consent stored, or a refused refresh (a revoked grant answered 404 in
 * byo-oauth O01e), the grant comes back with no accessToken and an `error`.
 */
export async function accessToken(role: Role, path = STORE): Promise<Grant> {
  const hit = cache.get(role);
  if (hit?.accessToken) return hit;
  const store = loadStore(path);
  const rt = store[refreshKey(role)];
  if (!store.PVLAB_MCPOA_CLIENT_ID || !store.PVLAB_MCPOA_CLIENT_SECRET) return { status: 0, error: `no client id/secret in the store`, keys: "" };
  if (!rt) return { status: 0, error: `no ${refreshKey(role)} in the store (run scripts/consent.ts ${role})`, keys: "" };
  const g = await tokenCall({ grant_type: "refresh_token", refresh_token: rt }, store.PVLAB_MCPOA_CLIENT_ID, store.PVLAB_MCPOA_CLIENT_SECRET);
  if (g.refreshToken) setKeys({ [refreshKey(role)]: g.refreshToken }, path);
  if (g.accessToken) cache.set(role, g);
  return g;
}

/** Refresh again, bypassing the in-process cache (the revoke arm records the refusal). */
export async function refreshNow(role: Role, path = STORE): Promise<Grant> {
  cache.delete(role);
  return accessToken(role, path);
}

export function peers(path = STORE): { a: string; b: string; aBranch: string; bBranch: string } {
  const s = loadStore(path);
  return {
    a: process.env.PVLAB_PEER_A || s.PVLAB_MCPOA_PEER_A || "",
    b: process.env.PVLAB_PEER_B || s.PVLAB_MCPOA_PEER_B || "",
    aBranch: process.env.PVLAB_PEER_A_BRANCH || s.PVLAB_MCPOA_PEER_A_BRANCH || "",
    bBranch: process.env.PVLAB_PEER_B_BRANCH || s.PVLAB_MCPOA_PEER_B_BRANCH || "",
  };
}

/** Skip reason when a role or a project is missing, else "". */
export function missing(roles: Role[], needPeers: ("a" | "b")[], path = STORE): string {
  const s = loadStore(path);
  const p = peers(path);
  const out: string[] = [];
  if (!s.PVLAB_MCPOA_CLIENT_ID || !s.PVLAB_MCPOA_CLIENT_SECRET) out.push("client id/secret");
  for (const r of roles) if (!s[refreshKey(r)]) out.push(refreshKey(r));
  for (const k of needPeers) if (!p[k]) out.push(`project ${k.toUpperCase()}`);
  return out.length ? `owner-gated: missing ${out.join(", ")} in the local OAuth store (README "Batch 2 sitting")` : "";
}
