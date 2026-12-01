/**
 * T19 - the order in which the AWS account association can come off: detach
 * before remove.
 *
 * Run 9 (RUNLOG 2026-08-07) showed the platform REFUSES to remove the AWS
 * account while a consumer attachment (the VPC endpoint, or a Lattice resource
 * association) still references the resource configuration, so the abrupt cut
 * the first version of this test waited for (clients breaking on removal) is
 * unreachable. This version records the ordering instead.
 *
 * Cannot be automated end to end: the /platform routes reject PATs, so the
 * removal is a dashboard action, and detaching is a tofu destroy of the
 * endpoint (and of the service-network association when it is enabled). The
 * test is the read-only half: it samples the RAM share, the lab VPC's
 * Resource endpoints and the Lattice resource associations together, and
 * `orderT19` (lib/t19-ordering.ts) reads the timeline. Operator sequence:
 *
 *   1. with everything attached, try to remove the AWS account in the dashboard
 *      and copy the refusal text into the RUNLOG (the test cannot see it; it
 *      sees that the share stays ACTIVE);
 *   2. detach the endpoint and the association;
 *   3. remove the AWS account again.
 *
 * Pass = the share left ACTIVE only after the last attachment was gone; fail =
 * it left while one was still present. The Lattice list is not filtered to
 * this lab's resource configuration (unchecked whether the AWS account holds
 * others), so another association there keeps the test from passing.
 *
 * Set PVLAB_EXPECT_MANUAL_DELETE=1 to arm it; otherwise it skips rather than
 * sitting in a polling loop nobody is watching. PVLAB_T19_WINDOW_S sets the
 * window (default 1800 s); the loop ends at the first sample where the share
 * is no longer ACTIVE.
 *
 * DESTRUCTIVE: the operator removes the association during the run.
 */
import { $ } from "bun";
import type { Ctx, TestModule } from "../../../harness/src/types";
import { invokeProbe } from "../lib/lambda-probe";
import { liveAttachments, orderT19, type Sample } from "../lib/t19-ordering";

const WINDOW_MS = (Number(process.env.PVLAB_T19_WINDOW_S) || 1800) * 1000;
const POLL_MS = 10_000;

/** One read-only AWS CLI call; stdout when it succeeded, null when it did not (never a guess). */
async function aws(args: string[]): Promise<string | null> {
  const p = await $`aws ${args}`
    .env({ ...process.env, AWS_ACCESS_KEY_ID: "", AWS_SECRET_ACCESS_KEY: "" })
    .quiet()
    .nothrow();
  return p.exitCode === 0 ? p.stdout.toString().trim() : null;
}

/** ACTIVE, or whatever else AWS prints once the share is gone ("None" for no match); null only when the call failed. */
async function shareStatus(ctx: Ctx): Promise<string | null> {
  const out = await aws([
    "ram", "get-resource-shares", "--resource-owner", "OTHER-ACCOUNTS", "--region", ctx.region,
    "--query", `resourceShares[?contains(name, '${ctx.ref}')].status | [0]`, "--output", "text",
  ]);
  return out === null ? null : out || "None";
}

/** The lab VPC, found the way the Makefile's reap-enis does: by its Name tag. */
async function labVpc(ctx: Ctx): Promise<string | null> {
  const id = await aws(["ec2", "describe-vpcs", "--region", ctx.region, "--filters", "Name=tag:Name,Values=supabase-lab", "--query", "Vpcs[0].VpcId", "--output", "text"]);
  return id && id !== "None" ? id : null;
}

async function jsonList(args: string[]): Promise<string[] | null> {
  const out = await aws([...args, "--output", "json"]);
  if (out === null) return null;
  try {
    const v = JSON.parse(out) as unknown;
    return Array.isArray(v) ? v.map(String) : null;
  } catch {
    return null;
  }
}

async function sample(ctx: Ctx, vpc: string, t0: number): Promise<Sample> {
  const [share, endpoints, associations] = await Promise.all([
    shareStatus(ctx),
    jsonList(["ec2", "describe-vpc-endpoints", "--region", ctx.region, "--filters", `Name=vpc-id,Values=${vpc}`, "Name=vpc-endpoint-type,Values=Resource", "--query", "VpcEndpoints[].State"]),
    jsonList(["vpc-lattice", "list-service-network-resource-associations", "--region", ctx.region, "--query", "items[].status"]),
  ]);
  return { t: Math.round((Date.now() - t0) / 1000), share, endpoints: endpoints && liveAttachments(endpoints), associations };
}

/**
 * Probe from INSIDE the VPC. The first version connected from the
 * orchestrator, which cannot reach a private endpoint at all: db_ok was false
 * from the first tick and the test still concluded "clients broke".
 */
async function dbOk(ctx: Ctx): Promise<boolean> {
  return (await invokeProbe(ctx.region, { port: 5432 })).all_ok === true;
}

const mod: TestModule = {
  id: "T19",
  title: "Association DELETE - detach before remove",
  where: "local",
  requires: ["db", "endpoint", "lambda"],
  destructive: true,
  async run(ctx) {
    if (process.env.PVLAB_EXPECT_MANUAL_DELETE !== "1") {
      return {
        id: "T19",
        title: mod.title,
        status: "skip",
        detail:
          "needs a dashboard removal (the /platform API rejects PATs); set PVLAB_EXPECT_MANUAL_DELETE=1 and follow the prompts: try to remove the AWS account while attached, detach, remove it again",
      };
    }

    // BASELINE GATE - the attached state has to be a working one before it is called attached.
    if (!(await dbOk(ctx))) {
      return {
        id: "T19",
        title: mod.title,
        status: "skip",
        detail: "baseline in-VPC probe failed before any removal - no control, no conclusion",
      };
    }
    const vpc = await labVpc(ctx);
    if (!vpc) {
      return { id: "T19", title: mod.title, status: "skip", detail: "lab VPC (Name tag supabase-lab) not found, so the endpoints cannot be read" };
    }
    ctx.log(">>> 1. With the endpoint attached, try to remove the AWS account in Settings > Integrations > AWS PrivateLink; note the refusal text. <<<");
    ctx.log(">>> 2. Detach: destroy the endpoint (and the service-network association if enabled). 3. Remove the AWS account again. <<<");

    const t0 = Date.now();
    const samples: Sample[] = [];
    while (Date.now() - t0 < WINDOW_MS) {
      const s = await sample(ctx, vpc, t0);
      samples.push(s);
      ctx.log(`${s.t}s share=${s.share} endpoints=${s.endpoints?.join(",") ?? "?"} associations=${s.associations?.join(",") ?? "?"}`);
      // Stop once the share has been seen not ACTIVE (a failed read is null, not a revocation).
      if (s.share !== null && !/^active$/i.test(s.share)) break;
      await Bun.sleep(POLL_MS);
    }

    const v = orderT19(samples);
    return {
      id: "T19",
      title: mod.title,
      status: v.status,
      detail: v.detail,
      measurements: v.measurements,
      evidence: samples.map((s) => `${s.t}s share=${s.share} endpoints=${s.endpoints?.join(",") ?? "?"} associations=${s.associations?.join(",") ?? "?"}`).join("\n"),
    };
  },
};
export default mod;
