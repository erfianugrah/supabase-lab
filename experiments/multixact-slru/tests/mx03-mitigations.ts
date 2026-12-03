/**
 * MX03 - mitigations, on the workload that produced SLRU reads.
 *
 * Base: foreign-key batches of 10 inserts plus a parent-row update at 1
 * transaction in 10, 64 clients, one hot parent, stock postgres:17 defaults.
 * Each mitigation changes one thing and is compared with the base and with
 * the no-lock control, arms alternating:
 *   base       as above, no savepoints
 *   nofk       the child table has no foreign key (the parent row is never locked)
 *   sp_one     one savepoint around the whole batch
 *   sp_per     a savepoint around every insert (10 per batch)
 *   side       the update goes to a separate stats table, so the parent row
 *              that the foreign key locks is never updated
 *   hot16      the same load spread over 16 parent rows instead of 1
 *   upd_rare   the parent update at 1 transaction in 100 instead of 1 in 10
 *
 * Not settled here: application-level changes that are not one of these
 * (queueing the updates, caching, a different key), and the effect on a
 * hosted project.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { alternate, armResult, measureSeconds, ratioCell, runsPerArm, type ArmDef } from "../lib/arms";
import { runOpts } from "../lib/bench";
import { IMAGES, PORT_FIRST, Server, skipReason, withServers } from "../lib/rig";
import { spec } from "../lib/workload";

const ID = "MX03";

const mod: TestModule = {
  id: ID,
  title: "Mitigations: no foreign key, fewer savepoints, update elsewhere, spread rows, rarer updates",
  where: "local",
  requires: [],
  destructive: true,
  timeoutMs: 4 * 3600_000,
  async run(ctx: Ctx): Promise<TestResult[]> {
    const why = await skipReason();
    if (why) return [{ id: ID, title: this.title, status: "skip", detail: why }];
    const srv = new Server(IMAGES.stock17, "lab365-mx03-stock17", PORT_FIRST);
    const T = measureSeconds();
    const upd = { upd: "parent" as const };
    const o = (s: ReturnType<typeof spec>, hot = 1) => runOpts(s, { measureS: T, hot });
    const arms: ArmDef[] = [
      { id: "base", label: "FK insert + parent update (base)", srv, opts: o(spec({ lock: "fk", ...upd })) },
      { id: "nofk", label: "no foreign key + parent update", srv, opts: o(spec({ lock: "nofk", ...upd })) },
      { id: "sp_one", label: "FK, 1 savepoint per batch + parent update", srv, opts: o(spec({ lock: "fk", savepoints: "one", ...upd })) },
      { id: "sp_per", label: "FK, savepoint per insert (10) + parent update", srv, opts: o(spec({ lock: "fk", savepoints: "per_row", ...upd })) },
      { id: "side", label: "FK, update goes to a side table", srv, opts: o(spec({ lock: "fk", upd: "side" })) },
      { id: "hot16", label: "FK + parent update, 16 parent rows", srv, opts: o(spec({ lock: "fk", ...upd }), 16) },
      { id: "upd_rare", label: "FK + parent update at 1 in 100", srv, opts: o(spec({ lock: "fk", ...upd, batchWeight: 99, updWeight: 1 })) },
    ];
    const results: TestResult[] = [];
    try {
      const runs = await withServers([srv], () => alternate(arms, runsPerArm(), ctx.log));
      for (const a of arms) results.push(armResult(ID, a, runs[a.id] ?? [], "Mitigation"));
      const R = (id: string) => runs[id] ?? [];
      const m: Record<string, string> = {};
      for (const k of ["nofk", "sp_one", "sp_per", "side", "hot16", "upd_rare"]) {
        m[`p95_${k}_vs_base`] = ratioCell(R(k), R("base"), "batch_p95_ms", 2);
        m[`p50_${k}_vs_base`] = ratioCell(R(k), R("base"), "batch_p50_ms", 2);
        m[`mx_per_min_${k}_vs_base`] = ratioCell(R(k), R("base"), "mx_per_min", 2);
        m[`member_reads_${k}_vs_base`] = ratioCell(R(k), R("base"), "mem_read_s", 3);
      }
      results.push({
        id: `${ID}-ratios`,
        title: "Mitigations: each arm over the base arm (per-run pairs, median and range)",
        status: "info",
        measurements: m,
      });
    } catch (e) {
      results.push({ id: ID, title: this.title, status: "fail", detail: `threw: ${(e as Error).message}` });
    }
    return results;
  },
};

export default mod;
