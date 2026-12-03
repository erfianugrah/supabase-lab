/**
 * Pure helpers: EXPLAIN (FORMAT JSON) summaries, timing statistics, recall.
 * No I/O, so tests/lib.test.ts covers them without Docker.
 */

export interface PlanNode {
  "Node Type"?: string;
  "Index Name"?: string;
  "Relation Name"?: string;
  "Parent Relationship"?: string;
  "Subplan Name"?: string;
  "Rows Removed by Filter"?: number;
  "Actual Rows"?: number;
  "Actual Loops"?: number;
  "Shared Hit Blocks"?: number;
  "Shared Read Blocks"?: number;
  Plans?: PlanNode[];
  [k: string]: unknown;
}

export interface ExplainDoc {
  Plan: PlanNode;
  "Execution Time"?: number;
  "Planning Time"?: number;
  JIT?: Record<string, unknown>;
  [k: string]: unknown;
}

/** The first element of the JSON array EXPLAIN returns (pg gives it already parsed, or as text). */
export function explainDoc(raw: unknown): ExplainDoc {
  const v = typeof raw === "string" ? JSON.parse(raw) : raw;
  const doc = (Array.isArray(v) ? v[0] : v) as ExplainDoc;
  if (!doc || !doc.Plan) throw new Error("not an EXPLAIN (FORMAT JSON) document");
  return doc;
}

export function allNodes(n: PlanNode, out: PlanNode[] = []): PlanNode[] {
  out.push(n);
  for (const p of n.Plans ?? []) allNodes(p, out);
  return out;
}

export interface PlanSummary {
  /** Distinct index names scanned anywhere in the plan, in plan order. */
  indexes: string[];
  /** Node types top-down, depth-first, e.g. "Limit > Index Scan(items_hnsw)". */
  shape: string;
  /** True when any scanned index name is in `hnswNames`. */
  hnswUsed: boolean;
  /** True when the plan reads the table with a Seq Scan node. */
  seqScan: boolean;
  /** Sum of Rows Removed by Filter over index scan nodes (post-filter discards). */
  indexRowsRemoved: number;
  execMs: number;
  planMs: number;
  sharedHit: number;
  sharedRead: number;
  jit: boolean;
}

function shapeOf(n: PlanNode): string {
  const label = n["Index Name"] ? `${n["Node Type"]}(${n["Index Name"]})` : (n["Node Type"] ?? "?");
  const kids = (n.Plans ?? []).map(shapeOf);
  return kids.length ? `${label} > ${kids.length > 1 ? `[${kids.join(" | ")}]` : kids[0]}` : label;
}

export function summarize(raw: unknown, hnswNames: ReadonlySet<string> | ((name: string) => boolean)): PlanSummary {
  const doc = explainDoc(raw);
  const nodes = allNodes(doc.Plan);
  const isH = typeof hnswNames === "function" ? hnswNames : (s: string) => hnswNames.has(s);
  const indexes: string[] = [];
  for (const n of nodes) {
    const ix = n["Index Name"];
    if (ix && !indexes.includes(ix)) indexes.push(ix);
  }
  let removed = 0;
  for (const n of nodes) if (n["Index Name"]) removed += (n["Rows Removed by Filter"] ?? 0) * (n["Actual Loops"] ?? 1);
  return {
    indexes,
    shape: shapeOf(doc.Plan),
    hnswUsed: indexes.some(isH),
    seqScan: nodes.some((n) => n["Node Type"] === "Seq Scan" || n["Node Type"] === "Parallel Seq Scan"),
    indexRowsRemoved: removed,
    execMs: doc["Execution Time"] ?? NaN,
    planMs: doc["Planning Time"] ?? NaN,
    sharedHit: doc.Plan["Shared Hit Blocks"] ?? 0,
    sharedRead: doc.Plan["Shared Read Blocks"] ?? 0,
    jit: doc.JIT !== undefined,
  };
}

export function median(xs: number[]): number {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** Nearest-rank percentile, p in 0..100. */
export function percentile(xs: number[], p: number): number {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * s.length));
  return s[Math.min(rank, s.length) - 1]!;
}

export const round = (x: number, d = 2): number => (Number.isFinite(x) ? Math.round(x * 10 ** d) / 10 ** d : x);

/** "12.3 (11.8-13.1)": the median and the min-max of the values (one per pass). */
export function spread(all: number[], d = 2): string {
  const xs = all.filter((x) => Number.isFinite(x));
  if (!xs.length) return "n/a";
  return `${round(median(xs), d)} (${round(Math.min(...xs), d)}-${round(Math.max(...xs), d)})`;
}

/** Fraction of the exact top-k that the approximate answer holds (denominator is the exact set, so a short answer lowers it). */
export function recall(approx: number[], exact: number[]): number {
  if (!exact.length) return NaN;
  const want = new Set(exact);
  let hit = 0;
  for (const id of new Set(approx)) if (want.has(id)) hit++;
  return hit / exact.length;
}

/** Collapse a list into "a x3, b x1" for compact evidence cells. */
export function tally(xs: string[]): string {
  const m = new Map<string, number>();
  for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1);
  return [...m.entries()].map(([k, v]) => `${k} x${v}`).join(", ");
}

/** Statement-text classes the pg_stat_statements module separates. */
export function isVectorStatement(q: string): boolean {
  return /embedding/.test(q) && /\bitems\b/.test(q);
}

/** The pgvector NOTICE about the HNSW graph outgrowing maintenance_work_mem, as the server prints it. */
export function parseGraphNotice(msg: string): { tuples: number } | undefined {
  const m = /hnsw graph no longer fits into maintenance_work_mem after (\d+) tuples/.exec(msg);
  return m ? { tuples: Number(m[1]) } : undefined;
}
