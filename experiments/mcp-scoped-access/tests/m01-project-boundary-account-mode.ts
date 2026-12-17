/**
 * M01 - project boundary, account mode. The Owner's consent on the staging app
 * selected project A only ("Let them choose"). Doc claim (mcp-scoped-access
 * "Project access"): on /mcp every tool call enforces the grant; list_projects
 * returns only granted projects; Management API calls for other projects 403.
 * Adversarial: does the A-only grant reach B through any tool or route?
 *
 * Needs (local OAuth store, README "Batch 2 sitting"): client id/secret,
 * PVLAB_MCPOA_OWNER_REFRESH (consent with A only), projects A and B.
 * Read-only against both projects. Not settled here: branch parentage (M02).
 */
import type { TestModule, TestResult } from "../../../harness/src/types.js";
import { accessToken, missing, peers } from "../lib/oauth.js";
import { boundary } from "../lib/boundary.js";

const mod: TestModule = {
  id: "M01",
  title: "Scoped OAuth grant on project A only: account-mode MCP and Management API cannot reach B",
  where: "local",
  async run(): Promise<TestResult[]> {
    const gate = missing(["owner"], ["a", "b"]);
    if (gate) return [{ id: "M01", title: "M01: skipped", status: "skip", detail: gate }];
    const g = await accessToken("owner");
    if (!g.accessToken) return [{ id: "M01", title: "M01: owner refresh refused", status: "fail", detail: `refresh ${g.status}: ${g.error ?? ""}` }];
    const p = peers();
    const grant: TestResult = {
      id: "M01g",
      title: "M01g: token response shape for the A-only grant",
      status: Array.isArray(g.projectRefs) && g.projectRefs.length === 1 && g.projectRefs[0] === p.a ? "pass" : "fail",
      detail: `project_refs ${g.projectRefs === undefined ? "absent" : g.projectRefs === null ? "null (all)" : `${g.projectRefs.length} ref(s), equals [A]: ${g.projectRefs.length === 1 && g.projectRefs[0] === p.a}`}; scope "${g.scope ?? ""}"; expires_in ${g.expiresIn ?? ""}`,
      measurements: { response_keys: g.keys, scope: g.scope ?? "", expires_in: g.expiresIn ?? 0 },
    };
    return [grant, ...(await boundary("M01", "OAuth owner grant (A only)", g.accessToken, p.a, p.b))];
  },
};
export default mod;
