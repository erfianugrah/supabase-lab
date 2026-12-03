/**
 * Pure helpers and node readers for the replica-parity modules.
 *
 * Nothing here talks to the Management API; `pair.ts` does that. What is here
 * is what turns a node's own answers into the columns the report carries:
 * `pg_settings` rows compared between two nodes, a filesystem line parsed out
 * of node_exporter text, a size string turned into bytes so "I asked for 13MB"
 * can be compared with what `pg_settings` returns in kB, and the ratios the
 * disk questions are asked in.
 */
import { Client } from "pg";
import type { PoolerEntry } from "../../replica-routing/lib/rr";
import { errText, sessionClient } from "../../replica-routing/lib/rr";

export const PREFIX = "rpa-";
export { errText, round, sleep } from "../../replica-routing/lib/rr";

const GIB = 1024 ** 3;
export const gib = (bytes: number): number => Math.round((bytes / GIB) * 100) / 100;
/** a / b to two decimals, or NaN when b is not positive. */
export const ratio = (a: number, b: number): number => (b > 0 ? Math.round((a / b) * 100) / 100 : Number.NaN);

/* ---------- memory sizes ---------- */

const UNIT_BYTES: Record<string, number> = { B: 1, kB: 1024, "8kB": 8192, MB: 1024 ** 2, GB: GIB, TB: 1024 ** 4 };

/** `pg_settings.setting` + `unit` as bytes; null for a non-memory unit (ms, s, min) or a non-numeric setting. */
export function settingBytes(setting: string, unit: string | null | undefined): number | null {
  const mult = UNIT_BYTES[unit ?? ""];
  const n = Number(setting);
  return mult !== undefined && Number.isFinite(n) ? n * mult : null;
}

/** "13MB", "512kB", "1GB" (the spellings `config/database/postgres` takes) as bytes; null when not that shape. */
export function specBytes(spec: string): number | null {
  const m = /^(\d+)\s*(B|kB|MB|GB|TB)$/.exec(spec.trim());
  return m ? Number(m[1]) * UNIT_BYTES[m[2]!]! : null;
}

/* ---------- pg_settings ---------- */

export interface SettingRow {
  name: string;
  setting: string;
  unit: string;
  source: string;
  /** Empty when the role may not read it (pg_settings shows sourcefile to superusers and pg_read_all_settings only). */
  sourcefile: string;
  context: string;
}

export const SETTINGS_SQL =
  "select name, setting, coalesce(unit, '') as unit, source, coalesce(sourcefile, '') as sourcefile, context from pg_settings order by name";

/** The seven named in the question, plus the other parameters Postgres requires a standby to match or exceed. */
export const NAMED_GUCS = [
  "effective_cache_size",
  "work_mem",
  "random_page_cost",
  "shared_buffers",
  "maintenance_work_mem",
  "max_connections",
  "max_worker_processes",
] as const;
export const HOT_STANDBY_FLOOR = ["max_connections", "max_worker_processes", "max_wal_senders", "max_prepared_transactions", "max_locks_per_transaction"] as const;

/**
 * Parameters that differ between a primary and a standby for reasons that are
 * not "the replica loaded different tuning". Fixed before any run, so the count
 * of "other" differences is not tuned after seeing the data; anything outside
 * it is listed in full in the evidence.
 */
export const NODE_SPECIFIC = /^(in_hot_standby|transaction_read_only|default_transaction_read_only|primary_conninfo|primary_slot_name|restore_command|recovery_.*|archive_.*|wal_receiver_.*|hot_standby|cluster_name|data_directory|config_file|hba_file|ident_file|external_pid_file|listen_addresses|port|unix_socket_.*|ssl_.*|server_version.*|block_size|wal_segment_size|max_function_args|max_identifier_length|max_index_keys|integer_datetimes|data_checksums|data_directory_mode|log_.*|synchronous_.*)$/;

export interface SettingDiff {
  name: string;
  primary: string;
  replica: string;
  /** True when NODE_SPECIFIC says the difference is expected for a standby. */
  expected: boolean;
}

const show = (r: SettingRow | undefined): string => (r ? `${r.setting}${r.unit} (${r.source}${r.sourcefile ? `: ${r.sourcefile}` : ""})` : "absent");

/** Parameters whose value differs between the two nodes, or that exist on one only. `source` alone is not a difference. */
export function diffSettings(primary: SettingRow[], replica: SettingRow[]): SettingDiff[] {
  const p = new Map(primary.map((r) => [r.name, r]));
  const q = new Map(replica.map((r) => [r.name, r]));
  const out: SettingDiff[] = [];
  for (const name of [...new Set([...p.keys(), ...q.keys()])].sort()) {
    const a = p.get(name);
    const b = q.get(name);
    if (a && b && a.setting === b.setting && a.unit === b.unit) continue;
    out.push({ name, primary: show(a), replica: show(b), expected: NODE_SPECIFIC.test(name) });
  }
  return out;
}

/** Same parameter, same value, different `source` (for example `default` on one node, `configuration file` on the other). */
export function sourceDiffs(primary: SettingRow[], replica: SettingRow[]): { name: string; primary: string; replica: string }[] {
  const q = new Map(replica.map((r) => [r.name, r]));
  const out: { name: string; primary: string; replica: string }[] = [];
  for (const a of primary) {
    const b = q.get(a.name);
    if (b && a.setting === b.setting && a.unit === b.unit && a.source !== b.source) out.push({ name: a.name, primary: show(a), replica: show(b) });
  }
  return out;
}

/** The report columns for one named parameter on both nodes. */
export function gucColumns(primary: SettingRow[], replica: SettingRow[], names: readonly string[]): Record<string, string> {
  const p = new Map(primary.map((r) => [r.name, r]));
  const q = new Map(replica.map((r) => [r.name, r]));
  const out: Record<string, string> = {};
  for (const n of names) {
    out[`${n}_primary`] = show(p.get(n));
    out[`${n}_replica`] = show(q.get(n));
  }
  return out;
}

/** pg_settings over a fresh session connection to one node. */
export async function readSettings(e: PoolerEntry, password: string): Promise<{ rows: SettingRow[]; recovery: boolean; postmaster: number }> {
  const c: Client = sessionClient(e, password, 15_000);
  try {
    await c.connect();
    const r = await c.query<SettingRow>(SETTINGS_SQL);
    const x = await c.query<{ rec: boolean; pm: string }>("select pg_is_in_recovery() as rec, extract(epoch from pg_postmaster_start_time())::bigint::text as pm");
    return { rows: r.rows, recovery: Boolean(x.rows[0]?.rec), postmaster: Number(x.rows[0]?.pm ?? 0) };
  } finally {
    await c.end().catch(() => {});
  }
}

/* ---------- node_exporter filesystem ---------- */

export interface FsSample {
  mount: string;
  fstype: string;
  sizeBytes: number;
  availBytes: number;
}

/** `node_filesystem_size_bytes` and `node_filesystem_avail_bytes` lines, one entry per mountpoint. */
export function parseFsMetrics(text: string): FsSample[] {
  const by = new Map<string, FsSample>();
  for (const line of text.split("\n")) {
    if (!line.startsWith("node_filesystem_size_bytes{") && !line.startsWith("node_filesystem_avail_bytes{")) continue;
    const mount = /mountpoint="([^"]*)"/.exec(line)?.[1];
    const v = Number(line.slice(line.lastIndexOf(" ") + 1));
    if (mount === undefined || !Number.isFinite(v)) continue;
    const cur = by.get(mount) ?? { mount, fstype: /fstype="([^"]*)"/.exec(line)?.[1] ?? "", sizeBytes: 0, availBytes: 0 };
    if (line.startsWith("node_filesystem_size_bytes")) cur.sizeBytes = v;
    else cur.availBytes = v;
    by.set(mount, cur);
  }
  return [...by.values()];
}

const PSEUDO_FS = new Set(["tmpfs", "devtmpfs", "overlay", "squashfs", "ramfs", "efivarfs", "vfat"]);

/** The database volume: the `/data` mount when the exporter reports one, else the largest real filesystem. */
export function dataVolume(samples: FsSample[]): FsSample | undefined {
  const data = samples.find((s) => s.mount === "/data");
  if (data) return data;
  return samples.filter((s) => !PSEUDO_FS.has(s.fstype)).sort((a, b) => b.sizeBytes - a.sizeBytes)[0];
}

export interface VolumeReading {
  http: number;
  mount: string;
  sizeBytes: number;
  availBytes: number;
  /** Every mount seen, for the evidence. */
  all: string;
}

/**
 * The volume of the node serving `host` (the project host for a primary, the
 * replica's own `<identifier>` host for a replica). Basic auth is the project's
 * service_role key, as RR09 sent it to both hosts.
 */
export async function readVolume(host: string, serviceKey: string): Promise<VolumeReading> {
  const none = { http: 0, mount: "", sizeBytes: -1, availBytes: -1, all: "" };
  try {
    const res = await fetch(`https://${host}/customer/v1/privileged/metrics`, {
      headers: { Authorization: `Basic ${Buffer.from(`service_role:${serviceKey}`).toString("base64")}` },
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) return { ...none, http: res.status };
    const fs = parseFsMetrics(await res.text());
    const v = dataVolume(fs);
    return {
      http: res.status,
      mount: v?.mount ?? "",
      sizeBytes: v?.sizeBytes ?? -1,
      availBytes: v?.availBytes ?? -1,
      all: fs.map((s) => `${s.mount}:${s.fstype}:${gib(s.sizeBytes)}GiB`).join(" "),
    };
  } catch (e) {
    return { ...none, all: errText(e) };
  }
}

/* ---------- Management API disk view ---------- */

export interface DiskView {
  configHttp: number;
  sizeGb: number;
  type: string;
  utilHttp: number;
  fsSizeBytes: number;
  fsAvailBytes: number;
}

/** `config/disk` and `config/disk/util` for one ref (a replica identifier is tried the same way; the status says whether it answers). */
export async function diskView(get: (path: string) => Promise<{ status: number; json?: unknown }>, ref: string): Promise<DiskView> {
  const cfg = await get(`/projects/${ref}/config/disk`).catch(() => ({ status: 0, json: undefined }));
  const util = await get(`/projects/${ref}/config/disk/util`).catch(() => ({ status: 0, json: undefined }));
  const c = (cfg.json ?? {}) as { attributes?: { size_gb?: number; type?: string } };
  const u = (util.json ?? {}) as { metrics?: { fs_size_bytes?: number; fs_avail_bytes?: number } };
  return {
    configHttp: cfg.status,
    sizeGb: c.attributes?.size_gb ?? -1,
    type: c.attributes?.type ?? "",
    utilHttp: util.status,
    fsSizeBytes: u.metrics?.fs_size_bytes ?? -1,
    fsAvailBytes: u.metrics?.fs_avail_bytes ?? -1,
  };
}

/** One line for a DiskView. */
export function diskLine(d: DiskView): string {
  return `config HTTP ${d.configHttp} size_gb=${d.sizeGb < 0 ? "?" : d.sizeGb} type=${d.type || "?"}; util HTTP ${d.utilHttp} fs_size_gib=${d.fsSizeBytes < 0 ? "?" : gib(d.fsSizeBytes)} fs_avail_gib=${d.fsAvailBytes < 0 ? "?" : gib(d.fsAvailBytes)}`;
}

/* ---------- replay stall ---------- */

/** Longest run of consecutive polls whose heartbeat age stayed over `thresholdMs`, in seconds (poll spacing included). */
export function longestStallS(points: { t: number; staleMs: number }[], thresholdMs: number, pollMs: number): number {
  let best = 0;
  let start = -1;
  let last = -1;
  for (const p of points) {
    if (p.staleMs > thresholdMs) {
      if (start < 0) start = p.t;
      last = p.t;
    } else if (start >= 0) {
      best = Math.max(best, last - start + pollMs);
      start = -1;
    }
  }
  if (start >= 0) best = Math.max(best, last - start + pollMs);
  return Math.round(best / 100) / 10;
}
