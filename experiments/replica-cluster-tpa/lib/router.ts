/**
 * RC03's front end: one in-process tap per node, and the pg-router Worker
 * under `wrangler dev` pointed at the taps.
 *
 * The router stamps `x-pg-router-via: replica | primary`, which says which
 * kind of upstream answered, not which one. A tap sits in front of each node,
 * forwards the request unchanged and adds `x-rc-node: a | b | c` to the
 * answer, so a 401 from a node that lacks the new key is attributed to that
 * node. The router's replica list is the two standbys' taps and its primary is
 * node a's tap, so reads never land on a (the plan's note). The router only
 * balances paths under `/rest/v1` (the gateway's prefix), which PostgREST
 * itself does not serve: the tap strips it.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NODES, nodeUrl, routerPort, tapPort, type NodeId, type Rig, type Version } from "./rig";
import { sleep } from "./probe";

/** The gateway prefix the router routes on; a PostgREST node serves the same paths without it. */
export const ROUTED_PREFIX = "/rest/v1";
const HOP = new Set(["host", "connection", "keep-alive", "transfer-encoding", "upgrade", "content-length", "accept-encoding"]);

export interface Taps {
  /** Point every tap at this version's nodes. */
  retarget(v: Version): void;
  stop(): void;
}

export function startTaps(rig: Rig): Taps {
  let version: Version | null = null;
  const servers = NODES.map((n) =>
    Bun.serve({
      hostname: "127.0.0.1",
      port: tapPort(rig, n),
      async fetch(req) {
        if (!version) return new Response("tap has no target", { status: 503 });
        const u = new URL(req.url);
        const headers = new Headers();
        for (const [k, v] of req.headers) if (!HOP.has(k.toLowerCase())) headers.set(k, v);
        headers.set("accept-encoding", "identity");
        const body = req.method === "GET" || req.method === "HEAD" ? undefined : await req.arrayBuffer();
        const path = u.pathname.startsWith(ROUTED_PREFIX) ? u.pathname.slice(ROUTED_PREFIX.length) || "/" : u.pathname;
        const up = await fetch(`${nodeUrl(rig, version, n)}${path}${u.search}`, { method: req.method, headers, body, redirect: "manual" }).catch(() => null);
        if (!up) return new Response("node did not answer", { status: 502, headers: { "x-rc-node": n } });
        const out = new Headers(up.headers);
        for (const h of HOP) out.delete(h);
        out.set("x-rc-node", n);
        return new Response(up.body, { status: up.status, headers: out });
      },
    }),
  );
  return {
    retarget: (v) => {
      version = v;
    },
    stop: () => servers.forEach((s) => s.stop(true)),
  };
}

export interface RouterVars {
  PRIMARY_ORIGIN: string;
  REPLICA_ORIGINS: string;
  [k: string]: string;
}

/**
 * `wrangler dev` argv. Every var is explicit so nothing pins or merges
 * requests (read-your-writes, collapsing, rate limiting off) and the control
 * plane is on, which is what serves `/__admin/metrics`. `--persist-to` keeps
 * the Durable Object that seeds routing from the vars in a directory of this
 * run's own, so an earlier run's routing cannot be replayed.
 */
export function routerArgs(rig: Rig, adminKey: string, persistDir: string): string[] {
  const taps = (ns: NodeId[]) => ns.map((n) => `http://127.0.0.1:${tapPort(rig, n)}`);
  const vars: RouterVars = {
    PRIMARY_ORIGIN: taps(["a"])[0]!,
    REPLICA_ORIGINS: taps(["b", "c"]).join(","),
    READ_YOUR_WRITES_MS: "0",
    COLLAPSE_ENABLED: "false",
    RATE_LIMIT_ENABLED: "false",
    CONTROL_PLANE_ENABLED: "true",
    ADMIN_KEY: adminKey,
  };
  return ["bun", "run", "dev", "--ip", "127.0.0.1", "--port", String(routerPort(rig)), "--persist-to", persistDir, "--log-level", "warn", "--var", ...Object.entries(vars).map(([k, v]) => `${k}:${v}`)];
}

export interface RunningRouter {
  url: string;
  adminKey: string;
  stop(): Promise<string>;
}

/** Start the router and wait for `/__health`; an error string says why it did not come up. */
export async function startRouter(rig: Rig): Promise<RunningRouter | { error: string }> {
  const url = `http://127.0.0.1:${routerPort(rig)}`;
  if (await fetch(`${url}/__health`, { signal: AbortSignal.timeout(1000) }).then(() => true, () => false)) return { error: `something already answers on ${url}; stop it first` };
  const adminKey = `rc-${crypto.randomUUID()}`;
  const persistDir = await mkdtemp(join(tmpdir(), "rc-router-"));
  // argv-secret-ok: a random per-run key for a router on 127.0.0.1 that holds no data
  const proc = Bun.spawn(routerArgs(rig, adminKey, persistDir), {
    cwd: rig.routerDir,
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, WRANGLER_SEND_METRICS: "false", NO_UPDATE_NOTIFIER: "1" },
  });
  let log = "";
  const drain = async (s: ReadableStream<Uint8Array>) => {
    for await (const chunk of s) log = (log + Buffer.from(chunk).toString("utf8")).slice(-3000);
  };
  void drain(proc.stdout);
  void drain(proc.stderr);
  let exited = false;
  void proc.exited.then(() => {
    exited = true;
  });
  const stop = async (): Promise<string> => {
    proc.kill("SIGTERM");
    await Promise.race([proc.exited, sleep(10_000)]);
    if (!exited) proc.kill("SIGKILL");
    await sleep(500);
    const still = await fetch(`${url}/__health`, { signal: AbortSignal.timeout(1000) }).then(() => true, () => false);
    await rm(persistDir, { recursive: true, force: true });
    return still ? `router still answering on ${url} after stop: find the wrangler/workerd processes and kill them` : "";
  };
  const t0 = Date.now();
  while (Date.now() - t0 < 120_000) {
    if (exited) return { error: `wrangler exited before it was ready: ${log.replace(/\s+/g, " ").slice(-300)}` };
    const ok = await fetch(`${url}/__health`, { signal: AbortSignal.timeout(2000) }).then((r) => r.status === 200, () => false);
    if (ok) return { url, adminKey, stop };
    await sleep(500);
  }
  const why = log.replace(/\s+/g, " ").slice(-300);
  await stop();
  return { error: `router not healthy after 120 s: ${why}` };
}

export interface Circuit {
  state: string;
  failures: number;
  requests: number;
}

/** `GET /__admin/metrics`: per-origin circuit state and counters (isolate-local), or null. */
export async function circuits(r: RunningRouter): Promise<Record<string, Circuit> | null> {
  const res = await fetch(`${r.url}/__admin/metrics`, { headers: { "x-admin-key": r.adminKey }, signal: AbortSignal.timeout(5000) }).catch(() => null);
  if (!res || res.status !== 200) return null;
  const j = (await res.json().catch(() => null)) as { circuits?: Record<string, Circuit> } | null;
  return j?.circuits ?? null;
}

/** "closed" when no origin has an open or half-open circuit or a recorded failure, else what is wrong. */
export function circuitVerdict(c: Record<string, Circuit> | null): string {
  if (!c) return "no metrics";
  const bad = Object.entries(c).filter(([, x]) => x.state !== "closed" || x.failures > 0);
  return bad.length ? `NOT closed: ${bad.map(([o, x]) => `${o.replace(/^https?:\/\/[^:]+/, "")} ${x.state} failures ${x.failures}`).join("; ")}` : "closed";
}
