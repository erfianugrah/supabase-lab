/**
 * Pure helpers for extension-acl: ACL-string parsing, the JWT the local
 * PostgREST accepts, and the one-cell shapes the modules write into
 * `measurements`. Nothing here touches Docker or a database, so
 * acl.test.ts covers all of it.
 */
import { createHmac } from "node:crypto";

export interface AclEntry {
  /** Grantee role; "PUBLIC" for the empty-name entry (`=r/owner`). */
  grantee: string;
  /** Privilege letters without grant-option stars, in the order Postgres printed them. */
  privs: string;
  /** Letters that carry a grant option (the `*` suffix). */
  withGrant: string;
  grantor: string;
}

/**
 * Parse an aclitem[] text value such as
 * `{supabase_admin=arwdDxtm/supabase_admin,anon=arwdDxtm/supabase_admin,=r/supabase_admin}`.
 * Role names with commas or quotes are not handled: none of the roles in the
 * Supabase image has one.
 */
export function parseAcl(acl: string | null | undefined): AclEntry[] {
  if (!acl) return [];
  const body = acl.replace(/^\{/, "").replace(/\}$/, "");
  if (!body) return [];
  const out: AclEntry[] = [];
  for (const item of body.split(",")) {
    const m = item.match(/^"?([^=]*)=([^/]*)\/(.*?)"?$/);
    if (!m) continue;
    const raw = m[2] ?? "";
    out.push({
      grantee: m[1] === "" ? "PUBLIC" : (m[1] ?? ""),
      privs: raw.replace(/\*/g, ""),
      withGrant: [...raw.matchAll(/([a-zA-Z])\*/g)].map((x) => x[1]).join(""),
      grantor: m[3] ?? "",
    });
  }
  return out;
}

/** Privilege letters `who` holds in `acl`, or "none". A NULL acl is "default" (owner only), not "none". */
export function privsOf(acl: string | null | undefined, who: string): string {
  if (acl === null || acl === undefined) return "default";
  return parseAcl(acl).find((e) => e.grantee === who)?.privs ?? "none";
}

/** Letters of INSERT (a), UPDATE (w), DELETE (d) in a privilege string, in that fixed order. */
export function writeLetters(privs: string): string {
  return ["a", "w", "d"].filter((l) => privs.includes(l)).join("");
}

/** Grantors that appear in an ACL, sorted and de-duplicated. */
export function grantorsOf(acl: string | null | undefined): string[] {
  return [...new Set(parseAcl(acl).map((e) => e.grantor))].sort();
}

function b64url(b: Buffer | string): string {
  return Buffer.from(b).toString("base64url");
}

/**
 * HS256 JWT with a `role` claim: what PostgREST needs to switch to a role.
 * The secret is the throwaway one the rig generates per run.
 */
export function signJwt(secret: string, role: string, nowS = Math.floor(Date.now() / 1000)): string {
  const head = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = b64url(JSON.stringify({ role, iss: "extension-acl-lab", iat: nowS, exp: nowS + 3600 }));
  const sig = createHmac("sha256", secret).update(`${head}.${body}`).digest("base64url");
  return `${head}.${body}.${sig}`;
}

export interface HttpShape {
  status: number;
  /** PostgREST error code (PGRST...) or SQLSTATE, when the body carries one. */
  code?: string;
  message?: string;
  hint?: string;
  /** Number of rows in a JSON array body, when it is one. */
  rows?: number;
}

/** One cell: `201 rows=1` or `401 42501 permission denied for table spatial_ref_sys`. */
export function shapeCell(s: HttpShape): string {
  const parts: string[] = [String(s.status)];
  if (s.code) parts.push(s.code);
  if (s.message) parts.push(s.message);
  if (s.rows !== undefined) parts.push(`rows=${s.rows}`);
  return parts.join(" ");
}

/** Parse a PostgREST response body into the fields the cells use. */
export function shapeOf(status: number, text: string): HttpShape {
  let j: unknown;
  try {
    j = JSON.parse(text);
  } catch {
    return { status, message: text.slice(0, 120) };
  }
  if (Array.isArray(j)) return { status, rows: j.length };
  const o = (j ?? {}) as { code?: string; message?: string; hint?: string };
  return { status, code: o.code, message: o.message, hint: o.hint };
}

/** First `affectedCount` in a pg_graphql response, "error: <first message>" for errors, else "no data". */
export function gqlOutcome(resp: unknown): string {
  const r = resp as { data?: Record<string, { affectedCount?: number; edges?: unknown[] } | null> | null; errors?: { message?: string }[] };
  if (r?.errors?.length) return `error: ${r.errors[0]?.message ?? "?"}`;
  const first = Object.values(r?.data ?? {})[0];
  if (first && typeof first.affectedCount === "number") return `affectedCount=${first.affectedCount}`;
  if (first && Array.isArray(first.edges)) return `edges=${first.edges.length}`;
  return "no data";
}

/** True when a pg_graphql reply is a data reply that the table field resolved (not an "Unknown field" error). */
export function gqlFieldExists(resp: unknown): boolean {
  const r = resp as { errors?: { message?: string }[] };
  return !(r?.errors ?? []).some((e) => /Unknown field/.test(e.message ?? ""));
}
