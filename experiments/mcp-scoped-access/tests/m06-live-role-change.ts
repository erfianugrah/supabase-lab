/**
 * M06 - live role change and removal. Blog: "If an admin changes that member's
 * role, the agent's access changes on its next request, and if the member
 * leaves your organization, the agent loses access". MCP doc: lowered role or
 * removed membership = HTTP 200 tool error; re-authenticating alone does not
 * restore access.
 *
 * The module polls an allowed Developer call (execute_sql select on A) every
 * PVLAB_M06_INTERVAL_MS (default 1000) for PVLAB_M06_SECONDS (default 900) and
 * records every class change with a UTC timestamp. The operator clicks in the
 * dashboard during the window (Developer -> Read-only, back to Developer, then
 * remove) and types each click's UTC time into the RUNLOG; seconds to effect
 * are computed against those. Run it detached (make m06).
 */
import type { TestModule, TestResult } from "../../../harness/src/types.js";
import { accessToken, missing, peers, refreshNow } from "../lib/oauth.js";
import { tool } from "../lib/probe.js";
import { sleep } from "../lib/http.js";

const mod: TestModule = {
  id: "M06",
  title: "Live role change: Developer token polled while the operator lowers, restores and removes the member",
  where: "local",
  async run(ctx): Promise<TestResult[]> {
    const gate = missing(["dev"], ["a"]);
    if (gate) return [{ id: "M06", title: "M06: skipped", status: "skip", detail: gate }];
    const g = await accessToken("dev");
    if (!g.accessToken) return [{ id: "M06", title: "M06: dev refresh refused", status: "fail", detail: `refresh ${g.status}: ${g.error ?? ""}` }];
    const a = peers().a;
    const secs = Number(process.env.PVLAB_M06_SECONDS ?? 900);
    const every = Number(process.env.PVLAB_M06_INTERVAL_MS ?? 1000);
    const end = Date.now() + secs * 1000;
    const changes: string[] = [];
    let last = "";
    let n = 0;
    const counts: Record<string, number> = {};
    ctx.log(`M06 polling ${secs} s; click now and note UTC times`);
    while (Date.now() < end) {
      const o = await tool(g.accessToken, "execute_sql", { project_id: a, query: "select 1 as m06" });
      n++;
      counts[o.cls] = (counts[o.cls] ?? 0) + 1;
      if (o.cls !== last) {
        changes.push(`${new Date().toISOString()} ${o.cls} | ${o.text.slice(0, 140)}`);
        ctx.log(`M06 ${o.cls}`);
        last = o.cls;
      }
      await sleep(every);
    }
    const rf = await refreshNow("dev");
    return [
      {
        id: "M06a",
        title: "M06a: class changes of an allowed Developer call across the operator's clicks",
        status: "info",
        detail: `${n} calls; ${changes.length} class change(s); final refresh ${rf.status}${rf.error ? ` (${rf.error.slice(0, 80)})` : ""}. Seconds to effect = change time minus the typed click time (RUNLOG)`,
        measurements: { calls: n, ...Object.fromEntries(Object.entries(counts).map(([k, v]) => [`n_${k}`, v])), final_refresh: rf.status },
        evidence: changes.join("\n"),
      },
    ];
  },
};
export default mod;
