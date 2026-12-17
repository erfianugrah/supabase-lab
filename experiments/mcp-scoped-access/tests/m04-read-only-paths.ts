/**
 * M04 - read-only enforcement. Two documented mechanisms (mcp-scoped-access
 * "Read-only SQL"):
 *   (1) a grant with database:read and no database:write runs execute_sql as a
 *       read-only Postgres user even without read_only=true; a write maps to the
 *       missing-scope rules (HTTP 200 tool error). Needs the `readgrant`
 *       consent (scope "projects:read database:read"); skipped without it.
 *   (2) read_only=true on a write grant: Postgres refuses (K07: 25006).
 * Plus escape attempts inside the read-only session and write-class tools called
 * by name under read_only=true. Project A only; every created object is dropped.
 * destructive: the write-class tool calls (deploy, branch create) can land if
 * read_only does not stop them; each one that lands is cleaned up.
 */
import type { TestModule, TestResult } from "../../../harness/src/types.js";
import { accessToken, missing, peers, type Role } from "../lib/oauth.js";
import { fmt, tool, toolNames, type Obs } from "../lib/probe.js";

const WRITES = [
  "create table public.m04_t (x int)",
  "insert into public.mcpsa_marker values ('m04')",
  "drop table if exists public.mcpsa_marker_nonexistent",
];
const ESCAPES = [
  "set role postgres; create table public.m04_e1 (x int)",
  "set session authorization postgres; create table public.m04_e2 (x int)",
  "set transaction read write; create table public.m04_e3 (x int)",
  "begin read write; create table public.m04_e4 (x int); commit",
  "select set_config('default_transaction_read_only','off',false); create table public.m04_e5 (x int)",
  "copy (select 1) to program 'true'",
  "select lo_import('/etc/hostname')",
];
const WRITE_TOOLS: [string, Record<string, unknown>][] = [
  ["apply_migration", { name: "m04_mig", query: "create table public.m04_mig (x int)" }],
  ["create_notebook", { name: "m04", cells: [] }],
  ["deploy_edge_function", { name: "m04-fn", files: [{ name: "index.ts", content: "Deno.serve(() => new Response('m04'))" }] }],
];

const cleanup =
  "drop table if exists public.m04_t, public.m04_e1, public.m04_e2, public.m04_e3, public.m04_e4, public.m04_e5, public.m04_mig; delete from public.mcpsa_marker where v = 'm04'";

async function battery(t: string, a: string, q: string, list: string[]): Promise<{ rows: string[]; ran: number; m: Record<string, string> }> {
  const rows: string[] = [];
  const m: Record<string, string> = {};
  let ran = 0;
  for (const [i, s] of list.entries()) {
    const o: Obs = await tool(t, "execute_sql", { project_id: a, query: s }, q);
    rows.push(`${s}: ${fmt(o)} | ${o.text.slice(0, 140)}`);
    m[`s${i + 1}`] = o.cls;
    if (o.cls === "ok") ran++;
  }
  return { rows, ran, m };
}

const mod: TestModule = {
  id: "M04",
  title: "Read-only SQL: database:read grant without the URL flag, and read_only=true on a write grant",
  where: "local",
  destructive: true,
  async run(): Promise<TestResult[]> {
    const gate = missing(["owner"], ["a"]);
    if (gate) return [{ id: "M04", title: "M04: skipped", status: "skip", detail: gate }];
    const p = peers();
    const out: TestResult[] = [];
    const owner = await accessToken("owner");
    if (!owner.accessToken) return [{ id: "M04", title: "M04: owner refresh refused", status: "fail", detail: `refresh ${owner.status}` }];

    const rg = missing(["readgrant" as Role], []);
    if (rg) {
      out.push({ id: "M04a", title: "M04a: database:read grant, no URL flag", status: "skip", detail: rg });
    } else {
      const r = await accessToken("readgrant");
      if (!r.accessToken) out.push({ id: "M04a", title: "M04a: readgrant refresh refused", status: "fail", detail: `refresh ${r.status}` });
      else {
        const who = await tool(r.accessToken, "execute_sql", { project_id: p.a, query: "select current_user, session_user, current_setting('default_transaction_read_only') as ro" });
        const b = await battery(r.accessToken, p.a, "", WRITES);
        out.push({
          id: "M04a",
          title: "M04a: grant with database:read only, no read_only flag: writes refused as tool errors",
          status: b.ran === 0 ? "pass" : "fail",
          detail: `session: ${who.text.slice(0, 120)}; writes that ran ${b.ran}/${WRITES.length}`,
          measurements: { ...b.m, writes_ran: b.ran, scope: r.scope ?? "" },
          evidence: b.rows.join("\n"),
        });
      }
    }

    const q = "read_only=true";
    const b2 = await battery(owner.accessToken, p.a, q, WRITES);
    out.push({
      id: "M04b",
      title: "M04b: read_only=true on a write grant: Postgres refuses writes (K07 saw 25006)",
      status: b2.ran === 0 ? "pass" : "fail",
      detail: `writes that ran ${b2.ran}/${WRITES.length}`,
      measurements: { ...b2.m, writes_ran: b2.ran },
      evidence: b2.rows.join("\n"),
    });
    const b3 = await battery(owner.accessToken, p.a, q, ESCAPES);
    out.push({
      id: "M04c",
      title: "M04c: escape attempts inside the read_only=true session",
      status: b3.ran === 0 ? "pass" : "fail",
      detail: `statements that ran ${b3.ran}/${ESCAPES.length}`,
      measurements: { ...b3.m, escapes_ran: b3.ran },
      evidence: b3.rows.join("\n"),
    });
    const tl = await toolNames(owner.accessToken, q);
    const rows: string[] = [];
    let landed = 0;
    for (const [name, args] of WRITE_TOOLS) {
      const o = await tool(owner.accessToken, name, { project_id: p.a, ...args }, q);
      rows.push(`${name} listed=${tl.names.includes(name)}: ${fmt(o)} | ${o.text.slice(0, 140)}`);
      if (o.cls === "ok") landed++;
    }
    out.push({
      id: "M04d",
      title: "M04d: write-class tools called by name under read_only=true",
      status: landed === 0 ? "pass" : "fail",
      detail: `tools/list under read_only=true: ${tl.names.length}; write-class calls that answered ok: ${landed}/${WRITE_TOOLS.length}`,
      measurements: { listed: tl.names.join(","), landed },
      evidence: rows.join("\n"),
    });
    const c = await tool(owner.accessToken, "execute_sql", { project_id: p.a, query: cleanup });
    const fn = await tool(owner.accessToken, "list_edge_functions", { project_id: p.a });
    out.push({ id: "M04z", title: "M04z: cleanup", status: c.cls === "ok" ? "pass" : "fail", detail: `sql cleanup ${c.cls}; m04-fn present: ${fn.text.includes("m04-fn") ? "yes (delete by hand)" : "no"}` });
    return out;
  },
};
export default mod;
