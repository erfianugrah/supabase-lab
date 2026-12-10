// Pure helpers for env.mjs: parse `vercel env ls` text, count and digest variable NAMES/values.
// Values only ever pass through sha256 here; nothing in this file prints one.
import { createHash } from "node:crypto";

export const ENVIRONMENTS = ["production", "preview", "development"];
export const DEFAULT_PATTERN = /SUPABASE|POSTGRES/;

/**
 * `vercel env ls` table text -> [{ name, environments: [...], age }].
 * Column-agnostic: cells are split on 2+ spaces, the first cell is the name, the cell that names
 * environments is found by content, and the last cell is the age. Header, banner and blank lines
 * are skipped; an "All Environments" cell expands to all three.
 */
export function parseEnvLs(text) {
  const rows = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const cells = line.split(/\s{2,}/);
    if (cells.length < 3) continue;
    const name = cells[0];
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || name === "name") continue;
    const envCell = cells.find((c) => /production|preview|development|all environments/i.test(c));
    if (!envCell) continue;
    const environments = /all environments/i.test(envCell)
      ? [...ENVIRONMENTS]
      : ENVIRONMENTS.filter((e) => new RegExp(e, "i").test(envCell));
    const last = cells[cells.length - 1];
    rows.push({ name, environments, age: /\bago$/.test(last) ? last : "" });
  }
  return rows;
}

/** Names of rows matching `pattern` (a RegExp), optionally limited to one environment. */
export function namesFor(rows, pattern = DEFAULT_PATTERN, env) {
  return rows
    .filter((r) => pattern.test(r.name) && (!env || r.environments.includes(env)))
    .map((r) => r.name)
    .sort();
}

/** Per-environment counts: { production, preview, development } from parsed `env ls` rows. */
export function countByEnv(rows, pattern = DEFAULT_PATTERN) {
  return Object.fromEntries(ENVIRONMENTS.map((e) => [e, namesFor(rows, pattern, e).length]));
}

/** "production=7 preview=5 development=4" */
export function formatCounts(counts) {
  return ENVIRONMENTS.map((e) => `${e}=${counts[e]}`).join(" ");
}

/** One watcher log line: UTC HH:MM:SS plus the counts. */
export function watchLine(date, counts) {
  return `${date.toISOString().slice(11, 19)}Z ${formatCounts(counts)}`;
}

/** .env text (as written by `vercel env pull`) -> Map name -> value. Strips one pair of double quotes. */
export function parseDotenv(text) {
  const out = new Map();
  for (const line of text.split("\n")) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (!m) continue;
    let v = m[2];
    if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1);
    out.set(m[1], v);
  }
  return out;
}

/** Sorted `NAME<TAB>sha256-prefix` lines for names matching `pattern`; blank values show as EMPTY. */
export function digestLines(env, pattern = DEFAULT_PATTERN, hexLen = 12) {
  return [...env.entries()]
    .filter(([k]) => pattern.test(k))
    .map(([k, v]) => `${k}\t${v === "" ? "EMPTY(secret-or-blank)" : createHash("sha256").update(v).digest("hex").slice(0, hexLen)}`)
    .sort();
}

/**
 * Sampling loop with injected effects so it is testable. Stops when `stopExists()` is true (checked
 * before every sample and every sleep slice) or after `maxSamples`.
 */
export async function watchLoop({ sample, append, sleep, stopExists, intervalMs, sliceMs = 1000, maxSamples = Infinity }) {
  let n = 0;
  while (n < maxSamples && !stopExists()) {
    append(await sample());
    n++;
    for (let waited = 0; waited < intervalMs && !stopExists(); waited += sliceMs) await sleep(Math.min(sliceMs, intervalMs - waited));
  }
  return n;
}
