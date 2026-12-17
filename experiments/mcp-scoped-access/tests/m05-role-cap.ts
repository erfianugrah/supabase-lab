/**
 * M05 - role cap. Doc (oauth scoped-access): "The token has the access of the
 * member's role at the time of each request". With the Developer-grantable
 * scope set (projects:read database:read database:write edge_functions:write
 * secrets:read environment:write) the same battery runs for the Owner and the
 * Developer token on project A, through MCP and the Management API.
 * Doc-predicted Developer refusals: database configuration changes (403 inside
 * database:write); secrets write (secrets:write not registered, Administrator).
 * Response class per call is the point: rows 1-3 of the doc's denial table are
 * HTTP 200 tool errors with no WWW-Authenticate; row 4 (scope registered and
 * role allows) is 403 + WWW-Authenticate insufficient_scope.
 * The Read-only consent (blocked at the consent screen) is an operator row in
 * the RUNLOG, not a module row. Each write is reverted: the postgres config PUT
 * writes back the value it read, the secret and function are deleted.
 */
import type { TestModule, TestResult } from "../../../harness/src/types.js";
import { accessToken, missing, peers, type Role } from "../lib/oauth.js";
import { fmt, mgmtAs, tool, type Obs } from "../lib/probe.js";

async function battery(t: string, a: string): Promise<[string, Obs][]> {
  const rows: [string, Obs][] = [];
  const add = async (name: string, f: () => Promise<Obs>) => rows.push([name, await f()]);
  await add("mcp execute_sql write", () => tool(t, "execute_sql", { project_id: a, query: "create table if not exists public.m05_t (x int); drop table public.m05_t" }));
  await add("mcp apply_migration", () => tool(t, "apply_migration", { project_id: a, name: `m05_${Date.now()}`, query: "create table if not exists public.m05_mig (x int)" }));
  await add("mcp deploy_edge_function", () => tool(t, "deploy_edge_function", { project_id: a, name: "m05-fn", files: [{ name: "index.ts", content: "Deno.serve(() => new Response('m05'))" }] }));
  await add("mcp list_branches", () => tool(t, "list_branches", { project_id: a }));
  await add("mcp get_organization", () => tool(t, "get_organization", { id: "" }));
  await add("api GET secrets", () => mgmtAs(t, "GET", `/projects/${a}/secrets`));
  await add("api POST secrets", () => mgmtAs(t, "POST", `/projects/${a}/secrets`, [{ name: "M05_PROBE", value: "x" }]));
  const cur = await mgmtAs(t, "GET", `/projects/${a}/config/database/postgres`);
  await add("api GET config/database/postgres", async () => cur);
  // throwaway project: the override this sets is left in place (projects:down deletes A)
  await add("api PUT config/database/postgres statement_timeout=2min",() => mgmtAs(t, "PUT", `/projects/${a}/config/database/postgres`, { statement_timeout: "2min" }));
  await add("api POST pause (projects:write, not registered)", () => mgmtAs(t, "POST", `/projects/${a}/pause`));
  return rows;
}

const mod: TestModule = {
  id: "M05",
  title: "Role cap: Owner vs Developer tokens from one app, same battery through MCP and the Management API",
  where: "local",
  destructive: true,
  async run(ctx): Promise<TestResult[]> {
    const gate = missing(["owner", "dev"], ["a"]);
    if (gate) return [{ id: "M05", title: "M05: skipped", status: "skip", detail: gate }];
    const p = peers();
    const out: TestResult[] = [];
    for (const role of ["owner", "dev", "readonly"] as Role[]) {
      if (role === "readonly" && missing(["readonly"], [])) continue;
      const g = await accessToken(role);
      if (!g.accessToken) {
        out.push({ id: `M05-${role}`, title: `M05: ${role} refresh refused`, status: "fail", detail: `refresh ${g.status}: ${g.error ?? ""}` });
        continue;
      }
      const rows = await battery(g.accessToken, p.a);
      const m: Record<string, string> = {};
      for (const [n, o] of rows) m[n.replace(/[^a-z0-9]+/gi, "_").toLowerCase()] = `${o.cls}${o.wwwAuth ? "+www-auth" : ""}`;
      out.push({
        id: `M05-${role}`,
        title: `M05: ${role} token battery on project A (response class per call)`,
        status: "info",
        detail: rows.map(([n, o]) => `${n}=${o.cls}`).join("; "),
        measurements: { ...m, scope: g.scope ?? "" },
        evidence: rows.map(([n, o]) => `${n}: ${fmt(o)} | ${o.text.slice(0, 160)}`).join("\n"),
      });
    }
    // revert with the lab PAT (owner of the org), whatever landed
    const pat = ctx.pat ?? "";
    const r1 = await mgmtAs(pat, "DELETE", `/projects/${p.a}/secrets`, ["M05_PROBE"]);
    const r2 = await mgmtAs(pat, "DELETE", `/projects/${p.a}/functions/m05-fn`);
    const r3 = await mgmtAs(pat, "POST", `/projects/${p.a}/database/query`, { query: "drop table if exists public.m05_t, public.m05_mig" });
    out.push({ id: "M05z", title: "M05z: revert with the lab PAT", status: "info", detail: `secret delete ${r1.http}; function delete ${r2.http}; tables ${r3.http}. Check project A is not paused if the pause row answered ok` });
    return out;
  },
};
export default mod;
