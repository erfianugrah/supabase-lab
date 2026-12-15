/**
 * Compare a project's SQL editor snippets with demo/snippets (manifest.tsv:
 * file<TAB>snippet name, # comments allowed).
 *
 *   bun scripts/snippets-check.ts <ref> demo/snippets
 *
 * Reads GET /v1/snippets and /v1/snippets/{id} with SUPABASE_ACCESS_TOKEN
 * (the Management API can list and read snippets, not create them, which is
 * why `make demo-snippets` drives the dashboard). Exit 1 when a snippet is
 * missing, appears twice, or its SQL differs. Lines are compared with
 * surrounding whitespace trimmed: the editor auto-indents typed lines.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

export type Expected = { name: string; sql: string };
export type Got = { name: string; sql: string };

export function parseManifest(text: string): { file: string; name: string }[] {
  return text
    .split("\n")
    .filter((l) => l.trim() && !l.startsWith("#"))
    .map((l) => {
      const [file, name, ...rest] = l.split("\t");
      if (!file || !name || rest.length) throw new Error(`manifest line needs file<TAB>name: ${l}`);
      return { file, name };
    });
}

export function normaliseSql(sql: string): string {
  return sql.split("\n").map((l) => l.trim()).join("\n").trim();
}

/** One problem line per missing, duplicated or differing snippet; empty when all match. */
export function compareSnippets(expected: Expected[], got: Got[]): string[] {
  const problems: string[] = [];
  for (const e of expected) {
    const hits = got.filter((g) => g.name === e.name);
    if (hits.length === 0) problems.push(`missing: ${e.name}`);
    else if (hits.length > 1) problems.push(`${hits.length} snippets named: ${e.name}`);
    else if (normaliseSql(hits[0].sql) !== normaliseSql(e.sql)) problems.push(`SQL differs: ${e.name}`);
  }
  return problems;
}

async function main() {
  const [ref, dir] = process.argv.slice(2);
  const tok = process.env.SUPABASE_ACCESS_TOKEN;
  if (!ref || !dir) throw new Error("usage: bun scripts/snippets-check.ts <ref> <dir>");
  if (!tok) throw new Error("SUPABASE_ACCESS_TOKEN not set (run under sx)");
  const api = async (path: string) => {
    const r = await fetch(`https://api.supabase.com${path}`, { headers: { Authorization: `Bearer ${tok}` } });
    if (!r.ok) throw new Error(`GET ${path.split("?")[0]} -> ${r.status}`);
    return r.json();
  };
  const expected = parseManifest(readFileSync(join(dir, "manifest.tsv"), "utf8")).map((m) => ({
    name: m.name,
    sql: readFileSync(join(dir, m.file), "utf8"),
  }));
  const list = await api(`/v1/snippets?project_ref=${ref}&limit=100`);
  const got: Got[] = [];
  for (const s of list.data as { id: string }[]) {
    const full = await api(`/v1/snippets/${s.id}`);
    got.push({ name: full.name, sql: full.content?.sql ?? "" });
  }
  const problems = compareSnippets(expected, got);
  for (const p of problems) console.log(p);
  console.log(`${expected.length - problems.length}/${expected.length} snippets match (${got.length} on the project)`);
  process.exit(problems.length ? 1 : 0);
}

if (import.meta.main) await main();
