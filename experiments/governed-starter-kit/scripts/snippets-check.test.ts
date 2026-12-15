import { expect, test } from "bun:test";
import { compareSnippets, normaliseSql, parseManifest } from "./snippets-check";

test("parseManifest skips comments and blanks, rejects a line without a tab", () => {
  expect(parseManifest("# c\n\na.sql\tKit 1 - a\n")).toEqual([{ file: "a.sql", name: "Kit 1 - a" }]);
  expect(() => parseManifest("a.sql Kit 1")).toThrow(/file<TAB>name/);
});

test("normaliseSql ignores the editor's auto-indent and trailing newline", () => {
  expect(normaliseSql("select 1\n  order by 1;\n")).toBe(normaliseSql("select 1\norder by 1;"));
});

test("compareSnippets reports missing, duplicated and differing snippets", () => {
  const exp = [
    { name: "A", sql: "select 1;" },
    { name: "B", sql: "select 2;" },
    { name: "C", sql: "select 3;" },
    { name: "D", sql: "select 4;" },
  ];
  const got = [
    { name: "A", sql: "  select 1;" },
    { name: "B", sql: "select 2;" },
    { name: "B", sql: "select 2;" },
    { name: "C", sql: "select 33;" },
    { name: "Untitled query", sql: "select 4;" },
  ];
  expect(compareSnippets(exp, got)).toEqual(["2 snippets named: B", "SQL differs: C", "missing: D"]);
});

// The 2026-12-15 failure: every add saved over the first snippet, so one name held the last SQL.
test("compareSnippets catches six adds saved over one snippet", () => {
  const exp = [1, 2, 3].map((n) => ({ name: `Kit ${n}`, sql: `select ${n};` }));
  expect(compareSnippets(exp, [{ name: "Kit 1", sql: "select 3;" }])).toEqual([
    "SQL differs: Kit 1",
    "missing: Kit 2",
    "missing: Kit 3",
  ]);
});
