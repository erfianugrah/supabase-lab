import { describe, expect, test } from "bun:test";
import { lat, maxOf, ms, pct, perSecond, recovery, sec, sentIn, slowThreshold, statusCounts, summarize, triple, type Rec } from "./stats";

const r = (kind: "rest" | "pool", sent: number, end: number, status = "200"): Rec => ({ kind, sent, end, ok: status === "200", status });

describe("pct", () => {
  test("nearest rank", () => {
    const xs = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    expect(pct(xs, 50)).toBe(5);
    expect(pct(xs, 95)).toBe(10);
    expect(pct(xs, 100)).toBe(10);
    expect(pct([7], 5)).toBe(7);
  });
  test("empty is NaN", () => {
    expect(Number.isNaN(pct([], 50))).toBe(true);
  });
});

describe("summarize and statusCounts", () => {
  const rs = [r("rest", 0, 10), r("rest", 1, 21), r("rest", 2, 3002, "503 PGRST003"), r("rest", 3, 13)];
  test("counts, percentiles and max", () => {
    const s = summarize(rs);
    expect(s.n).toBe(4);
    expect(s.ok).toBe(3);
    expect(s.p50).toBe(10); // latencies 10, 20, 3000, 10: nearest-rank 50th of four is the second smallest
    expect(s.max).toBe(3000);
  });
  test("statuses most frequent first", () => {
    expect(statusCounts(rs)).toBe("200:3 503 PGRST003:1");
    expect(statusCounts([])).toBe("(none)");
  });
  test("an empty set has NaN percentiles that render as n/a", () => {
    const s = summarize([]);
    expect(ms(s.p95)).toBe("n/a");
    expect(sec(s.max)).toBe("n/a");
  });
});

describe("sentIn", () => {
  test("filters by kind and send time, end-exclusive", () => {
    const rs = [r("rest", 0, 5), r("rest", 1000, 1005), r("pool", 1000, 1005), r("rest", 2000, 2005)];
    expect(sentIn(rs, "rest", 0, 2000).length).toBe(2);
    expect(sentIn(rs, "pool", 0, 2000).length).toBe(1);
  });
});

describe("slowThreshold", () => {
  test("three times the p95 or p95 + 100 ms, never below the 1500 ms floor", () => {
    expect(slowThreshold(2)).toBe(1500);
    expect(slowThreshold(100)).toBe(1500);
    expect(slowThreshold(600)).toBe(1800);
    expect(slowThreshold(Number.NaN)).toBe(1500);
  });
});

describe("recovery", () => {
  const thr = 200;
  test("no bad request after the end means zero", () => {
    const rs = [r("rest", 0, 10), r("rest", 9000, 9010), r("rest", 11000, 11010)];
    const x = recovery(rs, "rest", 10_000, thr, 20_000);
    expect(x.badSentAfter).toBe(0);
    expect(x.lastBadSentS).toBe(0);
    expect(x.lastBadEndS).toBe(0);
    expect(x.badInTail).toBe(0);
    expect(x.errSentAfter).toBe(0);
    expect(x.lastErrSentS).toBe(0);
    expect(x.errInTail).toBe(0);
  });
  test("the last bad request sent and ended after the end", () => {
    const rs = [
      r("rest", 8000, 15_000, "503 PGRST003"), // sent before the end, ended 5 s after it
      r("rest", 10_500, 12_000), // slow, sent after the end
      r("rest", 13_000, 13_010), // fine
      r("pool", 10_900, 30_000, "timeout"), // other kind, ignored
    ];
    const x = recovery(rs, "rest", 10_000, thr, 40_000);
    expect(x.badSentAfter).toBe(1);
    expect(x.lastBadSentS).toBe(0.5);
    expect(x.lastBadEndS).toBe(5);
    expect(x.badInTail).toBe(0);
    expect(x.errSentAfter).toBe(0); // the failed one was sent before the end
  });
  test("failures after the end are counted without a latency threshold", () => {
    const rs = [r("rest", 10_100, 10_110, "503 PGRST002"), r("rest", 12_400, 12_410, "503 PGRST002"), r("rest", 13_000, 13_010), r("rest", 39_000, 39_010, "503 PGRST002")];
    const x = recovery(rs, "rest", 10_000, 1500, 40_000);
    expect(x.errSentAfter).toBe(3);
    expect(x.lastErrSentS).toBe(29);
    expect(x.errInTail).toBe(1);
    expect(x.badSentAfter).toBe(3);
  });
  test("a bad request in the final tail marks a run that ended before recovery", () => {
    const rs = [r("pool", 35_000, 35_005, "pg 57014")];
    expect(recovery(rs, "pool", 10_000, thr, 40_000).badInTail).toBe(1);
  });
});

describe("perSecond", () => {
  test("rows by send time and end time", () => {
    const rs = [r("rest", 1000, 1100), r("rest", 1500, 2600, "503 PGRST003"), r("rest", 2100, 2150)];
    const rows = perSecond(rs, "rest", 0, 1, 4);
    expect(rows.map((x) => x.sent)).toEqual([2, 1, 0]);
    expect(rows.map((x) => x.okEnd)).toEqual([1, 1, 0]);
    expect(rows.map((x) => x.errEnd)).toEqual([0, 1, 0]); // the 503 ended at 2600, in second 2
    expect(rows[0]!.p95).toBe(1100);
    expect(Number.isNaN(rows[2]!.p95)).toBe(true);
  });
  test("a negative origin offset works", () => {
    const rows = perSecond([r("rest", 500, 510)], "rest", 1000, -1, 0);
    expect(rows[0]!.s).toBe(-1);
    expect(rows[0]!.sent).toBe(1);
  });
});

describe("small helpers", () => {
  test("maxOf ignores undefined and NaN", () => {
    expect(maxOf([{ a: 1 }, { a: undefined }, { a: Number.NaN }, { a: 7 }], (x) => x.a)).toBe(7);
    expect(maxOf([], () => 1)).toBe(0);
  });
  test("triple and lat", () => {
    expect(triple([1, "n/a", 3])).toBe("1 / n/a / 3");
    expect(lat(r("rest", 5, 12))).toBe(7);
  });
});
