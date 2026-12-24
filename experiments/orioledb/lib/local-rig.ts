/**
 * Local (Docker, no cloud) rig for the OrioleDB probes OR16 to OR21: one or two
 * throwaway containers of the public supabase/postgres OrioleDB image. Nothing
 * reaches a managed project, no token is needed.
 *
 * The image is pinned by index digest (read with `docker buildx imagetools
 * inspect` on 2026-12-24; the tag was the newest `-orioledb` tag on Docker Hub
 * that day). A re-run measures the same build. The image's own postgresql.conf
 * (read from the image with `docker create` + `docker cp`, no container
 * started) sets `shared_preload_libraries` with orioledb first, `wal_level =
 * logical`, `max_replication_slots = 5`, `default_table_access_method =
 * orioledb` (so a heap control says `USING heap` explicitly), and includes a
 * `wal-g.conf` whose archive settings are all commented out. `pg_hba.conf`
 * lists no `replication` line: OR21 appends one inside its own container.
 *
 * Names are fixed per module (lab155-<module>-*, loopback ports 5551x) so a
 * killed run leaves something the next `up()` removes: every container, volume
 * and network a module creates is removed again by `down()` in a finally block.
 *
 * The database password is generated per run in-process and reaches the
 * containers through the docker client's environment (`-e NAME`, never `-e
 * NAME=value`), so it is in no argv. `redact()` removes it from error text
 * before a result carries it.
 */
import { $ } from "bun";
import { randomBytes } from "node:crypto";
import { Client } from "pg";

// 17.11.0.028-orioledb was the image of the 2026-12-17 self-hosted run.
export const IMAGE_TAG = "17.11.0.032-orioledb";
export const IMAGE_REF = `public.ecr.aws/supabase/postgres:${IMAGE_TAG}@sha256:0af6bec2fb5e73763b336e1401b96b93d725fdde53819940571b6e012967c345`;

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function dockerOk(): Promise<boolean> {
  try {
    await $`docker info`.quiet();
    return true;
  } catch {
    return false;
  }
}

/** Skip reason for a module, or undefined when Docker answers. */
export async function skipReason(): Promise<string | undefined> {
  return (await dockerOk()) ? undefined : "docker is not reachable";
}

async function ensureImage(): Promise<void> {
  const have = await $`docker image inspect ${IMAGE_REF}`.quiet().nothrow();
  if (have.exitCode !== 0) await $`docker pull ${IMAGE_REF}`.quiet();
}

/** Remove every occurrence of the secret from a string. */
export function redact(text: string, secret: string): string {
  return secret ? text.split(secret).join("***") : text;
}

/**
 * Poll `fn` until it returns a value other than undefined, for at most `maxMs`.
 * `ms` is the time the answer took (or the whole wait when it never came).
 */
export async function waitFor<T>(fn: () => Promise<T | undefined>, maxMs: number, stepMs = 500): Promise<{ value?: T; ok: boolean; ms: number }> {
  const t0 = Date.now();
  for (;;) {
    let v: T | undefined;
    try {
      v = await fn();
    } catch {
      v = undefined;
    }
    if (v !== undefined) return { value: v, ok: true, ms: Date.now() - t0 };
    if (Date.now() - t0 >= maxMs) return { ok: false, ms: Date.now() - t0 };
    await sleep(stepMs);
  }
}

/** WAL segment names of one timeline sort as strings: true when `a` is at or after `b`. */
export function walAtLeast(a: string | null | undefined, b: string): boolean {
  return !!a && a.length === b.length && a >= b;
}

/** `count, md5` over every row of a table, ordered by the key, for a side-by-side compare. */
export function digestSql(table: string, key = "id", cols = ["v"]): string {
  const parts = [key, ...cols].map((c) => `coalesce(${c}::text, '~')`).join(` || ':' || `);
  return `select count(*)::int as n, coalesce(md5(string_agg(${parts}, ',' order by ${key})), '') as h from ${table}`;
}

export interface Tried {
  ok: boolean;
  rows: Record<string, unknown>[];
  err?: string;
  code?: string;
  notices: string[];
}

/** One database session. Errors and notices come back as data. */
export class Sess {
  notices: string[] = [];
  constructor(
    readonly c: Client,
    private readonly pw: string,
  ) {
    c.on("notice", (n) => this.notices.push(`${n.severity ?? "NOTICE"}: ${n.message}`));
    c.on("error", () => undefined);
  }
  async q(sql: string, params: unknown[] = []): Promise<Tried> {
    this.notices = [];
    try {
      const r = await this.c.query(sql, params);
      const rows = (Array.isArray(r) ? (r[r.length - 1]?.rows ?? []) : (r.rows ?? [])) as Record<string, unknown>[];
      return { ok: true, rows, notices: [...this.notices] };
    } catch (e) {
      const pe = e as { message?: string; code?: string };
      return { ok: false, rows: [], err: redact(pe.message ?? String(e), this.pw), code: pe.code, notices: [...this.notices] };
    }
  }
  /** First column of the first row; "error: ..." text when the statement fails. */
  async one(sql: string): Promise<string> {
    const r = await this.q(sql);
    if (!r.ok) return `error: ${r.err}`;
    const v = Object.values(r.rows[0] ?? {})[0];
    return v === null || v === undefined ? "null" : String(v);
  }
  async end(): Promise<void> {
    await this.c.end().catch(() => undefined);
  }
}

export interface NodeOpts {
  /** Container name, `lab155-<module>-<role>`. */
  name: string;
  /** Loopback port for Postgres. */
  port: number;
  /** User network (created by the module) the container joins with its name as alias. */
  net?: string;
  /** `-c name=value` server settings. */
  settings?: Record<string, string>;
  /** `docker run -v` specs. */
  volumes?: string[];
  /** Shell run as root before the image entrypoint (ownership, files to restore). */
  prep?: string;
  memory?: string;
}

export class Node {
  constructor(
    readonly o: NodeOpts,
    readonly pw: string,
  ) {}

  /** Remove a leftover of a killed run, pull the image if it is not cached, start, wait. */
  async up(): Promise<void> {
    await this.down();
    await ensureImage();
    const args = ["run", "-d", "--name", this.o.name, "--memory", this.o.memory ?? "1500m", "-p", `127.0.0.1:${this.o.port}:5432`];
    if (this.o.net) args.push("--network", this.o.net, "--network-alias", this.o.name);
    for (const v of this.o.volumes ?? []) args.push("-v", v);
    args.push(
      "-e", "POSTGRES_PASSWORD", "-e", "POSTGRES_HOST=/var/run/postgresql", "-e", "PGPORT=5432", "-e", "POSTGRES_PORT=5432",
      "-e", "PGPASSWORD", "-e", "PGDATABASE=postgres", "-e", "POSTGRES_DB=postgres", "-e", "JWT_EXP=3600",
    );
    const pg = ["postgres", "-c", "config_file=/etc/postgresql/postgresql.conf"];
    for (const [k, v] of Object.entries(this.o.settings ?? {})) pg.push("-c", `${k}=${v}`);
    if (this.o.prep) args.push("--entrypoint", "sh", IMAGE_REF, "-c", `${this.o.prep}\nexec docker-entrypoint.sh "$@"`, "sh", ...pg);
    else args.push(IMAGE_REF, ...pg);
    await $`docker ${args}`.env({ ...process.env, POSTGRES_PASSWORD: this.pw, PGPASSWORD: this.pw }).quiet();
    await this.waitDb();
  }

  async down(): Promise<void> {
    await $`docker rm -f -v ${this.o.name}`.quiet().nothrow();
  }

  async stop(): Promise<void> {
    await $`docker stop -t 30 ${this.o.name}`.quiet();
  }

  private async waitDb(): Promise<void> {
    const deadline = Date.now() + 240_000;
    let last = "";
    while (Date.now() < deadline) {
      try {
        const a = await this.session();
        await a.c.query("select 1");
        await a.end();
        // The image's init runs a temporary server first; a second answer 2 s later
        // means the final server is the one answering.
        await sleep(2000);
        const b = await this.session();
        await b.c.query("select 1");
        await b.end();
        return;
      } catch (e) {
        last = redact((e as Error).message, this.pw);
        await sleep(1000);
      }
    }
    const logs = await this.logs(8);
    throw new Error(`${this.o.name} did not answer within 240 s: ${last}; log tail: ${logs}`);
  }

  async session(queryTimeoutMs = 120_000): Promise<Sess> {
    const c = new Client({
      host: "127.0.0.1",
      port: this.o.port,
      user: "supabase_admin",
      password: this.pw,
      database: "postgres",
      connectionTimeoutMillis: 10_000,
      query_timeout: queryTimeoutMs,
    });
    await c.connect();
    return new Sess(c, this.pw);
  }

  /** `docker exec` a shell command as `user`; output is redacted. */
  async sh(cmd: string, user = "postgres"): Promise<{ ok: boolean; out: string }> {
    const r = await $`docker exec -u ${user} ${this.o.name} sh -c ${cmd}`.quiet().nothrow();
    return { ok: r.exitCode === 0, out: redact((r.stdout.toString() + r.stderr.toString()).trim(), this.pw) };
  }

  async logs(tail = 20): Promise<string> {
    const r = await $`docker logs --tail ${tail} ${this.o.name}`.quiet().nothrow();
    return redact((r.stdout.toString() + r.stderr.toString()).trim(), this.pw).replace(/\s+/g, " ").slice(-600);
  }

  /** Log lines (whole log, redacted) that match `re`. */
  async logMatches(re: RegExp, max = 8): Promise<string[]> {
    const r = await $`docker logs ${this.o.name}`.quiet().nothrow();
    const all = redact(r.stdout.toString() + r.stderr.toString(), this.pw).split("\n");
    return all.filter((l) => re.test(l)).slice(-max);
  }
}

/** What every module records first: the build under test. */
export async function imageInfo(s: Sess): Promise<Record<string, string>> {
  return {
    image_tag: IMAGE_TAG,
    image_ref: IMAGE_REF,
    server_version: await s.one("show server_version"),
    orioledb_version: await s.one("select orioledb_version()"),
    default_table_access_method: await s.one("show default_table_access_method"),
  };
}

export const rndPw = () => randomBytes(16).toString("hex");

/** Create the extension the Oriole tables need (the image may already have it). */
export async function ensureOrioleExt(s: Sess): Promise<string> {
  const r = await s.q("create extension if not exists orioledb");
  return r.ok ? "ok" : `error: ${r.err}`;
}

export async function createNet(name: string): Promise<void> {
  await $`docker network rm ${name}`.quiet().nothrow();
  await $`docker network create ${name}`.quiet();
}

export async function removeNet(name: string): Promise<void> {
  await $`docker network rm ${name}`.quiet().nothrow();
}

export async function removeVolume(name: string): Promise<void> {
  await $`docker volume rm -f ${name}`.quiet().nothrow();
}

/** Create the network and volumes, start the nodes, run `fn`, always remove them all. */
export async function withNodes<T>(opts: { net?: string; volumes?: string[]; nodes: Node[] }, fn: () => Promise<T>): Promise<T> {
  try {
    if (opts.net) await createNet(opts.net);
    for (const v of opts.volumes ?? []) {
      await removeVolume(v);
      await $`docker volume create ${v}`.quiet();
    }
    await Promise.all(opts.nodes.map((n) => n.up()));
    return await fn();
  } finally {
    for (const n of opts.nodes) await n.down();
    if (opts.net) await removeNet(opts.net);
    for (const v of opts.volumes ?? []) await removeVolume(v);
  }
}
