/**
 * What the shape rules in scripts/publish-evidence.ts cannot see (#302).
 *
 * A project ref has a fixed shape, a project NAME does not, and a ref cut short
 * (a stderr `.slice(0, 300)` ended inside one) is no longer a ref shape. On
 * 2026-11-10 the LV06 publish reported "0 unredacted ref-shaped tokens remain"
 * while the artifact still held the throwaway project's name six times and one
 * ref cut to its first 8 characters. Three rules close that:
 *
 *  - a name the run's own output ties to a ref: the CLI prints
 *    `project <name> (<ref>)`, so every such name is learned from the text and
 *    redacted wherever else it appears;
 *  - the throwaway-name shape `<prefix><tag>-<8 base36 chars | 10-13 digits>`
 *    (`${prefix}${tag}-${Date.now().toString(36)}`), for the prefixes the
 *    experiments declare in their `PREFIX` / `NAME_PREFIX` constants;
 *  - any standalone run of 6 to 19 lowercase letters that is a prefix of a
 *    ref found in the same text.
 *
 * The functions take the refs as an argument (publish-evidence owns REF_SHAPE)
 * and work on the raw JSON text, like the rest of the redactor.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface Learned {
  /** Full refs found in the text. */
  refs: string[];
  /** Project names the text ties to a ref, 6 or more characters. */
  names: string[];
}

/** Prefixes no experiment declares as a constant but names use (`pvlab-h03-<ms>`). */
const EXTRA_PREFIXES = ["pvlab-"];

/**
 * Throwaway-name prefixes: every `PREFIX = "xx-"` or `NAME_PREFIX = "xx-"`
 * constant under experiments/<name>/ (root, lib, tests, scripts), lowercase
 * with a trailing hyphen, longest first. Read off the sources so a new
 * experiment's prefix counts without an edit here.
 */
export function throwawayPrefixes(experimentsRoot: string): string[] {
  const found = new Set<string>(EXTRA_PREFIXES);
  const decl = /\b(?:NAME_)?PREFIX\s*=\s*(?:process\.env\.\w+\s*\?\?\s*)?"([a-z][a-z0-9]*(?:-[a-z0-9]+)*-)"/g;
  const ls = (dir: string) => {
    try {
      return readdirSync(dir, { withFileTypes: true });
    } catch {
      return [];
    }
  };
  for (const exp of ls(experimentsRoot).filter((e) => e.isDirectory())) {
    const base = join(experimentsRoot, exp.name);
    const dirs = [base, ...["lib", "tests", "scripts"].map((d) => join(base, d))];
    for (const dir of dirs) {
      for (const f of ls(dir)) {
        if (!f.isFile() || !f.name.endsWith(".ts") || f.name.endsWith(".test.ts")) continue;
        for (const m of readFileSync(join(dir, f.name), "utf8").matchAll(decl)) found.add(m[1]!);
      }
    }
  }
  return [...found].sort((a, b) => b.length - a.length || a.localeCompare(b));
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The throwaway-name shape for these prefixes, or undefined when there are none. */
export function nameShape(prefixes: string[]): RegExp | undefined {
  if (!prefixes.length) return undefined;
  return new RegExp(
    `(?<![A-Za-z0-9_-])(?:${prefixes.map(escapeRe).join("|")})[a-z0-9][a-z0-9-]*-(?:[a-z0-9]{8}|\\d{10,13})(?![A-Za-z0-9_-])`,
    "g",
  );
}

/** What the text says about refs and project names, before anything is replaced. */
export function learn(text: string, refs: string[]): Learned {
  const names = new Set<string>();
  // A hyphen or digit in the name keeps an ordinary word ("project <word> (ref)") from being learned.
  for (const m of text.matchAll(/\bproject ((?=[A-Za-z0-9._-]*[-0-9])[A-Za-z0-9][A-Za-z0-9._-]{5,62}) \([a-z]{20}\)/g)) names.add(m[1]!);
  return { refs: [...new Set(refs)], names: [...names] };
}

/**
 * A standalone lowercase run of 6 to 19 letters, bounded like REF_SHAPE: not
 * glued to letters or digits, and a JSON escape (`\n`) counts as a boundary.
 * A backslash directly before the run blocks the plain boundary so `\n<run>`
 * is read as `<run>`, not as `n<run>`.
 */
const SHORT_RUN = /(?:(?<=\\[nrtbf])|(?<![A-Za-z0-9\\]))[a-z]{6,19}(?![A-Za-z0-9])/g;

const isRefPrefix = (run: string, refs: string[]) => refs.some((r) => r.length > run.length && r.startsWith(run));

export function redactNames(text: string, learned: Learned, prefixes: string[]): string {
  let out = text;
  for (const n of [...learned.names].sort((a, b) => b.length - a.length)) out = out.split(n).join("<name>");
  const shape = nameShape(prefixes);
  if (shape) out = out.replace(shape, "<name>");
  if (learned.refs.length) out = out.replace(SHORT_RUN, (run) => (isRefPrefix(run, learned.refs) ? "<ref>" : run));
  return out;
}

/** Counts what is still in text: names (learned or shaped) and truncated refs. */
export function leftovers(text: string, learned: Learned, prefixes: string[]): { names: number; refPrefixes: number } {
  let names = 0;
  let rest = text; // a name both learned and shaped counts once
  for (const n of [...learned.names].sort((a, b) => b.length - a.length)) {
    names += rest.split(n).length - 1;
    rest = rest.split(n).join(" ");
  }
  const shape = nameShape(prefixes);
  if (shape) names += rest.match(shape)?.length ?? 0;
  let refPrefixes = 0;
  if (learned.refs.length) for (const run of text.match(SHORT_RUN) ?? []) if (isRefPrefix(run, learned.refs)) refPrefixes++;
  return { names, refPrefixes };
}
