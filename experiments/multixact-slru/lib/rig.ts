/**
 * Local rig for multixact-slru: throwaway Postgres containers on loopback, one
 * pgbench client container per run that shares the server's network namespace.
 *
 * Containers are named lab365-*, listen on 127.0.0.1:55461-55469 only, and run
 * with `--memory 2g --memory-swap 2g` (server) or `--memory 1g` (pgbench
 * client). No CPU limit is set: the Docker Desktop VM's CPUs are shared with
 * whatever else runs on it, and every run records the VM load average
 * (bench.ts) so a noisy neighbour shows up in the artifact.
 *
 * Only containers this experiment created are ever removed, by name.
 *
 * Images are pinned by digest. The stock images are the official `postgres`
 * images (Docker Hub), resolved from the local image store on 2026-12-03; the
 * Supabase images are the same Docker Hub builds pg-minor-17-11 pins.
 *
 * Password: PVLAB_LOCAL_DB_PASSWORD (written to .env by `make probe`,
 * gitignored). It rides `-e NAME` from the docker client's environment, never
 * as an argv value.
 */
import { $ } from "bun";
import { Client } from "pg";

export interface Img {
  key: "stock17" | "supa17" | "stock15" | "supa15";
  major: 15 | 17;
  kind: "stock" | "supabase";
  ref: string;
  /** Tag as people say it, for artifact cells. */
  label: string;
}

export const IMAGES: Record<Img["key"], Img> = {
  stock17: {
    key: "stock17",
    major: 17,
    kind: "stock",
    ref: "postgres:17@sha256:b8faeff7712663c2773a190181e1246e37e364b887611c04658c28b44e2408fe",
    label: "postgres:17",
  },
  supa17: {
    key: "supa17",
    major: 17,
    kind: "supabase",
    ref: "supabase/postgres:17.11.0.004@sha256:06ddc7962e11ab0f4f0334fd05671e97c30ea202f6e6a7113800bd3d6e416108",
    label: "supabase/postgres:17.11.0.004",
  },
  stock15: {
    key: "stock15",
    major: 15,
    kind: "stock",
    ref: "postgres:15@sha256:1aac5b49cefd627f02816141ca4ad012d6cc19460dfe02a9b5168a105be3fc53",
    label: "postgres:15",
  },
  supa15: {
    key: "supa15",
    major: 15,
    kind: "supabase",
    ref: "supabase/postgres:15.19.0.004@sha256:1aabcd9cfb8a58ecde50a6092b207bcbb5f6bdc45546fde35cfda5d3ab39c065",
    label: "supabase/postgres:15.19.0.004",
  },
};

/** The pgbench client is always the stock 17 image, so the client side is identical in every arm. */
export const CLIENT_IMAGE = IMAGES.stock17;

export const MEM = "2g";
export const CLIENT_MEM = "1g";
/**
 * The card assigns 55461-55469. 55461 and 55462 were held by another session's
 * container when this ran (2026-12-03), so the experiment allocates from
 * 55463 and refuses any port that already answers (see `portFree`).
 */
export const PORT_FIRST = 55463;
export const PORT_RANGE = [55461, 55469] as const;
export const PORT_LAST = PORT_RANGE[1];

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

export async function ensureImage(ref: string): Promise<boolean> {
  const have = await $`docker image inspect ${ref}`.quiet().nothrow();
  if (have.exitCode === 0) return true;
  const pulled = await $`docker pull ${ref}`.quiet().nothrow();
  return pulled.exitCode === 0;
}

/** Skip reason for a module, or undefined when the rig can run. */
export async function skipReason(): Promise<string | undefined> {
  if (!(await dockerOk())) return "docker is not reachable";
  if (!password()) return "PVLAB_LOCAL_DB_PASSWORD is not set (use `make probe`, which writes .env)";
  return undefined;
}

/** True when nothing accepts a TCP connection on 127.0.0.1:port. */
export async function portFree(port: number): Promise<boolean> {
  return await new Promise<boolean>((done) => {
    const sock = Bun.connect({
      hostname: "127.0.0.1",
      port,
      socket: { open(s) { s.end(); done(false); }, data() {}, error() { done(true); }, connectError() { done(true); } },
    });
    sock.catch(() => done(true));
  });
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

export class Server {
  /** Extra `-c name=value` server settings for this container (PG17 buffer GUCs). */
  constructor(
    readonly img: Img,
    readonly name: string,
    readonly port: number,
    readonly settings: Record<string, string> = {},
  ) {
    if (!name.startsWith("lab365-")) throw new Error(`refusing container name ${name}: must start with lab365-`);
    if (port < PORT_RANGE[0] || port > PORT_RANGE[1]) throw new Error(`port ${port} outside ${PORT_RANGE[0]}-${PORT_RANGE[1]}`);
  }

  /** The role that may CHECKPOINT, reset stats and read pg_control_*(): superuser on both images. */
  get adminUser(): string {
    return this.img.kind === "supabase" ? "supabase_admin" : "postgres";
  }

  async start(): Promise<void> {
    await this.remove();
    if (!(await portFree(this.port))) throw new Error(`port ${this.port} is already in use by another process`);
    const pw = password();
    const args = [
      "run", "-d", "--name", this.name,
      "--memory", MEM, "--memory-swap", MEM,
      "-p", `127.0.0.1:${this.port}:5432`,
      "-e", "POSTGRES_PASSWORD",
    ];
    if (this.img.kind === "supabase") {
      args.push(
        "-e", "POSTGRES_HOST=/var/run/postgresql", "-e", "PGPORT=5432", "-e", "POSTGRES_PORT=5432",
        "-e", "PGPASSWORD", "-e", "PGDATABASE=postgres", "-e", "POSTGRES_DB=postgres", "-e", "JWT_EXP=3600",
      );
    }
    args.push(this.img.ref, "postgres");
    if (this.img.kind === "supabase") args.push("-c", "config_file=/etc/postgresql/postgresql.conf");
    for (const [k, v] of Object.entries(this.settings)) args.push("-c", `${k}=${v}`);
    await $`docker ${args}`.env({ ...process.env, POSTGRES_PASSWORD: pw, PGPASSWORD: pw }).quiet();
    const deadline = Date.now() + 240_000;
    let lastErr = "";
    while (Date.now() < deadline) {
      try {
        const c = await this.client(this.adminUser);
        await c.query("select 1");
        await c.end();
        // The image's init runs a temporary server first; a second clean answer 2 s later means the final one answers.
        await sleep(2000);
        const c2 = await this.client(this.adminUser);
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

  /** Remove this container and its anonymous data volume. Only ever this experiment's own name. */
  async remove(): Promise<void> {
    await $`docker rm -f -v ${this.name}`.quiet().nothrow();
  }

  async client(user: string = "postgres", db = "postgres"): Promise<Client> {
    const c = new Client({
      host: "127.0.0.1",
      port: this.port,
      user,
      password: password(),
      database: db,
      connectionTimeoutMillis: 10_000,
    });
    await c.connect();
    return c;
  }

  async withClient<T>(user: string, fn: (c: Client) => Promise<T>): Promise<T> {
    const c = await this.client(user);
    try {
      return await fn(c);
    } finally {
      await c.end();
    }
  }

  /** VM-wide load average (the container shares the Docker Desktop VM kernel), "1m 5m 15m". */
  async vmLoad(): Promise<string> {
    const r = await $`docker exec ${this.name} cat /proc/loadavg`.quiet().nothrow();
    return r.stdout.toString().trim().split(" ").slice(0, 3).join(" ");
  }
}

/** Run `fn` with the servers started, and always remove them. */
export async function withServers<T>(servers: Server[], fn: () => Promise<T>): Promise<T> {
  try {
    for (const s of servers) await s.start();
    return await fn();
  } finally {
    for (const s of servers) await s.remove();
  }
}
