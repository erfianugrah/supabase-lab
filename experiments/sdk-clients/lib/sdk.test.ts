import { expect, test } from "bun:test";
import { clip, compact, fold, parseLines, venvLabel } from "./sdk";

test("parseLines keeps JSON object lines only", () => {
  const l = parseLines('noise\n{"id":"A","n":1}\n{"id":"B"\n  {"id":"C"}\n');
  expect(l.map((x) => x.id)).toEqual(["A", "C"]);
});

test("venvLabel is table-name safe", () => {
  expect(venvLabel("2.34.1")).toBe("2_34_1");
  expect(venvLabel("3.0.0a4")).toBe("3_0_0a4");
});

test("fold stringifies nested values and drops id/sdk", () => {
  expect(fold({ id: "x", sdk: "1", a: 2, b: { c: 1 }, d: "s" })).toEqual({ a: 2, b: '{"c":1}', d: "s" });
});

test("compact skips empties and clip redacts the ref", () => {
  expect(compact({ id: "x", a: "", b: 1, c: ["z"] })).toBe('b=1 c=["z"]');
  expect(clip("host abc.supabase.co", "abc", 50)).toBe("host <ref>.supabase.co");
});
