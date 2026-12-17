/**
 * CL24 - `supabase db diff` exit code on drift, CLI 3.6.0, non-TTY and agent env.
 *
 * Prior art: K08.03/K08.06 (2026-11-06, CLI 3.0-era) saw exit 0 with and
 * without drift. This arm re-measures on the installed CLI across
 *   engine  default (pg-delta in 3.x) | --use-migra with --remote=<ref> |
 *           --use-migra with --remote=<pooler url> (the ref form dials the
 *           IPv6-only direct host, so it fails on an IPv4-only machine)
 *   env     plain non-TTY | CLAUDECODE=1 | --output-format json
 *   state   no drift | drift (a Management API SQL `alter table` after a
 *           pushed baseline migration; the migration history is unchanged)
 * with `CL24_REPS` runs per cell (default 2), then `db schema declarative sync
 * --exit-code` on a local project (no remote) with and without a schema tree
 * that differs from the migrations, when the subcommand exists.
 *
 * Every spawn gets the baseEnv allow-list from cli-surface (the operator's own
 * shell carries CLAUDECODE/AI_AGENT, which would put a "plain" cell in agent
 * mode); a plain cell asserts no agent variable leaked. Self-provisioning: one
 * throwaway project in the Team org (PVLAB_PROJECT_PREFIX, `make cli-probe`
 * uses kit-cl-), deleted in finally. Needs the supabase CLI and Docker.
 */
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { baseEnv, cliVersion, run, SB } from "../../cli-surface/lib/cli";
import { type Cell, type Summary, driftVerdict, engineFlags, envMode, groupRows, leakedAgentVars, matrix, redact, remoteArg, summarize } from "../lib/cli-probe";
import { api, provision, teardown, type Scratch } from "../lib/scratch-project";

const TITLE = "db diff exit code on drift: engine x env (plain, agent, json) x state";
const HOTFIX = "alter table public.items add column hotfix_note text; create index items_name_idx on public.items (name);";
const ITEMS = "create table public.items (\n  id bigint generated always as identity primary key,\n  name text not null\n);\nalter table public.items enable row level security;\n";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const mk = (id: string, title: string, status: TestResult["status"], detail?: string, measurements?: TestResult["measurements"], evidence?: string): TestResult => ({
  id, title, status, ...(detail ? { detail } : {}), ...(measurements ? { measurements } : {}), ...(evidence ? { evidence } : {}),
});

const progress = (msg: string) => {
  try {
    const d = join(import.meta.dir, "..", "evidence");
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, "cl24-progress.md"), `- ${new Date().toISOString().slice(11, 19)}Z ${msg}\n`, { flag: "a" });
  } catch { /* progress is best effort */ }
};

async function sb(dir: string, pat: string, args: string[], extraEnv: Record<string, string> = {}, timeoutMs = 300_000) {
  const env = baseEnv({ SUPABASE_ACCESS_TOKEN: pat, ...extraEnv });
  return run([SB, ...args], { cwd: dir, env, timeoutMs });
}

async function initRepo(dir: string, pat: string): Promise<void> {
  const init = await sb(dir, pat, ["init", "--agent", "no"], {}, 60_000);
  if (init.code !== 0) throw new Error(`init: exit ${init.code} ${init.all.slice(-200)}`);
  const nm = await sb(dir, pat, ["migration", "new", "create_items", "--agent", "no"], {}, 60_000);
  const d = join(dir, "supabase", "migrations");
  const f = nm.code === 0 ? readdirSync(d).filter((x) => x.endsWith(".sql")).sort()[0] : "";
  if (!f) throw new Error(`migration new: exit ${nm.code} ${nm.all.slice(-200)}`);
  writeFileSync(join(d, f), ITEMS);
}

async function runCell(dir: string, pat: string, ref: string, url: string, c: Cell): Promise<{ s: Summary; raw: string }> {
  const m = envMode(c.env);
  const full = baseEnv({ SUPABASE_ACCESS_TOKEN: pat, ...m.env });
  if (c.env !== "agent") {
    const leaked = leakedAgentVars(full);
    if (leaked.length) throw new Error(`cell ${c.env} carries agent variable(s): ${leaked.join(",")}`);
  }
  const args = ["db", "diff", remoteArg(c.engine, ref, url), ...engineFlags(c.engine), ...m.args];
  const r = await run([SB, ...args], { cwd: dir, env: full, timeoutMs: 300_000 });
  const s = summarize(c, { code: r.code, stdout: r.stdout, stderr: r.stderr, ms: r.ms });
  const raw = `$ supabase ${redact(args.join(" "))}  (env +${Object.keys(m.env).join(",") || "none"})\nexit ${r.code}\n--- stdout ---\n${redact(r.stdout)}\n--- stderr ---\n${redact(r.stderr)}\n`;
  return { s, raw };
}

/**
 * A pooler URL (session mode, 5432) carrying a fresh CLI login role, for the
 * migra cells: `--use-migra --remote=<ref>` dials the direct db host, which has
 * no IPv4 address. Empty string when either call fails (the cells then record
 * the CLI's own error).
 */
async function poolerUrl(ctx: Ctx, ref: string): Promise<string> {
  const cfg = await api(ctx, "GET", `/projects/${ref}/config/database/pooler`);
  const list = (Array.isArray(cfg.json) ? cfg.json : []) as { db_host?: string; pool_mode?: string; database_type?: string }[];
  const host = (list.find((x) => x.database_type === "PRIMARY") ?? list[0])?.db_host ?? "";
  const lr = await api(ctx, "POST", `/projects/${ref}/cli/login-role`, { read_only: false });
  const j = (lr.json ?? {}) as { role?: string; password?: string };
  if (!host || !j.role || !j.password) return "";
  // argv-secret-ok: --use-migra hands the URL to migra in a container; a password-free URL plus PGPASSWORD is untested there (work-supabase-lab#413). The password is a fresh CLI login role on a throwaway project the module deletes.
  return `postgresql://${j.role}.${ref}:${encodeURIComponent(j.password)}@${host}:5432/postgres`;
}

const mod: TestModule = {
  id: "CL24",
  title: TITLE,
  where: "local",
  requires: ["pat"],
  destructive: true, // provisions and deletes its own project
  async run(ctx: Ctx): Promise<TestResult[]> {
    if (!ctx.orgs.team) return [mk("CL24", TITLE, "skip", "PVLAB_ORG_TEAM not set")];
    if (ctx.peers.mcp) return [mk("CL24", TITLE, "skip", "CL24 needs a fresh project; unset PVLAB_PEER_MCP")];
    if (!Bun.which(SB)) return [mk("CL24", TITLE, "skip", "supabase CLI not found")];
    if (Bun.spawnSync(["docker", "info"], { stdout: "ignore", stderr: "ignore" }).exitCode !== 0) return [mk("CL24", TITLE, "skip", "Docker not running (db diff needs a shadow database)")];

    const reps = Number(process.env.CL24_REPS ?? 2);
    const pat = ctx.pat ?? "";
    const stamp = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15);
    const evDir = join(import.meta.dir, "..", "evidence", `cl24-${stamp}`);
    mkdirSync(evDir, { recursive: true });
    const results: TestResult[] = [];
    const sums: Summary[] = [];
    const dir = mkdtempSync(join(tmpdir(), "cl24-"));
    const dir2 = mkdtempSync(join(tmpdir(), "cl24-"));
    let s: Scratch | undefined;
    try {
      const version = await cliVersion();
      results.push(mk("CL24.00", "CLI under test", "info", version, { cli_version: version, reps }));
      s = await provision(ctx, "diff", [], () => "", false);
      progress(`project up; cli ${version}`);
      await initRepo(dir, pat);
      const push = await sb(dir, pat, ["db", "push", `--remote=${s.ref}`, "--yes", "--agent", "no"], {}, 300_000);
      writeFileSync(join(evDir, "setup-push.txt"), redact(push.all));
      if (push.code !== 0) throw new Error(`baseline push exit ${push.code}: ${redact(push.all.slice(-300))}`);
      progress("baseline pushed");

      const cells = matrix(reps);
      const phase = async (state: "nodrift" | "drift") => {
        for (const c of cells.filter((x) => x.state === state)) {
          const url = c.engine === "migra-pooler" ? await poolerUrl(ctx, s!.ref).catch(() => "") : "";
          const { s: sum, raw } = await runCell(dir, pat, s!.ref, url, c);
          sums.push(sum);
          writeFileSync(join(evDir, `${sum.id}.txt`), raw);
          progress(`${sum.id} exit ${sum.exit} stdout ${sum.stdoutBytes}B ${sum.ms}ms`);
        }
      };
      await phase("nodrift");
      const hf = await api(ctx, "POST", `/projects/${s.ref}/database/query`, { query: HOTFIX });
      results.push(mk("CL24.01", "drift applied through the Management API SQL route", hf.status === 201 ? "pass" : "fail", `http ${hf.status}`));
      if (hf.status !== 201) throw new Error("hotfix failed");
      await sleep(3000);
      await phase("drift");

      const rows = groupRows(sums);
      for (const g of rows) {
        const one = sums.find((x) => x.group === g.group)!;
        results.push(mk(`CL24.${g.group}`, `db diff ${g.group}`, "info", `exits ${g.exits.join(",")}; stdout bytes ${g.stdoutBytes.join(",")}`, {
          exit_codes: g.exits.join(","), stable: g.stable ? 1 : 0, stdout_bytes: g.stdoutBytes.join(","), envelope_keys: one.envelope.keys.join(",") || "n/a", first_from: one.firstFrom,
        }, one.firstLines.join("\n")));
      }
      const v = driftVerdict(rows);
      results.push(mk("CL24.verdict", "exit code differs between drift and no drift", "info", `drift exits [${v.driftExits}], no-drift exits [${v.nodriftExits}], differs ${v.differs}`, { drift_exits: v.driftExits.join(","), nodrift_exits: v.nodriftExits.join(","), differs: v.differs ? 1 : 0 }));

      // ---- declarative sync --exit-code, local only ----
      const help = await sb(dir2, pat, ["db", "schema", "declarative", "sync", "--help"], {}, 60_000);
      if (help.code !== 0 || !/--exit-code/.test(help.all)) {
        results.push(mk("CL24.sync", "db schema declarative sync --exit-code", "skip", "subcommand or flag absent in this CLI"));
      } else {
        await initRepo(dir2, pat);
        const schemas = join(dir2, "supabase", "schemas");
        mkdirSync(schemas, { recursive: true });
        const syncRuns: Summary[] = [];
        for (const state of ["nodrift", "drift"] as const) {
          writeFileSync(join(schemas, "items.sql"), state === "drift" ? ITEMS.replace("name text not null", "name text not null,\n  hotfix_note text") : ITEMS);
          for (const envm of ["plain", "agent"] as const) {
            for (let rep = 1; rep <= reps; rep++) {
              const c: Cell = { engine: "default", env: envm, state, rep };
              const m = envMode(envm);
              const r = await sb(dir2, pat, ["db", "schema", "declarative", "sync", "--exit-code", "--no-apply", ...m.args], m.env, 300_000);
              const sum = summarize(c, { code: r.code, stdout: r.stdout, stderr: r.stderr, ms: r.ms });
              sum.id = `sync.${envm}.${state}.${rep}`;
              sum.group = `sync.${envm}.${state}`;
              syncRuns.push(sum);
              writeFileSync(join(evDir, `${sum.id}.txt`), `exit ${r.code}\n--- stdout ---\n${redact(r.stdout)}\n--- stderr ---\n${redact(r.stderr)}\n`);
              progress(`${sum.id} exit ${sum.exit}`);
            }
          }
        }
        for (const g of groupRows(syncRuns)) {
          const one = syncRuns.find((x) => x.group === g.group)!;
          results.push(mk(`CL24.${g.group}`, `declarative sync --exit-code ${g.group}`, "info", `exits ${g.exits.join(",")}; stdout bytes ${g.stdoutBytes.join(",")}`, { exit_codes: g.exits.join(","), stdout_bytes: g.stdoutBytes.join(",") }, one.firstLines.join("\n")));
        }
        sums.push(...syncRuns);
      }
      writeFileSync(join(evDir, "summary.json"), JSON.stringify(sums, null, 2));
    } catch (e) {
      results.push(mk("CL24.99", "aborted", "fail", redact((e as Error).message)));
      try { writeFileSync(join(evDir, "summary.json"), JSON.stringify(sums, null, 2)); } catch { /* ignore */ }
    } finally {
      let note = "nothing to delete";
      for (let i = 0; i < 12 && s; i++) {
        note = await teardown(ctx, s).catch((e) => `teardown error: ${(e as Error).message}`);
        if (/http 200/.test(note) || /REFUSED|nothing/.test(note)) break;
        await sleep(15_000);
      }
      progress(`teardown: ${note}`);
      results.push(mk("CL24.teardown", "project removed", "info", note));
      rmSync(dir, { recursive: true, force: true });
      rmSync(dir2, { recursive: true, force: true });
    }
    return results;
  },
};

export default mod;
