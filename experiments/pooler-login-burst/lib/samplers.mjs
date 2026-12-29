// Background samplers run inside the orchestrator: Metrics API scrape and a
// pg_stat_activity monitor on the comparison path (never the 6543 path).
import { appendFileSync } from "node:fs";
import pg from "pg";
import { parseMetrics } from "./stats.mjs";
import { sleep } from "./project.mjs";

export function startMetricsSampler({ apiHost, serviceKey, file, intervalMs = 3000 }) {
  const scrapes = [];
  let stop = false;
  const auth = Buffer.from(`service_role:${serviceKey}`).toString("base64");
  let firstSaved = false;
  const loop = (async () => {
    while (!stop) {
      const t = Date.now();
      try {
        const res = await fetch(`https://${apiHost}/customer/v1/privileged/metrics`, { headers: { Authorization: `Basic ${auth}` }, signal: AbortSignal.timeout(8000) });
        if (res.ok) {
          const text = await res.text();
          const p = parseMetrics(text);
          scrapes.push({ t, ...p });
          appendFileSync(file, `${JSON.stringify({ t, cpu: p.cpu, pgb: p.pgb })}\n`);
          if (!firstSaved) {
            firstSaved = true;
            // Names of every pgbouncer_* / process cpu family, for the facts file.
            const names = new Set(text.split("\n").filter((l) => /^(pgbouncer_|process_cpu)/.test(l)).map((l) => l.replace(/[{ ].*$/, "")));
            scrapes.familyNames = [...names].sort();
          }
        } else appendFileSync(file, `${JSON.stringify({ t, err: `HTTP ${res.status}` })}\n`);
      } catch (e) {
        appendFileSync(file, `${JSON.stringify({ t, err: String(e?.message ?? e).slice(0, 100) })}\n`);
      }
      await sleep(Math.max(200, intervalMs - (Date.now() - t)));
    }
  })();
  return { scrapes, stop: async () => ((stop = true), await loop) };
}

const Q = `select
  count(*) filter (where usename = 'pgbouncer')::int as auth_backends,
  count(*) filter (where state = 'active')::int as active,
  count(*) filter (where state = 'idle in transaction')::int as idle_in_txn,
  count(*) filter (where state = 'idle')::int as idle,
  count(*)::int as total
from pg_stat_activity
where backend_type = 'client backend' and pid <> pg_backend_pid()`;

export function startActivitySampler({ target, file, intervalMs = 2000 }) {
  const samples = [];
  let stop = false;
  const loop = (async () => {
    let c = null;
    while (!stop) {
      const t = Date.now();
      try {
        if (!c) {
          c = new pg.Client({ application_name: "plb-direct-activity", host: target.host, port: target.port, user: target.user, password: process.env.PGPASSWORD, database: "postgres", ssl: { rejectUnauthorized: false }, connectionTimeoutMillis: 15000, query_timeout: 15000 });
          c.on("error", () => {});
          await c.connect();
        }
        const r = await c.query(Q);
        const row = r.rows[0];
        const s = { t, auth_backends: row.auth_backends, active: row.active, idle_in_txn: row.idle_in_txn, idle: row.idle, total: row.total };
        samples.push(s);
        appendFileSync(file, `${JSON.stringify(s)}\n`);
      } catch (e) {
        samples.push({ t, err: String(e?.message ?? e).slice(0, 100) });
        appendFileSync(file, `${JSON.stringify({ t, err: String(e?.message ?? e).slice(0, 100) })}\n`);
        try {
          c?.end().catch(() => {});
        } catch {}
        c = null;
      }
      await sleep(Math.max(200, intervalMs - (Date.now() - t)));
    }
    try {
      await c?.end();
    } catch {}
  })();
  return { samples, stop: async () => ((stop = true), await loop) };
}
