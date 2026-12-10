/**
 * Management API calls shared by the org-transfer modules: the v2 transfer
 * pair (outside `mgmtBase`, which ends in /v1), the org a project or branch
 * currently sits in, and a project's preview branches.
 */
import { mgmt } from "../../../harness/src/mgmt";
import type { Ctx } from "../../../harness/src/types";

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ").slice(0, 80);

/** v2 call with the body parsed in full; a 429 is waited out up to four times. */
export async function v2(ctx: Ctx, method: string, path: string, body?: unknown): Promise<{ status: number; json: unknown; text: string; ms: number }> {
  const base = (ctx.mgmtBase ?? process.env.SUPABASE_MGMT_BASE_URL ?? "https://api.supabase.com/v1").replace(/\/v1$/, "");
  const send = () =>
    fetch(`${base}/v2${path}`, {
      method,
      headers: { Authorization: `Bearer ${ctx.pat}`, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(300_000),
    });
  const t0 = Date.now();
  let res = await send();
  for (let i = 0; i < 4 && res.status === 429; i++) {
    await res.arrayBuffer();
    await sleep(15_000);
    res = await send();
  }
  const text = await res.text();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    /* empty or non-JSON body */
  }
  return { status: res.status, json, text: text.slice(0, 2000), ms: Date.now() - t0 };
}

export const transferBody = (slug: string) => ({ data: { type: "project_transfer_input", attributes: { target_organization_slug: slug } } });

export interface PreviewResult {
  status: number;
  valid?: boolean;
  errors: string;
  warnings: string;
  info: string;
  text: string;
}

export async function preview(ctx: Ctx, ref: string, target: string): Promise<PreviewResult> {
  const p = await v2(ctx, "POST", `/projects/${ref}/transfers/previews`, transferBody(target));
  type Item = { key?: string };
  const a = ((p.json ?? {}) as { data?: { attributes?: { valid?: boolean; errors?: Item[]; warnings?: Item[]; info?: Item[] } } }).data?.attributes;
  const keys = (xs?: Item[]) => (xs ?? []).map((x) => x.key ?? "?").join(",") || "none";
  return { status: p.status, valid: a?.valid, errors: keys(a?.errors), warnings: keys(a?.warnings), info: keys(a?.info), text: p.text };
}

export async function orgOf(ctx: Ctx, ref: string): Promise<string> {
  const g = await mgmt(ctx, "GET", `/projects/${ref}`);
  const j = (g.json ?? {}) as { organization_slug?: string; organization_id?: string };
  return String(j.organization_slug ?? j.organization_id ?? `HTTP ${g.status}`);
}

export interface BranchRow {
  id: string;
  name: string;
  project_ref: string;
  status: string;
  git_branch?: string;
  pr_number?: number;
  is_default?: boolean;
}

export async function listBranches(ctx: Ctx, ref: string): Promise<BranchRow[]> {
  const r = await mgmt(ctx, "GET", `/projects/${ref}/branches`);
  return Array.isArray(r.json) ? (r.json as BranchRow[]) : [];
}
