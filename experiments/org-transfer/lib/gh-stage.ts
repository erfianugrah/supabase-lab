/**
 * OT02 plumbing: the GitHub-connected arm runs in operator stages (connect,
 * disconnect and reconnect are dashboard-only), so each stage is a module run
 * on its own against PVLAB_REF with PVLAB_ENDPOINT_REPO and OT02_STAGE as the
 * label. This file holds what the stage modules share: the snapshot.
 */
import { connections } from "../../github-branching/lib/gh";
import type { Ctx, TestResult } from "../../../harness/src/types";
import { listBranches, orgOf, preview } from "./api";
import { digest } from "./ot";

export const GIT_BRANCH = "ot02-feature";
export const WORKDIR = "apps/a";

export function otherOrg(ctx: Ctx, current: string): { slug: string; label: string } {
  const pro = ctx.orgs.pro ?? "";
  const team = ctx.orgs.team ?? "";
  return current === pro ? { slug: team, label: "team" } : { slug: pro, label: "pro" };
}

export function orgLabel(ctx: Ctx, slug: string): string {
  if (slug === ctx.orgs.pro) return "pro";
  if (slug === ctx.orgs.team) return "team";
  return "other";
}

/** Connection, branches and a preview to the other org, as one result row. */
export async function snapshot(ctx: Ctx, id: string, stage: string): Promise<TestResult> {
  const ref = ctx.ref;
  const org = await orgOf(ctx, ref);
  const conns = await connections(ctx, org);
  const conn = conns.rows.find((c) => c.project_ref === ref);
  const branches = (await listBranches(ctx, ref)).filter((b) => !b.is_default);
  const feature = branches.filter((b) => b.git_branch === GIT_BRANCH || b.name === GIT_BRANCH);
  const target = otherOrg(ctx, org);
  const p = await preview(ctx, ref, target.slug);
  const branchList = branches.map((b) => `${b.name}(git=${b.git_branch ?? "-"},pr=${b.pr_number ?? "-"},${b.status},ref#${digest(b.project_ref)})`).join(" ");
  return {
    id,
    title: `${id}: state at stage '${stage}'`,
    status: "info",
    detail: `org=${orgLabel(ctx, org)}; GitHub connection ${conn ? `present (workdir=${conn.workdir}, auto_branching=${conn.new_branch_per_pr})` : "absent"} (v2 connections HTTP ${conns.status}); branches: ${branchList || "none"}; preview -> ${target.label}: HTTP ${p.status} valid=${p.valid} errors=${p.errors} warnings=${p.warnings}`,
    measurements: {
      stage,
      org: orgLabel(ctx, org),
      github_connected: String(Boolean(conn)),
      branches: branches.length,
      feature_branches: feature.length,
      feature_ref_digest: feature.map((b) => digest(b.project_ref)).join(",") || "none",
      preview_valid: String(p.valid),
      preview_errors: p.errors,
      preview_warnings: p.warnings,
    },
  };
}
