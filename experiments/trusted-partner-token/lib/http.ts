/**
 * Plain HTTP helper for the LW16 arms. Returns status, a lower-cased header
 * map and the body; never logs or returns a bearer token. A real User-Agent is
 * sent because Cloudflare answers a bare client with 403 `error code: 1010`,
 * which reads exactly like a scope refusal (scoped-pats lib/http.ts).
 */
export const UA = "pvlab-lw16/1.0";

export interface Resp {
  status: number;
  text: string;
  json?: unknown;
  headers: Record<string, string>;
  ms: number;
}

export async function req(
  method: string,
  url: string,
  opts: { token?: string; headers?: Record<string, string>; body?: unknown; timeoutMs?: number } = {},
): Promise<Resp> {
  const t0 = performance.now();
  const h: Record<string, string> = { "User-Agent": UA, ...(opts.headers ?? {}) };
  if (opts.token) h.Authorization = `Bearer ${opts.token}`;
  if (opts.body !== undefined && !h["Content-Type"]) h["Content-Type"] = "application/json";
  try {
    const res = await fetch(url, {
      method,
      headers: h,
      ...(opts.body !== undefined ? { body: typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body) } : {}),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000),
      redirect: "manual",
    });
    const text = await res.text();
    const headers: Record<string, string> = {};
    res.headers.forEach((v, k) => {
      headers[k.toLowerCase()] = v;
    });
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      /* not json */
    }
    return { status: res.status, text, json, headers, ms: Math.round(performance.now() - t0) };
  } catch (e) {
    return { status: 0, text: `ERR:${e instanceof Error ? e.message : String(e)}`, headers: {}, ms: Math.round(performance.now() - t0) };
  }
}

/** The headers worth recording for an auth/error contract. */
const KEEP = ["content-type", "www-authenticate", "allow", "retry-after", "location", "x-ratelimit-limit", "x-ratelimit-remaining", "x-ratelimit-reset"];
export const pick = (h: Record<string, string>): string =>
  KEEP.filter((k) => h[k] !== undefined)
    .map((k) => `${k}: ${h[k]}`)
    .join(" | ") || "(none of: " + KEEP.join(",") + ")";

/** Anything shaped like a project ref, org slug, uuid or email is replaced before text reaches a result. */
export const scrub = (s: string, n = 300): string =>
  s
    .replace(/\b[a-z]{20}\b/g, "<20-letters>")
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<uuid>")
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "<email>")
    .replace(/\s+/g, " ")
    .slice(0, n);

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
