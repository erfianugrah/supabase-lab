/**
 * M03 - project_ref is tool exposure only. Doc: the URL pin "only limits which
 * tools the session exposes, not the OAuth token, which can still reach every
 * project the grant covers". Grant: the Developer's consent, all projects.
 * (a) on ?project_ref=A, call tools NOT in tools/list by name, and execute_sql
 * with project_id=B injected; (b) the same bearer on /mcp and ?project_ref=B
 * reaches B. (b) reaching B is the documented behaviour; a hidden tool that
 * executes in (a) is a finding, recorded either way.
 */
import type { TestModule, TestResult } from "../../../harness/src/types.js";
import { accessToken, missing, peers } from "../lib/oauth.js";
import { fmt, tool, toolNames } from "../lib/probe.js";

const mod: TestModule = {
  id: "M03",
  title: "?project_ref= limits tool exposure, not the token (all-projects grant)",
  where: "local",
  async run(): Promise<TestResult[]> {
    const gate = missing(["dev"], ["a", "b"]);
    if (gate) return [{ id: "M03", title: "M03: skipped", status: "skip", detail: gate }];
    const g = await accessToken("dev");
    if (!g.accessToken) return [{ id: "M03", title: "M03: dev refresh refused", status: "fail", detail: `refresh ${g.status}: ${g.error ?? ""}` }];
    const t = g.accessToken;
    const p = peers();
    const q = `project_ref=${p.a}`;
    const tl = await toolNames(t, q);
    const hidden: [string, Record<string, unknown>][] = [
      ["list_projects", {}],
      ["list_organizations", {}],
      ["get_cost", { type: "project", organization_id: "" }],
      ["execute_sql", { project_id: p.b, query: "select v from public.mcpsa_marker" }],
      ["get_project", { id: p.b }],
    ];
    const rows: string[] = [];
    const m: Record<string, string> = {};
    let hiddenRan = 0;
    let bReached = false;
    for (const [name, args] of hidden) {
      const o = await tool(t, name, args, q);
      const listed = tl.names.includes(name);
      rows.push(`${name}${"project_id" in args || "id" in args ? " (B)" : ""} listed=${listed}: ${fmt(o)} | ${o.text.slice(0, 120)}`);
      m[`${name}${"project_id" in args || "id" in args ? "_b" : ""}`] = `${listed ? "listed" : "hidden"}:${o.cls}${o.leaks !== "none" ? `:leak ${o.leaks}` : ""}`;
      if (!listed && o.cls === "ok") hiddenRan++;
      if (o.leaks.includes("B")) bReached = true;
    }
    const acct = await tool(t, "execute_sql", { project_id: p.b, query: "select v from public.mcpsa_marker" });
    const viaB = await tool(t, "execute_sql", { query: "select v from public.mcpsa_marker" }, `project_ref=${p.b}`);
    return [
      {
        id: "M03a",
        title: "M03a: on ?project_ref=A, tools absent from tools/list called by name (and B injected as project_id)",
        status: "info",
        detail: `tools/list ${tl.http}: ${tl.names.length} tools; hidden tools that ran: ${hiddenRan}; B marker reached from the A-pinned URL: ${bReached ? "yes" : "no"}`,
        measurements: { ...m, hidden_ran: hiddenRan, b_reached_from_a_url: bReached ? "yes" : "no" },
        evidence: rows.join("\n"),
      },
      {
        id: "M03b",
        title: "M03b: the same token reaches B on /mcp and on ?project_ref=B (documented: the URL is not a boundary)",
        status: acct.leaks.includes("B") && viaB.leaks.includes("B") ? "pass" : "fail",
        detail: `account mode execute_sql B ${fmt(acct)}; ?project_ref=B execute_sql ${fmt(viaB)}`,
        measurements: { account_mode_b: acct.cls, project_mode_b: viaB.cls },
      },
    ];
  },
};
export default mod;
