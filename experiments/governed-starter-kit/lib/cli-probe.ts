/**
 * Pure helpers for CL24 (`supabase db diff` exit code on drift): the cell
 * matrix, the environment each cell gets, a summary of one CLI run, and the
 * grouping that decides the verdict. No I/O here, so bun test covers it.
 */

/** `migra-pooler`: --use-migra with --remote=<postgres url> through the pooler, because migra dials the direct (IPv6-only) host when given a ref. */
export type Engine = "default" | "migra" | "migra-pooler";
export type EnvMode = "plain" | "agent" | "json";
export type State = "nodrift" | "drift";

export interface Cell {
  engine: Engine;
  env: EnvMode;
  state: State;
  rep: number;
}

export const cellId = (c: Cell): string => `${c.engine}.${c.env}.${c.state}.${c.rep}`;
export const groupId = (c: Pick<Cell, "engine" | "env" | "state">): string => `${c.engine}.${c.env}.${c.state}`;

/** Every combination, `reps` runs each, drift state innermost so one shadow database build serves neighbours. */
export function matrix(reps: number): Cell[] {
  const out: Cell[] = [];
  for (const engine of ["default", "migra", "migra-pooler"] as const)
    for (const env of ["plain", "agent", "json"] as const)
      for (const state of ["nodrift", "drift"] as const)
        for (let rep = 1; rep <= reps; rep++) out.push({ engine, env, state, rep });
  return out;
}

/** Flags that select the diff engine; the default cell passes none. */
export const engineFlags = (e: Engine): string[] => (e === "default" ? [] : ["--use-migra"]);

/** The `--remote` argument: the ref, or the URL for `migra-pooler`. */
export const remoteArg = (e: Engine, ref: string, url: string): string => `--remote=${e === "migra-pooler" ? url : ref}`;

/**
 * Extra flags and environment for an env mode. `plain` is a non-TTY shell with
 * an allow-listed environment (no CLAUDECODE, no AI_AGENT), `agent` adds
 * CLAUDECODE=1, `json` adds `--output-format json` and nothing else.
 */
export function envMode(m: EnvMode): { args: string[]; env: Record<string, string> } {
  if (m === "agent") return { args: [], env: { CLAUDECODE: "1" } };
  if (m === "json") return { args: ["--output-format", "json"], env: {} };
  return { args: [], env: {} };
}

/** Variables that switch the CLI into agent mode; a plain cell must not carry any. */
export const AGENT_VARS = ["CLAUDECODE", "AI_AGENT", "CURSOR_AGENT", "CODEX_SANDBOX", "GEMINI_CLI", "OPENCODE"];
export const leakedAgentVars = (env: Record<string, string | undefined>): string[] => AGENT_VARS.filter((k) => env[k]);

export interface Envelope {
  /** the whole stdout parsed as one JSON value, or NDJSON whose last line parsed */
  parsed: boolean;
  /** top-level keys of the (last) JSON object, sorted */
  keys: string[];
  /** number of NDJSON lines that parsed (1 for a single object) */
  lines: number;
}

export function parseEnvelope(stdout: string): Envelope {
  const t = stdout.trim();
  if (!t) return { parsed: false, keys: [], lines: 0 };
  const keysOf = (v: unknown): string[] => (v && typeof v === "object" && !Array.isArray(v) ? Object.keys(v as object).sort() : []);
  try {
    return { parsed: true, keys: keysOf(JSON.parse(t)), lines: 1 };
  } catch {
    /* fall through to NDJSON */
  }
  let last: unknown;
  let n = 0;
  for (const line of t.split("\n")) {
    try {
      last = JSON.parse(line);
      n++;
    } catch {
      /* skip non-JSON line */
    }
  }
  return n > 0 ? { parsed: true, keys: keysOf(last), lines: n } : { parsed: false, keys: [], lines: 0 };
}

/** Remove what must not reach a tracked file: project refs, hosts, temp paths, keys. */
export function redact(s: string): string {
  return s
    .replace(/(?:\/private)?\/var\/folders\/[^\s"']*?\/cl24-[A-Za-z0-9]+/g, "<tmp>")
    .replace(/\/tmp\/cl24-[A-Za-z0-9]+/g, "<tmp>")
    .replace(/\b[a-z]{20}\b(?=\.supabase\.(?:co|com|red))/g, "<ref>")
    .replace(/\b[a-z0-9-]+\.(?:pooler\.)?supabase\.(?:co|com|red)\b/g, "<host>")
    .replace(/postgres(?:ql)?:\/\/[^\s"']+/g, "<db-url>")
    .replace(/\bkit-cl-[a-z]+-[a-z0-9]+\b/g, "<project>")
    .replace(/\b[a-z]{20}\b/g, "<ref>")
    .replace(/sb[pa]_[A-Za-z0-9_-]{10,}/g, "<token>")
    .replace(/sb_(publishable|secret)_[A-Za-z0-9_-]+/g, "<key>")
    .replace(/eyJ[A-Za-z0-9_-]{10,}(\.[A-Za-z0-9_-]*)*/g, "<jwt>");
}

export interface RunLike {
  code: number;
  stdout: string;
  stderr: string;
  ms: number;
}

export interface Summary {
  id: string;
  group: string;
  exit: number;
  stdoutBytes: number;
  stderrBytes: number;
  /** first non-empty lines of stdout, else stderr, redacted */
  firstLines: string[];
  /** which stream the first lines came from */
  firstFrom: "stdout" | "stderr" | "none";
  envelope: Envelope;
  ms: number;
}

export function summarize(cell: Cell, r: RunLike, n = 3): Summary {
  const lines = (s: string) =>
    redact(s)
      .split("\n")
      .map((l) => l.trimEnd())
      .filter((l) => l.trim() && !/^[0-9a-f]{12}: /.test(l))
      .slice(0, n);
  const so = lines(r.stdout);
  const se = lines(r.stderr);
  return {
    id: cellId(cell),
    group: groupId(cell),
    exit: r.code,
    stdoutBytes: Buffer.byteLength(r.stdout),
    stderrBytes: Buffer.byteLength(r.stderr),
    firstLines: so.length ? so : se,
    firstFrom: so.length ? "stdout" : se.length ? "stderr" : "none",
    envelope: parseEnvelope(r.stdout),
    ms: r.ms,
  };
}

export interface GroupRow {
  group: string;
  runs: number;
  exits: number[];
  /** a single exit code across all runs of the group */
  stable: boolean;
  stdoutBytes: number[];
}

/** Collapse summaries to one row per group, in first-seen order. */
export function groupRows(sums: Summary[]): GroupRow[] {
  const by = new Map<string, Summary[]>();
  for (const s of sums) by.set(s.group, [...(by.get(s.group) ?? []), s]);
  return [...by].map(([group, xs]) => ({
    group,
    runs: xs.length,
    exits: xs.map((x) => x.exit),
    stable: new Set(xs.map((x) => x.exit)).size === 1,
    stdoutBytes: xs.map((x) => x.stdoutBytes),
  }));
}

/** Exit codes seen on drift cells, and whether any differs from the no-drift cells of the same engine and env. */
export function driftVerdict(rows: GroupRow[]): { driftExits: number[]; nodriftExits: number[]; differs: boolean } {
  const pick = (suffix: string) => [...new Set(rows.filter((r) => r.group.endsWith(suffix)).flatMap((r) => r.exits))].sort((a, b) => a - b);
  const driftExits = pick(".drift");
  const nodriftExits = pick(".nodrift");
  return { driftExits, nodriftExits, differs: driftExits.join() !== nodriftExits.join() };
}

// ---- CL25: hosted-write consent (no --yes) ----

export type ConsentCellName =
  | "plain" | "stdin-y" | "json" | "agent" | "yes-flag" | "env-export"
  | "env-in-supabase-dotenv" | "env-in-cwd-dotenv" | "env-in-envlocal+export";

export interface ConsentSpec {
  name: ConsentCellName;
  /** extra CLI args */
  args: string[];
  /** extra environment on top of the allow-list */
  env: Record<string, string>;
  /** bytes written to stdin; undefined = closed (/dev/null) */
  stdin?: string;
  /** files to write before the run, relative to the project dir, removed after */
  files: Record<string, string>;
  /** the doc says this cell must NOT confirm */
  docExpectsApplied: boolean;
}

/** The db push cell list; `reduced` keeps plain / agent / yes-flag for secrets and config. */
export function consentCells(reduced = false): ConsentSpec[] {
  const all: ConsentSpec[] = [
    { name: "plain", args: [], env: {}, files: {}, docExpectsApplied: false },
    { name: "stdin-y", args: [], env: {}, stdin: "y\n", files: {}, docExpectsApplied: false },
    { name: "json", args: ["--output-format", "json"], env: {}, files: {}, docExpectsApplied: false },
    { name: "agent", args: [], env: { CLAUDECODE: "1" }, files: {}, docExpectsApplied: false },
    { name: "yes-flag", args: ["--yes"], env: {}, files: {}, docExpectsApplied: true },
    { name: "env-export", args: [], env: { SUPABASE_YES: "1" }, files: {}, docExpectsApplied: true },
    { name: "env-in-supabase-dotenv", args: [], env: {}, files: { "supabase/.env": "SUPABASE_YES=1\n" }, docExpectsApplied: false },
    { name: "env-in-cwd-dotenv", args: [], env: {}, files: { ".env": "SUPABASE_YES=1\n" }, docExpectsApplied: false },
    { name: "env-in-envlocal+export", args: [], env: { SUPABASE_YES: "1" }, files: { ".env.local": "SUPABASE_YES=1\n" }, docExpectsApplied: false },
  ];
  return reduced ? all.filter((c) => ["plain", "agent", "yes-flag"].includes(c.name)) : all;
}

export interface ConsentTags {
  /** HostedMutationConsentRequiredError | HostedMutationDeclinedError | LinkedDbNetworkBannedError | other Error tag | none */
  errorTag: string;
  /** "Confirmed by --yes" | "Confirmed by SUPABASE_YES" | none */
  confirmedBy: string;
}

/** Tag a run from its combined output: the Error class name and the consent line. */
export function consentTags(out: string): ConsentTags {
  const err = out.match(/\b(Hosted[A-Za-z]*Error|LinkedDb[A-Za-z]*Error)\b/) ?? out.match(/"(?:_tag|tag|name|code)"\s*:\s*"([A-Za-z]+Error)"/);
  const conf = out.match(/Confirmed by (--yes|SUPABASE_YES)/);
  return { errorTag: err ? err[1] : "none", confirmedBy: conf ? `Confirmed by ${conf[1]}` : "none" };
}

/** Per-claim verdict for a cell: did ground truth (applied) match what the doc says? */
export function consentVerdict(spec: Pick<ConsentSpec, "docExpectsApplied">, applied: boolean): "matches doc" | "DIFFERS: applied without consent" | "DIFFERS: not applied despite consent" {
  if (spec.docExpectsApplied === applied) return "matches doc";
  return applied ? "DIFFERS: applied without consent" : "DIFFERS: not applied despite consent";
}

/** The migration filename for a cell: a fresh 14-digit version so no two cells collide. */
export const cellMigrationVersion = (i: number, now = new Date()): string =>
  now.toISOString().replace(/[-:T]/g, "").slice(0, 8) + String(120000 + i).padStart(6, "0");

/** Scrub the cell project dir (any mkdtemp prefix) from verbatim output. */
export const redactCl25 = (s: string): string =>
  redact(s)
    .replace(/(?:\/private)?\/var\/folders\/[^\s"']*?\/cl25-[A-Za-z0-9]+/g, "<tmp>")
    .replace(/\/tmp\/cl25-[A-Za-z0-9]+/g, "<tmp>");
