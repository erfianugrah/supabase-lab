import { describe, expect, test } from "bun:test";
import { numbersIn, renderFacts } from "./facts";
import type { RunArtifact } from "./types";

const run: RunArtifact = {
  startedAt: "2026-09-02T09:29:16.401Z",
  finishedAt: "2026-09-02T09:42:47.000Z",
  where: "local",
  region: "ap-southeast-1",
  ref: "abcdefghijklmnopqrst",
  experiment: "edge-function-limits",
  labCommit: "b761805",
  toolVersions: { bun: "1.3.14" },
  results: [
    {
      id: "EF10b",
      title: "one minute at concurrency 100, depth 2",
      status: "info",
      detail: "59562 chains in 65 s = 110607 nested calls/min",
      measurements: { chains: 59562, nested_calls: 119124, nested_per_minute: 110607, first_refusal: 'outer 429: {"code":"RATE_LIMIT_EXCEEDED"} | retry' },
    },
    { id: "EF10z", title: "cleanup", status: "pass", detail: "deleted 1", measurements: { deleted: 1 } },
    { id: "EF09b", title: "450 s stream", status: "pass", measurements: { last_tick_s: 395, ticks: 79 } },
  ],
};

describe("renderFacts", () => {
  test("one table per result, measurements verbatim, pipes escaped, ref never printed", () => {
    const md = renderFacts(run);
    expect(md).toContain("## EF10b - one minute at concurrency 100, depth 2 (info)");
    expect(md).toContain("| nested_per_minute | 110607 |");
    expect(md).toContain('{"code":"RATE_LIMIT_EXCEEDED"} \\| retry');
    expect(md).toContain("detail: 59562 chains in 65 s");
    expect(md).not.toContain("abcdefghijklmnopqrst");
  });

  test("--only selects by id or id prefix, case-insensitively", () => {
    const md = renderFacts(run, { only: ["ef10"] });
    expect(md).toContain("## EF10b");
    expect(md).toContain("## EF10z");
    expect(md).not.toContain("## EF09b");
    expect(renderFacts(run, { only: ["EF09b"] })).not.toContain("EF10");
  });

  test("an empty selection says so rather than rendering nothing", () => {
    expect(renderFacts(run, { only: ["ZZ99"] })).toContain("_no results matched_");
  });
});

describe("region in the facts header", () => {
  test("without projectRegion the header says the region is the harness setting", () => {
    expect(renderFacts(run)).toContain("harness region ap-southeast-1 (not read from the project)");
  });

  test("with projectRegion the header names the project's region", () => {
    const md = renderFacts({ ...run, projectRegion: "eu-central-1" });
    expect(md).toContain("region eu-central-1 (read from the project)");
    expect(md).not.toContain("harness region");
  });
});

describe("numbersIn", () => {
  test("collects every number in measurements, detail and evidence with separators stripped", () => {
    const n = numbersIn(run);
    expect(n.has("110607")).toBe(true);
    expect(n.has("119124")).toBe(true);
    expect(n.has("395")).toBe(true);
    expect(n.has("429")).toBe(true);
    // the figure a reviewer caught as wrong is absent, which is the point
    expect(n.has("12022")).toBe(false);
  });

  test("indexes durationMs and the result title, which write-ups quote", () => {
    const withDuration: RunArtifact = {
      ...run,
      results: [
        { id: "DC01", title: "pgnet receiver 4.5 s over 12,000 calls", status: "pass", durationMs: 419046, measurements: {} },
        { id: "DC99", title: "cleanup", status: "pass", durationMs: 1398 },
      ],
    };
    const n = numbersIn(withDuration);
    for (const want of ["419046", "1398", "4.5", "12000"]) expect(n.has(want)).toBe(true);
    expect(numbersIn(withDuration, ["DC99"]).has("419046")).toBe(false);
  });

  test("a comma list in a measurement yields its items, a grouping one figure", () => {
    const listy: RunArtifact = {
      ...run,
      results: [{ id: "RW01", title: "retries", status: "pass", measurements: { gaps: "2000,2000,2000", rates: "11,12.8,11.5", sent: "12,019" } }],
    };
    const n = numbersIn(listy);
    for (const want of ["2000", "11", "12.8", "11.5", "12019"]) expect(n.has(want)).toBe(true);
    expect(n.has("200020002000")).toBe(false);
    expect(n.has("1112.8")).toBe(false);
  });

  test("scopes to the selected ids", () => {
    expect(numbersIn(run, ["EF09"]).has("110607")).toBe(false);
    expect(numbersIn(run, ["EF09"]).has("395")).toBe(true);
  });
});
