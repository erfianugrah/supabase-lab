/**
 * The local rig for hnsw-plan-shapes: one throwaway Postgres 17 container at a
 * time, started from a pinned image with a 2 GB memory limit, on loopback only.
 * Every container is named `lab368-*` and the rig removes only containers it
 * created (`docker rm -f -v <name>`), never a prefix match.
 *
 * Two images, both pinned by the manifest-list digest resolved on 2026-12-03
 * (`docker pull` of the tag, then `docker image inspect --format
 * '{{index .RepoDigests 0}}'`), so a re-run measures the same builds:
 *
 *   pgvector   pgvector/pgvector:0.8.7-pg17, the upstream pgvector project's
 *              image: the official postgres:17 image plus pgvector. Used for
 *              every module; settings are the image defaults plus the flags
 *              below.
 *   supabase   supabase/postgres:17.12.0.006, the public Supabase image.
 *              Used to read the bundled pgvector version (HP00) and to repeat
 *              the plan-shape module (HP01) on what Supabase ships.
 *
 * Both run with shared_buffers=512MB so the two are comparable, and
 * max_connections=50 (plus log_min_messages=fatal on the supabase image);
 * nothing else is overridden for the plan modules. The data directory lives in the
 * container's own anonymous volume, removed with `docker rm -v`.
 *
 * Passwords: PVLAB_LOCAL_DB_PASSWORD, written to .env (gitignored) by
 * `make probe`. It reaches docker through `-e NAME` from the client's
 * environment, never as an argument. Nothing here is a real credential.
 */
import { $ } from "bun";
import { Client } from "pg";

export type ImageKey = "pgvector" | "supabase";

export interface Image {
  key: ImageKey;
  tag: string;
  ref: string;
  /** Superuser the rig connects as. */
  user: string;
  /** Loopback port range slot, so concurrent leftovers are easy to tell apart. */
  portBase: number;
}

export const IMAGES: Record<ImageKey, Image> = {
  pgvector: {
    key: "pgvector",
    tag: "pgvector/pgvector:0.8.7-pg17",
    ref: "pgvector/pgvector:0.8.7-pg17@sha256:b513c48566e4777cd3370451400000c78eda6a08131d68f4c31d4a76f27bd8fd",
    user: "postgres",
    portBase: 55471,
  },
  supabase: {
    key: "supabase",
    tag: "supabase/postgres:17.12.0.006",
    ref: "supabase/postgres:17.12.0.006@sha256:1fe65f6411963e7aee04b9bbf4dbec784879cf179e447ca54b040454bb01e6a7",
    user: "supabase_admin",
    portBase: 55472,
  },
};

/** HPL_IMAGES=pgvector or supabase or pgvector,supabase (default both). */
export function images(): Image[] {
  const want = (process.env.HPL_IMAGES ?? "pgvector,supabase").split(",").map((s) => s.trim());
  return (Object.values(IMAGES) as Image[]).filter((i) => want.includes(i.key));
}

/** The one image modules other than HP00 and HP01 run on. */
export function primary(): Image {
  return IMAGES.pgvector;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function password(): string {
  return process.env.PVLAB_LOCAL_DB_PASSWORD ?? "";
}

export async function dockerOk(): Promise<boolean> {
  try {
    await $`docker info`.quiet();
    return true;
  } catch {
    return false;
  }
}

export async function ensureImage(ref: string): Promise<void> {
  const have = await $`docker image inspect ${ref}`.quiet().nothrow();
  if (have.exitCode !== 0) await $`docker pull ${ref}`.quiet();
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

export interface RigOpts {
  /** Container name suffix: the container is `lab368-<role>`. */
  role: string;
  /** Loopback port. */
  port: number;
  /** Extra `-c name=value` server settings (applied at start). */
  settings?: Record<string, string>;
  /** `--memory`, default 2g (the cap this experiment may use). */
  memory?: string;
  /** `--shm-size`, default 1g (a ceiling: parallel HNSW builds ask for dynamic shared memory). */
  shm?: string;
}

export class Rig {
  readonly name: string;
  constructor(
    readonly img: Image,
    readonly o: RigOpts,
  ) {
    this.name = `lab368-${o.role}`;
  }

  /** Remove a leftover of this rig's own container, then start it and wait until it answers over TCP. */
  async start(): Promise<void> {
    await ensureImage(this.img.ref);
    await $`docker rm -f -v ${this.name}`.quiet().nothrow();
    const pw = password();
    const settings: Record<string, string> = {
      shared_buffers: "512MB",
      max_connections: "50",
      ...(this.o.settings ?? {}),
    };
    const sets = Object.entries(settings).flatMap(([k, v]) => ["-c", `${k}=${v}`]);
    // An argument array, not a multi-line template: Bun's shell treats a newline as a command separator.
    const args = [
      "run", "-d", "--name", this.name,
      "--memory", this.o.memory ?? "2g", "--memory-swap", this.o.memory ?? "2g",
      "--shm-size", this.o.shm ?? "1g",
      "-p", `127.0.0.1:${this.o.port}:5432`,
      "-e", "POSTGRES_PASSWORD",
    ];
    if (this.img.key === "supabase") {
      args.push(
        "-e", "POSTGRES_HOST=/var/run/postgresql", "-e", "PGPORT=5432", "-e", "POSTGRES_PORT=5432",
        "-e", "PGPASSWORD", "-e", "PGDATABASE=postgres", "-e", "POSTGRES_DB=postgres", "-e", "JWT_EXP=3600",
        this.img.ref, "postgres", "-c", "config_file=/etc/postgresql/postgresql.conf", "-c", "log_min_messages=fatal",
      );
    } else {
      args.push(this.img.ref, "postgres");
    }
    args.push(...sets);
    await $`docker ${args}`.env({ ...process.env, POSTGRES_PASSWORD: pw, PGPASSWORD: pw }).quiet();
    const deadline = Date.now() + 240_000;
    let lastErr = "";
    while (Date.now() < deadline) {
      try {
        const c = await this.client();
        await c.query("select 1");
        await c.end();
        // The image's init runs a temporary server first; a second clean answer
        // 3 s later means the final server is the one answering.
        await sleep(3000);
        const c2 = await this.client();
        await c2.query("select 1");
        await c2.end();
        return;
      } catch (e) {
        lastErr = (e as Error).message;
        await sleep(1000);
      }
    }
    throw new Error(`${this.name} did not answer within 240 s: ${lastErr}`);
  }

  /** Remove this rig's container and its anonymous volume. */
  async destroy(): Promise<void> {
    await $`docker rm -f -v ${this.name}`.quiet().nothrow();
  }

  /** Fast shutdown (SIGINT) and restart on the same data directory. */
  async restartClean(): Promise<void> {
    await $`docker kill --signal=SIGINT ${this.name}`.quiet().nothrow();
    await $`docker wait ${this.name}`.quiet().nothrow();
    await $`docker start ${this.name}`.quiet();
    await this.waitUp();
  }

  /** SIGKILL the container (no shutdown checkpoint) and start it again: crash recovery. */
  async restartKilled(): Promise<void> {
    await $`docker kill --signal=SIGKILL ${this.name}`.quiet().nothrow();
    await $`docker wait ${this.name}`.quiet().nothrow();
    await $`docker start ${this.name}`.quiet();
    await this.waitUp();
  }

  private async waitUp(): Promise<void> {
    const deadline = Date.now() + 240_000;
    let lastErr = "";
    while (Date.now() < deadline) {
      try {
        const c = await this.client();
        await c.query("select 1");
        await c.end();
        return;
      } catch (e) {
        lastErr = (e as Error).message;
        await sleep(1000);
      }
    }
    throw new Error(`${this.name} did not answer after restart within 240 s: ${lastErr}`);
  }

  async client(db = "postgres"): Promise<Client> {
    const c = new Client({
      host: "127.0.0.1",
      port: this.o.port,
      user: this.img.user,
      password: password(),
      database: db,
      connectionTimeoutMillis: 10_000,
    });
    // An idle connection the server closes (a crash, a kill) emits 'error'; unhandled it kills the whole run.
    c.on("error", (e) => this.clientErrors.push(e.message));
    await c.connect();
    return c;
  }

  /** Errors emitted by client connections outside a query (server closed the connection, ...). */
  clientErrors: string[] = [];

  /** Run a command inside the container; returns stdout+stderr and the exit code. */
  async exec(cmd: string[]): Promise<{ out: string; code: number }> {
    const r = await $`docker exec ${this.name} ${cmd}`.quiet().nothrow();
    return { out: (r.stdout.toString() + r.stderr.toString()).trim(), code: r.exitCode };
  }

  /** `docker logs` of this container (stdout+stderr), for server log lines. */
  async logs(): Promise<string> {
    const r = await $`docker logs ${this.name}`.quiet().nothrow();
    return r.stdout.toString() + r.stderr.toString();
  }
}

/** Run `fn` against a started rig and always remove the container afterwards. */
export async function withRig<T>(img: Image, o: RigOpts, fn: (r: Rig) => Promise<T>): Promise<T> {
  const r = new Rig(img, o);
  await r.start();
  try {
    return await fn(r);
  } finally {
    await r.destroy();
  }
}

/** Skip reason for a module, or undefined when the rig can run. */
export async function skipReason(): Promise<string | undefined> {
  if (!(await dockerOk())) return "docker is not reachable";
  if (!password()) return "PVLAB_LOCAL_DB_PASSWORD is not set (run `make probe`, which writes .env)";
  return undefined;
}

/** Host facts a RUNLOG header needs: load average and CPU count at the time of the run. */
export async function hostFacts(): Promise<Record<string, string | number>> {
  const up = await $`uptime`.quiet().nothrow();
  const info = await $`docker info --format ${"{{.ServerVersion}}|{{.NCPU}}|{{.MemTotal}}|{{.OSType}}/{{.Architecture}}"}`
    .quiet()
    .nothrow();
  const [ver, ncpu, mem, arch] = info.stdout.toString().trim().split("|");
  const load = /load averages?: ([\d.]+)[, ]+([\d.]+)[, ]+([\d.]+)/.exec(up.stdout.toString());
  return {
    docker_server: ver ?? "?",
    docker_vm_cpus: Number(ncpu ?? 0),
    docker_vm_mem_gb: Math.round((Number(mem ?? 0) / 1024 ** 3) * 10) / 10,
    docker_vm_platform: arch ?? "?",
    host_load_1m: load ? Number(load[1]) : -1,
    host_load_5m: load ? Number(load[2]) : -1,
  };
}
