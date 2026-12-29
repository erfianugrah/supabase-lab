// Load generator, one process. Modes:
//   tls      new pg connection with TLS: connect, SCRAM auth, SELECT 1, close
//   plain    the same with ssl disabled (no SSLRequest)
//   tlsonly  TCP connect, SSLRequest, TLS handshake, close (no startup, no auth)
//   reuse    PLB_CONNS persistent connections issuing SELECT 1 at PLB_RATE/s total
// Env: PLB_MODE PLB_RATE PLB_DUR_S PLB_HOST PLB_PORT PLB_USER PGPASSWORD [PLB_CONNS].
// Protocol on stdio: prints "READY" once set up, waits for a line on stdin
// ("GO"), runs for PLB_DUR_S, prints one JSON result line. Never prints a credential.
import net from "node:net";
import tls from "node:tls";
import { monitorEventLoopDelay } from "node:perf_hooks";
import pg from "pg";

const mode = process.env.PLB_MODE;
const rate = Number(process.env.PLB_RATE);
const durS = Number(process.env.PLB_DUR_S);
const host = process.env.PLB_HOST;
const port = Number(process.env.PLB_PORT);
const user = process.env.PLB_USER;
const MAX_INFLIGHT = 1500;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const scrub = (e) => String(e?.message ?? e).replace(/\s+/g, " ").replace(/db\.[a-z0-9]+\.supabase\.co/g, "db.<ref>.supabase.co").slice(0, 120);

const connectMs = [];
const totalMs = [];
const errors = {};
let attempts = 0;
let ok = 0;
let skipped = 0;
let inflight = 0;
let inflightMax = 0;

const pgOpts = (ssl) => ({ application_name: process.env.PLB_APP || undefined, host, port, user, password: process.env.PGPASSWORD, database: "postgres", ssl: ssl ? { rejectUnauthorized: false } : false, connectionTimeoutMillis: 10000, query_timeout: 15000 });

async function oneLogin(ssl) {
  attempts++;
  inflight++;
  inflightMax = Math.max(inflightMax, inflight);
  const t0 = performance.now();
  const c = new pg.Client(pgOpts(ssl));
  c.on("error", () => {});
  try {
    await c.connect();
    const tc = performance.now() - t0;
    await c.query("SELECT 1");
    connectMs.push(tc);
    totalMs.push(performance.now() - t0);
    ok++;
    await c.end();
  } catch (e) {
    const k = scrub(e);
    errors[k] = (errors[k] ?? 0) + 1;
    c.end().catch(() => {});
  } finally {
    inflight--;
  }
}

function oneTlsOnly() {
  attempts++;
  inflight++;
  inflightMax = Math.max(inflightMax, inflight);
  const t0 = performance.now();
  return new Promise((resolve) => {
    let done = false;
    const fin = (err) => {
      if (done) return;
      done = true;
      inflight--;
      if (err) {
        const k = scrub(err);
        errors[k] = (errors[k] ?? 0) + 1;
      } else {
        connectMs.push(performance.now() - t0);
        totalMs.push(performance.now() - t0);
        ok++;
      }
      resolve();
    };
    const sock = net.connect({ host, port });
    sock.setTimeout(10000, () => {
      sock.destroy();
      fin(new Error("timeout"));
    });
    sock.on("error", (e) => fin(e));
    sock.once("connect", () => sock.write(Buffer.from([0, 0, 0, 8, 4, 210, 22, 47])));
    sock.once("data", (d) => {
      if (d[0] !== 0x53) {
        sock.destroy();
        return fin(new Error(`SSLRequest answered ${String.fromCharCode(d[0])}`));
      }
      const t = tls.connect({ socket: sock, rejectUnauthorized: false });
      t.on("error", (e) => fin(e));
      t.once("secureConnect", () => {
        t.destroy();
        fin();
      });
    });
  });
}

const hist = monitorEventLoopDelay({ resolution: 5 });
const cpu0 = { v: process.cpuUsage(), w: 0 };
const result = (startedAt, endedAt) => {
  const cpu = process.cpuUsage(cpu0.v);
  const wallS = (endedAt - startedAt) / 1000;
  return {
    mode,
    target_rate: rate,
    dur_s: durS,
    started_at: startedAt,
    ended_at: endedAt,
    attempts,
    ok,
    errors,
    skipped_inflight_cap: skipped,
    inflight_max: inflightMax,
    achieved_ok_per_s: Math.round((ok / wallS) * 10) / 10,
    achieved_attempts_per_s: Math.round((attempts / wallS) * 10) / 10,
    connect_ms: { p50: pctl(connectMs, 50), p95: pctl(connectMs, 95), p99: pctl(connectMs, 99), max: connectMs.length ? Math.max(...connectMs) : -1 },
    cpu_pct_of_one_core: Math.round(((cpu.user + cpu.system) / 1000 / (wallS * 1000)) * 1000) / 10,
    event_loop_lag_ms: { p99: Math.round(hist.percentile(99) / 1e4) / 100, max: Math.round(hist.max / 1e4) / 100 },
  };
};
function pctl(xs, p) {
  if (!xs.length) return -1;
  const s = [...xs].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))] * 100) / 100;
}

// Setup (reuse opens its persistent connections before the clock starts).
const held = [];
if (mode === "reuse") {
  const n = Number(process.env.PLB_CONNS ?? 20);
  for (let i = 0; i < n; i++) {
    const c = new pg.Client(pgOpts(true));
    c.on("error", () => {});
    await c.connect();
    held.push(c);
  }
}
console.log("READY");
await new Promise((res) => process.stdin.once("data", res));

hist.enable();
cpu0.v = process.cpuUsage();
const startedAt = Date.now();
const endAt = performance.now() + durS * 1000;
const t0 = performance.now();

if (mode === "reuse") {
  const perConnMs = (held.length / rate) * 1000;
  await Promise.all(
    held.map(async (c, i) => {
      let next = performance.now() + (perConnMs * i) / held.length;
      while (next < endAt) {
        const w = next - performance.now();
        if (w > 0) await sleep(w);
        attempts++;
        const q0 = performance.now();
        try {
          await c.query("SELECT 1");
          totalMs.push(performance.now() - q0);
          connectMs.push(performance.now() - q0);
          ok++;
        } catch (e) {
          const k = scrub(e);
          errors[k] = (errors[k] ?? 0) + 1;
        }
        next += perConnMs;
      }
    }),
  );
  await Promise.all(held.map((c) => c.end().catch(() => {})));
} else {
  const fire = mode === "tlsonly" ? oneTlsOnly : () => oneLogin(mode === "tls");
  const pending = new Set();
  let issued = 0;
  while (performance.now() < endAt) {
    const due = Math.floor(((performance.now() - t0) * rate) / 1000) - issued;
    for (let i = 0; i < due; i++) {
      issued++;
      if (inflight >= MAX_INFLIGHT) {
        skipped++;
        continue;
      }
      const p = fire().finally(() => pending.delete(p));
      pending.add(p);
    }
    await sleep(5);
  }
  // Allow stragglers up to 15 s; the window above is the offered-load window.
  await Promise.race([Promise.all(pending), sleep(15000)]);
}
hist.disable();
console.log(JSON.stringify(result(startedAt, startedAt + durS * 1000)));
process.exit(0);
