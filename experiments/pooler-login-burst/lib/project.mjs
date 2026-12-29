// Management API plumbing: throwaway project create / wait / describe / delete,
// image-version lookup and the PgBouncer version mapping from supabase/postgres.
// The PAT is read from SUPABASE_ACCESS_TOKEN and never printed.
const BASE = process.env.SUPABASE_MGMT_BASE_URL ?? "https://api.supabase.com/v1";
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const PREFIX = "plb-";

export async function api(method, path, body, tries = 6) {
  let last;
  for (let i = 0; i <= tries; i++) {
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: { Authorization: `Bearer ${process.env.SUPABASE_ACCESS_TOKEN}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30000),
    }).catch((e) => ({ status: 0, text: async () => String(e), headers: new Headers() }));
    const text = await res.text();
    const html = /^\s*<(?:!doctype|html)/i.test(text);
    let json;
    try {
      json = JSON.parse(text);
    } catch {}
    last = { status: res.status, json, text, throttled: html };
    if (res.status === 429 || html) {
      await sleep(15000);
      continue;
    }
    return last;
  }
  return last;
}

/** The Team-plan lab org: PVLAB_ORG_TEAM, else the one organization whose plan is team. */
export async function teamOrg() {
  if (process.env.PVLAB_ORG_TEAM) return process.env.PVLAB_ORG_TEAM;
  const r = await api("GET", "/organizations");
  const orgs = Array.isArray(r.json) ? r.json : [];
  const teams = [];
  for (const o of orgs) {
    const d = await api("GET", `/organizations/${o.slug}`);
    if (d.json?.plan === "team") teams.push(o.slug);
  }
  if (teams.length !== 1) throw new Error(`expected exactly one team-plan org, found ${teams.length}; set PVLAB_ORG_TEAM`);
  return teams[0];
}

export async function createProject(org, name, dbPass, size) {
  const r = await api("POST", "/projects", { organization_slug: org, name, db_pass: dbPass, region: "ap-southeast-1", desired_instance_size: size });
  const ref = r.json?.ref ?? r.json?.id ?? "";
  if (r.status !== 201 || !ref) throw new Error(`create: HTTP ${r.status}: ${r.text.slice(0, 200)}`);
  return ref;
}

export async function waitHealthy(ref, maxMin = 15) {
  const deadline = Date.now() + maxMin * 60000;
  let status = "";
  while (Date.now() < deadline && status !== "ACTIVE_HEALTHY") {
    await sleep(10000);
    const g = await api("GET", `/projects/${ref}`);
    status = String(g.json?.status ?? "");
  }
  if (status !== "ACTIVE_HEALTHY") throw new Error(`project not healthy: ${status}`);
}

/** Delete, then confirm absence from GET /projects. Idempotent. */
export async function deleteAndVerify(ref) {
  if (!ref) return { deleted: false, verified_absent: false, note: "no ref" };
  let status = 0;
  for (let i = 0; i < 6; i++) {
    const r = await api("DELETE", `/projects/${ref}`);
    status = r.status;
    if (status < 300 || status === 404) break;
    await sleep(3000);
  }
  let present = true;
  for (let i = 0; i < 30 && present; i++) {
    const l = await api("GET", "/projects");
    present = Array.isArray(l.json) ? l.json.some((p) => p.id === ref || p.ref === ref) : true;
    if (present) await sleep(10000);
  }
  return { deleted: status < 300 || status === 404, delete_http: status, verified_absent: !present };
}

/** Delete every project whose name starts with the experiment prefix. */
export async function sweep() {
  const l = await api("GET", "/projects");
  const mine = (Array.isArray(l.json) ? l.json : []).filter((p) => String(p.name).startsWith(PREFIX));
  const out = [];
  for (const p of mine) out.push(await deleteAndVerify(p.id ?? p.ref));
  return out;
}

/** Image version string (e.g. supabase-postgres-17.6.1.141) from the upgrade-eligibility payload. */
export async function imageVersion(ref) {
  const r = await api("GET", `/projects/${ref}/upgrade/eligibility`);
  const j = r.json ?? {};
  const v = j.current_app_version ?? j.currentAppVersion ?? null;
  const p = await api("GET", `/projects/${ref}`);
  return { app_version: v, eligibility_http: r.status, db_version: p.json?.database?.version ?? null, postgres_engine: p.json?.database?.postgres_engine ?? null, release_channel: p.json?.database?.release_channel ?? null };
}

/** GitHub's unauthenticated rate-limit message names the caller's public IPv4; keep it out of summaries. */
export const redactIp = (s) => String(s).replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "<ip>");

const GH = "https://api.github.com/repos/supabase/postgres";
const RAW = "https://raw.githubusercontent.com/supabase/postgres";

/** Map an image tag to the bundled PgBouncer version and the ini template, citing sha + path. */
export async function pgbouncerFromSource(appVersion) {
  const tag = String(appVersion ?? "").replace(/^supabase-postgres-/, "");
  if (!tag) return { resolved: false, reason: "no app version from the API" };
  try {
    const ref = await (await fetch(`${GH}/git/ref/tags/${tag}`, { signal: AbortSignal.timeout(20000) })).json();
    let sha = ref?.object?.sha;
    if (ref?.object?.type === "tag") sha = (await (await fetch(`${GH}/git/tags/${sha}`, { signal: AbortSignal.timeout(20000) })).json())?.object?.sha ?? sha;
    if (!sha) return { resolved: false, tag, reason: `tag not found in supabase/postgres (${redactIp(ref?.message ?? "no sha")})` };
    // Newer images install PgBouncer from nix (ansible/tasks/setup-pgbouncer.yml,
    // nix_store_paths['pgbouncer']) and pin it in nix/pgbouncer.nix as
    // tag = "pgbouncer_1_26_2"; older ones set pgbouncer_release in ansible/vars.yml.
    const get = async (f) => { const r = await fetch(`${RAW}/${sha}/${f}`, { signal: AbortSignal.timeout(20000) }); return r.ok ? r.text() : ""; };
    const nix = await get("nix/pgbouncer.nix");
    const vars = await get("ansible/vars.yml");
    const ini = await get("ansible/files/pgbouncer_config/pgbouncer.ini.j2");
    const nixTag = /tag\s*=\s*"pgbouncer_(\d+)_(\d+)_(\d+)"/.exec(nix);
    const varsRel = /^pgbouncer_release:\s*(\S+)/m.exec(vars)?.[1] ?? null;
    const rel = nixTag ? nixTag.slice(1, 4).join(".") : varsRel;
    const versionPath = nixTag ? "nix/pgbouncer.nix (tag)" : "ansible/vars.yml (pgbouncer_release)";
    return {
      resolved: rel !== null,
      tag,
      commit_sha: sha,
      pgbouncer_release: rel,
      version_path: versionPath,
      ini_path: "ansible/files/pgbouncer_config/pgbouncer.ini.j2",
      ini_auth_type: /^auth_type\s*=\s*(\S+)/m.exec(ini)?.[1] ?? null,
      ini_auth_query: /^auth_query\s*=\s*(.+)$/m.exec(ini)?.[1]?.trim() ?? null,
      // Only an uncommented "so_reuseport = 1" enables it; the template ships ";so_reuseport = 0".
      ini_so_reuseport_enabled: /^\s*so_reuseport\s*=\s*1/m.test(ini),
      ini_default_pool_size: /^default_pool_size\s*=\s*(\S+)/m.exec(ini)?.[1] ?? null,
      note: "bundled version per source at the image tag; the running process was not asked for its version",
    };
  } catch (e) {
    return { resolved: false, tag, reason: redactIp(String(e?.message ?? e)).slice(0, 200) };
  }
}
