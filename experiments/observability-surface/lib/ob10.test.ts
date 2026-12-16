import { describe, expect, test } from "bun:test";
import { bySource, firstN, parseCliOutput } from "./ob10";

describe("parseCliOutput", () => {
  test("bare array", () => {
    const p = parseCliOutput('[{"n":3}]');
    expect(p.shape).toBe("array");
    expect(firstN(p.rows)).toBe("3");
  });
  test("envelope one level down", () => {
    const p = parseCliOutput('{"result":[{"a":1},{"a":2}],"warning":null}');
    expect(p.shape).toBe("object:result");
    expect(p.rows.length).toBe(2);
    expect(p.bodyKeys).toBe("result,warning");
  });
  test("envelope two levels down", () => {
    const p = parseCliOutput('{"untrusted":true,"data":{"rows":[{"n":7}]}}');
    expect(p.shape).toBe("object:data.rows");
    expect(firstN(p.rows)).toBe("7");
  });
  test("object with no rows", () => {
    expect(parseCliOutput('{"error":"bad"}').shape).toBe("object:none");
  });
  test("ndjson events", () => {
    const p = parseCliOutput('{"type":"row","x":1}\n{"type":"row","x":2}\n');
    expect(p.shape).toBe("ndjson");
    expect(p.rows.length).toBe(2);
  });
  test("plain text and empty", () => {
    expect(parseCliOutput("timestamp  message\nfoo").shape).toBe("text");
    expect(parseCliOutput("  ").shape).toBe("empty");
  });
});

test("bySource sorts source=n pairs", () => {
  expect(bySource([{ source: "edge_logs", n: 2 }, { source: "auth_logs", n: 1 }])).toBe("auth_logs=1 edge_logs=2");
});
