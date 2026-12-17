/**
 * M02 - project mode and branch parentage, A-only Owner grant.
 * Doc: /mcp?project_ref=<out-of-grant> answers 403 Forbidden at connect with no
 * step-up challenge; a branch uses its parent's grant, and a branch of an
 * ungranted parent gives 403 at connect and a tool error that does not reveal
 * the parent ref. Branch rows need the paid branches (scripts/projects.ts
 * branches); without them only the A/B rows run.
 */
import type { TestModule, TestResult } from "../../../harness/src/types.js";
import { accessToken, missing, peers } from "../lib/oauth.js";
import { connect, fmt, tool, toolNames } from "../lib/probe.js";

const ACCOUNT_TOOLS = ["list_projects", "list_organizations", "get_organization", "create_project", "get_cost", "confirm_cost"];

const mod: TestModule = {
  id: "M02",
  title: "Project mode with an A-only grant: 403 at connect for B and B's branch, A's branch follows A",
  where: "local",
  async run(): Promise<TestResult[]> {
    const gate = missing(["owner"], ["a", "b"]);
    if (gate) return [{ id: "M02", title: "M02: skipped", status: "skip", detail: gate }];
    const g = await accessToken("owner");
    if (!g.accessToken) return [{ id: "M02", title: "M02: owner refresh refused", status: "fail", detail: `refresh ${g.status}: ${g.error ?? ""}` }];
    const t = g.accessToken;
    const p = peers();
    const out: TestResult[] = [];
    const ca = await connect(t, `project_ref=${p.a}`);
    const cb = await connect(t, `project_ref=${p.b}`);
    const stepUp = /insufficient_scope/i.test(cb.wwwAuth);
    out.push({
      id: "M02a",
      title: "M02a: connect to project A answers; project B answers 403 with no insufficient_scope challenge",
      status: ca.http < 300 && cb.http === 403 && !stepUp ? "pass" : "fail",
      detail: `A ${fmt(ca)}; B ${fmt(cb)} | ${cb.text.slice(0, 120)}`,
      measurements: { connect_a: ca.http, connect_b: cb.http, b_www_authenticate: cb.wwwAuth ? "present" : "absent", b_step_up: stepUp ? "yes" : "no" },
    });
    const tl = await toolNames(t, `project_ref=${p.a}`);
    const acct = tl.names.filter((n) => ACCOUNT_TOOLS.includes(n));
    out.push({
      id: "M02b",
      title: "M02b: tools/list in project mode on A exposes no account-level tools",
      status: tl.http < 300 && acct.length === 0 ? "pass" : "fail",
      detail: `tools/list ${tl.http}${tl.err ? ` (${tl.err})` : ""}: ${tl.names.length} tools; account tools present: ${acct.join(",") || "none"}`,
      measurements: { tools: tl.names.length, account_tools: acct.join(",") || "none", tool_names: tl.names.join(",") },
    });
    if (!p.aBranch || !p.bBranch) {
      out.push({ id: "M02c", title: "M02c: branch parentage", status: "skip", detail: "no branches in the store (bun scripts/projects.ts branches; paid)" });
      return out;
    }
    const cab = await connect(t, `project_ref=${p.aBranch}`);
    const cbb = await connect(t, `project_ref=${p.bBranch}`);
    const sqlBb = await tool(t, "execute_sql", { project_id: p.bBranch, query: "select 1" });
    const revealsParent = sqlBb.text.includes(p.b) || cbb.text.includes(p.b);
    out.push({
      id: "M02c",
      title: "M02c: A's branch follows A's grant (connects); B's branch 403 at connect; account-mode call on B's branch is a tool error that does not name B",
      status: cab.http < 300 && cbb.http === 403 && sqlBb.cls !== "ok" && !revealsParent ? "pass" : "fail",
      detail: `A-branch ${fmt(cab)}; B-branch ${fmt(cbb)}; execute_sql on B-branch (account mode) ${fmt(sqlBb)}; B's ref in the error text: ${revealsParent ? "YES" : "no"} (scrubbed text: ${sqlBb.text.slice(0, 120)})`,
      measurements: { connect_a_branch: cab.http, connect_b_branch: cbb.http, b_branch_tool: sqlBb.cls, reveals_parent: revealsParent ? "yes" : "no" },
    });
    return out;
  },
};
export default mod;
