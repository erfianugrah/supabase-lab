/**
 * Pure helpers for OB10/OB11: reading `supabase logs` output whose JSON shape
 * the CLI docs do not spell out, and summarising which sources carry an id.
 */

export interface CliParsed {
  /** "array", "object:<key>", "ndjson", "empty" or "text" */
  shape: string;
  rows: Array<Record<string, unknown>>;
  /** top-level keys of a JSON object body, sorted */
  bodyKeys: string;
}

const asRows = (v: unknown): Array<Record<string, unknown>> | null =>
  Array.isArray(v) && v.every((x) => x !== null && typeof x === "object" && !Array.isArray(x)) ? (v as Array<Record<string, unknown>>) : null;

/**
 * Find the result rows in CLI output: a bare JSON array, the first array of
 * objects one or two levels down in a JSON object (envelopes such as
 * `{ data: { result: [...] } }`), or newline-delimited JSON events.
 */
export function parseCliOutput(stdout: string): CliParsed {
  const s = stdout.trim();
  if (!s) return { shape: "empty", rows: [], bodyKeys: "" };
  try {
    const j = JSON.parse(s) as unknown;
    const top = asRows(j);
    if (top) return { shape: "array", rows: top, bodyKeys: "" };
    if (j && typeof j === "object") {
      const o = j as Record<string, unknown>;
      const bodyKeys = Object.keys(o).sort().join(",");
      for (const [k, v] of Object.entries(o)) {
        const r = asRows(v);
        if (r) return { shape: `object:${k}`, rows: r, bodyKeys };
      }
      for (const [k, v] of Object.entries(o)) {
        if (v && typeof v === "object" && !Array.isArray(v)) {
          for (const [k2, v2] of Object.entries(v as Record<string, unknown>)) {
            const r = asRows(v2);
            if (r) return { shape: `object:${k}.${k2}`, rows: r, bodyKeys };
          }
        }
      }
      return { shape: "object:none", rows: [], bodyKeys };
    }
  } catch {
    /* not one JSON document */
  }
  const lines = s.split("\n").filter((l) => l.trim());
  const parsed: Array<Record<string, unknown>> = [];
  for (const l of lines) {
    try {
      const v = JSON.parse(l) as unknown;
      if (v && typeof v === "object" && !Array.isArray(v)) parsed.push(v as Record<string, unknown>);
      else return { shape: "text", rows: [], bodyKeys: "" };
    } catch {
      return { shape: "text", rows: [], bodyKeys: "" };
    }
  }
  return { shape: "ndjson", rows: parsed, bodyKeys: "" };
}

/** First `n` column of the rows, as text ("" when absent). */
export const firstN = (rows: Array<Record<string, unknown>>): string => (rows[0] && "n" in rows[0] ? String(rows[0].n) : "");

/**
 * Collapse rows of (source, n) into "source=n" pairs, sorted by source, so two
 * read paths (Management API, CLI) can be compared as strings.
 */
export function bySource(rows: Array<Record<string, unknown>>): string {
  return rows
    .map((r) => `${String(r.source ?? "?")}=${String(r.n ?? "?")}`)
    .sort()
    .join(" ");
}
