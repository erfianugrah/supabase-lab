/**
 * DC23 - Which statement_timeout a custom login role gets on a direct or
 * pooled connection, where an 8 s limit can come from, and which changes
 * lift it.
 *
 * Question: which statement timeout applies once a backend moves off the
 * Data API onto its own Postgres login role, and which change lifts it.
 * Measured before: DC03 (Data
 * API roles: anon 3 s, authenticated 8 s, service_role inherits
 * authenticator's 8 s); RM01b (`postgres` reads 2min on Micro, PG 17.12);
 * pdf-corpus-graph method notes (lexicanum cloudflare-supabase-architecture:
 * `options=` through the transaction pooler is dropped and `show` reads the
 * role default). Not measured before: a role the project owner creates.
 *
 * Hypotheses: H1 a new login role with no settings reads the database-level
 * default (whatever pg_db_role_setting holds for the database, else the
 * server default) on every path, not 8 s. H2 membership in `authenticated`
 * does not pass on its 8 s (Postgres applies only the login role's own
 * settings), and `set role authenticated` after login keeps the session's
 * value. H3 `alter role <role> set statement_timeout` reaches new
 * connections only, on direct and both pooler modes; connections opened
 * before the ALTER keep the old value. H4 `options=-c statement_timeout=...`
 * works on direct and session mode and is dropped in transaction mode (6543),
 * re-checking the pdf-corpus-graph note.
 *
 * Method (one project, PVLAB_DC_SIZE): read pg_db_role_setting and the five
 * API/admin roles' rolconfig as `postgres` through the Management API; create
 * `dc23_app` (login, no settings) and `dc23_member` (login, granted
 * `authenticated`). On each path - direct (db host, IPv6), session pooler
 * 5432, transaction pooler 6543 - per role: `show statement_timeout`, then
 * `select pg_sleep(PVLAB_DC23_SLEEP)` (default 10 s), recording ok or the
 * SQLSTATE and ms. Then `alter role dc23_app set statement_timeout = '30s'`,
 * re-read on a connection opened before the ALTER and on new ones, and sleep
 * 12 s on new ones. Then `options -c statement_timeout=4s` on a fresh
 * connection per path with a 6 s sleep (below the role's 30 s, so success
 * means the option was ignored).
 *
 * Not measured: Enterprise plan and large compute sizes (lab runs a
 * Team-org Micro); role settings are per database, not per plan, but that is
 * not measured.
 *
 * DESTRUCTIVE: creates the shared project (lib/dc.ts); DC99 deletes it.
 */
import { Client as PgClient } from "pg";
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types.js";
import { directTarget } from "../../../harness/src/direct-host.js";
import { mgmt } from "../../../harness/src/mgmt.js";
import { ensureProject, errText, redact, skipWithoutPro, sql, type DcProject } from "../lib/dc.js";

const SLEEP_S = Number(process.env.PVLAB_DC23_SLEEP || 10);
/** Arms to run after setup (a and role creation always run): any of b, c, d, e. */
const ARMS = process.env.PVLAB_DC23_ARMS || "bcde";
type Path = "direct" | "session" | "transaction";
const PATHS: Path[] = ["direct", "session", "transaction"];

interface Target {
  host: string;
  port: number;
  user: string;
  ssl: { rejectUnauthorized: false; servername?: string };
}

async function target(ctx: Ctx, p: DcProject, path: Path, role: string): Promise<Target> {
  if (path === "direct") {
    const t = await directTarget(`db.${p.ref}.supabase.co`);
    return { host: t.host, port: 5432, user: role, ssl: t.ssl };
  }
  const r = await mgmt(ctx, "GET", `/projects/${p.ref}/config/database/pooler`);
  const arr = (Array.isArray(r.json) ? r.json : []) as { database_type?: string; db_host?: string }[];
  const e = arr.find((x) => x.database_type === "PRIMARY") ?? arr[0];
  if (!e?.db_host) throw new Error(`no pooler entry (HTTP ${r.status})`);
  return { host: e.db_host, port: path === "session" ? 5432 : 6543, user: `${role}.${p.ref}`, ssl: { rejectUnauthorized: false } };
}

async function open(ctx: Ctx, p: DcProject, path: Path, role: string, pass: string, options?: string): Promise<PgClient> {
  const t = await target(ctx, p, path, role);
  const c = new PgClient({ ...t, database: "postgres", password: pass, connectionTimeoutMillis: 20_000, query_timeout: 120_000, options });
  c.on("error", () => undefined);
  await c.connect();
  return c;
}

async function show(c: PgClient): Promise<string> {
  const r = await c.query("show statement_timeout");
  return String(r.rows[0]?.statement_timeout ?? "?");
}

async function sleepFor(c: PgClient, s: number): Promise<{ ok: boolean; ms: number; code: string }> {
  const t0 = performance.now();
  try {
    await c.query(`select pg_sleep(${s})`);
    return { ok: true, ms: Math.round(performance.now() - t0), code: "" };
  } catch (e) {
    const code = (e as { code?: string }).code ?? "";
    return { ok: false, ms: Math.round(performance.now() - t0), code: code || redact(errText(e)).slice(0, 120) };
  }
}

const fmt = (r: { ok: boolean; ms: number; code: string }) => (r.ok ? `ok ${r.ms} ms` : `${r.code} at ${r.ms} ms`);

const mod: TestModule = {
  id: "DC23",
  title: "Custom login role: default statement_timeout per connection path, and what lifts it",
  where: "local",
  requires: ["pat"],
  destructive: true,
  async run(ctx: Ctx): Promise<TestResult[]> {
    const skip = skipWithoutPro(ctx, "DC23");
    if (skip) return skip;
    const out: TestResult[] = [];
    const put = (r: TestResult) => {
      out.push(r);
      ctx.log(`${r.id}: ${r.detail ?? ""}`.slice(0, 500));
    };
    try {
      const p = await ensureProject(ctx);
      const pass = `dc23-${crypto.randomUUID()}`;

      // a. Settings as stored, read as postgres through the Management API.
      const drs = await sql(
        ctx,
        p.ref,
        `select coalesce(r.rolname, '(all roles)') as role, coalesce(d.datname, '(all dbs)') as db, s.setconfig::text as cfg
           from pg_db_role_setting s left join pg_roles r on r.oid = s.setrole left join pg_database d on d.oid = s.setdatabase
          order by 1, 2`,
      );
      const roles = await sql(ctx, p.ref, `select rolname, rolconfig::text as cfg from pg_roles where rolname in ('postgres','authenticator','authenticated','anon','service_role') order by 1`);
      const sysdef = await sql(ctx, p.ref, `select setting, unit, source, boot_val, reset_val from pg_settings where name = 'statement_timeout'`);
      put({
        id: "DC23a-settings",
        title: "pg_db_role_setting, rolconfig and pg_settings for statement_timeout",
        status: "info",
        detail:
          `${p.pgVersion}; pg_db_role_setting: ${(drs.rows ?? []).map((r) => `${r.role}@${r.db}=${r.cfg}`).join(" | ") || drs.error || "none"}; ` +
          `rolconfig: ${(roles.rows ?? []).map((r) => `${r.rolname}=${r.cfg ?? "null"}`).join(" | ")}; ` +
          `pg_settings (session of the mgmt query): ${JSON.stringify(sysdef.rows?.[0] ?? {})}`,
        measurements: {
          pg_version: p.pgVersion,
          db_role_setting: redact((drs.rows ?? []).map((r) => `${r.role}@${r.db}=${r.cfg}`).join(" | ")),
          rolconfig: (roles.rows ?? []).map((r) => `${r.rolname}=${r.cfg ?? "null"}`).join(" | "),
          pg_settings: JSON.stringify(sysdef.rows?.[0] ?? {}),
        },
      });

      const setup = await sql(
        ctx,
        p.ref,
        `do $$ begin
           if not exists (select 1 from pg_roles where rolname = 'dc23_app') then create role dc23_app login password '${pass}'; else alter role dc23_app password '${pass}'; end if;
           if not exists (select 1 from pg_roles where rolname = 'dc23_member') then create role dc23_member login password '${pass}'; else alter role dc23_member password '${pass}'; end if;
         end $$;
         alter role dc23_app reset all;
         alter role dc23_member reset all;
         grant authenticated to dc23_member;`,
      );
      if (setup.error) throw new Error(`role setup: ${setup.error}`);

      // b. Defaults per role and path.
      if (ARMS.includes("b")) for (const role of ["dc23_app", "dc23_member"]) {
        for (const path of PATHS) {
          let c: PgClient | null = null;
          try {
            c = await open(ctx, p, path, role, pass);
            const v = await show(c);
            const s = await sleepFor(c, SLEEP_S);
            let viaSetRole = "";
            if (role === "dc23_member") {
              await c.query("set role authenticated").catch(() => undefined);
              viaSetRole = await show(c).catch((e) => `err ${errText(e)}`);
              await c.query("reset role").catch(() => undefined);
            }
            put({
              id: `DC23b-${role}-${path}`,
              title: `${role} on ${path}: default statement_timeout, sleep ${SLEEP_S} s`,
              status: "info",
              detail: `show ${v}; sleep ${fmt(s)}${viaSetRole ? `; after set role authenticated: ${viaSetRole}` : ""}`,
              measurements: { role, path, show: v, sleep_s: SLEEP_S, ok: s.ok ? 1 : 0, ms: s.ms, code: s.code, after_set_role: viaSetRole },
            });
          } catch (e) {
            put({ id: `DC23b-${role}-${path}`, title: `${role} on ${path}`, status: "info", detail: `connect/query error: ${redact(errText(e))}`, measurements: { role, path, error: redact(errText(e)).slice(0, 200) } });
          } finally {
            await c?.end().catch(() => undefined);
          }
        }
      }

      // c. alter role ... set statement_timeout: old vs new connections.
      if (ARMS.includes("c")) {
      const before: Partial<Record<Path, PgClient>> = {};
      for (const path of PATHS) before[path] = await open(ctx, p, path, "dc23_app", pass).catch(() => undefined);
      const alt = await sql(ctx, p.ref, `alter role dc23_app set statement_timeout = '30s'`);
      if (alt.error) throw new Error(`alter role: ${alt.error}`);
      for (const path of PATHS) {
        let fresh: PgClient | null = null;
        try {
          const old = before[path] ? await show(before[path]!) : "no connection";
          fresh = await open(ctx, p, path, "dc23_app", pass);
          const v = await show(fresh);
          const s = await sleepFor(fresh, 12);
          put({
            id: `DC23c-${path}`,
            title: `alter role dc23_app set statement_timeout = '30s' on ${path}`,
            status: "info",
            detail: `connection opened before ALTER shows ${old}; new connection shows ${v}; sleep 12 s ${fmt(s)}`,
            measurements: { path, old_conn_show: old, new_conn_show: v, ok: s.ok ? 1 : 0, ms: s.ms, code: s.code },
          });
        } catch (e) {
          put({ id: `DC23c-${path}`, title: `alter role on ${path}`, status: "info", detail: `error: ${redact(errText(e))}`, measurements: { path, error: redact(errText(e)).slice(0, 200) } });
        } finally {
          await fresh?.end().catch(() => undefined);
          await before[path]?.end().catch(() => undefined);
        }
      }

      }

      // d. options=-c statement_timeout=4s on the connection (role holds 30s when c ran).
      if (ARMS.includes("d")) for (const path of PATHS) {
        let c: PgClient | null = null;
        try {
          c = await open(ctx, p, path, "dc23_app", pass, "-c statement_timeout=4s");
          const v = await show(c);
          const s = await sleepFor(c, 6);
          put({
            id: `DC23d-${path}`,
            title: `options -c statement_timeout=4s on ${path} (role setting 30s)`,
            status: "info",
            detail: `show ${v}; sleep 6 s ${fmt(s)}`,
            measurements: { path, show: v, ok: s.ok ? 1 : 0, ms: s.ms, code: s.code },
          });
        } catch (e) {
          put({ id: `DC23d-${path}`, title: `options on ${path}`, status: "info", detail: `error: ${redact(errText(e))}`, measurements: { path, error: redact(errText(e)).slice(0, 200) } });
        } finally {
          await c?.end().catch(() => undefined);
        }
      }

      // e. Start from a role at 8s (the reported setup) and check each lift with a 12 s sleep.
      if (ARMS.includes("e")) {
        const r8 = await sql(ctx, p.ref, `alter role dc23_app set statement_timeout = '8s'`);
        if (r8.error) throw new Error(`alter role 8s: ${r8.error}`);
        const held: Partial<Record<Path, PgClient>> = {};
        for (const path of PATHS) {
          let c: PgClient | null = null;
          try {
            c = await open(ctx, p, path, "dc23_app", pass);
            const v = await show(c);
            const s = await sleepFor(c, 12);
            held[path] = c;
            c = null;
            put({ id: `DC23e1-${path}`, title: `role at 8s on ${path}: baseline 12 s sleep`, status: "info", detail: `show ${v}; sleep 12 s ${fmt(s)}`, measurements: { path, show: v, ok: s.ok ? 1 : 0, ms: s.ms, code: s.code } });
          } catch (e) {
            put({ id: `DC23e1-${path}`, title: `baseline on ${path}`, status: "info", detail: `error: ${redact(errText(e))}`, measurements: { path, error: redact(errText(e)).slice(0, 200) } });
          } finally {
            await c?.end().catch(() => undefined);
          }
        }
        const r30 = await sql(ctx, p.ref, `alter role dc23_app set statement_timeout = '30s'`);
        if (r30.error) throw new Error(`alter role 30s: ${r30.error}`);
        for (const path of PATHS) {
          let fresh: PgClient | null = null;
          try {
            const old = held[path];
            const oldShow = old ? await show(old) : "no connection";
            const oldSleep = old ? await sleepFor(old, 12) : { ok: false, ms: 0, code: "no connection" };
            let setSleep = { ok: false, ms: 0, code: "no connection" };
            if (old) {
              await old.query("set statement_timeout = '30s'");
              setSleep = await sleepFor(old, 12);
            }
            fresh = await open(ctx, p, path, "dc23_app", pass);
            const freshShow = await show(fresh);
            const freshSleep = await sleepFor(fresh, 12);
            put({
              id: `DC23e2-${path}`,
              title: `role 8s -> alter 30s on ${path}: old connection, old connection after SET, new connection (12 s sleeps)`,
              status: "info",
              detail: `old shows ${oldShow}, sleep ${fmt(oldSleep)}; old after set 30s: sleep ${fmt(setSleep)}; new shows ${freshShow}, sleep ${fmt(freshSleep)}`,
              measurements: { path, old_show: oldShow, old_ok: oldSleep.ok ? 1 : 0, old_ms: oldSleep.ms, old_code: oldSleep.code, set_ok: setSleep.ok ? 1 : 0, set_ms: setSleep.ms, set_code: setSleep.code, new_show: freshShow, new_ok: freshSleep.ok ? 1 : 0, new_ms: freshSleep.ms, new_code: freshSleep.code },
            });
          } catch (e) {
            put({ id: `DC23e2-${path}`, title: `lift on ${path}`, status: "info", detail: `error: ${redact(errText(e))}`, measurements: { path, error: redact(errText(e)).slice(0, 200) } });
          } finally {
            await fresh?.end().catch(() => undefined);
            await held[path]?.end().catch(() => undefined);
          }
        }
        // options=-c statement_timeout=30s with the role back at 8s.
        const back8 = await sql(ctx, p.ref, `alter role dc23_app set statement_timeout = '8s'`);
        if (back8.error) throw new Error(`alter role back to 8s: ${back8.error}`);
        for (const path of PATHS) {
          let c: PgClient | null = null;
          try {
            c = await open(ctx, p, path, "dc23_app", pass, "-c statement_timeout=30s");
            const v = await show(c);
            const s = await sleepFor(c, 12);
            put({ id: `DC23e3-${path}`, title: `role 8s, options -c statement_timeout=30s on ${path} (12 s sleep)`, status: "info", detail: `show ${v}; sleep 12 s ${fmt(s)}`, measurements: { path, show: v, ok: s.ok ? 1 : 0, ms: s.ms, code: s.code } });
          } catch (e) {
            put({ id: `DC23e3-${path}`, title: `options 30s on ${path}`, status: "info", detail: `error: ${redact(errText(e))}`, measurements: { path, error: redact(errText(e)).slice(0, 200) } });
          } finally {
            await c?.end().catch(() => undefined);
          }
        }
        // Can a plain login role read the catalog rows a project owner would query?
        let c: PgClient | null = null;
        try {
          c = await open(ctx, p, "session", "dc23_member", pass);
          const a = await c.query(`select rolname, rolconfig::text as cfg from pg_roles where rolname = 'dc23_app'`);
          const b = await c.query(`select setrole::regrole::text as r, setdatabase, setconfig::text as cfg from pg_db_role_setting where setrole = 'dc23_app'::regrole`);
          put({ id: "DC23e4-catalog", title: "The two catalog queries as a plain login role", status: "info", detail: `pg_roles: ${JSON.stringify(a.rows)}; pg_db_role_setting: ${JSON.stringify(b.rows)}`, measurements: { pg_roles: JSON.stringify(a.rows), pg_db_role_setting: JSON.stringify(b.rows) } });
        } catch (e) {
          put({ id: "DC23e4-catalog", title: "catalog queries", status: "info", detail: `error: ${redact(errText(e))}`, measurements: { error: redact(errText(e)).slice(0, 200) } });
        } finally {
          await c?.end().catch(() => undefined);
        }
      }
    } catch (e) {
      put({ id: "DC23", title: this.title, status: "fail", detail: redact(`threw: ${errText(e)}`) });
    }
    return out;
  },
};
export default mod;
