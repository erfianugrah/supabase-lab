/**
 * The local rig for lock-table: one throwaway Postgres container at a time,
 * named lab362-<slot>, on a loopback port, --memory 1g, with the settings under
 * test passed as `-c name=value` on the server command line (so the image's own
 * postgresql.conf stays untouched and `pg_settings.source` reads
 * "command line").
 *
 * Images are pinned by digest. The two supabase/postgres builds are the
 * manifest-list digests pg-minor-17-11 resolved on 2026-10-10; the stock image
 * is the digest `docker image inspect` reported for `postgres:17-alpine` on the
 * run host on 2026-12-03 (arm64 build).
 *
 * Data directory: the image's own anonymous volume by default (LT_DATA=disk).
 * LT_DATA=tmpfs puts it on a tmpfs instead (and the dumps directory too): the
 * Docker VM's disk was at 100% on the run host for part of 2026-12-03 (every
 * container's initdb failed with "No space left on device" while other labs were
 * writing), and the lock table lives in shared memory, not on the data volume.
 * A tmpfs does not survive `docker restart`, so the restart test in LT01 always
 * uses disk. WAL is capped with max_wal_size / min_wal_size so a tmpfs holds it;
 * those two settings are the only ones this rig sets besides
 * `log_min_messages` and the ones under test, in either mode.
 *
 * Passwords: PVLAB_LOCAL_DB_PASSWORD (written to .env, gitignored, by
 * `make probe`). Nothing here is a real credential; it still rides `-e NAME`
 * from the docker client's environment, never argv.
 */
import { $ } from "bun";
import { Client } from "pg";

export type ImageKey = "sb17" | "sb17b" | "sb15" | "stock17";

export interface Img {
  key: ImageKey;
  label: string;
  ref: string;
  kind: "supabase" | "stock";
  /** Superuser the rig connects as. */
  admin: string;
  major: 15 | 17;
}

export const IMAGES: Record<ImageKey, Img> = {
  sb17: {
    key: "sb17",
    label: "supabase/postgres 17.6.1.178",
    ref: "supabase/postgres:17.6.1.178@sha256:c282d393ae56fd165b7ada2ddbac55e582a601b86f3840aa2bbc112e43d3a570",
    kind: "supabase",
    admin: "supabase_admin",
    major: 17,
  },
  sb17b: {
    key: "sb17b",
    label: "supabase/postgres 17.11.0.004",
    ref: "supabase/postgres:17.11.0.004@sha256:06ddc7962e11ab0f4f0334fd05671e97c30ea202f6e6a7113800bd3d6e416108",
    kind: "supabase",
    admin: "supabase_admin",
    major: 17,
  },
  sb15: {
    key: "sb15",
    label: "supabase/postgres 15.14.1.178",
    ref: "supabase/postgres:15.14.1.178@sha256:69d8252ea850390f9def997098deb7e52429dd39d336d53833a5399e42bd1877",
    kind: "supabase",
    admin: "supabase_admin",
    major: 15,
  },
  stock17: {
    key: "stock17",
    label: "postgres:17-alpine",
    ref: "postgres:17-alpine@sha256:3540c0362c809df084ffac0ae69fe794515f9de92692f02178bcdce0ef0302ac",
    kind: "stock",
    admin: "postgres",
    major: 17,
  },
};

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function password(): string {
  return process.env.PVLAB_LOCAL_DB_PASSWORD ?? "";
}

const PORT_BASE = Number(process.env.LT_PORT_BASE ?? "55451");
/** 55457 is held by another lab's container on the run host; slots stay inside 55451-55456. */
export const MAX_SLOT = 5;

export function portFor(slot: number): number {
  if (slot < 0 || slot > MAX_SLOT) throw new Error(`slot ${slot} outside 0..${MAX_SLOT}`);
  return PORT_BASE + slot;
}

export function containerName(slot: number): string {
  return `lab362-${slot}`;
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
  hint?: string;
  detail?: string;
  code?: string;
}

/** Run one statement; an error is returned as data, never thrown. */
export async function tryq(c: Client, sql: string, params: unknown[] = []): Promise<Tried> {
  try {
    const r = await c.query(sql, params);
    return { ok: true, rows: (r.rows ?? []) as Record<string, unknown>[] };
  } catch (e) {
    const pe = e as { message?: string; code?: string; hint?: string; detail?: string };
    return { ok: false, rows: [], err: pe.message ?? String(e), code: pe.code, hint: pe.hint, detail: pe.detail };
  }
}

export async function one<T = string>(c: Client, sql: string, params: unknown[] = []): Promise<T> {
  const r = await c.query(sql, params);
  return Object.values(r.rows[0] ?? {})[0] as T;
}

export interface ServerOpts {
  image: ImageKey;
  /** Settings under test, passed as `-c name=value`. */
  settings?: Record<string, string | number>;
  slot?: number;
  /** Override LT_DATA for this server. */
  data?: "disk" | "tmpfs";
}

export class Server {
  readonly img: Img;
  readonly slot: number;
  readonly port: number;
  readonly name: string;
  readonly settings: Record<string, string | number>;
  readonly data: "disk" | "tmpfs";
  startedAt = 0;

  constructor(opts: ServerOpts) {
    this.img = IMAGES[opts.image];
    this.slot = opts.slot ?? Number(process.env.LT_SLOT ?? "0");
    this.port = portFor(this.slot);
    this.name = containerName(this.slot);
    this.settings = opts.settings ?? {};
    this.data = opts.data ?? (process.env.LT_DATA === "tmpfs" ? "tmpfs" : "disk");
  }

  private args(): string[] {
    const pw = "POSTGRES_PASSWORD";
    const a = ["run", "-d", "--name", this.name, "--memory", "1g", "-p", `127.0.0.1:${this.port}:5432`, "-e", pw];
    if (this.data === "tmpfs") {
      const mb = Number(process.env.LT_TMPFS_MB ?? "600");
      a.push("--tmpfs", `/var/lib/postgresql/data:rw,size=${mb}m`, "--tmpfs", "/dumps:rw,size=300m,mode=1777");
    } else {
      a.push("-v", "/dumps");
    }
    if (this.img.kind === "supabase") {
      a.push(
        "-e", "POSTGRES_HOST=/var/run/postgresql", "-e", "PGPORT=5432", "-e", "POSTGRES_PORT=5432",
        "-e", "PGPASSWORD", "-e", "PGDATABASE=postgres", "-e", "POSTGRES_DB=postgres", "-e", "JWT_EXP=3600",
      );
    }
    a.push(this.img.ref);
    if (this.img.kind === "supabase") a.push("postgres", "-c", "config_file=/etc/postgresql/postgresql.conf");
    for (const [k, v] of [
      ["log_min_messages", "fatal"],
      ["max_wal_size", "128MB"],
      ["min_wal_size", "32MB"],
      ...Object.entries(this.settings),
    ]) {
      a.push("-c", `${k}=${v}`);
    }
    return a;
  }

  /** Start the container and wait until it answers over TCP twice, 2 s apart (the image's init runs a temporary server first). */
  async start(): Promise<void> {
    await this.destroy();
    await ensureImage(this.img.ref);
    const pw = password();
    await $`docker ${this.args()}`.env({ ...process.env, POSTGRES_PASSWORD: pw, PGPASSWORD: pw }).quiet();
    this.startedAt = Date.now();
    await this.waitReady(240_000);
  }

  private async waitReady(timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    let lastErr = "";
    while (Date.now() < deadline) {
      try {
        const c = await this.client();
        await c.query("select 1");
        await c.end();
        await sleep(2000);
        const c2 = await this.client();
        await c2.query("select 1");
        await c2.end();
        return;
      } catch (e) {
        lastErr = (e as Error).message;
        await sleep(1000);
      }
    }
    const logs = await $`docker logs --tail 5 ${this.name}`.quiet().nothrow();
    throw new Error(`${this.img.key} did not answer within ${timeoutMs / 1000} s: ${lastErr}; last log: ${logs.stdout.toString().trim().slice(-300)}`);
  }

  /** `docker restart` (SIGTERM, smart-to-fast shutdown, start), wait until it answers; returns seconds. */
  async restart(): Promise<number> {
    const t0 = Date.now();
    await $`docker restart ${this.name}`.quiet();
    await this.waitReady(240_000);
    return (Date.now() - t0) / 1000;
  }

  async destroy(): Promise<void> {
    await $`docker rm -f -v ${this.name}`.quiet().nothrow();
  }

  async client(db = "postgres", user = this.img.admin): Promise<Client> {
    const c = new Client({
      host: "127.0.0.1",
      port: this.port,
      user,
      password: password(),
      database: db,
      connectionTimeoutMillis: 10_000,
    });
    await c.connect();
    await c.query("set client_min_messages = warning");
    return c;
  }

  /** A command in the container; PGPASSWORD is passed by name so it never appears in argv. */
  async exec(cmd: string[], timeoutMs = 900_000): Promise<{ out: string; code: number }> {
    const pw = password();
    // `timeout -s KILL` inside the container bounds a tool that hangs; exit code 137 then reads as a kill.
    const full = ["timeout", "-s", "KILL", String(Math.ceil(timeoutMs / 1000)), ...cmd];
    const r = await $`docker exec -e PGPASSWORD ${this.name} ${full}`
      .env({ ...process.env, PGPASSWORD: pw })
      .quiet()
      .nothrow();
    return { out: (r.stdout.toString() + r.stderr.toString()).trim(), code: r.exitCode };
  }

  async sh(script: string, timeoutMs = 600_000): Promise<{ out: string; code: number }> {
    return this.exec(["sh", "-c", script], timeoutMs);
  }

  /** Name of the client/server tool args: connection flags for psql / pg_dump / pg_restore / createdb inside the container. */
  conn(): string[] {
    return ["-h", "127.0.0.1", "-p", "5432", "-U", this.img.admin];
  }
}

/** Run `fn` against a started server and always remove the container. */
export async function withServer<T>(opts: ServerOpts, fn: (s: Server) => Promise<T>): Promise<T> {
  const s = new Server(opts);
  try {
    await s.start();
    return await fn(s);
  } finally {
    await s.destroy();
  }
}

export async function skipReason(): Promise<string | undefined> {
  if (!(await dockerOk())) return "docker is not reachable";
  if (!password()) return "PVLAB_LOCAL_DB_PASSWORD is not set (use `make probe`, which writes .env)";
  return undefined;
}

export function outcome(t: Tried): string {
  return t.ok ? "ok" : `ERR ${t.code ?? "?"}: ${t.err ?? ""}${t.hint ? ` | HINT: ${t.hint}` : ""}`;
}
