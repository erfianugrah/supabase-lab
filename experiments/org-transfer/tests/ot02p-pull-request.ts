/**
 * OT02P - open (or, with OT02_PUSH=1, add a commit to) the probe pull request
 * on PVLAB_ENDPOINT_REPO, then wait up to six minutes for the connected
 * project's preview branch for that git branch, and snapshot.
 *
 * First run: branch `ot02-feature` off `main` with one migration under the
 * connected workdir, PR opened. OT02_PUSH=1 run (after the reconnect): one
 * more migration on the same git branch, no new PR. The snapshot's
 * feature_branches and feature_ref_digest are what the stages compare.
 */
import { branchWithFiles, ghApi, headSha, openPr } from "../../github-branching/lib/gh";
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { listBranches, sleep } from "../lib/api";
import { GIT_BRANCH, WORKDIR, snapshot } from "../lib/gh-stage";

function pushCommit(repo: string, branch: string, path: string, content: string, message: string): boolean {
  const base = headSha(repo, branch);
  if (!base) return false;
  const c = ghApi("GET", `repos/${repo}/git/commits/${base}`).json as { tree: { sha: string } };
  const tree = ghApi("POST", `repos/${repo}/git/trees`, { base_tree: c.tree.sha, tree: [{ path, mode: "100644", type: "blob", content }] });
  if (!tree.ok) return false;
  const commit = ghApi("POST", `repos/${repo}/git/commits`, { message, tree: (tree.json as { sha: string }).sha, parents: [base] });
  if (!commit.ok) return false;
  return ghApi("PATCH", `repos/${repo}/git/refs/heads/${branch}`, { sha: (commit.json as { sha: string }).sha }).ok;
}

const mod: TestModule = {
  id: "OT02P",
  title: "GitHub arm: open the probe PR (or push to it) and wait for its preview branch",
  where: "local",
  requires: ["pat"],
  destructive: true,
  async run(ctx: Ctx): Promise<TestResult[]> {
    const repo = ctx.endpoints.repo ?? "";
    if (!ctx.ref || !repo) return [{ id: "OT02P", title: "OT02P", status: "skip", detail: "PVLAB_REF and PVLAB_ENDPOINT_REPO are needed" }];
    const push = process.env.OT02_PUSH === "1";
    const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
    const file = `${WORKDIR}/supabase/migrations/${stamp}_ot02_${push ? "push" : "open"}.sql`;
    const sqlText = `create table if not exists public.ot02_${push ? "push" : "open"}_${stamp} (id bigint primary key);\n`;
    let action = "";
    if (push) {
      action = pushCommit(repo, GIT_BRANCH, file, sqlText, "ot02: second migration after reconnect") ? "pushed a commit" : "push FAILED";
    } else {
      branchWithFiles(repo, "main", GIT_BRANCH, { [file]: sqlText }, "ot02: probe migration");
      action = `opened PR #${openPr(repo, GIT_BRANCH, "main", "ot02 probe")}`;
    }
    const before = (await listBranches(ctx, ctx.ref)).filter((b) => b.git_branch === GIT_BRANCH).length;
    let seenS: number | string = "never";
    const t0 = Date.now();
    for (let i = 0; i < 36; i++) {
      await sleep(10_000);
      const n = (await listBranches(ctx, ctx.ref)).filter((b) => b.git_branch === GIT_BRANCH && b.status !== "CREATING_PROJECT").length;
      if (n > 0 && (push || n > before)) {
        seenS = Math.round((Date.now() - t0) / 1000);
        if (push) await sleep(120_000); // a duplicate would appear after the push is processed; give it time
        break;
      }
    }
    const snap = await snapshot(ctx, "OT02Pb", push ? "pushed-after-reconnect" : "pr-open");
    return [
      { id: "OT02Pa", title: `OT02Pa: ${push ? "push to" : "open"} the probe PR`, status: action.includes("FAILED") ? "fail" : "info", detail: `${action}; a branch for ${GIT_BRANCH} listed after ${seenS} s (before: ${before})` },
      snap,
    ];
  },
};
export default mod;
