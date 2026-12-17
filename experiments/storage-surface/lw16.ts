/**
 * Helpers shared by the Launch Week 16 storage arms (SS13 to SS21): open a
 * throwaway project in the lab org with the `ss-lw16-` name prefix and log its
 * lifecycle to a gitignored file, thin REST and supabase-js wrappers that
 * return `status + body` instead of throwing, and the version-listing helper
 * every arm reads state through.
 *
 * Project refs never go into a tracked file: the lifecycle log is
 * `evidence/ss-lw16-projects.log` (evidence/ is gitignored).
 */
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Ctx } from "../../harness/src/types";
import { mgmtRetry, provision, teardown, type Proj } from "./lib";

export const EVIDENCE_DIR = new URL("./evidence/", import.meta.url).pathname;
export const LIFECYCLE_LOG = `${EVIDENCE_DIR}ss-lw16-projects.log`;
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function logLifecycle(line: string) {
  mkdirSync(EVIDENCE_DIR, { recursive: true });
  appendFileSync(LIFECYCLE_LOG, `${line}\n`);
}

/** Installed supabase-js and storage-js versions (storage-js sits beside supabase-js in the install tree). */
export function sdkVersions(): { supabase_js: string; storage_js: string } {
  const entry = import.meta.resolve("@supabase/supabase-js").replace("file://", "");
  const root = entry.slice(0, entry.indexOf("/@supabase/supabase-js/") + "/@supabase/".length);
  const v = (name: string) => {
    try {
      return (JSON.parse(readFileSync(`${root}${name}/package.json`, "utf8")) as { version: string }).version;
    } catch {
      return "unknown";
    }
  };
  return { supabase_js: v("supabase-js"), storage_js: v("storage-js") };
}

export async function orgPlan(ctx: Ctx, slug: string): Promise<string> {
  const r = await mgmtRetry(ctx, "GET", `/organizations/${slug}`);
  return ((r.json as { plan?: string } | undefined)?.plan ?? "unknown") as string;
}

export interface Lw {
  p: Proj;
  /** service-role supabase-js client */
  sb: SupabaseClient;
  rest: string;
  svc: Record<string, string>;
  plan: string;
  storageVersion: string;
  capabilityObjectVersioning: boolean | null;
  capabilities: Record<string, unknown>;
}

export interface OpenResult {
  lw: Lw;
  ref: string;
}

/** Provision `ss-lw16-<tag>-<epoch>` in the lab org, log its creation, read the storage capability flag. */
export async function openProject(ctx: Ctx, tag: string): Promise<Lw> {
  const org = ctx.orgs.pro ?? "";
  const plan = await orgPlan(ctx, org);
  let p: Proj;
  try {
    p = await provision(ctx, org, `lw16-${tag}`);
  } catch (e) {
    const ref = (e as { ref?: string }).ref ?? "";
    if (ref) throw Object.assign(new Error((e as Error).message), { ref });
    throw e;
  }
  logLifecycle(`created ${new Date(p.createdAt).toISOString()} ${p.ref} ss-lw16-${tag} org_plan=${plan}`);
  const rest = `${p.apiBase}/storage/v1`;
  const sb = createClient(p.apiBase, p.service, { auth: { persistSession: false, autoRefreshToken: false } });
  // The flag can read false (or absent) right after COMING_UP -> ACTIVE (SS17 saw false at 2026-12-16 while a sibling project read true), so poll up to 3 min before giving up.
  const t0 = Date.now();
  let caps: Record<string, unknown> = {};
  for (;;) {
    const cfg = await mgmtRetry(ctx, "GET", `/projects/${p.ref}/config/storage`);
    caps = ((cfg.json as { capabilities?: Record<string, unknown> } | undefined)?.capabilities ?? {}) as Record<string, unknown>;
    if (caps.object_versioning === true || Date.now() - t0 > 180_000) break;
    await sleep(10_000);
  }
  if (Date.now() - t0 > 2_000) logLifecycle(`capability object_versioning=${String(caps.object_versioning)} after ${Math.round((Date.now() - t0) / 1000)}s ${p.ref}`);
  const sv = await fetch(`${rest}/version`).then((r) => r.text()).catch(() => "");
  return {
    p,
    sb,
    rest,
    svc: { apikey: p.service, Authorization: `Bearer ${p.service}` },
    plan,
    storageVersion: sv.slice(0, 40) || "unknown",
    capabilityObjectVersioning: typeof caps.object_versioning === "boolean" ? (caps.object_versioning as boolean) : null,
    capabilities: caps,
  };
}

/** Delete the project, log time and status; returns the delete HTTP status. */
export async function closeProject(ctx: Ctx, ref: string, tag: string): Promise<{ status: number; at: string }> {
  const status = await teardown(ctx, ref);
  const at = new Date().toISOString();
  logLifecycle(`deleted ${at} ${ref} ss-lw16-${tag} HTTP ${status}`);
  return { status, at };
}

export interface Raw {
  status: number;
  text: string;
  json?: any;
  headers: Headers;
}

/** Raw REST call against the storage API, never throws. */
export async function raw(
  lw: Lw,
  method: string,
  path: string,
  opts: { body?: unknown; token?: string; headers?: Record<string, string>; rawBody?: BodyInit; timeoutMs?: number } = {},
): Promise<Raw> {
  const token = opts.token ?? lw.p.service;
  const headers: Record<string, string> = { apikey: lw.p.anon, Authorization: `Bearer ${token}`, ...(opts.headers ?? {}) };
  let body: BodyInit | undefined = opts.rawBody;
  if (opts.body !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(opts.body);
  }
  try {
    const r = await fetch(`${lw.rest}${path}`, { method, headers, body, signal: AbortSignal.timeout(opts.timeoutMs ?? 60_000) });
    const text = await r.text();
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      /* not JSON */
    }
    return { status: r.status, text, json, headers: r.headers };
  } catch (e) {
    return { status: 0, text: `fetch error ${(e as Error).name}: ${(e as Error).message}`, headers: new Headers() };
  }
}

export const clip = (s: string, n = 160) => (s.length > n ? `${s.slice(0, n)}...` : s).replace(/\s+/g, " ");

/** `HTTP 400 {"statusCode":...}` style one-liner for a raw response. */
export const rawLine = (r: Raw) => `${r.status} ${clip(r.text)}`;

/** One-liner for a supabase-js storage result. */
export function sdkLine(res: { error: any; data?: any }): string {
  if (res.error) {
    const e = res.error;
    return `ERR ${e.statusCode ?? e.status ?? "?"} ${e.name ?? ""}: ${clip(String(e.message ?? e))}`;
  }
  return "ok";
}

export const payload = (size: number, ch: string) => ch.repeat(size);

export interface Row {
  name: string;
  version: string;
  archived: boolean;
  marker: boolean;
  versioned: boolean | undefined;
  size: number | null;
  created_at: string;
}

/** Every version and delete marker of `path` (exactMatch), newest first by created_at. */
export async function allRows(sb: SupabaseClient, bucket: string, path: string): Promise<Row[]> {
  const rows: Row[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < 20; i++) {
    const { data, error } = await sb.storage.from(bucket).listV2({ prefix: path, exactMatch: true, noncurrentVersions: "include", deleteMarkers: "include", limit: 1000, cursor });
    if (error) throw new Error(`listV2 ${bucket}/${path}: ${error.message}`);
    for (const o of data.objects)
      rows.push({
        name: o.name,
        version: o.version ?? "",
        archived: !!o.archived_at,
        marker: !!o.is_delete_marker,
        versioned: o.is_versioned,
        size: (o.metadata as { size?: number } | null)?.size ?? null,
        created_at: o.created_at,
      });
    if (!data.hasNext || !data.nextCursor) break;
    cursor = data.nextCursor;
  }
  // current first, then noncurrent newest first
  return rows.sort((a, b) => (a.archived !== b.archived ? (a.archived ? 1 : -1) : a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0));
}

/**
 * Compact picture of rows, newest first: `cur:2000B:v1 | nc:1000B:v0 | nc:DM:v1`
 * (cur/nc = current/noncurrent, DM = delete marker, v1/v0 = is_versioned).
 */
export function rowsLine(rows: Row[], label: (r: Row) => string = (r) => (r.marker ? "DM" : `${r.size ?? "?"}B`)): string {
  return rows.map((r) => `${r.archived ? "nc" : "cur"}:${label(r)}:v${r.versioned === undefined ? "?" : r.versioned ? 1 : 0}`).join(" | ") || "(none)";
}

/**
 * Compare a rowsLine to an expected line where `v?` matches either flag. The
 * current row must come first; the order of noncurrent rows is not compared
 * (an in-place replaced row keeps its created_at, so created_at order is not a
 * stable version order).
 */
export function matchesExpected(actual: string, expected: string): boolean {
  const norm = (s: string) => {
    const t = s.split(" | ");
    const nc = t.filter((x) => x.startsWith("nc:")).sort();
    return [...t.filter((x) => !x.startsWith("nc:")), ...nc];
  };
  const a = norm(actual);
  const e = norm(expected);
  if (a.length !== e.length) return false;
  return e.every((tok, i) => {
    const re = new RegExp(`^${tok.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace("v\\?", "v[01?]")}$`);
    return re.test(a[i] ?? "");
  });
}

/** Short stable tag for a version id inside a trace (first 8 chars). */
export const short = (v: string) => v.slice(0, 8);

export interface TestUser {
  id: string;
  email: string;
  sb: SupabaseClient;
  token: string;
}

/** Admin-create an email user, sign in with a password and return a client carrying its session. */
export async function mkUser(lw: Lw, tag: string): Promise<TestUser> {
  const email = `lw16-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;
  const password = `${crypto.randomUUID()}Aa1!`;
  const r = await fetch(`${lw.p.apiBase}/auth/v1/admin/users`, {
    method: "POST",
    headers: { ...lw.svc, "content-type": "application/json" },
    body: JSON.stringify({ email, password, email_confirm: true }),
  });
  const j = (await r.json().catch(() => ({}))) as { id?: string };
  if (!j.id) throw new Error(`create user: HTTP ${r.status}`);
  const sb = createClient(lw.p.apiBase, lw.p.anon, { auth: { persistSession: false, autoRefreshToken: false } });
  const s = await sb.auth.signInWithPassword({ email, password });
  if (s.error || !s.data.session) throw new Error(`sign in: ${s.error?.message}`);
  return { id: j.id, email, sb, token: s.data.session.access_token };
}

// ---- bucket and object helpers (service-role client unless a client is passed) ----

let bucketSeq = 0;
export const bucketName = (tag: string) => `${tag}${Date.now().toString(36)}${bucketSeq++}`.toLowerCase();

export type VStatus = "DISABLED" | "ENABLED" | "SUSPENDED";

/** Bucket in `status`, reached by the documented path (create DISABLED/ENABLED, then ENABLED -> SUSPENDED). */
export async function mkBucket(lw: Lw, tag: string, status: VStatus, pub = false): Promise<string> {
  const id = bucketName(tag);
  const c = await lw.sb.storage.createBucket(id, { public: pub, versioningStatus: status === "DISABLED" ? "DISABLED" : "ENABLED" });
  if (c.error) throw new Error(`createBucket ${status}: ${sdkLine(c)}`);
  if (status === "SUSPENDED") await setStatus(lw, id, "SUSPENDED", pub);
  return id;
}

export async function setStatus(lw: Lw, id: string, status: "ENABLED" | "SUSPENDED", pub = false): Promise<void> {
  const u = await lw.sb.storage.updateBucket(id, { public: pub, versioningStatus: status });
  if (u.error) throw new Error(`updateBucket ${status}: ${sdkLine(u)}`);
}

/** Upload `size` bytes of `ch` to bucket/path with upsert (as `sb`, default the service client). */
export async function up(lw: Lw, bucket: string, path: string, size: number, ch: string, opts: { upsert?: boolean; sb?: SupabaseClient } = {}) {
  const sb = opts.sb ?? lw.sb;
  return sb.storage.from(bucket).upload(path, new Blob([payload(size, ch)], { type: "application/octet-stream" }), { upsert: opts.upsert ?? true, contentType: "application/octet-stream" });
}

export async function mustUp(lw: Lw, bucket: string, path: string, size: number, ch: string, opts: { upsert?: boolean; sb?: SupabaseClient } = {}) {
  const r = await up(lw, bucket, path, size, ch, opts);
  if (r.error) throw new Error(`upload ${bucket}/${path} ${size}B: ${sdkLine(r)}`);
  return r;
}

/** Version id of the current row at `path` (throws when none or a marker). */
export async function currentVersion(lw: Lw, bucket: string, path: string): Promise<string> {
  const rows = await allRows(lw.sb, bucket, path);
  const cur = rows.find((r) => !r.archived);
  if (!cur) throw new Error(`no current row at ${bucket}/${path}`);
  return cur.version;
}

/** Bytes of a read (`download`), as `[size, firstByteChar]` or the error line. */
export async function readLine(sb: SupabaseClient, bucket: string, path: string, versionId?: string): Promise<string> {
  const r = await sb.storage.from(bucket).download(path, versionId ? { versionId } : undefined);
  if (r.error) return sdkLine(r);
  const b = new Uint8Array(await r.data.arrayBuffer());
  return `${b.length}B '${String.fromCharCode(b[0] ?? 32)}'`;
}

/** `cur=ab12cd34@12:34.567 nc=...` short version ids with created_at (mm:ss.mmm) so row replacement in place shows up. */
export function idsLine(rows: Row[]): string {
  return rows.map((r) => `${r.archived ? "nc" : "cur"}=${short(r.version)}@${r.created_at.slice(14, 23)}`).join(" ");
}

/** Re-attach to a project created by an earlier run (SS20b check/poll): keys come from the Management API. */
export async function attachProject(ctx: Ctx, ref: string, plan: string): Promise<Lw> {
  const k = await mgmtRetry(ctx, "GET", `/projects/${ref}/api-keys?reveal=true`);
  const keys = (Array.isArray(k.json) ? k.json : []) as Array<{ name?: string; api_key?: string }>;
  const anon = keys.find((x) => x.name === "anon")?.api_key ?? "";
  const service = keys.find((x) => x.name === "service_role")?.api_key ?? "";
  if (!anon || !service) throw new Error(`legacy anon/service_role keys not returned for the kept project (HTTP ${k.status})`);
  const p: Proj = { ref, dbPass: "", anon, service, apiBase: `https://${ref}.supabase.co`, storageHost: `https://${ref}.storage.supabase.co`, createdAt: Date.now() };
  const rest = `${p.apiBase}/storage/v1`;
  const cfg = await mgmtRetry(ctx, "GET", `/projects/${ref}/config/storage`);
  const caps = ((cfg.json as { capabilities?: Record<string, unknown> } | undefined)?.capabilities ?? {}) as Record<string, unknown>;
  const sv = await fetch(`${rest}/version`).then((r) => r.text()).catch(() => "");
  return {
    p,
    sb: createClient(p.apiBase, p.service, { auth: { persistSession: false, autoRefreshToken: false } }),
    rest,
    svc: { apikey: p.service, Authorization: `Bearer ${p.service}` },
    plan,
    storageVersion: sv.slice(0, 40) || "unknown",
    capabilityObjectVersioning: typeof caps.object_versioning === "boolean" ? (caps.object_versioning as boolean) : null,
    capabilities: caps,
  };
}

/** Log a project's creation or deletion in the lifecycle log (kept projects created outside openProject). */
export function logProject(line: string) {
  logLifecycle(line);
}
