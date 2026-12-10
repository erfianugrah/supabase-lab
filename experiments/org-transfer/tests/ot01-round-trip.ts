/**
 * OT01 - a project carrying a read replica, two preview branches and raised
 * disk IOPS, transferred Team -> Pro -> Team (Team first, the source plan of the setup that prompted it) on the public v2 transfer route,
 * with the data plane probed throughout.
 *
 * Prior art (2026-12-10 sweep, ledger in ../README.md): org-consolidation
 * measured the claim-token pair on 2026-08-03 with plain projects (ref, keys,
 * config kept; no outage paid to paid). Nothing recorded a transfer that
 * carries a replica or branches, or the v2 `transfers` route the dashboard's
 * transfer dialog shares code with. Code read (supabase/platform@a1be7ac,
 * `transfer_project()`): the SQL moves the project, its `databases` rows
 * (replicas) and its preview-branch projects; no validation looks at replicas;
 * branches block only a Free target.
 *
 *   OT01a-c  provision (replica-parity's openPair): Small primary, pitr_7, same-region replica
 *   OT01d    two git-less preview branches, healthy
 *   OT01e    disk IOPS raised above the gp3 baseline
 *   OT01f/k  v2 preview to the other org: valid, error/warning/info keys
 *   OT01g/l  v2 transfer: HTTP, call duration, org read back
 *   OT01h/m  probes during the move: primary REST, primary pooler write, replica pooler read, branch REST
 *   OT01i/n  fingerprint before vs after: only the org (project and branches) should change
 *
 * Needs PVLAB_ORG_PRO and PVLAB_ORG_TEAM (two paid orgs under one PAT). Tears
 * down in `finally`: branches, the replica, then the project.
 */
import type { Client } from "pg";
import { mgmt } from "../../../harness/src/mgmt";
import { fetchKeys, sql, type ProjectKeys } from "../../../harness/src/platform";
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { closePair, openPair, redactor, type Pair } from "../../replica-parity/lib/pair";
import { forRef, poolerConfig, selectedAddons, sessionClient, type PoolerEntry } from "../../replica-routing/lib/rr";
import { diff, digest, summarise, type Fingerprint, type Sample } from "../lib/ot";

const REGION = "ap-southeast-1";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ").slice(0, 80);
const BASELINE_MS = Number(process.env.OT_BASELINE_S || "30") * 1000;
const TAIL_MS = Number(process.env.OT_TAIL_S || "120") * 1000;

interface Branch {
  id: string;
  ref: string;
  name: string;
  keys?: ProjectKeys;
}

/** v2 call with the body parsed in full (compute-surface's v2() trims bodies to 600 chars). */
async function v2(ctx: Ctx, method: string, path: string, body?: unknown): Promise<{ status: number; json: unknown; text: string; ms: number }> {
  const base = (ctx.mgmtBase ?? process.env.SUPABASE_MGMT_BASE_URL ?? "https://api.supabase.com/v1").replace(/\/v1$/, "");
  const t0 = Date.now();
  let res = await fetch(`${base}/v2${path}`, {
    method,
    headers: { Authorization: `Bearer ${ctx.pat}`, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(300_000),
  });
  for (let i = 0; i < 4 && res.status === 429; i++) {
    await res.arrayBuffer();
    await sleep(15_000);
    res = await fetch(`${base}/v2${path}`, {
      method,
      headers: { Authorization: `Bearer ${ctx.pat}`, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(300_000),
    });
  }
  const text = await res.text();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    /* empty or non-JSON body */
  }
  return { status: res.status, json, text: text.slice(0, 2000), ms: Date.now() - t0 };
}

const transferBody = (slug: string) => ({ data: { type: "project_transfer_input", attributes: { target_organization_slug: slug } } });

async function orgOf(ctx: Ctx, ref: string): Promise<string> {
  const g = await mgmt(ctx, "GET", `/projects/${ref}`);
  const j = (g.json ?? {}) as { organization_slug?: string; organization_id?: string };
  return String(j.organization_slug ?? j.organization_id ?? `HTTP ${g.status}`);
}

async function listBranches(ctx: Ctx, ref: string): Promise<{ id: string; name: string; project_ref: string; status: string; is_default?: boolean }[]> {
  const r = await mgmt(ctx, "GET", `/projects/${ref}/branches`);
  return Array.isArray(r.json) ? (r.json as { id: string; name: string; project_ref: string; status: string; is_default?: boolean }[]) : [];
}

async function oneValue(c: Client | null, q: string): Promise<string> {
  if (!c) return "no-client";
  try {
    const r = await c.query(q);
    return String(Object.values(r.rows[0] ?? {})[0] ?? "");
  } catch (e) {
    return `err:${errText(e)}`;
  }
}

/** Everything that should NOT change across a transfer except the org, with secrets and hosts digested. */
async function fingerprint(ctx: Ctx, pair: Pair, branches: Branch[]): Promise<Fingerprint> {
  const ref = pair.ref;
  const pctx = forRef(ctx, ref);
  const fp: Fingerprint = {};
  fp.org = await orgOf(ctx, ref);
  const p = await mgmt(ctx, "GET", `/projects/${ref}`);
  const pj = (p.json ?? {}) as { status?: string; region?: string; database?: { version?: string; host?: string } };
  fp.status = String(pj.status ?? "");
  fp.region = String(pj.region ?? "");
  fp.pg_version = String(pj.database?.version ?? "");
  fp.db_host = digest(String(pj.database?.host ?? ""));
  fp.addons = (await selectedAddons(pctx, ref)).sort().join(",");
  const disk = await mgmt(ctx, "GET", `/projects/${ref}/config/disk`);
  const da = ((disk.json ?? {}) as { attributes?: Record<string, unknown> }).attributes ?? {};
  fp.disk = ["type", "size_gb", "iops", "throughput_mibps", "throughput_mbps"].map((k) => `${k}=${da[k] ?? ""}`).join(";");
  try {
    const k = await fetchKeys(pctx);
    fp.keys = [k.anon, k.service, k.publishable ?? "", k.secret ?? ""].map(digest).join(",");
  } catch (e) {
    fp.keys = `err:${errText(e)}`;
  }
  const pool = await poolerConfig(pctx, ref).catch(() => [] as PoolerEntry[]);
  fp.pooler = pool
    .map((e) => `${e.database_type}:${digest(e.identifier)}:${digest(e.db_host)}:${digest(e.db_user)}`)
    .sort()
    .join(",");
  const q = await sql(pctx, "select pg_postmaster_start_time()::text as s, (select count(*) from pg_stat_replication where state = 'streaming')::text as streaming");
  fp.primary_postmaster_start = String(q.rows[0]?.s ?? `err:${q.error}`);
  fp.streaming_replicas = String(q.rows[0]?.streaming ?? `err:${q.error}`);
  if (pair.replica) {
    const c = sessionClient(pair.replica, pair.dbPass);
    try {
      await c.connect();
      fp.replica_recovery = await oneValue(c, "select pg_is_in_recovery()::text");
      fp.replica_postmaster_start = await oneValue(c, "select pg_postmaster_start_time()::text");
    } catch (e) {
      fp.replica_recovery = `err:${errText(e)}`;
    } finally {
      await c.end().catch(() => {});
    }
  }
  const listed = await listBranches(ctx, ref);
  fp.branches = listed
    .filter((b) => !b.is_default)
    .map((b) => `${b.name}:${digest(b.project_ref)}`)
    .sort()
    .join(",");
  // GET /v1/projects/{branch-ref} answers 404 for a branch (probe 2026-12-10), so a branch is
  // read on /v1/branches/{ref}, which carries no org. Its org is approached from the other side:
  // is the branch ref listed under the org the parent sits in right now (same answer before and
  // after = it moved with the parent, or it is never listed there).
  const orgProjects = await mgmt(ctx, "GET", `/organizations/${fp.org}/projects`);
  const orgRefs = JSON.stringify(orgProjects.json ?? "");
  for (const b of branches) {
    const bd = await mgmt(ctx, "GET", `/branches/${b.ref}`);
    const j = (bd.json ?? {}) as { status?: string; postgres_version?: string; db_host?: string; jwt_secret?: string };
    fp[`branch_${b.name}_status`] = String(j.status ?? `HTTP ${bd.status}`);
    fp[`branch_${b.name}_pg`] = String(j.postgres_version ?? "");
    fp[`branch_${b.name}_db_host`] = digest(String(j.db_host ?? ""));
    fp[`branch_${b.name}_jwt_secret`] = digest(String(j.jwt_secret ?? ""));
    fp[`branch_${b.name}_listed_in_parent_org`] = orgProjects.status < 300 ? String(orgRefs.includes(b.ref)) : `HTTP ${orgProjects.status}`;
  }
  return fp;
}

type ProbeFn = () => Promise<{ ok: boolean; why?: string }>;

function loop(everyMs: number, fn: ProbeFn, stop: { v: boolean }, out: Sample[]): Promise<void> {
  return (async () => {
    while (!stop.v) {
      const t = Date.now();
      let r: { ok: boolean; why?: string };
      try {
        r = await fn();
      } catch (e) {
        r = { ok: false, why: errText(e).slice(0, 60) };
      }
      out.push({ t, ...r });
      const wait = everyMs - (Date.now() - t);
      if (wait > 0) await sleep(wait);
    }
  })();
}

async function rest(url: string, key: string): Promise<{ ok: boolean; why?: string }> {
  const r = await fetch(url, { headers: { apikey: key, Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(5000) });
  await r.arrayBuffer();
  return r.status === 200 ? { ok: true } : { ok: false, why: `HTTP ${r.status}` };
}

/** A pooler-backed probe that keeps one session and reconnects after a failure. */
function pgProbe(entry: PoolerEntry, pass: string, q: string): ProbeFn {
  let c: Client | null = null;
  return async () => {
    try {
      if (!c) {
        c = sessionClient(entry, pass, 5000);
        await c.connect();
      }
      await c.query(q);
      return { ok: true };
    } catch (e) {
      const old = c;
      c = null;
      await old?.end().catch(() => {});
      return { ok: false, why: errText(e).slice(0, 60) };
    }
  };
}

interface MoveResult {
  rows: TestResult[];
  ok: boolean;
}

async function move(ctx: Ctx, pair: Pair, branches: Branch[], target: string, ids: [string, string, string, string], label: string, redact: (s: string) => string): Promise<MoveResult> {
  const [pv, tr, pr, fpId] = ids;
  const rows: TestResult[] = [];
  const before = await fingerprint(ctx, pair, branches);

  // preview
  const p = await v2(ctx, "POST", `/projects/${pair.ref}/transfers/previews`, transferBody(target));
  const attrs = ((p.json ?? {}) as { data?: { attributes?: { valid?: boolean; errors?: { key?: string }[]; warnings?: { key?: string }[]; info?: { key?: string }[] } } }).data?.attributes;
  const keys = (xs?: { key?: string }[]) => (xs ?? []).map((x) => x.key ?? "?").join(",") || "none";
  rows.push({
    id: pv,
    title: `${pv}: v2 preview ${label}`,
    status: p.status === 200 && attrs?.valid === true ? "pass" : "fail",
    detail: `HTTP ${p.status}; valid=${attrs?.valid}; errors=${keys(attrs?.errors)}; warnings=${keys(attrs?.warnings)}; info=${keys(attrs?.info)}`,
    measurements: { preview_http: p.status, valid: String(attrs?.valid), errors: keys(attrs?.errors), warnings: keys(attrs?.warnings), info: keys(attrs?.info) },
    evidence: redact(p.text),
  });
  if (attrs?.valid !== true) return { rows, ok: false };

  // probes
  const stop = { v: false };
  const samples = { rest_primary: [] as Sample[], pooler_primary_write: [] as Sample[], pooler_replica_read: [] as Sample[], rest_branch: [] as Sample[] };
  const runs: Promise<void>[] = [];
  runs.push(loop(250, () => rest(`https://${pair.ref}.supabase.co/rest/v1/ot_tick?select=id&limit=1`, pair.keys.anon), stop, samples.rest_primary));
  runs.push(loop(500, pgProbe(pair.primary, pair.dbPass, "insert into public.ot_tick(src) values ('probe')"), stop, samples.pooler_primary_write));
  if (pair.replica) runs.push(loop(500, pgProbe(pair.replica, pair.dbPass, "select max(id) from public.ot_tick"), stop, samples.pooler_replica_read));
  const b0 = branches.find((b) => b.keys);
  if (b0?.keys) runs.push(loop(500, () => rest(`https://${b0.ref}.supabase.co/auth/v1/health`, b0.keys!.anon), stop, samples.rest_branch));
  await sleep(BASELINE_MS);

  // transfer
  const t1 = Date.now();
  const t = await v2(ctx, "POST", `/projects/${pair.ref}/transfers`, transferBody(target));
  const t2 = Date.now();
  let orgNow = "";
  let seenMs: number | string = "never";
  for (let i = 0; i < 60; i++) {
    orgNow = await orgOf(ctx, pair.ref);
    if (orgNow === target) {
      seenMs = Date.now() - t1;
      break;
    }
    await sleep(5000);
  }
  rows.push({
    id: tr,
    title: `${tr}: v2 transfer ${label}`,
    status: t.status >= 200 && t.status < 300 && orgNow === target ? "pass" : "fail",
    detail: `HTTP ${t.status} in ${t.ms} ms; org read back ${orgNow === target ? "= target" : "!= target"} after ${seenMs} ms`,
    measurements: { transfer_http: t.status, transfer_call_ms: t.ms, org_seen_ms: seenMs },
    evidence: redact(t.text || "(empty body)"),
  });
  await sleep(TAIL_MS);
  stop.v = true;
  await Promise.all(runs);

  // probe summary: window = 5 s before the call to 60 s after it returned
  const m: Record<string, string | number> = {};
  const parts: string[] = [];
  let anyFail = false;
  for (const [name, s] of Object.entries(samples)) {
    if (!s.length) continue;
    const sum = summarise(s, t1 - 5000, t2 + 60_000);
    m[`${name}_samples`] = sum.samples;
    m[`${name}_failures`] = sum.failures;
    m[`${name}_failures_in_window`] = sum.failuresInWindow;
    m[`${name}_longest_outage_ms`] = sum.longestOutageMs;
    if (sum.failuresInWindow > 0) anyFail = true;
    parts.push(`${name}: ${sum.failures}/${sum.samples} failed (${sum.failuresInWindow} in window), longest ${sum.longestOutageMs} ms${sum.reasons.length ? ` [${sum.reasons.join("; ")}]` : ""}`);
  }
  rows.push({
    id: pr,
    title: `${pr}: data plane during the move ${label} (${BASELINE_MS / 1000} s before, ${TAIL_MS / 1000} s after)`,
    status: anyFail ? "fail" : "pass",
    detail: redact(parts.join(" | ")),
    measurements: m,
  });

  // fingerprint
  const after = await fingerprint(ctx, pair, branches);
  const d = diff(before, after, ["org"]);
  const listedNow = branches.map((b) => after[`branch_${b.name}_listed_in_parent_org`]).join(",");
  rows.push({
    id: fpId,
    title: `${fpId}: fingerprint before vs after ${label} (only the project's org should change)`,
    status: d.changed.length === 0 && d.missing.length === 0 && after.org === target ? "pass" : "fail",
    detail: `expected changed: ${d.expectedChanged.join(",") || "none"}; unexpected changed: ${d.changed.join(",") || "none"}; missing: ${d.missing.join(",") || "none"}; branches listed under the parent's org after: ${listedNow}`,
    measurements: { unexpected_changed: d.changed.join(",") || "none", branches_listed_in_parent_org_after: listedNow },
    evidence: redact(
      [...new Set([...Object.keys(before), ...Object.keys(after)])]
        .sort()
        .map((k) => `${k}: ${k === "org" ? "<org>" : before[k]} -> ${k === "org" ? (after[k] === target ? "<target>" : "<other>") : after[k]}`)
        .join("\n"),
    ),
  });
  return { rows, ok: t.status < 300 && orgNow === target };
}

const mod: TestModule = {
  id: "OT01",
  title: "Transfer round trip with a read replica and preview branches (v2 route, Team <-> Pro)",
  where: "local",
  requires: ["pat"],
  destructive: true,
  async run(ctx: Ctx): Promise<TestResult[]> {
    const results: TestResult[] = [];
    const push = (r: TestResult) => results.push(r);
    const pro = ctx.orgs.pro ?? "";
    const team = ctx.orgs.team ?? "";
    if (!pro || !team) return [{ id: "OT01", title: "OT01", status: "skip", detail: "PVLAB_ORG_PRO and PVLAB_ORG_TEAM are both needed" }];
    let ref = "";
    let replicaId = "";
    let pair: Pair | null = null;
    const branches: Branch[] = [];
    const redact0 = redactor(() => ({ ref, replicaId }));
    const redact = (s: string) => {
      let r = redact0(s).split(pro).join("<pro-org>").split(team).join("<team-org>");
      for (const b of branches) r = r.split(b.ref).join(`<branch-${b.name}>`);
      return r;
    };
    try {
      pair = await openPair(
        ctx,
        { tag: "OT01", orgRole: "team", region: REGION, size: "small", pitr: true, diskGb: 0, replica: true, replicaMaxMs: 25 * 60_000, allowReuse: false },
        push,
        (r, id) => {
          ref = r;
          replicaId = id;
        },
      );
      if (!pair) return results;
      const pctx = forRef(ctx, pair.ref);
      const seed = await sql(pctx, "create table if not exists public.ot_tick(id bigserial primary key, at timestamptz not null default now(), src text); grant select on public.ot_tick to anon; alter table public.ot_tick enable row level security; create policy ot_read on public.ot_tick for select to anon using (true);");
      if (seed.status >= 300) {
        push({ id: "OT01d", title: "OT01d: seed table", status: "fail", detail: seed.error });
        return results;
      }

      // ---- d: two git-less preview branches
      const tb = Date.now();
      for (const name of ["ot01-a", "ot01-b"]) {
        const bc = await mgmt(ctx, "POST", `/projects/${pair.ref}/branches`, { branch_name: name, region: REGION, with_data: false }, 180_000);
        const bj = (bc.json ?? {}) as { id?: string; project_ref?: string };
        if (bc.status >= 300 || !bj.project_ref) {
          push({ id: "OT01d", title: "OT01d: preview branches", status: "fail", detail: `create ${name} HTTP ${bc.status}: ${redact(bc.text.slice(0, 200))}` });
          return results;
        }
        branches.push({ id: bj.id ?? "", ref: bj.project_ref, name });
      }
      let healthy = 0;
      for (let i = 0; i < 90 && healthy < branches.length; i++) {
        await sleep(10_000);
        healthy = 0;
        for (const b of branches) {
          // /v1/branches/{ref}, not /v1/projects/{ref}: the latter answers 404 for a branch (run 1, 2026-12-10).
          const g = await mgmt(ctx, "GET", `/branches/${b.ref}`);
          if (((g.json ?? {}) as { status?: string }).status === "ACTIVE_HEALTHY") healthy++;
        }
      }
      for (const b of branches) {
        for (let i = 0; i < 12 && !b.keys; i++) {
          try {
            b.keys = await fetchKeys(forRef(ctx, b.ref));
          } catch {
            await sleep(10_000);
          }
        }
      }
      push({
        id: "OT01d",
        title: "OT01d: two git-less preview branches healthy",
        status: healthy === branches.length && branches.every((b) => b.keys) ? "pass" : "fail",
        detail: `${healthy}/${branches.length} ACTIVE_HEALTHY after ${Math.round((Date.now() - tb) / 1000)} s; keys ${branches.filter((b) => b.keys).length}/${branches.length}`,
      });
      if (healthy !== branches.length) return results;

      // ---- e: provisioned IOPS above the gp3 baseline (3000)
      const disk = await mgmt(ctx, "GET", `/projects/${pair.ref}/config/disk`);
      const attrs = ((disk.json ?? {}) as { attributes?: Record<string, unknown> }).attributes ?? {};
      const raise = await mgmt(ctx, "POST", `/projects/${pair.ref}/config/disk`, { attributes: { ...attrs, size_gb: 10, iops: 4000 } });
      let iopsNow: unknown = attrs.iops;
      for (let i = 0; i < 40 && iopsNow !== 4000; i++) {
        await sleep(15_000);
        const g = await mgmt(ctx, "GET", `/projects/${pair.ref}/config/disk`);
        iopsNow = (((g.json ?? {}) as { attributes?: Record<string, unknown> }).attributes ?? {}).iops;
      }
      push({
        id: "OT01e",
        title: "OT01e: disk IOPS raised to 4000 (disk grown to 10 GB; gp3 allows 500 IOPS per GB, run 2 refused 3600 on the default disk) before the moves",
        status: iopsNow === 4000 ? "pass" : "info",
        detail: `POST HTTP ${raise.status}; iops read back ${iopsNow} (was ${attrs.iops}); ${raise.status >= 300 ? redact(raise.text.slice(0, 200)) : ""}`,
      });

      // ---- f-i: Pro -> Team; k-n: Team -> Pro
      const there = await move(ctx, pair, branches, pro, ["OT01f", "OT01g", "OT01h", "OT01i"], "Team -> Pro", redact);
      results.push(...there.rows);
      if (!there.ok) return results;
      const back = await move(ctx, pair, branches, team, ["OT01k", "OT01l", "OT01m", "OT01n"], "Pro -> Team", redact);
      results.push(...back.rows);
    } catch (e) {
      push({ id: "OT01", title: "OT01: threw", status: "fail", detail: redact(errText(e)) });
    } finally {
      const td: string[] = [];
      for (const b of branches) {
        const d = b.id ? await mgmt(ctx, "DELETE", `/branches/${b.id}`).catch(() => null) : null;
        td.push(`branch ${b.name} DELETE ${d?.status ?? "skipped"}`);
      }
      if (ref) td.push(await closePair(ctx, ref, replicaId, pair?.createdReplica ?? true, false, process.env.PVLAB_RPA_KEEP === "1"));
      ctx.log(`OT01 teardown: ${redact(td.join("; "))}`);
      results.push({ id: "OT01z", title: "OT01z: teardown", status: "info", detail: redact(td.join("; ")) });
    }
    return results;
  },
};
export default mod;
