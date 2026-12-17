/** Small pure helpers for SDK01: output-line parsing and measurement folding. */

export type Line = { id?: string; [k: string]: unknown };

/** One JSON object per stdout line; anything not starting with "{" is ignored. */
export function parseLines(text: string): Line[] {
  const out: Line[] = [];
  for (const raw of text.split("\n")) {
    const l = raw.trim();
    if (!l.startsWith("{")) continue;
    try {
      out.push(JSON.parse(l) as Line);
    } catch {
      /* partial line */
    }
  }
  return out;
}

export function clip(s: string, ref: string, n: number): string {
  const t = (ref ? s.replaceAll(ref, "<ref>") : s).replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n)}...` : t;
}

/** `2.34.1` -> `2_34_1`, `3.0.0a4` -> `3_0_0a4`: a table-name-safe label. */
export function venvLabel(version: string): string {
  return version.replace(/\./g, "_").toLowerCase();
}

/** Flatten a result line into report columns (values JSON-stringified). */
export function fold(o: Record<string, unknown>, skip: string[] = ["id", "sdk"]): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(o)) {
    if (skip.includes(k)) continue;
    out[k] = typeof v === "number" ? v : typeof v === "string" ? v : JSON.stringify(v);
  }
  return out;
}

/** k=v pairs on one line, for a cell holding a whole result. */
export function compact(o: Record<string, unknown>, skip: string[] = ["id", "sdk", "case"], ref = ""): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(o)) {
    if (skip.includes(k) || v === null || v === undefined || v === "") continue;
    parts.push(`${k}=${typeof v === "string" ? v : JSON.stringify(v)}`);
  }
  return clip(parts.join(" "), ref, 1000);
}
