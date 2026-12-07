/**
 * R10 - which Realtime endpoint a websocket reaches for a project in
 * ap-northeast-2, as far as a client can observe.
 *
 * The public architecture page calls Realtime "a globally distributed Elixir
 * cluster" a client connects to any node of, and the docs name no way to pin a
 * project's Realtime traffic to a region. A client sees three things:
 *
 *   R10a  the HTTP upgrade response: status, header names, the Cloudflare PoP,
 *         any header naming a region (curl, --http1.1, closed after 3 s)
 *   R10b  the Phoenix join reply payload and any system messages that follow
 *   R10c  round trips from three vantages, each against references taken from
 *         the same vantage: the Cloudflare edge alone (cdn-cgi/trace) and the
 *         project's Auth health endpoint (an origin request). A broadcast ack
 *         with `ack: true` on a public channel is answered by the node the
 *         client is connected to. If that node sits next to the caller, the ack
 *         lands near the edge-only reference; if it sits in the project's
 *         region, it lands near the Auth reference. That reading is an
 *         INFERENCE from latency, not an observation of a node address - there
 *         is none to observe - and the report labels it so.
 *
 * Vantages: A this machine; B the residency-vantage function, unpinned (the
 * gateway places it); C the function pinned with x-region to the project
 * region. Nothing here proves where a Realtime node runs. Asserts nothing: the
 * result is a measurement for the residency page, with its limits stated.
 */
import { $ } from "bun";
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { VANTAGE_SLUG, deployFunction, getKeys, median, projectRegion, vantage } from "../lib";

const REGIONISH = /(ap-northeast|seoul|\bicn\b|amazonaws|\bamz\b|\baws\b|region)/i;

async function localWs(ctx: Ctx, anon: string, n: number) {
  const t0 = performance.now();
  const sock = new WebSocket(`wss://${ctx.apiHost}/realtime/v1/websocket?apikey=${anon}&vsn=1.0.0`);
  const pending = new Map<string, (m: Record<string, unknown>) => void>();
  const systems: string[] = [];
  let refN = 0;
  const open = await new Promise<boolean>((resolve) => {
    const t = setTimeout(() => resolve(false), 10_000);
    sock.onopen = () => {
      clearTimeout(t);
      resolve(true);
    };
    sock.onerror = () => {
      clearTimeout(t);
      resolve(false);
    };
  });
  if (!open) return { connected: false as const };
  const connectMs = Math.round(performance.now() - t0);
  sock.onmessage = (ev) => {
    const m = JSON.parse(String(ev.data)) as Record<string, unknown>;
    const r = String(m.ref ?? "");
    if (m.event === "phx_reply" && pending.has(r)) pending.get(r)!(m);
    else if (m.event === "system") systems.push(JSON.stringify(m.payload ?? {}).slice(0, 200));
  };
  const send = (event: string, payload: unknown) =>
    new Promise<{ reply: Record<string, unknown>; ms: number }>((resolve, reject) => {
      const ref = String(++refN);
      const t = setTimeout(() => reject(new Error("reply timeout")), 8000);
      const s = performance.now();
      pending.set(ref, (m) => {
        clearTimeout(t);
        pending.delete(ref);
        resolve({ reply: m, ms: performance.now() - s });
      });
      sock.send(JSON.stringify({ topic: "realtime:r10", event, payload, ref, join_ref: "1" }));
    });
  try {
    const join = await send("phx_join", {
      config: { broadcast: { ack: true, self: false }, presence: { key: "" }, postgres_changes: [] },
    });
    const rtts: number[] = [];
    for (let i = 0; i < n; i++) rtts.push((await send("broadcast", { type: "broadcast", event: "ping", payload: { i } })).ms);
    await new Promise((r) => setTimeout(r, 1000));
    sock.close();
    return {
      connected: true as const,
      connectMs,
      joinMs: Math.round(join.ms),
      joinReply: JSON.stringify(join.reply.payload ?? {}).slice(0, 300),
      systems,
      ackMedianMs: Math.round(median(rtts)),
      ackMinMs: Math.round(Math.min(...rtts)),
      ackMaxMs: Math.round(Math.max(...rtts)),
      n,
    };
  } catch (e) {
    try {
      sock.close();
    } catch {
      /* already closed */
    }
    return { connected: true as const, connectMs, error: String(e) };
  }
}

async function timed(url: string, headers?: Record<string, string>): Promise<number> {
  const t0 = performance.now();
  const res = await fetch(url, { headers });
  await res.arrayBuffer();
  return performance.now() - t0;
}

const mod: TestModule = {
  id: "R10",
  title: "Realtime endpoint and region, as observable from a client",
  where: "local",
  requires: ["pat"],
  destructive: true, // deploys the vantage function onto the probe project
  async run(ctx: Ctx): Promise<TestResult[]> {
    const region = await projectRegion(ctx);
    const keys = await getKeys(ctx);
    if (!region || !keys.anon) return [{ id: "R10a", title: this.title, status: "fail", detail: "missing region or anon key" }];
    const dep = await deployFunction(ctx, VANTAGE_SLUG);
    if (!dep.ok) return [{ id: "R10a", title: this.title, status: "fail", detail: `deploy failed: ${dep.detail}` }];
    const results: TestResult[] = [];

    // R10a: upgrade handshake headers.
    const url = `https://${ctx.apiHost}/realtime/v1/websocket?apikey=${keys.anon}&vsn=1.0.0`;
    const curl = await $`curl -s -i --http1.1 -m 3 -H ${"Connection: Upgrade"} -H ${"Upgrade: websocket"} -H ${"Sec-WebSocket-Version: 13"} -H ${"Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ=="} ${url}`
      .quiet()
      .nothrow();
    const head = curl.stdout.toString().split(/\r?\n\r?\n/)[0] ?? "";
    const lines = head.split(/\r?\n/).filter(Boolean);
    const statusLine = lines[0] ?? "no response";
    const hdr = lines.slice(1).map((l) => [l.slice(0, l.indexOf(":")).toLowerCase(), l.slice(l.indexOf(":") + 1).trim()] as const);
    const names = hdr.map(([k]) => k).sort();
    const colo = (hdr.find(([k]) => k === "cf-ray")?.[1] ?? "").split("-")[1] ?? "";
    const flagged = hdr.filter(([k, v]) => !/^(set-cookie|cf-ray|date|sec-websocket-accept)$/.test(k) && (REGIONISH.test(k) || REGIONISH.test(v))).map(([k, v]) => `${k}=${v}`);
    results.push({
      id: "R10a",
      title: "websocket upgrade response",
      status: "info",
      detail: `${statusLine}; PoP ${colo || "?"}; ${flagged.length ? `region-ish: ${flagged.join(" | ")}` : "no header names a region"}; headers: ${names.join(",")}`,
      measurements: { project_region: region, upgrade_status: statusLine, upgrade_pop: colo || "?", region_ish_headers: flagged.length, header_names: names.join(",") },
    });

    // R10b/R10c: local client.
    const local = await localWs(ctx, keys.anon, 20);
    const authRef: number[] = [];
    const edgeRef: number[] = [];
    await timed(`https://${ctx.apiHost}/auth/v1/health`, { apikey: keys.anon });
    for (let i = 0; i < 10; i++) {
      authRef.push(await timed(`https://${ctx.apiHost}/auth/v1/health`, { apikey: keys.anon }));
      edgeRef.push(await timed("https://www.cloudflare.com/cdn-cgi/trace"));
    }
    if (!local.connected || "error" in local) {
      results.push({ id: "R10b", title: "join reply", status: "fail", detail: `local websocket: ${JSON.stringify(local).slice(0, 200)}` });
    } else {
      results.push({
        id: "R10b",
        title: "Phoenix join reply and system messages",
        status: "info",
        detail: `join reply ${local.joinReply}; system messages after join: ${local.systems.length ? local.systems.join(" | ") : "none"}`,
        measurements: { join_reply: local.joinReply, system_messages: local.systems.join(" | ") || "none", connect_ms: local.connectMs, join_ms: local.joinMs },
      });
    }

    const rows: Array<[string, string, Record<string, unknown>]> = [];
    if (local.connected && !("error" in local)) {
      rows.push(["A this machine", "SIN/SG", { ...local, baselines: { edgeMedianMs: Math.round(median(edgeRef)), authHealthMedianMs: Math.round(median(authRef)) } }]);
    }
    for (const [label, pin] of [
      ["B function unpinned", undefined],
      [`C function x-region ${region}`, region],
    ] as const) {
      const v = await vantage(ctx, keys.anon, "ws", { n: "20" }, pin);
      rows.push([`${label} (ran in ${v.region || "?"}, SB_REGION ${v.env.SB_REGION || "?"})`, v.region, v.result]);
    }
    const m: Record<string, string | number> = { project_region: region };
    const parts: string[] = [];
    for (const [label, , r] of rows) {
      const b = (r.baselines ?? {}) as Record<string, number>;
      const key = label.split(" ")[0]!;
      m[`${key}_vantage`] = label;
      m[`${key}_connect_ms`] = String(r.connectMs ?? "?");
      m[`${key}_ack_median_ms`] = String(r.ackMedianMs ?? "?");
      m[`${key}_ack_min_max_ms`] = `${r.ackMinMs ?? "?"}-${r.ackMaxMs ?? "?"}`;
      m[`${key}_edge_only_median_ms`] = String(b.edgeMedianMs ?? "?");
      m[`${key}_auth_health_median_ms`] = String(b.authHealthMedianMs ?? "?");
      parts.push(`${label}: ack ${r.ackMedianMs ?? "?"} ms, edge-only ${b.edgeMedianMs ?? "?"} ms, auth ${b.authHealthMedianMs ?? "?"} ms`);
    }
    results.push({
      id: "R10c",
      title: "broadcast ack round trip vs edge-only and Auth references",
      status: "info",
      detail: parts.join("; "),
      measurements: m,
    });

    // R10d: the same measurement pinned to other Edge regions. The ack is local
    // to whichever Realtime node answers, so the region whose ack is lowest is
    // the one nearest that node. Still latency, still an inference.
    const matrix: Array<{ pin: string; ack: number; edge: number; auth: number; ranIn: string }> = [];
    for (const pin of ["ap-northeast-1", "ap-southeast-1", "ap-south-1", "eu-central-1", "us-east-1"]) {
      const v = await vantage(ctx, keys.anon, "ws", { n: "20" }, pin);
      const b = (v.result.baselines ?? {}) as Record<string, number>;
      matrix.push({
        pin,
        ranIn: v.region || "?",
        ack: Number(v.result.ackMedianMs ?? -1),
        edge: b.edgeMedianMs ?? -1,
        auth: b.authHealthMedianMs ?? -1,
      });
    }
    const dm: Record<string, string | number> = { project_region: region };
    for (const r of matrix) dm[`pin_${r.pin}`] = `ran in ${r.ranIn}: ack ${r.ack} ms, edge-only ${r.edge} ms, auth health ${r.auth} ms`;
    results.push({
      id: "R10d",
      title: "broadcast ack from Edge Functions pinned to other regions",
      status: "info",
      detail: matrix.map((r) => `${r.pin} (ran in ${r.ranIn}): ack ${r.ack} ms vs edge-only ${r.edge} ms`).join("; "),
      measurements: dm,
    });

    // R10e: calibration. Round trips from the Seoul-pinned and Tokyo-pinned
    // functions to each AWS region's public DynamoDB /ping endpoint, so the
    // ack figures above can be read against known distances.
    const cal: Record<string, string | number> = { project_region: region };
    const calParts: string[] = [];
    for (const pin of [region, "ap-northeast-1", "ap-southeast-1"]) {
      const v = await vantage(ctx, keys.anon, "awsping", {}, pin);
      const r = v.result as Record<string, number>;
      const row = Object.entries(r).map(([k, ms]) => `${k} ${ms}`).join(", ");
      cal[`from_${pin}`] = `ran in ${v.region || "?"}: ${row}`;
      calParts.push(`from ${pin}: ${row}`);
    }
    results.push({
      id: "R10e",
      title: "calibration: round trip (ms) from pinned Edge regions to AWS regions' DynamoDB /ping",
      status: "info",
      detail: calParts.join(" || "),
      measurements: cal,
    });
    return results;
  },
};
export default mod;
