import { expect, test } from "bun:test";
import { appName, classifySql, effectOf, findSignalRequest, keyOf, normaliseSql, parseDriverOutput, parseSignalResponse, seedArgs, studioSignalSql } from "./connections";

// The two statements as packages/pg-meta (abort-query.ts, activity.ts) builds
// them: `safeSql` templates with `literal()` around the pid and backend_start.
const PGMETA_CANCEL = `
select pg_cancel_backend(pid) as cancelled
from pg_stat_activity
where pid = 4242
and backend_start = '2026-12-01T03:55:09.123456+00:00'::timestamptz
`;
const PGMETA_TERMINATE_NO_GUARD = `
select pg_terminate_backend(pid) as terminated
from pg_stat_activity
where pid = 7

`;
const PGMETA_ACTIVITY = `
select
  a.pid,
  a.usename as role_name,
  pg_blocking_pids(a.pid) as blocked_by
from pg_stat_activity a
where a.datname = current_database()
`;

test("studioSignalSql reproduces the pg-meta statements up to whitespace", () => {
  expect(normaliseSql(studioSignalSql("cancel", 4242, "2026-12-01T03:55:09.123456+00:00"))).toBe(normaliseSql(PGMETA_CANCEL));
  expect(normaliseSql(studioSignalSql("terminate", 7))).toBe(normaliseSql(PGMETA_TERMINATE_NO_GUARD));
});

test("studioSignalSql quotes the backend_start literal", () => {
  expect(studioSignalSql("cancel", 1, "x'y")).toContain("backend_start = 'x''y'::timestamptz");
});

test("classifySql names the three statements the page sends and leaves the rest as other", () => {
  expect(classifySql(PGMETA_CANCEL)).toBe("cancel");
  expect(classifySql(PGMETA_TERMINATE_NO_GUARD)).toBe("terminate");
  expect(classifySql(PGMETA_ACTIVITY)).toBe("activity");
  expect(classifySql("select current_user, session_user")).toBe("other");
  expect(classifySql("select * from pg_stat_activity")).toBe("other");
});

test("parseSignalResponse: a boolean row, no row, and the error shapes pg-meta uses", () => {
  expect(parseSignalResponse(200, '[{"cancelled":true}]')).toEqual({ ok: true, value: true, error: "" });
  expect(parseSignalResponse(200, '[{"terminated":false}]')).toEqual({ ok: true, value: false, error: "" });
  expect(parseSignalResponse(200, "[]")).toEqual({ ok: true, value: null, error: "no matching session" });
  expect(parseSignalResponse(400, '{"error":"permission denied to cancel query\\nDETAIL:  Only roles with the SUPERUSER attribute"}')).toEqual({
    ok: false,
    value: null,
    error: "permission denied to cancel query DETAIL: Only roles with the SUPERUSER attribute",
  });
  expect(parseSignalResponse(500, '{"error":{"message":"boom"}}').error).toBe("boom");
  expect(parseSignalResponse(502, "bad gateway").error).toBe("bad gateway");
  expect(parseSignalResponse(401, "").error).toBe("HTTP 401");
});

test("seedArgs names PGPASSWORD without a value and starts the right role in the right app", () => {
  const a = seedArgs("supabase-db", "authenticator", appName("authenticator", "cancel"));
  expect(a.slice(0, 5)).toEqual(["docker", "exec", "-d", "-e", "PGPASSWORD"]);
  expect(a).toContain("PGAPPNAME=sd13-authenticator-cancel");
  expect(a.some((x) => /PGPASSWORD=/.test(x))).toBe(false);
  const script = a[a.length - 1]!;
  expect(script).toContain("-U authenticator");
  // TCP, not the socket: the image peer-authenticates socket logins, so a
  // role other than the OS user cannot log in that way (2026-12-01 run).
  expect(script).toContain("-h 127.0.0.1");
  expect(script.match(/pg_sleep\(900\)/g)).toHaveLength(2);
});

test("keyOf and appName are the same shape per role and action", () => {
  expect(keyOf("supabase_admin", "terminate")).toBe("supabase_admin_terminate");
  expect(appName("postgres", "cancel")).toBe("sd13-postgres-cancel");
});

test("effectOf: cancel moves the backend to its next query, terminate removes it", () => {
  const before = { pid: 1, queryStart: "2026-12-01 03:55:10+00" };
  expect(effectOf(before, { pid: 1, queryStart: "2026-12-01 03:56:02+00" })).toBe("cancelled");
  expect(effectOf(before, { pid: 1, queryStart: "2026-12-01 03:55:10+00" })).toBe("unchanged");
  expect(effectOf(before, null)).toBe("terminated");
  expect(effectOf(null, null)).toBe("unknown");
});

test("parseDriverOutput takes the RESULT line, ignores noise and rejects a partial object", () => {
  const ok = { version: "Chromium 153", page: { url: "u", reached: true, title: "t", h1: "Database Connections", bodyStart: "", note: "" }, targets: { postgres_cancel: { found: true, cancel: "enabled", terminate: "enabled", clicked: "cancel", note: "" } } };
  const out = parseDriverOutput(`Browserslist: caniuse-lite is old\nRESULT:${JSON.stringify(ok)}\n`);
  expect(out?.page.reached).toBe(true);
  expect(out?.defaultVisible).toEqual([]);
  expect(out?.requests).toEqual([]);
  expect(out?.targets.postgres_cancel?.clicked).toBe("cancel");
  expect(parseDriverOutput("no result here")).toBeNull();
  expect(parseDriverOutput('RESULT:{"version":"x"}')).toBeNull();
  expect(parseDriverOutput("RESULT:{nope")).toBeNull();
});

test("findSignalRequest matches the pid in the where clause, not digits elsewhere in the statement", () => {
  const reqs = [
    { sql: studioSignalSql("cancel", 12, "2026-12-01T03:55:09.123456+00:00"), status: 200, body: "" },
    { sql: studioSignalSql("cancel", 123, "2026-12-01T03:55:09.123456+00:00"), status: 200, body: "x" },
    { sql: studioSignalSql("terminate", 123), status: 200, body: "y" },
  ];
  expect(findSignalRequest(reqs, "cancel", 123)?.body).toBe("x");
  expect(findSignalRequest(reqs, "cancel", 12)?.body).toBe("");
  expect(findSignalRequest(reqs, "terminate", 123)?.body).toBe("y");
  expect(findSignalRequest(reqs, "terminate", 12)).toBeUndefined();
  expect(findSignalRequest(reqs, "cancel", 1234)).toBeUndefined();
});

// The image sets `statement_timeout = '8s'` on authenticator (migration
// 20221028101028_set_authenticator_timeout.sql) and 3s/8s on anon/authenticated,
// so a sleep seeded as that role ended on its own before any signal arrived
// (2026-12-01 run: both authenticator rows read "matched no row").
test("seedArgs clears the role's statement_timeout before the sleeps", () => {
  const script = seedArgs("supabase-db", "authenticator", appName("authenticator", "cancel")).at(-1)!;
  expect(script.indexOf("set statement_timeout = 0")).toBeGreaterThanOrEqual(0);
  expect(script.indexOf("set statement_timeout = 0")).toBeLessThan(script.indexOf("pg_sleep"));
});
