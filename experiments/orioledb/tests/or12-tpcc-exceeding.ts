/**
 * OR12 - one cache-exceeding go-tpc cell on `small`: 80 warehouses (about 4x
 * the instance's RAM), the TPC-C-derived workload DBArena publishes, on an
 * OrioleDB project and a heap project, through a direct TLS connection from
 * this machine. Question: does the OrioleDB/heap ordering DBArena publishes
 * for this cell (docs/research/2026-10-23-dbarena-orioledb.md) show from a
 * vantage outside the region, and is the sweep bound by the server or by the
 * round trip?
 *
 * Phases (OR12_PHASES, comma list, default env,prepare,sweep,after):
 *
 *   env      per project: `version()`, `orioledb_version()`, memory settings,
 *            default table access method, disk config (and a resize to
 *            OR12_DISK_GB when it differs; default 20, gp3 3000 IOPS, as in
 *            DBArena's small result), the `select 1` round trip over the
 *            direct connection (20 queries on one connection, median).
 *   prepare  `go-tpc tpcc prepare --warehouses W -T OR12_PREP_THREADS
 *            --no-check --dropdata` on both projects at once (DBArena's
 *            arguments; 12 threads by default), timed; then database size,
 *            WAL bytes and the access method of every go-tpc table.
 *   sweep    one discarded warm-up (OR12_WARMUP0_S at OR12_WARMUP0_CLIENTS),
 *            then OR12_REPS passes over OR12_CLIENTS (default 2,4,8,12). Each
 *            cell runs both projects at the same time (same window, same
 *            path from this machine): OR12_CELL_WARMUP_S discarded, then
 *            OR12_SECONDS measured with `--summary-file`. Around the
 *            measured run: the round trip, `pg_stat_database` and
 *            `pg_stat_wal` deltas, and the project's Prometheus endpoint
 *            (node CPU and disk counters) before and after. One result per
 *            project per cell.
 *            Transaction-id counters (next xid from the snapshot, OrioleDB's
 *            oxid, `age(datfrozenxid)`, commits) are read before the warm-up
 *            and after the last cell. OR12_STORED_PROCS=1 runs the cells with
 *            go-tpc `--stored-procs` (one CALL, so one round trip, per
 *            transaction) to separate the round-trip bound; ids carry `sp`.
 *   after    database size, the summed size of the public relations
 *            (pg_database_size() does not count OrioleDB data files), WAL
 *            bytes, `orioledb_page_stats()`.
 *
 * `tpm` is go-tpc's `tpm` field: NEW_ORDER transactions per minute, the
 * figure DBArena publishes. go-tpc runs the five TPC-C transactions
 * client-side with no think time; a NEW_ORDER is roughly 10 to 20 statements,
 * each one round trip (read from `tpcc/new_order.go`), so at a round trip of
 * R ms a client cannot exceed about 60000 / (k x R) transactions per minute
 * for k round trips per transaction. A sweep whose tpm grows in proportion
 * to clients sits at that bound; one that flattens or falls while the round
 * trip stays put is bound by the server.
 *
 * Needs: OR12_GOTPC (path to a built github.com/supabase/go-tpc binary; the
 * commit is read from the checkout two levels up), the pair (PVLAB_ORG_PRO, or
 * PVLAB_PEER_ORIOLE + PVLAB_PEER_HEAP + DB_PASSWORD to reuse), IPv6 to the
 * direct host. The password reaches go-tpc as PGPASSWORD (lib/pq reads it
 * when the DSN carries none). OR12_JSONL, when set, receives every result as
 * it is produced, so a run that dies keeps its finished cells.
 *
 * DESTRUCTIVE on the pair only (loads about 12 GB into `postgres`).
 *
 * Not settled by this module: the in-region figure (no runner in the
 * region), cells other than `small` / 80 warehouses, runs of DBArena's length
 * (30 min warm-up, 60 min measured, 3 fresh environments).
 */
import { appendFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { resolve6 } from "node:dns/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Client } from "pg";
import { mgmt } from "../../../harness/src/mgmt";
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { ensurePair, skipWithoutOrg, sleep, type Proj } from "../lib/pair";
import { deviceIops, median, parseNode, type NodeScrape } from "../lib/tpcc";

const ID = "OR12";
const TITLE = "go-tpc, 80 warehouses on small, OrioleDB vs heap, direct TLS";
const env = (k: string, d: string) => process.env[k] ?? d;
const num = (k: string, d: number) => {
  const n = Number(process.env[k] ?? d);
  return Number.isFinite(n) && n > 0 ? n : d;
};
const WAREHOUSES = () => num("OR12_WAREHOUSES", 80);
const list = (k: string, d: string) =>
  env(k, d)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

const round = (x: number, d = 2) => Math.round(x * 10 ** d) / 10 ** d;

const directHost = (p: Proj) => `db.${p.ref}.supabase.co`;

/** The direct host is AAAA-only; Bun's lookup fails on it, so connect to the literal with SNI. */
async function directClient(p: Proj): Promise<Client> {
  const host = directHost(p);
  const [addr] = await resolve6(host);
  if (!addr) throw new Error(`no AAAA for ${host}`);
  const c = new Client({
    host: addr,
    port: 5432,
    user: "postgres",
    password: p.password,
    database: "postgres",
    ssl: { rejectUnauthorized: false, servername: host },
    connectionTimeoutMillis: 20_000,
  });
  c.on("error", () => undefined);
  await c.connect();
  return c;
}

async function withDirect<T>(p: Proj, fn: (c: Client) => Promise<T>): Promise<T> {
  const c = await directClient(p);
  try {
    return await fn(c);
  } finally {
    await c.end().catch(() => undefined);
  }
}

async function q1(c: Client, sql: string): Promise<string> {
  try {
    const r = await c.query(sql);
    const row = r.rows[0] as Record<string, unknown> | undefined;
    return row ? String(Object.values(row)[0]) : "";
  } catch (e) {
    return `error: ${(e as Error).message.slice(0, 160)}`;
  }
}

/** Median of 20 `select 1` round trips on one connection, in ms. */
async function rttMs(c: Client, n = 20): Promise<number> {
  await c.query("select 1");
  const xs: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = performance.now();
    await c.query("select 1");
    xs.push(performance.now() - t);
  }
  return round(median(xs), 3);
}

interface DbCounters {
  blks_hit: number;
  blks_read: number;
  xact_commit: number;
  xact_rollback: number;
  wal_bytes: number;
}

async function dbCounters(c: Client): Promise<DbCounters> {
  const r = await c.query(
    `select blks_hit::float8 h, blks_read::float8 r, xact_commit::float8 xc, xact_rollback::float8 xr,
            (select wal_bytes::float8 from pg_stat_wal) w
       from pg_stat_database where datname = current_database()`,
  );
  const row = r.rows[0] as Record<string, number>;
  return { blks_hit: row.h ?? 0, blks_read: row.r ?? 0, xact_commit: row.xc ?? 0, xact_rollback: row.xr ?? 0, wal_bytes: row.w ?? 0 };
}

const serviceKeys = new Map<string, string>();

async function serviceKey(ctx: Ctx, p: Proj): Promise<string> {
  const have = serviceKeys.get(p.ref);
  if (have) return have;
  const r = await mgmt(ctx, "GET", `/projects/${p.ref}/api-keys?reveal=true`);
  const rows = Array.isArray(r.json) ? (r.json as Array<{ name?: string; api_key?: string }>) : [];
  const k = rows.find((x) => x.name === "service_role")?.api_key ?? "";
  if (k) serviceKeys.set(p.ref, k);
  return k;
}

async function scrape(ctx: Ctx, p: Proj): Promise<NodeScrape | null> {
  const key = await serviceKey(ctx, p);
  if (!key) return null;
  try {
    const res = await fetch(`https://${p.ref}.supabase.co/customer/v1/privileged/metrics`, {
      headers: { Authorization: `Basic ${Buffer.from(`service_role:${key}`).toString("base64")}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return null;
    return parseNode(await res.text());
  } catch {
    return null;
  }
}

function gotpc(): string {
  return process.env.OR12_GOTPC ?? "";
}

function gotpcCommit(): string {
  const repo = dirname(dirname(gotpc()));
  try {
    const head = readFileSync(join(repo, ".git", "HEAD"), "utf8").trim();
    if (!head.startsWith("ref: ")) return head;
    return readFileSync(join(repo, ".git", head.slice(5)), "utf8").trim();
  } catch {
    return "unknown";
  }
}

interface RunOut {
  code: number;
  wallS: number;
  stdoutTail: string;
  summary?: GoTpcSummary;
}

export interface GoTpcSummary {
  transactions: Array<{ transaction: string; status: string; count: number; tpm: number; p95_latency_ms: number; p50_latency_ms: number; avg_latency_ms: number }>;
  tpm?: number;
  tpm_total?: number;
  efficiency_pct?: number;
}

/**
 * go-tpc gets the direct host's IPv6 literal, bracketed (it joins host and port
 * with a bare colon). On 2026-10-23 at 11:30 UTC the Go binary's lookup of the
 * AAAA-only name started answering "no such host" on this machine for both
 * projects at once while `dig` and Bun's resolve6 still answered, and every
 * later run failed at connect (OR12 run 2026-10-23T10-58-16-278Z).
 */
async function goTpcHost(p: Proj): Promise<string> {
  const [addr] = await resolve6(directHost(p));
  if (!addr) throw new Error(`no AAAA for ${directHost(p)}`);
  return `[${addr}]`;
}

/** go-tpc output without Go stack frames, last 12 lines. */
export function tail(text: string): string {
  return text
    .split("\n")
    .filter((l) => l.trim() && !/^(\s|goroutine |runtime\.|main\.|github\.com\/)/.test(l))
    .slice(-12)
    .join("\n");
}

async function goTpc(p: Proj, args: string[], limitS: number, summary?: string): Promise<RunOut> {
  const t = performance.now();
  const base = ["tpcc", ...args, "-d", "postgres", "-H", await goTpcHost(p), "-P", "5432", "-U", "postgres", "-D", "postgres", "--conn-params", "sslmode=require"];
  if (summary) base.push("--summary-file", summary);
  const proc = Bun.spawn([gotpc(), ...base], {
    // lib/pq takes the password from PGPASSWORD when the DSN has none.
    env: { ...process.env, PGPASSWORD: p.password },
    stdout: "pipe",
    stderr: "pipe",
  });
  const killer = setTimeout(() => proc.kill(), limitS * 1000);
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  const code = await proc.exited;
  clearTimeout(killer);
  const res: RunOut = { code, wallS: round((performance.now() - t) / 1000, 1), stdoutTail: tail(`${out}\n${err}`) };
  if (summary && existsSync(summary)) {
    try {
      res.summary = JSON.parse(readFileSync(summary, "utf8")) as GoTpcSummary;
    } catch {
      /* left undefined */
    }
    rmSync(summary, { force: true });
  }
  return res;
}

function emit(out: TestResult[], r: TestResult): void {
  out.push(r);
  const f = process.env.OR12_JSONL;
  if (f) appendFileSync(f, `${JSON.stringify({ at: new Date().toISOString(), ...r })}\n`);
}

async function phaseEnv(ctx: Ctx, projs: Proj[], out: TestResult[]): Promise<void> {
  const wantGb = num("OR12_DISK_GB", 20);
  for (const p of projs) {
    const m: Record<string, number | string> = { target: p.role };
    let disk = await mgmt(ctx, "GET", `/projects/${p.ref}/config/disk`);
    let size = (disk.json as { attributes?: { size_gb?: number } } | undefined)?.attributes?.size_gb ?? -1;
    if (size !== wantGb) {
      const put = await mgmt(ctx, "POST", `/projects/${p.ref}/config/disk`, { attributes: { type: "gp3", size_gb: wantGb, iops: 3000, throughput_mibps: 125 } });
      m.disk_resize_status = put.status;
      for (let i = 0; i < 60 && size !== wantGb; i++) {
        await sleep(10_000);
        disk = await mgmt(ctx, "GET", `/projects/${p.ref}/config/disk`);
        size = (disk.json as { attributes?: { size_gb?: number } } | undefined)?.attributes?.size_gb ?? -1;
      }
    }
    const a = (disk.json as { attributes?: Record<string, unknown> } | undefined)?.attributes ?? {};
    m.disk = `${String(a.type)} ${String(a.size_gb)} GB ${String(a.iops)} IOPS ${String(a.throughput_mibps)} MiB/s`;
    const proj = await mgmt(ctx, "GET", `/projects/${p.ref}`);
    const db = (proj.json as { database?: Record<string, unknown> } | undefined)?.database ?? {};
    m.api_postgres_engine = String(db.postgres_engine ?? "");
    m.api_release_channel = String(db.release_channel ?? "");
    m.api_db_version = String(db.version ?? "");
    await withDirect(p, async (c) => {
      m.version = await q1(c, "select version()");
      m.orioledb_version = await q1(c, "select orioledb_version()");
      for (const s of ["shared_buffers", "orioledb.main_buffers", "effective_cache_size", "max_connections", "max_wal_size", "default_table_access_method", "synchronous_commit"]) {
        m[s] = await q1(c, `select current_setting('${s}', true)`);
      }
      m.rtt_ms = await rttMs(c);
    });
    const node = await scrape(ctx, p);
    m.metrics_endpoint = node ? "readable" : "unreadable";
    emit(out, { id: `${ID}-env-${p.role}`, title: `${TITLE}: environment`, status: "info", detail: `${p.role}: ${m.version} / ${m.orioledb_version}; ${m.disk}; rtt ${m.rtt_ms} ms`, measurements: m });
  }
}

async function sizes(p: Proj): Promise<Record<string, number | string>> {
  return withDirect(p, async (c) => ({
    // pg_database_size() read 11 MB on the OrioleDB project mid-load while the
    // relations summed to 429 MB (manual, 2026-10-23): OrioleDB data files sit
    // outside what it counts, so the relation sum is the comparable figure.
    db_bytes: Number(await q1(c, "select pg_database_size(current_database())")),
    public_relations_bytes: Number(await q1(c, "select coalesce(sum(pg_total_relation_size(c.oid)), 0)::bigint from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'm')")),
    wal_bytes_total: Number(await q1(c, "select wal_bytes from pg_stat_wal")),
    tables_by_am: await q1(
      c,
      `select string_agg(am || '=' || n, ',' order by am) from (
         select a.amname am, count(*) n from pg_class c join pg_am a on a.oid = c.relam
          join pg_namespace s on s.oid = c.relnamespace
          where s.nspname = 'public' and c.relkind = 'r'
            and c.relname in ('warehouse','district','customer','history','new_order','orders','order_line','stock','item')
          group by 1) x`,
    ),
    rows_warehouse: Number(await q1(c, "select count(*) from warehouse")),
    rows_stock: Number(await q1(c, "select count(*) from stock")),
  }));
}

/**
 * Transaction-id counters without assigning one: the snapshot's xmax (the next
 * 32-bit-epoch xid, as xid8), `age(datfrozenxid)`, OrioleDB's own counter and
 * the commit count. Read before the warm-up and after the sweep, so the two
 * engines' consumption of Postgres xids under the same workload can be set
 * side by side (the launch post's 64-bit transaction id claim).
 */
async function xids(p: Proj): Promise<Record<string, number | string>> {
  return withDirect(p, async (c) => ({
    next_xid8: await q1(c, "select pg_snapshot_xmax(pg_current_snapshot())::text"),
    datfrozenxid_age: Number(await q1(c, "select age(datfrozenxid) from pg_database where datname = current_database()")),
    orioledb_oxid: await q1(c, "select orioledb_get_current_oxid()::text"),
    xact_commit_total: Number(await q1(c, "select xact_commit from pg_stat_database where datname = current_database()")),
  }));
}

async function phaseXid(label: string, projs: Proj[], out: TestResult[]): Promise<void> {
  for (const p of projs) {
    const m = await xids(p).catch((e) => ({ xid_error: (e as Error).message.slice(0, 160) }) as Record<string, number | string>);
    emit(out, { id: `${ID}-xid-${label}-${p.role}`, title: `${TITLE}: transaction ids ${label}`, status: "info", detail: `${p.role}: next xid ${m.next_xid8}, oxid ${m.orioledb_oxid}`, measurements: { target: p.role, ...m } });
  }
}

async function phasePrepare(_ctx: Ctx, projs: Proj[], out: TestResult[]): Promise<void> {
  const threads = String(num("OR12_PREP_THREADS", 12));
  const limit = num("OR12_PREP_LIMIT_S", 3 * 3600);
  const runs = await Promise.all(
    projs.map((p) => goTpc(p, ["prepare", "--warehouses", String(WAREHOUSES()), "-T", threads, "--no-check", "--dropdata"], limit)),
  );
  for (const [i, p] of projs.entries()) {
    const r = runs[i]!;
    const s = await sizes(p).catch((e) => ({ sizes_error: (e as Error).message.slice(0, 160) }) as Record<string, number | string>);
    emit(out, {
      id: `${ID}-prepare-${p.role}`,
      title: `${TITLE}: load`,
      status: r.code === 0 ? "info" : "fail",
      detail: `${p.role}: ${WAREHOUSES()} warehouses, ${threads} threads, exit ${r.code}, ${r.wallS} s`,
      measurements: { target: p.role, warehouses: WAREHOUSES(), threads: Number(threads), exit_code: r.code, load_wall_s: r.wallS, ...s },
      evidence: r.stdoutTail,
    });
  }
}

async function cell(ctx: Ctx, p: Proj, clients: number, rep: number, warmS: number, measS: number): Promise<TestResult> {
  const W = String(WAREHOUSES());
  // OR12_STORED_PROCS=1 runs each transaction as one CALL (go-tpc --stored-procs):
  // one round trip per transaction instead of one per statement, a departure
  // from DBArena's client-side mode used to separate the round-trip bound.
  const sp = process.env.OR12_STORED_PROCS === "1" ? ["--stored-procs"] : [];
  const mode = sp.length ? "stored-procs" : "client-side";
  const m: Record<string, number | string> = { target: p.role, clients, rep, mode };
  if (warmS > 0) {
    const w = await goTpc(p, ["run", ...sp, "--warehouses", W, "-T", String(clients), "--time", `${warmS}s`, "--interval", "60s"], warmS + 120);
    m.warmup_exit = w.code;
  }
  const before = await withDirect(p, async (c) => ({ rtt: await rttMs(c), n: await dbCounters(c) }));
  const s0 = await scrape(ctx, p);
  const summary = join(tmpdir(), `or12-${p.role}-${clients}-${rep}-${Date.now()}.json`);
  const r = await goTpc(p, ["run", ...sp, "--warehouses", W, "-T", String(clients), "--time", `${measS}s`, "--interval", "30s"], measS + 180, summary);
  const s1 = await scrape(ctx, p);
  const after = await withDirect(p, async (c) => ({ rtt: await rttMs(c), n: await dbCounters(c) }));
  m.exit_code = r.code;
  m.measured_s = measS;
  m.rtt_before_ms = before.rtt;
  m.rtt_after_ms = after.rtt;
  const sm = r.summary;
  const no = sm?.transactions.find((x) => x.transaction === "NEW_ORDER" && x.status === "ok");
  m.tpm = sm?.tpm != null ? round(sm.tpm, 1) : -1;
  m.tpm_total = sm?.tpm_total != null ? round(sm.tpm_total, 1) : -1;
  m.new_order_p50_ms = no ? no.p50_latency_ms : -1;
  m.new_order_p95_ms = no ? no.p95_latency_ms : -1;
  m.new_order_avg_ms = no ? round(no.avg_latency_ms, 1) : -1;
  m.errors = (sm?.transactions ?? []).filter((x) => x.status === "error").reduce((a, x) => a + x.count, 0);
  const d = (k: keyof DbCounters) => after.n[k] - before.n[k];
  m.blks_read = d("blks_read");
  m.blks_hit = d("blks_hit");
  m.xact_commit = d("xact_commit");
  m.wal_bytes = d("wal_bytes");
  if (s0 && s1 && s1.t > s0.t) {
    const dt = (s1.t - s0.t) / 1000;
    const cpuAll = s1.cpu_busy + s1.cpu_idle + s1.cpu_iowait - (s0.cpu_busy + s0.cpu_idle + s0.cpu_iowait);
    m.metrics_window_s = round(dt, 0);
    m.cpu_busy_pct = cpuAll > 0 ? round((100 * (s1.cpu_busy - s0.cpu_busy)) / cpuAll, 1) : -1;
    m.cpu_iowait_pct = cpuAll > 0 ? round((100 * (s1.cpu_iowait - s0.cpu_iowait)) / cpuAll, 1) : -1;
    m.disk_read_iops = round((s1.disk_reads - s0.disk_reads) / dt, 0);
    m.disk_write_iops = round((s1.disk_writes - s0.disk_writes) / dt, 0);
    m.disk_read_mib_s = round((s1.disk_read_bytes - s0.disk_read_bytes) / dt / 1048576, 1);
    m.disk_write_mib_s = round((s1.disk_write_bytes - s0.disk_write_bytes) / dt / 1048576, 1);
    m.device_read_write_iops = deviceIops(s0, s1);
  } else {
    m.metrics_window_s = -1;
  }
  return {
    id: `${ID}-${sp.length ? "sp" : ""}c${clients}-r${rep}-${p.role}`,
    title: `${TITLE}: ${clients} clients, ${mode}`,
    status: r.code === 0 && sm ? "info" : "fail",
    detail: `${p.role}, ${clients} clients, rep ${rep}: tpm ${m.tpm}, NEW_ORDER p95 ${m.new_order_p95_ms} ms, rtt ${m.rtt_before_ms}/${m.rtt_after_ms} ms`,
    measurements: m,
    evidence: r.stdoutTail,
  };
}

async function phaseSweep(ctx: Ctx, projs: Proj[], out: TestResult[]): Promise<void> {
  const w0 = Number(env("OR12_WARMUP0_S", "600"));
  const w0c = String(num("OR12_WARMUP0_CLIENTS", 4));
  if (w0 > 0) {
    const w = await Promise.all(projs.map((p) => goTpc(p, ["run", "--warehouses", String(WAREHOUSES()), "-T", w0c, "--time", `${w0}s`, "--interval", "60s"], w0 + 120)));
    emit(out, {
      id: `${ID}-warmup`,
      title: `${TITLE}: discarded warm-up`,
      status: w.every((x) => x.code === 0) ? "info" : "fail",
      detail: `${w0} s at ${w0c} clients on ${projs.map((p) => p.role).join(" and ")}`,
      measurements: Object.fromEntries(projs.map((p, i) => [`${p.role}_exit`, w[i]!.code])),
    });
  }
  const clients = list("OR12_CLIENTS", "2,4,8,12").map(Number);
  const reps = num("OR12_REPS", 2);
  const warmS = Number(env("OR12_CELL_WARMUP_S", "120"));
  const measS = num("OR12_SECONDS", 300);
  for (let rep = 1; rep <= reps; rep++) {
    for (const c of clients) {
      ctx.log(`${ID} rep ${rep} clients ${c}`);
      const rs = await Promise.all(projs.map((p) => cell(ctx, p, c, rep, warmS, measS)));
      for (const r of rs) emit(out, r);
    }
  }
}

async function phaseAfter(_ctx: Ctx, projs: Proj[], out: TestResult[]): Promise<void> {
  for (const p of projs) {
    const s = await sizes(p).catch(() => ({}) as Record<string, number | string>);
    const pages = await withDirect(p, (c) =>
      q1(c, "select string_agg(pool_name || ':busy=' || busy_pages || ',free=' || free_pages || ',dirty=' || dirty_pages || ',all=' || all_pages, ' ' order by pool_name) from orioledb_page_stats()"),
    ).catch((e) => `error: ${(e as Error).message}`);
    emit(out, { id: `${ID}-after-${p.role}`, title: `${TITLE}: after`, status: "info", detail: `${p.role}: ${s.db_bytes} bytes`, measurements: { target: p.role, ...s, orioledb_page_stats: pages } });
  }
}

const mod: TestModule = {
  id: ID,
  title: TITLE,
  where: "local",
  requires: ["pat"],
  destructive: true,
  async run(ctx: Ctx): Promise<TestResult[]> {
    const skip = skipWithoutOrg(ctx, ID, TITLE);
    if (skip) return skip;
    if (!gotpc() || !existsSync(gotpc())) return [{ id: ID, title: TITLE, status: "skip", detail: "OR12_GOTPC (path to a built supabase/go-tpc binary) not set or missing" }];
    const pair = await ensurePair(ctx);
    const projs = [pair.oriole, pair.heap];
    const out: TestResult[] = [];
    emit(out, { id: `${ID}-tool`, title: `${TITLE}: load generator`, status: "info", detail: `supabase/go-tpc ${gotpcCommit()}`, measurements: { go_tpc_commit: gotpcCommit(), warehouses: WAREHOUSES() } });
    const phases = list("OR12_PHASES", "env,prepare,sweep,after");
    try {
      if (phases.includes("env")) await phaseEnv(ctx, projs, out);
      if (phases.includes("prepare")) await phasePrepare(ctx, projs, out);
      if (phases.includes("sweep")) {
        await phaseXid("before", projs, out);
        await phaseSweep(ctx, projs, out);
        await phaseXid("after", projs, out);
      }
      if (phases.includes("after")) await phaseAfter(ctx, projs, out);
    } catch (e) {
      emit(out, { id: `${ID}-error`, title: TITLE, status: "fail", detail: (e as Error).message.slice(0, 300) });
    }
    return out;
  },
};

export default mod;
