/**
 * Provisioning for the replica-parity modules: one primary, optionally grown
 * before anything is loaded, and one same-region read replica, torn down in
 * `finally`. The shape is RR08/RR09's (same Management API calls, same
 * session-pooler reads); it lives here so the four modules build the pair the
 * same way and the redaction of refs is done once.
 *
 * Reuse: `PVLAB_PEER_RPA_PRIMARY=<ref>` adopts an existing primary (with
 * `DB_PASSWORD`, else its password is reset, as RR01 does). A reused project
 * is never deleted, and a replica is removed only when this run created it.
 */
import { appendFileSync } from "node:fs";
import { mgmt } from "../../../harness/src/mgmt";
import { fetchKeys, sql, type ProjectKeys } from "../../../harness/src/platform";
import type { Ctx, TestResult } from "../../../harness/src/types";
import {
  applyAddon,
  connectSession,
  forRef,
  poolerConfig,
  selectedAddons,
  waitProjectHealthy,
  type PoolerEntry,
} from "../../replica-routing/lib/rr";
import { PREFIX, errText, sleep } from "./rpa";

export interface PairOpts {
  /** Module id, used for result ids (`${tag}a`...) and the refs file. */
  tag: string;
  orgRole: string;
  region: string;
  size: string;
  pitr: boolean;
  /** Grow the primary's disk to this many GB before the replica is created (0 = leave the default). */
  diskGb: number;
  /** Create a replica. False for a pair that creates it itself (RPA02). */
  replica: boolean;
  /** How long to wait for the replica's first session connection, ms. */
  replicaMaxMs: number;
  /** Adopt PVLAB_PEER_RPA_PRIMARY when set. */
  allowReuse: boolean;
}

export interface Pair {
  ref: string;
  pctx: Ctx;
  dbPass: string;
  keys: ProjectKeys;
  primary: PoolerEntry;
  replica?: PoolerEntry;
  replicaId: string;
  reused: boolean;
  createdReplica: boolean;
  /** Seconds from the setup call to the replica's first session connection. */
  replicaServedS: number | "never";
  /** Seconds from the disk POST until the primary's filesystem read the new size, or "never". */
  diskGrownS: number | "n/a" | "never";
}

export type Push = (r: TestResult) => void;

export const newPassword = (): string => `${crypto.randomUUID().replace(/-/g, "")}Aa1!`;

/** A redactor for this run's two identifiers, for details and evidence. */
export function redactor(get: () => { ref: string; replicaId: string }): (s: string) => string {
  return (s) => {
    const { ref, replicaId } = get();
    let r = s;
    if (replicaId) r = r.split(replicaId).join("<replica-id>");
    if (ref) r = r.split(ref).join("<ref>");
    return r;
  };
}

/** Wait for a READ_REPLICA pooler entry that accepts a session connection. */
export async function waitReplicaServing(
  pctx: Ctx,
  ref: string,
  dbPass: string,
  fromMs: number,
  maxMs: number,
): Promise<{ entry?: PoolerEntry; servedS: number | "never"; lastErr: string }> {
  let lastErr = "";
  const t0 = Date.now();
  while (Date.now() - t0 < maxMs) {
    const entry = (await poolerConfig(pctx, ref).catch(() => [])).find((e) => e.database_type === "READ_REPLICA");
    if (entry) {
      try {
        const c = await connectSession(entry, dbPass, 1, 0);
        const r = await c.query<{ rec: boolean }>("select pg_is_in_recovery() as rec");
        await c.end().catch(() => {});
        if (r.rows[0]?.rec) return { entry, servedS: Math.round((Date.now() - fromMs) / 1000), lastErr };
        lastErr = "entry answered but pg_is_in_recovery() was false";
      } catch (e) {
        lastErr = errText(e);
      }
    }
    await sleep(15_000);
  }
  return { servedS: "never", lastErr };
}

/**
 * `POST read-replicas/setup`, retried while it answers a non-2xx other than 402
 * (S07: 400 until a physical backup has completed). Returns every attempt.
 */
export async function setupReplica(pctx: Ctx, ref: string, region: string): Promise<{ status: number; attempts: string[]; atMs: number }> {
  const t1 = Date.now();
  let setup = await mgmt(pctx, "POST", `/projects/${ref}/read-replicas/setup`, { read_replica_region: region });
  const attempts = [`0s HTTP ${setup.status} ${setup.text.slice(0, 160)}`];
  while (setup.status >= 300 && setup.status !== 402 && Date.now() - t1 < 12 * 60_000) {
    await sleep(30_000);
    setup = await mgmt(pctx, "POST", `/projects/${ref}/read-replicas/setup`, { read_replica_region: region });
    attempts.push(`${Math.round((Date.now() - t1) / 1000)}s HTTP ${setup.status} ${setup.text.slice(0, 160)}`);
  }
  return { status: setup.status, attempts, atMs: t1 };
}

export async function removeReplica(pctx: Ctx, ref: string, identifier: string): Promise<number> {
  const r = await mgmt(pctx, "POST", `/projects/${ref}/read-replicas/remove`, { database_identifier: identifier }).catch(() => null);
  return r?.status ?? 0;
}

/** `POST config/disk` to `gb`, then wait until the primary's own filesystem reports it (RR09's check). */
export async function growDisk(pctx: Ctx, ref: string, gb: number): Promise<{ http: number; grownS: number | "never"; text: string }> {
  const cur = await mgmt(pctx, "GET", `/projects/${ref}/config/disk`);
  const attrs = ((cur.json ?? {}) as { attributes?: Record<string, unknown> }).attributes ?? {};
  const grow = await mgmt(pctx, "POST", `/projects/${ref}/config/disk`, { attributes: { ...attrs, size_gb: gb } });
  const t0 = Date.now();
  while (grow.status < 300 && Date.now() - t0 < 15 * 60_000) {
    const u = await mgmt(pctx, "GET", `/projects/${ref}/config/disk/util`).catch(() => null);
    const fs = ((u?.json ?? {}) as { metrics?: { fs_size_bytes?: number } }).metrics?.fs_size_bytes ?? 0;
    if (fs > (gb - 3) * 1024 ** 3) return { http: grow.status, grownS: Math.round((Date.now() - t0) / 1000), text: grow.text.slice(0, 200) };
    await sleep(15_000);
  }
  return { http: grow.status, grownS: "never", text: grow.text.slice(0, 200) };
}

/**
 * Build the pair. Pushes RPA-style rows `${tag}a` (primary), `${tag}b`
 * (add-on, disk, keys) and `${tag}c` (replica). Returns null after pushing a
 * `fail` row when a step the module cannot continue without did not complete;
 * `onRef` is called as soon as a project exists so the caller's `finally`
 * can delete it even from that early return.
 */
export async function openPair(ctx: Ctx, o: PairOpts, push: Push, onRef: (ref: string, replicaId: string) => void): Promise<Pair | null> {
  const org = ctx.orgs[o.orgRole];
  const reuse = o.allowReuse ? (ctx.peers.rpa_primary ?? "") : "";
  const dbPass = reuse && ctx.dbPassword ? ctx.dbPassword : newPassword();
  if (reuse && !ctx.dbPassword) {
    const pw = await mgmt(ctx, "PATCH", `/projects/${reuse}/database/password`, { password: dbPass });
    ctx.log(`reuse: database password reset, HTTP ${pw.status}; waiting 60 s for the poolers`);
    await sleep(60_000);
  }
  let ref = reuse;
  if (!ref) {
    if (!org) {
      push({ id: o.tag, title: "provision", status: "skip", detail: `PVLAB_ORG_${o.orgRole.toUpperCase()} not set and PVLAB_PEER_RPA_PRIMARY not set` });
      return null;
    }
    const name = `${PREFIX}${Date.now()}`;
    const create = await mgmt(ctx, "POST", "/projects", {
      organization_slug: org,
      name,
      db_pass: dbPass,
      region_selection: { type: "specific", code: o.region },
      desired_instance_size: o.size,
    });
    ref = String((create.json as { ref?: string; id?: string } | undefined)?.ref ?? (create.json as { id?: string } | undefined)?.id ?? "");
    if (ref) {
      onRef(ref, "");
      if (process.env.PVLAB_RPA_REFS_FILE) appendFileSync(process.env.PVLAB_RPA_REFS_FILE, `${ref} ${name} ${new Date().toISOString()} ${o.tag}\n`);
    }
    if (create.status !== 201 || !ref) {
      push({ id: `${o.tag}a`, title: `create primary (${o.size}, ${o.region})`, status: "fail", detail: `HTTP ${create.status}: ${create.text.slice(0, 300)}` });
      return null;
    }
    const h = await waitProjectHealthy(ctx, ref);
    push({
      id: `${o.tag}a`,
      title: `create primary (${o.size}, ${o.region})`,
      status: h.status === "ACTIVE_HEALTHY" ? "pass" : "fail",
      detail: `create HTTP ${create.status}; ${h.status} after ${h.waitedS}s`,
      measurements: { create_http: create.status, healthy_after_s: h.waitedS, size_requested: o.size, region: o.region },
    });
    if (h.status !== "ACTIVE_HEALTHY") return null;
  } else {
    push({ id: `${o.tag}a`, title: "reuse an existing primary", status: "info", detail: "PVLAB_PEER_RPA_PRIMARY set; create skipped, project kept at the end" });
    onRef(ref, "");
  }
  const pctx = forRef(ctx, ref);

  // add-on, optional disk growth, keys, pooler entry
  const have = await selectedAddons(pctx, ref);
  const pitr = !o.pitr || have.includes("pitr_7") ? { status: 0, text: "already or not requested" } : await applyAddon(pctx, ref, "pitr", "pitr_7");
  let disk: Awaited<ReturnType<typeof growDisk>> | undefined;
  if (o.diskGb > 0 && !reuse) disk = await growDisk(pctx, ref, o.diskGb);
  let keys: ProjectKeys | undefined;
  let keysErr = "";
  for (let i = 0; i < 18 && !keys; i++) {
    try {
      keys = await fetchKeys(pctx);
    } catch (e) {
      keysErr = errText(e);
      await sleep(10_000);
    }
  }
  const primary = (await poolerConfig(pctx, ref).catch(() => [])).find((e) => e.database_type === "PRIMARY");
  const bOk = (pitr.status < 300 || !o.pitr) && (!disk || disk.grownS !== "never") && !!keys && !!primary;
  push({
    id: `${o.tag}b`,
    title: `add-ons [${have.join(",")}], pitr_7 ${o.pitr ? "requested" : "not requested"}, disk ${o.diskGb > 0 ? `grown to ${o.diskGb} GB` : "default"}, keys, pooler`,
    status: bOk ? "pass" : "fail",
    detail: `pitr_7 ${pitr.status || "n/a"}; disk ${disk ? `POST ${disk.http}, filesystem read ${disk.grownS === "never" ? "never grown" : `${disk.grownS}s after`}` : "unchanged"}; keys ${keys ? "ok" : keysErr}; pooler ${primary ? "ok" : "absent"}`,
    measurements: { pitr_http: pitr.status || "n/a", disk_post_http: disk?.http ?? "n/a", disk_grown_s: disk?.grownS ?? "n/a" },
  });
  if (!bOk || !keys || !primary) return null;

  const pair: Pair = {
    ref, pctx, dbPass, keys, primary, replicaId: "", reused: !!reuse, createdReplica: false, replicaServedS: "never", diskGrownS: disk?.grownS ?? "n/a",
  };
  if (!o.replica) return pair;

  // replica: reuse one that is already attached, else create it
  const existing = (await poolerConfig(pctx, ref).catch(() => [])).find((e) => e.database_type === "READ_REPLICA");
  if (existing) {
    pair.replica = existing;
    pair.replicaId = existing.identifier;
    pair.replicaServedS = 0;
    onRef(ref, existing.identifier);
    push({ id: `${o.tag}c`, title: "reuse the replica already attached", status: "info", detail: "a READ_REPLICA pooler entry exists; setup skipped" });
    return pair;
  }
  const s = await setupReplica(pctx, ref, o.region);
  let waited: Awaited<ReturnType<typeof waitReplicaServing>> = { servedS: "never", lastErr: "setup refused" };
  if (s.status < 300) waited = await waitReplicaServing(pctx, ref, dbPass, s.atMs, o.replicaMaxMs);
  push({
    id: `${o.tag}c`,
    title: `read-replicas/setup ${o.region} (same region as the primary)`,
    status: waited.entry ? "pass" : "fail",
    detail: `setup ${s.attempts[s.attempts.length - 1] ?? "none"}; first session connection after ${waited.servedS}s${waited.entry ? "" : `; ${waited.lastErr}`}`,
    measurements: { setup_http: s.status, setup_attempts: s.attempts.length, served_after_s: waited.servedS },
    evidence: s.attempts.join("\n"),
  });
  if (!waited.entry) return null;
  pair.replica = waited.entry;
  pair.replicaId = waited.entry.identifier;
  pair.replicaServedS = waited.servedS;
  pair.createdReplica = true;
  onRef(ref, waited.entry.identifier);
  return pair;
}

/** Remove a replica this run created, then delete a project this run created (unless `keep`). */
export async function closePair(ctx: Ctx, ref: string, replicaId: string, createdReplica: boolean, reused: boolean, keep: boolean): Promise<string> {
  const lines: string[] = [];
  if (!ref) return "nothing to tear down";
  const pctx = forRef(ctx, ref);
  if (replicaId && (createdReplica || !reused) && !keep) lines.push(`replica remove ${await removeReplica(pctx, ref, replicaId)}`);
  if (keep) lines.push("PVLAB_RPA_KEEP=1: project left in place, delete rpa-* by hand");
  else if (reused) lines.push("reused project kept");
  else {
    let r = await mgmt(ctx, "DELETE", `/projects/${ref}`).catch(() => null);
    for (let i = 0; i < 3 && (!r || r.status === 429 || r.throttled); i++) {
      await sleep(30_000);
      r = await mgmt(ctx, "DELETE", `/projects/${ref}`).catch(() => null);
    }
    lines.push(`project delete ${r?.status ?? 0}`);
  }
  return lines.join("; ");
}

/** A read-only statement on the primary through the Management API (for a quick fact; bulk work uses a session connection). */
export async function primarySql(pctx: Ctx, query: string): Promise<{ ok: boolean; rows: Record<string, unknown>[]; error: string }> {
  const r = await sql(pctx, query);
  return { ok: r.status === 201, rows: r.rows, error: r.error };
}
