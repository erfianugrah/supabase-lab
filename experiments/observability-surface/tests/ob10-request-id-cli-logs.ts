/**
 * OB10 - one `sb-request-id` across the log sources, and which attribute
 * spelling finds it. OB11 - `supabase logs` (CLI v3) edges on the same project.
 *
 * Claims under test (read 2026-12-15, saved in
 * docs/research/raw/2026-12-15-lw16/):
 *  - advanced-log-filtering: the gateway unpacks `sb-request-id` into
 *    `log_attributes['request_id']`; a user is followed from `auth_logs`
 *    `log_attributes['user_id']` to the request ids.
 *  - Connected Logs blog: `log_attributes['request.sb.request_id']` (request),
 *    `['request.sb.jwt.sub']` (user), no setup needed.
 *  - CLI v3 blog: the API Gateway, Auth, Storage and Edge Functions record the id.
 *  - log field reference: `request_id` listed on every source, "not guaranteed".
 *  - cli-logs: hosted request at most 24 h, `--limit` 1-1000, `--sql` needs
 *    `--remote`, cannot combine with `--service`; `count(*)` and `select *`
 *    rejected (advanced-log-filtering).
 * Prior art: OB01 (2026-10-10) trace id on `edge_logs` only; OB03d
 * (2026-10-23) the logs endpoint clipped >24 h ranges silently, capped rows at
 * 1000, accepted `count(*)`.
 *
 * One throwaway project in the org passed as PVLAB_ORG_PRO (the Team org by
 * lab default), ap-southeast-1. Vantage: this machine. One marked request per
 * path, its `sb-request-id` response header recorded:
 *   rest-get (traceparent sent), rest-get-plain, rest-insert (signed-in user),
 *   rpc-raise (PT500), auth-signin, auth-user, storage-list, storage-public x2,
 *   fn-relay (function that calls REST with the caller's headers), rt-broadcast
 *   (REST broadcast). Pass 2 sets `log_statement = 'all'` on `authenticator`
 *   and sends three REST GETs, to see whether `postgres_logs` ever carries the id.
 *
 *   OB10-ids       the ids and statuses sent
 *   OB10-find      per request: sources and attribute keys holding its id (value scan)
 *   OB10-spelling  rows per source for request_id vs request.sb.request_id
 *   OB10-user      rows per source holding the user id, and under which keys
 *   OB10-pg        pass 2: postgres_logs rows with the id, keys of a statement row
 *   OB10-cli-parity the spelling query through `supabase logs --sql`
 *   OB11-*         CLI cells: windows, limits, select *, count(*), sources, flags
 *
 * The CLI runs with a clean environment (PATH, HOME, the PAT) from an empty
 * temp directory; one cell adds CLAUDECODE=1 to see the agent-mode output.
 *
 * DESTRUCTIVE: creates and deletes one project; about 15 minutes.
 */
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { deployViaApi } from "../../edge-function-limits/lib/ef";
import { dropProject, evidencePath, logs, makeProject, sleep, sql } from "../lib/ob";
import { bySource, firstN, parseCliOutput } from "../lib/ob10";

const BURST = Number(process.env.OB10_BURST ?? 1200);
const H = 3600_000;

const RELAY_FN = `
Deno.serve(async (req) => {
  console.log("ob10-relay in=" + (req.headers.get("sb-request-id") ?? "none"));
  const r = await fetch(Deno.env.get("SUPABASE_URL") + "/rest/v1/ob_r?select=id&limit=1", {
    headers: { apikey: req.headers.get("apikey") ?? "", authorization: req.headers.get("authorization") ?? "" },
  });
  await r.arrayBuffer();
  const seen = Object.fromEntries([...req.headers].filter(([k]) => /request|trace|baggage/.test(k)));
  return Response.json({ inner_status: r.status, inner_request_id: r.headers.get("sb-request-id"), seen });
});
`;

const clip = (s: string, ref: string, n = 240) => s.replaceAll(ref, "<ref>").replace(/\s+/g, " ").slice(0, n);
const q = (xs: string[]) => xs.map((x) => `'${x.replace(/'/g, "")}'`).join(",");

interface Sent {
  path: string;
  status: number;
  rid: string;
  t: number;
  note?: string;
}

interface CliOut {
  exit: number;
  ms: number;
  shape: string;
  rows: number;
  n: string;
  bodyKeys: string;
  stdoutBytes: number;
  stderr: string;
  stdoutHead: string;
  bySrc: string;
}

function runCli(args: string[], pat: string, dir: string, ref: string, extraEnv: Record<string, string> = {}, stdin?: string): CliOut {
  const t0 = Date.now();
  const p = Bun.spawnSync(["supabase", ...args], {
    cwd: dir,
    env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", SUPABASE_ACCESS_TOKEN: pat, NO_COLOR: "1", ...extraEnv },
    stdin: stdin !== undefined ? new TextEncoder().encode(stdin) : "ignore",
    timeout: 120_000,
  });
  const out = p.stdout.toString();
  const parsed = parseCliOutput(out);
  return {
    exit: p.exitCode ?? -1,
    ms: Date.now() - t0,
    shape: parsed.shape,
    rows: parsed.rows.length,
    n: firstN(parsed.rows),
    bodyKeys: parsed.bodyKeys,
    stdoutBytes: out.length,
    stderr: clip(p.stderr.toString(), ref, 300),
    stdoutHead: clip(out, ref, 300),
    bySrc: bySource(parsed.rows),
  };
}

const mod: TestModule = {
  id: "OB10",
  title: "sb-request-id across log sources and attribute spellings (OB10); supabase logs CLI edges (OB11)",
  where: "local",
  requires: ["pat"],
  destructive: true,
  async run(ctx: Ctx): Promise<TestResult[]> {
    if (!ctx.orgs.pro) return [{ id: "OB10", title: this.title, status: "skip", detail: "PVLAB_ORG_PRO not set (pass the Team org slug)" }];
    if (!Bun.which("supabase")) return [{ id: "OB10", title: this.title, status: "skip", detail: "supabase CLI not on PATH" }];
    const out: TestResult[] = [];
    let ref = "";
    const dir = mkdtempSync(join(tmpdir(), "ob10-cli-"));
    try {
      const ver = Bun.spawnSync(["supabase", "--version"]).stdout.toString().trim();
      const orgPlan = await (async () => {
        const r = await fetch(`https://api.supabase.com/v1/organizations/${ctx.orgs.pro}`, { headers: { Authorization: `Bearer ${ctx.pat}` } });
        return ((await r.json().catch(() => ({}))) as { plan?: string }).plan ?? "unknown";
      })();
      const proj = await makeProject(ctx, "ob10");
      ref = proj.ref;
      if (process.env.OB_REF_LOG) appendFileSync(process.env.OB_REF_LOG, `${ref} ${proj.name} created ${new Date().toISOString()}\n`);
      const pc = proj.ctx;
      const base = `https://${pc.apiHost}`;
      const anonH = { apikey: pc.anonKey!, authorization: `Bearer ${pc.anonKey}` };
      const svcH = { apikey: pc.serviceKey!, authorization: `Bearer ${pc.serviceKey}` };
      const run = Date.now().toString(36);

      const ddl = await sql(
        pc,
        "create table public.ob_r(id bigint generated always as identity primary key, owner uuid default auth.uid(), note text);" +
          "grant select, insert on table public.ob_r to anon, authenticated; alter table public.ob_r enable row level security;" +
          "create policy ob_read on public.ob_r for select to anon, authenticated using (true);" +
          "create policy ob_ins on public.ob_r for insert to authenticated with check (owner = auth.uid());" +
          "insert into public.ob_r(note) values ('seed');" +
          "create function public.ob_raise() returns void language plpgsql as $$ begin raise sqlstate 'PT500' using message = 'ob10 raise'; end $$;" +
          "grant execute on function public.ob_raise() to anon;",
      );
      if (ddl.status >= 300) throw new Error(`ddl: ${ddl.error}`);
      const dep = await deployViaApi(pc, "ob10-relay", [{ name: "index.ts", content: RELAY_FN }], { entrypoint_path: "index.ts", name: "ob10-relay", verify_jwt: false });
      if (dep.status >= 300) throw new Error(`deploy HTTP ${dep.status} ${dep.error}`);
      for (let i = 0; i < 20; i++) {
        const r = await fetch(`${base}/rest/v1/ob_r?select=id`, { headers: anonH }).catch(() => null);
        if (r?.status === 200) break;
        await sleep(3000);
      }
      for (let i = 0; i < 20; i++) {
        const r = await fetch(`${base}/functions/v1/ob10-relay`, { headers: anonH }).catch(() => null);
        if (r?.status === 200) break;
        await sleep(3000);
      }

      // OB11 volume first, so it ingests while OB10 runs
      const marker = `ob11m${run}`;
      let burstOk = 0;
      const tBurst = Date.now();
      for (let b = 0; b < Math.ceil(BURST / 30); b++) {
        const n = Math.min(30, BURST - b * 30);
        const rs = await Promise.all(
          Array.from({ length: n }, (_, j) =>
            fetch(`${base}/rest/v1/ob_r?select=id&note=eq.${marker}-${b * 30 + j}`, { headers: anonH })
              .then(async (r) => (await r.arrayBuffer(), r.status))
              .catch(() => 0),
          ),
        );
        burstOk += rs.filter((s) => s === 200).length;
      }

      // ---- OB10 requests
      const sent: Sent[] = [];
      const send = async (path: string, url: string, init: RequestInit, note?: string): Promise<Response | null> => {
        const t = Date.now();
        const r = await fetch(url, init).catch(() => null);
        sent.push({ path, status: r?.status ?? 0, rid: r?.headers.get("sb-request-id") ?? "", t, note });
        return r;
      };
      const tp = `00-${crypto.randomUUID().replace(/-/g, "")}-${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}-01`;
      await (await send("rest-get", `${base}/rest/v1/ob_r?select=id&note=eq.ob10-${run}`, { headers: { ...anonH, traceparent: tp } }))?.arrayBuffer();
      await (await send("rest-get-plain", `${base}/rest/v1/ob_r?select=id&note=eq.ob10p-${run}`, { headers: anonH }))?.arrayBuffer();

      const email = `ob10-${run}@example.com`;
      const password = `${crypto.randomUUID()}Aa1!`;
      const cu = await fetch(`${base}/auth/v1/admin/users`, { method: "POST", headers: { ...svcH, "content-type": "application/json" }, body: JSON.stringify({ email, password, email_confirm: true }) });
      const userId = String(((await cu.json().catch(() => ({}))) as { id?: string }).id ?? "");
      const si = await send("auth-signin", `${base}/auth/v1/token?grant_type=password`, { method: "POST", headers: { apikey: pc.anonKey!, "content-type": "application/json" }, body: JSON.stringify({ email, password }) });
      const token = String(((await si?.json().catch(() => ({}))) as { access_token?: string }).access_token ?? "");
      const userH = { apikey: pc.anonKey!, authorization: `Bearer ${token}` };
      await (await send("auth-user", `${base}/auth/v1/user`, { headers: userH }))?.arrayBuffer();
      await (await send("rest-insert", `${base}/rest/v1/ob_r`, { method: "POST", headers: { ...userH, "content-type": "application/json", prefer: "return=minimal" }, body: JSON.stringify({ note: `ob10i-${run}` }) }))?.arrayBuffer();
      await (await send("rpc-raise", `${base}/rest/v1/rpc/ob_raise`, { method: "POST", headers: { ...anonH, "content-type": "application/json" }, body: "{}" }))?.arrayBuffer();

      await fetch(`${base}/storage/v1/bucket`, { method: "POST", headers: { ...svcH, "content-type": "application/json" }, body: JSON.stringify({ id: "ob10", name: "ob10", public: true }) }).then((r) => r.arrayBuffer());
      await fetch(`${base}/storage/v1/object/ob10/a.txt`, { method: "POST", headers: { ...svcH, "content-type": "text/plain" }, body: `ob10 ${run}` }).then((r) => r.arrayBuffer());
      await (await send("storage-list", `${base}/storage/v1/object/list/ob10`, { method: "POST", headers: { ...svcH, "content-type": "application/json" }, body: JSON.stringify({ prefix: "" }) }))?.arrayBuffer();
      for (const k of [1, 2]) {
        const r = await send(`storage-public-${k}`, `${base}/storage/v1/object/public/ob10/a.txt`, { headers: { apikey: pc.anonKey! } });
        if (r) {
          sent[sent.length - 1]!.note = `cf-cache-status=${r.headers.get("cf-cache-status") ?? "-"}`;
          await r.arrayBuffer();
        }
      }
      const fr = await send("fn-relay", `${base}/functions/v1/ob10-relay`, { headers: anonH });
      const fj = (await fr?.json().catch(() => ({}))) as { inner_request_id?: string; inner_status?: number; seen?: Record<string, string> };
      if (fj.inner_request_id) sent.push({ path: "fn-relay-inner-rest", status: fj.inner_status ?? 0, rid: fj.inner_request_id, t: Date.now(), note: "id the function's own REST call got" });
      const fnSeen = Object.keys(fj.seen ?? {}).sort().join(",");
      await (await send("rt-broadcast", `${base}/realtime/v1/api/broadcast`, { method: "POST", headers: { ...anonH, "content-type": "application/json" }, body: JSON.stringify({ messages: [{ topic: "ob10", event: "e", payload: { run } }] }) }))?.arrayBuffer();

      out.push({
        id: "OB10-ids",
        title: "OB10: requests sent, status and sb-request-id present",
        status: "info",
        measurements: {
          cli_version: ver,
          org_plan: orgPlan,
          user_created: userId ? "yes" : "no",
          fn_received_headers: fnSeen || "none",
          ...Object.fromEntries(sent.map((s) => [s.path, `${s.status} rid=${s.rid ? "yes" : "none"}${s.note ? ` ${s.note}` : ""}`])),
        },
      });

      const ids = sent.map((s) => s.rid).filter(Boolean);
      const idList = q(ids);
      // wait: every id that came back is in edge_logs, or 6 minutes
      const tWait = Date.now();
      let edgeSeen = 0;
      while (Date.now() - tWait < 6 * 60_000) {
        await sleep(30_000);
        const r = await logs(pc, `select count(distinct log_attributes['request_id']) as n from logs where source = 'edge_logs' and log_attributes['request_id'] in (${idList})`, 1);
        edgeSeen = Number(firstN(r.rows) || 0);
        if (edgeSeen >= ids.length - 1) break;
      }

      // ---- value scan: which sources and keys hold each id
      const scan = await logs(
        pc,
        `select source, arrayFirst(x -> position(event_message, x) > 0 or arrayExists(v -> position(v, x) > 0, mapValues(log_attributes)), [${idList}]) as rid, ` +
          `arrayFilter(k -> multiSearchAny(log_attributes[k], [${idList}]), mapKeys(log_attributes)) as keys, multiSearchAny(event_message, [${idList}]) as in_msg, count() as n ` +
          `from logs where multiSearchAny(event_message, [${idList}]) or arrayExists(v -> multiSearchAny(v, [${idList}]), mapValues(log_attributes)) group by source, rid, keys, in_msg`,
        1,
      );
      const byRid = new Map<string, string[]>();
      for (const r of scan.rows as Array<{ source: string; rid: string; keys: string[]; in_msg: number; n: number }>) {
        byRid.set(r.rid, [...(byRid.get(r.rid) ?? []), `${r.source}[${r.keys.join("|")}${r.in_msg ? "|msg" : ""}]x${r.n}`]);
      }
      out.push({
        id: "OB10-find",
        title: "OB10: per request, sources and attribute keys whose value holds its sb-request-id (value scan, 1 h)",
        status: scan.error ? "fail" : "info",
        detail: scan.error || `edge_logs ids seen at wait end: ${edgeSeen} of ${ids.length}`,
        measurements: Object.fromEntries(sent.filter((s) => s.rid).map((s) => [s.path, (byRid.get(s.rid) ?? []).sort().join(" ") || "none"])),
      });

      // ---- spelling
      const SPELL = (k: string) => `select source, count() as n from logs where log_attributes['${k}'] in (${idList}) group by source`;
      const sp: Record<string, string> = {};
      for (const k of ["request_id", "request.sb.request_id", "request.headers.sb_request_id", "response.headers.sb_request_id"]) {
        const r = await logs(pc, SPELL(k), 1);
        sp[k] = r.error ? `error: ${clip(r.error, ref, 120)}` : bySource(r.rows) || "0 rows";
        await sleep(2000);
      }
      out.push({ id: "OB10-spelling", title: "OB10: rows per source matching the sent ids, by attribute name", status: "info", measurements: sp });

      // ---- user id
      if (userId) {
        const ur = await logs(
          pc,
          `select source, arrayFilter(k -> log_attributes[k] = '${userId}', mapKeys(log_attributes)) as keys, count() as n from logs ` +
            `where arrayExists(v -> v = '${userId}', mapValues(log_attributes)) or position(event_message, '${userId}') > 0 group by source, keys`,
          1,
        );
        out.push({
          id: "OB10-user",
          title: "OB10: rows per source whose attribute equals the user id, and the keys",
          status: ur.error ? "fail" : "info",
          detail: ur.error || undefined,
          measurements: Object.fromEntries((ur.rows as Array<{ source: string; keys: string[]; n: number }>).map((r, i) => [`${i}_${r.source}`, `keys=[${r.keys.join(",")}] rows=${r.n}`])),
        });
      }

      // ---- pass 2: statement logging on authenticator
      const pg1 = await sql(pc, "alter role authenticator set log_statement = 'all'; notify pgrst, 'reload schema';");
      await sleep(15_000);
      const pgSent: Sent[] = [];
      for (let i = 0; i < 3; i++) {
        const t = Date.now();
        const r = await fetch(`${base}/rest/v1/ob_r?select=id&note=eq.ob10pg-${run}-${i}`, { headers: anonH }).catch(() => null);
        pgSent.push({ path: `pg-${i}`, status: r?.status ?? 0, rid: r?.headers.get("sb-request-id") ?? "", t });
        await r?.arrayBuffer();
      }
      await sleep(60_000);
      const pgIds = q(pgSent.map((s) => s.rid).filter(Boolean));
      const pgFind = await logs(pc, `select count() as n from logs where source = 'postgres_logs' and (arrayExists(v -> multiSearchAny(v, [${pgIds}]), mapValues(log_attributes)) or multiSearchAny(event_message, [${pgIds}]))`, 1);
      const pgStmt = await logs(pc, `select mapKeys(log_attributes) as keys, log_attributes['request_id'] as rid from logs where source = 'postgres_logs' and position(event_message, 'ob10pg-${run}') > 0 limit 3`, 1);
      const stmtRows = pgStmt.rows as Array<{ keys: string[]; rid: string }>;
      out.push({
        id: "OB10-pg",
        title: "OB10: pass 2 (log_statement = all on authenticator): postgres_logs and the request id",
        status: pgFind.error || pgStmt.error ? "fail" : "info",
        detail: pg1.status >= 300 ? `alter role: ${pg1.error}` : pgFind.error || pgStmt.error || undefined,
        measurements: {
          requests: pgSent.map((s) => s.status).join(","),
          postgres_rows_holding_an_id: firstN(pgFind.rows) || "0",
          statement_rows_found: stmtRows.length,
          statement_row_request_id_value: stmtRows.map((r) => (r.rid ? "set" : "empty")).join(",") || "-",
          statement_row_keys: stmtRows[0]?.keys.sort().join(",").slice(0, 400) ?? "-",
        },
      });

      // ---- CLI parity
      const now = Date.now();
      const from = new Date(now - H).toISOString().replace(/\.\d{3}Z$/, "Z");
      const to = new Date(now).toISOString().replace(/\.\d{3}Z$/, "Z");
      const parity: Record<string, string | number> = {};
      for (const k of ["request_id", "request.sb.request_id"]) {
        const c = runCli(["logs", `--remote=${ref}`, "--from", from, "--to", to, "--output-format", "json", "--sql", SPELL(k)], ctx.pat!, dir, ref);
        parity[k] = c.exit === 0 ? `${c.shape} ${c.bySrc || `rows=${c.rows}`}` : `exit ${c.exit}: ${c.stderr}`;
        parity[`${k}_raw`] = c.stdoutHead;
      }
      out.push({ id: "OB10-cli-parity", title: "OB10: the spelling query through supabase logs --sql (1 h)", status: "info", measurements: parity });

      // ---- OB11 cells
      const COUNT = `select count() as n from logs where source = 'edge_logs' and position(event_message, '${marker}') > 0`;
      const ROWS = (lim: string) => `select id, timestamp from logs where source = 'edge_logs' and position(event_message, '${marker}') > 0${lim}`;
      const R = ["logs", `--remote=${ref}`];
      const J = ["--output-format", "json"];
      const isoS = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
      const t = () => Date.now();
      const cells: Array<{ id: string; args: () => string[]; expect: string; env?: Record<string, string>; stdin?: string }> = [
        { id: "since-1h", args: () => [...R, "--since", "1h", ...J, "--sql", COUNT], expect: `all ${BURST} marker rows` },
        { id: "since-25h", args: () => [...R, "--since", "25h", ...J, "--sql", COUNT], expect: "docs: invalid range (over 24 h)" },
        { id: "fromto-48h", args: () => [...R, "--from", isoS(t() - 48 * H), "--to", isoS(t()), ...J, "--sql", COUNT], expect: "docs: invalid range" },
        { id: "from-no-z", args: () => [...R, "--from", isoS(t() - H).replace("Z", ""), "--to", isoS(t()), ...J, "--sql", COUNT], expect: "docs: bounds end in Z" },
        { id: "no-bounds", args: () => [...R, ...J, "--sql", COUNT], expect: "docs: default last hour, all marker rows" },
        { id: "countstar", args: () => [...R, "--since", "1h", ...J, "--sql", COUNT.replace("count()", "count(*)")], expect: "docs: rejected" },
        { id: "select-star", args: () => [...R, "--since", "1h", ...J, "--sql", `select * from logs where source = 'edge_logs' limit 1`], expect: "docs: rejected" },
        { id: "sql-lim1000", args: () => [...R, "--since", "1h", ...J, "--sql", ROWS(" limit 1000")], expect: "1000" },
        { id: "sql-lim2000", args: () => [...R, "--since", "1h", ...J, "--sql", ROWS(" limit 2000")], expect: `${BURST} if uncapped; OB03d endpoint cap 1000` },
        { id: "history-limit-1000", args: () => [...R, "--service", "edge", "--since", "1h", "--limit", "1000", ...J], expect: "1000" },
        { id: "history-limit-1001", args: () => [...R, "--service", "edge", "--since", "1h", "--limit", "1001", ...J], expect: "docs: limit 1-1000, error" },
        { id: "history-default", args: () => [...R, "--service", "edge", "--since", "1h", ...J], expect: "docs: 100 rows" },
        { id: "sql-plus-service", args: () => [...R, "--service", "edge", "--since", "1h", ...J, "--sql", COUNT], expect: "docs: rejected" },
        { id: "level-no-service", args: () => [...R, "--level", "error", "--since", "1h", ...J], expect: "docs: selects postgres, edge, auth, functions, function-edge" },
        { id: "sql-no-remote", args: () => ["logs", "--since", "1h", ...J, "--sql", COUNT], expect: "docs: SQL requires --remote" },
        { id: "file-stdin", args: () => [...R, "--since", "1h", ...J, "--file", "-"], stdin: COUNT, expect: "same as since-1h" },
        { id: "sources", args: () => ["logs", "sources", `--remote=${ref}`, ...J], expect: "list of selectors" },
        { id: "text-output", args: () => [...R, "--since", "1h", "--sql", COUNT], expect: "text table (non-TTY, no browser)" },
        { id: "stream-json", args: () => [...R, "--since", "1h", "--output-format", "stream-json", "--sql", COUNT], expect: "event stream" },
        { id: "agent-env", args: () => [...R, "--since", "1h", "--sql", COUNT], env: { CLAUDECODE: "1" }, expect: "agent mode: JSON, envelope?" },
      ];
      const cliRaw: Record<string, CliOut> = {};
      for (const c of cells) {
        const r = runCli(c.args(), ctx.pat!, dir, ref, c.env, c.stdin);
        cliRaw[c.id] = r;
        out.push({
          id: `OB11-${c.id}`,
          title: `OB11: supabase logs ${c.id}`,
          status: "info",
          measurements: { expect: c.expect, exit: r.exit, shape: r.shape, rows: r.rows, n: r.n || "-", body_keys: r.bodyKeys || "-", stdout_bytes: r.stdoutBytes, ms: r.ms, stderr: r.stderr || "-", stdout_head: r.shape === "text" || r.rows === 0 ? r.stdoutHead : "-" },
        });
        await sleep(3000);
      }
      out.push({
        id: "OB11-volume",
        title: "OB11: marker burst",
        status: "info",
        measurements: { burst_sent: BURST, burst_200: burstOk, minutes_burst_to_first_cell: Math.round((now - tBurst) / 6000) / 10 },
      });
      writeFileSync(evidencePath("ob10-sent.json"), JSON.stringify({ run, sent, pgSent, scan: scan.rows, cliRaw }, null, 1).replaceAll(ref, "<ref>").replaceAll(userId || "no-user", "<user>"));
    } catch (e) {
      out.push({ id: "OB10", title: "OB10", status: "fail", detail: `threw: ${clip(e instanceof Error ? e.message : String(e), ref, 400)}` });
    } finally {
      rmSync(dir, { recursive: true, force: true });
      const d = await dropProject(ctx, ref);
      if (ref && process.env.OB_REF_LOG) appendFileSync(process.env.OB_REF_LOG, `${ref} delete HTTP ${d} ${new Date().toISOString()}\n`);
    }
    return out;
  },
};
export default mod;
