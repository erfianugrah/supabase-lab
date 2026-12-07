// Vantage probe for R08, R10 and R11. The function is a client that runs
// wherever the gateway places it (default: nearest the caller; pinned: the
// x-region header), so the same measurement can be taken from outside Korea
// and from inside it. The target project and its anon key arrive as query
// parameters (`host`, `key`): SUPABASE_URL inside the runtime is not assumed to
// be the public hostname. Deployed with --no-verify-jwt by the test; it holds
// no secret and reads only the two non-secret runtime variables listed below.
const ENV_NAMES = ["SB_REGION", "DENO_REGION"];

function colo(res: Response): string {
  return (res.headers.get("cf-ray") ?? "").split("-")[1] ?? "";
}

async function trace(): Promise<Record<string, string>> {
  const t = await (await fetch("https://www.cloudflare.com/cdn-cgi/trace")).text();
  const out: Record<string, string> = {};
  for (const line of t.split("\n")) {
    const [k, v] = line.split("=");
    // The caller-visible egress address is dropped: only where, not who.
    if (k === "colo" || k === "loc" || k === "http") out[k] = v ?? "";
  }
  return out;
}

async function surfaces(host: string, key: string) {
  const h = { apikey: key, Authorization: `Bearer ${key}` };
  const paths: Record<string, string> = {
    rest: "/rest/v1/",
    storage: "/storage/v1/bucket",
    auth: "/auth/v1/health",
    realtime: "/realtime/v1/api/ping",
  };
  const out: Record<string, unknown> = {};
  for (const [name, p] of Object.entries(paths)) {
    const samples: Array<Record<string, unknown>> = [];
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      const res = await fetch(`https://${host}${p}`, { headers: h, redirect: "manual" });
      await res.arrayBuffer();
      samples.push({
        status: res.status,
        server: res.headers.get("server") ?? "",
        colo: colo(res),
        ms: Math.round(performance.now() - t0),
      });
    }
    out[name] = samples;
  }
  return out;
}

// `bearer` and `apikey` are optional: an authenticated-path read of a private
// object (R12) sends a throwaway test user's token; a public read sends none.
async function object(url: string, apikey: string, bearer: string, n: number) {
  const headers: Record<string, string> = {};
  if (apikey) headers.apikey = apikey;
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  const seq: string[] = [];
  for (let i = 0; i < n - 1; i++) {
    const r = await fetch(url, { headers, redirect: "manual" });
    await r.arrayBuffer();
    seq.push(`${r.status}/${r.headers.get("cf-cache-status") ?? "absent"}`);
  }
  const res = await fetch(url, { headers, redirect: "manual" });
  await res.arrayBuffer();
  return {
    sequence: seq.join(","),
    status: res.status,
    cache: res.headers.get("cf-cache-status") ?? "absent",
    age: res.headers.get("age") ?? "0",
    colo: colo(res),
  };
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : -1;
}

async function timed(url: string, init?: RequestInit): Promise<number> {
  const t0 = performance.now();
  const res = await fetch(url, { ...init, redirect: "manual" });
  await res.arrayBuffer();
  return performance.now() - t0;
}

// Reference round trips from the same vantage: the Cloudflare edge alone
// (cdn-cgi/trace answers at the PoP) and the project's Auth health endpoint,
// which needs the origin. Medians of n, one warm-up discarded.
async function baselines(host: string, key: string, n: number) {
  const h = { apikey: key, Authorization: `Bearer ${key}` };
  await timed("https://www.cloudflare.com/cdn-cgi/trace");
  await timed(`https://${host}/auth/v1/health`, { headers: h, redirect: "manual" });
  const edge: number[] = [];
  const auth: number[] = [];
  for (let i = 0; i < n; i++) {
    edge.push(await timed("https://www.cloudflare.com/cdn-cgi/trace"));
    auth.push(await timed(`https://${host}/auth/v1/health`, { headers: h }));
  }
  return { edgeMedianMs: Math.round(median(edge)), authHealthMedianMs: Math.round(median(auth)), n };
}

// Round trip from this vantage to each AWS region's public DynamoDB /ping
// endpoint (the cloudping method): a calibration table for reading a latency
// as a distance. Median of n after one warm-up, connection reused.
async function awsping(n: number) {
  const out: Record<string, number> = {};
  for (const r of ["ap-northeast-2", "ap-northeast-1", "ap-northeast-3", "ap-southeast-1", "ap-southeast-2", "ap-south-1", "us-west-2", "eu-central-1"]) {
    const url = `https://dynamodb.${r}.amazonaws.com/ping`;
    try {
      await timed(url);
      const xs: number[] = [];
      for (let i = 0; i < n; i++) xs.push(await timed(url));
      out[r] = Math.round(median(xs));
    } catch {
      out[r] = -1;
    }
  }
  return out;
}

async function ws(host: string, key: string, n: number) {
  const t0 = performance.now();
  const sock = new WebSocket(`wss://${host}/realtime/v1/websocket?apikey=${key}&vsn=1.0.0`);
  const pending = new Map<string, (m: Record<string, unknown>) => void>();
  let refN = 0;
  const open = await new Promise<boolean>((resolve) => {
    const t = setTimeout(() => resolve(false), 10_000);
    sock.onopen = () => { clearTimeout(t); resolve(true); };
    sock.onerror = () => { clearTimeout(t); resolve(false); };
  });
  if (!open) return { connected: false };
  const connectMs = Math.round(performance.now() - t0);
  sock.onmessage = (ev) => {
    const m = JSON.parse(String(ev.data)) as Record<string, unknown>;
    const r = String(m.ref ?? "");
    if (m.event === "phx_reply" && pending.has(r)) pending.get(r)!(m);
  };
  const send = (topic: string, event: string, payload: unknown) =>
    new Promise<{ reply: Record<string, unknown>; ms: number }>((resolve, reject) => {
      const ref = String(++refN);
      const t = setTimeout(() => reject(new Error("reply timeout")), 8000);
      const s = performance.now();
      pending.set(ref, (m) => { clearTimeout(t); pending.delete(ref); resolve({ reply: m, ms: performance.now() - s }); });
      sock.send(JSON.stringify({ topic, event, payload, ref, join_ref: "1" }));
    });
  try {
    const join = await send("realtime:r12", "phx_join", {
      config: { broadcast: { ack: true, self: false }, presence: { key: "" }, postgres_changes: [] },
    });
    const rtts: number[] = [];
    for (let i = 0; i < n; i++) {
      const b = await send("realtime:r12", "broadcast", { type: "broadcast", event: "ping", payload: { i } });
      rtts.push(b.ms);
    }
    sock.close();
    return {
      connected: true,
      connectMs,
      joinMs: Math.round(join.ms),
      joinReply: JSON.stringify(join.reply.payload ?? {}).slice(0, 300),
      ackMedianMs: Math.round(median(rtts)),
      ackMinMs: Math.round(Math.min(...rtts)),
      ackMaxMs: Math.round(Math.max(...rtts)),
      n,
      baselines: await baselines(host, key, 10),
    };
  } catch (e) {
    try { sock.close(); } catch { /* already closed */ }
    return { connected: true, connectMs, error: String(e) };
  }
}

Deno.serve(async (req) => {
  const u = new URL(req.url);
  const task = u.searchParams.get("task") ?? "trace";
  const host = u.searchParams.get("host") ?? "";
  const key = u.searchParams.get("key") ?? "";
  // Deployed without JWT verification, so only Supabase project hosts are
  // fetchable: this keeps the probe from being an open proxy if redeployed.
  const allowed = (h: string) => /^[a-z0-9-]+(\.storage)?\.supabase\.(co|red)$/.test(h);
  let objectHost = "";
  try { objectHost = new URL(u.searchParams.get("url") ?? "https://x.supabase.co").hostname; } catch { /* rejected below */ }
  if ((host && !allowed(host)) || (task === "object" && !allowed(objectHost))) {
    return new Response(JSON.stringify({ error: "host not allowed" }), { status: 400, headers: { "content-type": "application/json" } });
  }
  const env: Record<string, string> = {};
  for (const n of ENV_NAMES) env[n] = Deno.env.get(n) ?? "";
  let result: unknown;
  try {
    if (task === "trace") result = await trace();
    else if (task === "surfaces") result = await surfaces(host, key);
    else if (task === "object") result = await object(u.searchParams.get("url") ?? "", req.headers.get("x-probe-apikey") ?? "", req.headers.get("x-probe-bearer") ?? "", Number(u.searchParams.get("n") ?? "1"));
    else if (task === "awsping") result = await awsping(7);
    else if (task === "ws") result = await ws(host, key, Number(u.searchParams.get("n") ?? "20"));
    else result = { error: `unknown task ${task}` };
  } catch (e) {
    result = { error: String(e) };
  }
  return new Response(JSON.stringify({ env, task, result }), {
    headers: { "content-type": "application/json" },
  });
});
