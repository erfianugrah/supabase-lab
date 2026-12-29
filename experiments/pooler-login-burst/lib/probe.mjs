// Long-lived SELECT 1 probe. One connection per target entry, one sample every
// 100 ms each, open loop (a late sample is sent at once and its `delay` shows how
// late). Appends JSON lines to argv[2]:
//   [t_send_epoch_ms, path_index, conn_index, latency_ms, delay_ms]
//   {"t":..,"p":..,"c":..,"err":".."}            on a failed sample or connect
// Targets arrive as JSON in PLB_TARGETS ([{label, host, port, user}]); the
// password only through PGPASSWORD. Stops on SIGTERM after flushing.
import { createWriteStream } from "node:fs";
import pg from "pg";
import { appNameFor } from "./arms.mjs";

const targets = JSON.parse(process.env.PLB_TARGETS ?? "[]");
const perPath = Number(process.env.PLB_CONNS_PER_PATH ?? 2);
const INTERVAL = 100;
const out = createWriteStream(process.argv[2], { flags: "a" });
let stopping = false;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const scrub = (e) => String(e?.message ?? e).replace(/\s+/g, " ").slice(0, 160);

async function runOne(pi, ci, phaseMs) {
  const t = targets[pi];
  let client = null;
  const connect = async () => {
    client = new pg.Client({ application_name: appNameFor(t.label, "probe"), host: t.host, port: t.port, user: t.user, password: process.env.PGPASSWORD, database: "postgres", ssl: { rejectUnauthorized: false }, connectionTimeoutMillis: 15000, query_timeout: 30000 });
    client.on("error", () => {});
    await client.connect();
  };
  await sleep(phaseMs);
  let next = performance.now();
  while (!stopping) {
    if (!client) {
      try {
        await connect();
        next = performance.now();
      } catch (e) {
        out.write(`${JSON.stringify({ t: Date.now(), p: pi, c: ci, err: `connect: ${scrub(e)}` })}\n`);
        client = null;
        await sleep(1000);
        continue;
      }
    }
    const wait = next - performance.now();
    if (wait > 0) await sleep(wait);
    const t0 = performance.now();
    const ts = Date.now();
    try {
      await client.query("SELECT 1");
      const lat = performance.now() - t0;
      out.write(`[${ts},${pi},${ci},${lat.toFixed(3)},${Math.max(0, t0 - next).toFixed(3)}]\n`);
    } catch (e) {
      out.write(`${JSON.stringify({ t: ts, p: pi, c: ci, err: scrub(e) })}\n`);
      try {
        client.end().catch(() => {});
      } catch {}
      client = null;
    }
    next += INTERVAL;
  }
  try {
    await client?.end();
  } catch {}
}

const jobs = [];
targets.forEach((_, pi) => {
  for (let ci = 0; ci < perPath; ci++) jobs.push(runOne(pi, ci, (pi * perPath + ci) * 25));
});
process.on("SIGTERM", () => {
  stopping = true;
  setTimeout(() => out.end(() => process.exit(0)), 1500).unref();
});
process.on("SIGINT", () => process.emit("SIGTERM"));
console.log("probe ready");
await Promise.all(jobs);
out.end(() => process.exit(0));
