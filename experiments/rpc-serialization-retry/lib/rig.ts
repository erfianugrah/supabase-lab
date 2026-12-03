/**
 * The local rig for rpc-serialization-retry: one throwaway supabase/postgres
 * container and one PostgREST container (a pinned version) at a time, on a
 * private Docker network, both limited to 1 GB of memory.
 *
 * Names and ports (this experiment only; `make clean` removes exactly the
 * containers carrying the label `lab364=1` and the network):
 *
 *   network   lab364-net
 *   postgres  lab364-pg      127.0.0.1:55491 -> 5432
 *   postgrest lab364-pgrst   127.0.0.1:55492 -> 3000
 *
 * The Postgres data directory is a tmpfs. The experiment makes a server write
 * error lines as fast as it can; on a shared Docker VM that is disk another
 * process may need. The server log stays on stderr, which is how the image
 * ships it (`logging_collector = off`), and is read back with `docker logs`;
 * the json-file driver is capped at 100 MB, so a run that went wrong cannot
 * fill the VM, and the modules stop a loop well before the cap.
 *
 * Passwords: PVLAB_LOCAL_DB_PASSWORD, written to .env (gitignored) by
 * `make probe`. It reaches Docker through the client's environment
 * (`-e NAME`), not argv. Nothing here is a real credential.
 */
import { mkdtemp, rmdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "pg";
import { FIXTURES } from "./fixtures";
import { PG_IMAGE, type VersionSpec } from "./versions";
import { countOccurrences, hasqlTransactionVersions, type Reply } from "./measure";

export const LABEL = "lab364=1";
export const NETWORK = "lab364-net";
export const PG_NAME = "lab364-pg";
export const API_NAME = "lab364-pgrst";
export const PG_PORT = 55491;
export const API_PORT = 55492;
export const DATA = "/var/lib/postgresql/data";
/**
 * json-file driver cap for the Postgres container's log (max-file 1: past the cap the file is dropped and starts again, so
 * a later read is SMALLER than an earlier one; trial.ts marks such a delta invalid). 400 MB holds one version's RS01 run.
 * The first full run of RS01 used 100 MB and lost the error-line count of trial 3 in three versions to it.
 */
export const LOG_CAP_BYTES = 400 * 1024 * 1024;

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const password = (): string => process.env.PVLAB_LOCAL_DB_PASSWORD ?? "";

export async function dockerOk(): Promise<boolean> {
  return (await docker(["info"], {}, 30_000)).code === 0;
}

/** Skip reason for a module, or undefined when the rig can run. */
export async function skipReason(): Promise<string | undefined> {
  if (!(await dockerOk())) return "docker is not reachable";
  if (!password()) return "PVLAB_LOCAL_DB_PASSWORD is not set (use `make probe`, which writes .env)";
  return undefined;
}

export interface Ran {
  code: number;
  out: string;
  err: string;
}

/**
 * Run a command with piped output and a deadline; never throws. Bun's shell
 * (`$`) hung once on `docker logs` with no child left and no output pending
 * (the first full run of RS02, 2026-12-03, 11 minutes before it was killed),
 * so every subprocess here goes through Bun.spawn with a kill timer.
 */
export async function spawnBytes(argv: string[], env: Record<string, string> = {}, timeoutMs = 120_000): Promise<{ code: number; out: Buffer; err: Buffer; timedOut: boolean }> {
  const proc = Bun.spawn(argv, { env: { ...process.env, ...env }, stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    proc.kill(9);
  }, timeoutMs);
  try {
    const [out, err] = await Promise.all([new Response(proc.stdout).arrayBuffer(), new Response(proc.stderr).arrayBuffer()]);
    const code = await proc.exited;
    return { code, out: Buffer.from(out), err: Buffer.from(err), timedOut };
  } finally {
    clearTimeout(timer);
  }
}

/** Run docker with an argument array; never throws. Secrets ride the environment, not argv. */
export async function docker(args: string[], env: Record<string, string> = {}, timeoutMs = 120_000): Promise<Ran> {
  const r = await spawnBytes(["docker", ...args], env, timeoutMs);
  return { code: r.timedOut ? 124 : r.code, out: r.out.toString(), err: r.timedOut ? `${r.err.toString()}(timed out after ${timeoutMs} ms)` : r.err.toString() };
}

export async function ensureImage(ref: string): Promise<void> {
  const have = await docker(["image", "inspect", ref]);
  if (have.code !== 0) {
    const pulled = await docker(["pull", ref], {}, 900_000);
    if (pulled.code !== 0) throw new Error(`docker pull ${ref} failed: ${pulled.err.trim()}`);
  }
}

/** Remove this experiment's containers (by label) and its network, and nothing else. */
export async function cleanup(): Promise<void> {
  const ids = (await docker(["ps", "-aq", "--filter", `label=${LABEL}`])).out.split("\n").map((s) => s.trim()).filter(Boolean);
  if (ids.length) await docker(["rm", "-f", "-v", ...ids]);
  await docker(["network", "rm", NETWORK]);
}

export interface Tried {
  ok: boolean;
  rows: Record<string, unknown>[];
  err?: string;
  code?: string;
}

/** Run one statement; an error is returned as data, never thrown. */
export async function tryq(c: Client, sql: string, params: unknown[] = []): Promise<Tried> {
  try {
    const r = await c.query(sql, params);
    return { ok: true, rows: (r.rows ?? []) as Record<string, unknown>[] };
  } catch (e) {
    const pe = e as { message?: string; code?: string };
    return { ok: false, rows: [], err: pe.message ?? String(e), code: pe.code };
  }
}

/** One value from the first row of a statement that must succeed. */
export async function one<T = string>(c: Client, sql: string, params: unknown[] = []): Promise<T> {
  const r = await c.query(sql, params);
  return Object.values(r.rows[0] ?? {})[0] as T;
}

/** The server's own settings the modules quote. Values come from the running server, never from recall. */
export async function setting(c: Client, name: string): Promise<string> {
  return one(c, "select setting || coalesce(unit, '') from pg_settings where name = $1", [name]);
}

export class Stack {
  private ctlClient?: Client;
  constructor(readonly spec: VersionSpec) {}

  /** Network, Postgres (extra `-c` settings optional), fixtures. PostgREST is started separately. */
  async up(extra: string[] = []): Promise<void> {
    await cleanup();
    await ensureImage(PG_IMAGE);
    await ensureImage(this.spec.ref);
    const net = await docker(["network", "create", "--label", LABEL, NETWORK]);
    if (net.code !== 0) throw new Error(`network create failed: ${net.err.trim()}`);
    const pw = password();
    const args = [
      "run", "-d", "--name", PG_NAME, "--label", LABEL, "--network", NETWORK, "--memory", "1g",
      "--tmpfs", `${DATA}:rw,size=500m`,
      "--log-driver", "json-file", "--log-opt", `max-size=${LOG_CAP_BYTES / 1024 / 1024}m`, "--log-opt", "max-file=1",
      "-p", `127.0.0.1:${PG_PORT}:5432`,
      "-e", "POSTGRES_PASSWORD", "-e", "POSTGRES_HOST=/var/run/postgresql",
      "-e", "PGPORT=5432", "-e", "POSTGRES_PORT=5432", "-e", "PGDATABASE=postgres", "-e", "POSTGRES_DB=postgres", "-e", "JWT_EXP=3600",
      PG_IMAGE, "postgres", "-D", "/etc/postgresql", ...extra,
    ];
    const run = await docker(args, { POSTGRES_PASSWORD: pw });
    if (run.code !== 0) throw new Error(`postgres container failed to start: ${run.err.trim()}`);
    await this.waitPg();
    const admin = await this.ctl();
    // The image creates `authenticator` without a password a client can use; PostgREST logs in as it.
    await admin.query(`alter role authenticator with login password '${pw}'`);
    const pgc = await this.client("postgres");
    try {
      await pgc.query(FIXTURES);
    } finally {
      await pgc.end();
    }
  }

  private async waitPg(): Promise<void> {
    const deadline = Date.now() + 240_000;
    let last = "";
    while (Date.now() < deadline) {
      try {
        const c = await this.client("supabase_admin");
        await c.query("select 1");
        await c.end();
        // The image's init runs a temporary server first; a second answer 2 s later is the final one.
        await sleep(2000);
        const c2 = await this.client("supabase_admin");
        await c2.query("select 1");
        await c2.end();
        return;
      } catch (e) {
        last = (e as Error).message;
        await sleep(1000);
      }
    }
    throw new Error(`postgres did not answer within 240 s: ${last}`);
  }

  async client(user: "postgres" | "supabase_admin" | "authenticator"): Promise<Client> {
    // query_timeout: a probe query that never answers must fail, not park the module.
    const c = new Client({ host: "127.0.0.1", port: PG_PORT, user, password: password(), database: "postgres", connectionTimeoutMillis: 10_000, query_timeout: 120_000 });
    await c.connect();
    return c;
  }

  /** A long-lived `supabase_admin` connection for counters; reconnects if it was ended. */
  async ctl(): Promise<Client> {
    if (this.ctlClient) {
      const alive = await tryq(this.ctlClient, "select 1");
      if (alive.ok) return this.ctlClient;
      await this.ctlClient.end().catch(() => {});
    }
    this.ctlClient = await this.client("supabase_admin");
    return this.ctlClient;
  }

  /** `alter system` + reload, as the superuser. Pass [] to reset what these names set. */
  async setServer(sets: Record<string, string>): Promise<void> {
    const c = await this.ctl();
    for (const [k, v] of Object.entries(sets)) await c.query(`alter system set ${k} = '${v.replace(/'/g, "''")}'`);
    await c.query("select pg_reload_conf()");
    await sleep(300);
  }

  async resetServer(names: string[]): Promise<void> {
    const c = await this.ctl();
    for (const k of names) await c.query(`alter system reset ${k}`);
    await c.query("select pg_reload_conf()");
    await sleep(300);
  }

  /** Start PostgREST at this stack's version. `env` adds PGRST_* settings. Waits until it serves. */
  async startApi(env: Record<string, string> = {}): Promise<void> {
    await this.stopApi();
    const dbUri = `postgres://authenticator:${password()}@${PG_NAME}:5432/postgres`;
    const extra = Object.entries(env).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
    const args = [
      "run", "-d", "--name", API_NAME, "--label", LABEL, "--network", NETWORK, "--memory", "1g",
      "-p", `127.0.0.1:${API_PORT}:3000`,
      "-e", "PGRST_DB_URI", "-e", "PGRST_DB_SCHEMAS=public", "-e", "PGRST_DB_ANON_ROLE=anon", "-e", "PGRST_SERVER_HOST=0.0.0.0",
      ...extra, this.spec.ref,
    ];
    const run = await docker(args, { PGRST_DB_URI: dbUri });
    if (run.code !== 0) throw new Error(`postgrest container failed to start: ${run.err.trim()}`);
    const deadline = Date.now() + 60_000;
    let last = "";
    while (Date.now() < deadline) {
      const r = await call("/rpc/rs_ping", { timeoutMs: 3000 });
      if (r.kind === "response" && r.status === 200) return;
      last = r.kind === "response" ? `HTTP ${r.status} ${r.body ?? ""}` : r.kind;
      await sleep(500);
    }
    const tail = await docker(["logs", "--tail", "20", API_NAME]);
    throw new Error(`postgrest ${this.spec.v} did not serve within 60 s (${last}): ${(tail.out + tail.err).slice(-400)}`);
  }

  /** Kill the PostgREST container (SIGKILL). Its connections close, so any loop in a backend ends. */
  async stopApi(): Promise<void> {
    await docker(["rm", "-f", API_NAME]);
  }

  /** Drop PostgREST and Postgres and the network. */
  async down(): Promise<void> {
    if (this.ctlClient) await this.ctlClient.end().catch(() => {});
    this.ctlClient = undefined;
    await cleanup();
  }
}

/** `fn` against a freshly started stack (no PostgREST yet), always torn down. */
export async function withStack<T>(spec: VersionSpec, fn: (s: Stack) => Promise<T>, extra: string[] = []): Promise<T> {
  const s = new Stack(spec);
  try {
    await s.up(extra);
    return await fn(s);
  } finally {
    await s.down();
  }
}

/** One HTTP call to PostgREST. A client timeout aborts the fetch, which closes the connection. */
export async function call(
  path: string,
  o: { method?: "GET" | "POST"; body?: string; timeoutMs: number; headers?: Record<string, string> },
): Promise<Reply> {
  const method = o.method ?? "POST";
  const t0 = performance.now();
  try {
    const res = await fetch(`http://127.0.0.1:${API_PORT}${path}`, {
      method,
      headers: { "content-type": "application/json", ...o.headers },
      body: method === "GET" ? undefined : (o.body ?? "{}"),
      signal: AbortSignal.timeout(o.timeoutMs),
    });
    const body = await res.text();
    return { kind: "response", status: res.status, body, ms: performance.now() - t0 };
  } catch (e) {
    const name = (e as Error).name;
    const kind = name === "TimeoutError" || name === "AbortError" ? "client_timeout" : "error";
    return { kind, ms: performance.now() - t0 };
  }
}

/**
 * The same request over a raw TCP socket that the client closes after `holdMs`,
 * so "the client gave up" does not depend on how fetch implements an abort.
 * Returns the number of response bytes received before the close (0 = none).
 */
export async function callRaw(path: string, holdMs: number, body = "{}"): Promise<{ received: number }> {
  let received = 0;
  const req =
    `POST ${path} HTTP/1.1\r\nHost: 127.0.0.1:${API_PORT}\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`;
  const sock = await Bun.connect({
    hostname: "127.0.0.1",
    port: API_PORT,
    socket: {
      open(s) {
        s.write(req);
      },
      data(_s, d) {
        received += d.length;
      },
      close() {},
      error() {},
    },
  });
  await sleep(holdMs);
  sock.end();
  return { received };
}

export interface Snap {
  /** Entries into a counted function (sequence). */
  attempts: number;
  /** pg_stat_database.xact_rollback for the postgres database. */
  rollbacks: number;
  /** MultiXactIds created since the database's oldest (mxid_age of datminmxid). */
  mxid: number;
  /** Server log bytes on stderr since the container started (docker logs). */
  logBytes: number;
  /** Lines `ERROR:  try again` in that log. */
  errLines: number;
  /** WAL insert position, for a byte difference. */
  lsn: string;
}

/** Everything a trial compares before and after. Reads the log last, after stats have settled. */
export async function snap(s: Stack): Promise<Snap> {
  const c = await s.ctl();
  const r = (
    await c.query(
      `select (select case when is_called then last_value else 0 end from public.rs_attempts)::bigint as att,
              (select xact_rollback from pg_stat_database where datname = 'postgres')::bigint as rb,
              (select mxid_age(datminmxid) from pg_database where datname = 'postgres')::bigint as mx,
              pg_current_wal_lsn()::text as lsn`,
    )
  ).rows[0] as { att: string; rb: string; mx: string; lsn: string };
  const log = await pgLog();
  return {
    attempts: Number(r.att),
    rollbacks: Number(r.rb),
    mxid: Number(r.mx),
    logBytes: log.bytes,
    errLines: countOccurrences(log.text, "ERROR:  try again"),
    lsn: r.lsn,
  };
}

export async function walBytes(s: Stack, from: string, to: string): Promise<number> {
  const c = await s.ctl();
  return Number(await one(c, "select pg_wal_lsn_diff($1::pg_lsn, $2::pg_lsn)::bigint", [to, from]));
}

/** The Postgres container's log as docker holds it (stdout and stderr together), and its byte length. Retried once on a timeout. */
export async function pgLog(): Promise<{ bytes: number; text: string }> {
  for (let attempt = 1; ; attempt++) {
    const r = await spawnBytes(["docker", "logs", PG_NAME], {}, 60_000);
    if (!r.timedOut && r.code === 0) return { bytes: r.out.length + r.err.length, text: r.out.toString() + r.err.toString() };
    if (attempt >= 2) throw new Error(`docker logs ${PG_NAME} failed twice (exit ${r.code}, timed out: ${r.timedOut})`);
  }
}

export async function attemptsNow(s: Stack): Promise<number> {
  const c = await s.ctl();
  return Number(await one(c, "select case when is_called then last_value else 0 end from public.rs_attempts"));
}

export async function resetAttempts(s: Stack): Promise<void> {
  const c = await s.ctl();
  await c.query("select setval('public.rs_attempts', 1, false)");
}

export interface Backend {
  pid: number;
  state: string;
  query: string;
}

/** PostgREST's request backends (not its LISTEN connection) as pg_stat_activity shows them. */
export async function apiBackends(s: Stack): Promise<Backend[]> {
  const c = await s.ctl();
  const r = await c.query(
    `select pid, state, left(query, 60) as query from pg_stat_activity
      where usename = 'authenticator' and datname = 'postgres' and query not like 'LISTEN%' order by pid`,
  );
  return r.rows as Backend[];
}

export async function terminateApiBackends(s: Stack): Promise<number> {
  const c = await s.ctl();
  const r = await c.query(
    `select count(*) filter (where pg_terminate_backend(pid)) as n from pg_stat_activity
      where usename = 'authenticator' and datname = 'postgres' and query not like 'LISTEN%'`,
  );
  return Number((r.rows[0] as { n: string }).n);
}

/** Apparent bytes of the two multixact SLRU directories (offsets, members), read inside the container. */
export async function multixactBytes(): Promise<{ offsets: number; members: number }> {
  const r = await docker(["exec", PG_NAME, "sh", "-c", `du -sb ${DATA}/pg_multixact/offsets ${DATA}/pg_multixact/members | cut -f1`]);
  const [offsets, members] = r.out.trim().split("\n").map(Number);
  return { offsets: offsets ?? Number.NaN, members: members ?? Number.NaN };
}

/** One CPU sample (percent of one core, as docker reports it) for a container; NaN when unavailable. */
export async function cpuPct(name: string): Promise<number> {
  const r = await docker(["stats", "--no-stream", "--format", "{{.CPUPerc}}", name]);
  return Number.parseFloat(r.out.trim().replace("%", ""));
}

/** Context for reading rates: how busy was the shared Docker host. */
export async function hostContext(): Promise<Record<string, string | number>> {
  const info = await docker(["info", "--format", "{{.ServerVersion}}|{{.NCPU}}|{{.MemTotal}}|{{.KernelVersion}}|{{.Architecture}}"]);
  const [ver, ncpu, mem, kernel, arch] = info.out.trim().split("|");
  const running = (await docker(["ps", "-q"])).out.split("\n").filter(Boolean).length;
  return {
    docker_server: ver ?? "?",
    docker_cpus: Number(ncpu),
    docker_mem_gib: Math.round((Number(mem) / 2 ** 30) * 10) / 10,
    docker_kernel: kernel ?? "?",
    docker_arch: arch ?? "?",
    containers_running_on_host: running,
  };
}

/**
 * The hasql-transaction version(s) linked into an image's PostgREST binary: the
 * binary is copied out of a created (never started) container into a temporary
 * file and read for the string `hasql-transaction-<version>`, then the file,
 * its directory and the container are removed.
 */
export async function embeddedHasqlTransaction(ref: string): Promise<string> {
  const name = "lab364-extract";
  const dir = await mkdtemp(join(tmpdir(), "lab364-"));
  const dest = join(dir, "postgrest");
  try {
    const created = await docker(["create", "--label", LABEL, "--name", name, ref]);
    if (created.code !== 0) return `(container create failed: ${created.err.trim()})`;
    let cp = await docker(["cp", `${name}:/bin/postgrest`, dest]);
    if (cp.code !== 0) cp = await docker(["cp", `${name}:/usr/bin/postgrest`, dest]);
    if (cp.code !== 0) return `(binary not found: ${cp.err.trim()})`;
    const text = Buffer.from(await Bun.file(dest).arrayBuffer()).toString("latin1");
    const found = hasqlTransactionVersions(text);
    return found.length ? found.join(",") : "(string not found)";
  } finally {
    await docker(["rm", "-f", name]);
    await unlink(dest).catch(() => {});
    await rmdir(dir).catch(() => {});
  }
}
