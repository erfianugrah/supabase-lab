/**
 * SDK01 - Launch Week 16 "official SDKs": the Go SDK alpha (GO01, GO02) and
 * supabase-py v3 against v2 (PY01) on one throwaway hosted project.
 *
 * Claims under test (read 2026-12-15, saved in
 * docs/research/raw/2026-12-15-lw16/):
 *  - Blog (official-supabase-sdks, 2026-12-11): Go SDK covers database queries
 *    and Auth incl. the Auth Admin API; "Storage, Edge Functions, and Realtime
 *    come in later releases". "Your backend verifies each user's access token,
 *    then queries the database as that user, so Row Level Security applies"
 *    (rls walkthrough: `Auth().GetClaims` then `postgrest.Collect` with
 *    `WithAccessTokenProvider`, publishable key).
 *  - supabase-py MIGRATION.md: unfiltered `update()`/`delete()` raise
 *    `ValueError` before any request; writes return no rows until `select()`;
 *    query builders are immutable; `maybe_single()` raises `PGRST116` and the
 *    server rolls back a multi-row write; plain `http` URLs need a loopback
 *    host; redirects to another origin are not followed; auth ids are `UUID`,
 *    `list_users()` returns a page; sign-in methods take keyword arguments.
 *
 * One throwaway project in the org passed as PVLAB_ORG_PRO (the Team org by lab
 * default), ap-southeast-1, default compute, no add-ons, name `sdk-lw16-...`,
 * deleted in `finally`. Vantage: this machine. Arms (SDK_ARMS, default all):
 *   GO01  Go: Auth Admin create, password sign-in, GetClaims valid / tampered /
 *         expired, RLS select as two users, plus an unfiltered-write check
 *   PY01  Python: the same cases under four venvs (2.34.1, 2.34.2, 3.0.0a3,
 *         3.0.0a4, 3.0.0a5), edge-log proof of the unfiltered-write claim
 *   GO02  Go: Storage coverage gap (compile check, package list) and the
 *         net/http fallback with the user token
 *
 * DESTRUCTIVE: creates and deletes one project; about 25 minutes (the expiry
 * check waits out the shortest JWT lifetime the project accepts).
 */
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { mgmt } from "../../../harness/src/mgmt";
import { fetchKeys } from "../../../harness/src/platform";
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { dropProject, logs, makeProject, mgmtPatient, sleep, sql } from "../../observability-surface/lib/ob";
import { clip, compact, fold, parseLines, venvLabel, type Line } from "../lib/sdk";

const HERE = `${import.meta.dir}/..`;
const PREFIX = "sdk-lw16-";
const VENVS = [
  { dir: ".venv-v2", want: "2.34.1" },
  { dir: ".venv-2.34.2", want: "2.34.2" },
  { dir: ".venv-v3", want: "3.0.0a3" },
  { dir: ".venv-3.0.0a4", want: "3.0.0a4" },
  { dir: ".venv-3.0.0a5", want: "3.0.0a5" },
];

interface Run {
  code: number;
  stdout: string;
  stderr: string;
  ms: number;
}

async function runCmd(cmd: string[], cwd: string, env: Record<string, string>, redact: (s: string) => string, logFile: string): Promise<Run> {
  const t0 = Date.now();
  const p = Bun.spawn(cmd, { cwd, env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...env }, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  const code = await p.exited;
  writeFileSync(logFile, redact(`$ ${cmd.join(" ")}\nexit ${code}\n--- stdout\n${stdout}\n--- stderr\n${stderr}\n`));
  return { code, stdout: redact(stdout), stderr: redact(stderr), ms: Date.now() - t0 };
}

const mod: TestModule = {
  id: "SDK01",
  title: "SDK01: Go SDK alpha (GO01, GO02) and supabase-py v3 vs v2 (PY01) on one hosted project",
  where: "local",
  requires: ["pat"],
  destructive: true,
  timeoutMs: 90 * 60_000,
  async run(ctx: Ctx): Promise<TestResult[]> {
    const arms = (process.env.SDK_ARMS ?? "GO01,PY01,GO02").split(",").map((s) => s.trim());
    const stamp = process.env.SDK_STAMP ?? new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const evDir = `${HERE}/evidence/${stamp}`;
    mkdirSync(evDir, { recursive: true });
    const progress = `${HERE}/evidence/sdk-lw16-progress.md`;
    const note = (m: string) => {
      ctx.log(m);
      appendFileSync(progress, `- ${new Date().toISOString()} ${m}\n`);
    };
    const out: TestResult[] = [];
    const push = (r: TestResult) => out.push(r);
    const run = Date.now().toString(36);

    const proj = await makeProject(ctx, "run", PREFIX);
    const { ref } = proj;
    const pc = proj.ctx;
    const createdIso = new Date(proj.createdAt).toISOString();
    note(`project created ${createdIso}, healthy after ${Math.round(proj.healthyMs / 1000)} s`);
    let deleteStatus = 0;
    let deletedIso = "";
    let secrets: string[] = [ref];
    const redact = (s: string) => secrets.reduce((acc, v) => (v ? acc.replaceAll(v, v === ref ? "<ref>" : "<key>") : acc), s);
    try {
      const keys = await fetchKeys(pc);
      if (!keys.publishable || !keys.secret) throw new Error("publishable/secret API keys absent on a new project");
      secrets = [ref, keys.publishable, keys.secret, keys.anon, keys.service];
      const url = `https://${ref}.supabase.co`;
      const env: Record<string, string> = { SDK_URL: url, SDK_PUBLISHABLE_KEY: keys.publishable, SDK_SECRET_KEY: keys.secret, SDK_RUN: run };

      // ---- schema
      const labels = VENVS.map((v) => venvLabel(v.want));
      const nfTables = labels.map((l) => `py01_nf_${l}`);
      const allTables = labels.map((l) => `py01_all_${l}`);
      const tbl = (n: string) => `create table public.${n} (id integer generated always as identity primary key, body text, n integer not null default 0);`;
      const ddl = `
create table public.practice_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id),
  piece text not null,
  minutes integer not null
);
alter table public.practice_logs enable row level security;
revoke all on table public.practice_logs from anon, authenticated;
grant select on table public.practice_logs to authenticated;
create policy "users can read their own practice logs" on public.practice_logs for select to authenticated using ((select auth.uid()) = user_id);
create table public.go_scratch (id integer generated always as identity primary key, note text);
${tbl("py01_t")}
${[...nfTables, ...allTables].map(tbl).join("\n")}
insert into storage.buckets (id, name, public) values ('go02', 'go02', false);
create policy go02_owner on storage.objects for all to authenticated
  using (bucket_id = 'go02' and (storage.foldername(name))[1] = (select auth.uid())::text)
  with check (bucket_id = 'go02' and (storage.foldername(name))[1] = (select auth.uid())::text);
notify pgrst, 'reload schema';`;
      const s0 = await sql(pc, ddl);
      if (s0.status >= 300) throw new Error(`schema HTTP ${s0.status}: ${s0.error}`);
      await sleep(4000);
      const rls = await sql(pc, "select relrowsecurity from pg_class where oid = 'public.practice_logs'::regclass");
      note(`schema applied (practice_logs rls=${JSON.stringify(rls.rows[0])})`);

      // ---- Auth readiness: run 1 got "Database error checking email" (HTTP 500)
      // from the first admin call, 2 s after ACTIVE_HEALTHY plus schema apply.
      const rt0 = Date.now();
      let readyCodes = "";
      let authReady = false;
      for (let i = 0; i < 40 && !authReady; i++) {
        const probe = await fetch(`${url}/auth/v1/admin/users`, { method: "POST", headers: { apikey: keys.secret, "content-type": "application/json" }, body: JSON.stringify({ email: `ready-${run}-${i}@example.com`, password: `Pw-${run}-Aa1!x`, email_confirm: true }) });
        readyCodes += `${probe.status} `;
        authReady = probe.status === 200;
        await probe.arrayBuffer();
        if (!authReady) await sleep(5000);
      }
      push({ id: "SDK01-auth-ready", title: "SDK01: seconds from schema apply until Auth admin create-user answers 200", status: authReady ? "info" : "fail", measurements: { seconds: Math.round((Date.now() - rt0) / 100) / 10, statuses: readyCodes.trim() } });
      note(`auth ready after ${Math.round((Date.now() - rt0) / 1000)} s (${readyCodes.trim()})`);

      const roleCfg = await sql(pc, "select rolname, rolconfig::text as cfg from pg_roles where rolname in ('authenticator', 'service_role') order by 1");
      const preload = await sql(pc, "select name, setting from pg_settings where name in ('session_preload_libraries', 'shared_preload_libraries')");
      push({ id: "SDK01-safeupdate", title: "SDK01: database-side guard behind the unfiltered-write errors (role settings)", status: "info", measurements: { role_settings: JSON.stringify(roleCfg.rows), libraries: JSON.stringify(preload.rows).slice(0, 400) } });

      // ---- toolchains. The Go binary is built under the gitignored evidence dir
      // and removed in `finally`; nothing compiled stays in the tree.
      const goBin = `${evDir}/sdkclients`;
      const goV = await runCmd(["go", "version"], `${HERE}/go`, {}, redact, `${evDir}/go-version.log`);
      const goMods = await runCmd(["go", "list", "-m", "all"], `${HERE}/go`, {}, redact, `${evDir}/go-modules.log`);
      const goBuild = await runCmd(["go", "build", "-o", goBin, "."], `${HERE}/go`, {}, redact, `${evDir}/go-build.log`);
      const goVer = goV.stdout.trim().split("\n")[0] ?? "";
      const sdkVer = (goMods.stdout.match(/^github\.com\/supabase\/supabase-go\S* (\S+)$/gm) ?? []).map((l) => l.replace("github.com/supabase/", "")).join("; ");
      if (goBuild.code !== 0) throw new Error(`go build failed: ${goBuild.stderr.slice(0, 300)}`);
      push({ id: "SDK01-toolchain", title: "SDK01: toolchains", status: "info", measurements: { go: goVer, go_mod_floor: "go 1.26 (module files)", sdk_modules: sdkVer, python: "3.13 stdlib venv per SDK version (uv not installed on this host)", org_plan: "Team-plan lab org", region: "ap-southeast-1", project_created: createdIso, project_healthy_s: Math.round(proj.healthyMs / 1000) } });

      const goRun = async (sub: string, extra: Record<string, string> = {}, log = sub): Promise<{ r: Run; lines: Line[] }> => {
        const r = await runCmd([goBin, sub], `${HERE}/go`, { ...env, ...extra }, redact, `${evDir}/go-${log}.log`);
        return { r, lines: parseLines(r.stdout) };
      };
      const one = (lines: Line[], id: string) => lines.filter((l) => l.id === id);

      // ---- GO01
      if (arms.includes("GO01")) {
        note("GO01 main starting");
        const { r, lines } = await goRun("main");
        const fatal = one(lines, "fatal")[0];
        if (r.code !== 0 || fatal) push({ id: "GO01", title: "GO01: Go program failed", status: "fail", detail: clip(fatal ? JSON.stringify(fatal) : r.stderr, ref, 400) });
        const g = (id: string) => one(lines, id);
        const cr = g("GO01-admin-create")[0];
        if (cr) push({ id: "GO01-admin-create", title: "GO01: Auth Admin CreateUser with the secret key", status: cr.users === 2 && cr.ids_distinct ? "pass" : "fail", measurements: fold({ users_created: cr.users, admin_requests: cr.admin_requests }) });
        const si = g("GO01-signin")[0];
        if (si) push({ id: "GO01-signin", title: "GO01: password sign-in through the publishable key", status: si.sub_matches_admin_id ? "pass" : "fail", measurements: fold(si) });
        const cv = g("GO01-claims-valid")[0];
        if (cv) push({ id: "GO01-claims-valid", title: "GO01: GetClaims on a valid token, 25 calls", status: cv.sub_matches && !cv.error ? "pass" : "fail", measurements: fold(cv) });
        const tam = g("GO01-claims-tampered");
        if (tam.length) {
          const m: Record<string, string> = {};
          for (const t of tam) m[String(t.variant)] = `${t.accepted ? "ACCEPTED" : "rejected"} ${t.sentinel ?? ""}${t.auth_http ? ` auth_http=${t.auth_http} code=${t.auth_code}` : ""} requests=${JSON.stringify(t.requests_sent)} err=${clip(String(t.error), ref, 70)}`;
          push({ id: "GO01-claims-tampered", title: "GO01: GetClaims on tampered tokens", status: tam.every((t) => !t.accepted || t.decoded_signature_bytes_identical === true) ? "pass" : "fail", detail: "signature-trailing-bits-only changes the string but not the decoded signature bytes: accepting it is not a forgery", measurements: m });
        }
        const rt = g("GO01-rest-tampered");
        if (rt.length) push({ id: "GO01-rest-tampered", title: "GO01: the same tampered tokens sent to PostgREST through the SDK", status: "info", measurements: Object.fromEntries(rt.map((t) => [String(t.variant), `rows=${t.rows} http=${t.pg_http ?? t.http} code=${t.pg_code ?? "-"} ${clip(String(t.pg_message ?? ""), ref, 60)}`])) });
        const rl = g("GO01-rls-select");
        if (rl.length) {
          const by = Object.fromEntries(rl.map((x) => [String(x.case), x]));
          const ok = by["user-a"]?.rows === 2 && by["user-b"]?.rows === 1 && by["user-a-filters-b"]?.rows === 0 && by["secret-key-control"]?.rows === 3 && (by["no-token-publishable-only"]?.rows ?? 1) === 0;
          push({ id: "GO01-rls-select", title: "GO01: RLS-governed select as two users, with controls", status: ok ? "pass" : "fail", measurements: Object.fromEntries(rl.map((x) => [String(x.case), `rows=${x.rows} owners=${JSON.stringify(x.owners)} http=${x.pg_http ?? x.http} code=${x.pg_code ?? "-"} ${clip(String(x.pg_message ?? ""), ref, 60)}`])) });
        }
        const uw = g("GO01-unfiltered-writes")[0];
        const scratchAfter = await sql(pc, "select count(*)::int as n from public.go_scratch");
        if (uw) push({ id: "GO01-unfiltered-writes", title: "GO01 (extra): Go SDK Update/Delete with no filter", status: "info", measurements: { ...fold(uw), scratch_rows_after_delete_sql: String(scratchAfter.rows[0]?.n) } });
        const tot = g("GO01-requests-total")[0];
        if (tot) push({ id: "GO01-requests", title: "GO01: requests the SDK sent, per client", status: "info", measurements: fold(tot) });
        const plRows = await sql(pc, "select count(*)::int as n from public.practice_logs");
        push({ id: "GO01-sql-crosscheck", title: "GO01: SQL cross-check of the seeded rows", status: plRows.rows[0]?.n === 3 ? "pass" : "fail", measurements: { practice_logs_rows: String(plRows.rows[0]?.n) } });
        note("GO01 main done");
      }

      // ---- GO02
      if (arms.includes("GO02")) {
        note("GO02 starting");
        const gap = await runCmd(["go", "build", "-o", "/dev/null", "./_gap"], `${HERE}/go`, {}, redact, `${evDir}/go02-gap.log`);
        const pkgs = await runCmd(
          ["go", "list", "github.com/supabase/supabase-go/...", "github.com/supabase/supabase-go/auth/...", "github.com/supabase/supabase-go/postgrest/...", "github.com/supabase/supabase-go/core/..."],
          `${HERE}/go`, {}, redact, `${evDir}/go02-packages.log`);
        const pkgList = pkgs.stdout.split("\n").filter(Boolean).filter((p) => !p.includes("/internal"));
        const hits = pkgList.filter((p) => /storage|functions|realtime/i.test(p));
        const missing = (gap.stderr.match(/client\.(\w+) undefined/g) ?? []).map((s) => s.replace(" undefined", ""));
        push({
          id: "GO02-coverage", title: "GO02: Storage, Functions and Realtime on the Go client",
          status: hits.length === 0 && missing.length === 3 ? "pass" : "fail",
          detail: "blog: Storage, Edge Functions and Realtime 'come in later releases'",
          measurements: { compile_exit: gap.code, compile_errors: missing.join(", "), public_packages: pkgList.length, packages_matching_storage_functions_realtime: hits.length ? hits.join(",") : "none", sdk_modules: sdkVer },
        });
        const { r, lines } = await goRun("storage", {}, "go02-storage");
        const f = one(lines, "fatal")[0];
        if (r.code !== 0 || f) push({ id: "GO02", title: "GO02: storage fallback failed", status: "fail", detail: clip(f ? JSON.stringify(f) : r.stderr, ref, 300) });
        const sm: Record<string, string> = {};
        for (const l of lines.filter((x) => String(x.id).startsWith("GO02-") && x.http !== undefined)) sm[String(l.id).replace("GO02-", "")] = `http=${l.http} ${clip(String(l.body), ref, 110)}`;
        if (Object.keys(sm).length) push({ id: "GO02-fallback", title: "GO02: Storage with plain net/http and the user token (SDK has no Storage)", status: "info", measurements: sm });
        note("GO02 done");
      }

      // ---- PY01
      if (arms.includes("PY01")) {
        note("PY01 starting");
        const results: Record<string, Line[]> = {};
        for (const [i, v] of VENVS.entries()) {
          const label = labels[i]!;
          const py = `${HERE}/py/${v.dir}/bin/python`;
          const r = await runCmd([py, "-I", `${HERE}/py/cases.py`, "--nf-table", nfTables[i]!, "--all-table", allTables[i]!], `${HERE}/py`, { ...env, SDK_RUN: run }, redact, `${evDir}/py01-${label}.log`);
          results[label] = parseLines(r.stdout);
          note(`PY01 ${v.want}: exit ${r.code}, ${results[label]!.length} lines`);
          if (r.code !== 0) push({ id: `PY01-run-${label}`, title: `PY01: ${v.want} runner exit`, status: "fail", detail: clip(r.stderr, ref, 400) });
        }
        for (const [label, lines] of Object.entries(results)) {
          const ver = lines.find((l) => l.id === "PY01-versions");
          if (ver && ver.supabase !== VENVS[labels.indexOf(label)]!.want) push({ id: "PY01-version-mismatch", title: `PY01: venv ${label} reports ${ver.supabase}`, status: "fail" });
        }
        // One result row per case id, one column per SDK version.
        const caseKeys = new Map<string, Map<string, Record<string, unknown>>>();
        for (const [label, lines] of Object.entries(results)) {
          for (const l of lines) {
            if (l.id === "PY01-versions") continue;
            const key = l.case ? `${l.id}[${l.case}]` : String(l.id);
            if (!caseKeys.has(key)) caseKeys.set(key, new Map());
            caseKeys.get(key)!.set(label, l);
          }
        }
        for (const [key, byLabel] of caseKeys) {
          const m: Record<string, string> = {};
          for (const label of labels) {
            const l = byLabel.get(label);
            m[`v_${label}`] = l ? clip(compact(l, ["id", "sdk", "case"], ref), ref, 330) : "-";
          }
          push({ id: key, title: `${key}`, status: "info", measurements: m });
        }
        // Verdicts on the guide's headline claims, latest v3 vs latest v2.
        const pick = (label: string, id: string, c?: string) => (results[label] ?? []).find((l) => l.id === id && (c === undefined || l.case === c));
        // The guide's claim is about 3.0.0a3 against 2.34.1; the newer venvs are extra columns.
        const v2 = labels[0]!;
        const v3 = labels[2]!;
        const uU = pick(v3, "PY01-unfiltered-update");
        const dU = pick(v3, "PY01-unfiltered-delete");
        const u2 = pick(v2, "PY01-unfiltered-update");
        const d2 = pick(v2, "PY01-unfiltered-delete");
        const claim = (ok: boolean) => (ok ? "pass" : "fail") as TestResult["status"];
        push({
          id: "PY01-claim-unfiltered", title: "PY01: unfiltered update()/delete() raise ValueError before any request (3.0.0a3); 2.34.1 sends the request",
          status: claim(uU?.exc === "ValueError" && dU?.exc === "ValueError" && (uU?.requests_sent as unknown[])?.length === 0 && (dU?.requests_sent as unknown[])?.length === 0),
          measurements: { v3_update: `${uU?.outcome} ${uU?.exc ?? ""} requests=${JSON.stringify(uU?.requests_sent)} rows ${uU?.rows_before}->${uU?.rows_after}`, v3_delete: `${dU?.outcome} ${dU?.exc ?? ""} requests=${JSON.stringify(dU?.requests_sent)} rows ${dU?.rows_before}->${dU?.rows_after}`, v2_update: `${u2?.outcome} requests=${JSON.stringify(u2?.requests_sent)} state ${u2?.state_before} -> ${u2?.state_after}`, v2_delete: `${d2?.outcome} ${d2?.exc ?? ""} ${clip(String(d2?.msg ?? ""), ref, 100)} requests=${JSON.stringify(d2?.requests_sent)} rows ${d2?.rows_before}->${d2?.rows_after}` },
        });
        // Edge log: independent server-side count of unfiltered writes per table.
        note("PY01 waiting for edge logs");
        const names = [...nfTables, ...allTables];
        let rows: { event_message?: string; timestamp?: string }[] = [];
        const deadline = Date.now() + 10 * 60_000;
        while (Date.now() < deadline) {
          const q = await logs(pc, `select timestamp, event_message from logs where source = 'edge_logs' and position(event_message, 'py01_') > 0 order by timestamp limit 1000`, 3);
          rows = q.rows as typeof rows;
          // Run 4 stopped here 2 s after PY01 ended with no rows yet for the last venv:
          // wait until every scratch table has a row, and every .all() table (v3) its DELETE.
          const haveAll = names.every((t) => rows.some((r) => String(r.event_message).includes(`/${t}`) && (!t.startsWith("py01_all_3") || /\bDELETE\b/.test(String(r.event_message)))));
          const v2Writes = rows.filter((r) => /py01_nf_(2|v)/.test(String(r.event_message)) && /\b(PATCH|DELETE)\b/.test(String(r.event_message))).length;
          if (haveAll && v2Writes >= 2 && rows.length > 20) break;
          await sleep(30_000);
        }
        const parsed = rows.map((r) => {
          const msg = String(r.event_message ?? "");
          const method = msg.match(/\b(GET|POST|PATCH|DELETE|PUT|HEAD)\b/)?.[1] ?? "?";
          const status = msg.match(/\|\s*(\d{3})\s*\|/)?.[1] ?? "?";
          const u = msg.match(/https?:\/\/\S+/)?.[0] ?? "";
          const table = u.match(/rest\/v1\/(py01_\w+)/)?.[1] ?? "?";
          return { method, status, table, hasQuery: u.includes("?") };
        });
        writeFileSync(`${evDir}/py01-edge-log.json`, redact(JSON.stringify({ n: rows.length, parsed, sample: rows.slice(0, 3) }, null, 1)));
        const em: Record<string, string> = {};
        for (const t of names) {
          const mine = parsed.filter((p) => p.table === t);
          const wr = mine.filter((p) => p.method === "PATCH" || p.method === "DELETE");
          const noQ = wr.filter((p) => !p.hasQuery);
          em[t] = `rows=${mine.length} writes=${wr.length} unfiltered_writes=${noQ.length}${noQ.length ? ` (${noQ.map((p) => `${p.method} ${p.status}`).join(", ")})` : ""}`;
        }
        push({ id: "PY01-edge-log", title: "PY01: edge_logs per scratch table (nf = unfiltered attempts, all = .all() runs)", status: "info", measurements: em, detail: `edge_logs rows seen: ${rows.length}` });
        note("PY01 done");
      }

      // ---- GO01 expired token: lower the project JWT expiry, sign in, wait it out.
      if (arms.includes("GO01")) {
        note("GO01 expiry starting");
        let applied = 0;
        let patchNote = "";
        for (const secs of [10, 30, 60, 300]) {
          const p = await mgmtPatient(pc, "PATCH", `/projects/${ref}/config/auth`, { jwt_exp: secs });
          patchNote += `jwt_exp=${secs}:HTTP ${p.status} `;
          if (p.status < 300) {
            applied = secs;
            break;
          }
        }
        push({ id: "GO01-expiry-config", title: "GO01: lowest JWT expiry the Management API accepted", status: "info", measurements: { accepted_s: applied || "none", attempts: patchNote.trim() } });
        if (applied) {
          await sleep(20_000);
          const email = `go01-exp-${run}@example.com`;
          const password = `Pw-${run}-Aa1!x`;
          const cu = await fetch(`${url}/auth/v1/admin/users`, { method: "POST", headers: { apikey: keys.secret, "content-type": "application/json" }, body: JSON.stringify({ email, password, email_confirm: true }) });
          await cu.arrayBuffer();
          const { r, lines } = await goRun("expiry", { SDK_EXP_EMAIL: email, SDK_EXP_PASSWORD: password });
          const f = one(lines, "fatal")[0];
          if (r.code !== 0 || f) push({ id: "GO01-expiry", title: "GO01: expiry run failed", status: "fail", detail: clip(f ? JSON.stringify(f) : r.stderr, ref, 300) });
          const bef = one(lines, "GO01-expiry-before")[0];
          const gcs = one(lines, "GO01-expiry-get-claims");
          const gus = one(lines, "GO01-expiry-get-user");
          const rss = one(lines, "GO01-expiry-rest");
          const rpre = one(lines, "GO01-expiry-rest-before")[0];
          const rfs = one(lines, "GO01-expiry-rest-fresh");
          const m: Record<string, string | number> = { jwt_exp_s: applied, token_lifetime_s: String(bef?.lifetime_s), get_claims_before_exp: String(bef?.get_claims_error), postgrest_before_exp: `http=${rpre?.pg_http ?? rpre?.http} rows=${rpre?.rows} (row seeded for this user)` };
          gcs.forEach((g, i) => {
            m[`past_exp_${g.past_exp_s}s_get_claims`] = `${g.sentinel ?? "ACCEPTED"} requests=${JSON.stringify(g.requests_sent)}`;
            const u = gus[i];
            m[`past_exp_${g.past_exp_s}s_get_user`] = `auth_http=${u?.auth_http} code=${u?.auth_code}`;
            const r = rss[i];
            m[`past_exp_${g.past_exp_s}s_postgrest_token_used_before_exp`] = `http=${r?.pg_http ?? r?.http} rows=${r?.rows} code=${r?.pg_code ?? "-"} ${clip(String(r?.pg_message ?? ""), ref, 60)}`;
            const fr = rfs[i];
            m[`past_exp_${g.past_exp_s}s_postgrest_first_use_after_exp`] = `http=${fr?.pg_http ?? fr?.http} rows=${fr?.rows} code=${fr?.pg_code ?? "-"} ${clip(String(fr?.pg_message ?? ""), ref, 60)} (token's own age past exp: ${fr?.past_exp_s}s)`;
          });
          push({ id: "GO01-expiry", title: "GO01: GetClaims, GetUser and PostgREST on a token past its exp", status: gcs.length > 0 && gcs.every((g) => g.sentinel === "ErrExpiredJWT") ? "pass" : "fail", measurements: m });
          const back = await mgmtPatient(pc, "PATCH", `/projects/${ref}/config/auth`, { jwt_exp: 3600 });
          note(`GO01 expiry done; jwt_exp restore HTTP ${back.status}`);
        }
      }
    } catch (e) {
      push({ id: "SDK01", title: "SDK01", status: "fail", detail: clip(e instanceof Error ? e.message : String(e), ref, 500) });
    } finally {
      rmSync(`${evDir}/sdkclients`, { force: true });
      deleteStatus = await dropProject(ctx, ref);
      deletedIso = new Date().toISOString();
      note(`project deleted ${deletedIso}, DELETE HTTP ${deleteStatus}`);
      // Leftover sweep: this experiment's prefix only.
      const list = await mgmt(ctx, "GET", "/projects");
      const mine = (Array.isArray(list.json) ? (list.json as { id?: string; name?: string }[]) : []).filter((p) => String(p.name).startsWith(PREFIX));
      const swept: string[] = [];
      for (const p of mine) {
        const st = await dropProject(ctx, String(p.id));
        swept.push(`${String(p.name)} -> DELETE ${st}`);
      }
      // A deleted project stays in the list for a few seconds (run 3: 1 left right
      // after DELETE 200, 0 a minute later), so poll before calling it a leftover.
      let left = -1;
      for (let i = 0; i < 18 && left !== 0; i++) {
        const after = await mgmt(ctx, "GET", "/projects");
        left = (Array.isArray(after.json) ? (after.json as { name?: string }[]) : []).filter((p) => String(p.name).startsWith(PREFIX)).length;
        if (left !== 0) await sleep(5000);
      }
      push({ id: "SDK01-lifecycle", title: "SDK01: project lifecycle and leftover check", status: deleteStatus < 300 && left === 0 ? "pass" : "fail", measurements: { created: createdIso, deleted: deletedIso, delete_http: deleteStatus, leftovers_found_after_delete: swept.length ? swept.join("; ") : "none", sdk_lw16_projects_left: left } });
      note(`leftover check: ${left} sdk-lw16- projects left`);
    }
    return out;
  },
};
export default mod;
