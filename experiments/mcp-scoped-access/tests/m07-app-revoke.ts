/**
 * M07 - app revoke. Doc (manage-app-access): revoking the app ends every
 * grant; "members lose access on the app's next request". byo-oauth O01e
 * measured only the refresh (404 at 0 s); this arm holds ACCESS tokens.
 * Owner and Developer tokens poll execute_sql through MCP and GET
 * /v1/projects/{A} through the Management API every PVLAB_M07_INTERVAL_MS
 * (default 1000) for PVLAB_M07_SECONDS (default 600); the operator revokes
 * the app in Organization settings > OAuth Apps during the window and types
 * the UTC time. Then one refresh per role. DESTRUCTIVE for the sitting: the
 * stored refresh tokens die; run it last.
 */
import type { TestModule, TestResult } from "../../../harness/src/types.js";
import { accessToken, missing, peers, refreshNow, type Role } from "../lib/oauth.js";
import { mgmtAs, tool } from "../lib/probe.js";
import { sleep } from "../lib/http.js";

const mod: TestModule = {
  id: "M07",
  title: "App revoke: held access tokens through MCP and the Management API, then refresh",
  where: "local",
  destructive: true,
  async run(ctx): Promise<TestResult[]> {
    const gate = missing(["owner", "dev"], ["a"]);
    if (gate) return [{ id: "M07", title: "M07: skipped", status: "skip", detail: gate }];
    const a = peers().a;
    const toks: [Role, string][] = [];
    for (const r of ["owner", "dev"] as Role[]) {
      const g = await accessToken(r);
      if (g.accessToken) toks.push([r, g.accessToken]);
    }
    const secs = Number(process.env.PVLAB_M07_SECONDS ?? 600);
    const every = Number(process.env.PVLAB_M07_INTERVAL_MS ?? 1000);
    const end = Date.now() + secs * 1000;
    const last: Record<string, string> = {};
    const changes: string[] = [];
    ctx.log(`M07 polling ${secs} s; revoke the app now and note the UTC time`);
    while (Date.now() < end) {
      for (const [r, t] of toks) {
        const m = await tool(t, "execute_sql", { project_id: a, query: "select 1 as m07" });
        const api = await mgmtAs(t, "GET", `/projects/${a}`);
        for (const [k, o] of [[`${r}/mcp`, m], [`${r}/api`, api]] as const) {
          if (o.cls !== last[k]) {
            changes.push(`${new Date().toISOString()} ${k} ${o.cls}${o.wwwAuth ? " +www-auth" : ""} | ${o.text.slice(0, 120)}`);
            last[k] = o.cls;
          }
        }
      }
      await sleep(every);
    }
    const ref: string[] = [];
    for (const [r] of toks) {
      const g = await refreshNow(r);
      ref.push(`${r} refresh ${g.status}${g.error ? ` (${g.error.slice(0, 80)})` : ""}`);
    }
    return [
      {
        id: "M07a",
        title: "M07a: class changes of held access tokens across the revoke, then one refresh per role",
        status: "info",
        detail: `${changes.length} change(s); ${ref.join("; ")}. Seconds to refusal = change time minus the typed revoke time (RUNLOG)`,
        measurements: Object.fromEntries(Object.entries(last).map(([k, v]) => [`final_${k.replace("/", "_")}`, v])),
        evidence: changes.join("\n"),
      },
    ];
  },
};
export default mod;
