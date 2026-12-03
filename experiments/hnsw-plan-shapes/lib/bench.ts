/**
 * The arm runner HP01 uses: one SQL shape over a fixed list of query vectors,
 * with the plan read from EXPLAIN (ANALYZE, BUFFERS), the result checked
 * against an exact top-k, and the latency taken from timed passes that are
 * interleaved with the other arms (A, B, C, A, B, C, ...) so warm-up and drift
 * favour no arm.
 */
import type { Client } from "pg";
import type { Query } from "./data";
import { median, percentile, recall, round, spread, summarize, tally, type PlanSummary } from "./plan";

export const K = 10;
export const PASSES = 5;

export interface Statement {
  text: string;
  values: unknown[];
}

export interface Arm {
  key: string;
  label: string;
  /** Statement for one query vector. */
  stmt: (q: Query) => Statement;
  /** Session statements run before the arm's queries (SET ..., PREPARE ...). */
  before?: string[];
  /** Session statements run after (RESET ..., DEALLOCATE ...). */
  after?: string[];
  /** Exact-answer filter, e.g. `where tenant = 10`; "" for none. */
  filter: string;
  /** Query vectors this arm runs. */
  queries: Query[];
}

export interface ArmResult {
  key: string;
  label: string;
  plan: PlanSummary[];
  hnswUsed: "yes" | "no" | "mixed";
  indexes: string;
  shapes: string;
  rowsMin: number;
  rowsMean: number;
  /** Query vectors whose answer held fewer than K rows. */
  shortAnswers: number;
  recallMean: number;
  recallMin: number;
  execMsP50: number;
  wallPassP50: number[];
  wallMax: number;
  blocksP50: number;
  removedP50: number;
  jit: boolean;
  /** Distinct errors seen, "" when none. */
  errors: string;
  /** EXPLAIN (ANALYZE, BUFFERS) text of the first query, for the artifact. */
  evidence: string;
}

const hnswName = (n: string) => n.startsWith("items_hnsw");

async function run(c: Client, a: Arm, q: Query): Promise<{ ids: number[]; ms: number }> {
  const s = a.stmt(q);
  const t0 = performance.now();
  const r = await c.query(s.text, s.values);
  const ms = performance.now() - t0;
  return { ids: r.rows.map((x: { id: number | string }) => Number(x.id)), ms };
}

/** Exact top-K for a filter and query: the planner may use neither the HNSW index nor a bitmap scan. */
export async function exactTop(c: Client, filter: string, q: Query, table = "items"): Promise<number[]> {
  await c.query("begin");
  try {
    await c.query("set local enable_indexscan = off");
    await c.query("set local enable_bitmapscan = off");
    const r = await c.query(`select id from ${table} ${filter} order by embedding <=> $1 limit ${K}`, [q.lit]);
    return r.rows.map((x: { id: number }) => Number(x.id));
  } finally {
    await c.query("rollback");
  }
}

export class Truth {
  private memo = new Map<string, number[]>();
  constructor(private c: Client) {}
  async get(filter: string, q: Query): Promise<number[]> {
    const k = `${filter}|${q.lit}`;
    let v = this.memo.get(k);
    if (!v) {
      v = await exactTop(this.c, filter, q);
      this.memo.set(k, v);
    }
    return v;
  }
}

async function apply(c: Client, stmts?: string[]): Promise<void> {
  for (const s of stmts ?? []) await c.query(s);
}

/**
 * Run every arm: a warm-up and EXPLAIN pass per arm (plan, buffers, recall),
 * then PASSES timed passes over all arms in a rotating order.
 */
export async function runArms(c: Client, arms: Arm[], truth: Truth, log: (m: string) => void): Promise<ArmResult[]> {
  const partial = new Map<string, {
    plan: PlanSummary[]; recalls: number[]; rows: number[]; wall: number[][]; err: Set<string>; text: string;
  }>();
  for (const a of arms) {
    const acc = { plan: [] as PlanSummary[], recalls: [] as number[], rows: [] as number[], wall: [] as number[][], err: new Set<string>(), text: "" };
    partial.set(a.key, acc);
    await apply(c, a.before);
    try {
      for (const q of a.queries) {
        try {
          const w = await run(c, a, q); // warm-up, discarded for timing; its ids score recall
          const ex = await truth.get(a.filter, q);
          acc.recalls.push(recall(w.ids, ex));
          acc.rows.push(w.ids.length);
          const s = a.stmt(q);
          const r = await c.query(`explain (analyze, buffers, timing off, format json) ${s.text}`, s.values);
          acc.plan.push(summarize(r.rows[0]["QUERY PLAN"], hnswName));
          if (!acc.text) {
            const t = await c.query(`explain (analyze, buffers, timing off) ${s.text}`, s.values);
            acc.text = `${s.text.length > 400 ? `${s.text.slice(0, 400)}...` : s.text}\n${t.rows.map((x: Record<string, string>) => x["QUERY PLAN"]).join("\n")}`;
          }
        } catch (e) {
          acc.err.add((e as Error).message.slice(0, 160));
        }
      }
    } finally {
      await apply(c, a.after);
    }
    log(`  ${a.key}: warm-up and plan pass done`);
  }
  for (let pass = 0; pass < PASSES; pass++) {
    const order = arms.map((_, i) => arms[(i + pass) % arms.length]!);
    for (const a of order) {
      const acc = partial.get(a.key)!;
      const times: number[] = [];
      await apply(c, a.before);
      try {
        for (const q of a.queries) {
          try {
            times.push((await run(c, a, q)).ms);
          } catch (e) {
            acc.err.add((e as Error).message.slice(0, 160));
          }
        }
      } finally {
        await apply(c, a.after);
      }
      acc.wall.push(times);
    }
  }
  return arms.map((a) => {
    const acc = partial.get(a.key)!;
    const used = acc.plan.map((p) => p.hnswUsed);
    const all = acc.wall.flat();
    return {
      key: a.key,
      label: a.label,
      plan: acc.plan,
      hnswUsed: used.length && used.every(Boolean) ? "yes" : used.some(Boolean) ? "mixed" : "no",
      indexes: tally(acc.plan.map((p) => (p.indexes.length ? p.indexes.join("+") : "none"))),
      shapes: tally(acc.plan.map((p) => p.shape)),
      rowsMin: acc.rows.length ? Math.min(...acc.rows) : NaN,
      rowsMean: acc.rows.length ? acc.rows.reduce((x, y) => x + y, 0) / acc.rows.length : NaN,
      shortAnswers: acc.rows.filter((n) => n < K).length,
      recallMean: acc.recalls.length ? acc.recalls.reduce((x, y) => x + y, 0) / acc.recalls.length : NaN,
      recallMin: acc.recalls.length ? Math.min(...acc.recalls) : NaN,
      execMsP50: median(acc.plan.map((p) => p.execMs)),
      wallPassP50: acc.wall.map((t) => median(t)),
      wallMax: all.length ? Math.max(...all) : NaN,
      blocksP50: median(acc.plan.map((p) => p.sharedHit + p.sharedRead)),
      removedP50: median(acc.plan.map((p) => p.indexRowsRemoved)),
      jit: acc.plan.some((p) => p.jit),
      errors: [...acc.err].join("; "),
      evidence: acc.text,
    };
  });
}

/** Flat measurement cells for one arm result. */
export function cells(r: ArmResult): Record<string, number | string> {
  return {
    hnsw_index_used: r.hnswUsed,
    indexes_scanned: r.indexes,
    plan_shape: r.shapes,
    queries: r.plan.length,
    rows_returned_min: r.rowsMin,
    rows_returned_mean: round(r.rowsMean, 2),
    queries_with_fewer_than_10_rows: r.shortAnswers,
    recall_at_10_mean: round(r.recallMean, 3),
    recall_at_10_min: round(r.recallMin, 2),
    wall_ms_p50_passes: spread(r.wallPassP50),
    wall_ms_max: round(r.wallMax),
    explain_exec_ms_p50: round(r.execMsP50),
    shared_blocks_p50: Math.round(r.blocksP50),
    index_rows_removed_by_filter_p50: Math.round(r.removedP50),
    jit_in_plan: r.jit ? "yes" : "no",
    ...(r.errors ? { errors: r.errors } : {}),
  };
}

export { percentile };
