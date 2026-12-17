/**
 * Projects A and B for the M arms, kept across the sitting (consent names them
 * on the consent screen, so they must exist BEFORE the consents).
 *
 *   bun scripts/projects.ts up         create A and B (default compute, Team org via PVLAB_ORG_PRO), marker tables
 *   bun scripts/projects.ts branches   one git-less preview branch on each (PAID, owner said go 2026-12-17 checklist step 3)
 *   bun scripts/projects.ts down       delete branches and both projects (prefix-checked), clear the store keys
 *   bun scripts/projects.ts show       print what the store holds (refs are fine locally; never commit them)
 *
 * Needs SUPABASE_ACCESS_TOKEN (sx) and PVLAB_ORG_PRO. Refs and marker values go
 * into the local OAuth store (lib/oauth.ts). Each project gets
 * public.mcpsa_marker(v text) with a per-project random marker, so an arm can
 * tell from any response body whether B's data leaked into an A-only grant.
 */
import { randomBytes } from "node:crypto";
import { loadStore, setKeys, STORE } from "../lib/oauth.js";

const PREFIX = "mcpsa-";
const API = "https://api.supabase.com/v1";
const tok = process.env.SUPABASE_ACCESS_TOKEN ?? "";
const org = process.env.PVLAB_ORG_PRO ?? "";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function api(method: string, path: string, body?: unknown): Promise<{ status: number; json: any; text: string }> {
  for (let i = 0; ; i++) {
    const res = await fetch(`${API}${path}`, {
      method,
      headers: { Authorization: `Bearer ${tok}`, "Content-Type": "application/json", "User-Agent": "pvlab-lw16/1.0" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    const text = await res.text();
    if (res.status === 429 && i < 5) {
      await sleep(15_000 * (i + 1));
      continue;
    }
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      /* not json */
    }
    return { status: res.status, json, text };
  }
}

async function sqlq(ref: string, query: string): Promise<void> {
  for (let i = 1; ; i++) {
    const r = await api("POST", `/projects/${ref}/database/query`, { query });
    if (r.status < 300) return;
    if (i >= 8) throw new Error(`sql ${r.status}: ${r.text.slice(0, 200)}`);
    await sleep(5_000 * i);
  }
}

async function create(label: "A" | "B"): Promise<{ ref: string; marker: string }> {
  const name = `${PREFIX}${label.toLowerCase()}-${Date.now().toString(36)}${randomBytes(2).toString("hex")}`;
  const c = await api("POST", "/projects", { organization_slug: org, name, db_pass: `${crypto.randomUUID()}Aa1!`, region: "ap-southeast-1" });
  if (c.status >= 300 || !c.json?.ref) throw new Error(`create ${label}: ${c.status} ${c.text.slice(0, 200)}`);
  const ref = c.json.ref as string;
  for (let i = 0; i < 90; i++) {
    const h = await api("GET", `/projects/${ref}`);
    if (h.json?.status === "ACTIVE_HEALTHY") break;
    await sleep(10_000);
  }
  const marker = `mk${label.toLowerCase()}${randomBytes(6).toString("hex")}`;
  await sqlq(ref, `create table if not exists public.mcpsa_marker (v text); truncate public.mcpsa_marker; insert into public.mcpsa_marker values ('${marker}');`);
  console.log(`project ${label}: ${name} created`);
  return { ref, marker };
}

async function nameOf(ref: string): Promise<string> {
  const r = await api("GET", `/projects/${ref}`);
  return String(r.json?.name ?? "");
}

const cmd = process.argv[2];
if (!tok) throw new Error("SUPABASE_ACCESS_TOKEN not set (run under sx)");
const s = loadStore();

if (cmd === "up") {
  if (!org) throw new Error("PVLAB_ORG_PRO not set (Team-plan lab org slug)");
  if (s.PVLAB_MCPOA_PEER_A || s.PVLAB_MCPOA_PEER_B) throw new Error("store already holds projects; run down first");
  const [a, b] = await Promise.all([create("A"), create("B")]);
  setKeys({ PVLAB_MCPOA_PEER_A: a.ref, PVLAB_MCPOA_MARKER_A: a.marker, PVLAB_MCPOA_PEER_B: b.ref, PVLAB_MCPOA_MARKER_B: b.marker });
  console.log(`stored refs and markers in ${STORE}`);
} else if (cmd === "branches") {
  for (const [label, key] of [["A", "PVLAB_MCPOA_PEER_A_BRANCH"], ["B", "PVLAB_MCPOA_PEER_B_BRANCH"]] as const) {
    const parent = s[`PVLAB_MCPOA_PEER_${label}`];
    if (!parent) throw new Error(`no project ${label}`);
    if (s[key]) continue;
    const r = await api("POST", `/projects/${parent}/branches`, { branch_name: `mcpsa-${label.toLowerCase()}-br` });
    if (r.status >= 300) throw new Error(`branch ${label}: ${r.status} ${r.text.slice(0, 200)}`);
    setKeys({ [key]: String(r.json?.project_ref ?? ""), [`${key}_ID`]: String(r.json?.id ?? "") });
    console.log(`branch on ${label} created`);
  }
} else if (cmd === "down") {
  for (const label of ["A", "B"]) {
    const id = s[`PVLAB_MCPOA_PEER_${label}_BRANCH_ID`];
    if (id) {
      await api("PATCH", `/branches/${id}`, { persistent: false });
      const d = await api("DELETE", `/branches/${id}`);
      console.log(`branch ${label} delete: ${d.status}`);
    }
    const ref = s[`PVLAB_MCPOA_PEER_${label}`];
    if (!ref) continue;
    const name = await nameOf(ref);
    if (name && !name.startsWith(PREFIX)) throw new Error(`refusing to delete project ${label}: name lacks ${PREFIX}`);
    const d = await api("DELETE", `/projects/${ref}`);
    console.log(`project ${label} delete: ${d.status}`);
  }
  const keep = loadStore();
  for (const k of Object.keys(keep)) if (/^PVLAB_MCPOA_(PEER|MARKER)_/.test(k)) keep[k] = "";
  setKeys(keep);
} else if (cmd === "show") {
  for (const k of Object.keys(s).sort()) console.log(`${k}=${/SECRET|REFRESH/.test(k) ? "<set>" : s[k]}`);
} else {
  console.error("usage: bun scripts/projects.ts up|branches|down|show");
  process.exit(2);
}
