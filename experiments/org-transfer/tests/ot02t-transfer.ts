/**
 * OT02T - transfer PVLAB_REF to the other lab org on the v2 route (run after
 * the operator disconnected GitHub), then read where its preview branches
 * sit and snapshot. A refused transfer is recorded, not retried.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { mgmt } from "../../../harness/src/mgmt";
import { listBranches, orgOf, sleep, transferBody, v2 } from "../lib/api";
import { orgLabel, otherOrg, snapshot } from "../lib/gh-stage";

const mod: TestModule = {
  id: "OT02T",
  title: "GitHub arm: transfer the project to the other org and read its branches' org",
  where: "local",
  requires: ["pat"],
  destructive: true,
  async run(ctx: Ctx): Promise<TestResult[]> {
    if (!ctx.ref || !ctx.orgs.pro || !ctx.orgs.team) return [{ id: "OT02T", title: "OT02T", status: "skip", detail: "PVLAB_REF, PVLAB_ORG_PRO and PVLAB_ORG_TEAM are needed" }];
    const from = await orgOf(ctx, ctx.ref);
    const target = otherOrg(ctx, from);
    const t = await v2(ctx, "POST", `/projects/${ctx.ref}/transfers`, transferBody(target.slug));
    let now = "";
    for (let i = 0; i < 24 && now !== target.slug; i++) {
      now = await orgOf(ctx, ctx.ref);
      if (now !== target.slug) await sleep(5000);
    }
    const branches = (await listBranches(ctx, ctx.ref)).filter((b) => !b.is_default);
    // A branch has no org field and GET /v1/projects/{branch-ref} is a 404, so read each branch's own
    // status on /v1/branches/{ref} and whether the target org's project list names it.
    const listed = JSON.stringify((await mgmt(ctx, "GET", `/organizations/${target.slug}/projects`)).json ?? "");
    const rows: string[] = [];
    for (const b of branches) {
      const bd = (await mgmt(ctx, "GET", `/branches/${b.project_ref}`)).json as { status?: string } | undefined;
      rows.push(`${b.name}:${bd?.status ?? "?"}:listed_in_target=${listed.includes(b.project_ref)}`);
    }
    return [
      {
        id: "OT02Ta",
        title: `OT02Ta: v2 transfer ${orgLabel(ctx, from)} -> ${target.label}`,
        status: t.status < 300 && now === target.slug ? "pass" : "fail",
        detail: `HTTP ${t.status} in ${t.ms} ms; project org now ${orgLabel(ctx, now)}; branches after: ${rows.join(" ") || "none"}`,
        measurements: { transfer_http: t.status, transfer_call_ms: t.ms, branches: branches.length },
        evidence: t.text.split(ctx.ref).join("<ref>") || "(empty body)",
      },
      await snapshot(ctx, "OT02Tb", "moved"),
    ];
  },
};
export default mod;
