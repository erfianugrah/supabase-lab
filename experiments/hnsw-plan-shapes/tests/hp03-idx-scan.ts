/**
 * HP03 - what pg_stat_user_indexes.idx_scan counts under each query shape,
 * which per-tenant partial indexes get scans, and what a rebuild, a reset or a
 * restart does to the counters.
 *
 * Image: pgvector/pgvector:0.8.7-pg17 (PostgreSQL 17.12, pgvector 0.8.7),
 * shared_buffers=512MB, maintenance_work_mem=512MB. Table `items` is the full
 * HP01 dataset (100,000 rows x 384 dimensions) with one global HNSW index
 * `items_hnsw`, B-tree indexes on `tenant` and `tenant_c`, and 50 partial HNSW
 * indexes `items_hnsw_t0` .. `items_hnsw_t49` (`WHERE tenant = n`), one per
 * tenant. Counters are read from a second connection after the workload
 * connection ran pg_stat_force_next_flush() and a further statement, so a
 * delta is not a flush-timing artefact.
 *
 *   HP03a-<shape>   20 executions of the shape; the idx_scan delta of every
 *                   index of `items` that moved (cells name them). Shapes:
 *                   S1 plain, S2 MATERIALIZED CTE with the distance column,
 *                   S3 NOT MATERIALIZED CTE, S5 subquery with OFFSET 0,
 *                   S7 similarity form (1 - distance), T1 tenant literal,
 *                   T2 tenant bound parameter (extended protocol), T3 tenant
 *                   parameter under force_generic_plan, X1 plain EXPLAIN
 *                   (no ANALYZE) of S1, X2 EXPLAIN (ANALYZE) of S1.
 *   HP03b           the partial indexes after the whole workload: how many
 *                   have idx_scan > 0, their sizes, and the size of the ones
 *                   never scanned.
 *   HP03c-<op>      idx_scan, last_idx_scan, index OID and relfilenode of
 *                   items_hnsw before and after one operation, each preceded
 *                   by 5 scans: REINDEX INDEX, REINDEX INDEX CONCURRENTLY,
 *                   DROP INDEX + CREATE INDEX, CREATE INDEX CONCURRENTLY a
 *                   twin + DROP the old + RENAME, VACUUM FULL items,
 *                   pg_stat_reset_single_table_counters on the index.
 *   HP03d-<how>     the same counters across a clean restart (SIGINT fast
 *                   shutdown, then start) and a killed one (SIGKILL, then
 *                   start; crash recovery).
 *
 * Pass/fail: none; every result is "info".
 *
 * Not settled by this module: another PostgreSQL major (counters are
 * reported from 17.12; PostgreSQL 18 changed some statistics views), a
 * managed project's restart or maintenance behaviour, and replicas (counters
 * are per server; nothing here read a standby).
 */
import type { Client } from "pg";
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { loadTable, makeQueries, type Query } from "../lib/data";
import { primary, one, skipReason, withRig, type Rig } from "../lib/rig";

const ID = "HP03";
const N = 20;

interface Counts {
  name: string;
  idxScan: number;
  lastScan: string;
  tupRead: number;
  oid: string;
  bytes: number;
}

async function counts(r: Rig): Promise<Map<string, Counts>> {
  const m = await r.client();
  try {
    const rows = await m.query(
      `select s.indexrelname as name, s.idx_scan, coalesce(to_char(s.last_idx_scan at time zone 'utc', 'HH24:MI:SS'), 'null') as last_scan,
              s.idx_tup_read, s.indexrelid::text as oid, pg_relation_size(s.indexrelid) as bytes
         from pg_stat_user_indexes s where s.relname = 'items' order by 1`,
    );
    const out = new Map<string, Counts>();
    for (const x of rows.rows as Record<string, string>[]) {
      out.set(x.name!, {
        name: x.name!,
        idxScan: Number(x.idx_scan),
        lastScan: x.last_scan!,
        tupRead: Number(x.idx_tup_read),
        oid: x.oid!,
        bytes: Number(x.bytes),
      });
    }
    return out;
  } finally {
    await m.end();
  }
}

async function flush(w: Client): Promise<void> {
  await w.query("select pg_stat_force_next_flush()");
  await w.query("select 1");
}

function delta(before: Map<string, Counts>, after: Map<string, Counts>): { name: string; d: number }[] {
  const out: { name: string; d: number }[] = [];
  for (const [k, a] of after) {
    const d = a.idxScan - (before.get(k)?.idxScan ?? 0);
    if (d !== 0) out.push({ name: k, d });
  }
  return out;
}

const BASE = "select id from items order by embedding <=> ";

interface Shape {
  key: string;
  label: string;
  run: (w: Client, q: Query, i: number) => Promise<void>;
  setup?: (w: Client) => Promise<void>;
  teardown?: (w: Client) => Promise<void>;
}

const SHAPES: Shape[] = [
  { key: "S1", label: "plain ORDER BY embedding <=> $1 LIMIT 10", run: async (w, q) => void (await w.query(`${BASE}$1 limit 10`, [q.lit])) },
  {
    key: "S2",
    label: "WITH x AS MATERIALIZED (distance in the CTE)",
    run: async (w, q) =>
      void (await w.query("with x as materialized (select id, embedding <=> $1 as d from items) select id from x order by d limit 10", [q.lit])),
  },
  {
    key: "S3",
    label: "WITH x AS NOT MATERIALIZED (distance in the CTE)",
    run: async (w, q) =>
      void (await w.query("with x as not materialized (select id, embedding <=> $1 as d from items) select id from x order by d limit 10", [q.lit])),
  },
  {
    key: "S5",
    label: "subquery with OFFSET 0",
    run: async (w, q) =>
      void (await w.query("select id from (select id, embedding <=> $1 as d from items offset 0) s order by d limit 10", [q.lit])),
  },
  {
    key: "S7",
    label: "similarity form ORDER BY 1 - distance DESC",
    run: async (w, q) => void (await w.query("select id from items order by 1 - (embedding <=> $1) desc limit 10", [q.lit])),
  },
  {
    key: "T1",
    label: "tenant as a literal (tenants 0 to 9, 2 vectors each)",
    run: async (w, q, i) => void (await w.query(`select id from items where tenant = ${i % 10} order by embedding <=> $1 limit 10`, [q.lit])),
  },
  {
    key: "T2",
    label: "tenant as a bound parameter (tenants 0 to 9), custom plan",
    run: async (w, q, i) => void (await w.query("select id from items where tenant = $2 order by embedding <=> $1 limit 10", [q.lit, i % 10])),
  },
  {
    key: "T3",
    label: "tenant as a parameter, force_generic_plan (tenants 0 to 9)",
    setup: async (w) => {
      await w.query("deallocate all");
      await w.query("prepare t3 as select id from items where tenant = $2 order by embedding <=> $1 limit 10");
      await w.query("set plan_cache_mode = force_generic_plan");
    },
    run: async (w, q, i) => void (await w.query(`execute t3('${q.lit}', ${i % 10})`)),
    teardown: async (w) => {
      await w.query("reset plan_cache_mode");
      await w.query("deallocate all");
    },
  },
  { key: "X1", label: "EXPLAIN (no ANALYZE) of S1", run: async (w, q) => void (await w.query(`explain ${BASE}$1 limit 10`, [q.lit])) },
  { key: "X2", label: "EXPLAIN (ANALYZE) of S1", run: async (w, q) => void (await w.query(`explain (analyze, timing off) ${BASE}$1 limit 10`, [q.lit])) },
];

async function partA(r: Rig, qs: Query[]): Promise<TestResult[]> {
  const out: TestResult[] = [];
  const w = await r.client();
  for (const s of SHAPES) {
    const before = await counts(r);
    if (s.setup) await s.setup(w);
    for (let i = 0; i < N; i++) await s.run(w, qs[i % qs.length]!, i);
    if (s.teardown) await s.teardown(w);
    await flush(w);
    const after = await counts(r);
    const d = delta(before, after);
    const partial = d.filter((x) => /^items_hnsw_t\d+$/.test(x.name));
    const m: Record<string, string | number> = {
      executions: N,
      indexes_with_idx_scan_delta: d.length ? d.map((x) => `${x.name} +${x.d}`).join("; ") : "none",
      global_hnsw_delta: d.find((x) => x.name === "items_hnsw")?.d ?? 0,
      btree_tenant_delta: d.find((x) => x.name === "items_tenant_idx")?.d ?? 0,
      partial_indexes_scanned: partial.length,
      partial_scans_total: partial.reduce((a, x) => a + x.d, 0),
    };
    out.push({
      id: `${ID}a-${s.key}`,
      title: `idx_scan after ${N} x ${s.label} (${primary().tag})`,
      status: "info",
      detail: String(m.indexes_with_idx_scan_delta),
      measurements: m,
    });
  }
  await w.end();
  return out;
}

async function partB(r: Rig): Promise<TestResult> {
  const c = await counts(r);
  const partial = [...c.values()].filter((x) => /^items_hnsw_t\d+$/.test(x.name));
  const scanned = partial.filter((x) => x.idxScan > 0);
  const unscanned = partial.filter((x) => x.idxScan === 0);
  const sum = (xs: Counts[]) => xs.reduce((a, x) => a + x.bytes, 0);
  const tenantsOf = (xs: Counts[]) => xs.map((x) => x.name.replace("items_hnsw_t", "t")).join(" ");
  const global = c.get("items_hnsw");
  return {
    id: `${ID}b`,
    title: `Per-tenant partial HNSW indexes after the HP03a workload (${primary().tag})`,
    status: "info",
    detail: `${scanned.length} of ${partial.length} partial indexes scanned; ${unscanned.length} never`,
    measurements: {
      partial_indexes: partial.length,
      partial_with_idx_scan_over_0: scanned.length,
      partial_with_idx_scan_0: unscanned.length,
      scanned_tenants: tenantsOf(scanned),
      partial_scanned_bytes: sum(scanned),
      partial_unscanned_bytes: sum(unscanned),
      partial_all_bytes: sum(partial),
      global_hnsw_bytes: global?.bytes ?? 0,
      global_hnsw_idx_scan: global?.idxScan ?? 0,
      partial_all_bytes_over_global: Math.round((sum(partial) / (global?.bytes ?? 1)) * 100) / 100,
    },
  };
}

interface Op {
  key: string;
  label: string;
  run: (c: Client) => Promise<void>;
}

const OPS: Op[] = [
  { key: "reindex", label: "REINDEX INDEX items_hnsw", run: async (c) => void (await c.query("reindex index items_hnsw")) },
  {
    key: "reindex-concurrently",
    label: "REINDEX INDEX CONCURRENTLY items_hnsw",
    run: async (c) => void (await c.query("reindex index concurrently items_hnsw")),
  },
  {
    key: "drop-create",
    label: "DROP INDEX items_hnsw; CREATE INDEX items_hnsw",
    run: async (c) => {
      await c.query("drop index items_hnsw");
      await c.query("create index items_hnsw on items using hnsw (embedding vector_cosine_ops)");
    },
  },
  {
    key: "create-concurrently-swap",
    label: "CREATE INDEX CONCURRENTLY a twin, DROP INDEX the old one, RENAME the twin",
    run: async (c) => {
      await c.query("create index concurrently items_hnsw_new on items using hnsw (embedding vector_cosine_ops)");
      await c.query("drop index items_hnsw");
      await c.query("alter index items_hnsw_new rename to items_hnsw");
    },
  },
  { key: "vacuum-full", label: "VACUUM FULL items", run: async (c) => void (await c.query("vacuum full items")) },
  {
    key: "reset-single",
    label: "pg_stat_reset_single_table_counters('items_hnsw'::regclass)",
    run: async (c) => void (await c.query("select pg_stat_reset_single_table_counters('items_hnsw'::regclass)")),
  },
];

async function relfilenode(c: Client): Promise<string> {
  return await one(c, "select relfilenode::text from pg_class where relname = 'items_hnsw'");
}

async function partC(r: Rig, qs: Query[]): Promise<TestResult[]> {
  const out: TestResult[] = [];
  const w = await r.client();
  for (const op of OPS) {
    for (let i = 0; i < 5; i++) await w.query(`${BASE}$1 limit 10`, [qs[i]!.lit]);
    await flush(w);
    const b = (await counts(r)).get("items_hnsw");
    const fnB = await relfilenode(w);
    const dbSql = "select coalesce(stats_reset::text, 'never') from pg_stat_database where datname = 'postgres'";
    const dbB = await one<string>(w, dbSql);
    const t0 = performance.now();
    await op.run(w);
    const ms = Math.round(performance.now() - t0);
    await flush(w);
    const a = (await counts(r)).get("items_hnsw");
    const fnA = await relfilenode(w);
    const dbA = await one<string>(w, dbSql);
    out.push({
      id: `${ID}c-${op.key}`,
      title: `items_hnsw counters across ${op.label} (${primary().tag})`,
      status: "info",
      detail: `idx_scan ${b?.idxScan} -> ${a?.idxScan}; index OID ${b?.oid} -> ${a?.oid}`,
      measurements: {
        operation_ms: ms,
        idx_scan_before: b?.idxScan ?? -1,
        idx_scan_after: a?.idxScan ?? -1,
        last_idx_scan_utc_before: b?.lastScan ?? "?",
        last_idx_scan_utc_after: a?.lastScan ?? "?",
        idx_tup_read_before: b?.tupRead ?? -1,
        idx_tup_read_after: a?.tupRead ?? -1,
        index_oid_before: b?.oid ?? "?",
        index_oid_after: a?.oid ?? "?",
        index_oid_changed: b?.oid !== a?.oid ? "yes" : "no",
        relfilenode_changed: fnB !== fnA ? "yes" : "no",
        pg_stat_database_stats_reset_before: dbB,
        pg_stat_database_stats_reset_after: dbA,
        counters_kept: (a?.idxScan ?? 0) >= (b?.idxScan ?? 1) && (a?.idxScan ?? 0) > 0 ? "yes" : "no",
      },
    });
  }
  await w.end();
  return out;
}

async function partD(r: Rig, qs: Query[]): Promise<TestResult[]> {
  const out: TestResult[] = [];
  for (const how of ["clean", "killed"] as const) {
    const w = await r.client();
    for (let i = 0; i < 5; i++) await w.query(`${BASE}$1 limit 10`, [qs[i]!.lit]);
    await flush(w);
    const b = await counts(r);
    const dbB = await one<string>(w, "select coalesce(stats_reset::text, 'never') from pg_stat_database where datname = 'postgres'");
    await w.end().catch(() => undefined);
    if (how === "clean") await r.restartClean();
    else await r.restartKilled();
    const a = await counts(r);
    const c2 = await r.client();
    const dbA = await one<string>(c2, "select coalesce(stats_reset::text, 'never') from pg_stat_database where datname = 'postgres'");
    await c2.end();
    const log = await r.logs();
    const recovered = /not properly shut down|automatic recovery in progress|database system was interrupted/i.test(
      log.split("\n").slice(-40).join("\n"),
    );
    const g = (m: Map<string, Counts>, k: string) => m.get(k)?.idxScan ?? -1;
    out.push({
      id: `${ID}d-${how}`,
      title: `Counters across a ${how === "clean" ? "clean restart (SIGINT fast shutdown)" : "killed restart (SIGKILL, crash recovery)"} (${primary().tag})`,
      status: "info",
      detail: `items_hnsw idx_scan ${g(b, "items_hnsw")} -> ${g(a, "items_hnsw")}`,
      measurements: {
        items_hnsw_idx_scan_before: g(b, "items_hnsw"),
        items_hnsw_idx_scan_after: g(a, "items_hnsw"),
        items_tenant_idx_scan_before: g(b, "items_tenant_idx"),
        items_tenant_idx_scan_after: g(a, "items_tenant_idx"),
        partial_t0_idx_scan_before: g(b, "items_hnsw_t0"),
        partial_t0_idx_scan_after: g(a, "items_hnsw_t0"),
        pg_stat_database_stats_reset_before: dbB,
        pg_stat_database_stats_reset_after: dbA,
        server_log_shows_crash_recovery: recovered ? "yes" : "no",
      },
    });
  }
  return out;
}

const mod: TestModule = {
  id: ID,
  title: "idx_scan under each query shape; per-tenant partial indexes; rebuilds, resets and restarts",
  where: "local",
  requires: [],
  async run(_ctx: Ctx): Promise<TestResult[]> {
    const why = await skipReason();
    if (why) return [{ id: ID, title: this.title, status: "skip", detail: why }];
    const img = primary();
    try {
      return await withRig(img, { role: "hp03", port: 55476, settings: { maintenance_work_mem: "512MB" } }, async (r) => {
        const c = await r.client();
        await c.query("create extension if not exists vector with schema public");
        await loadTable(c);
        await c.query("create index items_hnsw on items using hnsw (embedding vector_cosine_ops)");
        for (let t = 0; t < 50; t++) {
          await c.query(`create index items_hnsw_t${t} on items using hnsw (embedding vector_cosine_ops) where tenant = ${t}`);
        }
        await c.query("analyze items");
        await c.end();
        const qs = makeQueries(N);
        const a = await partA(r, qs);
        const b = await partB(r);
        const cc = await partC(r, qs);
        const d = await partD(r, qs);
        return [...a, b, ...cc, ...d];
      });
    } catch (e) {
      return [{ id: ID, title: this.title, status: "fail", detail: `threw: ${(e as Error).message}` }];
    }
  },
};

export default mod;
