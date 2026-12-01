import { describe, expect, test } from "bun:test";
import { circuitVerdict, routerArgs, startTaps } from "./router";
import { nodePort, tapPort, type Rig } from "./rig";

const rig: Rig = { workDir: "/w", routerDir: "/r", basePort: 38300 };

describe("routerArgs", () => {
  const a = routerArgs(rig, "k-123", "/p");
  test("runs `bun run dev` with the listen address, the port and a private persist dir", () => {
    expect(a.slice(0, 3)).toEqual(["bun", "run", "dev"]);
    expect(a[a.indexOf("--ip") + 1]).toBe("127.0.0.1");
    expect(a[a.indexOf("--port") + 1]).toBe("38500");
    expect(a[a.indexOf("--persist-to") + 1]).toBe("/p");
  });
  test("primary is node a's tap and the replica list holds b and c only", () => {
    const vars = a.slice(a.indexOf("--var") + 1);
    expect(vars).toContain(`PRIMARY_ORIGIN:http://127.0.0.1:${tapPort(rig, "a")}`);
    expect(vars).toContain(`REPLICA_ORIGINS:http://127.0.0.1:${tapPort(rig, "b")},http://127.0.0.1:${tapPort(rig, "c")}`);
  });
  test("nothing pins or merges requests, and the control plane is on for /__admin/metrics", () => {
    for (const v of ["READ_YOUR_WRITES_MS:0", "COLLAPSE_ENABLED:false", "RATE_LIMIT_ENABLED:false", "CONTROL_PLANE_ENABLED:true", "ADMIN_KEY:k-123"]) expect(a).toContain(v);
  });
});

describe("circuitVerdict", () => {
  test("closed when every origin is closed with no failures", () => {
    expect(circuitVerdict({ "http://127.0.0.1:38401": { state: "closed", failures: 0, requests: 150 } })).toBe("closed");
  });
  test("names an open circuit or a recorded failure, and a missing endpoint", () => {
    expect(circuitVerdict({ "http://127.0.0.1:38401": { state: "open", failures: 3, requests: 9 } })).toBe("NOT closed: :38401 open failures 3");
    expect(circuitVerdict({ "http://127.0.0.1:38402": { state: "closed", failures: 1, requests: 9 } })).toContain("failures 1");
    expect(circuitVerdict(null)).toBe("no metrics");
  });
});

describe("taps", () => {
  test("strip /rest/v1, forward method, query and body to the right node, and stamp x-rc-node", async () => {
    const seen: { node: string; method: string; url: string; body: string; auth: string }[] = [];
    const nodes = (["a", "b"] as const).map((n) =>
      Bun.serve({
        hostname: "127.0.0.1",
        port: nodePort(rig, "16.6", n),
        async fetch(req) {
          seen.push({ node: n, method: req.method, url: new URL(req.url).pathname + new URL(req.url).search, body: await req.text(), auth: req.headers.get("authorization") ?? "" });
          return req.method === "POST" ? new Response(null, { status: 201 }) : Response.json([{ id: 1 }]);
        },
      }),
    );
    const taps = startTaps(rig);
    try {
      const noTarget = await fetch(`http://127.0.0.1:${tapPort(rig, "a")}/rest/v1/items`);
      expect(noTarget.status).toBe(503);
      taps.retarget("16.6");
      const g = await fetch(`http://127.0.0.1:${tapPort(rig, "b")}/rest/v1/items?select=id&limit=1`, { headers: { authorization: "Bearer t" } });
      expect(g.status).toBe(200);
      expect(g.headers.get("x-rc-node")).toBe("b");
      const p = await fetch(`http://127.0.0.1:${tapPort(rig, "a")}/rest/v1/items`, { method: "POST", body: '{"note":"x"}', headers: { authorization: "Bearer t", "content-type": "application/json" } });
      expect(p.status).toBe(201);
      expect(p.headers.get("x-rc-node")).toBe("a");
      expect(seen).toEqual([
        { node: "b", method: "GET", url: "/items?select=id&limit=1", body: "", auth: "Bearer t" },
        { node: "a", method: "POST", url: "/items", body: '{"note":"x"}', auth: "Bearer t" },
      ]);
      // c has no stand-in: the tap says so rather than hanging
      const down = await fetch(`http://127.0.0.1:${tapPort(rig, "c")}/rest/v1/items`);
      expect(down.status).toBe(502);
      expect(down.headers.get("x-rc-node")).toBe("c");
    } finally {
      taps.stop();
      nodes.forEach((s) => s.stop(true));
    }
  });
});
