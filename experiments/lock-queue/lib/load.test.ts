import { describe, expect, test } from "bun:test";
import { pgFatal, pgStatus } from "./load";
import { parseRestMetrics, renderSamples, type Sample } from "./sample";
import { pgbLogCounts } from "./arm";

describe("pgStatus", () => {
  test("PgBouncer's own errors get a stable name", () => {
    expect(pgStatus({ code: "08P01", message: "query_wait_timeout" })).toBe("pg 08P01 query_wait_timeout");
    expect(pgStatus({ message: "no more connections allowed (max_client_conn)" })).toBe("pg 08P01 max_client_conn");
    expect(pgStatus({ code: "53300", message: "sorry, too many clients already" })).toBe("pg 53300 too many clients");
    expect(pgStatus({ message: "Connection terminated unexpectedly" })).toBe("pg connection closed");
  });
  test("a server error keeps its SQLSTATE", () => {
    expect(pgStatus({ code: "57014", message: "canceling statement due to statement timeout" })).toBe("pg 57014");
    expect(pgStatus({ message: "weird" })).toBe("pg error");
  });
  test("fatal means the connection cannot be reused", () => {
    expect(pgFatal({ code: "08P01", severity: "FATAL" })).toBe(true);
    expect(pgFatal({ message: "Connection terminated" })).toBe(true);
    expect(pgFatal({ code: "57014", severity: "ERROR", message: "canceling statement" })).toBe(false);
  });
});

describe("parseRestMetrics", () => {
  const text = ["# TYPE pgrst_db_pool_max gauge", "pgrst_db_pool_max 20.0", "pgrst_db_pool_waiting 3.0", "pgrst_db_pool_available 1", "pgrst_db_pool_timeouts_total 0.0", ""].join("\n");
  test("reads the four gauges", () => {
    expect(parseRestMetrics(text)).toEqual({ pool_max: 20, pool_waiting: 3, pool_available: 1, pool_timeouts_total: 0 });
  });
  test("a missing gauge is undefined, not zero", () => {
    expect(parseRestMetrics("pgrst_db_pool_max 5").pool_waiting).toBeUndefined();
  });
});

describe("renderSamples", () => {
  const s: Sample[] = [
    { t: 10_000, auth: { cl_active: 0, cl_waiting: 10, sv_active: 10, sv_idle: 0, maxwait: 3 }, pg: { backends: 22, lock_waiting: 21, idle_in_tx: 0, active: 1, auth_backends: 10, reader_backends: 10 }, rest: { pool_waiting: 15, pool_available: 0 } },
    { t: 50_000 },
  ];
  test("rows inside the window only, missing sources as dashes", () => {
    const out = renderSamples(s, 10_000, 0, 5);
    expect(out).toContain("   0: 10/10 | - | 22/21/0 | 15/0");
    expect(out).not.toContain("  40:");
  });
});

describe("pgbLogCounts", () => {
  const log = [
    "2026-12-03 06:11:35.123 UTC [1] LOG C-0xffff1234: lqdb/app_reader@172.18.0.1:54321 closing because: client unexpected eof (age=3s)",
    "2026-12-03 06:11:36.123 UTC [1] LOG C-0xffff1235: lqdb/app_reader@172.18.0.1:54322 closing because: client unexpected eof (age=4s)",
    "2026-12-03 06:11:37.123 UTC [1] LOG C-0xffff1236: lqdb/authenticator@172.18.0.4:44100 pooler error: query_wait_timeout",
    "2026-12-03 06:11:38.123 UTC [1] LOG S-0xffff9999: lqdb/app_reader@172.18.0.2:5432 server login failed: FATAL remaining connection slots are reserved",
    "2026-12-03 06:11:39.123 UTC [1] LOG stats: 0 xacts/s",
  ].join("\n");
  test("groups by reason, strips client ids and addresses, counts per login role", () => {
    const out = pgbLogCounts(log);
    expect(out).toContain("[app_reader] closing: client unexpected eof x2");
    expect(out).toContain("[authenticator] pooler error: query_wait_timeout x1");
    expect(out).toContain("[app_reader] server login failed: FATAL remaining connection slots are reserved x1");
    expect(out).not.toContain("0xffff");
    expect(out).not.toContain("172.18");
    expect(out).not.toContain("stats");
  });
  test("an empty log", () => {
    expect(pgbLogCounts("")).toBe("(none)");
  });
});
