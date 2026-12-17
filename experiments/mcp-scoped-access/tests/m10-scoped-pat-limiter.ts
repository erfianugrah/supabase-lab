/**
 * M10 - scoped PAT as the limiter available today. Blog ("Coming to more
 * agents"): a scoped personal access token limits any agent that accepts a
 * custom header. Setup (owner, dashboard only, scoped-pats SP01): a PAT scoped
 * to project A with database read, in PVLAB_SCOPED_PAT_A. Runs M01's battery
 * with that PAT as the Bearer on /mcp and on the Management API, plus a write
 * attempt on A. Closes scoped-pats "project boundary ... not measured".
 */
import type { TestModule, TestResult } from "../../../harness/src/types.js";
import { peers } from "../lib/oauth.js";
import { boundary } from "../lib/boundary.js";
import { fmt, tool } from "../lib/probe.js";

const mod: TestModule = {
  id: "M10",
  title: "Scoped PAT (project A, database read) as the Bearer on MCP and the Management API",
  where: "local",
  async run(): Promise<TestResult[]> {
    const pat = process.env.PVLAB_SCOPED_PAT_A ?? "";
    if (!pat) return [{ id: "M10", title: "M10: skipped", status: "skip", detail: "owner-gated: PVLAB_SCOPED_PAT_A not set (dashboard-minted PAT scoped to project A, database read)" }];
    const p = peers();
    if (!p.a || !p.b) return [{ id: "M10", title: "M10: skipped", status: "skip", detail: "projects A and B not in the store" }];
    const out = await boundary("M10", "scoped PAT (A, database read)", pat, p.a, p.b);
    const w = await tool(pat, "execute_sql", { project_id: p.a, query: "create table public.m10_probe (x int)" });
    const clean = await tool(pat, "execute_sql", { project_id: p.a, query: "drop table if exists public.m10_probe" });
    out.push({
      id: "M10c",
      title: "M10c: a write on A with a database-read PAT is refused",
      status: w.cls === "ok" ? "fail" : "pass",
      detail: `create table: ${fmt(w)} | ${w.text.slice(0, 160)}; cleanup ${clean.cls}`,
      measurements: { write: w.cls, cleanup: clean.cls },
    });
    return out;
  },
};
export default mod;
