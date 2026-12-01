import { describe, expect, test } from "bun:test";
import { call, callMany, firstOk, histogram, refusals, share, startLoad, untilTrue, type Resp } from "./probe";

const r = (status: number, node = ""): Resp => ({ status, code: "", message: "", ms: 1, node, via: "", degraded: false });

describe("reductions", () => {
  const s = [
    { t: 0, status: 200 },
    { t: 20, status: 200 },
    { t: 40, status: 0 },
    { t: 60, status: 0 },
    { t: 80, status: 503 },
    { t: 100, status: 200 },
  ];
  test("firstOk finds the first 200 at or after a time", () => {
    expect(firstOk(s)).toBe(0);
    expect(firstOk(s, 41)).toBe(100);
    expect(firstOk(s, 101)).toBeNull();
  });
  test("refusals counts non-200s from a time, the window they span, and how many got no answer", () => {
    expect(refusals(s)).toEqual({ count: 3, windowMs: 40, noAnswer: 2, firstMs: 40, lastMs: 80 });
    expect(refusals(s, 70)).toEqual({ count: 1, windowMs: 0, noAnswer: 0, firstMs: 80, lastMs: 80 });
    expect(refusals([{ t: 0, status: 200 }])).toEqual({ count: 0, windowMs: 0, noAnswer: 0, firstMs: -1, lastMs: -1 });
  });
  test("histogram orders by status", () => {
    expect(histogram([r(401), r(200), r(401)])).toBe("200x1 401x2");
    expect(histogram([])).toBe("none");
  });
  test("share counts accepted statuses, overall or for one node", () => {
    const rs = [r(200, "b"), r(401, "b"), r(200, "c"), r(200, "c")];
    expect(share(rs, [200])).toBe("3/4");
    expect(share(rs, [200], "b")).toBe("1/2");
    expect(share(rs, [200, 401], "c")).toBe("2/2");
    expect(share(rs, [200], "a")).toBe("0/0");
  });
});

describe("untilTrue", () => {
  test("returns the elapsed time at the first true, to the poll interval", async () => {
    let n = 0;
    const ms = await untilTrue(async () => ++n >= 3, 1000, 20);
    expect(ms).toBeGreaterThanOrEqual(40);
    expect(ms).toBeLessThan(400);
  });
  test("-1 when the budget runs out", async () => {
    expect(await untilTrue(async () => false, 60, 20)).toBe(-1);
  });
});

// The HTTP half against a local server standing in for PostgREST.
describe("call and load against a stand-in server", () => {
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const auth = req.headers.get("authorization") ?? "";
      if (auth === "Bearer bad") return Response.json({ code: "PGRST301", message: "JWSError JWSInvalidSignature" }, { status: 401, headers: { "x-rc-node": "b", "x-pg-router-via": "replica" } });
      if (req.method === "POST") return new Response(null, { status: 201 });
      return Response.json([{ id: 1 }], { headers: { "x-pg-router-degraded": "1" } });
    },
  });
  const base = `http://127.0.0.1:${server.port}`;

  test("a refused token: status, PostgREST code, node and via headers", async () => {
    const x = await call(base, "GET", "/items", "bad");
    expect(x).toMatchObject({ status: 401, code: "PGRST301", node: "b", via: "replica", degraded: false });
    expect(x.message).toContain("JWSError");
  });
  test("a write and a read, and the degraded flag", async () => {
    expect((await call(base, "POST", "/items", "ok")).status).toBe(201);
    const g = await call(base, "GET", "/items", "ok");
    expect(g.status).toBe(200);
    expect(g.degraded).toBe(true);
  });
  test("nothing listening is status 0, not a throw", async () => {
    expect((await call("http://127.0.0.1:9", "GET", "/", "x", 500)).status).toBe(0);
  });
  test("callMany runs n calls", async () => {
    const out = await callMany(25, 5, () => call(base, "GET", "/items", "ok"));
    expect(out).toHaveLength(25);
    expect(out.every((x) => x.status === 200)).toBe(true);
  });
  test("startLoad samples at roughly the rate until stopped", async () => {
    const load = startLoad(base, "/items", "ok", 50);
    await Bun.sleep(300);
    await load.stop();
    expect(load.samples.length).toBeGreaterThanOrEqual(8);
    expect(load.samples.length).toBeLessThanOrEqual(20);
    expect(load.samples.every((x) => x.status === 200)).toBe(true);
    expect(load.samples[0]!.t).toBeLessThan(50);
    server.stop(true);
  });
});
