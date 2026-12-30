"use strict";
// One probe handler, ?op=env|http|pool|mtls|rpc. Guarded by x-probe-token.
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const CA = require("../lib/ca.js");
const req = require("../lib/http.js");
const INSTANCE = randomUUID().slice(0, 8);
const E = process.env;

async function egress() {
  const r = await req("https://checkip.amazonaws.com");
  return r.body ? r.body.trim() : r.error;
}

async function pool(port) {
  const c = new Client({
    host: E.PG_POOLER_HOST, port, user: E.PG_POOLER_USER, password: E.PG_PASS, database: "postgres",
    ssl: { ca: CA, rejectUnauthorized: true }, connectionTimeoutMillis: 8000, query_timeout: 8000,
  });
  c.on("error", () => {});
  const t0 = Date.now();
  try {
    await c.connect();
    const { rows } = await c.query("select current_user as u, (select ssl from pg_stat_ssl where pid = pg_backend_pid()) as server_leg_ssl");
    return { port, ok: true, ms: Date.now() - t0, tls_authorized: c.connection.stream.authorized, tls: c.connection.stream.getProtocol(), row: rows[0] };
  } catch (e) {
    return { port, ok: false, ms: Date.now() - t0, code: e.code, severity: e.severity, message: String(e.message) };
  } finally {
    c.end().catch(() => {});
  }
}

module.exports = async (q, res) => {
  if (!E.PROBE_TOKEN || q.headers["x-probe-token"] !== E.PROBE_TOKEN) return res.status(401).json({ error: "no" });
  const op = q.query.op;
  const base = `https://${E.SB_HOST}`;
  const jwt = q.headers["x-user-jwt"];
  const auth = { apikey: E.SB_PUB, ...(jwt ? { authorization: `Bearer ${jwt}` } : {}) };
  const out = { op, region: E.VERCEL_REGION, instance: INSTANCE, deployment: (E.VERCEL_DEPLOYMENT_ID || "").slice(-6), egress: await egress() };
  if (op === "http") {
    out.data = await req(`${base}/rest/v1/lab_notes?select=owner,body&order=id`, { headers: auth });
    const u = await req(`${base}/auth/v1/user`, { headers: auth });
    out.auth_user = { status: u.status, email: JSON.parse(u.body || "{}").email, ms: u.ms, error: u.error };
    out.storage = await req(`${base}/storage/v1/object/authenticated/lab/hello.txt`, { headers: auth });
  } else if (op === "pool") {
    out.results = [];
    for (const p of [6543, 5432]) out.results.push(await pool(p));
  } else if (op === "mtls") {
    const url = `${base}/rest/v1/lab_notes?select=body&order=id`;
    out.without_cert = await req(url, { headers: auth });
    out.with_cert = await req(url, { headers: auth, cert: E.MTLS_CERT, key: E.MTLS_KEY });
  } else if (op === "rpc") {
    const headers = { ...auth, "content-type": "application/json" };
    if (q.query.spoof) headers[q.query.header || "cf-connecting-ip"] = q.query.spoof;
    const r = await req(`${base}/rest/v1/rpc/echo_headers`, { method: "POST", headers, body: "{}" });
    let h = null;
    try { h = JSON.parse(r.body); } catch {}
    const keep = ["cf-connecting-ip", "x-forwarded-for", "x-real-ip", "cf-ipcountry", "user-agent", "true-client-ip", "sb-forwarded-for"];
    out.status = r.status;
    out.error = r.status === 200 ? undefined : (r.body || r.error || "").slice(0, 300);
    out.seen = h && Object.fromEntries(keep.filter((k) => h?.[k] !== undefined).map((k) => [k, h[k]]));
    const g = await req(`${base}/rest/v1/lab_by_ip?select=body`, { headers });
    out.by_ip = { status: g.status, body: g.body };
    out.caller_ip_at_vercel = q.headers["x-real-ip"];
  } else if (op !== "env") {
    return res.status(400).json({ error: "op" });
  }
  res.status(200).json(out);
};
