/**
 * MX01 - the generator: how many MultiXact ids a hot parent row costs, what
 * that does to the MultiXact SLRUs, and what it does to batch latency.
 *
 * Server: stock postgres:17 at its defaults (32 member / 16 offset SLRU
 * buffers), 64 pgbench clients, `hot=1` parent row, batches of 10 child
 * inserts with a 1 ms client-side sleep after each insert, 5 s warm-up then
 * `MX_SECONDS` (20) measured, `MX_RUNS` (3) runs per arm, arms alternating.
 * The pgbench sessions run with synchronous_commit=off except group D (see
 * RunOpts.sync in lib/bench.ts for why).
 *
 * Group A, no write to the parent row: no lock at all (control), foreign-key
 * insert (FOR KEY SHARE from the RI trigger), the same with a savepoint around
 * every insert, SELECT ... FOR SHARE on the parent before inserting into a
 * table with no foreign key.
 * Group B, the same four batches plus a second script that updates the parent
 * row in its own autocommit transaction at 1 transaction in 10 (a counter or a
 * last-seen column: the shape of a login updating a user row while sessions
 * reference it).
 * Group C, rate-limited (pgbench -R) FK-plus-update and its control, so the
 * multixact rate is near the real case's order (about 6,400 a minute) instead
 * of what a closed loop of 64 clients produces; 400 and 1000 tps bracket the
 * knee.
 * Group D, the FK-plus-update batch and its control with synchronous_commit on
 * (the PostgreSQL default).
 *
 * Not settled here: other client counts, other batch sizes, a hosted project,
 * the PG15 behaviour (MX04 runs one PG15 arm).
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { alternate, armResult, measureSeconds, ratioCell, runsPerArm, type ArmDef } from "../lib/arms";
import { runOpts } from "../lib/bench";
import { IMAGES, PORT_FIRST, Server, skipReason, withServers } from "../lib/rig";
import { spec } from "../lib/workload";

const ID = "MX01";

const mod: TestModule = {
  id: ID,
  title: "Generator: multixact rate, SLRU blocks and batch latency (PG17 defaults)",
  where: "local",
  requires: [],
  destructive: true,
  timeoutMs: 4 * 3600_000,
  async run(ctx: Ctx): Promise<TestResult[]> {
    const why = await skipReason();
    if (why) return [{ id: ID, title: this.title, status: "skip", detail: why }];
    const srv = new Server(IMAGES.stock17, "lab365-mx01-stock17", PORT_FIRST);
    const T = measureSeconds();
    const o = (s: ReturnType<typeof spec>, rate?: number) => runOpts(s, { measureS: T, rate });
    const upd = { upd: "parent" as const };
    const arms: ArmDef[] = [
      { id: "a_nofk", label: "no lock (control), no parent update", srv, opts: o(spec({ lock: "nofk" })) },
      { id: "a_fk", label: "FK insert", srv, opts: o(spec({ lock: "fk" })) },
      { id: "a_fk_sp", label: "FK insert, savepoint per insert", srv, opts: o(spec({ lock: "fk", savepoints: "per_row" })) },
      { id: "a_share", label: "SELECT FOR SHARE", srv, opts: o(spec({ lock: "share" })) },
      { id: "b_nofk", label: "no lock (control) + parent update", srv, opts: o(spec({ lock: "nofk", ...upd })) },
      { id: "b_fk", label: "FK insert + parent update", srv, opts: o(spec({ lock: "fk", ...upd })) },
      { id: "b_fk_sp", label: "FK insert, savepoint per insert + parent update", srv, opts: o(spec({ lock: "fk", savepoints: "per_row", ...upd })) },
      { id: "b_share", label: "SELECT FOR SHARE + parent update", srv, opts: o(spec({ lock: "share", ...upd })) },
      { id: "c_nofk_r100", label: "no lock + parent update, 100 tps target", srv, opts: o(spec({ lock: "nofk", ...upd }), 100) },
      { id: "c_fk_r100", label: "FK insert + parent update, 100 tps target", srv, opts: o(spec({ lock: "fk", ...upd }), 100) },
      { id: "c_nofk_r400", label: "no lock + parent update, 400 tps target", srv, opts: o(spec({ lock: "nofk", ...upd }), 400) },
      { id: "c_fk_r400", label: "FK insert + parent update, 400 tps target", srv, opts: o(spec({ lock: "fk", ...upd }), 400) },
      { id: "c_nofk_r1000", label: "no lock + parent update, 1000 tps target", srv, opts: o(spec({ lock: "nofk", ...upd }), 1000) },
      { id: "c_fk_r1000", label: "FK insert + parent update, 1000 tps target", srv, opts: o(spec({ lock: "fk", ...upd }), 1000) },
      { id: "d_nofk_sync", label: "no lock + parent update, synchronous_commit on", srv, opts: { ...o(spec({ lock: "nofk", ...upd })), sync: "on" } },
      { id: "d_fk_sync", label: "FK insert + parent update, synchronous_commit on", srv, opts: { ...o(spec({ lock: "fk", ...upd })), sync: "on" } },
    ];
    const results: TestResult[] = [];
    try {
      const runs = await withServers([srv], () => alternate(arms, runsPerArm(), ctx.log));
      for (const a of arms) results.push(armResult(ID, a, runs[a.id] ?? [], "Generator"));
      const R = (id: string) => runs[id] ?? [];
      results.push({
        id: `${ID}-ratios`,
        title: "Generator: latency and read ratios against the controls (per-run pairs, median and range)",
        status: "info",
        measurements: {
          fk_vs_nofk_p95: ratioCell(R("a_fk"), R("a_nofk"), "batch_p95_ms", 2),
          fk_sp_vs_nofk_p95: ratioCell(R("a_fk_sp"), R("a_nofk"), "batch_p95_ms", 2),
          share_vs_nofk_p95: ratioCell(R("a_share"), R("a_nofk"), "batch_p95_ms", 2),
          fk_upd_vs_nofk_upd_p50: ratioCell(R("b_fk"), R("b_nofk"), "batch_p50_ms", 2),
          fk_upd_vs_nofk_upd_p95: ratioCell(R("b_fk"), R("b_nofk"), "batch_p95_ms", 2),
          fk_sp_upd_vs_nofk_upd_p95: ratioCell(R("b_fk_sp"), R("b_nofk"), "batch_p95_ms", 2),
          share_upd_vs_nofk_upd_p95: ratioCell(R("b_share"), R("b_nofk"), "batch_p95_ms", 2),
          fk_upd_r100_vs_nofk_p95: ratioCell(R("c_fk_r100"), R("c_nofk_r100"), "batch_p95_ms", 2),
          fk_upd_r400_vs_nofk_p95: ratioCell(R("c_fk_r400"), R("c_nofk_r400"), "batch_p95_ms", 2),
          fk_upd_r1000_vs_nofk_p95: ratioCell(R("c_fk_r1000"), R("c_nofk_r1000"), "batch_p95_ms", 2),
          fk_upd_sync_on_vs_nofk_p50: ratioCell(R("d_fk_sync"), R("d_nofk_sync"), "batch_p50_ms", 2),
          fk_upd_sync_on_vs_nofk_p95: ratioCell(R("d_fk_sync"), R("d_nofk_sync"), "batch_p95_ms", 2),
        },
      });
    } catch (e) {
      results.push({ id: ID, title: this.title, status: "fail", detail: `threw: ${(e as Error).message}` });
    }
    return results;
  },
};

export default mod;
