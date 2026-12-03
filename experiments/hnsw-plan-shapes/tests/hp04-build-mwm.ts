/**
 * HP04 - HNSW build time against maintenance_work_mem, and the notice pgvector
 * raises when the graph outgrows it.
 *
 * Image: pgvector/pgvector:0.8.7-pg17 (PostgreSQL 17.12, pgvector 0.8.7), a
 * container limited to 2 GB with --shm-size 1g, shared_buffers=512MB. Table
 * `items` is the full HP01 dataset (100,000 rows x 384 dimensions, heap about
 * 156 MB). The index is `CREATE INDEX ... USING hnsw (embedding
 * vector_cosine_ops)` at pgvector's defaults (m=16, ef_construction=64).
 *
 * Configurations (one result each, `HP04-m<size>-w<workers>`):
 *   maintenance_work_mem in {64MB (the image default), 256MB, 512MB}
 *   max_parallel_maintenance_workers in {0, 2 (the image default)}
 * Each configuration builds 3 times, interleaved over the other configurations
 * in a rotating order (A B C, B C A, C A B), the index dropped after each
 * build. Cells: build time median (min-max) over the 3 builds; every
 * notice the session received (message, detail, hint) from the first build;
 * the tuple count the notice names; the index size; the most
 * parallel workers seen in pg_stat_activity during the builds; the peak
 * container memory seen by `docker stats` sampled about once a second during the
 * builds; recall@10 of the last build (12 held-out vectors, exact top-10 as
 * reference, hnsw.ef_search 40).
 *
 * Pass/fail: none; every result is "info".
 *
 * Not settled by this module: build time on a different row count or
 * dimension (the notice's tuple count scales with row width), a hosted
 * project's maintenance_work_mem ceiling or compute size, PostgreSQL 18 or a
 * pgvector version other than 0.8.7, and CREATE INDEX CONCURRENTLY.
 */
import { $ } from "bun";
import type { Client } from "pg";
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { Truth } from "../lib/bench";
import { loadTable, makeQueries } from "../lib/data";
import { median, parseGraphNotice, recall, round, spread } from "../lib/plan";
import { hostFacts, primary, one, skipReason, sleep, withRig, type Rig } from "../lib/rig";

const ID = "HP04";
const BUILDS = Number(process.env.HPL_BUILDS ?? "3"); // 3 for the published run; 1 for a smoke test

interface Cfg {
  mwm: string;
  workers: number;
}

const CFGS: Cfg[] = [
  { mwm: "64MB", workers: 0 },
  { mwm: "64MB", workers: 2 },
  { mwm: "256MB", workers: 0 },
  { mwm: "256MB", workers: 2 },
  { mwm: "512MB", workers: 0 },
  { mwm: "512MB", workers: 2 },
];

interface Build {
  ms: number;
  notices: { message: string; detail: string; hint: string }[];
  bytes: number;
  maxWorkers: number;
  peakMemMiB: number;
  recall: number;
}

/** "123.4MiB / 2GiB" (docker stats) -> MiB used. */
function memMiB(s: string): number {
  const m = /^([\d.]+)\s*([KMG]i?B)/.exec(s.trim());
  if (!m) return NaN;
  const v = Number(m[1]);
  return m[2]!.startsWith("G") ? v * 1024 : m[2]!.startsWith("K") ? v / 1024 : v;
}

async function build(r: Rig, cfg: Cfg, qs: ReturnType<typeof makeQueries>, truth: Truth): Promise<Build> {
  const c = await r.client();
  const notices: Build["notices"] = [];
  c.on("notice", (n) => notices.push({ message: n.message ?? "", detail: n.detail ?? "", hint: n.hint ?? "" }));
  await c.query(`set maintenance_work_mem = '${cfg.mwm}'`);
  await c.query(`set max_parallel_maintenance_workers = ${cfg.workers}`);
  let stop = false;
  let maxWorkers = 0;
  let peak = 0;
  const watcher = await r.client();
  const poll = (async () => {
    while (!stop) {
      const w = await watcher.query("select count(*)::int n from pg_stat_activity where backend_type = 'parallel worker'");
      maxWorkers = Math.max(maxWorkers, Number(w.rows[0].n));
      await sleep(250);
    }
  })();
  const mem = (async () => {
    while (!stop) {
      const o = await $`docker stats --no-stream --format ${"{{.MemUsage}}"} ${r.name}`.quiet().nothrow();
      const v = memMiB(o.stdout.toString());
      if (Number.isFinite(v)) peak = Math.max(peak, v);
    }
  })();
  const t0 = performance.now();
  await c.query("create index hp04_hnsw on items using hnsw (embedding vector_cosine_ops)");
  const ms = Math.round(performance.now() - t0);
  stop = true;
  await Promise.all([poll, mem]);
  await watcher.end();
  const bytes = Number(await one(c, "select pg_relation_size('hp04_hnsw')"));
  // Recall of the index just built: the planner must pick it (only index on the vector column).
  let rec = NaN;
  try {
    await c.query("analyze items");
    const rs: number[] = [];
    for (const q of qs) {
      const a = await c.query("select id from items order by embedding <=> $1 limit 10", [q.lit]);
      rs.push(recall(a.rows.map((x: { id: number }) => Number(x.id)), await truth.get("", q)));
    }
    rec = rs.reduce((x, y) => x + y, 0) / rs.length;
  } catch {
    rec = NaN;
  }
  await c.query("drop index hp04_hnsw");
  await c.end();
  return { ms, notices, bytes, maxWorkers, peakMemMiB: peak, recall: rec };
}

const label = (cfg: Cfg) => `m${cfg.mwm}-w${cfg.workers}`;

const mod: TestModule = {
  id: ID,
  title: "HNSW build time against maintenance_work_mem and the graph-outgrew-memory notice",
  where: "local",
  requires: [],
  async run(_ctx: Ctx): Promise<TestResult[]> {
    const why = await skipReason();
    if (why) return [{ id: ID, title: this.title, status: "skip", detail: why }];
    const img = primary();
    try {
      return await withRig(img, { role: "hp04", port: 55477 }, async (r) => {
        const c: Client = await r.client();
        await c.query("create extension if not exists vector with schema public");
        const loadMs = await loadTable(c);
        // Truth needs an exact scan: no vector index exists until the first build.
        const qs = makeQueries(12);
        const truth = new Truth(c);
        for (const q of qs) await truth.get("", q);
        const heap = Number(await one(c, "select pg_table_size('items')"));
        await c.end();
        const acc = new Map<string, Build[]>();
        for (let run = 0; run < BUILDS; run++) {
          const order = CFGS.map((_, i) => CFGS[(i + run) % CFGS.length]!);
          for (const cfg of order) {
            const b = await build(r, cfg, qs, truth);
            acc.set(label(cfg), [...(acc.get(label(cfg)) ?? []), b]);
          }
        }
        const hostLoad = (await hostFacts()).host_load_1m ?? -1;
        return CFGS.map((cfg): TestResult => {
          const bs = acc.get(label(cfg))!;
          const first = bs[0]!;
          const nt = first.notices.map((n) => parseGraphNotice(n.message)?.tuples).find((x) => x !== undefined);
          const noticeRuns = bs.filter((b) => b.notices.length > 0).length;
          return {
            id: `${ID}-${label(cfg)}`,
            title: `HNSW build, maintenance_work_mem ${cfg.mwm}, max_parallel_maintenance_workers ${cfg.workers} (${img.tag})`,
            status: "info",
            detail: `build ${spread(bs.map((b) => b.ms / 1000), 1)} s; notice in ${noticeRuns} of ${BUILDS} builds${nt ? ` (after ${nt} tuples)` : ""}`,
            measurements: {
              rows: 100_000,
              dimensions: 384,
              heap_bytes: heap,
              table_load_ms: loadMs,
              builds: BUILDS,
              build_s_median_min_max: spread(bs.map((b) => b.ms / 1000), 1),
              build_ms_each_run_order: bs.map((b) => b.ms).join(" "),
              builds_with_notice: noticeRuns,
              notice_message_first_build: first.notices[0]?.message ?? "(none)",
              notice_detail_first_build: first.notices[0]?.detail ?? "(none)",
              notice_hint_first_build: first.notices[0]?.hint ?? "(none)",
              notice_count_first_build: first.notices.length,
              notice_tuples: nt ?? -1,
              index_bytes: first.bytes,
              parallel_workers_seen_max: Math.max(...bs.map((b) => b.maxWorkers)),
              peak_container_mem_mib: round(Math.max(...bs.map((b) => b.peakMemMiB)), 0),
              recall_at_10_last_build: round(bs[bs.length - 1]!.recall, 3),
              median_build_ms: median(bs.map((b) => b.ms)),
              host_load_1m_at_end_of_module: hostLoad,
            },
          };
        });
      });
    } catch (e) {
      return [{ id: ID, title: this.title, status: "fail", detail: `threw: ${(e as Error).message}` }];
    }
  },
};

export default mod;
