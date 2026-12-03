import { describe, expect, test } from "bun:test";
import { betweenLabels, ledgerLine, parseRange, pickTarget, placeTarget, summariseWindows, survivorLine, survivors, windowMove, type LedgerRow, type WindowView } from "./par";

describe("pickTarget", () => {
  test("a whole second in the middle, at least the margin from both markers", () => {
    expect(pickTarget(1000.2, 1030.8)).toBe(1015);
    const t = pickTarget(1000.2, 1030.8)!;
    expect(t - 1000.2).toBeGreaterThanOrEqual(3);
    expect(1030.8 - t).toBeGreaterThanOrEqual(3);
  });
  test("null when the gap cannot hold the margin on both sides", () => {
    expect(pickTarget(1000, 1005)).toBeNull();
    expect(pickTarget(1000, 1006)).toBe(1003);
  });
  test("a larger margin narrows the usable gap", () => {
    expect(pickTarget(1000, 1010, 6)).toBeNull();
    expect(pickTarget(1000, 1012, 6)).toBe(1006);
  });
});

describe("betweenLabels", () => {
  const ms = [
    { label: "c", unix: 30 },
    { label: "a", unix: 10 },
    { label: "b", unix: 20 },
  ];
  test("the neighbours whatever the input order", () => {
    expect(betweenLabels(25, ms)).toEqual({ before: "b", after: "c" });
  });
  test("outside the list", () => {
    expect(betweenLabels(5, ms)).toEqual({ before: "(none)", after: "a" });
    expect(betweenLabels(99, ms)).toEqual({ before: "c", after: "(none)" });
  });
});

describe("parseRange", () => {
  test("the platform's refusal text (RP02c)", () => {
    expect(parseRange('{"message":"Recovery time target must be within range: 1767000000 <= t <= 1767003600"}')).toEqual({ earliest: 1767000000, latest: 1767003600 });
  });
  test("any other text is not a range", () => {
    expect(parseRange("This endpoint is unavailable at the moment")).toBeNull();
    expect(parseRange("PITR is not enabled for this project.")).toBeNull();
  });
});

describe("placeTarget and windowMove", () => {
  test("against the quoted window", () => {
    const w = { earliest: 100, latest: 200 };
    expect(placeTarget(99, w)).toBe("before the window");
    expect(placeTarget(100, w)).toBe("inside the window");
    expect(placeTarget(200, w)).toBe("inside the window");
    expect(placeTarget(201, w)).toBe("after the window");
    expect(placeTarget(150, { earliest: null, latest: 200 })).toBe("no window quoted");
  });
  test("how the ends moved", () => {
    const a: WindowView = { earliest: 100, latest: 200, pitr: true, physicalBackups: 0 };
    const b: WindowView = { earliest: 130, latest: 190, pitr: true, physicalBackups: 1 };
    expect(windowMove(a, b)).toEqual({ earliest: 30, latest: -10 });
    expect(windowMove(a, { ...b, latest: null })).toEqual({ earliest: 30, latest: "n/a" });
  });
});

describe("survivors", () => {
  test("kept and lost keep write order, an unexpected label is reported", () => {
    expect(survivors(["p1", "p2", "x"], ["p1", "p2", "p3", "p4"])).toEqual({ kept: ["p1", "p2"], lost: ["p3", "p4"], unplanned: ["x"] });
  });
  test("a one-line form", () => {
    expect(survivorLine({ kept: ["p1"], lost: [], unplanned: [] })).toBe("kept [p1] lost [-]");
    expect(survivorLine({ kept: [], lost: ["p1"], unplanned: ["z"] })).toBe("kept [-] lost [p1] unplanned [z]");
  });
});

describe("ledgerLine", () => {
  test("carries the target, its neighbours, the answer and what survived", () => {
    const r: LedgerRow = {
      n: 2,
      arm: "gap",
      target: 1016,
      between: "p3 and p4",
      placement: "inside the window",
      http: 400,
      body: "Recovery time target must be within range",
      attempts: 1,
      windowBefore: "100..200",
      windowAfter: "100..200",
      survivors: "kept [p1,p2] lost [p3,p4]",
    };
    expect(ledgerLine(r)).toBe(
      "#2 gap: target 1016 (between p3 and p4; inside the window quoted at the call 100..200) -> HTTP 400 Recovery time target must be within range; window after 100..200; kept [p1,p2] lost [p3,p4]",
    );
  });
});

describe("summariseWindows", () => {
  const w = (earliest: number | null, latest: number | null, physicalBackups = 0): WindowView => ({ earliest, latest, pitr: true, physicalBackups });
  const series = [
    { atUnix: 1000, view: w(100, 900) },
    { atUnix: 1060, view: w(100, 900) },
    { atUnix: 1120, view: w(100, 1020, 1) },
    { atUnix: 1180, view: w(null, null) },
    { atUnix: 1240, view: w(160, 1020) },
  ];
  test("moves of each end are counted across an unquoted reading", () => {
    const s = summariseWindows(series);
    expect(s.samples).toBe(5);
    expect(s.quoted).toBe(4);
    expect(s.latestMoves).toBe(1);
    expect(s.earliestMoves).toBe(1);
  });
  test("the upper bound's age at the read and the window width", () => {
    const s = summariseWindows(series);
    expect(s.latestAgeMax).toBe(220);
    expect(s.latestAgeP50).toBe(100);
    expect(s.widthMin).toBe(800);
    expect(s.widthMax).toBe(920);
    expect(s.physicalMax).toBe(1);
  });
  test("no quoted reading", () => {
    expect(summariseWindows([{ atUnix: 1, view: w(null, null) }])).toMatchObject({ quoted: 0, latestAgeMax: "n/a", widthMin: "n/a" });
  });
});
