/**
 * Cases for the names and truncated refs the shape rules miss (#302).
 *
 * The first block is the 2026-11-10 LV06 publish: the artifact held the
 * throwaway project's name (`lv-<module>-<8 base36 chars>`) six times and one
 * ref cut to its first characters by a stderr `.slice(0, 300)`, and the
 * publish still reported 0 unredacted ref-shaped tokens. Fixture values are
 * synthetic (identifiers.test.ts scans this file): the alphabet placeholder
 * ref and a made-up name.
 */
import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { redact } from "../scripts/publish-evidence";
import { learn, leftovers, nameShape, redactNames, throwawayPrefixes } from "./redact-names";

const REF = "abcdefghijklmnopqrst";
const NAME = "lv-lv06-k3j9x2ab";
const PREFIXES = ["lv-", "rr-", "ob-surface-", "pvlab-"];

describe("redact: the LV06 leak", () => {
  const raw = [
    `Target: project ${NAME} (${REF}) · production\\nConfirmed by --yes: Run a SQL statement on project ${NAME} (${REF})`,
    `ran on ${NAME}, cut: project ${NAME} (abcdefgh`,
  ].join(" | ");

  test("the name and the cut ref go, the full ref goes as before", () => {
    const out = redact(raw, [], [], [], PREFIXES);
    expect(out).not.toContain(NAME);
    expect(out).not.toContain("abcdefgh");
    expect(out).toBe(
      "Target: project <name> (<ref>) · production\\nConfirmed by --yes: Run a SQL statement on project <name> (<ref>) | ran on <name>, cut: project <name> (<ref>",
    );
  });

  test("a leftover check over the redacted text finds nothing", () => {
    const learned = learn(raw, [REF]);
    const out = redact(raw, [], [], [], PREFIXES);
    expect(leftovers(out, learned, PREFIXES)).toEqual({ names: 0, refPrefixes: 0 });
  });

  test("the same check over the unredacted text counts every name and the cut ref", () => {
    const learned = learn(raw, [REF]);
    expect(leftovers(raw, learned, PREFIXES)).toEqual({ names: 4, refPrefixes: 1 });
  });
});

describe("learn", () => {
  test("a name printed as `project <name> (<ref>)` is learned", () => {
    expect(learn(`Target: project ${NAME} (${REF})`, [REF])).toEqual({ refs: [REF], names: [NAME] });
  });
  test("an ordinary word after `project` is not a name", () => {
    expect(learn(`the project reference (${REF}) and project healthy (${REF})`, [REF]).names).toEqual([]);
  });
  test("a name that is short is not learned", () => {
    expect(learn(`project a-1 (${REF})`, [REF]).names).toEqual([]);
  });
});

describe("throwaway-name shape", () => {
  test("prefix, tag, then a base36 or decimal timestamp", () => {
    for (const name of ["lv-lv06-k3j9x2ab", "rr-rr13-k3j9x2ab", "ob-surface-drain-k3j9x2ab", "pvlab-h03-1790000000000", "lv-lv06-a-b-k3j9x2ab"]) {
      expect(redactNames(`created ${name} ok`, { refs: [], names: [] }, PREFIXES)).toBe("created <name> ok");
    }
  });
  test("prose that only starts with a prefix is left alone", () => {
    for (const s of ["lv-surface tests", "rr-lag was 40 ms", "the lv-lv06-notes file", "XLV-lv06-k3j9x2ab", "lv-lv06-k3j9x2abc", "lv-lv06-k3j9x2a"]) {
      expect(redactNames(s, { refs: [], names: [] }, PREFIXES)).toBe(s);
    }
  });
  test("no prefixes, no shape", () => {
    expect(nameShape([])).toBeUndefined();
  });
});

describe("ref prefixes", () => {
  const learned = { refs: [REF], names: [] };
  test("a standalone run of 6 to 19 letters that starts a known ref is redacted", () => {
    expect(redactNames(`cut at abcdef and (abcdefghijklmnopqrs)`, learned, [])).toBe("cut at <ref> and (<ref>)");
  });
  test("after a JSON escape, as the full-ref rule treats it", () => {
    expect(redactNames('"line one\\nabcdefgh"', learned, [])).toBe('"line one\\n<ref>"');
    expect(redactNames('"tab\\tabcdefgh"', learned, [])).toBe('"tab\\t<ref>"');
  });
  test("a longer word, a run of 5, a run in the middle of a word and an unrelated word stay", () => {
    for (const s of ["abcdefx", "abcde", "xabcdef", "abcdef1", "backend", "published"]) {
      expect(redactNames(s, learned, [])).toBe(s);
    }
  });
  test("without a known ref nothing is a prefix", () => {
    expect(redactNames("abcdefgh", { refs: [], names: [] }, [])).toBe("abcdefgh");
  });
  test("the full ref is left for the ref rule, not counted as a prefix", () => {
    expect(leftovers(`x ${REF} y`, learned, [])).toEqual({ names: 0, refPrefixes: 0 });
  });
});

describe("throwawayPrefixes reads the experiments' own constants", () => {
  const prefixes = throwawayPrefixes(resolve(import.meta.dir, "../../experiments"));
  test("includes the prefixes the lab uses, longest first", () => {
    for (const p of ["lv-", "rr-", "ck-", "ob-surface-", "compute-surface-", "pvlab-"]) expect(prefixes).toContain(p);
    const lens = prefixes.map((p) => p.length);
    expect(lens).toEqual([...lens].sort((a, b) => b - a));
  });
  test("only lowercase hyphenated prefixes, never an env-var or SQL prefix", () => {
    expect(prefixes.every((p) => /^[a-z][a-z0-9-]*-$/.test(p))).toBe(true);
    expect(prefixes).not.toContain("da_bulk_");
    expect(prefixes).not.toContain("PVLAB_EF03_");
  });
  test("a missing root is no prefixes beyond the built-in", () => {
    expect(throwawayPrefixes("/nonexistent/experiments")).toEqual(["pvlab-"]);
  });
});

describe("redact keeps every existing class working beside the new rules", () => {
  test("a lone project ref and a ref-shaped hostname", () => {
    expect(redact(`project ${REF} on ${REF}.supabase.co`, [], [], [], PREFIXES)).toBe("project <ref> on <ref>.supabase.co");
  });
  test("text with no refs is untouched by the prefix rule", () => {
    expect(redact("backend published a response", [], [], [], PREFIXES)).toBe("backend published a response");
  });
});
