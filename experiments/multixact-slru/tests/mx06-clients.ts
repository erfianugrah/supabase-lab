/**
 * MX06 - does the latency penalty follow the number of members in a
 * MultiXact, that is, the number of concurrent lockers of the hot row?
 *
 * Why this module exists: MX02 showed that raising the SLRU buffers removes the
 * member block reads and leaves most of the batch latency penalty in place, and
 * that the active backends wait on LWLock:BufferContent. Reading the PG 17.11
 * source (REL_17_11 tag, read 2026-12-03) heap_lock_tuple holds the heap
 * buffer's exclusive content lock while MultiXactIdExpand reads the existing
 * members and checks each one with TransactionIdIsInProgress, so the work
 * under the lock grows with the member count. If that is the limiter, the
 * FK-over-control latency ratio should grow with the client count.
 *
 * Stock postgres:17 defaults, FK batches plus a parent-row update at 1
 * transaction in 10 (MX01 group B shape) and its no-lock control, at 8, 16,
 * 32 and 64 clients, one hot parent.
 *
 * Not settled here: the cost per member in isolation (no profile was taken),
 * and client counts above 64.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { alternate, armResult, measureSeconds, ratioCell, runsPerArm, type ArmDef } from "../lib/arms";
import { runOpts } from "../lib/bench";
import { IMAGES, PORT_FIRST, Server, skipReason, withServers } from "../lib/rig";
import { spec } from "../lib/workload";

const ID = "MX06";
const CLIENTS = [8, 16, 32, 64];

const mod: TestModule = {
  id: ID,
  title: "Clients: batch latency penalty against concurrent lockers of the hot row (PG17 defaults)",
  where: "local",
  requires: [],
  destructive: true,
  timeoutMs: 4 * 3600_000,
  async run(ctx: Ctx): Promise<TestResult[]> {
    const why = await skipReason();
    if (why) return [{ id: ID, title: this.title, status: "skip", detail: why }];
    const srv = new Server(IMAGES.stock17, "lab365-mx06-stock17", PORT_FIRST);
    const T = measureSeconds();
    const arms: ArmDef[] = [];
    for (const c of CLIENTS) {
      const threads = Math.min(4, c);
      arms.push({ id: `fk_c${c}`, label: `FK insert + parent update, ${c} clients`, srv, opts: runOpts(spec({ lock: "fk", upd: "parent" }), { measureS: T, clients: c, threads }) });
      arms.push({ id: `nofk_c${c}`, label: `no lock + parent update (control), ${c} clients`, srv, opts: runOpts(spec({ lock: "nofk", upd: "parent" }), { measureS: T, clients: c, threads }) });
    }
    const results: TestResult[] = [];
    try {
      const runs = await withServers([srv], () => alternate(arms, runsPerArm(), ctx.log));
      for (const a of arms) results.push(armResult(ID, a, runs[a.id] ?? [], "Clients"));
      const R = (id: string) => runs[id] ?? [];
      const m: Record<string, string> = {};
      for (const c of CLIENTS) {
        m[`p50_fk_vs_control_${c}_clients`] = ratioCell(R(`fk_c${c}`), R(`nofk_c${c}`), "batch_p50_ms", 2);
        m[`p95_fk_vs_control_${c}_clients`] = ratioCell(R(`fk_c${c}`), R(`nofk_c${c}`), "batch_p95_ms", 2);
      }
      results.push({
        id: `${ID}-ratios`,
        title: "Clients: FK-arm latency over the control at the same client count (per-run pairs, median and range)",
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
