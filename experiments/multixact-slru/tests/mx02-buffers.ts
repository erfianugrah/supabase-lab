/**
 * MX02 - does raising multixact_member_buffers / multixact_offset_buffers
 * (PG17) change member block reads and batch latency?
 *
 * The workload is MX01's group B shape, the one that produced member block
 * reads at the defaults: foreign-key batches plus a parent-row update at 1
 * transaction in 10, 64 clients, one hot parent. Four stock postgres:17
 * containers differ only in the two buffer settings, which are postmaster
 * context (server start only), so they cannot be changed between runs of one
 * container; the arms alternate across the containers instead:
 *   default  32 member / 16 offset buffers (8 kB each)
 *   x2       64 / 32
 *   x4       128 / 64
 *   x16      512 / 256
 *   x128     4096 / 2048
 * plus the no-lock control on the default container for the latency floor.
 *
 * Not settled here: the effect on a workload with other lock shapes, whether a
 * hosted project accepts the settings (MX05), and any value above 4096 / 2048.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { alternate, armResult, measureSeconds, ratioCell, runsPerArm, type ArmDef } from "../lib/arms";
import { runOpts } from "../lib/bench";
import { IMAGES, PORT_FIRST, Server, skipReason, withServers } from "../lib/rig";
import { spec } from "../lib/workload";

const ID = "MX02";

const ALL_LEVELS = [
  { key: "default", mult: "default", member: 32, offset: 16 },
  { key: "x2", mult: "x2", member: 64, offset: 32 },
  { key: "x4", mult: "x4", member: 128, offset: 64 },
  { key: "x16", mult: "x16", member: 512, offset: 256 },
  { key: "x128", mult: "x128", member: 4096, offset: 2048 },
];

/** MX02_LEVELS=default,x16 runs a subset (a repeat with more runs on the arms that matter). */
const LEVELS = process.env.MX02_LEVELS
  ? ALL_LEVELS.filter((l) => (process.env.MX02_LEVELS ?? "").split(",").includes(l.key))
  : ALL_LEVELS;

const mod: TestModule = {
  id: ID,
  title: "Buffer size: multixact_member_buffers / multixact_offset_buffers (PG17)",
  where: "local",
  requires: [],
  destructive: true,
  timeoutMs: 4 * 3600_000,
  async run(ctx: Ctx): Promise<TestResult[]> {
    const why = await skipReason();
    if (why) return [{ id: ID, title: this.title, status: "skip", detail: why }];
    const T = measureSeconds();
    const servers = LEVELS.map(
      (l, i) =>
        new Server(
          IMAGES.stock17,
          `lab365-mx02-${l.key}`,
          PORT_FIRST + i,
          l.key === "default" ? {} : { multixact_member_buffers: String(l.member), multixact_offset_buffers: String(l.offset) },
        ),
    );
    const fk = spec({ lock: "fk", upd: "parent" });
    const arms: ArmDef[] = LEVELS.map((l, i) => ({
      id: `fk_upd_${l.key}`,
      label: `FK insert + parent update, buffers ${l.key} (${l.member} member / ${l.offset} offset)`,
      srv: servers[i] as Server,
      opts: runOpts(fk, { measureS: T }),
    }));
    arms.push({
      id: "nofk_upd_default",
      label: "no lock + parent update (control), default buffers",
      srv: servers[0] as Server,
      opts: runOpts(spec({ lock: "nofk", upd: "parent" }), { measureS: T }),
    });
    const results: TestResult[] = [];
    try {
      const runs = await withServers(servers, () => alternate(arms, runsPerArm(), ctx.log));
      for (const a of arms) results.push(armResult(ID, a, runs[a.id] ?? [], "Buffers"));
      const R = (id: string) => runs[id] ?? [];
      const m: Record<string, string> = {};
      for (const l of LEVELS.slice(1)) {
        m[`p95_${l.key}_vs_default`] = ratioCell(R(`fk_upd_${l.key}`), R("fk_upd_default"), "batch_p95_ms", 2);
        m[`p50_${l.key}_vs_default`] = ratioCell(R(`fk_upd_${l.key}`), R("fk_upd_default"), "batch_p50_ms", 2);
        m[`member_reads_${l.key}_vs_default`] = ratioCell(R(`fk_upd_${l.key}`), R("fk_upd_default"), "mem_read_s", 3);
      }
      for (const l of LEVELS) m[`p95_${l.key}_vs_control`] = ratioCell(R(`fk_upd_${l.key}`), R("nofk_upd_default"), "batch_p95_ms", 2);
      results.push({
        id: `${ID}-ratios`,
        title: "Buffers: ratios against the default-buffer arm and against the no-lock control (per-run pairs, median and range)",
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
