/**
 * Shared helpers for residency-facts. Fetching keys via the Management API
 * (W10's pattern) keeps the Makefile free of key plumbing: a test needs only
 * `pat` in requires and PVLAB_REF set.
 */
import { $ } from "bun";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Ctx } from "../../harness/src/types";
import { mgmt } from "../../harness/src/mgmt";

export interface ProjectKeys {
  anon?: string;
  service?: string;
}

export async function getKeys(ctx: Ctx): Promise<ProjectKeys> {
  const r = await mgmt(ctx, "GET", `/projects/${ctx.ref}/api-keys?reveal=true`);
  if (r.status !== 200 || !Array.isArray(r.json)) return {};
  const keys = r.json as Array<{ type?: string; api_key?: string }>;
  return {
    anon: keys.find((k) => k.type === "anon" || k.type === "publishable")?.api_key,
    service: keys.find((k) => k.type === "service_role" || k.type === "secret")?.api_key,
  };
}

/** The project's actual region, read back from the platform - never assumed. */
export async function projectRegion(ctx: Ctx): Promise<string> {
  const r = await mgmt(ctx, "GET", `/projects/${ctx.ref}`);
  const j = (r.json ?? {}) as Record<string, unknown>;
  return typeof j.region === "string" ? j.region : "";
}

export function h(headers: Headers, name: string): string {
  return headers.get(name) ?? "";
}

/**
 * SQL via the shared pooler (session mode, 5432). Direct db.<ref>.supabase.co
 * is IPv6-only, which the local vantage may not have; the pooler is IPv4 and
 * its hostname is derived from the project's actual region, read back from
 * the platform rather than assumed.
 */
export async function psql(ctx: Ctx, sql: string): Promise<{ ok: boolean; out: string }> {
  const region = await projectRegion(ctx);
  if (!region) return { ok: false, out: "could not read project region" };
  // Pooler hostnames carry a shard number (aws-0-<region>, aws-1-<region>) and
  // both resolve in every region; a project lives on one. A host that does not
  // hold the tenant answers `(ENOTFOUND) tenant/user ... not found` (a Seoul
  // project did on aws-0, 2026-12-07), so move to the next shard on that answer
  // only: any other error is the SQL's and is returned as it is.
  let last = { ok: false, out: "" };
  for (const shard of [0, 1]) {
    const host = `aws-${shard}-${region}.pooler.supabase.com`;
    const dns = await $`dig +short ${host} A`.quiet().nothrow();
    if (dns.exitCode !== 0 || !dns.stdout.toString().trim()) continue;
    // Password via PGPASSWORD, not the URL: a URL argument is visible in ps.
    const url = `postgres://postgres.${ctx.ref}@${host}:5432/postgres?sslmode=require`;
    const p = await $`psql ${url} -X -A -t -c ${sql}`.env({ ...process.env, PGPASSWORD: ctx.dbPassword }).quiet().nothrow();
    last = { ok: p.exitCode === 0, out: (p.stdout.toString() + p.stderr.toString()).trim() };
    if (last.ok || !/ENOTFOUND|tenant or user not found|tenant\/user .* not found/i.test(last.out)) return last;
  }
  return last.out ? last : { ok: false, out: `no pooler shard resolved for region ${region} (tried aws-0, aws-1)` };
}

// ---------------------------------------------------------------------------
// Vantage function (R08, R10, R11, R12)
// ---------------------------------------------------------------------------
export const VANTAGE_SLUG = "residency-vantage";

/**
 * Deploy functions/<slug>/index.ts through the CLI's server-side bundler (R04's
 * method). CLI 3.0.0 stops a hosted change at "Confirmation required" when stdout
 * is not a terminal unless `--yes` (AGENTS.md, Supabase CLI 3.0.0 note), and
 * deprecates `--project-ref` for `--remote=`. The target is always the probe
 * project this run provisioned.
 */
export async function deployFunction(ctx: Ctx, slug: string): Promise<{ ok: boolean; detail: string }> {
  const which = await $`which supabase`.quiet().nothrow();
  if (which.exitCode !== 0) return { ok: false, detail: "supabase CLI not on PATH" };
  const workdir = join(tmpdir(), `pvlab-${slug}-${crypto.randomUUID()}`);
  const destDir = join(workdir, "supabase", "functions", slug);
  await $`mkdir -p ${destDir}`.quiet().nothrow();
  await Bun.write(join(destDir, "index.ts"), await Bun.file(join(import.meta.dir, "functions", slug, "index.ts")).text());
  const p = await $`supabase functions deploy ${slug} --remote=${ctx.ref} --yes --use-api --no-verify-jwt --workdir ${workdir}`
    .env({ ...process.env, SUPABASE_ACCESS_TOKEN: ctx.pat ?? "" })
    .quiet()
    .nothrow();
  await $`rm -rf ${workdir}`.quiet().nothrow();
  return { ok: p.exitCode === 0, detail: (p.stdout.toString() + p.stderr.toString()).trim().slice(0, 300) };
}

/** Deploy the function unless the project already lists it. */
export async function ensureFunction(ctx: Ctx, slug: string): Promise<{ ok: boolean; note: string }> {
  const existing = await mgmt(ctx, "GET", `/projects/${ctx.ref}/functions`);
  const slugs = Array.isArray(existing.json)
    ? (existing.json as Record<string, unknown>[]).map((f) => String(f.slug ?? ""))
    : [];
  if (slugs.includes(slug)) return { ok: true, note: "reused" };
  const d = await deployFunction(ctx, slug);
  return { ok: d.ok, note: d.ok ? "deployed just now" : `deploy failed: ${d.detail}` };
}

export interface VantageReply {
  status: number;
  /** x-sb-edge-region on the invocation response: where the function ran. */
  region: string;
  /** Cloudflare PoP on the invocation response (the caller's side). */
  invokeColo: string;
  env: Record<string, string>;
  result: Record<string, unknown>;
}

/**
 * Invoke the vantage function. `pin` sets x-region. The target host and anon
 * key travel as query parameters (the anon key is a public client key).
 */
export async function vantage(
  ctx: Ctx,
  anon: string,
  task: string,
  params: Record<string, string> = {},
  pin?: string,
  extraHeaders: Record<string, string> = {},
): Promise<VantageReply> {
  const q = new URLSearchParams({ task, host: ctx.apiHost, key: anon, ...params });
  const headers: Record<string, string> = { apikey: anon, Authorization: `Bearer ${anon}`, ...extraHeaders };
  if (pin) headers["x-region"] = pin;
  const res = await fetch(`https://${ctx.apiHost}/functions/v1/${VANTAGE_SLUG}?${q}`, { headers });
  const text = await res.text();
  let j: { env?: Record<string, string>; result?: Record<string, unknown> } = {};
  try {
    j = JSON.parse(text);
  } catch {
    /* non-JSON body: status and region still report */
  }
  return {
    status: res.status,
    region: h(res.headers, "x-sb-edge-region"),
    invokeColo: h(res.headers, "cf-ray").split("-")[1] ?? "",
    env: j.env ?? {},
    result: j.result ?? { raw: text.slice(0, 200) },
  };
}

export function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)]! : -1;
}
