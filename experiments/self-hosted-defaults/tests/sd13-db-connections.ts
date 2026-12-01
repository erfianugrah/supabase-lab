/**
 * SD13 - Studio's Database Connections page on the self-hosted stack: which SQL
 * it sends and as which role, what it offers per session owner, and whether
 * cancel and terminate work on backends owned by `postgres`, `authenticator`
 * and the superuser `supabase_admin`.
 *
 * The page (observability/connections, "on by default" per the 2026-10-02
 * launch post) has no Management API route behind it: its actions are two
 * statements sent through Studio's pg-meta proxy. Prediction, from Postgres'
 * rule that only a superuser may signal a superuser's backend: `postgres` is
 * not a superuser (SD04d), so a `supabase_admin` backend cannot be cancelled
 * or terminated through the page. The pinned Studio source also disables both
 * menu items for superuser-owned rows and filters the table to anon,
 * authenticated and postgres by default; this module reads both off the page
 * rather than from the source.
 *
 * Six sessions are seeded in the database container, one per owner and
 * action, each running two `pg_sleep(900)` from a script that first sets
 * statement_timeout to 0 (the image gives authenticator 8s; a cancel ends the
 * first and the same backend starts the second; a terminate ends the backend).
 *
 *   SD13a  the page in headless Chromium (browser/connections.ts): reached,
 *          the Studio image, the activity SQL it sent, and the role the
 *          pg-meta path runs as.
 *   SD13b  per owner: is the row listed at the default role filter and with
 *          `roles=` naming all three; are Cancel query and Terminate session
 *          enabled; what did the page send when the enabled item was clicked,
 *          and does it match the pg-meta statement text.
 *   SD13c  every seeded session signalled once: by the page where it offers
 *          the item, otherwise by posting the same statement to the same
 *          proxy as the dashboard user. Result, and the effect read from
 *          pg_stat_activity. A session that survived is then signalled as
 *          supabase_admin (a control: the refusal is about the caller).
 *   SD13d  the roles: rolsuper, and whether postgres holds pg_signal_backend
 *          and pg_read_all_stats.
 *
 * Needs `make stack up` and, for SD13a and SD13b, `make browser-deps` plus
 * Chromium for Playwright 1.63.0 (`bunx playwright install chromium`); without
 * them those rows skip with the reason and SD13c replays every statement
 * itself. Signals only the six sessions it started. Local vantage.
 */
import { existsSync } from "node:fs";
import { relative, resolve } from "node:path";
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import {
  ROLES,
  SIGNALS,
  appName,
  effectOf,
  findSignalRequest,
  keyOf,
  normaliseSql,
  classifySql,
  parseDriverOutput,
  parseSignalResponse,
  seedArgs,
  studioSignalSql,
  type DriverOutput,
  type Effect,
  type Role,
  type SessionRow,
  type SignalKind,
} from "../lib/connections";
import { basic, cname, http, inspect, jsonOr, rigOf, scrub, sleep, sql, waitFor, type Rig } from "../lib/rig";

const ID = "SD13";
const BROWSER_DIR = resolve(import.meta.dir, "../browser");
const JSON_H = { "content-type": "application/json" };
const PGMETA_QUERY = "/api/platform/pg-meta/default/query";

interface Seeded {
  key: string;
  role: Role;
  kind: SignalKind;
  app: string;
  pid: number;
  backendStart: string;
  before: SessionRow;
}

async function spawn(cmd: string[], env: Record<string, string>, timeoutMs: number, cwd?: string): Promise<{ code: number; out: string; err: string }> {
  const p = Bun.spawn(cmd, { cwd, stdout: "pipe", stderr: "pipe", env: { ...process.env, ...env } });
  const timer = setTimeout(() => p.kill(), timeoutMs);
  const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  const code = await p.exited;
  clearTimeout(timer);
  return { code, out, err };
}

async function sessionRow(app: string): Promise<SessionRow | null> {
  const r = await sql(`select pid, query_start::text from pg_stat_activity where application_name = '${app}' and datname = 'postgres'`);
  return r[0] ? { pid: Number(r[0][0]), queryStart: r[0][1] ?? "" } : null;
}

/** Start the six sessions and read their pids. Returns what was found and why anything is missing. */
async function seedSessions(rig: Rig): Promise<{ seeded: Seeded[]; problems: string[] }> {
  const pw = rig.env.POSTGRES_PASSWORD ?? "";
  const container = cname("supabase-db");
  const problems: string[] = [];
  const env = { PGPASSWORD: pw };
  for (const role of ROLES) {
    const r = await spawn(["docker", "exec", "-e", "PGPASSWORD", container, "psql", "-q", "-At", "-h", "127.0.0.1", "-d", "postgres", "-U", role, "-c", "select current_user"], env, 20_000);
    if (r.code !== 0 || r.out.trim() !== role) problems.push(`cannot connect as ${role}: ${scrub(rig, (r.err || r.out).trim()).slice(0, 160)}`);
  }
  if (problems.length) return { seeded: [], problems };
  for (const role of ROLES) {
    for (const kind of SIGNALS) {
      const r = await spawn(seedArgs(container, role, appName(role, kind)), env, 20_000);
      if (r.code !== 0) problems.push(`docker exec for ${role}/${kind} exited ${r.code}: ${scrub(rig, r.err.trim()).slice(0, 120)}`);
    }
  }
  const want = ROLES.length * SIGNALS.length;
  await waitFor(async () => Number((await sql("select count(*) from pg_stat_activity where application_name like 'sd13-%' and state = 'active'"))[0]?.[0] ?? 0) >= want, 20_000, 1000);
  const seeded: Seeded[] = [];
  for (const role of ROLES) {
    for (const kind of SIGNALS) {
      const app = appName(role, kind);
      const r = (await sql(`select pid, backend_start::text, query_start::text from pg_stat_activity where application_name = '${app}' and datname = 'postgres'`))[0];
      if (!r) {
        problems.push(`no session for ${app}`);
        continue;
      }
      seeded.push({ key: keyOf(role, kind), role, kind, app, pid: Number(r[0]), backendStart: r[1] ?? "", before: { pid: Number(r[0]), queryStart: r[2] ?? "" } });
    }
  }
  return { seeded, problems };
}

async function runBrowser(rig: Rig, seeded: Seeded[]): Promise<{ out: DriverOutput } | { skip: string }> {
  if (!existsSync(resolve(BROWSER_DIR, "node_modules/playwright"))) return { skip: "playwright is not installed for the driver (run `make browser-deps`; Chromium for 1.63.0: `bunx playwright install chromium`)" };
  const spec = {
    origin: rig.gw,
    authorization: basic(rig).authorization,
    project: "default",
    shotDir: process.env.PVLAB_SHOTS ?? resolve("evidence/screens"),
    targets: seeded.map((s) => ({ key: s.key, pid: s.pid, role: s.role, action: s.kind })),
  };
  // The spec holds the dashboard password: it goes in the child's environment, not its argv.
  const r = await spawn(["bun", "connections.ts"], { SPEC_B64: Buffer.from(JSON.stringify(spec)).toString("base64") }, 240_000, BROWSER_DIR);
  const out = parseDriverOutput(r.out);
  return out ? { out } : { skip: `driver produced no result (exit ${r.code}): ${scrub(rig, (r.err || r.out).trim()).slice(-300)}` };
}

const mod: TestModule = {
  id: ID,
  title: "Studio Database Connections: the SQL it sends, and cancel/terminate by session owner",
  where: "local",
  requires: [],

  async run(ctx: Ctx): Promise<TestResult[]> {
    const r = rigOf(ctx);
    if ("skip" in r) return [{ id: ID, title: this.title, status: "skip", detail: r.skip }];
    const rig = r.rig;
    const out: TestResult[] = [];

    // d - the roles (read first: it needs no sessions, and the prediction rests on it)
    const attrs = Object.fromEntries((await sql("select rolname, rolsuper::text from pg_roles where rolname in ('postgres','authenticator','supabase_admin')")).map((x) => [x[0]!, x[1]!]));
    const member = async (role: string) => (await sql(`select pg_has_role('postgres', '${role}', 'member')::text, pg_has_role('postgres', '${role}', 'usage')::text`))[0] ?? [];
    const sig = await member("pg_signal_backend");
    const stats = await member("pg_read_all_stats");
    const version = (await sql("select current_setting('server_version')"))[0]?.[0] ?? "?";
    out.push({
      id: `${ID}d`,
      title: "roles: which are superusers, and what postgres may do to other sessions",
      status: "info",
      detail: `rolsuper: postgres ${attrs.postgres}, authenticator ${attrs.authenticator}, supabase_admin ${attrs.supabase_admin}; postgres is member of pg_signal_backend ${sig[0]} (usage ${sig[1]}) and pg_read_all_stats ${stats[0]} (usage ${stats[1]}); server ${version}`,
      measurements: {
        postgres_rolsuper: attrs.postgres ?? "none",
        authenticator_rolsuper: attrs.authenticator ?? "none",
        supabase_admin_rolsuper: attrs.supabase_admin ?? "none",
        postgres_in_pg_signal_backend: sig[0] ?? "none",
        postgres_in_pg_read_all_stats: stats[0] ?? "none",
        server_version: version,
      },
    });

    const { seeded, problems } = await seedSessions(rig);
    try {
      if (seeded.length < ROLES.length * SIGNALS.length) {
        const detail = `could not seed every session: ${problems.join("; ")}`;
        const titles = { a: "Database Connections page: reached, SQL sent, role", b: "Database Connections page: row menu per session owner", c: "cancel and terminate on sessions owned by postgres, authenticator and supabase_admin" };
        return [...(["a", "b", "c"] as const).map((k) => ({ id: `${ID}${k}`, title: titles[k], status: "fail" as const, detail })), ...out];
      }

      // a - the page, the SQL, the role
      const studioImage = String((await inspect("supabase-studio"))?.Config?.Image ?? "unknown");
      const who = jsonOr((await http(rig, PGMETA_QUERY, { method: "POST", headers: { ...JSON_H, ...basic(rig) }, body: '{"query":"select current_user as cu, session_user as su"}' })).body)?.[0] ?? {};
      const browser = await runBrowser(rig, seeded);
      const drv = "out" in browser ? browser.out : undefined;
      const activity = drv?.requests.find((q) => classifySql(q.sql) === "activity");
      if (!drv) {
        out.push({ id: `${ID}a`, title: "Database Connections page: reached, SQL sent, role", status: "skip", detail: browser && "skip" in browser ? browser.skip : "no browser", measurements: { studio_image: studioImage, pg_meta_path_current_user: String(who.cu ?? "none") } });
        out.push({ id: `${ID}b`, title: "Database Connections page: row menu per session owner", status: "skip", detail: "no browser run (see SD13a)" });
      } else {
        out.push({
          id: `${ID}a`,
          title: "Database Connections page: reached, the activity SQL it sends, the role behind the pg-meta path",
          status: drv.page.reached && activity && who.cu === "postgres" ? "pass" : "fail",
          detail: drv.page.reached
            ? `page reached (h1 "${drv.page.h1}", ${drv.version}); studio image ${studioImage}; activity query ${activity ? `sent through the pg-meta proxy: ${normaliseSql(activity.sql).slice(0, 160)}...` : "NOT seen"}; ${drv.requests.length} pg-meta requests in all; the same path runs as current_user ${who.cu}, session_user ${who.su}`
            : `page NOT reached: ${drv.page.note || "no heading"}; title "${drv.page.title}"; body starts "${drv.page.bodyStart}"; studio image ${studioImage}`,
          measurements: {
            page_reached: drv.page.reached ? 1 : 0,
            studio_image: studioImage,
            browser: drv.version,
            pg_meta_requests: drv.requests.length,
            activity_sql_seen: activity ? 1 : 0,
            activity_sql_filters_database: activity && /datname\s*=\s*current_database\(\)/.test(activity.sql) ? "yes" : "no",
            activity_sql_client_backends_only: activity && /backend_type\s*=\s*'client backend'/.test(activity.sql) ? "yes" : "no",
            pg_meta_path_current_user: String(who.cu ?? "none"),
            pg_meta_path_session_user: String(who.su ?? "none"),
            // Relative to the experiment dir: an absolute path names the operator's home in the published artifact.
            screenshot: drv.shot ? relative(resolve("."), drv.shot) : "none",
          },
          evidence: JSON.stringify({ activity_sql: activity?.sql ?? null, other_sql: drv.requests.filter((q) => classifySql(q.sql) === "other").map((q) => normaliseSql(q.sql).slice(0, 200)).slice(0, 6) }),
        });

        const names = (pids: number[]) => ROLES.filter((role) => seeded.some((s) => s.role === role && pids.includes(s.pid))).join(",") || "none";
        const m: Record<string, string | number> = { default_filter_lists: names(drv.defaultVisible), roles_param_lists: names(drv.rolesVisible) };
        const notes: string[] = [];
        let adminDisabled = true;
        for (const s of seeded) {
          const t = drv.targets[s.key];
          const sent = findSignalRequest(drv.requests, s.kind, s.pid);
          const matches = sent ? normaliseSql(sent.sql) === normaliseSql(studioSignalSql(s.kind, s.pid, /backend_start = '([^']*)'/.exec(sent.sql)?.[1])) : undefined;
          m[`${s.key}_cancel_item`] = t?.cancel ?? "no row";
          m[`${s.key}_terminate_item`] = t?.terminate ?? "no row";
          m[`${s.key}_clicked`] = t?.clicked ?? "no";
          if (sent) m[`${s.key}_sql_matches_pgmeta`] = matches ? "yes" : "NO";
          if (s.role === "supabase_admin" && !(t?.found && t.cancel === "disabled" && t.terminate === "disabled")) adminDisabled = false;
          if (t?.note) notes.push(`${s.key}: ${t.note}`);
        }
        out.push({
          id: `${ID}b`,
          title: "Database Connections page: rows listed and row-menu state per session owner",
          status: !drv.page.reached ? "skip" : adminDisabled ? "pass" : "fail",
          detail: `default filter lists ${m.default_filter_lists}; with roles= naming all three it lists ${m.roles_param_lists}; supabase_admin rows ${adminDisabled ? "have both Cancel query and Terminate session disabled" : "were NOT found with both items disabled"}; ${seeded.map((s) => `${s.key}: cancel ${m[`${s.key}_cancel_item`]}, terminate ${m[`${s.key}_terminate_item`]}`).join("; ")}${notes.length ? `; notes: ${notes.join(" | ")}` : ""}`,
          measurements: m,
        });
      }

      // c - signal every session once, then the control
      await sleep(1000);
      const rows: Record<string, { by: "ui" | "replay"; result: string; effect: Effect; control: string }> = {};
      for (const s of seeded) {
        const clicked = drv?.targets[s.key]?.clicked === s.kind;
        let result = "";
        if (clicked) {
          const q = drv ? findSignalRequest(drv.requests, s.kind, s.pid) : undefined;
          const p = q ? parseSignalResponse(q.status, q.body) : null;
          result = p ? (p.ok ? String(p.value) : `error: ${p.error}`) : "no request seen";
        } else {
          const resp = await http(rig, PGMETA_QUERY, { method: "POST", headers: { ...JSON_H, ...basic(rig) }, body: JSON.stringify({ query: studioSignalSql(s.kind, s.pid, s.backendStart) }) });
          const p = parseSignalResponse(resp.status, resp.body);
          result = p.ok ? String(p.value) : `error: ${p.error}`;
          // A caller without pg_read_all_stats sees backend_start as NULL for other roles' sessions, so the
          // page's guard can match nothing: say so, then send the statement without the guard to reach the permission check.
          if (p.ok && p.value === null) {
            const bare = await http(rig, PGMETA_QUERY, { method: "POST", headers: { ...JSON_H, ...basic(rig) }, body: JSON.stringify({ query: studioSignalSql(s.kind, s.pid) }) });
            const b = parseSignalResponse(bare.status, bare.body);
            result = `guarded statement matched no row; without the backend_start guard: ${b.ok ? String(b.value) : `error: ${b.error}`}`;
          }
        }
        rows[s.key] = { by: clicked ? "ui" : "replay", result, effect: "unknown", control: "-" };
      }
      await sleep(1500);
      for (const s of seeded) rows[s.key]!.effect = effectOf(s.before, await sessionRow(s.app));
      for (const s of seeded) {
        const row = rows[s.key]!;
        if (row.effect !== "unchanged") continue;
        const fn = s.kind === "cancel" ? "pg_cancel_backend" : "pg_terminate_backend";
        const res = await sql(`select ${fn}(pid)::text from pg_stat_activity where application_name = '${s.app}'`).then((x) => x[0]?.[0] ?? "no row", (e: Error) => `error: ${e.message.slice(0, 80)}`);
        await sleep(1000);
        row.control = `${fn} as supabase_admin -> ${res}, effect ${effectOf(s.before, await sessionRow(s.app))}`;
      }
      const m: Record<string, string | number> = {};
      for (const s of seeded) {
        const row = rows[s.key]!;
        m[`${s.key}_by`] = row.by;
        m[`${s.key}_result`] = row.result.slice(0, 160);
        m[`${s.key}_effect`] = row.effect;
        if (row.control !== "-") m[`${s.key}_control`] = row.control;
      }
      const moved = (k: string) => rows[k]?.effect === "cancelled" || rows[k]?.effect === "terminated";
      const own = SIGNALS.every((k) => moved(keyOf("postgres", k)));
      const adminRefused = SIGNALS.every((k) => rows[keyOf("supabase_admin", k)]?.effect === "unchanged");
      const adminControl = SIGNALS.every((k) => /effect (cancelled|terminated)/.test(rows[keyOf("supabase_admin", k)]?.control ?? ""));
      out.push({
        id: `${ID}c`,
        title: "cancel and terminate on sessions owned by postgres, authenticator and supabase_admin",
        status: own && adminRefused && adminControl ? "pass" : "fail",
        detail: `prediction (a supabase_admin backend cannot be signalled by postgres): ${adminRefused ? "held" : "NOT held"}; ${seeded.map((s) => `${s.key} by ${rows[s.key]!.by}: ${rows[s.key]!.result} -> ${rows[s.key]!.effect}`).join("; ")}; control: ${seeded.filter((s) => rows[s.key]!.control !== "-").map((s) => `${s.key} ${rows[s.key]!.control}`).join("; ") || "not needed"}`,
        measurements: m,
      });
    } finally {
      await sql("select pg_terminate_backend(pid) from pg_stat_activity where application_name like 'sd13-%'").catch(() => undefined);
    }
    return out.sort((a, b) => a.id.localeCompare(b.id, "en"));
  },
};
export default mod;
