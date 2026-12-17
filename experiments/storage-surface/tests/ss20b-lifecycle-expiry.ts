/**
 * SS20b - lifecycle expiry of noncurrent versions (the slow half of SS20).
 * Two phases against ONE kept project; nothing here waits: the lead starts a
 * phase and comes back.
 *
 *   make ss20b PHASE=start    create the project, seed four versioned buckets,
 *                             set the rules, write the state file, exit
 *   make ss20b PHASE=poll     (optional, any time) snapshot every bucket into
 *                             the state file, keep the project
 *   make ss20b PHASE=check    about 72 h after start: final snapshot, which
 *                             versions expired, scored against the docs, then
 *                             DELETE the project
 *
 * State file: `evidence/ss-lw16-ss20b-state.json` (evidence/ is gitignored; it
 * holds the project ref, never commit it). Selected through
 * `PVLAB_ENDPOINT_SS20B_PHASE` (ctx.endpoints.ss20b_phase); with no phase the
 * module skips. Needs `--destructive` like every project-creating module.
 *
 * Claims (docs/research/raw/2026-12-15-lw16/src-storage-lifecycle.md): a
 * version "expires" after it has been noncurrent for `noncurrentDays` (1 or
 * more); `newerNoncurrentVersions` keeps that many of the newest noncurrent
 * versions whatever their age; both conditions must hold; "Noncurrent delete
 * markers count toward `newerNoncurrentVersions` and expire like other
 * noncurrent versions"; "Storage applies lifecycle rules about once a day, so a
 * version can be deleted up to a day after it meets a rule's conditions"; an
 * expired version is deleted permanently; a policy "has no effect until you turn
 * on versioning".
 *
 * Seed (every bucket gets paths `p.bin` and `m.bin`; sizes code the version:
 * 1000 B oldest ... 5000 B newest):
 *   lc1  rule noncurrentDays 1
 *   lc2  rule noncurrentDays 1, newerNoncurrentVersions 2
 *   sus  rule noncurrentDays 1, bucket SUSPENDED after the seed (then one upload
 *        made while suspended)
 *   ctl  no policy (control: nothing should disappear)
 *   p.bin  1000..5000 B, so four noncurrent versions
 *   m.bin  1000 B, 2000 B, delete (marker), 3000 B: the marker is noncurrent
 * Expected once at least 48 h have passed (one day of age plus up to one day of
 * scheduling): lc1 keeps only the current version of each path; lc2 keeps the
 * current plus the 2 newest noncurrent entries (p.bin: 3000 B and 4000 B; m.bin:
 * the marker and 2000 B); sus as lc1 for the versions written while ENABLED;
 * ctl loses nothing. Before 48 h the check records what it sees and does not
 * score.
 *
 * Plan: Team lab org, ap-southeast-1, default compute. Cost: one project for
 * about three days (compute hours).
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { attachProject, closeProject, EVIDENCE_DIR, mkBucket, mustUp, openProject, sdkLine, sdkVersions, setStatus, type Lw } from "../lw16";

const STATE = `${EVIDENCE_DIR}ss-lw16-ss20b-state.json`;

interface SnapRow {
  v: string;
  size: number | null;
  marker: boolean;
  archived_at: string | null;
  created_at: string;
}
type Snap = Record<string, Record<string, SnapRow[]>>;
interface State {
  ref: string;
  name: string;
  phase: "seeded" | "failed-start" | "checked";
  org_plan: string;
  created_at: string;
  seeded_at?: string;
  buckets: Record<string, string>;
  policies: Record<string, unknown>;
  initial: Snap;
  polls: Array<{ at: string; hours_since_seed: number; counts: Record<string, Record<string, string>> }>;
  versions: { supabase_js: string; storage_js: string; storage_server: string };
}

const BUCKETS = ["lc1", "lc2", "sus", "ctl"] as const;
const PATHS = ["p.bin", "m.bin"] as const;

async function snapshot(lw: Lw, buckets: Record<string, string>): Promise<Snap> {
  const out: Snap = {};
  for (const k of BUCKETS) {
    out[k] = {};
    for (const p of PATHS) {
      const all: SnapRow[] = [];
      const { data } = await lw.sb.storage.from(buckets[k]!).listV2({ prefix: p, exactMatch: true, noncurrentVersions: "include", deleteMarkers: "include", limit: 1000 });
      for (const o of data?.objects ?? [])
        all.push({ v: o.version ?? "", size: (o.metadata as { size?: number } | null)?.size ?? null, marker: !!o.is_delete_marker, archived_at: (o.archived_at as string | null | undefined) ?? null, created_at: o.created_at });
      out[k]![p] = all.sort((a, b) => (a.archived_at === null ? -1 : b.archived_at === null ? 1 : a.created_at < b.created_at ? 1 : -1));
    }
  }
  return out;
}

const labelRow = (r: SnapRow) => `${r.archived_at ? "nc" : "cur"}:${r.marker ? "DM" : `${r.size}B`}`;
const lineOf = (rows: SnapRow[]) => rows.map(labelRow).sort().join(" | ") || "(none)";

const mod: TestModule = {
  id: "SS20b",
  title: "lifecycle expiry of noncurrent versions: two-phase, kept project (PHASE=start | poll | check)",
  where: "local",
  requires: ["pat"],
  destructive: true,
  async run(ctx: Ctx): Promise<TestResult[]> {
    const phase = (ctx.endpoints["ss20b_phase"] ?? "").toLowerCase();
    if (!phase) return [{ id: "SS20b", title: "SS20b", status: "skip", detail: "no phase: run `make ss20b PHASE=start|poll|check`" }];
    if (!ctx.orgs.pro) return [{ id: "SS20b", title: "SS20b", status: "skip", detail: "PVLAB_ORG_PRO not set (pass the Team org slug)" }];
    if (phase === "start") return start(ctx);
    if (phase === "poll" || phase === "check") return check(ctx, phase);
    return [{ id: "SS20b", title: "SS20b", status: "fail", detail: `unknown PHASE ${phase} (start | poll | check)` }];
  },
};

async function start(ctx: Ctx): Promise<TestResult[]> {
  if (existsSync(STATE) && (JSON.parse(readFileSync(STATE, "utf8")) as State).phase === "seeded") {
    return [{ id: "SS20b", title: "SS20b start", status: "fail", detail: `a seeded project is already recorded in ${STATE}: run PHASE=check first (or move the file aside)` }];
  }
  const out: TestResult[] = [];
  let ref = "";
  let keep = false;
  try {
    let lw: Lw;
    try {
      lw = await openProject(ctx, "ss20b");
    } catch (e) {
      ref = (e as { ref?: string }).ref ?? "";
      throw e;
    }
    ref = lw.p.ref;
    if (lw.capabilityObjectVersioning !== true) {
      out.push({ id: "SS20b", title: "SS20b start blocked", status: "skip", detail: `capabilities.object_versioning=${lw.capabilityObjectVersioning} (SS13)` });
      return out;
    }
    const sdk = sdkVersions();
    const state: State = {
      ref,
      name: `ss-lw16-ss20b-${lw.p.createdAt}`,
      phase: "failed-start",
      org_plan: lw.plan,
      created_at: new Date(lw.p.createdAt).toISOString(),
      buckets: {},
      policies: {},
      initial: {},
      polls: [],
      versions: { ...sdk, storage_server: lw.storageVersion },
    };
    writeFileSync(STATE, JSON.stringify(state, null, 2));
    const seed = async (b: string) => {
      for (const [n, ch] of [[1000, "a"], [2000, "b"], [3000, "c"], [4000, "d"], [5000, "e"]] as const) await mustUp(lw, b, "p.bin", n, ch);
      await mustUp(lw, b, "m.bin", 1000, "a");
      await mustUp(lw, b, "m.bin", 2000, "b");
      const rm = await lw.sb.storage.from(b).remove(["m.bin"]);
      if (rm.error) throw new Error(`seed marker: ${sdkLine(rm)}`);
      await mustUp(lw, b, "m.bin", 3000, "c");
    };
    const rules = (extra: Record<string, unknown> = {}) => ({ rules: [{ id: "expire-noncurrent", status: "Enabled", filter: {}, noncurrentVersionExpiration: { noncurrentDays: 1, ...extra } }] });
    const policies: Record<string, unknown> = { lc1: rules(), lc2: rules({ newerNoncurrentVersions: 2 }), sus: rules(), ctl: null };
    for (const k of BUCKETS) {
      state.buckets[k] = await mkBucket(lw, k, "ENABLED");
      await seed(state.buckets[k]!);
      if (k === "sus") {
        await setStatus(lw, state.buckets[k]!, "SUSPENDED");
        await mustUp(lw, state.buckets[k]!, "p.bin", 6000, "f");
      }
      if (policies[k]) {
        const r = await lw.sb.storage.updateBucketLifecycle(state.buckets[k]!, policies[k] as any);
        if (r.error) throw new Error(`policy ${k}: ${sdkLine(r)}`);
        const g = await lw.sb.storage.getBucketLifecycle(state.buckets[k]!);
        state.policies[k] = g.data ?? g.error;
      }
    }
    state.seeded_at = new Date().toISOString();
    state.initial = await snapshot(lw, state.buckets);
    state.phase = "seeded";
    writeFileSync(STATE, JSON.stringify(state, null, 2));
    keep = true;
    const m: Record<string, string> = { ...sdk, org_plan: lw.plan, storage_server: lw.storageVersion, seeded_at: state.seeded_at, state_file: "evidence/ss-lw16-ss20b-state.json (gitignored)" };
    for (const k of BUCKETS) for (const p of PATHS) m[`initial_${k}_${p}`] = lineOf(state.initial[k]![p]!);
    m.policies = JSON.stringify(state.policies).slice(0, 600);
    out.push({ id: "SS20b_start", title: "kept project seeded, lifecycle rules set; run PHASE=check about 72 h after seeded_at", status: "info", detail: `seeded ${state.seeded_at}; project kept (ref in the state file)`, measurements: m });
  } catch (e) {
    out.push({ id: "SS20b_start", title: "SS20b start failed", status: "fail", detail: `threw: ${(e as Error).message}` });
  } finally {
    if (ref && !keep) {
      const del = await closeProject(ctx, ref, "ss20b");
      out.push({ id: "SS20b_teardown", title: "start failed: project deleted", status: del.status >= 200 && del.status < 300 ? "info" : "fail", detail: `DELETE HTTP ${del.status} at ${del.at}` });
    }
  }
  return out;
}

async function check(ctx: Ctx, phase: "poll" | "check"): Promise<TestResult[]> {
  if (!existsSync(STATE)) return [{ id: `SS20b_${phase}`, title: `SS20b ${phase}`, status: "fail", detail: `no state file at ${STATE}: run PHASE=start first` }];
  const state = JSON.parse(readFileSync(STATE, "utf8")) as State;
  if (state.phase !== "seeded") return [{ id: `SS20b_${phase}`, title: `SS20b ${phase}`, status: "fail", detail: `state phase is ${state.phase}, not seeded` }];
  const out: TestResult[] = [];
  let deleted = false;
  try {
    const lw = await attachProject(ctx, state.ref, state.org_plan);
    const now = new Date();
    const hours = (now.getTime() - new Date(state.seeded_at!).getTime()) / 3_600_000;
    const snap = await snapshot(lw, state.buckets);
    const counts: Record<string, Record<string, string>> = {};
    for (const k of BUCKETS) {
      counts[k] = {};
      for (const p of PATHS) counts[k]![p] = lineOf(snap[k]![p]!);
    }
    state.polls.push({ at: now.toISOString(), hours_since_seed: Math.round(hours * 10) / 10, counts });
    const m: Record<string, string> = { hours_since_seed: hours.toFixed(1), storage_server_now: lw.storageVersion, supabase_js: state.versions.supabase_js, storage_js: state.versions.storage_js, org_plan: state.org_plan };
    for (const k of BUCKETS)
      for (const p of PATHS) {
        const before = state.initial[k]![p]!;
        const after = snap[k]![p]!;
        const gone = before.filter((b) => !after.some((a) => a.v === b.v)).map(labelRow);
        m[`${k}_${p}_initial`] = lineOf(before);
        m[`${k}_${p}_now`] = lineOf(after);
        m[`${k}_${p}_expired`] = gone.join(", ") || "(none)";
      }
    m.polls_so_far = state.polls.map((x) => `${x.hours_since_seed}h`).join(" ");

    const scored = hours >= 48;
    const bad: string[] = [];
    if (scored) {
      const nonCurrentLeft = (k: string, p: string) => snap[k]![p]!.filter((r) => r.archived_at).length;
      const keptLabels = (k: string, p: string) => snap[k]![p]!.filter((r) => r.archived_at).map(labelRow).sort().join(",");
      for (const p of PATHS) {
        if (nonCurrentLeft("lc1", p) !== 0) bad.push(`lc1 ${p}: noncurrent left ${keptLabels("lc1", p)} (doc: expired after noncurrentDays 1)`);
        if (nonCurrentLeft("sus", p) !== 0) bad.push(`sus ${p}: noncurrent left ${keptLabels("sus", p)} (docs do not say whether a SUSPENDED bucket's policy runs)`);
        if (nonCurrentLeft("ctl", p) !== (state.initial.ctl![p]!.filter((r) => r.archived_at).length)) bad.push(`ctl ${p}: control lost versions`);
      }
      if (keptLabels("lc2", "p.bin") !== "nc:3000B,nc:4000B") bad.push(`lc2 p.bin kept ${keptLabels("lc2", "p.bin")} (doc: the 2 newest noncurrent)`);
      if (keptLabels("lc2", "m.bin") !== "nc:2000B,nc:DM") bad.push(`lc2 m.bin kept ${keptLabels("lc2", "m.bin")} (doc: the marker counts toward newerNoncurrentVersions)`);
    }
    m.scored = String(scored);
    out.push({
      id: `SS20b_${phase}`,
      title: `lifecycle expiry snapshot ${hours.toFixed(1)} h after seeding`,
      status: !scored ? "info" : bad.length ? "fail" : "pass",
      detail: !scored ? `under 48 h since seeding: recorded, not scored` : bad.length ? `differs from doc at: ${bad.join("; ")}` : "expired and kept versions match the docs",
      measurements: m,
    });
    if (phase === "check") state.phase = "checked";
    writeFileSync(STATE, JSON.stringify(state, null, 2));
    if (phase === "check") {
      const del = await closeProject(ctx, state.ref, "ss20b");
      deleted = del.status >= 200 && del.status < 300;
      out.push({ id: "SS20b_teardown", title: "kept project deleted", status: deleted ? "info" : "fail", detail: `DELETE HTTP ${del.status} at ${del.at}` });
    }
  } catch (e) {
    out.push({ id: `SS20b_${phase}`, title: `SS20b ${phase} failed`, status: "fail", detail: `threw: ${(e as Error).message}; the kept project is NOT deleted (ref in the state file)` });
  }
  return out;
}

export default mod;
