import { describe, expect, test } from "bun:test";
import { headerFacts, parseProbe, summariseCold } from "./cold";

describe("headerFacts", () => {
  test("keeps names, values of routing headers, presence only for ids", () => {
    const h = new Headers({
      "content-type": "application/json",
      "x-served-by": "supabase-edge-runtime",
      "x-sb-edge-region": "ap-northeast-1",
      "sb-gateway-version": "1",
      server: "cloudflare",
      "x-deno-execution-id": "abc-123",
      "cf-ray": "9abc-SIN",
      "x-request-id": "r1",
    });
    const f = headerFacts(h);
    expect(f.names).toContain("x-deno-execution-id");
    expect(f.values["x-served-by"]).toBe("supabase-edge-runtime");
    expect(f.values["server"]).toBe("cloudflare");
    expect(f.values["sb-gateway-version"]).toBe("1");
    expect(f.values["content-type"]).toBeUndefined();
    expect(f.presenceOnly).toEqual(expect.arrayContaining(["x-deno-execution-id", "cf-ray", "x-request-id"]));
    expect(JSON.stringify(f.values)).not.toContain("abc-123");
  });
});

describe("parseProbe", () => {
  test("reads wid, age and runtime", () => {
    const p = parseProbe('{"ok":true,"wid":"a1","age_ms":5,"runtime":{"deno":"supabase-edge-runtime-1.79.1 (compatible with Deno v2.1.4)"},"env_names":["SB_REGION"]}');
    expect(p).toMatchObject({ wid: "a1", ageMs: 5, envNames: "SB_REGION" });
    expect(p?.denoVersion).toContain("1.79.1");
  });
  test("null on other bodies", () => {
    expect(parseProbe("<html>")).toBeNull();
    expect(parseProbe('{"ok":true}')).toBeNull();
  });
});

describe("summariseCold", () => {
  test("counts new workers across calls and fresh ages; non-200 excluded", () => {
    const seen = new Set<string>();
    const a = summariseCold(
      [
        { status: 200, ms: 300, wid: "a", ageMs: 4 },
        { status: 200, ms: 100, wid: "a", ageMs: 70_000 },
        { status: 503, ms: 50, wid: "", ageMs: -1 },
        { status: 200, ms: 200, wid: "b", ageMs: 2 },
      ],
      seen,
      1000,
    );
    expect(a).toMatchObject({ n: 4, ok: 3, newWorker: 2, fresh: 2, max: 300, p50: 200 });
    const b = summariseCold([{ status: 200, ms: 90, wid: "b", ageMs: 60_000 }], seen, 1000);
    expect(b.newWorker).toBe(0);
  });
});
