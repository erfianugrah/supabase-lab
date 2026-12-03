/**
 * MX04 - the same workload on stock postgres and on the Supabase image.
 *
 * Four containers at image defaults (no -c overrides beyond what each image
 * starts with): stock 17.11, supabase/postgres 17.11.0.004, stock 15.19,
 * supabase/postgres 15.19.0.004. Two workloads per image, alternating:
 * foreign-key batches plus a parent-row update (the one that produced member
 * block reads) and its no-lock control. The pgbench client is the same stock
 * 17.11 image in every arm.
 *
 * Also records which settings differ between each Supabase image and its
 * stock counterpart (by value, from pg_settings), so a latency gap can be read
 * against the configuration gap. The Supabase images preload extensions and
 * set wal_level=logical (MX00); none of that was isolated here, so a gap
 * between the images is not attributed to any one setting.
 *
 * Not settled here: a hosted project (its compute size, disk and settings
 * differ from a 2 GB container), and any PG16 or PG18 image.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { alternate, armResult, measureSeconds, ratioCell, runsPerArm, type ArmDef } from "../lib/arms";
import { runOpts } from "../lib/bench";
import { ensureImage, IMAGES, PORT_FIRST, Server, skipReason, withServers } from "../lib/rig";
import { spec } from "../lib/workload";

const ID = "MX04";

async function settingsDiff(a: Server, b: Server): Promise<Record<string, string | number>> {
  const read = (s: Server) =>
    s.withClient(s.adminUser, async (c) => {
      const r = await c.query("select name, setting, unit from pg_settings");
      return new Map(r.rows.map((x) => [x.name as string, `${x.setting}${x.unit ? ` ${x.unit}` : ""}`]));
    });
  const [ma, mb] = [await read(a), await read(b)];
  const diff: string[] = [];
  const onlyB: string[] = [];
  for (const [k, v] of mb) {
    if (!ma.has(k)) onlyB.push(k);
    else if (ma.get(k) !== v) diff.push(`${k}=${v} (stock ${ma.get(k)})`);
  }
  // per-process values (pids, paths, sockets) are noise
  const noisy = /^(data_directory|config_file|hba_file|ident_file|external_pid_file|unix_socket|lc_|log_|cluster_name|listen_addresses|port|server_|debug_|archive_|ssl_|krb_)/;
  const real = diff.filter((d) => !noisy.test(d));
  return {
    differing_settings_count: real.length,
    differing_settings: real.slice(0, 60).join("; "),
    settings_only_in_supabase_count: onlyB.length,
  };
}

const mod: TestModule = {
  id: ID,
  title: "Images: stock postgres vs supabase/postgres at defaults (PG17 and PG15)",
  where: "local",
  requires: [],
  destructive: true,
  timeoutMs: 4 * 3600_000,
  async run(ctx: Ctx): Promise<TestResult[]> {
    const why = await skipReason();
    if (why) return [{ id: ID, title: this.title, status: "skip", detail: why }];
    for (const img of Object.values(IMAGES)) {
      if (!(await ensureImage(img.ref))) return [{ id: ID, title: this.title, status: "skip", detail: `image not available: ${img.ref}` }];
    }
    const keys = ["stock17", "supa17", "stock15", "supa15"] as const;
    const servers = keys.map((k, i) => new Server(IMAGES[k], `lab365-mx04-${k}`, PORT_FIRST + i));
    const T = measureSeconds();
    const arms: ArmDef[] = [];
    keys.forEach((k, i) => {
      const srv = servers[i] as Server;
      arms.push({ id: `fk_upd_${k}`, label: `FK insert + parent update on ${IMAGES[k].label}`, srv, opts: runOpts(spec({ lock: "fk", upd: "parent" }), { measureS: T }) });
      arms.push({ id: `nofk_upd_${k}`, label: `no lock + parent update (control) on ${IMAGES[k].label}`, srv, opts: runOpts(spec({ lock: "nofk", upd: "parent" }), { measureS: T }) });
    });
    const results: TestResult[] = [];
    try {
      const runs = await withServers(servers, async () => {
        const out = await alternate(arms, runsPerArm(), ctx.log);
        const d17 = await settingsDiff(servers[0] as Server, servers[1] as Server);
        const d15 = await settingsDiff(servers[2] as Server, servers[3] as Server);
        results.push({
          id: `${ID}-settings`,
          title: "Images: settings that differ between each Supabase image and its stock counterpart",
          status: "info",
          measurements: {
            ...Object.fromEntries(Object.entries(d17).map(([k, v]) => [`pg17_${k}`, v])),
            ...Object.fromEntries(Object.entries(d15).map(([k, v]) => [`pg15_${k}`, v])),
          },
        });
        return out;
      });
      for (const a of arms) results.push(armResult(ID, a, runs[a.id] ?? [], "Images"));
      const R = (id: string) => runs[id] ?? [];
      const m: Record<string, string> = {};
      for (const k of keys) {
        m[`${k}_fk_upd_vs_control_p50`] = ratioCell(R(`fk_upd_${k}`), R(`nofk_upd_${k}`), "batch_p50_ms", 2);
        m[`${k}_fk_upd_vs_control_p95`] = ratioCell(R(`fk_upd_${k}`), R(`nofk_upd_${k}`), "batch_p95_ms", 2);
      }
      m.supa17_vs_stock17_fk_upd_p95 = ratioCell(R("fk_upd_supa17"), R("fk_upd_stock17"), "batch_p95_ms", 2);
      m.supa17_vs_stock17_fk_upd_mx_per_min = ratioCell(R("fk_upd_supa17"), R("fk_upd_stock17"), "mx_per_min", 2);
      m.supa17_vs_stock17_control_p95 = ratioCell(R("nofk_upd_supa17"), R("nofk_upd_stock17"), "batch_p95_ms", 2);
      m.supa15_vs_stock15_fk_upd_p95 = ratioCell(R("fk_upd_supa15"), R("fk_upd_stock15"), "batch_p95_ms", 2);
      m.stock15_vs_stock17_fk_upd_p95 = ratioCell(R("fk_upd_stock15"), R("fk_upd_stock17"), "batch_p95_ms", 2);
      m.stock15_vs_stock17_member_reads = ratioCell(R("fk_upd_stock15"), R("fk_upd_stock17"), "mem_read_s", 3);
      results.push({ id: `${ID}-ratios`, title: "Images: ratios (per-run pairs, median and range)", status: "info", measurements: m });
    } catch (e) {
      results.push({ id: ID, title: this.title, status: "fail", detail: `threw: ${(e as Error).message}` });
    }
    return results;
  },
};

export default mod;
