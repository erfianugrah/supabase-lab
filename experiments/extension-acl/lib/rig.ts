/**
 * The local rig for extension-acl: one supabase/postgres container, plus an
 * optional PostgREST container on a user network, both throwaway and removed
 * by `down()`. Nothing reaches a managed project.
 *
 * Images are pinned by digest (read with `docker image inspect --format
 * '{{index .RepoDigests 0}}'` on 2026-12-03, after the tags were already in the
 * local cache). A re-run measures the same builds.
 *
 * The database image carries the init scripts a hosted project is built from
 * (roles, default privileges, supautils, the PostgREST event triggers) but not
 * pg_graphql: `installGraphql()` creates it as `postgres`, the way a project
 * that enables it does. That the hosted default includes pg_graphql is not
 * something this rig measures.
 *
 * Names and ports are fixed (lab367-*, loopback 55501 for Postgres and 55502
 * for PostgREST) so a killed run leaves something `make clean` can remove.
 *
 * The database password and the JWT secret are generated per rig in-process
 * and reach the containers through the docker client's environment
 * (`-e NAME`, never `-e NAME=value`), so neither is in any argv. They are
 * never written to a result.
 */
import { $ } from "bun";
import { randomBytes } from "node:crypto";
import { Client } from "pg";
import { gqlOutcome, shapeCell, shapeOf, signJwt, type HttpShape } from "./acl";

// 17.11.0.018@sha256:7c31363a3f7434ff14945f1b8a4880e6eca8b362e197e88b87c476c77aa3cf8c until 2026-12-24 (out/2026-12-03)
export const DB_TAG = "17.12.0.013";
export const DB_REF = `public.ecr.aws/supabase/postgres:${DB_TAG}@sha256:1609fec2bcbc10119c7d67684ac7f8e673c32eab4abdf04e3603bb6cfe844138`;
export const REST_TAG = "v14.18";
export const REST_REF = `postgrest/postgrest:${REST_TAG}@sha256:c7cd7e265a85b05248abf53f4473fcec7e327c282d0bd0cf60f1551996d09fcf`;

const NET = "lab367-net";
const DB = "lab367-db";
const REST = "lab367-rest";
export const DB_PORT = 55501;
export const REST_PORT = 55502;
const MEM = "1500m";

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function dockerOk(): Promise<boolean> {
  try {
    await $`docker info`.quiet();
    return true;
  } catch {
    return false;
  }
}

async function ensureImage(ref: string): Promise<void> {
  const have = await $`docker image inspect ${ref}`.quiet().nothrow();
  if (have.exitCode !== 0) await $`docker pull ${ref}`.quiet();
}

export interface Tried {
  ok: boolean;
  rows: Record<string, unknown>[];
  err?: string;
  code?: string;
  /** NOTICE / WARNING messages the server sent while the statement ran. */
  notices: string[];
}

/** One database session. Errors and notices come back as data. */
export class Sess {
  notices: string[] = [];
  constructor(
    readonly user: string,
    readonly c: Client,
  ) {
    c.on("notice", (n) => this.notices.push(`${n.severity ?? "NOTICE"}: ${n.message}`));
  }
  async q(sql: string, params: unknown[] = []): Promise<Tried> {
    this.notices = [];
    try {
      const r = await this.c.query(sql, params);
      const rows = (Array.isArray(r) ? (r[r.length - 1]?.rows ?? []) : (r.rows ?? [])) as Record<string, unknown>[];
      return { ok: true, rows, notices: [...this.notices] };
    } catch (e) {
      const pe = e as { message?: string; code?: string };
      return { ok: false, rows: [], err: pe.message ?? String(e), code: pe.code, notices: [...this.notices] };
    }
  }
  /** The first column of the first row of a statement that must succeed. */
  async one<T = string>(sql: string, params: unknown[] = []): Promise<T> {
    const r = await this.c.query(sql, params);
    return Object.values(r.rows[0] ?? {})[0] as T;
  }
  async end(): Promise<void> {
    await this.c.end();
  }
}

/** "ok", or "ERR <sqlstate>: <message>" for flat measurement cells. */
export function outcome(t: Tried): string {
  return t.ok ? "ok" : `ERR ${t.code ?? "?"}: ${t.err ?? ""}`;
}

/** First notice line, for "WARNING: no privileges could be revoked" cells. */
export function firstNotice(t: Tried): string {
  return t.notices[0] ?? "(none)";
}

export interface Resp {
  status: number;
  text: string;
  shape: HttpShape;
  cell: string;
}

export interface RigOpts {
  /** Start PostgREST too. */
  rest?: boolean;
  /**
   * "env": PostgREST gets PGRST_DB_SCHEMAS=public,graphql_public, the default exposure.
   * "db": no env var; the schemas come from `pgrst.db_schemas` on the authenticator role,
   * which `up()` seeds as supabase_admin with the same two schemas.
   */
  schemas?: "env" | "db";
  /**
   * "rollback": PostgREST rolls back every transaction (`PGRST_DB_TX_END=rollback`), so a request
   * that is authorised and succeeds leaves no row behind. The response status is the same as with
   * a commit. Used by EA05 to probe tables whose columns the probe does not know.
   */
  txEnd?: "rollback";
}

export class Rig {
  readonly pw = randomBytes(16).toString("hex");
  readonly jwtSecret = randomBytes(32).toString("hex");
  private jwts = new Map<string, string>();
  constructor(readonly opts: RigOpts = {}) {}

  jwt(role: "anon" | "authenticated" | "service_role"): string {
    let t = this.jwts.get(role);
    if (!t) {
      t = signJwt(this.jwtSecret, role);
      this.jwts.set(role, t);
    }
    return t;
  }

  /** Remove leftovers of a previous run, then start the database (and PostgREST). */
  async up(): Promise<void> {
    await this.down();
    await ensureImage(DB_REF);
    if (this.opts.rest) await ensureImage(REST_REF);
    await $`docker network create ${NET}`.quiet();
    // An argument array, not a multi-line template (Bun's shell treats a newline as a separator).
    // The password rides `-e NAME` from the docker client's env, never `-e NAME=value`.
    const args = [
      "run", "-d", "--name", DB, "--network", NET, "--network-alias", DB, "--memory", MEM,
      "-p", `127.0.0.1:${DB_PORT}:5432`,
      "-e", "POSTGRES_PASSWORD", "-e", "POSTGRES_HOST=/var/run/postgresql",
      "-e", "PGPORT=5432", "-e", "POSTGRES_PORT=5432", "-e", "PGPASSWORD",
      "-e", "PGDATABASE=postgres", "-e", "POSTGRES_DB=postgres", "-e", "JWT_EXP=3600",
      DB_REF, "postgres", "-c", "config_file=/etc/postgresql/postgresql.conf", "-c", "log_min_messages=fatal",
    ];
    await $`docker ${args}`.env({ ...process.env, POSTGRES_PASSWORD: this.pw, PGPASSWORD: this.pw }).quiet();
    await this.waitDb();
    if (this.opts.rest) {
      const a = await this.session("supabase_admin");
      // The image sets no password for authenticator (the self-hosted compose file does that with a
      // mounted roles.sql), so PostgREST could not log in until this runs. The password is hex.
      await a.c.query(`alter role authenticator with password '${this.pw}'`);
      if ((this.opts.schemas ?? "env") === "db") {
        await a.c.query("alter role authenticator set pgrst.db_schemas = 'public, graphql_public'");
      }
      await a.end();
      await this.startRest();
    }
  }

  /** Remove both containers (and the database's anonymous volume) and the network. */
  async down(): Promise<void> {
    await $`docker rm -f -v ${REST}`.quiet().nothrow();
    await $`docker rm -f -v ${DB}`.quiet().nothrow();
    await $`docker network rm ${NET}`.quiet().nothrow();
  }

  private async waitDb(): Promise<void> {
    const deadline = Date.now() + 240_000;
    let last = "";
    while (Date.now() < deadline) {
      try {
        const a = await this.session("supabase_admin");
        await a.c.query("select 1");
        await a.end();
        // The image's init runs a temporary server first; a second clean answer 2 s later
        // means the final server is the one answering.
        await sleep(2000);
        const b = await this.session("supabase_admin");
        await b.c.query("select 1");
        await b.end();
        return;
      } catch (e) {
        last = (e as Error).message;
        await sleep(1000);
      }
    }
    throw new Error(`database did not answer within 240 s: ${last}`);
  }

  private async startRest(): Promise<void> {
    const env: Record<string, string> = {
      PGRST_DB_URI: `postgres://authenticator:${this.pw}@${DB}:5432/postgres`,
      PGRST_DB_ANON_ROLE: "anon",
      PGRST_JWT_SECRET: this.jwtSecret,
      PGRST_DB_EXTRA_SEARCH_PATH: "public,extensions",
      PGRST_DB_MAX_ROWS: "1000",
    };
    const names = ["PGRST_DB_URI", "PGRST_DB_ANON_ROLE", "PGRST_JWT_SECRET", "PGRST_DB_EXTRA_SEARCH_PATH", "PGRST_DB_MAX_ROWS"];
    if ((this.opts.schemas ?? "env") === "env") {
      env.PGRST_DB_SCHEMAS = "public,graphql_public";
      names.push("PGRST_DB_SCHEMAS");
    }
    if (this.opts.txEnd) {
      env.PGRST_DB_TX_END = this.opts.txEnd;
      names.push("PGRST_DB_TX_END");
    }
    const args = ["run", "-d", "--name", REST, "--network", NET, "--memory", MEM, "-p", `127.0.0.1:${REST_PORT}:3000`];
    for (const n of names) args.push("-e", n);
    args.push(REST_REF);
    await $`docker ${args}`.env({ ...process.env, ...env }).quiet();
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      try {
        const r = await fetch(`http://127.0.0.1:${REST_PORT}/`, { headers: { Authorization: `Bearer ${this.jwt("anon")}` } });
        await r.arrayBuffer();
        return;
      } catch {
        await sleep(500);
      }
    }
    const logs = await $`docker logs --tail 5 ${REST}`.quiet().nothrow();
    throw new Error(`PostgREST did not answer within 60 s: ${(logs.stdout.toString() + logs.stderr.toString()).slice(-300)}`);
  }

  async session(user: "postgres" | "supabase_admin" | "authenticator"): Promise<Sess> {
    const c = new Client({
      host: "127.0.0.1",
      port: DB_PORT,
      user,
      password: this.pw,
      database: "postgres",
      connectionTimeoutMillis: 10_000,
      query_timeout: 120_000,
    });
    await c.connect();
    return new Sess(user, c);
  }

  /** Run `fn` in a session and always close it. */
  async as<T>(user: "postgres" | "supabase_admin", fn: (s: Sess) => Promise<T>): Promise<T> {
    const s = await this.session(user);
    try {
      return await fn(s);
    } finally {
      await s.end();
    }
  }

  /** One request to PostgREST. Never throws on a status. */
  async http(
    method: string,
    path: string,
    o: { role?: "anon" | "authenticated" | "service_role"; headers?: Record<string, string>; body?: unknown } = {},
  ): Promise<Resp> {
    const headers: Record<string, string> = { ...(o.headers ?? {}) };
    if (o.role) headers.Authorization = `Bearer ${this.jwt(o.role)}`;
    let body: string | undefined;
    if (o.body !== undefined) {
      body = JSON.stringify(o.body);
      headers["Content-Type"] = "application/json";
    }
    try {
      const r = await fetch(`http://127.0.0.1:${REST_PORT}${path}`, { method, headers, body, signal: AbortSignal.timeout(20_000) });
      const text = await r.text();
      const shape = shapeOf(r.status, text);
      return { status: r.status, text, shape, cell: shapeCell(shape) };
    } catch (e) {
      const m = (e as Error).message;
      return { status: 0, text: m, shape: { status: 0, message: m }, cell: `no response: ${m}` };
    }
  }

  /** Re-issue `req` until `accept(status)` or `ms` pass: PostgREST reloads its schema cache asynchronously after DDL. */
  async httpUntil(req: () => Promise<Resp>, accept: (r: Resp) => boolean, ms = 30_000): Promise<Resp> {
    const deadline = Date.now() + ms;
    let r = await req();
    while (!accept(r) && Date.now() < deadline) {
      await sleep(500);
      r = await req();
    }
    return r;
  }

  /** `create extension pg_graphql` as postgres, then confirm graphql_public.graphql is the real function. */
  async installGraphql(): Promise<string> {
    return this.as("postgres", async (s) => {
      const t = await s.q("create extension if not exists pg_graphql");
      if (!t.ok) return `create extension failed: ${t.err}`;
      return await s.one("select extversion from pg_extension where extname = 'pg_graphql'");
    });
  }

  /** `select graphql.resolve(query)` with `set role <role>` in a postgres session; the role is reset afterwards. */
  async gqlSql(role: "anon" | "authenticated", query: string): Promise<{ raw: unknown; cell: string }> {
    return this.as("postgres", async (s) => {
      const set = await s.q(`set role ${role}`);
      if (!set.ok) return { raw: null, cell: `set role failed: ${set.err}` };
      const t = await s.q("select graphql.resolve($1)::text as r", [query]);
      await s.q("reset role");
      if (!t.ok) return { raw: null, cell: `ERR ${t.code}: ${t.err}` };
      const raw = JSON.parse(String(t.rows[0]?.r));
      return { raw, cell: gqlOutcome(raw) };
    });
  }

  /** One statement as a Data API role: `set role <role>` in a postgres session, then reset. */
  async roleQ(role: "anon" | "authenticated", sql: string): Promise<Tried> {
    return this.as("postgres", async (s) => {
      const set = await s.q(`set role ${role}`);
      if (!set.ok) return set;
      const t = await s.q(sql);
      await s.q("reset role");
      return t;
    });
  }

  /** Like roleQ, but the statement runs in a transaction that is always rolled back (for TRUNCATE and the like). */
  async roleTx(role: "anon" | "authenticated", sql: string): Promise<Tried> {
    return this.as("postgres", async (s) => {
      const set = await s.q(`set role ${role}`);
      if (!set.ok) return set;
      await s.q("begin");
      const t = await s.q(sql);
      await s.q("rollback");
      await s.q("reset role");
      return t;
    });
  }

  /** The Data API's GraphQL path: POST /rpc/graphql on the graphql_public profile. */
  async gqlHttp(role: "anon" | "authenticated", query: string): Promise<{ raw: unknown; cell: string; status: number }> {
    const r = await this.http("POST", "/rpc/graphql", {
      role,
      headers: { "Content-Profile": "graphql_public" },
      body: { query },
    });
    let raw: unknown = null;
    try {
      raw = JSON.parse(r.text);
    } catch {
      /* leave null */
    }
    const isGql = raw && typeof raw === "object" && ("data" in (raw as object) || "errors" in (raw as object));
    return { raw, status: r.status, cell: isGql ? `${r.status} ${gqlOutcome(raw)}` : r.cell };
  }

  /** Container-level facts from the daemon (image id, memory limit), for the run record. */
  async facts(): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    const db = await $`docker inspect --format ${"{{.Image}} mem={{.HostConfig.Memory}}"} ${DB}`.quiet().nothrow();
    out.db_container = db.stdout.toString().trim();
    if (this.opts.rest) {
      const r = await $`docker inspect --format ${"{{.Image}} mem={{.HostConfig.Memory}}"} ${REST}`.quiet().nothrow();
      out.rest_container = r.stdout.toString().trim();
    }
    return out;
  }
}

/** Run `fn` against a fresh rig and always tear it down. */
export async function withRig<T>(opts: RigOpts, fn: (r: Rig) => Promise<T>): Promise<T> {
  const r = new Rig(opts);
  await r.up();
  try {
    return await fn(r);
  } finally {
    await r.down();
  }
}

/** Skip reason for a module, or undefined when the rig can run. */
export async function skipReason(): Promise<string | undefined> {
  if (!(await dockerOk())) return "docker is not reachable";
  return undefined;
}
