import { describe, expect, test } from "bun:test";
import { diff, digest, summarise, type Sample } from "./ot";

const s = (t: number, ok: boolean, why?: string): Sample => ({ t, ok, why });

describe("summarise", () => {
  test("all ok has no outage", () => {
    const r = summarise([s(0, true), s(250, true), s(500, true)]);
    expect(r).toMatchObject({ samples: 3, failures: 0, longestOutageMs: 0, failuresInWindow: 0 });
  });
  test("a run of failures is measured to the next success", () => {
    const r = summarise([s(0, true), s(250, false, "521"), s(500, false, "521"), s(750, true)]);
    expect(r.failures).toBe(2);
    expect(r.longestOutageMs).toBe(500);
    expect(r.reasons).toEqual(["521 x2"]);
  });
  test("a trailing failure run ends at the last sample", () => {
    const r = summarise([s(0, true), s(100, false, "x"), s(400, false, "x")]);
    expect(r.longestOutageMs).toBe(300);
  });
  test("window counts only failures inside it, input order irrelevant", () => {
    const r = summarise([s(900, false, "a"), s(100, false, "b"), s(500, true)], 800, 1000);
    expect(r.failures).toBe(2);
    expect(r.failuresInWindow).toBe(1);
  });
});

describe("diff", () => {
  test("separates expected changes from unexpected ones and missing keys", () => {
    const d = diff({ org: "a", size: "small", only_before: "1" }, { org: "b", size: "medium", only_after: "2" }, ["org"]);
    expect(d.expectedChanged).toEqual(["org"]);
    expect(d.changed).toEqual(["size"]);
    expect(d.missing).toEqual(["only_after", "only_before"]);
  });
});

describe("digest", () => {
  test("is stable, short and empty for empty", () => {
    expect(digest("abc")).toBe(digest("abc"));
    expect(digest("abc")).toHaveLength(12);
    expect(digest("")).toBe("");
  });
});
