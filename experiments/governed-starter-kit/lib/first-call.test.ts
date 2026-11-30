import { describe, expect, test } from "bun:test";
import { assign, inWindow, mapAttr, normalise, summarise, tsMs } from "./first-call";

describe("mapAttr", () => {
  const raw = "{'function_id':'abc-1','execution_time_ms':'812','response.status_code':'200','event_type':'Boot'}";
  test("reads a key, including one with a dot", () => {
    expect(mapAttr(raw, "function_id")).toBe("abc-1");
    expect(mapAttr(raw, "response.status_code")).toBe("200");
  });
  test("absent key reads as empty", () => {
    expect(mapAttr(raw, "nope")).toBe("");
    expect(mapAttr(undefined, "x")).toBe("");
  });
  test("a key that is a suffix of another does not match it", () => {
    expect(mapAttr("{'xfunction_id':'a','function_id':'b'}", "function_id")).toBe("b");
  });
  test("double quotes and unquoted numbers", () => {
    expect(mapAttr('{"execution_time_ms":812,"a":"b"}', "execution_time_ms")).toBe("812");
    expect(mapAttr('{"a":"b"}', "a")).toBe("b");
  });
});

describe("tsMs", () => {
  test("space separator, microseconds, no zone -> UTC", () => {
    expect(tsMs("2026-10-26 01:02:03.456789")).toBe(Date.UTC(2026, 9, 26, 1, 2, 3, 456));
  });
  test("ISO with Z", () => {
    expect(tsMs("2026-10-26T01:02:03.000Z")).toBe(Date.UTC(2026, 9, 26, 1, 2, 3, 0));
  });
});

describe("normalise + summarise", () => {
  const ids = { "id-mock": "mock" as const, "id-fan": "fanout" as const };
  const rows = [
    { timestamp: "2026-10-26 00:00:01.000", source: "function_logs", event_message: "booted (time: 41ms)", attrs: "{'function_id':'id-mock','event_type':'Boot'}" },
    { timestamp: "2026-10-26 00:00:01.100", source: "function_logs", event_message: "booted (time: 120ms)", attrs: "{'function_id':'id-fan','event_type':'Boot'}" },
    { timestamp: "2026-10-26 00:00:02.000", source: "function_edge_logs", event_message: "GET | 200 | https://x.supabase.co/functions/v1/upstream-mock/feed", attrs: "{'execution_time_ms':'950','response.status_code':'200'}" },
    { timestamp: "2026-10-26 00:00:02.500", source: "function_edge_logs", event_message: "GET | 502 | https://x.supabase.co/functions/v1/fanout-api?refresh=1", attrs: "{'execution_time_ms':'2900','response.status_code':'502'}" },
    { timestamp: "2026-10-26 00:00:30.000", source: "function_edge_logs", event_message: "GET | 200 | https://x.supabase.co/functions/v1/upstream-mock/feed", attrs: "{'execution_time_ms':'200','response.status_code':'200'}" },
  ].map((r) => normalise(r, ids));

  test("attributes by id, then by slug in the URL", () => {
    expect(rows.map((r) => r.fn)).toEqual(["mock", "fanout", "mock", "fanout", "mock"]);
    expect(rows[0]!.bootMs).toBe(41);
    expect(rows[2]!.execMs).toBe(950);
  });

  test("window keeps only rows inside it, padded", () => {
    const w = { label: "a", start: Date.UTC(2026, 9, 26, 0, 0, 1, 500), end: Date.UTC(2026, 9, 26, 0, 0, 2, 600) };
    const got = inWindow(rows, w);
    expect(got.length).toBe(4);
    const s = summarise(got);
    expect(s.mock_edge_rows).toBe(1);
    expect(s.mock_exec_ms).toBe("950");
    expect(s.fanout_edge_status).toBe("502");
    expect(s.mock_boots).toBe(1);
    expect(s.fanout_boot_ms).toBe("120");
  });

  test("assign gives a row to one window only, the nearest", () => {
    const base = Date.UTC(2026, 9, 26, 0, 0, 0, 0);
    const first = { label: "first", start: base + 1_500, end: base + 2_100 };
    const second = { label: "second", start: base + 2_200, end: base + 2_800 };
    const got = assign(rows, [first, second]);
    // 02.000 is inside first; 02.500 is inside second; 01.000 and 01.100 are in first's pad only
    expect(got.get("first")!.length).toBe(3);
    expect(got.get("second")!.length).toBe(1);
    expect(got.get("second")![0]!.status).toBe("502");
  });
});
