/**
 * OT02 - state snapshot for the GitHub-connected arm, run after every operator
 * stage (OT02_STAGE names it: connected, pr-open, disconnected, moved,
 * reconnected, pushed). Read-only: connection on PVLAB_REF, its preview
 * branches (git branch, PR number, status, digested ref), and a v2 preview to
 * the other lab org with its error keys.
 *
 * The question it settles across stages, from supabase/platform@a1be7ac:
 * a GitHub connection is a transfer error (ERR_ACTIVE_GITHUB_CONNECTION_ON_SOURCE_PROJECT);
 * deleting the connection changes only that row, so the PR's branch stays;
 * the branch moves with the project; after a reconnect, the next push to the
 * PR finds the branch by git branch name instead of creating a second one.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { snapshot } from "../lib/gh-stage";

const mod: TestModule = {
  id: "OT02",
  title: "GitHub arm: connection, branches and transfer preview at one operator stage",
  where: "local",
  requires: ["pat"],
  async run(ctx: Ctx): Promise<TestResult> {
    if (!ctx.ref || !ctx.orgs.pro || !ctx.orgs.team) return { id: "OT02", title: "OT02", status: "skip", detail: "PVLAB_REF, PVLAB_ORG_PRO and PVLAB_ORG_TEAM are needed" };
    return snapshot(ctx, "OT02", process.env.OT02_STAGE || "unlabelled");
  },
};
export default mod;
