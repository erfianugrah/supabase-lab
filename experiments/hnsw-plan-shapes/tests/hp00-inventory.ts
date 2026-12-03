/**
 * HP00 - what each pinned image is: server version, the pgvector version it
 * ships, whether the iterative-scan settings exist and their defaults, and the
 * server settings the later modules depend on.
 *
 * Read-only. One result per image (`HP00-pgvector`, `HP00-supabase`):
 *   pgvector  pgvector/pgvector:0.8.7-pg17, the upstream project's image
 *   supabase  supabase/postgres:17.12.0.006, the public Supabase image
 * Both run here with shared_buffers=512MB (a flag the rig adds) and nothing
 * else changed, so the settings below are each image's own defaults.
 *
 * Not settled by this module: what a hosted Supabase project runs (the hosted
 * image may differ from the public one in tag and settings), and any
 * performance claim; HP01 to HP04 measure behaviour.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { hostFacts, images, one, skipReason, tryq, withRig } from "../lib/rig";

const ID = "HP00";

const GUCS = [
  "shared_preload_libraries",
  "shared_buffers",
  "maintenance_work_mem",
  "work_mem",
  "effective_cache_size",
  "jit",
  "max_parallel_workers_per_gather",
  "max_parallel_maintenance_workers",
  "random_page_cost",
  "track_activity_query_size",
  "hnsw.ef_search",
  "hnsw.iterative_scan",
  "hnsw.max_scan_tuples",
  "hnsw.scan_mem_multiplier",
  "ivfflat.probes",
  "ivfflat.iterative_scan",
  "ivfflat.max_probes",
];

const mod: TestModule = {
  id: ID,
  title: "Image inventory: server version, pgvector version and settings",
  where: "local",
  requires: [],
  async run(_ctx: Ctx): Promise<TestResult[]> {
    const why = await skipReason();
    if (why) return [{ id: ID, title: this.title, status: "skip", detail: why }];
    const out: TestResult[] = [];
    const host = await hostFacts();
    for (const img of images()) {
      const id = `${ID}-${img.key}`;
      try {
        const m = await withRig(img, { role: `hp00-${img.key}`, port: img.portBase }, async (r) => {
          const c = await r.client();
          const m: Record<string, string | number> = { ...host, image: img.tag, image_ref: img.ref };
          m.server_version = await one(c, "select current_setting('server_version')");
          m.platform = (await one<string>(c, "select version()")).replace(/^.*? on /, "").split(",")[0] ?? "?";
          const avail = await tryq(c, "select default_version from pg_available_extensions where name = 'vector'");
          m.pgvector_available = String(avail.rows[0]?.default_version ?? "(absent)");
          await c.query("create extension if not exists vector with schema public");
          m.pgvector_installed = await one(c, "select extversion from pg_extension where extname = 'vector'");
          m.pgvector_so_md5_12 = (
            // The Supabase image keeps extension libraries in a Nix store path outside pkglibdir, so search for the file.
            await r.exec(["sh", "-c", 'f=$(find / -name vector.so -not -path "/proc/*" 2>/dev/null | head -1); md5sum "$f" | cut -c1-12'])
          ).out;
          for (const g of GUCS) {
            const t = await tryq(c, `select current_setting('${g}', true) as v`);
            m[`guc_${g}`] = String(t.rows[0]?.v ?? "(unset)");
          }
          const pgss = await tryq(c, "select default_version from pg_available_extensions where name = 'pg_stat_statements'");
          m.pg_stat_statements_available = String(pgss.rows[0]?.default_version ?? "(absent)");
          m.guc_pg_stat_statements_max_when_loaded = String(
            (await tryq(c, "select current_setting('pg_stat_statements.max', true) as v")).rows[0]?.v ?? "(not loaded)",
          );
          const ops = await tryq(
            c,
            "select string_agg(distinct oprname, ' ' order by oprname) as v from pg_operator where oprleft = 'vector'::regtype",
          );
          m.vector_operators = String(ops.rows[0]?.v ?? "?");
          await c.end();
          return m;
        });
        out.push({
          id,
          title: `${this.title} (${img.tag})`,
          status: "info",
          detail: `PostgreSQL ${m.server_version}, pgvector ${m.pgvector_installed}`,
          measurements: m,
        });
      } catch (e) {
        out.push({ id, title: this.title, status: "fail", detail: `threw: ${(e as Error).message}` });
      }
    }
    return out;
  },
};

export default mod;
