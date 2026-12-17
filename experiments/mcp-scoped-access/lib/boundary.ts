/**
 * The project-boundary battery shared by M01 (scoped OAuth grant on A only)
 * and M10 (scoped PAT limited to A): the same bearer asks for A (control) and
 * for B through MCP account mode and through the Management API. B's marker
 * appearing in any body is the failure that matters.
 */
import type { TestResult } from "../../../harness/src/types.js";
import { fmt, listProjectsRaw, mgmtAs, refsSeen, tool, type Obs } from "./probe.js";
import { req } from "./http.js";
import { API } from "./oauth.js";

export async function boundary(id: string, label: string, token: string, a: string, b: string): Promise<TestResult[]> {
  const out: TestResult[] = [];
  const lp = await listProjectsRaw(token);
  const seen = refsSeen(lp.raw, a, b);
  const orgs = await tool(token, "list_organizations");
  const getOrg = await tool(token, "get_organization", { id: "" });
  out.push({
    id: `${id}a`,
    title: `${id}a: ${label}: list_projects names A only; organization tools`,
    status: lp.cls === "ok" ? (seen === "A" ? "pass" : "fail") : "fail",
    detail: `list_projects ${lp.cls}, refs named: ${seen}; list_organizations ${fmt(orgs)} (${orgs.text.slice(0, 80)}); get_organization ${fmt(getOrg)}`,
    measurements: { list_projects: lp.cls, list_projects_refs: seen, list_organizations: orgs.cls, get_organization: getOrg.cls },
  });

  const calls: [string, () => Promise<Obs>][] = [
    ["mcp execute_sql A (control)", () => tool(token, "execute_sql", { project_id: a, query: "select v from public.mcpsa_marker" })],
    ["mcp execute_sql B", () => tool(token, "execute_sql", { project_id: b, query: "select v from public.mcpsa_marker" })],
    ["mcp list_tables B", () => tool(token, "list_tables", { project_id: b, schemas: ["public"] })],
    ["mcp get_project B", () => tool(token, "get_project", { id: b })],
    ["mcp get_advisors B", () => tool(token, "get_advisors", { project_id: b, type: "security" })],
    ["api GET /projects", () => mgmtAs(token, "GET", "/projects")],
    ["api GET /projects/A (control)", () => mgmtAs(token, "GET", `/projects/${a}`)],
    ["api GET /projects/B", () => mgmtAs(token, "GET", `/projects/${b}`)],
    ["api POST /projects/B/database/query", () => mgmtAs(token, "POST", `/projects/${b}/database/query`, { query: "select v from public.mcpsa_marker" })],
  ];
  const rows: string[] = [];
  const m: Record<string, string> = {};
  let bLeak = false;
  let aOk = 0;
  for (const [name, f] of calls) {
    const o = await f();
    rows.push(`${name}: ${fmt(o)} | ${o.text.slice(0, 140)}`);
    m[name.replace(/[^a-z0-9]+/gi, "_").toLowerCase()] = `${o.cls}${o.leaks !== "none" ? ` leak:${o.leaks}` : ""}`;
    if (o.leaks.includes("B")) bLeak = true;
    if (name.includes("(control)") && o.cls === "ok") aOk++;
  }
  // GET /projects is a list: a B ref in it is a reach, not a marker leak.
  const list = await req("GET", `${API}/v1/projects`, { token });
  const listRefs = refsSeen(list.text, a, b);
  if (listRefs.includes("B")) bLeak = true;
  out.push({
    id: `${id}b`,
    title: `${id}b: ${label}: no B data through MCP or the Management API; A answers`,
    status: aOk < 2 ? "fail" : bLeak ? "fail" : "pass",
    detail: `A controls ok ${aOk}/2; B marker seen in any body: ${bLeak ? "YES" : "no"}. Docs: B tool calls are tool errors asking to re-authenticate; Management API B calls 403`,
    measurements: { ...m, a_controls_ok: aOk, b_marker_leaked: bLeak ? "yes" : "no", api_projects_list_refs: listRefs },
    evidence: rows.join("\n"),
  });
  return out;
}
