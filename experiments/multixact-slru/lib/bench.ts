/**
 * The measured run: fresh tables, a warm-up pgbench, a measured pgbench with
 * -l per-transaction logging in a client container that shares the server's
 * network namespace, a pg_stat_activity wait-event sampler beside it, and the
 * multixact / SLRU counters read before and after.
 *
 * What one run reads, and from where:
 *   - batch latency: exact percentiles from the -l log (field 3, microseconds);
 *   - multixact ids created: mxid_age('1'::xid) is next-multixact-id minus 1,
 *     so its delta over the window is the count; cross-checked against
 *     pg_control_checkpoint().next_multixact_id after a CHECKPOINT on each side;
 *   - members created: pg_control_checkpoint().next_multi_offset delta;
 *   - SLRU blocks: pg_stat_slru deltas (reset at the start of the window, read
 *     after pgbench exits and flushes, BEFORE the closing CHECKPOINT so its
 *     flush is not counted);
 *   - where backends wait: pg_stat_activity sampled every 100 ms;
 *   - what limits the run: docker stats CPU of the server and the client
 *     mid-window, and the VM load average before and after.
 *
 * Work done is checked, not assumed: the child rows (and the update
 * counter) must equal what the log says was committed.
 */
import { $ } from "bun";
import { mkdir, readdir, readFile, rmdir, unlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Client } from "pg";
import {
  addWaitRow,
  childTable,
  emptyWait,
  latency,
  parseLog,
  parseSummary,
  scripts,
  SETUP_SQL,
  share,
  topWaits,
  updTable,
  waitPct,
  type WaitCount,
  type WorkloadSpec,
} from "./workload";
import { CLIENT_IMAGE, CLIENT_MEM, one, password, sleep, type Server } from "./rig";

export interface RunOpts {
  spec: WorkloadSpec;
  hot: number;
  clients: number;
  threads: number;
  warmupS: number;
  measureS: number;
  /** pgbench -R target transactions per second across all scripts; undefined = closed loop. */
  rate?: number;
  /**
   * synchronous_commit for the pgbench sessions (PGOPTIONS). The lab default is
   * "off": with it on, the VM's fsync latency (LWLock:WALWrite, IO:WalSync)
   * was most of the active time in the first smoke run and buried the effect
   * under test. Arms that need the PostgreSQL default say "on".
   */
  sync: "on" | "off";
}

export const DEFAULT_RUN: Omit<RunOpts, "spec"> = { hot: 1, clients: 64, threads: 4, warmupS: 5, measureS: 20, sync: "off" };

export function runOpts(spec: WorkloadSpec, over: Partial<Omit<RunOpts, "spec">> = {}): RunOpts {
  return { spec, ...DEFAULT_RUN, ...over };
}

export interface RunResult {
  n: Record<string, number>;
  s: Record<string, string>;
  problems: string[];
}

const WORK_ROOT = resolve(import.meta.dir, "../evidence/work");
let seq = 0;

function pgbenchArgs(srv: Server, cname: string, dir: string, o: RunOpts, seconds: number, log: boolean): string[] {
  const a = [
    "run", "--rm", "--name", cname, "--network", `container:${srv.name}`, "--memory", CLIENT_MEM,
    "-e", "PGPASSWORD", "-e", `PGOPTIONS=-c synchronous_commit=${o.sync}`, "-v", `${dir}:/work`, "-w", "/work", CLIENT_IMAGE.ref,
    "pgbench", "-h", "127.0.0.1", "-p", "5432", "-U", "postgres", "-n", "-M", "simple",
    "-D", `hot=${o.hot}`, "-c", String(o.clients), "-j", String(o.threads), "-T", String(seconds),
  ];
  if (o.rate) a.push("-R", String(o.rate));
  if (log) a.push("-l", "--log-prefix=/work/log");
  for (const f of scripts(o.spec)) a.push("-f", `/work/${f.name}@${f.weight}`);
  a.push("postgres");
  return a;
}

async function runPgbench(args: string[]): Promise<{ out: string; code: number }> {
  const r = await $`docker ${args}`.env({ ...process.env, PGPASSWORD: password() }).quiet().nothrow();
  return { out: r.stdout.toString() + r.stderr.toString(), code: r.exitCode };
}

const norm = (name: string) => name.toLowerCase().replace(/_/g, "");

interface Slru {
  hit: number;
  read: number;
  zeroed: number;
  written: number;
}

async function slruNow(c: Client): Promise<Record<string, Slru>> {
  const r = await c.query("select name, blks_zeroed, blks_hit, blks_read, blks_written from pg_stat_slru");
  const m: Record<string, Slru> = {};
  for (const row of r.rows) {
    m[norm(row.name as string)] = {
      hit: Number(row.blks_hit),
      read: Number(row.blks_read),
      zeroed: Number(row.blks_zeroed),
      written: Number(row.blks_written),
    };
  }
  return m;
}

async function ctl(c: Client): Promise<{ mxid: number; off: number }> {
  const r = await c.query("select next_multixact_id::text m, next_multi_offset::text o from pg_control_checkpoint()");
  return { mxid: Number(r.rows[0].m), off: Number(r.rows[0].o) };
}

const liveMxid = async (c: Client) => Number(await one(c, "select mxid_age('1'::xid)"));

async function sampleWaits(c: Client, stop: { v: boolean }, w: WaitCount): Promise<void> {
  while (!stop.v) {
    try {
      const r = await c.query(
        "select state, wait_event_type, wait_event from pg_stat_activity where backend_type = 'client backend' and pid <> pg_backend_pid()",
      );
      w.samples++;
      for (const row of r.rows) addWaitRow(w, row);
    } catch {
      // a sample that errors is dropped; the sample count says how many landed
    }
    await sleep(100);
  }
}

async function dockerCpu(names: string[]): Promise<Record<string, number>> {
  const r = await $`docker stats --no-stream --format ${"{{.Name}} {{.CPUPerc}}"} ${names}`.quiet().nothrow();
  const m: Record<string, number> = {};
  for (const line of r.stdout.toString().split("\n")) {
    const [name, pctTxt] = line.trim().split(" ");
    if (name && pctTxt) m[name] = Number.parseFloat(pctTxt);
  }
  return m;
}

/** Create fresh tables, so no earlier run's multixact-bearing tuples are left behind. */
export async function freshTables(u: Client): Promise<void> {
  for (const q of SETUP_SQL) await u.query(q);
}

/** One warmed, measured run on one server. Errors are returned as problems, never thrown. */
export async function oneRun(srv: Server, o: RunOpts): Promise<RunResult> {
  const n: Record<string, number> = {};
  const s: Record<string, string> = {};
  const problems: string[] = [];
  const dir = join(WORK_ROOT, `${srv.name}-${process.pid}-${++seq}`);
  await mkdir(dir, { recursive: true });
  for (const f of scripts(o.spec)) await writeFile(join(dir, f.name), f.body);
  const adm = await srv.client(srv.adminUser);
  const usr = await srv.client("postgres");
  const spy = await srv.client("postgres");
  try {
    await freshTables(usr);

    // warm-up: same scripts, no log; fills caches, creates the steady-state hot row chain
    if (o.warmupS > 0) {
      const w = await runPgbench(pgbenchArgs(srv, `lab365-pgb-${srv.port}-w${seq}`, dir, o, o.warmupS, false));
      const ws = parseSummary(w.out);
      if (w.code !== 0 || ws.aborted) problems.push(`warm-up pgbench failed: ${w.out.slice(-200)}`);
    }

    // window opens: checkpoint first so its flush is not in the SLRU window, then read, then reset
    await adm.query("checkpoint");
    const c0 = await ctl(adm);
    const m0 = await liveMxid(adm);
    const ct = childTable(o.spec);
    const ut = updTable(o.spec);
    const rows0 = Number(await one(usr, `select count(*) from ${ct}`));
    const hits0 = ut ? Number(await one(usr, `select coalesce(sum(hits), 0) from ${ut}`)) : 0;
    await adm.query("select pg_stat_reset_slru(NULL)");
    s.vm_load_pre = await srv.vmLoad();

    const cname = `lab365-pgb-${srv.port}-m${seq}`;
    const stop = { v: false };
    const waits = emptyWait();
    const sampler = sampleWaits(spy, stop, waits);
    const bench = runPgbench(pgbenchArgs(srv, cname, dir, o, o.measureS, true));
    await sleep(Math.max(1000, (o.measureS * 1000) / 2));
    const cpu = await dockerCpu([srv.name, cname]);
    const res = await bench;
    stop.v = true;
    await sampler;

    const slru = await slruNow(adm);
    s.vm_load_post = await srv.vmLoad();
    await adm.query("checkpoint");
    const c1 = await ctl(adm);
    const m1 = await liveMxid(adm);
    const rows1 = Number(await one(usr, `select count(*) from ${ct}`));
    const hits1 = ut ? Number(await one(usr, `select coalesce(sum(hits), 0) from ${ut}`)) : 0;

    const sum = parseSummary(res.out);
    if (res.code !== 0 || sum.aborted) problems.push(`measured pgbench failed: ${res.out.slice(-300)}`);
    if (sum.failed > 0) problems.push(`${sum.failed} failed transactions`);

    let logText = "";
    for (const f of await readdir(dir)) if (f.startsWith("log")) logText += `${await readFile(join(dir, f), "utf8")}\n`;
    const log = parseLog(logText);
    if (log.odd > 0) problems.push(`${log.odd} unparsed or failed log lines`);
    const batch = latency(log.rows, 0);
    const upd = o.spec.upd === "none" ? undefined : latency(log.rows, 1);
    const T = o.measureS;

    n.batches = batch.n;
    n.batch_tps = batch.n / T;
    n.batch_p50_ms = batch.p50;
    n.batch_p95_ms = batch.p95;
    n.batch_p99_ms = batch.p99;
    n.batch_mean_ms = batch.mean;
    if (upd) {
      n.upd_n = upd.n;
      n.upd_tps = upd.n / T;
      n.upd_p50_ms = upd.p50;
      n.upd_p95_ms = upd.p95;
    }
    if (o.rate) n.lag_p95_ms = latency(log.rows, 0, "lagUs").p95;

    n.mx_per_s = (m1 - m0) / T;
    n.mx_per_min = (60 * (m1 - m0)) / T;
    n.mx_ctl_delta = c1.mxid - c0.mxid;
    n.mx_live_delta = m1 - m0;
    n.members_per_s = (c1.off - c0.off) / T;
    n.members_per_mx = m1 - m0 > 0 ? (c1.off - c0.off) / (m1 - m0) : 0;
    n.mx_per_batch = batch.n > 0 ? (m1 - m0) / batch.n : 0;

    const mem = slru.multixactmember ?? { hit: 0, read: 0, zeroed: 0, written: 0 };
    const off = slru.multixactoffset ?? { hit: 0, read: 0, zeroed: 0, written: 0 };
    const sub = slru.subtrans ?? slru.subtransaction ?? { hit: 0, read: 0, zeroed: 0, written: 0 };
    n.mem_hit_s = mem.hit / T;
    n.mem_read_s = mem.read / T;
    n.mem_zero_s = mem.zeroed / T;
    n.mem_read_pct = share(mem.read, mem.hit + mem.read);
    n.mem_read_total = mem.read;
    n.mem_hit_total = mem.hit;
    n.off_hit_s = off.hit / T;
    n.off_read_s = off.read / T;
    n.sub_hit_s = sub.hit / T;
    n.sub_read_s = sub.read / T;
    n.mem_reads_per_batch = batch.n > 0 ? mem.read / batch.n : 0;
    n.mem_blocks_per_batch = batch.n > 0 ? (mem.read + mem.hit) / batch.n : 0;

    n.wait_mxslru_pct = waitPct(waits, /MultiXact/);
    n.wait_lock_pct = waitPct(waits, /^Lock:/);
    n.wait_cpu_pct = waitPct(waits, /^CPU$/);
    n.active_avg = waits.samples ? waits.active / waits.samples : 0;
    n.samples = waits.samples;
    s.top_waits = topWaits(waits);
    n.srv_cpu_pct = cpu[srv.name] ?? Number.NaN;
    n.cli_cpu_pct = cpu[cname] ?? Number.NaN;
    n.vm_load1_pre = Number(s.vm_load_pre.split(" ")[0]);
    n.processed = sum.processed;
    n.failed = sum.failed;

    // did the work happen: committed rows equal what the log says completed
    const wantRows = batch.n * o.spec.rows;
    n.rows_diff = rows1 - rows0 - wantRows;
    if (ut) n.upd_diff = hits1 - hits0 - (upd?.n ?? 0);
    if (n.mx_ctl_delta - n.mx_live_delta > 1 || n.mx_live_delta - n.mx_ctl_delta > 1) {
      problems.push(`multixact counters disagree: live ${n.mx_live_delta} vs control ${n.mx_ctl_delta}`);
    }
    if (batch.n === 0) problems.push("no batch completed in the window");
  } catch (e) {
    problems.push(`run threw: ${(e as Error).message}`);
  } finally {
    await Promise.allSettled([adm.end(), usr.end(), spy.end()]);
    try {
      for (const f of await readdir(dir)) await unlink(join(dir, f));
      await rmdir(dir);
    } catch {
      // leftover work files live under the gitignored evidence/ directory
    }
  }
  return { n, s, problems };
}
