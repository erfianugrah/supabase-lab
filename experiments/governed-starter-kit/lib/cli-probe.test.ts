import { describe, expect, test } from "bun:test";
import { cellId, driftVerdict, engineFlags, envMode, groupRows, leakedAgentVars, matrix, parseEnvelope, redact, remoteArg, summarize } from "./cli-probe";

describe("cli-probe", () => {
  test("matrix is engine x env x state x reps", () => {
    const m = matrix(2);
    expect(m.length).toBe(3 * 3 * 2 * 2);
    expect(new Set(m.map(cellId)).size).toBe(m.length);
    expect(m[0]).toEqual({ engine: "default", env: "plain", state: "nodrift", rep: 1 });
  });

  test("env modes", () => {
    expect(engineFlags("migra")).toEqual(["--use-migra"]);
    expect(engineFlags("default")).toEqual([]);
    expect(engineFlags("migra-pooler")).toEqual(["--use-migra"]);
    expect(remoteArg("migra-pooler", "r", "postgres://u:p@h:5432/postgres")).toBe("--remote=postgres://u:p@h:5432/postgres");
    expect(remoteArg("default", "r", "u")).toBe("--remote=r");
    expect(envMode("agent").env).toEqual({ CLAUDECODE: "1" });
    expect(envMode("json").args).toEqual(["--output-format", "json"]);
    expect(envMode("plain")).toEqual({ args: [], env: {} });
    expect(leakedAgentVars({ CLAUDECODE: "1", PATH: "/bin" })).toEqual(["CLAUDECODE"]);
    expect(leakedAgentVars({ PATH: "/bin" })).toEqual([]);
  });

  test("parseEnvelope: object, NDJSON, text", () => {
    expect(parseEnvelope('{"b":1,"a":{}}')).toEqual({ parsed: true, keys: ["a", "b"], lines: 1 });
    const nd = parseEnvelope('{"type":"start"}\n{"type":"result","ok":true}\n');
    expect(nd).toEqual({ parsed: true, keys: ["ok", "type"], lines: 2 });
    expect(parseEnvelope("No schema changes found")).toEqual({ parsed: false, keys: [], lines: 0 });
    expect(parseEnvelope("")).toEqual({ parsed: false, keys: [], lines: 0 });
    expect(parseEnvelope("[1,2]").keys).toEqual([]);
  });

  test("redact removes refs, hosts, tokens, temp paths", () => {
    const s = "Diffing --remote=abcdefghijklmnopqrst at abcdefghijklmnopqrst.supabase.co token sbp_0123456789abcdef0123 in /var/folders/xx/yy/T/cl24-AbC123/supabase";
    const r = redact(s);
    expect(r).not.toMatch(/abcdefghijklmnopqrst/);
    expect(r).not.toMatch(/sbp_/);
    expect(redact("x postgresql://u.abc:pw@aws.pooler.supabase.com:5432/postgres y kit-cl-diff-mxqswq14")).toBe("x <db-url> y <project>");
    expect(r).toContain("<tmp>/supabase");
  });

  test("summarize prefers stdout, falls back to stderr, counts bytes", () => {
    const cell = { engine: "default", env: "plain", state: "drift", rep: 1 } as const;
    const a = summarize(cell, { code: 0, stdout: "alter table x;\nline2\n", stderr: "warn\n", ms: 5 });
    expect(a.firstFrom).toBe("stdout");
    expect(a.stdoutBytes).toBe(21);
    expect(a.exit).toBe(0);
    const b = summarize(cell, { code: 1, stdout: "", stderr: "boom\n", ms: 5 });
    expect(b.firstFrom).toBe("stderr");
    expect(b.firstLines).toEqual(["boom"]);
    expect(summarize(cell, { code: 0, stdout: "", stderr: "", ms: 1 }).firstFrom).toBe("none");
  });

  test("groupRows and driftVerdict", () => {
    const mk = (engine: "default" | "migra", state: "drift" | "nodrift", rep: number, exit: number) =>
      summarize({ engine, env: "plain", state, rep }, { code: exit, stdout: "", stderr: "", ms: 1 });
    const rows = groupRows([mk("default", "drift", 1, 0), mk("default", "drift", 2, 0), mk("default", "nodrift", 1, 0), mk("migra", "drift", 1, 2), mk("migra", "drift", 2, 0)]);
    expect(rows.find((r) => r.group === "default.plain.drift")).toMatchObject({ runs: 2, stable: true, exits: [0, 0] });
    expect(rows.find((r) => r.group === "migra.plain.drift")?.stable).toBe(false);
    expect(driftVerdict(rows)).toEqual({ driftExits: [0, 2], nodriftExits: [0], differs: true });
    expect(driftVerdict(groupRows([mk("default", "drift", 1, 0), mk("default", "nodrift", 1, 0)])).differs).toBe(false);
  });
});

import { cellMigrationVersion, consentCells, consentTags, consentVerdict, redactCl25 } from "./cli-probe";

describe("cl25 consent helpers", () => {
  test("cells: 9 full, 3 reduced, only yes-flag and env-export expected applied", () => {
    expect(consentCells().length).toBe(9);
    expect(consentCells(true).map((c) => c.name)).toEqual(["plain", "agent", "yes-flag"]);
    expect(consentCells().filter((c) => c.docExpectsApplied).map((c) => c.name)).toEqual(["yes-flag", "env-export"]);
    expect(consentCells().find((c) => c.name === "stdin-y")?.stdin).toBe("y\n");
    expect(consentCells().find((c) => c.name === "plain")?.stdin).toBeUndefined();
    expect(consentCells().find((c) => c.name === "env-in-envlocal+export")?.env).toEqual({ SUPABASE_YES: "1" });
  });
  test("tags", () => {
    expect(consentTags("Error: HostedMutationConsentRequiredError: Confirmation required")).toEqual({ errorTag: "HostedMutationConsentRequiredError", confirmedBy: "none" });
    expect(consentTags("Confirmed by --yes: Apply 1 migration")).toEqual({ errorTag: "none", confirmedBy: "Confirmed by --yes" });
    expect(consentTags("Confirmed by SUPABASE_YES: x").confirmedBy).toBe("Confirmed by SUPABASE_YES");
    expect(consentTags('{"error":{"_tag":"HostedMutationDeclinedError"}}').errorTag).toBe("HostedMutationDeclinedError");
    expect(consentTags("ok")).toEqual({ errorTag: "none", confirmedBy: "none" });
  });
  test("verdict", () => {
    expect(consentVerdict({ docExpectsApplied: false }, false)).toBe("matches doc");
    expect(consentVerdict({ docExpectsApplied: false }, true)).toBe("DIFFERS: applied without consent");
    expect(consentVerdict({ docExpectsApplied: true }, false)).toBe("DIFFERS: not applied despite consent");
  });
  test("version and redaction", () => {
    expect(cellMigrationVersion(3, new Date("2026-12-17T01:00:00Z"))).toBe("20261217120003");
    expect(redactCl25("cd /private/var/folders/ab/cd/T/cl25-AbC123 ok")).toBe("cd <tmp> ok");
  });
});
