/**
 * Throwaway-project lifecycle and SQL helper for the LW16 token-access arms.
 * Projects are created in the Team-plan lab org (`ctx.orgs.pro`, the lab's
 * historical variable name), named `${PREFIX}<tag>-<ms>`, and deleted by the
 * caller in `finally`; `sweep` lists the org and deletes any leftover with the
 * prefix, which is the end-of-run check.
 */
import type { Ctx } from "../../../harness/src/types.js";
import { req, sleep, scrub, type Resp } from "./http.js";

export const PREFIX = process.env.PVLAB_TPT_NAME_PREFIX ?? "tpt-lw16-";
export const API = "https://api.supabase.com";
const MIN_GAP_MS = Number(process.env.PVLAB_TPT_MIN_GAP_MS ?? 700);
let last = 0;

/** Management API v1 call with a minimum gap and 429 handling. */
export async function mg(ctx: Ctx, method: string, path: string, body?: unknown, timeoutMs = 60_000): Promise<Resp> {
  for (let tries = 0; ; tries++) {
    const wait = last + MIN_GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    last = Date.now();
    const r = await req(method, `${API}/v1${path}`, { token: ctx.pat, body, timeoutMs });
    if ((r.status === 429 || /^\s*</.test(r.text)) && tries < 4) {
      await sleep(Math.min(Math.max(Number(r.headers["retry-after"] ?? 0) * 1000, 10_000), 65_000));
      continue;
    }
    return r;
  }
}

export interface Created {
  ref: string;
  status: number;
  text: string;
  at: string;
}

export async function createProject(ctx: Ctx, org: string, tag: string, extra: Record<string, unknown> = {}): Promise<Created> {
  const ms = Date.now();
  const r = await mg(ctx, "POST", "/projects", {
    organization_slug: org,
    name: `${PREFIX}${tag}-${ms}`,
    db_pass: `${crypto.randomUUID()}Aa1!`,
    region_selection: { type: "specific", code: "ap-southeast-1" },
    ...extra,
  });
  const ref = String((r.json as { ref?: string } | undefined)?.ref ?? "");
  return { ref, status: r.status, text: r.text, at: new Date(ms).toISOString() };
}

/** ACTIVE_HEALTHY is not readiness (AGENTS.md): wait for project status, then for db+auth+rest health. */
export async function waitReady(ctx: Ctx, ref: string, maxS = 900): Promise<{ ok: boolean; s: number; last: string }> {
  const t0 = Date.now();
  let lastS = "";
  while ((Date.now() - t0) / 1000 < maxS) {
    const p = await mg(ctx, "GET", `/projects/${ref}`);
    const st = String((p.json as { status?: string } | undefined)?.status ?? `http ${p.status}`);
    lastS = st;
    if (st === "ACTIVE_HEALTHY") {
      const h = await mg(ctx, "GET", `/projects/${ref}/health?services=auth&services=rest&services=db`);
      const arr = Array.isArray(h.json) ? (h.json as { name: string; status: string }[]) : [];
      lastS = `${st} ${arr.map((s) => `${s.name}=${s.status}`).join(" ")}`;
      if (arr.length >= 3 && arr.every((s) => s.status === "ACTIVE_HEALTHY")) return { ok: true, s: Math.round((Date.now() - t0) / 1000), last: lastS };
    }
    await sleep(10_000);
  }
  return { ok: false, s: Math.round((Date.now() - t0) / 1000), last: lastS };
}

export async function deleteProject(ctx: Ctx, ref: string): Promise<number> {
  return (await mg(ctx, "DELETE", `/projects/${ref}`)).status;
}

/** Delete every project in `org` whose name starts with PREFIX. Returns what it found. */
export async function sweep(ctx: Ctx, org: string): Promise<{ listStatus: number; found: number; deleted: number[]; remaining: number }> {
  const l = await mg(ctx, "GET", "/projects");
  const all = Array.isArray(l.json) ? (l.json as { ref: string; name: string; organization_slug: string }[]) : [];
  const mine = all.filter((p) => p.organization_slug === org && p.name.startsWith(PREFIX));
  const deleted: number[] = [];
  for (const p of mine) deleted.push(await deleteProject(ctx, p.ref));
  let remaining = mine.length;
  if (mine.length) {
    await sleep(15_000);
    const l2 = await mg(ctx, "GET", "/projects");
    const all2 = Array.isArray(l2.json) ? (l2.json as { name: string; organization_slug: string }[]) : [];
    remaining = all2.filter((p) => p.organization_slug === org && p.name.startsWith(PREFIX)).length;
  }
  return { listStatus: l.status, found: mine.length, deleted, remaining };
}

export interface SqlOut {
  ok: boolean;
  status: number;
  rows: Record<string, unknown>[];
  error: string;
}

/** One statement (or a `;`-joined batch, which runs in one implicit transaction) through the Management query route. A denial is a measurement, so this returns it. */
export async function sql(ctx: Ctx, ref: string, query: string, route = "query"): Promise<SqlOut> {
  const r = await mg(ctx, "POST", `/projects/${ref}/database/${route}`, { query });
  const msg = String((r.json as { message?: string } | undefined)?.message ?? r.text ?? "");
  return {
    ok: r.status < 300,
    status: r.status,
    rows: Array.isArray(r.json) ? (r.json as Record<string, unknown>[]) : [],
    error: r.status >= 300 ? scrub(msg, 200) : "",
  };
}
