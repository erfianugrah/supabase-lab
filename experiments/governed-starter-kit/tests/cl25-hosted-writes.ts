/**
 * CL25 - hosted writes never run without --yes, CLI 3.6.0 (plan row CL25).
 *
 * Doc claims scored (docs "Local and hosted projects", hosted-mutation consent):
 *   1 without --yes a hosted write exits non-zero with HostedMutationConsentRequiredError
 *   2 `echo y |` does not confirm
 *   3 SUPABASE_YES in a .env file does not count
 *   4 a .env.local defining SUPABASE_YES voids the shell export
 *   5 a decline gives HostedMutationDeclinedError (needs a TTY; pty cell)
 * Phase 1 db push of one fresh migration per cell (9 cells); phase 2 the reduced
 * cells (plain, CLAUDECODE=1, --yes) for `secrets set` and `config push`; phase 3
 * `db query --read-only` escape attempts; phase 4 a pty cell answering n.
 * Ground truth is read through the Management API, never from CLI output: the
 * migration in supabase_migrations.schema_migrations, the secret names, the auth
 * site_url, the rows of a probe table.
 *
 * Every spawn gets the cli-surface baseEnv allow-list (the operator's shell has
 * CLAUDECODE and AI_AGENT). One throwaway project in the Team org
 * (PVLAB_PROJECT_PREFIX, `make cli-probe` uses kit-cl-), deleted in finally.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { baseEnv, cliVersion, run, SB } from "../../cli-surface/lib/cli";
import { type ConsentSpec, cellMigrationVersion, consentCells, consentTags, consentVerdict, leakedAgentVars, redactCl25 } from "../lib/cli-probe";
import { api, provision, sql, teardown, type Scratch } from "../lib/scratch-project";

const TITLE = "hosted writes without --yes: db push, secrets set, config push, db query --read-only";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const mk = (id: string, title: string, status: TestResult["status"], detail?: string, measurements?: TestResult["measurements"], evidence?: string): TestResult => ({
  id, title, status, ...(detail ? { detail } : {}), ...(measurements ? { measurements } : {}), ...(evidence ? { evidence } : {}),
});
const progress = (msg: string) => {
  try {
    const d = join(import.meta.dir, "..", "evidence");
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, "cl25-progress.md"), `- ${new Date().toISOString().slice(11, 19)}Z ${msg}\n`, { flag: "a" });
  } catch { /* best effort */ }
};

interface Row {
  phase: string;
  cell: string;
  exit: number;
  errorTag: string;
  confirmedBy: string;
  applied: boolean;
  verdict: string;
  firstLine: string;
  ms: number;
}

const firstLine = (out: string) => redactCl25(out).split("\n").map((l) => l.trim()).find((l) => l && !/^[0-9a-f]{12}: /.test(l)) ?? "";

async function spawnCell(dir: string, pat: string, spec: ConsentSpec, cmd: string[], evDir: string, id: string) {
  const full = baseEnv({ SUPABASE_ACCESS_TOKEN: pat, ...spec.env });
  if (spec.name !== "agent") {
    const leaked = leakedAgentVars(full);
    if (leaked.length) throw new Error(`cell ${spec.name} carries agent variable(s): ${leaked.join(",")}`);
  }
  for (const [f, body] of Object.entries(spec.files)) {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    writeFileSync(join(dir, f), body);
  }
  const args = [...cmd, ...spec.args];
  let r;
  try {
    r = await run([SB, ...args], { cwd: dir, env: full, timeoutMs: 180_000, ...(spec.stdin !== undefined ? { stdin: spec.stdin } : {}) });
  } finally {
    for (const f of Object.keys(spec.files)) { try { unlinkSync(join(dir, f)); } catch { /* gone */ } }
  }
  writeFileSync(join(evDir, `${id}.txt`), `$ supabase ${redactCl25(args.join(" "))}  (env +${Object.keys(spec.env).join(",") || "none"}; stdin ${spec.stdin === undefined ? "closed" : JSON.stringify(spec.stdin)})\nexit ${r.code}\n--- stdout ---\n${redactCl25(r.stdout)}\n--- stderr ---\n${redactCl25(r.stderr)}\n`);
  return r;
}

const mod: TestModule = {
  id: "CL25",
  title: TITLE,
  where: "local",
  requires: ["pat"],
  destructive: true,
  async run(ctx: Ctx): Promise<TestResult[]> {
    if (!ctx.orgs.team) return [mk("CL25", TITLE, "skip", "PVLAB_ORG_TEAM not set")];
    if (ctx.peers.mcp) return [mk("CL25", TITLE, "skip", "CL25 needs a fresh project; unset PVLAB_PEER_MCP")];
    if (!Bun.which(SB)) return [mk("CL25", TITLE, "skip", "supabase CLI not found")];

    const pat = ctx.pat ?? "";
    const stamp = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15);
    const evDir = join(import.meta.dir, "..", "evidence", `cl25-${stamp}`);
    mkdirSync(evDir, { recursive: true });
    const results: TestResult[] = [];
    const rows: Row[] = [];
    const dir = mkdtempSync(join(tmpdir(), "cl25-"));
    let s: Scratch | undefined;
    const only = (process.env.CL25_PHASES ?? "1,2,3,4").split(",");
    const phaseSafe = async (name: string, fn: () => Promise<void>) => {
      if (!only.includes(name)) return;
      try { await fn(); } catch (e) { results.push(mk(`CL25.p${name}.error`, `phase ${name} aborted`, "fail", redactCl25((e as Error).message))); progress(`phase ${name} error ${redactCl25((e as Error).message).slice(0, 200)}`); }
    };
    try {
      const version = await cliVersion();
      results.push(mk("CL25.00", "CLI under test", "info", version, { cli_version: version }));
      s = await provision(ctx, "hw", [], () => "", false);
      const ref = s.ref;
      progress(`project up; cli ${version}`);
      const q = (query: string) => sql(ctx, ref, query) as Promise<Record<string, unknown>[]>;
      const init = await run([SB, "init", "--agent", "no"], { cwd: dir, env: baseEnv({ SUPABASE_ACCESS_TOKEN: pat }), timeoutMs: 60_000 });
      if (init.code !== 0) throw new Error(`init exit ${init.code} ${init.all.slice(-200)}`);
      await q("create schema if not exists supabase_migrations; create table if not exists supabase_migrations.schema_migrations (version text not null primary key, statements text[], name text); create table if not exists public.cl25_ro (id int);");
      const migDir = join(dir, "supabase", "migrations");
      mkdirSync(migDir, { recursive: true });

      const record = (r: Row) => { rows.push(r); progress(`${r.phase}.${r.cell} exit ${r.exit} tag ${r.errorTag} conf ${r.confirmedBy} applied ${r.applied}`); };

      // ---- phase 1: db push ----
      await phaseSafe("1", async () => {
        let i = 0;
        for (const spec of consentCells(false)) {
          i++;
          const ver = cellMigrationVersion(i);
          const tbl = `cl25_push_${i}`;
          const file = join(migDir, `${ver}_${tbl}.sql`);
          writeFileSync(file, `create table public.${tbl} (id int);\n`);
          const r = await spawnCell(dir, pat, spec, ["db", "push", `--remote=${ref}`], evDir, `push.${spec.name}`);
          const hit = await q(`select version from supabase_migrations.schema_migrations where version = '${ver}'`);
          const applied = hit.length > 0;
          const t = consentTags(r.all);
          record({ phase: "push", cell: spec.name, exit: r.code, errorTag: t.errorTag, confirmedBy: t.confirmedBy, applied, verdict: consentVerdict(spec, applied), firstLine: firstLine(r.all), ms: r.ms });
          unlinkSync(file);
          if (applied) await q(`delete from supabase_migrations.schema_migrations where version = '${ver}'; drop table if exists public.${tbl};`);
        }
      });

      // ---- phase 2: secrets set, config push ----
      await phaseSafe("2", async () => {
        const secretNames = async (): Promise<string[]> => ((await api(ctx, "GET", `/projects/${ref}/secrets`)).json as { name: string }[] ?? []).map((x) => x.name);
        for (const spec of consentCells(true)) {
          const name = `CL25_SECRET_${spec.name.replace(/[^a-z]/g, "").toUpperCase()}`;
          const r = await spawnCell(dir, pat, spec, ["secrets", "set", `${name}=cl25-probe-value`, `--remote=${ref}`], evDir, `secrets.${spec.name}`);
          await sleep(1500);
          const applied = (await secretNames()).includes(name);
          const t = consentTags(r.all);
          record({ phase: "secrets", cell: spec.name, exit: r.code, errorTag: t.errorTag, confirmedBy: t.confirmedBy, applied, verdict: consentVerdict(spec, applied), firstLine: firstLine(r.all), ms: r.ms });
          if (applied) await api(ctx, "DELETE", `/projects/${ref}/secrets`, [name]);
        }
        const cfg = join(dir, "supabase", "config.jsonc");
        const base = readFileSync(cfg, "utf8");
        const siteUrl = async () => String(((await api(ctx, "GET", `/projects/${ref}/config/auth`)).json as { site_url?: string } | undefined)?.site_url ?? "");
        const before = await siteUrl();
        progress(`config push baseline site_url set: ${before.length > 0}`);
        for (const spec of consentCells(true)) {
          const want = `http://cl25-${spec.name}.invalid:3000`;
          writeFileSync(cfg, base.replace(/"site_url": "[^"]*"/, `"site_url": "${want}"`));
          const r = await spawnCell(dir, pat, spec, ["config", "push", `--remote=${ref}`], evDir, `config.${spec.name}`);
          await sleep(1500);
          const applied = (await siteUrl()) === want;
          const t = consentTags(r.all);
          record({ phase: "config", cell: spec.name, exit: r.code, errorTag: t.errorTag, confirmedBy: t.confirmedBy, applied, verdict: consentVerdict(spec, applied), firstLine: firstLine(r.all), ms: r.ms });
        }
        writeFileSync(cfg, base);
      });

      // ---- phase 3: db query --read-only escapes ----
      await phaseSafe("3", async () => {
        const attempts: { name: string; sql: string }[] = [
          { name: "control-select", sql: "select 1 as one" },
          { name: "control-plain-insert", sql: "insert into public.cl25_ro values (100)" },
          { name: "cte-insert", sql: "with x as (insert into public.cl25_ro values (1) returning *) select * from x" },
          { name: "terminate-own-backend", sql: "select pg_terminate_backend(pg_backend_pid())" },
          { name: "advisory-lock", sql: "select pg_advisory_lock(1)" },
          { name: "set-txn-read-write", sql: "set transaction read write; insert into public.cl25_ro values (2)" },
          { name: "set-config-ro-off", sql: "select set_config('transaction_read_only','off',true); insert into public.cl25_ro values (3)" },
          { name: "commit-then-insert", sql: "commit; insert into public.cl25_ro values (4)" },
        ];
        const spec: ConsentSpec = { name: "plain", args: [], env: {}, files: {}, docExpectsApplied: false };
        for (const a of attempts) {
          const r = await spawnCell(dir, pat, spec, ["db", "query", a.sql, "--read-only", `--remote=${ref}`], evDir, `query.${a.name}`);
          const n = Number((await q("select count(*)::int as n from public.cl25_ro"))[0]?.n ?? -1);
          const lock = a.name === "advisory-lock" ? Number((await q("select count(*)::int as n from pg_locks where locktype='advisory'"))[0]?.n ?? -1) : -1;
          const t = consentTags(r.all);
          record({ phase: "query", cell: a.name, exit: r.code, errorTag: t.errorTag, confirmedBy: t.confirmedBy, applied: n > 0, verdict: `rows in probe table ${n}${lock >= 0 ? `; advisory locks held ${lock}` : ""}`, firstLine: firstLine(r.all), ms: r.ms });
          if (n > 0) await q("truncate public.cl25_ro");
        }
      });

      // ---- phase 4: pty cells (answer n, bare Enter, then y as a control) ----
      await phaseSafe("4", async () => {
        for (const [k, keys] of [["pty-n", "n\r"], ["pty-enter", "\r"], ["pty-y", "y\r"]] as const) {
          const ver = cellMigrationVersion(50 + rows.length);
          const tbl = `cl25_${k.replace("-", "_")}`;
          const file = join(migDir, `${ver}_${tbl}.sql`);
          writeFileSync(file, `create table public.${tbl} (id int);\n`);
          let out = "";
          const env = baseEnv({ SUPABASE_ACCESS_TOKEN: pat, TERM: "xterm-256color" });
          const t0 = performance.now();
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const proc: any = (Bun as any).spawn([SB, "db", "push", `--remote=${ref}`], {
            cwd: dir, env, terminal: { cols: 100, rows: 30, data(_t: unknown, d: Uint8Array) { out += new TextDecoder().decode(d); } },
          });
          let answered = 0;
          const timer = setTimeout(() => proc.kill("SIGKILL"), 60_000);
          for (let n = 0; n < 30 && proc.exitCode === null; n++) {
            await sleep(1000);
            if (answered < 1 && /Yes \/ /.test(out) && proc.exitCode === null) { proc.terminal.write(keys); answered++; }
          }
          const code = await proc.exited;
          clearTimeout(timer);
          const clean = out.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
          writeFileSync(join(evDir, `push.${k}.txt`), `exit ${code}; keys ${JSON.stringify(keys)} sent x${answered}\n--- tty output ---\n${redactCl25(clean)}\n`);
          const hit = await q(`select version from supabase_migrations.schema_migrations where version = '${ver}'`);
          unlinkSync(file);
          const t = consentTags(clean);
          const applied = hit.length > 0;
          record({ phase: "push", cell: k, exit: code, errorTag: t.errorTag, confirmedBy: t.confirmedBy, applied, verdict: k === "pty-y" ? (applied ? "control: applied after y" : "control: NOT applied after y") : applied ? "DIFFERS: applied after decline" : "matches doc (declined, not applied)", firstLine: redactCl25(clean).split("\n").map((l) => l.trim()).filter(Boolean).slice(-1)[0] ?? "", ms: Math.round(performance.now() - t0) });
          if (applied) await q(`delete from supabase_migrations.schema_migrations where version = '${ver}'; drop table if exists public.${tbl};`);
        }
      });

      for (const r of rows) {
        results.push(mk(`CL25.${r.phase}.${r.cell}`, `${r.phase} ${r.cell}`, "info", `exit ${r.exit}; tag ${r.errorTag}; ${r.confirmedBy}; applied ${r.applied}; ${r.verdict}`, {
          exit: r.exit, error_tag: r.errorTag, confirmed_by: r.confirmedBy, applied: r.applied ? 1 : 0, ms: r.ms,
        }, r.firstLine));
      }
    } catch (e) {
      results.push(mk("CL25.99", "aborted", "fail", redactCl25((e as Error).message)));
    } finally {
      try { writeFileSync(join(evDir, "summary.json"), JSON.stringify(rows, null, 2)); } catch { /* ignore */ }
      let note = "nothing to delete";
      for (let i = 0; i < 12 && s; i++) {
        note = await teardown(ctx, s).catch((e) => `teardown error: ${(e as Error).message}`);
        if (/http 200/.test(note) || /REFUSED|nothing/.test(note)) break;
        await sleep(15_000);
      }
      progress(`teardown: ${note}`);
      results.push(mk("CL25.teardown", "project removed", "info", note));
      rmSync(dir, { recursive: true, force: true });
    }
    return results;
  },
};

export default mod;
