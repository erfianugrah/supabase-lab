import { describe, expect, test } from "bun:test";
import { PG_IMAGE, VERSIONS, selectVersions } from "./versions";
import { bodyCode, countOccurrences, hasqlTransactionVersions, flatFrom, median, perItem, perSecond, range, replyCell, stillGrowing, verdict } from "./measure";

describe("counting", () => {
  test("occurrences do not overlap and an empty needle counts nothing", () => {
    expect(countOccurrences("ERROR:  try again\nERROR:  try again\n", "ERROR:  try again")).toBe(2);
    expect(countOccurrences("aaaa", "aa")).toBe(2);
    expect(countOccurrences("abc", "")).toBe(0);
  });
  test("median and range", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
    expect(Number.isNaN(median([]))).toBe(true);
    expect(range([5, 5])).toBe("5");
    expect(range([5, 9, 7])).toBe("5-9");
    expect(range([])).toBe("(none)");
    expect(range([1.25, 2.5], 1)).toBe("1.3-2.5");
  });
  test("rates and per-item sizes", () => {
    expect(perSecond(1000, 2000)).toBe(500);
    expect(perSecond(1, 0)).toBeNull();
    expect(perItem(805, 1)).toBe(805);
    expect(perItem(1000, 3)).toBe(333.3);
    expect(perItem(1000, 0)).toBeNull();
    expect(perItem(12051, 93289, 3)).toBe(0.129);
  });
});

describe("series", () => {
  test("stillGrowing needs a rise between the first and the last sample", () => {
    expect(stillGrowing([10, 20, 30])).toBe(true);
    expect(stillGrowing([10, 10, 10])).toBe(false);
    expect(stillGrowing([10])).toBe(false);
  });
  test("flatFrom names the sample after which the counter never moves", () => {
    expect(flatFrom([1, 2, 3, 3, 3])).toBe(2);
    expect(flatFrom([1, 2, 3, 4])).toBe(-1);
    expect(flatFrom([5, 5, 5])).toBe(0);
    expect(flatFrom([5])).toBe(-1);
  });
});

describe("replies", () => {
  test("the code of a PostgREST error body, and nothing for other bodies", () => {
    expect(bodyCode('{"code":"40001","message":"try again","details":null,"hint":null}')).toBe("40001");
    expect(bodyCode("upstream request timeout")).toBe("");
    expect(bodyCode('{"code":402}')).toBe("");
    expect(bodyCode(undefined)).toBe("");
  });
  test("cells", () => {
    expect(replyCell({ kind: "client_timeout", ms: 5001.4 })).toBe("client timeout after 5001 ms");
    expect(replyCell({ kind: "response", status: 500, body: '{"code":"40001"}', ms: 12.2 })).toBe("HTTP 500 code 40001 after 12 ms");
    expect(replyCell({ kind: "response", status: 200, body: "[1]", ms: 3 })).toBe("HTTP 200 after 3 ms");
    expect(replyCell({ kind: "error", ms: 7 })).toBe("transport error after 7 ms");
  });
  test("verdict", () => {
    expect(verdict([], "ok")).toEqual({ status: "pass", detail: "ok" });
    expect(verdict(["a", "b"], "ok").status).toBe("fail");
  });
});

describe("binary strings", () => {
  test("hasql-transaction versions are read once each, in order", () => {
    const text = "x hasql-transaction-1.0.1.4-2yucyRAA9aLAYp42yWBCQF y hasql-transaction-1.0.1.4-abc hasql-pool-1.0.1 hasql-transaction-1.2.1";
    expect(hasqlTransactionVersions(text)).toEqual(["1.0.1.4", "1.2.1"]);
    expect(hasqlTransactionVersions("nothing here")).toEqual([]);
  });
});

describe("version table", () => {
  test("every image is pinned by a sha256 digest and the versions are distinct", () => {
    expect(PG_IMAGE).toMatch(/@sha256:[0-9a-f]{64}$/);
    for (const v of VERSIONS) expect(v.ref).toMatch(/^postgrest\/postgrest@sha256:[0-9a-f]{64}$/);
    expect(new Set(VERSIONS.map((v) => v.v)).size).toBe(VERSIONS.length);
  });
  test("hasql-transaction 1.2 is what ships from 16.0, the 1.0 line before", () => {
    for (const v of VERSIONS) expect(v.hasqlTransaction).toBe(Number(v.v.split(".")[0]) < 16 ? "1.0.1.4" : "1.2.1");
  });
  test("the source-derived expectation flips at 16.0", () => {
    for (const v of VERSIONS) expect(v.retriesOn40001).toBe(Number(v.v.split(".")[0]) < 16);
  });
  test("RS_VERSIONS narrows the run, unknown names select nothing", () => {
    expect(selectVersions("14.18,16.6").map((x) => x.v)).toEqual(["14.18", "16.6"]);
    expect(selectVersions("9.9").length).toBe(0);
    expect(selectVersions(undefined).length).toBe(VERSIONS.length);
  });
});
