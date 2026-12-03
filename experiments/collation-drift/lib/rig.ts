/**
 * The local rig for collation-drift: one throwaway Postgres container at a
 * time. The A image creates a data directory and a fixture, is stopped with a
 * fast shutdown, then the B image starts on the SAME data directory. That is
 * "binaries (and the C library under them) replaced, data kept" - the shape of
 * an image bump, a restore onto a newer image, or a physical replica built
 * from a base backup on a newer image. It is not any hosted procedure.
 *
 * The data directory lives in an anonymous volume owned by a never-started
 * "data" container, mounted into each server with --volumes-from, so that
 * `docker rm -v` on the data container removes it and no `docker volume rm`
 * is needed (same pattern as pg-minor-17-11).
 *
 * Everything this experiment creates is named lab361-*: containers
 * lab361-srv, lab361-data, lab361-sby, network lab361-net, image
 * lab361-pg15-bionic:1. The host port is 55446 (CD_PORT) on loopback, inside
 * the 55441-55449 block assigned to this experiment (55441 was already bound
 * by another lab's container on 2026-12-03); the standby uses the next one.
 * Containers carry --memory 1g.
 *
 * Images are pinned by the manifest digest that `docker pull` of the tag
 * resolved on 2026-12-03 (`docker image inspect --format '{{index
 * .RepoDigests 0}}'`), so a re-run measures the same builds. The Debian tags
 * keep moving (postgres:17-bullseye was still 17.5 on that day, bookworm and
 * trixie 17.12), which is why the digest, not the tag, is the identity.
 *
 * Passwords: PVLAB_LOCAL_DB_PASSWORD, written to .env (gitignored) by
 * `make probe`. Nothing here is a real credential.
 */
import { $ } from "bun";
import { Client } from "pg";
import { dirname, join } from "node:path";

export type Kind = "official" | "supabase" | "bionic";

export interface Image {
  /** Short id used in result ids and measurement keys. */
  id: string;
  kind: Kind;
  ref: string;
  /** Human label (what the tag was called when pinned). */
  label: string;
  /** `--platform` for every docker call on this image. */
  platform?: "linux/amd64" | "linux/arm64";
}

export interface Arm {
  id: string;
  title: string;
  a: Image;
  b: Image;
}

const sha = (s: string) => `sha256:${s}`;

export const IMG = {
  bullseye17: { id: "deb11-17", kind: "official", label: "postgres:17-bullseye", ref: `postgres@${sha("724a6dfcc90fb6b2eb7caa062c7c852fe60fc30727896a044f4d478f423f183f")}` },
  bookworm17: { id: "deb12-17", kind: "official", label: "postgres:17-bookworm", ref: `postgres@${sha("1eff563f6c868b9b433566e9f3cf6e5c79fbd3b95bf70ec7277d376cdbfc50d7")}` },
  trixie17: { id: "deb13-17", kind: "official", label: "postgres:17-trixie", ref: `postgres@${sha("97fb53376be3e4fb1a8a61421daa69dcc3bf2fa39bda3259f5245f9a455af1a9")}` },
  bookworm15: { id: "deb12-15", kind: "official", label: "postgres:15-bookworm", ref: `postgres@${sha("0cb925629e7eb35c77276f3165440d1670c35c2ddbe92b346c579299b75a520f")}` },
  bionic15: { id: "ubu1804-15", kind: "bionic", label: "ubuntu 18.04 + PGDG 15.3 (lib/bionic-pg15.Dockerfile)", ref: "lab361-pg15-bionic:1" },
  sb176: { id: "sb-17.6.1.141", kind: "supabase", label: "supabase/postgres 17.6.1.141 (public.ecr.aws)", ref: `public.ecr.aws/supabase/postgres@${sha("ba10e934f0a59990379f78ab9ed93926f1c291dd61a12fe4026f4202f1b89770")}` },
  sb1711: { id: "sb-17.11.0.004", kind: "supabase", label: "supabase/postgres 17.11.0.004 (public.ecr.aws)", ref: `public.ecr.aws/supabase/postgres@${sha("b15d862126dd2dac02da524696ccfde2dcce2ceaee0a58973b2727befe492706")}` },
  sb1711b: { id: "sb-17.11.0.018", kind: "supabase", label: "supabase/postgres 17.11.0.018 (public.ecr.aws)", ref: `public.ecr.aws/supabase/postgres@${sha("7c31363a3f7434ff14945f1b8a4880e6eca8b362e197e88b87c476c77aa3cf8c")}` },
} satisfies Record<string, Image>;

export const ARMS: Arm[] = [
  { id: "deb11-deb12", title: "Debian 11 -> 12 (PG 17: glibc 2.31 -> 2.36, ICU 67 -> 72)", a: IMG.bullseye17, b: IMG.bookworm17 },
  { id: "deb12-deb13", title: "Debian 12 -> 13 (PG 17: glibc 2.36 -> 2.41, ICU 72 -> 76)", a: IMG.bookworm17, b: IMG.trixie17 },
  { id: "ubu1804-deb12", title: "Ubuntu 18.04 -> Debian 12 (PG 15: glibc 2.27 -> 2.36, ICU 60 -> 72)", a: IMG.bionic15, b: IMG.bookworm15 },
  { id: "sb176-sb1711", title: "supabase/postgres 17.6.1.141 -> 17.11.0.004", a: IMG.sb176, b: IMG.sb1711 },
  { id: "sb1711-sb1711b", title: "supabase/postgres 17.11.0.004 -> 17.11.0.018", a: IMG.sb1711, b: IMG.sb1711b },
];

/** CD_ARMS=deb11-deb12,sb176-sb1711 limits a run to some arms (default: all). */
export function arms(): Arm[] {
  const want = (process.env.CD_ARMS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return want.length ? ARMS.filter((a) => want.includes(a.id)) : ARMS;
}

export const PORT = Number(process.env.CD_PORT ?? "55446");
export const SRV = "lab361-srv";
export const DATA = "lab361-data";
export const SBY = "lab361-sby";
export const NET = "lab361-net";
/** Backend type (%b) in every log line, to tell client backends from autovacuum workers. */
const LOG_PREFIX = "log_line_prefix=%m [%p] %b ";
export const BIONIC_TAG = "lab361-pg15-bionic:1";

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

const plat = (i: Image): string[] => (i.platform ? ["--platform", i.platform] : []);

/** Make an image reference available: build the lab's own image, pull anything else by digest. */
export async function ensureImage(i: Image): Promise<void> {
  const have = await $`docker image inspect ${i.ref}`.quiet().nothrow();
  if (have.exitCode === 0) return;
  if (i.ref === BIONIC_TAG) {
    const dir = join(dirname(new URL(import.meta.url).pathname));
    await $`docker build -q -t ${BIONIC_TAG} -f ${join(dir, "bionic-pg15.Dockerfile")} ${dir}`.quiet();
    return;
  }
  await $`docker pull ${plat(i)} ${i.ref}`.quiet();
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

/** "ok" or "ERR <sqlstate>: <message>" for a statement, for flat measurement cells. */
export function outcome(t: Tried, okCell?: (rows: Record<string, unknown>[]) => string): string {
  if (t.ok) return okCell ? okCell(t.rows) : "ok";
  return `ERR ${t.code ?? "?"}: ${(t.err ?? "").replace(/\s+/g, " ").slice(0, 160)}`;
}

/** Non-ASCII characters as U+XXXX, so a measurement cell is plain ASCII. */
export function ascii(s: string): string {
  return Array.from(s)
    .map((ch) => {
      const cp = ch.codePointAt(0) ?? 0;
      return cp > 126 || cp < 32 ? `U+${cp.toString(16).toUpperCase().padStart(4, "0")}` : ch;
    })
    .join("");
}

/** A connection that keeps every NOTICE/WARNING the server sent on it. */
export interface Conn {
  c: Client;
  notices: string[];
  /** Notices received since `mark()` returned `from`. */
  since(from: number): string[];
  mark(): number;
}

export function fmtNotice(n: { severity?: string; message?: string; detail?: string; hint?: string }): string {
  const parts = [`${n.severity ?? "?"}: ${n.message ?? ""}`];
  if (n.detail) parts.push(`DETAIL: ${n.detail}`);
  if (n.hint) parts.push(`HINT: ${n.hint}`);
  return parts.join(" | ").replace(/\s+/g, " ");
}

export class Rig {
  /** The image the server is currently running. */
  cur?: Image;
  constructor(readonly arm: Arm, readonly port = PORT) {}

  /** Superuser name for an image kind. */
  user(i: Image = this.cur ?? this.arm.a): string {
    return i.kind === "supabase" ? "supabase_admin" : "postgres";
  }

  /** Remove leftovers of a previous run, then create the empty data directory from the A image. */
  async create(): Promise<void> {
    await this.destroy();
    for (const i of [this.arm.a, this.arm.b]) await ensureImage(i);
    await $`docker create --name ${DATA} ${plat(this.arm.a)} -v /var/lib/postgresql/data ${this.arm.a.ref} true`.quiet();
  }

  /** Start a server from `img` on the shared data directory and wait until it answers over TCP. */
  async start(img: Image, extra: string[] = [], dockerArgs: string[] = []): Promise<void> {
    this.cur = img;
    const pw = password();
    await $`docker rm -f ${SRV}`.quiet().nothrow();
    const base = [
      "run", "-d", "--name", SRV, "--memory", "1g", ...plat(img), "--volumes-from", DATA,
      "-p", `127.0.0.1:${this.port}:5432`, "-e", "POSTGRES_PASSWORD", ...dockerArgs,
    ];
    let cmd: string[];
    if (img.kind === "supabase") {
      base.push(
        "-e", "POSTGRES_HOST=/var/run/postgresql", "-e", "PGPORT=5432", "-e", "POSTGRES_PORT=5432",
        "-e", "PGPASSWORD", "-e", "PGDATABASE=postgres", "-e", "POSTGRES_DB=postgres", "-e", "JWT_EXP=3600",
      );
      cmd = [img.ref, "postgres", "-c", "config_file=/etc/postgresql/postgresql.conf", "-c", "log_min_messages=warning", "-c", LOG_PREFIX, ...extra];
    } else {
      cmd = [img.ref, "postgres", "-c", "listen_addresses=*", "-c", "log_min_messages=warning", "-c", LOG_PREFIX, ...extra];
    }
    await $`docker ${[...base, ...cmd]}`.env({ ...process.env, POSTGRES_PASSWORD: pw, PGPASSWORD: pw }).quiet();
    await this.waitReady(img);
  }

  async waitReady(img: Image, port = this.port, name = SRV): Promise<void> {
    // Emulated (amd64 on arm64) servers are several times slower to initialise.
    const deadline = Date.now() + 360_000;
    let lastErr = "";
    while (Date.now() < deadline) {
      try {
        const c = await this.client("postgres", { port, user: this.user(img) });
        await c.c.query("select 1");
        await c.c.end();
        // Official-style entrypoints run a temporary server first; a second
        // clean answer 2 s later means the final server is the one answering.
        await sleep(2000);
        const c2 = await this.client("postgres", { port, user: this.user(img) });
        await c2.c.query("select 1");
        await c2.c.end();
        return;
      } catch (e) {
        lastErr = (e as Error).message;
        const st = await $`docker inspect -f ${"{{.State.Running}}"} ${name}`.quiet().nothrow();
        if (st.stdout.toString().trim() === "false") {
          const lg = await $`docker logs --tail 30 ${name}`.quiet().nothrow();
          throw new Error(`server ${img.id} exited before answering: ${(lg.stdout.toString() + lg.stderr.toString()).trim().slice(-1200)}`);
        }
        await sleep(1000);
      }
    }
    throw new Error(`server ${img.id} did not answer within 360 s: ${lastErr}`);
  }

  /** Fast shutdown (SIGINT), wait for exit, keep the container's log until `rm`; the data directory stays. */
  async stop(name = SRV): Promise<void> {
    await $`docker kill --signal=SIGINT ${name}`.quiet().nothrow();
    await $`docker wait ${name}`.quiet().nothrow();
    await $`docker rm ${name}`.quiet().nothrow();
  }

  /** Server log of the running (or just-stopped) container. */
  async logs(name = SRV): Promise<string> {
    const r = await $`docker logs ${name}`.quiet().nothrow();
    return r.stdout.toString() + r.stderr.toString();
  }

  /** Remove the server(s), the data container with its volume, the network. */
  async destroy(): Promise<void> {
    await $`docker rm -f -v ${SRV}`.quiet().nothrow();
    await $`docker rm -f -v ${SBY}`.quiet().nothrow();
    await $`docker rm -f -v ${DATA}`.quiet().nothrow();
    await $`docker network rm ${NET}`.quiet().nothrow();
  }

  async client(db = "postgres", o: { port?: number; user?: string } = {}): Promise<Conn> {
    const c = new Client({
      host: "127.0.0.1",
      port: o.port ?? this.port,
      user: o.user ?? this.user(),
      password: password(),
      database: db,
      connectionTimeoutMillis: 10_000,
    });
    const notices: string[] = [];
    c.on("notice", (n) => notices.push(fmtNotice(n as never)));
    await c.connect();
    return { c, notices, mark: () => notices.length, since: (i) => notices.slice(i) };
  }

  async withClient<T>(db: string, fn: (c: Conn) => Promise<T>, o: { port?: number; user?: string } = {}): Promise<T> {
    const k = await this.client(db, o);
    try {
      return await fn(k);
    } finally {
      await k.c.end();
    }
  }

  /** Run a command inside the server container; returns stdout+stderr and the exit code. */
  async exec(cmd: string[], name = SRV, user?: string): Promise<{ out: string; code: number }> {
    const u = user ? ["-u", user] : [];
    const r = await $`docker exec ${u} ${name} ${cmd}`.quiet().nothrow();
    return { out: (r.stdout.toString() + r.stderr.toString()).trim(), code: r.exitCode };
  }
}

/** Skip reason for a module, or undefined when the rig can run. */
export async function skipReason(): Promise<string | undefined> {
  if (!(await dockerOk())) return "docker is not reachable";
  if (!password()) return "PVLAB_LOCAL_DB_PASSWORD is not set (use `make probe`)";
  return undefined;
}

/** Remove everything this experiment can leave behind (used by `make clean` and module teardown). */
export async function cleanAll(): Promise<void> {
  await $`docker rm -f -v ${SRV} ${SBY} ${DATA}`.quiet().nothrow();
  await $`docker network rm ${NET}`.quiet().nothrow();
}
