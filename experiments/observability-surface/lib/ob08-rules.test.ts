import { describe, expect, test } from "bun:test";
import { BUCKET_MS, advisorPredicts, detectionVerdict, type HourCounts } from "./ob08-rules";

const h = (responses: number, server_errors: number): HourCounts => ({ events: responses, responses, server_errors, access_failures: 0, unknown_status: 0 });

describe("detectionVerdict", () => {
  test("load A shape: 25 of 1225 after a clean hour is a finding", () => {
    expect(detectionVerdict(h(1225, 25), h(300, 0)).outcome).toBe("finding");
  });
  test("load B shape: 10 errors is clear on count even at 5%", () => {
    const v = detectionVerdict(h(200, 10), h(1225, 25));
    expect(v.outcome).toBe("clear");
    expect(v.reason).toContain("count 10");
  });
  test("load C shape: 99 responses is unable to assess even with 25 errors", () => {
    const v = detectionVerdict(h(99, 25), h(1000, 0));
    expect(v.outcome).toBe("unable to assess");
    expect(v.reason).toContain("99");
  });
  test("preceding hour under 100 responses is unable to assess", () => {
    expect(detectionVerdict(h(1000, 50), h(99, 0)).outcome).toBe("unable to assess");
  });
  test("rate under 1% is clear", () => {
    expect(detectionVerdict(h(3000, 25), h(300, 0)).outcome).toBe("clear");
  });
  test("rate under twice the preceding rate is clear", () => {
    const v = detectionVerdict(h(1000, 30), h(1000, 20));
    expect(v.outcome).toBe("clear");
    expect(v.reason).toContain("2x");
  });
  test("exactly twice the preceding rate is a finding", () => {
    expect(detectionVerdict(h(1000, 40), h(1000, 20)).outcome).toBe("finding");
  });
  test("missing source row or no valid status is unable to assess", () => {
    expect(detectionVerdict(undefined, h(300, 0)).outcome).toBe("unable to assess");
    expect(detectionVerdict(h(0, 0), h(300, 0)).outcome).toBe("unable to assess");
  });
});

describe("advisorPredicts", () => {
  const t0 = 1_800_000_000_000 - (1_800_000_000_000 % BUCKET_MS);
  test("five in each of two consecutive buckets fires at the second bucket", () => {
    const fails = [...Array(5)].map((_, i) => t0 + i * 1000).concat([...Array(5)].map((_, i) => t0 + BUCKET_MS + i * 1000));
    expect(advisorPredicts(fails)).toBe(t0 + BUCKET_MS);
  });
  test("four per bucket never fires", () => {
    const fails = [...Array(12)].flatMap((_, b) => [...Array(4)].map((_, i) => t0 + b * BUCKET_MS + i * 1000));
    expect(advisorPredicts(fails)).toBe(-1);
  });
  test("five in two non-adjacent buckets does not fire", () => {
    const fails = [...Array(5)].map((_, i) => t0 + i * 1000).concat([...Array(5)].map((_, i) => t0 + 2 * BUCKET_MS + i * 1000));
    expect(advisorPredicts(fails)).toBe(-1);
  });
});
