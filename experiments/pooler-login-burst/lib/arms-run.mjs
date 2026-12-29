// Live side of the round 2 arms. orchestrate.mjs owns the project, the probes and
// the cleanup; these functions get what they need in `ctx` and never create or
// delete anything. Not unit tested (network); the pure parts live in arms.mjs.
import { writeFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";
import { DED_APP_PREFIX, discoverySql, serverConnCountSql, supavisorSteps, terminateIdleSql } from "./arms.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const scrub = (e) => String(e?.message ?? e).replace(/\s+/g, " ").slice(0, 120);

function newClient(target, password, app, extra = {}) {
  const c = new pg.Client({ application_name: app, host: target.host, port: target.port, user: target.user, password, database: "postgres", ssl: { rejectUnauthorized: false }, connectionTimeoutMillis: 15000, query_timeout: 60000, ...extra });
  c.on("error", () => {});
  return c;
}

/** Open n login-only clients through the pooler, `conc` at a time. Returns the ones that connected. */
export async function openClients(n, target, password, log, conc = 10) {
  const out = [];
  let failed = 0;
  let next = 0;
  await Promise.all(
    Array.from({ length: conc }, async () => {
      while (next < n) {
        next++;
        const c = newClient(target, password, `${DED_APP_PREFIX}client`);
        try {
          await c.connect();
          out.push(c);
        } catch (e) {
          failed++;
          if (failed <= 3) log(`  client login failed: ${scrub(e)}`);
        }
      }
    }),
  );
  return { clients: out, failed };
}

/** Poll pooler server connections on a dedicated direct connection every intervalMs. */
export function startPoolPoller({ target, password, sqlText, file, appendFile, intervalMs = 100 }) {
  const samples = [];
  let stop = false;
  const loop = (async () => {
    let c = null;
    while (!stop) {
      const t = Date.now();
      try {
        if (!c) {
          c = newClient(target, password, "plb-direct-poll");
          await c.connect();
        }
        const r = (await c.query(sqlText)).rows[0];
        const s = { t, total: r.total, active: r.active, named: r.named };
        samples.push(s);
        appendFile(file, `${JSON.stringify(s)}\n`);
      } catch (e) {
        samples.push({ t, err: scrub(e) });
        try {
          c?.end().catch(() => {});
        } catch {}
        c = null;
      }
      await sleep(Math.max(5, intervalMs - (Date.now() - t)));
    }
    try {
      await c?.end();
    } catch {}
  })();
  return { samples, stop: async () => ((stop = true), await loop) };
}

/** Pool growth arm. Returns { raw: per-run {kind,pair,n,recs}, discovery, pool_before }. */
export async function runPoolGrowth(ctx) {
  const { dedicated, comparison, dbPass, n, pairs, burst, filterOpts, log, evDir, appendFile, gapS = 10, warmGapMs = 500 } = ctx;
  const ctl = newClient(comparison, dbPass, "plb-direct-ctl");
  await ctl.connect();
  const q = async (text) => (await ctl.query(text)).rows;
  const poller = startPoolPoller({ target: comparison, password: dbPass, sqlText: serverConnCountSql(filterOpts), file: path.join(evDir, "pool-poll.jsonl"), appendFile });
  const opened = await openClients(n, dedicated, dbPass, log);
  log(`opened ${opened.clients.length} of ${n} login-only clients (${opened.failed} failed)`);
  const out = { raw: [], discovery: {}, pool_before: [], clients_opened: opened.clients.length, clients_failed: opened.failed, poll: poller.samples };
  try {
    if (!opened.clients.length) throw new Error("no client connected");
    out.discovery.after_login = await q(discoverySql());
    for (let pair = 1; pair <= pairs; pair++) {
      for (const kind of ["cold", "warm"]) {
        if (kind === "cold") {
          let killed = 0;
          for (let i = 0; i < 3; i++) {
            killed += (await q(terminateIdleSql(filterOpts)))[0].terminated;
            await sleep(300);
          }
          log(`pair ${pair} cold: terminated ${killed} idle server connections`);
          await sleep(2000);
        } else await sleep(warmGapMs);
        const before = (await q(serverConnCountSql(filterOpts)))[0];
        out.pool_before.push({ kind, pair, ...before });
        log(`pair ${pair} ${kind}: pool before ${before.total} (named ${before.named}, active ${before.active}); burst of ${opened.clients.length}`);
        const recs = await burst(opened.clients);
        const failedN = recs.filter((r) => !r.ok).length;
        log(`  done: ${recs.length - failedN} ok, ${failedN} failed`);
        out.raw.push({ kind, pair, n: opened.clients.length, recs });
        if (pair === 1 && kind === "cold") out.discovery.after_first_burst = await q(discoverySql());
      }
      if (pair < pairs) await sleep(gapS * 1000);
    }
  } finally {
    await sleep(500);
    await poller.stop();
    await Promise.all(opened.clients.map((c) => c.end().catch(() => {})));
    await ctl.end().catch(() => {});
  }
  writeFileSync(path.join(evDir, "pool-growth-raw.json"), JSON.stringify(out.raw, null, 1));
  return out;
}

/** Supavisor arm: interleaved dedicated/shared login steps. Returns the finished steps. */
export async function runSupavisorSteps(ctx) {
  const { rates, durS, restS, dedicated, shared, dbPass, runLoad, log, evDir } = ctx;
  const done = [];
  for (const s of supavisorSteps(rates)) {
    const tgt = s.target === "shared" ? shared : dedicated;
    log(`${s.id} ${s.variant} ${s.rate}/s`);
    const r = await runLoad(s.mode, s.rate, durS, tgt, dbPass, s.target === "shared" ? "plb-shared-load" : "plb-ded-load");
    Object.assign(s, { t_start: r.t_start, t_end: r.t_end, load: r.load });
    writeFileSync(path.join(evDir, `load-${s.id}.json`), JSON.stringify(r.raw, null, 1));
    done.push(s);
    log(`  ok/s ${s.load?.achieved_ok_per_s ?? "-"} errors ${s.load?.errors_total ?? "-"} connect p50 ${s.load?.connect_ms_worst_proc?.p50 ?? "-"} ms`);
    await sleep(restS * 1000);
  }
  return done;
}
