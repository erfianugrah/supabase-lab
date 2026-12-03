/**
 * The operations LT02 and LT03 run against a server: a table fixture in blocks
 * of 50, and one function per operation that answers "did this survive?" for N
 * tables (a 53200 with the lock-table hint is a clean "no"; any other error is
 * a test bug and is thrown).
 *
 * Fixture layout: database `lt` holds schemas b0001, b0002, ... of BLOCK tables
 * each, every schema and its tables owned by its own role (lt_o_0001, ...), so
 * "N tables" is the first N/BLOCK schemas plus a remainder schema `r` of N%BLOCK
 * tables built for the probe. That lets DROP SCHEMA, REASSIGN OWNED and
 * pg_dump -n select exactly N tables without rebuilding the fixture. One extra
 * schema object per block is the only non-table overhead those probes add.
 *
 * Every operation runs inside a transaction that is rolled back afterwards,
 * whether it passed or not, so the fixture survives every probe.
 */
import type { Client } from "pg";
import {
  type SizeSettings,
  blockRole,
  blockSchema,
  classifyError,
  textHitsLockTable,
} from "./locks";
import type { Server, Tried } from "./rig";
import { tryq } from "./rig";

export type Shape = "plain" | "rich";

export const BLOCK = 50;

/** Statements that create table i of schema `sch`. plain: table + PK index + identity sequence + TOAST table. */
export function tableStatements(shape: Shape, sch: string, i: number): string[] {
  const t = `${sch}.t_${i}`;
  if (shape === "plain") return [`create table ${t} (id bigint generated always as identity primary key, a text, b int)`];
  return [
    `create table ${t} (id bigint generated always as identity primary key, parent_id bigint references public.lt_parent(id), a text, b int check (b >= 0), unique (a))`,
    `create index t_${i}_b on ${t} (b)`,
    `alter table ${t} enable row level security`,
    `create policy p_${i} on ${t} for select using (b > 0)`,
    `create trigger trg_${i} before insert on ${t} for each row execute function public.lt_noop()`,
  ];
}

const SETUP_SQL = `
create or replace function public.lt_noop() returns trigger language plpgsql as $$ begin return new; end $$;
create table if not exists public.lt_parent (id bigint primary key);
grant references on public.lt_parent to public;

create or replace function public.lt_adv_cap(lim int) returns table(n int, code text, msg text, hint text)
language plpgsql as $$
begin
  n := 0;
  begin
    for i in 1..lim loop perform pg_advisory_xact_lock(i); n := i; end loop;
  exception when others then
    get stacked diagnostics msg = message_text, hint = pg_exception_hint, code = returned_sqlstate;
  end;
  return next;
end $$;

create or replace function public.lt_create_loop(lim int) returns table(n int, code text, msg text, hint text)
language plpgsql as $$
begin
  n := 0;
  begin
    execute 'create schema ca';
    for i in 1..lim loop
      execute format('create table ca.t_%s (id bigint generated always as identity primary key, a text, b int)', i);
      n := i;
    end loop;
  exception when others then
    get stacked diagnostics msg = message_text, hint = pg_exception_hint, code = returned_sqlstate;
  end;
  return next;
end $$;

create or replace function public.lt_owner_loop(lim int, newowner text) returns table(n int, code text, msg text, hint text)
language plpgsql as $$
declare r record;
begin
  n := 0;
  begin
    for r in select format('%I.%I', schemaname, tablename) q from pg_tables
             where schemaname ~ '^b[0-9]{4}$' order by schemaname, tablename limit lim loop
      execute 'alter table ' || r.q || ' owner to ' || quote_ident(newowner);
      n := n + 1;
    end loop;
  exception when others then
    get stacked diagnostics msg = message_text, hint = pg_exception_hint, code = returned_sqlstate;
  end;
  return next;
end $$;
`;

export interface Loop {
  n: number;
  code: string | null;
  msg: string | null;
  hint: string | null;
}

export interface Attempt {
  ok: boolean;
  err?: string;
  hint?: string;
  code?: string;
  /** Lock entries this backend held (not fast-path) just before the rollback, when the body succeeded. */
  locks?: number;
}

export class Fixture {
  blocks = 0;
  private roles = new Set<string>();
  constructor(
    readonly s: Server,
    readonly opts: { db: string; shape: Shape; rolePrefix: string; block?: number } = { db: "lt", shape: "plain", rolePrefix: "lt_o_" },
  ) {}

  get block(): number {
    return this.opts.block ?? BLOCK;
  }
  get db(): string {
    return this.opts.db;
  }
  role(k: number): string {
    return blockRole(k, this.opts.rolePrefix);
  }

  /** Create the database, the helper functions and the new-owner role. Idempotent per server. */
  async setup(): Promise<void> {
    const admin = await this.s.client("postgres");
    try {
      const have = await admin.query("select 1 from pg_database where datname = $1", [this.db]);
      if (have.rowCount === 0) await admin.query(`create database ${this.db}`);
      await tryq(admin, `create role ${this.opts.rolePrefix}new nologin`);
    } finally {
      await admin.end();
    }
    const c = await this.s.client(this.db);
    try {
      await c.query(SETUP_SQL);
    } finally {
      await c.end();
    }
  }

  newOwner(): string {
    return `${this.opts.rolePrefix}new`;
  }

  /** Build blocks until the fixture holds at least `tables` tables. */
  async ensure(tables: number): Promise<void> {
    const want = Math.ceil(tables / this.block);
    if (want <= this.blocks) return;
    const c = await this.s.client(this.db);
    try {
      for (let k = this.blocks + 1; k <= want; k++) {
        const role = this.role(k);
        const sch = blockSchema(k);
        const stmts: string[] = ["begin"];
        if (!this.roles.has(role)) stmts.push(`create role ${role} nologin`);
        stmts.push(`create schema ${sch} authorization ${role}`, `set local role ${role}`);
        for (let i = 1; i <= this.block; i++) stmts.push(...tableStatements(this.opts.shape, sch, i));
        stmts.push("commit");
        await c.query(stmts.join(";\n"));
        this.roles.add(role);
        this.blocks = k;
      }
    } finally {
      await c.end();
    }
  }

  /** Tables currently in the fixture. */
  get tables(): number {
    return this.blocks * this.block;
  }

  /** Schemas selecting exactly n tables: the first n/BLOCK blocks, plus `r` when there is a remainder. */
  schemasFor(n: number): { schemas: string[]; roles: string[]; rem: number } {
    const full = Math.floor(n / this.block);
    const rem = n % this.block;
    const schemas = Array.from({ length: full }, (_, i) => blockSchema(i + 1));
    const roles = Array.from({ length: full }, (_, i) => this.role(i + 1));
    if (rem > 0) {
      schemas.push("r");
      roles.push(`${this.opts.rolePrefix}r`);
    }
    return { schemas, roles, rem };
  }

  /** Create the remainder schema `r` with `rem` tables, run `fn`, then drop it (a no-op when rem is 0). */
  async withRemainder<T>(n: number, fn: () => Promise<T>): Promise<T> {
    const { rem } = this.schemasFor(n);
    if (rem === 0) return fn();
    await this.ensure(n);
    const role = `${this.opts.rolePrefix}r`;
    const c = await this.s.client(this.db);
    try {
      await tryq(c, `create role ${role} nologin`);
      const stmts = ["begin", `create schema r authorization ${role}`, `set local role ${role}`];
      for (let i = 1; i <= rem; i++) stmts.push(...tableStatements(this.opts.shape, "r", i));
      stmts.push("commit");
      await c.query(stmts.join(";\n"));
    } finally {
      await c.end();
    }
    try {
      return await fn();
    } finally {
      const d = await this.s.client(this.db);
      try {
        await d.query("drop schema if exists r cascade");
      } finally {
        await d.end();
      }
    }
  }
}

/**
 * Entries this backend holds in the shared lock table: DISTINCT lock targets,
 * not pg_locks rows (a backend holding two modes on one relation has two rows
 * but one LOCK and one PROCLOCK entry; counting rows said 10 entries per table
 * for CREATE TABLE where the capacity only supports 5). Fast-path slots are
 * per-backend memory, not entries, and are left out.
 */
export async function lockCount(c: Client): Promise<number> {
  const r = await c.query(
    `select count(*)::int n from (select distinct locktype, database, relation, page, tuple, virtualxid, transactionid, classid, objid, objsubid
       from pg_locks where pid = pg_backend_pid() and not fastpath) s`,
  );
  return (r.rows[0] as { n: number }).n;
}

/**
 * Run `body` inside a transaction and roll back. A 53200 with the lock-table
 * hint is a clean `ok: false`; any other error is thrown (a test bug, not a
 * measurement).
 */
export async function attempt(c: Client, body: (c: Client) => Promise<void>, countLocks = false): Promise<Attempt> {
  await c.query("begin");
  try {
    await body(c);
    const locks = countLocks ? await lockCount(c) : undefined;
    await c.query("rollback");
    return { ok: true, locks };
  } catch (e) {
    const pe = e as { message?: string; code?: string; hint?: string };
    await c.query("rollback").catch(() => undefined);
    if (classifyError(pe) !== "lock_table") throw new Error(`unexpected error in probe: ${pe.code ?? "?"} ${pe.message ?? String(e)}`);
    return { ok: false, err: pe.message, hint: pe.hint, code: pe.code };
  }
}

export async function readSizeSettings(c: Client): Promise<SizeSettings & { max_locks_per_transaction: number; max_pred_locks_per_transaction: number }> {
  const r = await c.query(
    `select name, setting from pg_settings where name in ('max_connections','autovacuum_max_workers','max_worker_processes','max_wal_senders','max_prepared_transactions','max_locks_per_transaction','max_pred_locks_per_transaction')`,
  );
  const m: Record<string, number> = {};
  for (const row of r.rows as { name: string; setting: string }[]) m[row.name] = Number(row.setting);
  return m as unknown as SizeSettings & { max_locks_per_transaction: number; max_pred_locks_per_transaction: number };
}

async function loopRow(c: Client, sql: string, params: unknown[]): Promise<Loop> {
  const r = await c.query(sql, params);
  return r.rows[0] as Loop;
}

/** Advisory locks one transaction can take before 53200: the capacity of the lock table for a single backend, in entries. */
export async function advisoryCapacity(c: Client, lim = 5_000_000): Promise<Loop> {
  await c.query("begin");
  try {
    return await loopRow(c, "select * from public.lt_adv_cap($1)", [lim]);
  } finally {
    await c.query("rollback");
  }
}

/** LT02a: tables (with the identity PK) one transaction creates before 53200, counted inside one PL/pgSQL block. */
export async function createLoop(c: Client, lim: number): Promise<Loop> {
  await c.query("begin");
  try {
    return await loopRow(c, "select * from public.lt_create_loop($1)", [lim]);
  } finally {
    await c.query("rollback");
  }
}

/** LT02c1: ALTER TABLE ... OWNER TO for the first `lim` fixture tables in one transaction. */
export async function ownerLoop(c: Client, f: Fixture, lim: number): Promise<Loop> {
  await c.query("begin");
  try {
    return await loopRow(c, "select * from public.lt_owner_loop($1, $2)", [lim, f.newOwner()]);
  } finally {
    await c.query("rollback");
  }
}

/** The same loop for exactly n tables as plain statements in one transaction, with no exception handler; throws nothing, reports ok/fail. */
export async function ownerLoopPlain(c: Client, f: Fixture, n: number): Promise<Attempt> {
  const tables = (
    await c.query(
      "select format('%I.%I', schemaname, tablename) q from pg_tables where schemaname ~ '^b[0-9]{4}$' order by schemaname, tablename limit $1",
      [n],
    )
  ).rows as { q: string }[];
  return attempt(c, async (cc) => {
    await cc.query(tables.map((t) => `alter table ${t.q} owner to ${f.newOwner()}`).join(";\n"));
  });
}

/** LT02b: DROP SCHEMA ... CASCADE over exactly n fixture tables, one statement. */
export async function dropSchemas(c: Client, f: Fixture, n: number, countLocks = false): Promise<Attempt> {
  await f.ensure(n);
  return f.withRemainder(n, () => {
    const { schemas } = f.schemasFor(n);
    return attempt(c, async (cc) => void (await cc.query(`drop schema ${schemas.join(", ")} cascade`)), countLocks);
  });
}

/** LT02c2: REASSIGN OWNED BY <the roles owning exactly n tables> TO a new role, one statement. */
export async function reassignOwned(c: Client, f: Fixture, n: number, countLocks = false): Promise<Attempt> {
  await f.ensure(n);
  return f.withRemainder(n, () => {
    const { roles } = f.schemasFor(n);
    return attempt(c, async (cc) => void (await cc.query(`reassign owned by ${roles.join(", ")} to ${f.newOwner()}`)), countLocks);
  });
}

export interface ToolRun {
  ok: boolean;
  lockTable: boolean;
  code: number;
  out: string;
  ms: number;
  /** Tables found in the restore target afterwards (restore only). */
  restored?: number;
}

const head = (s: string, n = 1200) => (s.length > n ? `${s.slice(0, n)} ...[${s.length - n} more chars]` : s);

function dumpArgs(f: Fixture, schemas: string[], file: string, custom: boolean): string[] {
  const a = ["pg_dump", ...f.s.conn(), "-d", f.db, "--schema-only", ...(custom ? ["-Fc"] : []), "-f", file];
  for (const s of schemas) a.push("-n", s);
  return a;
}

/** LT02e: pg_dump of exactly n tables (schema-only, to /dev/null): the ACCESS SHARE lock on every table, one transaction. */
export async function dumpTables(f: Fixture, n: number): Promise<ToolRun> {
  await f.ensure(n);
  return f.withRemainder(n, async () => {
    const { schemas } = f.schemasFor(n);
    const t0 = Date.now();
    const r = await f.s.exec(dumpArgs(f, schemas, "/dev/null", false));
    return { ok: r.code === 0, lockTable: textHitsLockTable(r.out), code: r.code, out: head(r.out), ms: Date.now() - t0 };
  });
}

/**
 * LT02d: pg_dump --schema-only of exactly n tables, then a single-transaction
 * restore into a fresh database in the same server: `psql --single-transaction`
 * of the plain dump, or `pg_restore --single-transaction` of the custom dump.
 * The target database is dropped afterwards.
 */
export async function restoreTables(f: Fixture, n: number, tool: "psql" | "pg_restore"): Promise<ToolRun> {
  await f.ensure(n);
  return f.withRemainder(n, async () => {
    const { schemas } = f.schemasFor(n);
    const custom = tool === "pg_restore";
    const file = custom ? "/dumps/lt.dump" : "/dumps/lt.sql";
    const dump = await f.s.exec(dumpArgs(f, schemas, file, custom));
    if (dump.code !== 0) throw new Error(`dump step failed (not the restore under test): ${head(dump.out, 400)}`);
    const admin = await f.s.client("postgres");
    try {
      await admin.query("drop database if exists lt_r with (force)");
      await admin.query("create database lt_r");
    } finally {
      await admin.end();
    }
    const t0 = Date.now();
    const cmd =
      tool === "psql"
        ? ["psql", ...f.s.conn(), "-X", "-q", "-d", "lt_r", "-v", "ON_ERROR_STOP=1", "--single-transaction", "-f", file]
        : ["pg_restore", ...f.s.conn(), "-d", "lt_r", "--single-transaction", file];
    const r = await f.s.exec(cmd);
    const ms = Date.now() - t0;
    let restored: number | undefined;
    const lockTable = textHitsLockTable(r.out);
    if (r.code === 0) {
      const t = await f.s.client("lt_r");
      try {
        const q = await t.query("select count(*)::int n from pg_tables where schemaname ~ '^(b[0-9]{4}|r)$'");
        restored = (q.rows[0] as { n: number }).n;
      } finally {
        await t.end();
      }
    } else if (!lockTable) {
      throw new Error(`${tool} failed for a reason other than the lock table: ${head(r.out, 600)}`);
    }
    const drop = await f.s.client("postgres");
    try {
      await drop.query("drop database if exists lt_r with (force)");
    } finally {
      await drop.end();
    }
    return { ok: r.code === 0, lockTable, code: r.code, out: head(r.out), ms, restored };
  });
}

export function toTried(a: Attempt): Tried {
  return { ok: a.ok, rows: [], err: a.err, hint: a.hint, code: a.code };
}

/** Lock entries held right after running `sql` (a loop function call) inside a transaction that is then rolled back. */
export async function locksAfter(c: Client, sql: string, params: unknown[] = []): Promise<number> {
  await c.query("begin");
  try {
    await c.query(sql, params);
    return await lockCount(c);
  } finally {
    await c.query("rollback");
  }
}

/** LT02a confirmation: exactly n CREATE TABLE statements as plain SQL in one transaction (no exception handler). */
export async function createPlain(c: Client, n: number): Promise<Attempt> {
  const stmts = ["create schema ca"];
  for (let i = 1; i <= n; i++) stmts.push(...tableStatements("plain", "ca", i));
  return attempt(c, async (cc) => void (await cc.query(stmts.join(";\n"))));
}

/**
 * Distinct lock targets held right after running `sql` in a transaction (rolled
 * back), grouped by lock type and, for relations, relkind: "relation/r=100
 * relation/i=100 ...". Says which kinds of object the entries per table are.
 */
export async function lockKinds(c: Client, sql: string, params: unknown[] = []): Promise<string> {
  await c.query("begin");
  try {
    await c.query(sql, params);
    const r = await c.query(
      `select locktype, coalesce(relkind::text, classid::regclass::text, '-') k, count(*)::int n from (
         select distinct l.locktype, l.database, l.relation, l.classid, l.objid, l.objsubid, l.transactionid, l.virtualxid, c.relkind
         from pg_locks l left join pg_class c on c.oid = l.relation
         where l.pid = pg_backend_pid() and not l.fastpath) s
       group by 1, 2 order by n desc, 1, 2`,
    );
    return (r.rows as { locktype: string; k: string; n: number }[]).map((x) => `${x.locktype}/${x.k}=${x.n}`).join(" ");
  } finally {
    await c.query("rollback");
  }
}
