// Entry point (run.sh calls it). Creates one throwaway project, runs the steps,
// deletes the project in finally and writes out/<stamp>/summary.{md,json}.
// Raw artifacts (probe samples, scrapes, per-process load results; they carry
// the project ref) go to the gitignored evidence/<stamp>/.
import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import dns from "node:dns/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { api, createProject, deleteAndVerify, imageVersion, pgbouncerFromSource, PREFIX, sleep, sweep, teamOrg, waitHealthy } from "./project.mjs";
import { markdown, mergeLoad, parseProbe, stepRow } from "./report.mjs";
import { effectiveN, markdownPoolGrowth, markdownSupavisor, parseRates, pickPoolerConfig, pickShared, poolGrowthPlan, redactShapes, runBurst, serverConnFilter, summariseRun, supavisorSteps } from "./arms.mjs";
import { runPoolGrowth, runSupavisorSteps } from "./arms-run.mjs";
import { startActivitySampler, startMetricsSampler } from "./samplers.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const smoke = process.argv.includes("--smoke");
if (process.argv.includes("--rebuild")) {
  const { rebuild } = await import("./rebuild.mjs");
  console.log("rebuild:", JSON.stringify(rebuild(path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), process.argv[process.argv.indexOf("--rebuild") + 1])));
  process.exit(0);
}
if (process.argv.includes("--sweep")) {
  console.log("sweep:", JSON.stringify(await sweep()));
  process.exit(0);
}
// Round 2 arms: --arm pool-growth | --arm supavisor (anything else keeps the original steps).
const ARM = process.argv.includes("--arm") ? process.argv[process.argv.indexOf("--arm") + 1] : null;
if (ARM && !["pool-growth", "supavisor"].includes(ARM)) throw new Error(`unknown --arm ${ARM} (pool-growth | supavisor)`);
const ARM_PREFIX = ARM === "pool-growth" ? "pga-" : ARM === "supavisor" ? "svp-" : "";
const dirPrefix = `${smoke ? "smoke-" : ""}${ARM_PREFIX}`;

const CFG = smoke
  ? { durS: 10, restS: 3, warmS: 5, reps: 1, rates: [50], tlsonlyRates: [50] }
  : { durS: 60, restS: 30, warmS: 20, reps: 2, rates: [50, 100, 200, 400, 800], tlsonlyRates: [200, 400, 800] };
// Full runs use 4XL; smoke stays on Small to keep it cheap. PLB_SIZE overrides.
const SIZE = process.env.PLB_SIZE ?? (smoke ? "small" : "4xlarge");
const BURST_SQL = process.env.PGA_SQL ?? "SELECT pg_sleep(0.2)";
const BURST_SLEEP_MS = Number(process.env.PGA_SLEEP_MS ?? 200);
const FILTER_OPTS = { local: process.env.PGA_SRV_ADDR === "local" };
const ARMCFG = {
  pga_n: Number(process.env.PGA_N ?? (smoke ? 30 : 260)),
  pga_pairs: Number(process.env.PGA_PAIRS ?? (smoke ? 1 : 3)),
  svp_rates: parseRates(process.env.SVP_RATES, smoke ? [50] : [100, 150, 180]),
  svp_dur_s: Number(process.env.SVP_DUR_S ?? (smoke ? 10 : 60)),
};
if (process.argv.includes("--dry-run")) {
  // No network, no files, no token: print the plan and stop.
  const plan = ARM === "pool-growth" ? { n: ARMCFG.pga_n, pairs: ARMCFG.pga_pairs, burst_sql: BURST_SQL, runs: poolGrowthPlan(ARMCFG.pga_pairs), filter_sql: serverConnFilter(FILTER_OPTS).replace(/\s+/g, " ") } : ARM === "supavisor" ? { rates: ARMCFG.svp_rates, dur_s: ARMCFG.svp_dur_s, rest_s: CFG.restS, steps: supavisorSteps(ARMCFG.svp_rates) } : { note: "original steps; pass --arm pool-growth or --arm supavisor", config: CFG };
  console.log(JSON.stringify({ dry_run: true, arm: ARM, smoke, size: SIZE, out_dir: `out/${dirPrefix}<stamp>`, ...plan }, null, 1));
  process.exit(0);
}
if (!process.env.SUPABASE_ACCESS_TOKEN) throw new Error("SUPABASE_ACCESS_TOKEN not set (run.sh injects it with sx)");
const stamp = process.env.PLB_STAMP ?? new Date().toISOString().replace(/[-:]/g, "").slice(0, 15).replace("T", "-");
const evDir = path.join(root, "evidence", `${dirPrefix}${stamp}`);
const outDir = path.join(root, "out", `${dirPrefix}${stamp}`);
mkdirSync(evDir, { recursive: true });
mkdirSync(outDir, { recursive: true });
const log = (m) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${m}`);

const w0 = Date.now();
const m0 = performance.now();
const secrets = [];
let ref = "";
let cleaned = null;
const scrubText = (s) => secrets.filter(Boolean).reduce((a, x) => a.split(x).join("<redacted>"), s);

async function cleanup() {
  if (cleaned) return cleaned;
  cleaned = await deleteAndVerify(ref).catch((e) => ({ deleted: false, verified_absent: false, note: String(e?.message ?? e) }));
  log(`cleanup: ${JSON.stringify(cleaned)}`);
  return cleaned;
}
// SIGHUP too: full run 1 was killed with its session and never cleaned up.
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(sig, async () => {
    log(`${sig}: cleaning up`);
    await cleanup();
    process.exit(130);
  });
}

const children = new Set();
function startProc(env, script, args = []) {
  const c = spawn("node", [path.join(here, script), ...args], { env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "inherit"] });
  children.add(c);
  c.on("exit", () => children.delete(c));
  return c;
}

async function runLoad(mode, rate, durS, tgt, password, app = "") {
  const n = Math.max(1, Math.ceil(rate / 100));
  const procs = [];
  for (let i = 0; i < n; i++) {
    const c = startProc({ PLB_MODE: mode, PLB_RATE: String(rate / n), PLB_DUR_S: String(durS), PLB_HOST: tgt.host, PLB_PORT: String(tgt.port), PLB_USER: tgt.user, PGPASSWORD: password, PLB_APP: app, PLB_CONNS: String(Math.ceil(40 / n)) }, "load.mjs");
    let buf = "";
    const p = { c, ready: null, done: null };
    p.ready = new Promise((res, rej) => {
      c.stdout.on("data", (d) => {
        buf += d;
        let i2;
        while ((i2 = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, i2);
          buf = buf.slice(i2 + 1);
          if (line === "READY") res();
          else if (line.startsWith("{")) p.resolveDone(JSON.parse(line));
        }
      });
      c.on("exit", (code) => (code === 0 ? null : rej(new Error(`load proc exit ${code}`))));
    });
    p.done = new Promise((res) => (p.resolveDone = res));
    procs.push(p);
  }
  await Promise.all(procs.map((p) => p.ready));
  const t_start = Date.now();
  for (const p of procs) p.c.stdin.write("GO\n");
  const results = await Promise.race([Promise.all(procs.map((p) => p.done)), sleep((durS + 60) * 1000).then(() => Promise.reject(new Error("load proc did not finish")))]);
  const t_end = t_start + durS * 1000;
  return { t_start, t_end, load: mergeLoad(results), raw: results };
}

async function pgOk(host, port, user, password, ssl, app = "plb-direct-ready") {
  const c = new pg.Client({ application_name: app, host, port, user, password, database: "postgres", ssl: ssl ? { rejectUnauthorized: false } : false, connectionTimeoutMillis: 10000 });
  c.on("error", () => {});
  try {
    await c.connect();
    await c.query("SELECT 1");
    await c.end();
    return { ok: true, detail: "" };
  } catch (e) {
    c.end().catch(() => {});
    return { ok: false, detail: String(e?.message ?? e).replace(/\s+/g, " ").slice(0, 160) };
  }
}

function buildSteps(plainOk) {
  const steps = [];
  // PLB_ARMS=controls: one pass of the control arms (repeat of full run 1's
  // plaintext and tlsonly arms) with a tls 200 anchor in the same run.
  if (process.env.PLB_ARMS === "controls") {
    steps.push({ variant: "baseline", mode: "none", rate: 0, rep: 1 }, { variant: "tls", mode: "tls", rate: 200, rep: 1 });
    if (plainOk) for (const r of [200, 400, 800]) steps.push({ variant: "plaintext", mode: "plain", rate: r, rep: 1 });
    for (const r of [200, 400, 800]) steps.push({ variant: "tlsonly", mode: "tlsonly", rate: r, rep: 1 });
    steps.push({ variant: "tls", mode: "tls", rate: 200, rep: 2 }, { variant: "reuse", mode: "reuse", rate: 200, rep: 1 });
    return steps.map((s, i) => ({ ...s, id: `S${String(i + 1).padStart(2, "0")}` }));
  }
  for (let rep = 1; rep <= CFG.reps; rep++) {
    steps.push({ variant: "baseline", mode: "none", rate: 0, rep });
    for (const r of CFG.rates) steps.push({ variant: "tls", mode: "tls", rate: r, rep });
    if (plainOk) for (const r of CFG.rates) steps.push({ variant: "plaintext", mode: "plain", rate: r, rep });
    for (const r of CFG.rates) steps.push({ variant: "reuse", mode: "reuse", rate: r, rep });
    for (const r of CFG.tlsonlyRates) steps.push({ variant: "tlsonly", mode: "tlsonly", rate: r, rep });
  }
  return steps.map((s, i) => ({ ...s, id: `S${String(i + 1).padStart(2, "0")}` }));
}

async function main() {
  const dbPass = `${crypto.randomUUID()}Aa1!`;
  secrets.push(dbPass);
  process.env.PGPASSWORD = dbPass;
  const org = await teamOrg();
  const name = `${PREFIX}${Date.now().toString(36)}`;
  log(`creating ${SIZE} project in the team-plan org, ap-southeast-1 (${smoke ? "smoke" : "full"})`);
  const t0 = Date.now();
  ref = await createProject(org, name, dbPass, SIZE);
  secrets.push(ref);
  writeFileSync(path.join(evDir, "ref.txt"), `${ref}\n`);
  await waitHealthy(ref);
  log(`healthy after ${Math.round((Date.now() - t0) / 1000)} s`);

  const keys = await api("GET", `/projects/${ref}/api-keys?reveal=true`);
  const kl = Array.isArray(keys.json) ? keys.json : [];
  const serviceKey = kl.find((k) => k.name === "service_role")?.api_key ?? kl.find((k) => k.type === "secret")?.api_key ?? "";
  secrets.push(serviceKey);
  if (!serviceKey) throw new Error("no service key for the metrics endpoint");

  const image = await imageVersion(ref);
  const pgbouncer = await pgbouncerFromSource(image.app_version);
  log(`image ${image.app_version}; pgbouncer bundled ${pgbouncer.pgbouncer_release} (${pgbouncer.commit_sha ?? "unresolved"})`);
  const pc = (await api("GET", `/projects/${ref}/config/database/pgbouncer`)).json ?? {};
  const pooler_config = { pool_mode: pc.pool_mode, default_pool_size: pc.default_pool_size, max_client_conn: pc.max_client_conn, pgbouncer_enabled: pc.pgbouncer_enabled };
  const pr = await api("GET", `/projects/${ref}/config/database/pooler`);
  const sharedEntry = (Array.isArray(pr.json) ? pr.json : []).find((e) => e.database_type === "PRIMARY");

  const dbHost = `db.${ref}.supabase.co`;
  // macOS getaddrinfo (dns.lookup, used by pg and net.connect) returns ENOTFOUND
  // for the AAAA-only db host while dns.resolve6 works (AGENTS.md, vantage
  // notes), so resolve once and hand every client the literal address.
  let dbAddr = null;
  for (let i = 0; i < 60 && !dbAddr; i++) {
    const a6 = await dns.resolve6(dbHost).catch(() => []);
    const a4 = a6.length ? [] : await dns.resolve4(dbHost).catch(() => []);
    dbAddr = a6[0] ?? a4[0] ?? null;
    if (!dbAddr) await sleep(5000);
  }
  if (!dbAddr) throw new Error("db host never resolved (no AAAA or A in 5 min)");
  secrets.push(dbAddr);
  log(`db host resolves to ${dbAddr.includes(":") ? "an IPv6" : "an IPv4"} address`);
  const dedicated = { label: "dedicated_pgbouncer_6543", host: dbAddr, port: 6543, user: "postgres" };
  // Wait for the dedicated pooler to answer.
  let dd = { ok: false, detail: "" };
  for (let i = 0; i < 30 && !dd.ok; i++) {
    dd = await pgOk(dedicated.host, 6543, "postgres", dbPass, true, "plb-ded-ready");
    if (!dd.ok) await sleep(10000);
  }
  if (!dd.ok) throw new Error(`dedicated pooler never answered: ${scrubText(dd.detail)}`);
  const v6 = await dns.resolve6(dbHost).catch(() => []);
  const v4 = await dns.resolve4(dbHost).catch(() => []);
  let comparison = { label: "direct_5432", host: dbAddr, port: 5432, user: "postgres" };
  let comparison_reason = `direct host resolves AAAA ${v6.length}, A ${v4.length}`;
  const dOk = await pgOk(comparison.host, 5432, comparison.user, dbPass, true);
  if (!dOk.ok) {
    if (!sharedEntry) throw new Error("direct 5432 unreachable and no shared pooler entry");
    comparison = { label: "shared_pooler_session_5432", host: sharedEntry.db_host, port: 5432, user: `postgres.${ref}` };
    comparison_reason += `; direct 5432 failed (${scrubText(dOk.detail)}) so shared pooler session mode is used`;
  } else comparison_reason += "; direct 5432 reachable from this vantage";
  log(`comparison path: ${comparison.label}`);

  const plain = await pgOk(dedicated.host, 6543, "postgres", dbPass, false, "plb-ded-ready");
  log(`plaintext on 6543: ${plain.ok ? "accepted" : `refused (${scrubText(plain.detail)})`}`);

  const metrics = startMetricsSampler({ apiHost: `${ref}.supabase.co`, serviceKey, file: path.join(evDir, "metrics.jsonl") });
  const activity = startActivitySampler({ target: comparison, file: path.join(evDir, "activity.jsonl") });
  const probeFile = path.join(evDir, "probe.jsonl");
  let shared = null;
  if (ARM === "supavisor") {
    shared = pickShared(pr.json, ref, process.env);
    if (!shared) throw new Error("no shared pooler entry from GET /config/database/pooler");
    secrets.push(shared.host);
    let sd = { ok: false, detail: "" };
    for (let i = 0; i < 30 && !sd.ok; i++) {
      sd = await pgOk(shared.host, shared.port, shared.user, dbPass, true, "plb-shared-ready");
      if (!sd.ok) await sleep(10000);
    }
    if (!sd.ok) throw new Error(`shared pooler never answered: ${scrubText(sd.detail)}`);
    log(`shared pooler answers on port ${shared.port} (entry pool_mode ${shared.pool_mode_reported})`);
  }
  const probe = startProc({ PLB_TARGETS: JSON.stringify(shared ? [dedicated, comparison, shared] : [dedicated, comparison]), PLB_CONNS_PER_PATH: "2", PGPASSWORD: dbPass }, "probe.mjs", [probeFile]);
  await sleep(CFG.warmS * 1000);

  const steps = ARM ? [] : buildSteps(plain.ok);
  const done = [];
  let armOut = null;
  let armNote = null;
  if (ARM === "pool-growth") {
    const en = effectiveN(ARMCFG.pga_n, pc.default_pool_size);
    armNote = { ...en, requested: ARMCFG.pga_n };
    log(`pool-growth: ${en.note}`);
    if (comparison.label !== "direct_5432") throw new Error("pool-growth needs the direct 5432 path to read pg_stat_activity; it is unreachable from this vantage");
    armOut = await runPoolGrowth({ dedicated, comparison, dbPass, n: en.n, pairs: ARMCFG.pga_pairs, filterOpts: FILTER_OPTS, log, evDir, appendFile: appendFileSync, burst: (clients) => runBurst(clients, { sql: BURST_SQL, sleepMs: BURST_SLEEP_MS }) });
  } else if (ARM === "supavisor") {
    done.push(...(await runSupavisorSteps({ rates: ARMCFG.svp_rates, durS: ARMCFG.svp_dur_s, restS: CFG.restS, dedicated, shared, dbPass, runLoad, log, evDir })));
  }
  for (const s of steps) {
    log(`${s.id} ${s.variant} ${s.rate}/s rep ${s.rep}`);
    if (s.mode === "none") {
      s.t_start = Date.now();
      await sleep(CFG.durS * 1000);
      s.t_end = Date.now();
      s.load = null;
    } else {
      const r = await runLoad(s.mode, s.rate, CFG.durS, dedicated, dbPass);
      Object.assign(s, { t_start: r.t_start, t_end: r.t_end, load: r.load });
      writeFileSync(path.join(evDir, `load-${s.id}.json`), JSON.stringify(r.raw, null, 1));
    }
    done.push(s);
    log(`  ok/s ${s.load?.achieved_ok_per_s ?? "-"} errors ${s.load?.errors_total ?? "-"} loadgen cpu ${s.load?.loadgen_cpu_pct_sum ?? "-"}%`);
    await sleep(CFG.restS * 1000);
  }
  await sleep(2000);
  probe.kill("SIGTERM");
  await sleep(2500);
  await metrics.stop();
  await activity.stop();

  const parsed = parseProbe(readFileSync(probeFile, "utf8"));
  const rows = done.map((s) => ({ ...stepRow(s, parsed, metrics.scrapes, activity.samples, CFG.restS * 1000), ...(s.target ? { target: s.target } : {}) }));
  const facts = {
    mode: smoke ? "smoke" : "full",
    stamp,
    plan: "team (lab org)",
    region: "ap-southeast-1",
    size: SIZE,
    vantage: `${os.platform()} ${os.arch()}, ${os.cpus().length} cores, node ${process.version}; comparison via ${comparison.label}`,
    config: CFG,
    healthy_s: Math.round((Date.now() - t0) / 1000),
    image,
    pgbouncer,
    pooler_config,
    comparison_path: comparison.label,
    comparison_reason,
    plaintext: { accepted: plain.ok, detail: plain.ok ? "" : scrubText(plain.detail) },
    pgbouncer_families: metrics.scrapes.familyNames ?? [],
    probe_error_lines: parsed.errors.length,
    probe_samples: parsed.samples.length,
    activity_samples: activity.samples.length,
    metrics_scrapes: metrics.scrapes.length,
    host_drift_ms: Math.round(Date.now() - w0 - (performance.now() - m0)),
    cleanup: null,
  };
  if (ARM) {
    facts.arm = ARM;
    facts.pooler_config = pickPoolerConfig(pc);
    facts.mode = `${smoke ? "smoke " : ""}${ARM}`;
  }
  if (ARM === "pool-growth") {
    const runs = armOut.raw.map((r) => summariseRun({ kind: r.kind, pair: r.pair, n: r.n, recs: r.recs, poll: armOut.poll, probe: parsed.samples, probePaths: { dedicated: 0, direct: 1 }, sleepMs: BURST_SLEEP_MS }));
    Object.assign(facts, {
      n: armNote.n, n_requested: armNote.requested, n_note: armNote.note, pairs: ARMCFG.pga_pairs, sql: BURST_SQL,
      filter_sql: serverConnFilter(FILTER_OPTS), clients_opened: armOut.clients_opened, clients_failed: armOut.clients_failed,
      max_client_conn_ok: pc.max_client_conn == null ? "unknown" : pc.max_client_conn >= armNote.n + 8,
      pool_before: armOut.pool_before, discovery_pg_stat_activity: armOut.discovery,
    });
    return { facts, rows: runs };
  }
  if (ARM === "supavisor") {
    Object.assign(facts, { shared_pool_mode: shared.pool_mode_reported, shared_port: shared.port, rates: ARMCFG.svp_rates, dur_s: ARMCFG.svp_dur_s });
  }
  return { facts, rows };
}

let res = null;
let failure = null;
try {
  res = await main();
} catch (e) {
  failure = scrubText(String(e?.stack ?? e));
  log(`FAILED: ${failure.split("\n")[0]}`);
} finally {
  for (const c of children) c.kill("SIGTERM");
  const cl = await cleanup();
  if (res) res.facts.cleanup = cl;
  const body = res ? { facts: res.facts, [ARM === "pool-growth" ? "runs" : "steps"]: res.rows } : { failure, cleanup: cl };
  // The arms also pass every output through the shape redactor (addresses, supabase hostnames, ref-shaped tokens).
  const scrubOut = (t) => (ARM ? redactShapes(scrubText(t), secrets) : scrubText(t));
  const render = ARM === "pool-growth" ? markdownPoolGrowth : ARM === "supavisor" ? markdownSupavisor : markdown;
  writeFileSync(path.join(outDir, "summary.json"), scrubOut(JSON.stringify(body, null, 1)));
  if (res) writeFileSync(path.join(outDir, "summary.md"), scrubOut(render(res.facts, res.rows)));
  log(`summary: ${path.relative(root, outDir)}/summary.${res ? "md" : "json"}; project ${cl.verified_absent ? "verified absent" : "NOT verified absent"}`);
  process.exit(failure || !cl.verified_absent ? 1 : 0);
}
