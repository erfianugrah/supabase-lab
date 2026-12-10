"use strict";
/**
 * One handler, several probes, selected by ?op=. Every op answers JSON and is
 * guarded by the x-vnp-token header (a throwaway value set as a Vercel env var)
 * so the deployment is not an open probe. Timings use performance.now() inside
 * the function: they are function-to-Supabase times, not client-to-function.
 */
const dns = require("node:dns").promises;
const net = require("node:net");
const os = require("node:os");
const https = require("node:https");
const { performance } = require("node:perf_hooks");
const { Client } = require("pg");
const CA = require("./ca.js");

const REF_HOST = process.env.SB_HOST; // <ref>.supabase.co
const POOLER_HOST = process.env.PG_POOLER_HOST;
const POOLER_USER = process.env.PG_POOLER_USER;
const DB_HOST = process.env.PG_DB_HOST;
const PG_PASS = process.env.PG_PASS;
const ANON = process.env.SB_ANON;

const r1 = (x) => Math.round(x * 100) / 100;
function pct(sorted, p) {
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
}
function stats(a) {
  if (!a.length) return { n: 0 };
  const s = [...a].sort((x, y) => x - y);
  const mean = a.reduce((x, y) => x + y, 0) / a.length;
  return { n: s.length, min: r1(s[0]), p50: r1(pct(s, 50)), p95: r1(pct(s, 95)), p99: r1(pct(s, 99)), max: r1(s[s.length - 1]), mean: r1(mean) };
}
const errOf = (e) => ({ code: e && e.code, message: String((e && e.message) || e).slice(0, 200) });

/** GET a URL, resolve with {status, body, remote}; used for IP echo services. */
function get(url, ms = 8000) {
  return new Promise((resolve) => {
    const t0 = performance.now();
    const req = https.get(url, { timeout: ms, headers: { "user-agent": "vnp-echo" } }, (res) => {
      let b = "";
      res.on("data", (d) => (b += d));
      const remote = res.socket && res.socket.remoteAddress;
      res.on("end", () => resolve({ status: res.statusCode, body: b.slice(0, 600), remote, ms: r1(performance.now() - t0) }));
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", (e) => resolve({ error: errOf(e), ms: r1(performance.now() - t0) }));
  });
}

function tcp(host, port, ms = 6000) {
  return new Promise((resolve) => {
    const t0 = performance.now();
    const s = net.connect({ host, port, timeout: ms });
    s.once("connect", () => {
      const out = { ok: true, ms: r1(performance.now() - t0), remote: s.remoteAddress, family: s.remoteFamily, local: s.localAddress };
      s.destroy();
      resolve(out);
    });
    s.once("timeout", () => {
      s.destroy();
      resolve({ ok: false, error: { code: "ETIMEDOUT(local)", message: "no connect in " + ms + " ms" }, ms: r1(performance.now() - t0) });
    });
    s.once("error", (e) => resolve({ ok: false, error: errOf(e), ms: r1(performance.now() - t0) }));
  });
}

async function resolveAll(host) {
  const out = {};
  for (const [k, f] of [["A", dns.resolve4], ["AAAA", dns.resolve6], ["CNAME", dns.resolveCname]]) {
    try {
      out[k] = await f.call(dns, host);
    } catch (e) {
      out[k] = { error: errOf(e).code };
    }
  }
  return out;
}

async function opEnv() {
  const ifaces = {};
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    ifaces[name] = (list || []).map((i) => ({ address: i.address, family: i.family, internal: i.internal }));
  }
  const [aws4, cf4, cf6, ipify6, ipify4, refTrace] = await Promise.all([
    get("https://checkip.amazonaws.com"),
    get("https://www.cloudflare.com/cdn-cgi/trace"),
    get("https://[2606:4700:4700::1111]/cdn-cgi/trace"),
    get("https://api6.ipify.org"),
    get("https://api.ipify.org"),
    get("https://" + REF_HOST + "/cdn-cgi/trace"),
  ]);
  const [rRef, rPool, rDb] = await Promise.all([resolveAll(REF_HOST), resolveAll(POOLER_HOST), resolveAll(DB_HOST)]);
  const v6cf = await tcp("2606:4700:4700::1111", 443);
  const v6db = Array.isArray(rDb.AAAA) ? await tcp(rDb.AAAA[0], 5432) : { skipped: "no AAAA" };
  const v6dbHost = await tcp(DB_HOST, 5432);
  return {
    runtime: { node: process.version, vercelRegion: process.env.VERCEL_REGION, awsRegion: process.env.AWS_REGION, vercelEnv: process.env.VERCEL_ENV, nodeEnv: process.env.NODE_ENV },
    interfaces: ifaces,
    echo: { checkip_amazonaws: aws4, cloudflare_trace_v4_host: cf4, cloudflare_trace_v6_literal: cf6, ipify_v6_only: ipify6, ipify_v4: ipify4, project_host_cdn_cgi_trace: refTrace },
    dns: { project_host: rRef, pooler_host: rPool, db_host: rDb },
    ipv6: { tcp_cloudflare_v6_443: v6cf, tcp_db_aaaa_5432: v6db, tcp_db_hostname_5432: v6dbHost },
  };
}

/** Data API over HTTPS. mode=warm: one keep-alive agent. mode=cold: a new connection per request, phases split by socket events. */
async function opRest(marker, n, mode) {
  const agent = new https.Agent({ keepAlive: mode === "warm", maxSockets: 1 });
  const total = [], dnsMs = [], tcpMs = [], tlsMs = [], ttfb = [], ttlb = [];
  const remotes = {};
  const statuses = {};
  const path = "/rest/v1/vnp_probe?select=id,v&id=eq.1";
  for (let i = 0; i < n + (mode === "warm" ? 1 : 0); i++) {
    const t0 = performance.now();
    const rec = await new Promise((resolve) => {
      const ev = {};
      const req = https.request(
        { host: REF_HOST, path, method: "GET", agent, headers: { apikey: ANON, authorization: "Bearer " + ANON, "user-agent": "vnp/" + marker + "/rest-" + mode, ...(mode === "cold" ? { connection: "keep-alive" } : {}) } },
        (res) => {
          ev.firstByte = performance.now();
          const remote = res.socket && res.socket.remoteAddress;
          res.on("data", () => {});
          res.on("end", () => resolve({ ev, status: res.statusCode, remote, end: performance.now() }));
        },
      );
      req.on("socket", (s) => {
        if (!s.connecting) return; // reused
        s.once("lookup", () => (ev.lookup = performance.now()));
        s.once("connect", () => (ev.connect = performance.now()));
        s.once("secureConnect", () => (ev.secure = performance.now()));
      });
      req.on("error", (e) => resolve({ error: errOf(e) }));
      req.end();
    });
    if (rec.error) {
      statuses["err:" + rec.error.code] = (statuses["err:" + rec.error.code] || 0) + 1;
      continue;
    }
    if (mode === "warm" && i === 0) continue; // discard connection-establishing first request
    statuses[rec.status] = (statuses[rec.status] || 0) + 1;
    remotes[rec.remote] = (remotes[rec.remote] || 0) + 1;
    total.push(rec.end - t0);
    ttfb.push(rec.ev.firstByte - (rec.ev.secure || rec.ev.connect || t0));
    if (mode !== "warm") {
      dnsMs.push(rec.ev.lookup - t0);
      tcpMs.push(rec.ev.connect - rec.ev.lookup);
      tlsMs.push(rec.ev.secure - rec.ev.connect);
    }
  }
  agent.destroy();
  return { mode, statuses, remote_addresses: remotes, total_ms: stats(total), request_to_first_byte_ms: stats(ttfb), ...(mode !== "warm" ? { dns_ms: stats(dnsMs), tcp_ms: stats(tcpMs), tls_ms: stats(tlsMs) } : {}), samples_total_ms: total.map(r1) };
}

function mkClient(host, port, user, marker, sink, ssl = { ca: CA, rejectUnauthorized: true }) {
  return new Client({
    host,
    port,
    user,
    password: PG_PASS,
    database: "postgres",
    application_name: "vnp-" + marker,
    ssl,
    connectionTimeoutMillis: 10000,
    query_timeout: 10000,
    stream: () => {
      const s = new net.Socket();
      s.once("lookup", () => sink && (sink.lookup = performance.now()));
      s.once("connect", () => {
        if (sink) {
          sink.tcp = performance.now();
          sink.remote = s.remoteAddress;
          sink.local = s.localAddress;
        }
      });
      return s;
    },
  });
}

/** Postgres through the shared pooler (port 6543 transaction, 5432 session). fresh: connect per iteration, then two queries; warm: one connection, n queries. */
async function opPool(marker, n, port, mode, host = POOLER_HOST, user = POOLER_USER) {
  const out = { port, mode, host_kind: host === DB_HOST ? "db-host" : "shared-pooler" };
  const remotes = {};
  if (mode === "fresh") {
    const conn = [], tcpA = [], rest = [], q1 = [], q2 = [];
    let ident = null, errors = 0, lastErr = null;
    for (let i = 0; i < n; i++) {
      const sink = {};
      const c = mkClient(host, port, user, marker, sink);
      const t0 = performance.now();
      try {
        await c.connect();
        const t1 = performance.now();
        await c.query("select 1");
        const t2 = performance.now();
        await c.query("select id, v from public.vnp_probe where id = 1");
        const t3 = performance.now();
        if (i === 0) ident = (await c.query("select inet_client_addr()::text as client, inet_server_addr()::text as server, current_setting('application_name') as app, pg_backend_pid() as pid")).rows[0];
        conn.push(t1 - t0);
        tcpA.push(sink.tcp - t0);
        rest.push(t1 - sink.tcp);
        q1.push(t2 - t1);
        q2.push(t3 - t2);
        remotes[sink.remote] = (remotes[sink.remote] || 0) + 1;
      } catch (e) {
        errors++;
        lastErr = errOf(e);
      } finally {
        try { await c.end(); } catch (_) {}
      }
    }
    return { ...out, errors, lastErr, ident, remote_addresses: remotes, connect_total_ms: stats(conn), tcp_connect_ms: stats(tcpA), tls_and_auth_ms: stats(rest), first_query_select1_ms: stats(q1), second_query_table_ms: stats(q2), samples_connect_ms: conn.map(r1), samples_query2_ms: q2.map(r1) };
  }
  const sink = {};
  const c = mkClient(host, port, user, marker, sink);
  const t0 = performance.now();
  await c.connect();
  out.connect_ms = r1(performance.now() - t0);
  const ident = (await c.query("select inet_client_addr()::text as client, inet_server_addr()::text as server, current_setting('application_name') as app, pg_backend_pid() as pid")).rows[0];
  await c.query("select 1");
  const sel = [], tab = [];
  let errors = 0;
  for (let i = 0; i < n; i++) {
    try {
      const a = performance.now();
      await c.query("select 1");
      const b = performance.now();
      await c.query("select id, v from public.vnp_probe where id = 1");
      const d = performance.now();
      sel.push(b - a);
      tab.push(d - b);
    } catch (e) {
      errors++;
    }
  }
  await c.end();
  return { ...out, errors, ident, remote_addresses: { [sink.remote]: 1 }, select1_ms: stats(sel), table_query_ms: stats(tab), samples_table_ms: tab.map(r1) };
}

/** Direct database host (IPv6-only without the IPv4 add-on). */
/** Verification control: the pinned CA connects; the system roots (a private CA) and a wrong hostname must be refused. */
async function opTls(marker) {
  const out = {};
  const attempt = async (name, host, ssl) => {
    const c = mkClient(host, 5432, POOLER_USER, marker, null, ssl);
    try {
      await c.connect();
      out[name] = "connected";
    } catch (e) {
      out[name] = "refused: " + errOf(e).message.slice(0, 80);
    }
    try { await c.end(); } catch (_) {}
  };
  await attempt("pinned_ca", POOLER_HOST, { ca: CA, rejectUnauthorized: true });
  await attempt("system_roots", POOLER_HOST, { rejectUnauthorized: true });
  const ip = (await dns.resolve4(POOLER_HOST))[0];
  await attempt("pinned_ca_but_ip_literal", ip, { ca: CA, rejectUnauthorized: true });
  return out;
}

async function opDirect(marker) {
  const sink = {};
  const c = mkClient(DB_HOST, 5432, "postgres", marker, sink);
  const t0 = performance.now();
  try {
    await c.connect();
    const ident = (await c.query("select inet_client_addr()::text as client, inet_server_addr()::text as server, current_setting('application_name') as app")).rows[0];
    const ms = r1(performance.now() - t0);
    await c.end();
    return { reachable: true, connect_ms: ms, remote: sink.remote, ident };
  } catch (e) {
    try { await c.end(); } catch (_) {}
    return { reachable: false, ms: r1(performance.now() - t0), error: errOf(e), remote: sink.remote || null };
  }
}

/** Calls the header-echo RPC: what PostgREST sees as the request's client address headers. */
async function opHeaders(marker) {
  const r = await new Promise((resolve) => {
    const req = https.request({ host: REF_HOST, path: "/rest/v1/rpc/vnp_hdrs", method: "POST", headers: { apikey: ANON, authorization: "Bearer " + ANON, "content-type": "application/json", "user-agent": "vnp/" + marker + "/hdrs" } }, (res) => {
      let b = "";
      const remote = res.socket && res.socket.remoteAddress;
      res.on("data", (d) => (b += d));
      res.on("end", () => resolve({ status: res.statusCode, body: b, remote }));
    });
    req.on("error", (e) => resolve({ error: errOf(e) }));
    req.end("{}");
  });
  if (r.error) return r;
  let h = {};
  try { h = JSON.parse(r.body); } catch (_) {}
  const keep = {};
  for (const [k, v] of Object.entries(h)) if (/^(cf-|x-forwarded|x-real|sb-forwarded|forwarded|host$|user-agent|x-envoy-original-path|cf-ray)/i.test(k)) keep[k] = v;
  return { status: r.status, remote: r.remote, headers_seen_by_postgrest: keep };
}

module.exports = async (req, res) => {
  if (!process.env.VNP_TOKEN || req.headers["x-vnp-token"] !== process.env.VNP_TOKEN) {
    res.statusCode = 404;
    return res.end("not found");
  }
  const q = new URL(req.url, "http://x").searchParams;
  const op = q.get("op") || "env";
  const n = Math.max(1, Math.min(parseInt(q.get("n") || "200", 10), 1000));
  const marker = (q.get("marker") || "none").replace(/[^a-z0-9-]/gi, "").slice(0, 40);
  const t0 = Date.now();
  // Run 2 lost its two long iad calls (200 fresh connections, about 2 minutes) to
  // a client-side HTTP/2 error (curl exit 16) with nothing on the wire: send the
  // headers now and a space every 5 s (leading whitespace is valid JSON).
  res.setHeader("content-type", "application/json");
  res.write(" ");
  const beat = setInterval(() => res.write(" "), 5000);
  let body;
  try {
    if (op === "env") body = await opEnv();
    else if (op === "rest") body = await opRest(marker, n, q.get("mode") === "cold" ? "cold" : q.get("mode") === "close" ? "close" : "warm");
    else if (op === "pool") body = await opPool(marker, n, q.get("port") === "5432" ? 5432 : 6543, q.get("mode") === "warm" ? "warm" : "fresh");
    else if (op === "direct") body = await opDirect(marker);
    // IPv4 add-on arm: fresh/warm connections to the db.<ref> host (5432 direct, 6543 dedicated pooler), user "postgres".
    else if (op === "dbhost") body = await opPool(marker, n, q.get("port") === "6543" ? 6543 : 5432, q.get("mode") === "warm" ? "warm" : "fresh", DB_HOST, "postgres");
    else if (op === "headers") body = await opHeaders(marker);
    else if (op === "tls") body = await opTls(marker);
    else body = { error: "unknown op" };
  } catch (e) {
    body = { error: errOf(e) };
  }
  clearInterval(beat);
  res.end(JSON.stringify({ op, marker, vercelRegion: process.env.VERCEL_REGION, startedAt: new Date(t0).toISOString(), wallMs: Date.now() - t0, result: body }));
};
