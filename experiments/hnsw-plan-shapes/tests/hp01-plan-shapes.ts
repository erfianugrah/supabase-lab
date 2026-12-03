/**
 * HP01 - which query shapes use an HNSW index, and what a tenant filter,
 * iterative scans and per-tenant partial indexes do to the answer.
 *
 * Dataset (lib/data.ts): 100,000 rows of vector(384), 100 clusters, synthetic;
 * table `items(id, tenant, tenant_c, embedding)` with B-tree indexes on both
 * tenant columns and ONE HNSW index `items_hnsw` (vector_cosine_ops, pgvector
 * defaults m=16, ef_construction=64). hnsw.ef_search is the default 40 unless
 * an arm says otherwise; LIMIT is 10. Query vectors are 12 held-out vectors
 * per set (none is a row of the table). Recall@10 is against an exact scan
 * with enable_indexscan and enable_bitmapscan off, under the same filter.
 *
 * Per arm: one discarded warm-up run and one EXPLAIN (ANALYZE, BUFFERS, TIMING
 * OFF) per query vector (plan shape, index names, shared blocks, rows removed
 * by an index filter), then 3 timed passes over all arms in a rotating order
 * (A B C, B C A, C A B) of the plain statement, client-side wall time over
 * loopback. wall_ms_p50_passes is the median of the 12 per-query times for
 * each pass, reported as median (min-max) over the 3 passes. Load on the
 * host during the run is in HP00's host_load cells.
 *
 * Result ids (one per arm and image; `<img>` is `pgvector` or `supabase`):
 *   HP01-setup-<img>   dataset, build time, index sizes
 *   HP01-S1..S11       unfiltered shapes (no tenant filter)
 *   HP01-F1..F5-<t>    tenant filter on the independent `tenant` column,
 *                      one global index; <t> is t0 (30% of rows), t1 (4%),
 *                      t10 (0.85%)
 *   HP01-F1c..F4c-<t>  the same on `tenant_c` (a tenant's rows are whole
 *                      clusters, and its queries come from its own clusters)
 *   HP01-F6..F8-<t>    after creating one partial HNSW index per measured
 *                      tenant: literal tenant, bound parameter (custom plan),
 *                      PREPARE with plan_cache_mode = force_generic_plan
 *   HP01-auto-<img>    the plan a named prepared statement gets across 12
 *                      executions under the default plan_cache_mode
 *
 * HPL_ECS=<size> forces effective_cache_size on the image(s) under test; the
 * Supabase image ships 128MB and the pgvector image 4GB (HP00), and a plan
 * that differs between the two images could come from either that setting or
 * the pgvector version. The setup result records the value in force.
 *
 * Pass/fail: none; every arm is "info". The module records, it does not judge.
 *
 * Not settled by this module: recall on real embeddings (synthetic clusters),
 * any dataset other than 100k rows x 384 dimensions, concurrent load, a cold
 * cache, the effect of parallel workers on the materialized shapes beyond
 * what the plan shows, and a hosted project's settings.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { cells, runArms, Truth, type Arm, type ArmResult } from "../lib/bench";
import { clustersOfTenantC, loadTable, makeQueries, N_CLUSTERS, N_ROWS, DIM, type Query } from "../lib/data";
import { summarize } from "../lib/plan";
import { hostFacts, images, one, skipReason, withRig, type Image } from "../lib/rig";

const ID = "HP01";
const NQ = 12;
const CLASSES = [
  { k: "t0", t: 0, name: "broad tenant, 30% of rows" },
  { k: "t1", t: 1, name: "medium tenant, 4% of rows" },
  { k: "t10", t: 10, name: "small tenant, 0.85% of rows (1% for tenant_c)" },
];

const plain = (text: string, vals: (q: Query) => unknown[] = (q) => [q.lit]) => (q: Query) => ({ text, values: vals(q) });

function unfiltered(qs: Query[]): Arm[] {
  const mk = (key: string, label: string, text: string, extra: Partial<Arm> = {}, vals?: (q: Query) => unknown[]): Arm => ({
    key, label, stmt: plain(text, vals), filter: "", queries: qs, ...extra,
  });
  return [
    mk("S1", "plain ORDER BY embedding <=> $1 LIMIT 10", "select id from items order by embedding <=> $1 limit 10"),
    mk("S2", "WITH x AS MATERIALIZED (distance in the CTE), ORDER BY d outside",
      "with x as materialized (select id, embedding <=> $1 as d from items) select id from x order by d limit 10"),
    mk("S3", "WITH x AS NOT MATERIALIZED (distance in the CTE), ORDER BY d outside",
      "with x as not materialized (select id, embedding <=> $1 as d from items) select id from x order by d limit 10"),
    mk("S4", "distance in a subquery, ORDER BY d outside",
      "select id from (select id, embedding <=> $1 as d from items) s order by d limit 10"),
    mk("S5", "distance in a subquery with OFFSET 0, ORDER BY d outside",
      "select id from (select id, embedding <=> $1 as d from items offset 0) s order by d limit 10"),
    mk("S6", "WITH x AS MATERIALIZED (ORDER BY and LIMIT inside the CTE)",
      "with x as materialized (select id from items order by embedding <=> $1 limit 10) select id from x"),
    mk("S7", "ORDER BY 1 - (embedding <=> $1) DESC (similarity form)",
      "select id from items order by 1 - (embedding <=> $1) desc limit 10"),
    mk("S8", "WHERE embedding <=> $1 < 0.6 ORDER BY embedding <=> $1 LIMIT 10",
      "select id from items where embedding <=> $1 < 0.6 order by embedding <=> $1 limit 10"),
    mk("S9", "S1 as PREPARE, plan_cache_mode = force_generic_plan",
      "", {
        before: ["deallocate all", "prepare s9 as select id from items order by embedding <=> $1 limit 10", "set plan_cache_mode = force_generic_plan"],
        after: ["reset plan_cache_mode", "deallocate all"],
        stmt: (q) => ({ text: `execute s9('${q.lit}')`, values: [] }),
      }),
    mk("S10", "LIMIT as a bound parameter ($2 = 10), custom plan",
      "select id from items order by embedding <=> $1 limit $2", {}, (q) => [q.lit, 10]),
    mk("S11", "LIMIT as a parameter, PREPARE with plan_cache_mode = force_generic_plan",
      "", {
        before: ["deallocate all", "prepare s11 as select id from items order by embedding <=> $1 limit $2", "set plan_cache_mode = force_generic_plan"],
        after: ["reset plan_cache_mode", "deallocate all"],
        stmt: (q) => ({ text: `execute s11('${q.lit}', 10)`, values: [] }),
      }),
  ];
}

/** Tenant-filter arms on the global index only (no partial index exists yet). */
function filteredGlobal(qAll: Query[]): Arm[] {
  const arms: Arm[] = [];
  for (const c of CLASSES) {
    const f = `where tenant = ${c.t}`;
    const base = `select id from items ${f} order by embedding <=> $1 limit 10`;
    const mk = (key: string, label: string, text: string, extra: Partial<Arm> = {}): Arm => ({
      key: `${key}-${c.k}`, label: `${label} [${c.name}]`, stmt: plain(text), filter: f, queries: qAll, ...extra,
    });
    arms.push(
      mk("F1", "WHERE tenant = n ORDER BY distance LIMIT 10, global index, planner's choice", base),
      mk("F2", "F1 with hnsw.iterative_scan = strict_order", base, {
        before: ["set hnsw.iterative_scan = strict_order"], after: ["reset hnsw.iterative_scan"] }),
      mk("F3", "F1 with hnsw.iterative_scan = relaxed_order", base, {
        before: ["set hnsw.iterative_scan = relaxed_order"], after: ["reset hnsw.iterative_scan"] }),
      mk("F4", "F1 with hnsw.ef_search = 200", base, {
        before: ["set hnsw.ef_search = 200"], after: ["reset hnsw.ef_search"] }),
      mk("F5", "filtered distance in a MATERIALIZED CTE, ORDER BY d outside",
        `with x as materialized (select id, embedding <=> $1 as d from items ${f}) select id from x order by d limit 10`),
    );
    // Correlated tenant: queries come from the tenant's own clusters.
    const qc = makeQueries(NQ, clustersOfTenantC(c.t));
    const fc = `where tenant_c = ${c.t}`;
    const basec = `select id from items ${fc} order by embedding <=> $1 limit 10`;
    const mkc = (key: string, label: string, extra: Partial<Arm> = {}): Arm => ({
      key: `${key}-${c.k}`, label: `${label} [tenant_c, ${c.name}]`, stmt: plain(basec), filter: fc, queries: qc, ...extra,
    });
    arms.push(
      mkc("F1c", "tenant_c filter, global index, planner's choice"),
      mkc("F2c", "tenant_c filter, hnsw.iterative_scan = strict_order", {
        before: ["set hnsw.iterative_scan = strict_order"], after: ["reset hnsw.iterative_scan"] }),
      mkc("F3c", "tenant_c filter, hnsw.iterative_scan = relaxed_order", {
        before: ["set hnsw.iterative_scan = relaxed_order"], after: ["reset hnsw.iterative_scan"] }),
      mkc("F4c", "tenant_c filter, hnsw.ef_search = 200", {
        before: ["set hnsw.ef_search = 200"], after: ["reset hnsw.ef_search"] }),
    );
  }
  return arms;
}

/** Arms once the per-tenant partial indexes exist. */
function filteredPartial(qAll: Query[]): Arm[] {
  const arms: Arm[] = [];
  for (const c of CLASSES) {
    const f = `where tenant = ${c.t}`;
    const mk = (key: string, label: string, extra: Partial<Arm>): Arm => ({
      key: `${key}-${c.k}`, label: `${label} [${c.name}]`, filter: f, queries: qAll, stmt: plain(""), ...extra,
    });
    arms.push(
      mk("F6", "partial index exists, tenant as a literal in the statement", {
        stmt: plain(`select id from items ${f} order by embedding <=> $1 limit 10`) }),
      mk("F7", "partial index exists, tenant as a bound parameter ($2), custom plan", {
        stmt: plain("select id from items where tenant = $2 order by embedding <=> $1 limit 10", (q) => [q.lit, c.t]) }),
      mk("F8", "partial index exists, tenant as a parameter, plan_cache_mode = force_generic_plan", {
        before: ["deallocate all", "prepare f8 as select id from items where tenant = $2 order by embedding <=> $1 limit 10", "set plan_cache_mode = force_generic_plan"],
        after: ["reset plan_cache_mode", "deallocate all"],
        stmt: (q) => ({ text: `execute f8('${q.lit}', ${c.t})`, values: [] }) }),
    );
  }
  return arms;
}

function result(img: Image, a: ArmResult): TestResult {
  return {
    id: `${ID}-${a.key}-${img.key}`,
    title: `${a.label} (${img.tag})`,
    status: a.errors && a.plan.length === 0 ? "fail" : "info",
    detail: `hnsw index used: ${a.hnswUsed}; ${a.indexes}; recall@10 ${a.recallMean.toFixed(3)}; wall p50 ${a.wallPassP50.map((x) => x.toFixed(1)).join("/")} ms`,
    measurements: cells(a),
    evidence: a.evidence,
  };
}

async function onImage(img: Image, log: (m: string) => void): Promise<TestResult[]> {
  const out: TestResult[] = [];
  // HPL_ECS (e.g. 4GB) sets effective_cache_size on this image, to separate a settings difference from a pgvector one.
  const settings: Record<string, string> = { maintenance_work_mem: "512MB" };
  if (process.env.HPL_ECS) settings.effective_cache_size = process.env.HPL_ECS;
  await withRig(img, { role: `hp01-${img.key}`, port: img.portBase, settings }, async (r) => {
    const c = await r.client();
    await c.query("create extension if not exists vector with schema public");
    const loadMs = await loadTable(c);
    const t0 = performance.now();
    await c.query("create index items_hnsw on items using hnsw (embedding vector_cosine_ops)");
    const buildMs = Math.round(performance.now() - t0);
    await c.query("analyze items");
    const setup: Record<string, string | number> = {
      rows: N_ROWS,
      dimensions: DIM,
      clusters: N_CLUSTERS,
      pgvector: await one(c, "select extversion from pg_extension where extname = 'vector'"),
      server_version: await one(c, "select current_setting('server_version')"),
      maintenance_work_mem_for_build: await one(c, "show maintenance_work_mem"),
      load_ms: loadMs,
      hnsw_build_ms_single_build: buildMs,
      table_bytes: Number(await one(c, "select pg_table_size('items')")),
      hnsw_index_bytes: Number(await one(c, "select pg_relation_size('items_hnsw')")),
      btree_tenant_index_bytes: Number(await one(c, "select pg_relation_size('items_tenant_idx')")),
      ef_search: await one(c, "show hnsw.ef_search"),
      effective_cache_size: await one(c, "show effective_cache_size"),
      effective_cache_size_forced_by_HPL_ECS: process.env.HPL_ECS ?? "no",
      host_load_1m_at_start: (await hostFacts()).host_load_1m ?? -1,
      host_load_5m_at_start: (await hostFacts()).host_load_5m ?? -1,
      jit_setting: await one(c, "show jit"),
      max_parallel_workers_per_gather: await one(c, "show max_parallel_workers_per_gather"),
    };
    // What ANALYZE's sample made of each tenant's share (true shares: 0.3, 0.04, 0.0085): the planner's
    // choice between the HNSW index and the tenant B-tree can depend on it.
    for (const t of [0, 1, 10]) {
      const f = await c.query(
        "select (most_common_freqs)[array_position(most_common_vals::text::int[], $1)] as f from pg_stats where tablename = 'items' and attname = 'tenant'",
        [t],
      );
      setup[`analyze_estimated_share_tenant_${t}`] = f.rows[0]?.f === null || f.rows[0]?.f === undefined ? "not in MCV list" : Number(f.rows[0].f);
    }
    out.push({ id: `${ID}-setup-${img.key}`, title: `HP01 dataset and index (${img.tag})`, status: "info", measurements: setup });
    const truth = new Truth(c);
    const qAll = makeQueries(NQ);

    log(`HP01 ${img.key}: phase A (global index only)`);
    const phaseA = await runArms(c, [...unfiltered(qAll), ...filteredGlobal(qAll)], truth, log);
    for (const a of phaseA) out.push(result(img, a));

    log(`HP01 ${img.key}: phase B (per-tenant partial indexes)`);
    const partialInfo: Record<string, string | number> = {};
    for (const cl of CLASSES) {
      const t1 = performance.now();
      await c.query(`create index items_hnsw_${cl.k} on items using hnsw (embedding vector_cosine_ops) where tenant = ${cl.t}`);
      partialInfo[`partial_${cl.k}_build_ms`] = Math.round(performance.now() - t1);
      partialInfo[`partial_${cl.k}_bytes`] = Number(await one(c, `select pg_relation_size('items_hnsw_${cl.k}')`));
    }
    await c.query("analyze items");
    out.push({ id: `${ID}-partial-setup-${img.key}`, title: `HP01 per-tenant partial HNSW indexes (${img.tag})`, status: "info", measurements: partialInfo });
    const phaseB = await runArms(c, filteredPartial(qAll), truth, log);
    for (const a of phaseB) out.push(result(img, a));

    // A named prepared statement under the default plan_cache_mode.
    const seq: string[] = [];
    await c.query("deallocate all");
    await c.query("prepare auto1 as select id from items where tenant = $2 order by embedding <=> $1 limit 10");
    const q0 = qAll[0]!;
    for (let i = 1; i <= 12; i++) {
      const e = await c.query(`explain (analyze, buffers, timing off, format json) execute auto1('${q0.lit}', 10)`);
      const s = summarize(e.rows[0]["QUERY PLAN"], (n) => n.startsWith("items_hnsw"));
      seq.push(`${i}:${s.indexes.join("+") || "none"}`);
    }
    await c.query("deallocate all");
    out.push({
      id: `${ID}-auto-${img.key}`,
      title: `Named PREPARE, tenant = $2, default plan_cache_mode, executions 1-12 (${img.tag})`,
      status: "info",
      detail: seq.join(" "),
      measurements: {
        plan_cache_mode: await one(c, "show plan_cache_mode"),
        index_by_execution: seq.join(" "),
        host_load_1m_at_end_of_image: (await hostFacts()).host_load_1m ?? -1,
      },
    });
    await c.end();
  });
  return out;
}

const mod: TestModule = {
  id: ID,
  title: "HNSW plan shapes: unfiltered, tenant-filtered, iterative scan, partial indexes",
  where: "local",
  requires: [],
  async run(ctx: Ctx): Promise<TestResult[]> {
    const why = await skipReason();
    if (why) return [{ id: ID, title: this.title, status: "skip", detail: why }];
    const out: TestResult[] = [];
    for (const img of images()) {
      try {
        out.push(...(await onImage(img, ctx.log)));
      } catch (e) {
        out.push({ id: `${ID}-${img.key}`, title: this.title, status: "fail", detail: `threw: ${(e as Error).message}` });
      }
    }
    return out;
  },
};

export default mod;
