/**
 * The local stack for lock-queue: stock Postgres 17, PgBouncer in transaction
 * mode and PostgREST on one Docker network, every container capped at 1 GB.
 *
 *   load generator --HTTP--> PostgREST --pool--> PgBouncer --pool--> Postgres
 *   load generator --pg----> PgBouncer (second login role, own pool) ---^
 *   migrations, blockers, samplers --pg--> Postgres directly
 *
 * Topology note: on a hosted project PostgREST connects to Postgres itself and
 * the pooler is a separate door for clients. Here PostgREST goes through
 * PgBouncer so that one lock shows up in three queues (the PostgREST pool, the
 * PgBouncer pool, Postgres) and `SHOW POOLS` has something to count. That
 * choice is this experiment's, not a copy of a hosted layout.
 *
 * Names and ports are this experiment's own: containers `lab369-*`, network
 * `lab369-net`, loopback ports LQ_BASE_PORT (default 55482) to +3. Only these
 * are ever removed. Each arm brings the stack up fresh and removes it, so a
 * state left behind by one arm cannot explain the next.
 *
 * Images are pinned by the manifest-list digest read on 2026-12-03 from
 * `docker image inspect --format '{{index .RepoDigests 0}}'` after pulling the
 * tag in the comment. PgBouncer's entrypoint script is bypassed (the image's
 * own `/entrypoint.sh` writes its config from environment variables); the
 * binary runs on an ini and a userlist this file writes.
 *
 * The password is PVLAB_LOCAL_DB_PASSWORD from the gitignored `.env`. It rides
 * `-e NAME` from the docker client's environment, not argv.
 */
import { $ } from "bun";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { Client } from "pg";

export const IMAGES = {
  /** postgres:17 */
  pg: "postgres@sha256:b8faeff7712663c2773a190181e1246e37e364b887611c04658c28b44e2408fe",
  /** postgrest/postgrest:v14.18 */
  rest: "postgrest/postgrest@sha256:c7cd7e265a85b05248abf53f4473fcec7e327c282d0bd0cf60f1551996d09fcf",
  /** edoburu/pgbouncer:v1.25.2-p0 (PgBouncer 1.25.2) */
  pgb: "edoburu/pgbouncer@sha256:7d7a27d9e90985cab5cf42256f5c13a3120baa4b055b69df37beb272b89b2340",
} as const;

export const NAMES = { net: "lab369-net", pg: "lab369-pg", pgb: "lab369-pgb", rest: "lab369-rest" } as const;
export const LABEL = "lab369=1";

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function password(): string {
  return process.env.PVLAB_LOCAL_DB_PASSWORD ?? "";
}

export function ports(base = Number(process.env.LQ_BASE_PORT ?? "55482")) {
  return { pg: base, pgb: base + 1, rest: base + 2, restAdmin: base + 3 };
}

export interface PgbOpts {
  /** default_pool_size: server connections per (database, user) pair. */
  poolSize: number;
  /** query_wait_timeout, seconds. */
  queryWaitTimeout: number;
  /** query_timeout, seconds; 0 = off (the PgBouncer default). */
  queryTimeout: number;
  /** server_login_retry, seconds (PgBouncer default 15). */
  serverLoginRetry: number;
  maxClientConn: number;
}

export const PGB_DEFAULTS: PgbOpts = { poolSize: 10, queryWaitTimeout: 30, queryTimeout: 0, serverLoginRetry: 15, maxClientConn: 500 };

export interface RestOpts {
  /** PGRST_DB_POOL */
  pool: number;
  /** PGRST_DB_POOL_ACQUISITION_TIMEOUT, seconds (PostgREST default 10). */
  acquisitionTimeout: number;
}

export const REST_DEFAULTS: RestOpts = { pool: 20, acquisitionTimeout: 10 };

export interface StackOpts {
  services: ("pg" | "pgb" | "rest")[];
  /** Postgres max_connections (image default 100). */
  maxConnections?: number;
  pgb: PgbOpts;
  rest: RestOpts;
  /** statement_timeout in ms set on the roles anon and app_reader; 0 or unset = none. */
  readerStatementTimeoutMs?: number;
}

export function defaultOpts(services: StackOpts["services"] = ["pg", "pgb", "rest"]): StackOpts {
  return { services, pgb: { ...PGB_DEFAULTS }, rest: { ...REST_DEFAULTS } };
}

/** The PgBouncer config this experiment runs. Pure, tested. */
export function pgbouncerIni(o: PgbOpts): string {
  return [
    "[databases]",
    `lqdb = host=${NAMES.pg} port=5432 dbname=postgres`,
    "",
    "[pgbouncer]",
    "listen_addr = 0.0.0.0",
    "listen_port = 6432",
    "auth_type = scram-sha-256",
    "auth_file = /etc/pgbouncer/userlist.txt",
    "admin_users = pgbadmin",
    "stats_users = pgbadmin",
    "pool_mode = transaction",
    `default_pool_size = ${o.poolSize}`,
    "min_pool_size = 0",
    "reserve_pool_size = 0",
    `max_client_conn = ${o.maxClientConn}`,
    `query_wait_timeout = ${o.queryWaitTimeout}`,
    `query_timeout = ${o.queryTimeout}`,
    `server_login_retry = ${o.serverLoginRetry}`,
    "ignore_startup_parameters = extra_float_digits,options",
    "log_connections = 0",
    "log_disconnections = 1",
    "log_pooler_errors = 1",
    "",
  ].join("\n");
}

export function userlist(pw: string): string {
  return ["authenticator", "app_reader", "pgbadmin"].map((u) => `"${u}" "${pw}"`).join("\n") + "\n";
}

/** Setup SQL run once as the postgres superuser. Passwords are hex, so quoting is safe. */
export function initSql(pw: string, readerStatementTimeoutMs = 0): string {
  const lines = [
    "create role anon nologin",
    `create role authenticator noinherit login password '${pw}'`,
    "grant anon to authenticator",
    `create role app_reader login password '${pw}'`,
    "create table public.lq_items (id int primary key, payload text not null)",
    "insert into public.lq_items select i, md5(i::text) from generate_series(1, 2000) i",
    "grant usage on schema public to anon, app_reader",
    "grant select on public.lq_items to anon, app_reader",
  ];
  if (readerStatementTimeoutMs > 0) {
    lines.push(`alter role anon set statement_timeout = '${readerStatementTimeoutMs}ms'`);
    lines.push(`alter role app_reader set statement_timeout = '${readerStatementTimeoutMs}ms'`);
  }
  return lines.join(";\n") + ";";
}

/** `docker run` argv for Postgres (no password: it rides the environment). */
export function pgArgs(o: StackOpts): string[] {
  const p = ports();
  return [
    "run", "-d", "--name", NAMES.pg, "--label", LABEL, "--network", NAMES.net, "--memory", "1g",
    "--tmpfs", "/var/lib/postgresql/data:rw,size=512m",
    "-p", `127.0.0.1:${p.pg}:5432`, "-e", "POSTGRES_PASSWORD",
    IMAGES.pg, "postgres", "-c", `max_connections=${o.maxConnections ?? 100}`, "-c", "listen_addresses=*",
  ];
}

export function pgbArgs(dir: string): string[] {
  const p = ports();
  return [
    "run", "-d", "--name", NAMES.pgb, "--label", LABEL, "--network", NAMES.net, "--memory", "1g",
    "-p", `127.0.0.1:${p.pgb}:6432`, "-v", `${dir}:/etc/pgbouncer:ro`,
    "--entrypoint", "/usr/bin/pgbouncer", IMAGES.pgb, "/etc/pgbouncer/pgbouncer.ini",
  ];
}

export function restArgs(o: RestOpts): string[] {
  const p = ports();
  const env: Record<string, string> = {
    PGRST_DB_SCHEMAS: "public",
    PGRST_DB_ANON_ROLE: "anon",
    PGRST_DB_POOL: String(o.pool),
    PGRST_DB_POOL_ACQUISITION_TIMEOUT: String(o.acquisitionTimeout),
    PGRST_DB_PREPARED_STATEMENTS: "false",
    PGRST_DB_CHANNEL_ENABLED: "false",
    PGRST_SERVER_HOST: "0.0.0.0",
    PGRST_SERVER_PORT: "3000",
    PGRST_ADMIN_SERVER_PORT: "3001",
    PGRST_LOG_LEVEL: "error",
  };
  return [
    "run", "-d", "--name", NAMES.rest, "--label", LABEL, "--network", NAMES.net, "--memory", "1g",
    "-p", `127.0.0.1:${p.rest}:3000`, "-p", `127.0.0.1:${p.restAdmin}:3001`,
    "-e", "PGRST_DB_URI", ...Object.entries(env).flatMap(([k, v]) => ["-e", `${k}=${v}`]), IMAGES.rest,
  ];
}

export async function dockerOk(): Promise<boolean> {
  try {
    await $`docker info`.quiet();
    return true;
  } catch {
    return false;
  }
}

export async function skipReason(): Promise<string | undefined> {
  if (!(await dockerOk())) return "docker is not reachable";
  if (!password()) return "PVLAB_LOCAL_DB_PASSWORD is not set (run `make probe`, which writes .env)";
  return undefined;
}

/** Remove this experiment's own containers (by name and label) and nothing else. */
export async function removeOwn(): Promise<void> {
  for (const n of [NAMES.rest, NAMES.pgb, NAMES.pg]) await $`docker rm -f -v ${n}`.quiet().nothrow();
}

export async function removeNetwork(): Promise<void> {
  await $`docker network rm ${NAMES.net}`.quiet().nothrow();
}

async function ensureNetwork(): Promise<void> {
  const have = await $`docker network inspect ${NAMES.net}`.quiet().nothrow();
  if (have.exitCode !== 0) await $`docker network create --label ${LABEL} ${NAMES.net}`.quiet();
}

async function ensureImages(): Promise<void> {
  for (const ref of Object.values(IMAGES)) {
    const have = await $`docker image inspect ${ref}`.quiet().nothrow();
    if (have.exitCode !== 0) await $`docker pull ${ref}`.quiet();
  }
}

export class Stack {
  readonly p = ports();
  readonly dir: string;
  constructor(
    readonly o: StackOpts,
    workRoot = resolve(import.meta.dir, "../work"),
  ) {
    this.dir = resolve(workRoot, "pgb");
  }

  get restUrl(): string {
    return `http://127.0.0.1:${this.p.rest}`;
  }
  get restAdminUrl(): string {
    return `http://127.0.0.1:${this.p.restAdmin}`;
  }

  async up(): Promise<void> {
    const pw = password();
    await removeOwn();
    await ensureNetwork();
    await ensureImages();
    const env = { ...process.env, POSTGRES_PASSWORD: pw, PGRST_DB_URI: `postgres://authenticator:${pw}@${NAMES.pgb}:6432/lqdb` };
    if (this.o.services.includes("pg")) {
      await $`docker ${pgArgs(this.o)}`.env(env).quiet();
      await this.waitPg();
      const c = await this.pg("postgres");
      try {
        await c.query(initSql(pw, this.o.readerStatementTimeoutMs ?? 0));
      } finally {
        await c.end();
      }
    }
    if (this.o.services.includes("pgb")) {
      mkdirSync(this.dir, { recursive: true });
      writeFileSync(resolve(this.dir, "pgbouncer.ini"), pgbouncerIni(this.o.pgb));
      writeFileSync(resolve(this.dir, "userlist.txt"), userlist(pw), { mode: 0o644 });
      await $`docker ${pgbArgs(this.dir)}`.env(env).quiet();
      await this.waitPgb();
    }
    if (this.o.services.includes("rest")) {
      await $`docker ${restArgs(this.o.rest)}`.env(env).quiet();
      await this.waitRest();
    }
  }

  async down(): Promise<void> {
    await removeOwn();
  }

  /** Container logs since a point, as text (stderr and stdout merged). */
  async logs(name: string, since?: string): Promise<string> {
    const r = since ? await $`docker logs --since ${since} ${name}`.quiet().nothrow() : await $`docker logs ${name}`.quiet().nothrow();
    return r.stdout.toString() + r.stderr.toString();
  }

  /** A direct Postgres connection (not via PgBouncer) as `user`. */
  async pg(user: "postgres" | "app_reader" | "authenticator" = "postgres"): Promise<Client> {
    const c = new Client({ host: "127.0.0.1", port: this.p.pg, user, password: password(), database: "postgres", connectionTimeoutMillis: 10_000 });
    c.on("error", () => {});
    await c.connect();
    return c;
  }

  /** The PgBouncer admin console (simple protocol only). */
  async pgbAdmin(): Promise<Client> {
    const c = new Client({ host: "127.0.0.1", port: this.p.pgb, user: "pgbadmin", password: password(), database: "pgbouncer", connectionTimeoutMillis: 10_000 });
    c.on("error", () => {});
    await c.connect();
    return c;
  }

  private async waitPg(): Promise<void> {
    const deadline = Date.now() + 120_000;
    let last = "";
    while (Date.now() < deadline) {
      try {
        const c = await this.pg("postgres");
        await c.query("select 1");
        await c.end();
        // The image's init runs a temporary server first; a second answer 2 s
        // later means the final server is the one answering.
        await sleep(2000);
        const c2 = await this.pg("postgres");
        await c2.query("select 1");
        await c2.end();
        return;
      } catch (e) {
        last = (e as Error).message;
        await sleep(500);
      }
    }
    throw new Error(`postgres did not answer within 120 s: ${last}`);
  }

  private async waitPgb(): Promise<void> {
    const deadline = Date.now() + 60_000;
    let last = "";
    while (Date.now() < deadline) {
      try {
        const c = await this.pgbAdmin();
        await c.query("show version");
        await c.end();
        return;
      } catch (e) {
        last = (e as Error).message;
        await sleep(300);
      }
    }
    throw new Error(`pgbouncer did not answer within 60 s: ${last}`);
  }

  private async waitRest(): Promise<void> {
    const deadline = Date.now() + 60_000;
    let last = "";
    while (Date.now() < deadline) {
      try {
        const r = await fetch(`${this.restAdminUrl}/ready`, { signal: AbortSignal.timeout(3000) });
        if (r.status === 200) {
          const g = await fetch(`${this.restUrl}/lq_items?id=eq.1&select=id`, { signal: AbortSignal.timeout(5000) });
          if (g.status === 200) return;
          last = `GET status ${g.status}`;
        } else last = `ready ${r.status}`;
      } catch (e) {
        last = (e as Error).message;
      }
      await sleep(300);
    }
    throw new Error(`postgrest did not become ready within 60 s: ${last}`);
  }
}

/** Run fn on a fresh stack and always tear it down. */
export async function withStack<T>(o: StackOpts, fn: (s: Stack) => Promise<T>): Promise<T> {
  const s = new Stack(o);
  try {
    await s.up();
    return await fn(s);
  } finally {
    await s.down();
  }
}

/** "key=value" pairs of `SHOW CONFIG` for the keys asked, read back from the running PgBouncer. */
export async function pgbConfigReadback(s: Stack, keys: string[]): Promise<string> {
  const c = await s.pgbAdmin();
  try {
    const r = await c.query("show config");
    const m = new Map<string, string>(r.rows.map((x: Record<string, unknown>) => [String(x.key), String(x.value)]));
    return keys.map((k) => `${k}=${m.get(k) ?? "?"}`).join(", ");
  } finally {
    await c.end();
  }
}
