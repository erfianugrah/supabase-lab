/**
 * HTTP probes against a PostgREST node (or the router in front of it), a
 * steady-load sampler, and the pure reductions the modules report from. A
 * probe records status and the PostgREST error code, never the token.
 */

/** A table the `authenticated` role may read and write; `anon` may not, so a refused token is a 401, not an empty 200. */
export const READ_PATH = "/items?select=id&limit=1";
export const WRITE_PATH = "/items";

export interface Resp {
  /** HTTP status, 0 when nothing answered (refused, reset, timed out). */
  status: number;
  /** PostgREST error code (`PGRST301`...) from the body, or "". */
  code: string;
  message: string;
  ms: number;
  /** `x-rc-node` set by an RC03 tap, or "". */
  node: string;
  /** `x-pg-router-via` set by the router, or "". */
  via: string;
  /** The router answered from the primary because no replica was healthy. */
  degraded: boolean;
}

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export async function call(base: string, method: "GET" | "POST", path: string, token: string, timeoutMs = 5000): Promise<Resp> {
  const t0 = performance.now();
  const headers: Record<string, string> = { authorization: `Bearer ${token}` };
  if (method === "POST") Object.assign(headers, { "content-type": "application/json", prefer: "return=minimal" });
  try {
    const r = await fetch(`${base}${path}`, { method, headers, body: method === "POST" ? '{"note":"rc"}' : undefined, signal: AbortSignal.timeout(timeoutMs) });
    const text = await r.text();
    let j: { code?: unknown; message?: unknown } = {};
    try {
      j = JSON.parse(text) as typeof j;
    } catch {
      // an empty 201, or a non-JSON body from a proxy
    }
    return {
      status: r.status,
      code: typeof j.code === "string" ? j.code : "",
      message: typeof j.message === "string" ? j.message.slice(0, 160) : "",
      ms: Math.round(performance.now() - t0),
      node: r.headers.get("x-rc-node") ?? "",
      via: r.headers.get("x-pg-router-via") ?? "",
      degraded: r.headers.get("x-pg-router-degraded") === "1",
    };
  } catch {
    return { status: 0, code: "", message: "no answer", ms: Math.round(performance.now() - t0), node: "", via: "", degraded: false };
  }
}

/** `call` n times with at most `concurrency` in flight. */
export async function callMany(n: number, concurrency: number, fn: () => Promise<Resp>): Promise<Resp[]> {
  const out: Resp[] = [];
  let left = n;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, n) }, async () => {
      while (left > 0) {
        left--;
        out.push(await fn());
      }
    }),
  );
  return out;
}

export interface Sample {
  /** Milliseconds since the load started. */
  t: number;
  status: number;
}

export interface Load {
  samples: Sample[];
  /** Milliseconds since the load started, for stamping a trigger. */
  now(): number;
  stop(): Promise<void>;
}

/** Steady GETs at `rateHz`, one in flight at a time, until `stop()`. */
export function startLoad(base: string, path: string, token: string, rateHz: number): Load {
  const samples: Sample[] = [];
  const t0 = performance.now();
  let run = true;
  const loop = (async () => {
    while (run) {
      const s = performance.now();
      const r = await call(base, "GET", path, token, 1500);
      samples.push({ t: Math.round(s - t0), status: r.status });
      const wait = 1000 / rateHz - (performance.now() - s);
      if (wait > 0) await sleep(wait);
    }
  })();
  return {
    samples,
    now: () => Math.round(performance.now() - t0),
    stop: async () => {
      run = false;
      await loop;
    },
  };
}

/** Time of the first 200 at or after `fromMs`, or null. */
export function firstOk(samples: Sample[], fromMs = 0): number | null {
  return samples.find((s) => s.status === 200 && s.t >= fromMs)?.t ?? null;
}

export interface Refusals {
  /** Samples at or after `fromMs` that were not 200 (refused, 4xx, 5xx, or no answer). */
  count: number;
  /** From the first such sample to the last, 0 when there is at most one. */
  windowMs: number;
  /** How many of them got no answer at all. */
  noAnswer: number;
  /** Times of the first and last such sample; -1 when there is none. */
  firstMs: number;
  lastMs: number;
}

export function refusals(samples: Sample[], fromMs = 0): Refusals {
  const bad = samples.filter((s) => s.t >= fromMs && s.status !== 200);
  return {
    count: bad.length,
    windowMs: bad.length > 1 ? bad[bad.length - 1]!.t - bad[0]!.t : 0,
    noAnswer: bad.filter((s) => s.status === 0).length,
    firstMs: bad[0]?.t ?? -1,
    lastMs: bad[bad.length - 1]?.t ?? -1,
  };
}

/** `{200: 150, 401: 150}` -> "200x150 401x150", ordered by status. */
export function histogram(rs: { status: number }[]): string {
  const h = new Map<number, number>();
  for (const r of rs) h.set(r.status, (h.get(r.status) ?? 0) + 1);
  return [...h.entries()].sort((a, b) => a[0] - b[0]).map(([s, n]) => `${s}x${n}`).join(" ") || "none";
}

/** "ok/total" of statuses in `ok`, optionally for one node. */
export function share(rs: Resp[], ok: number[], node?: string): string {
  const sel = node === undefined ? rs : rs.filter((r) => r.node === node);
  return `${sel.filter((r) => ok.includes(r.status)).length}/${sel.length}`;
}

/**
 * Poll `fn` every `everyMs` until it returns true or `budgetMs` passes; the
 * elapsed time at the first true, or -1. Measures a pickup time to the poll
 * interval, which is the resolution the report claims.
 */
export async function untilTrue(fn: () => Promise<boolean>, budgetMs: number, everyMs: number, t0 = performance.now()): Promise<number> {
  while (performance.now() - t0 < budgetMs) {
    if (await fn()) return Math.round(performance.now() - t0);
    await sleep(everyMs);
  }
  return -1;
}
