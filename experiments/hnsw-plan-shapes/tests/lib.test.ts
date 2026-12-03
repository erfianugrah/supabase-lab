/**
 * Unit tests for the pure helpers (no Docker): the dataset generator is
 * deterministic and has the tenant layout the modules claim, the EXPLAIN
 * summariser reads index names and post-filter discards, and the statistics
 * helpers behave on the edge cases the modules hit (NaN cells, short answers).
 * Run: `make test` or `bun test experiments/hnsw-plan-shapes` from the repo root.
 */
import { describe, expect, test } from "bun:test";
import {
  clustersOfTenantC,
  DIM,
  generateRows,
  makeCenters,
  makeQueries,
  mulberry32,
  N_CLUSTERS,
  N_ROWS,
  tenantAssignment,
  tenantCOfCluster,
  tenantSizes,
  vecLiteral,
} from "../lib/data";
import { median, parseGraphNotice, percentile, recall, spread, summarize, tally } from "../lib/plan";

const cos = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!;
  return s;
};
const parse = (lit: string) => Float64Array.from(lit.slice(1, -1).split(",").map(Number));

describe("dataset generator", () => {
  test("the PRNG is deterministic per seed and stays in [0, 1)", () => {
    const a = mulberry32(7);
    const b = mulberry32(7);
    for (let i = 0; i < 100; i++) {
      const x = a();
      expect(x).toBe(b());
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
    }
    expect(mulberry32(7)()).not.toBe(mulberry32(8)());
  });

  test("tenant sizes sum to the row count and the shuffle keeps them exact", () => {
    expect(tenantSizes().reduce((a, b) => a + b, 0)).toBe(N_ROWS);
    const t = tenantAssignment(mulberry32(369));
    const counts = new Map<number, number>();
    for (const x of t) counts.set(x, (counts.get(x) ?? 0) + 1);
    expect(counts.get(0)).toBe(30_000);
    expect(counts.get(1)).toBe(4_000);
    expect(counts.get(10)).toBe(850);
    expect(counts.size).toBe(50);
    expect(tenantAssignment(mulberry32(369))).toEqual(t);
  });

  test("tenant_c groups whole clusters and the two mappings agree", () => {
    const seen = new Set<number>();
    for (let t = 0; t <= 43; t++) {
      for (const c of clustersOfTenantC(t)) {
        expect(tenantCOfCluster(c)).toBe(t);
        seen.add(c);
      }
    }
    expect(seen.size).toBe(N_CLUSTERS);
    expect(clustersOfTenantC(0).length).toBe(30);
    expect(clustersOfTenantC(1).length).toBe(4);
    expect(clustersOfTenantC(10)).toEqual([66]);
    expect(clustersOfTenantC(44)).toEqual([]);
  });

  test("vecLiteral is the pgvector text form with at most four decimals", () => {
    expect(vecLiteral([0.123456, -0.5, 0])).toBe("[0.1235,-0.5,0]");
    expect(vecLiteral(new Float64Array(DIM)).split(",").length).toBe(DIM);
  });

  test("rows are reproducible, 384-dimensional, unit length and close to their cluster centre", () => {
    const centers = makeCenters(mulberry32(368));
    const first = [...Array(3)].map(() => 0);
    let n = 0;
    for (const r of generateRows()) {
      first[n] = r.id;
      const v = parse(r.lit);
      expect(v.length).toBe(DIM);
      expect(Math.sqrt(cos(v, v))).toBeCloseTo(1, 2);
      expect(cos(v, centers[r.cluster]!)).toBeGreaterThan(0.7);
      if (++n === 3) break;
    }
    expect(first).toEqual([1, 2, 3]);
    const again = generateRows().next().value!;
    expect(again.lit).toBe(generateRows().next().value!.lit);
  });

  test("held-out queries are not table rows and a tenant's queries come from its own clusters", () => {
    const rowLits = new Set<string>();
    let n = 0;
    for (const r of generateRows()) {
      rowLits.add(r.lit);
      if (++n === 200) break;
    }
    const qs = makeQueries(12);
    expect(qs.length).toBe(12);
    for (const q of qs) expect(rowLits.has(q.lit)).toBe(false);
    const centers = makeCenters(mulberry32(368));
    const q10 = makeQueries(4, clustersOfTenantC(10));
    for (const q of q10) {
      const v = parse(q.lit);
      expect(cos(v, centers[66]!)).toBeGreaterThan(0.7);
      expect(cos(v, centers[0]!)).toBeLessThan(0.3);
    }
  });
});

describe("EXPLAIN summary", () => {
  const hnsw = (n: string) => n.startsWith("items_hnsw");
  const indexPlan = [
    {
      Plan: {
        "Node Type": "Limit",
        "Shared Hit Blocks": 700,
        "Shared Read Blocks": 20,
        Plans: [
          { "Node Type": "Index Scan", "Index Name": "items_hnsw", "Rows Removed by Filter": 38, "Actual Loops": 1 },
        ],
      },
      "Execution Time": 1.25,
      "Planning Time": 0.2,
    },
  ];
  const seqPlan = [
    {
      Plan: {
        "Node Type": "Limit",
        Plans: [{ "Node Type": "Sort", Plans: [{ "Node Type": "Seq Scan", "Relation Name": "items" }] }],
      },
      "Execution Time": 50,
      JIT: { Functions: 3 },
    },
  ];

  test("an HNSW index scan is recognised, with its post-filter discards and blocks", () => {
    const s = summarize(indexPlan, hnsw);
    expect(s.hnswUsed).toBe(true);
    expect(s.indexes).toEqual(["items_hnsw"]);
    expect(s.shape).toBe("Limit > Index Scan(items_hnsw)");
    expect(s.indexRowsRemoved).toBe(38);
    expect(s.sharedHit + s.sharedRead).toBe(720);
    expect(s.execMs).toBe(1.25);
    expect(s.jit).toBe(false);
  });

  test("a sequential scan plan has no index and reports JIT", () => {
    const s = summarize(JSON.stringify(seqPlan), hnsw);
    expect(s.hnswUsed).toBe(false);
    expect(s.seqScan).toBe(true);
    expect(s.indexes).toEqual([]);
    expect(s.jit).toBe(true);
  });

  test("a B-tree index on another column is an index but not the HNSW one", () => {
    const p = [{ Plan: { "Node Type": "Index Scan", "Index Name": "items_tenant_idx" } }];
    const s = summarize(p, hnsw);
    expect(s.indexes).toEqual(["items_tenant_idx"]);
    expect(s.hnswUsed).toBe(false);
  });

  test("a document without a Plan is rejected", () => {
    expect(() => summarize([{}], hnsw)).toThrow();
  });
});

describe("statistics helpers", () => {
  test("median and percentile", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
    expect(Number.isNaN(median([]))).toBe(true);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95)).toBe(10);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 50)).toBe(5);
  });

  test("spread reports the median and the min-max and skips NaN cells", () => {
    expect(spread([1, 2, 3])).toBe("2 (1-3)");
    expect(spread([Number.NaN, Number.NaN])).toBe("n/a");
    expect(spread([2, Number.NaN, 4], 1)).toBe("3 (2-4)");
  });

  test("recall counts against the exact set, so a short answer lowers it", () => {
    expect(recall([1, 2, 3], [1, 2, 3, 4])).toBe(0.75);
    expect(recall([], [1, 2])).toBe(0);
    expect(recall([9, 9, 1], [1, 2])).toBe(0.5);
    expect(Number.isNaN(recall([1], []))).toBe(true);
  });

  test("tally collapses repeats", () => {
    expect(tally(["a", "b", "a"])).toBe("a x2, b x1");
  });

  test("the graph notice is parsed from the server's text", () => {
    expect(parseGraphNotice("hnsw graph no longer fits into maintenance_work_mem after 28368 tuples")).toEqual({ tuples: 28368 });
    expect(parseGraphNotice("something else")).toBeUndefined();
  });
});
