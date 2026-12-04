/**
 * Which lines of a write-up quote a measurement? Used by
 * scripts/check-doc-numbers.ts.
 *
 * A line counts when it says "measured" or names a module id. The id pattern
 * is derived from the test files under experiments/<name>/tests: each file is
 * named <prefix><digits>-<slug>.ts (dc01-..., tpa08-..., itl1-...), so the
 * prefixes and their digit widths in use are whatever is on disk. A hard-coded
 * list of one-letter prefixes (EF|SH|...|M) missed every two- and three-letter
 * prefix (DC, RR, OB, TPA ...), and the check passed vacuously on most
 * write-ups. Matching prefix + width rather than the exact ids lets a doc cite
 * a sub-result (OB03d, CR01a4) or a module from the same family that is newer
 * than the files.
 *
 * simplify: a prefix that is also ordinary notation (P99, PG17) marks its line
 * as measured; that only adds lines to the report, it never hides one. Add a
 * stop-list of such prefixes if the extra lines ever bury a real miss.
 */
import { readdirSync } from "node:fs";
import { join } from "node:path";

/** Upper-cased module ids (DC01, TPA08, ITL1) read off experiments/<name>/tests/*.ts. */
export function liveModuleBases(experimentsRoot: string): string[] {
  const out = new Set<string>();
  for (const e of readdirSync(experimentsRoot, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    let files: string[];
    try {
      files = readdirSync(join(experimentsRoot, e.name, "tests"));
    } catch {
      continue; // infra-only experiment, no tests dir
    }
    for (const f of files) {
      const id = /^([a-z]+\d+)-.*\.ts$/.exec(f)?.[1];
      if (id && !f.endsWith(".test.ts")) out.add(id.toUpperCase());
    }
  }
  return [...out].sort();
}

/**
 * One regex for every prefix at the digit width it is used with, plus an
 * optional one-letter, one-digit suffix (OB03d, CR01a4, L10E).
 */
export function moduleIdPattern(bases: Iterable<string>): RegExp {
  const byWidth = new Map<number, Set<string>>();
  for (const b of bases) {
    const [, prefix, digits] = /^([A-Z]+)(\d+)$/.exec(b) ?? [];
    if (!prefix || !digits) continue;
    const set = byWidth.get(digits.length) ?? new Set<string>();
    set.add(prefix);
    byWidth.set(digits.length, set);
  }
  if (!byWidth.size) return /(?!)/;
  // Longest prefix first so TPA is tried before T.
  const alts = [...byWidth].map(([w, ps]) => `(?:${[...ps].sort((a, b) => b.length - a.length || a.localeCompare(b)).join("|")})\\d{${w}}`);
  return new RegExp(`\\b(?:${alts.join("|")})[A-Za-z]?\\d?\\b`);
}

export function isMeasuredLine(line: string, ids: RegExp): boolean {
  return /\bmeasured\b/i.test(line) || ids.test(line);
}

// Dates, years, one- and two-digit counts and HTTP status codes are quoted from
// docs and calendars, not from measurements; skip them so the report is about
// figures.
const notAFigure = (n: string) => /^(19|20)\d\d$/.test(n) || /^\d{1,2}$/.test(n) || /^[1-5]\d\d$/.test(n);

// Tokens whose digits are not figures:
//  - run artifact names (run-2026-10-26T00-24-19-000Z) and the tails of them
//    that a write-up shortens to (01-28-01-903Z, ...-626Z-): a timestamp ends
//    in a 3-digit millisecond field and a Z, which nothing else does;
//  - commit ids (353bfb7) with at least one hex letter, and an all-digit id
//    (4141477) only where it follows "commit" or "sha" (lab commit 4141477,
//    sha-7996410): a bare 7-digit integer elsewhere is a measurement (9639906
//    rows), so length alone cannot decide;
//  - dotted versions (1.16.0, 2.118.0).
const NOT_FIGURES = [
  /run-\d{4}-\d\d-\d\dT[\d-]+Z/g,
  /(?<![\d.,])(?:\d{4}-\d\d-\d\dT)?(?:\d\d-){0,3}\d{3}Z\b/g,
  /\b(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b/g,
  /(?:commit|sha)s?\W{0,4}\d{7,40}\b/gi,
  /\b\d+\.\d+\.\d+\b/g,
];

/**
 * One comma-joined digit run as figures. A comma is a thousands separator
 * only in the grouped shape, 1 to 3 digits then groups of exactly 3 (12,019
 * and 1,234,567.5 are one figure each); any other run is a list and yields
 * its items (2000,2000,2000 and 11,12.8,11.5). `asList` forces the list
 * reading for a run that could be either (140,200), which the caller decides
 * from context. Zero-padded items (the 000 of 1,000,000) are not figures.
 */
export function runFigures(run: string, asList = false): string[] {
  if (!run.includes(",")) return [run];
  if (!asList && /^-?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(run)) return [run.replace(/,/g, "")];
  return run.split(",").filter((item) => !/^-?0\d/.test(item));
}

/**
 * The distinct figures a line quotes, thousands separators removed. A comma
 * run inside a code span (`140,200`) or alone in parentheses ((140,200)) is a
 * list even when it could be a grouping: nobody writes a number with
 * separators in code, and a bare parenthesised run is a tuple more often than
 * a figure. simplify: that leaves a retyped figure written as (1,000,000)
 * unchecked. If a doc review finds a wrong figure written that way, treat a
 * parenthesised run of 3-digit groups as a figure.
 */
export function figuresOnLine(line: string): string[] {
  const text = NOT_FIGURES.reduce((t, re) => t.replace(re, " "), line);
  const found = new Set<string>();
  for (const m of text.matchAll(/\d+(?:,\d+)*(?:\.\d+)?/g)) {
    const at = m.index ?? 0;
    const inCode = (text.slice(0, at).split("`").length - 1) % 2 === 1;
    const inParens = text[at - 1] === "(" && text[at + m[0].length] === ")";
    for (const n of runFigures(m[0], inCode || inParens)) found.add(n);
  }
  return [...found].filter((n) => !notAFigure(n));
}
