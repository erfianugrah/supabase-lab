/**
 * LT03 - SQLSTATE 53200 from predicate locks under SERIALIZABLE: what exhausts
 * the predicate-lock table, as a function of max_pred_locks_per_transaction
 * and of concurrent sessions.
 *
 * Per configuration (one server; max_connections 90; max_pred_locks_per_transaction
 * 10 / 16 / 32 / 64; stock control at 64):
 *   LT03a  promotion: one SERIALIZABLE transaction reads k rows (one row per
 *          heap page) of one table; the SIReadLock rows it holds, by
 *          granularity, for k from 5 to 400; and k scattered rows of a narrow
 *          100,000-row table. Settles whether reading many rows of ONE table
 *          can exhaust the table.
 *   LT03b  one session reading one row / 50 rows / a seq scan of each of many
 *          small tables in turn, until 53200: tables read before the error
 *          and SIReadLock rows held (counted at table 200 and after the error:
 *          predicate locks taken inside the aborted sub-block are kept).
 *   LT03c  S concurrent SERIALIZABLE sessions (S = 1, 4, 16, 48) each reading
 *          one row of one table per step, round robin until the first 53200:
 *          (disjoint) each session its own tables; (shared) all sessions the
 *          same tables.
 *   LT03d  retention after commit: one session holds a SERIALIZABLE read-write
 *          transaction open while others run short SERIALIZABLE transactions
 *          (read one table's row, optionally write one row) and commit;
 *          commits until 53200, with a control that has no holder.
 *
 * Reported: counts and the error text with its hint. No pass or fail.
 *
 * Knobs (env): LT3_CONFIGS (ids, a trailing * for a prefix), LT3_REPS (default 1), LT3_TABLES
 * (override the many-tables fixture size).
 *
 * Not settled: hosted projects, the effect of max_connections (one value),
 * max_pred_locks_per_relation and max_pred_locks_per_page other than default,
 * and workloads that mix lock-table and predicate-table pressure.
 */
import type { Client } from "pg";
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { fmt, selected } from "../lib/locks";
import { type ImageKey, IMAGES, Server, one, skipReason } from "../lib/rig";

const ID = "LT03";

interface Cfg {
  id: string;
  image: ImageKey;
  mc: number;
  pred: number;
}

const CONFIGS: Cfg[] = [
  { id: "sb17-mc90-p64", image: "sb17", mc: 90, pred: 64 },
  { id: "sb17-mc90-p32", image: "sb17", mc: 90, pred: 32 },
  { id: "sb17-mc90-p16", image: "sb17", mc: 90, pred: 16 },
  { id: "sb17-mc90-p10", image: "sb17", mc: 90, pred: 10 },
  { id: "stock17-mc90-p64", image: "stock17", mc: 90, pred: 64 },
];

const want = selected;

const SETUP = `
create table if not exists ser_w (id int primary key, pad text storage plain not null);
create table if not exists ser_n (id int primary key, v text);
create table if not exists lt_h (id int primary key);
create table if not exists lt_log (id int primary key);
create schema if not exists st;

create or replace function public.lt3_wide(k int) returns table(n int, rel int, pg int, tup int, total int, code text, msg text)
language plpgsql as $$
declare v int;
begin
  perform set_config('enable_seqscan', 'off', true);
  perform set_config('enable_bitmapscan', 'off', true);
  n := 0;
  begin
    for i in 1..k loop select length(pad) into v from ser_w where id = i; n := i; end loop;
  exception when others then get stacked diagnostics msg = message_text, code = returned_sqlstate;
  end;
  select count(*) filter (where locktype = 'relation')::int, count(*) filter (where locktype = 'page')::int,
         count(*) filter (where locktype = 'tuple')::int, count(*)::int
    into rel, pg, tup, total from pg_locks where mode = 'SIReadLock' and pid = pg_backend_pid();
  return next;
end $$;

create or replace function public.lt3_scatter(k int) returns table(n int, rel int, pg int, tup int, total int, code text, msg text)
language plpgsql as $$
declare v text;
begin
  perform set_config('enable_seqscan', 'off', true);
  perform set_config('enable_bitmapscan', 'off', true);
  n := 0;
  begin
    for i in 1..k loop select ser_n.v into v from ser_n where id = 1 + (i * 7919) % 100000; n := i; end loop;
  exception when others then get stacked diagnostics msg = message_text, code = returned_sqlstate;
  end;
  select count(*) filter (where locktype = 'relation')::int, count(*) filter (where locktype = 'page')::int,
         count(*) filter (where locktype = 'tuple')::int, count(*)::int
    into rel, pg, tup, total from pg_locks where mode = 'SIReadLock' and pid = pg_backend_pid();
  return next;
end $$;

create or replace function public.lt3_tables(pat text, lim int) returns table(n int, locks_200 int, locks_end int, code text, msg text, hint text)
language plpgsql as $$
declare v bigint;
begin
  -- the plan decides the lock granularity: pin it (point, range: index scan; seq: sequential scan)
  if pat = 'seq' then
    perform set_config('enable_indexscan', 'off', true);
    perform set_config('enable_indexonlyscan', 'off', true);
  else
    perform set_config('enable_seqscan', 'off', true);
  end if;
  perform set_config('enable_bitmapscan', 'off', true);
  n := 0; locks_200 := null;
  begin
    for i in 1..lim loop
      if pat = 'point' then execute format('select count(v) from st.t_%s where id = 1', i) into v;
      elsif pat = 'range' then execute format('select count(v) from st.t_%s where id <= 50', i) into v;
      else execute format('select count(*) from st.t_%s', i) into v; end if;
      n := i;
      if i = 200 then select count(*)::int into locks_200 from pg_locks where mode = 'SIReadLock' and pid = pg_backend_pid(); end if;
    end loop;
  exception when others then
    get stacked diagnostics msg = message_text, hint = pg_exception_hint, code = returned_sqlstate;
  end;
  select count(*)::int into locks_end from pg_locks where mode = 'SIReadLock' and pid = pg_backend_pid();
  return next;
end $$;
`;

const SER = "begin isolation level serializable";

async function build(c: Client, tables: number): Promise<void> {
  await c.query(SETUP);
  await c.query("insert into ser_w select g, repeat('x', 4100) from generate_series(1, 600) g on conflict do nothing");
  await c.query("insert into ser_n select g, 'x' from generate_series(1, 100000) g on conflict do nothing");
  const have = Number((await c.query("select count(*) n from pg_tables where schemaname = 'st'")).rows[0].n);
  for (let from = have + 1; from <= tables; from += 200) {
    const to = Math.min(tables, from + 199);
    const stmts = ["begin"];
    for (let i = from; i <= to; i++) {
      stmts.push(`create table st.t_${i} (id int primary key, v text)`, `insert into st.t_${i} select g, 'x' from generate_series(1, 100) g`);
    }
    stmts.push("commit");
    await c.query(stmts.join(";\n"));
  }
  // statistics decide the plan, and autovacuum analyses tables at its own pace: analyse everything up front
  await c.query("analyze");
}

/** Session settings that pin the point-lookup plan to an index scan. */
const INDEX_PLAN = "set enable_seqscan = off; set enable_bitmapscan = off";

/** The plan node each pattern runs, as `explain` reports it for the first many-tables table. */
async function planOf(c: Client, pat: "point" | "range" | "seq"): Promise<string> {
  const q =
    pat === "point" ? "select count(v) from st.t_1 where id = 1" : pat === "range" ? "select count(v) from st.t_1 where id <= 50" : "select count(*) from st.t_1";
  await c.query("begin");
  try {
    if (pat === "seq") await c.query("set local enable_indexscan = off; set local enable_indexonlyscan = off");
    else await c.query("set local enable_seqscan = off");
    await c.query("set local enable_bitmapscan = off");
    const r = await c.query(`explain (costs off) ${q}`);
    return (r.rows as Record<string, string>[]).map((x) => Object.values(x)[0]).join(" / ");
  } finally {
    await c.query("rollback");
  }
}

interface Err {
  code?: string;
  message?: string;
  hint?: string;
}

const isShared = (e: Err) => e.code === "53200";

async function readOne(c: Client, i: number): Promise<Err | null> {
  try {
    await c.query(`select v from st.t_${i} where id = 1`);
    return null;
  } catch (e) {
    return e as Err;
  }
}

async function open(srv: Server, n: number): Promise<Client[]> {
  const cs: Client[] = [];
  for (let i = 0; i < n; i++) {
    const c = await srv.client("lt3");
    await c.query(INDEX_PLAN);
    await c.query(SER);
    cs.push(c);
  }
  return cs;
}

async function closeAll(cs: Client[]): Promise<void> {
  for (const c of cs) {
    await c.query("rollback").catch(() => undefined);
    await c.end().catch(() => undefined);
  }
}

async function runConfig(cfg: Cfg, rep: number, log: (m: string) => void): Promise<TestResult> {
  const tag = `${cfg.id}${rep > 0 ? `-r${rep + 1}` : ""}`;
  const srv = new Server({ image: cfg.image, settings: { max_connections: cfg.mc, max_pred_locks_per_transaction: cfg.pred } });
  const m: Record<string, string | number> = { image: IMAGES[cfg.image].label, max_connections: cfg.mc };
  const tables = Number(process.env.LT3_TABLES ?? Math.min(9000, 130 * cfg.pred));
  try {
    await srv.start();
    const admin = await srv.client("postgres");
    await admin.query("create database lt3");
    await admin.end();
    const c = await srv.client("lt3");
    await build(c, tables);
    m.server_version = await one(c, "select current_setting('server_version')");
    m.max_pred_locks_per_transaction = await one(c, "select current_setting('max_pred_locks_per_transaction')");
    m.max_pred_locks_per_relation = await one(c, "select current_setting('max_pred_locks_per_relation')");
    m.max_pred_locks_per_page = await one(c, "select current_setting('max_pred_locks_per_page')");
    m.max_locks_per_transaction = await one(c, "select current_setting('max_locks_per_transaction')");
    m.shared_memory_size = await one(c, "select current_setting('shared_memory_size')");
    m.many_tables_fixture = tables;
    for (const pat of ["point", "range", "seq"] as const) m[`plan_${pat}`] = await planOf(c, pat);
    m.ser_w_pages = await one(c, "select (pg_relation_size('ser_w') / 8192)::int");
    m.relation_promotion_threshold_pages = cfg.pred / 2;

    // LT03a: promotion
    for (const k of [5, 8, 9, 16, 17, 31, 33, 64, 400]) {
      await c.query(SER);
      const r = (await c.query("select * from public.lt3_wide($1)", [k])).rows[0] as Record<string, number | string>;
      await c.query("rollback");
      m[`wide_k${k}_rel_page_tuple_total`] = `${r.rel}/${r.pg}/${r.tup}/${r.total}`;
      if (r.code) m[`wide_k${k}_error`] = `${r.code} ${r.msg}`;
    }
    for (const k of [1000, 20000]) {
      await c.query(SER);
      const r = (await c.query("select * from public.lt3_scatter($1)", [k])).rows[0] as Record<string, number | string>;
      await c.query("rollback");
      m[`scatter_narrow_k${k}_rel_page_tuple_total`] = `${r.rel}/${r.pg}/${r.tup}/${r.total}`;
      if (r.code) m[`scatter_narrow_k${k}_error`] = `${r.code} ${r.msg}`;
    }

    // LT03b: tables read by one session
    for (const pat of ["point", "range", "seq"]) {
      await c.query(SER);
      const r = (await c.query("select * from public.lt3_tables($1, $2)", [pat, tables])).rows[0] as Record<string, number | string | null>;
      await c.query("rollback");
      m[`tables_${pat}_read`] = Number(r.n);
      m[`tables_${pat}_reached_error`] = r.code ? "yes" : `no (fixture ${tables})`;
      m[`tables_${pat}_siread_at_table_200`] = r.locks_200 === null ? "-" : Number(r.locks_200);
      m[`tables_${pat}_siread_after`] = Number(r.locks_end);
      if (r.code) {
        m[`tables_${pat}_error`] = `${r.code}: ${r.msg} | HINT: ${r.hint}`;
      }
    }

    // LT03c: concurrent sessions, round robin, first 53200
    for (const S of [1, 4, 16, 48]) {
      for (const mode of ["disjoint", "shared"] as const) {
        const cs = await open(srv, S);
        let reads = 0;
        let firstFail: { session: number; err: Err } | null = null;
        outer: for (let step = 0; step < tables; step++) {
          for (let j = 0; j < S; j++) {
            const t = mode === "disjoint" ? step * S + j + 1 : step + 1;
            if (t > tables) break outer;
            const e = await readOne(cs[j]!, t);
            if (e) {
              if (!isShared(e)) throw new Error(`LT03c unexpected error: ${e.code} ${e.message}`);
              firstFail = { session: j, err: e };
              break outer;
            }
            reads++;
          }
        }
        await closeAll(cs);
        m[`conc_${mode}_S${S}_reads_before_error`] = reads;
        m[`conc_${mode}_S${S}_per_session`] = Number((reads / S).toFixed(1));
        m[`conc_${mode}_S${S}_reached_error`] = firstFail ? "yes" : `no (fixture ${tables})`;
        if (firstFail) m[`conc_${mode}_S${S}_error`] = `${firstFail.err.code}: ${firstFail.err.message} | HINT: ${firstFail.err.hint}`;
      }
    }

    // LT03d: retention after commit
    for (const variant of ["rw_holder", "ro_holder", "rw_no_holder"] as const) {
      const holder = variant === "rw_no_holder" ? null : await srv.client("lt3");
      if (holder) {
        await holder.query(SER);
        await holder.query("select count(*) from lt_h");
        if (variant === "rw_holder") await holder.query("insert into lt_h values (1)");
      }
      const w = await srv.client("lt3");
      await w.query(INDEX_PLAN);
      let commits = 0;
      let failed: Err | null = null;
      for (let i = 1; i <= tables; i++) {
        try {
          await w.query(SER);
          await w.query(`select v from st.t_${i} where id = 1`);
          await w.query("insert into lt_log values ($1)", [i]);
          await w.query("commit");
          commits++;
        } catch (e) {
          failed = e as Err;
          await w.query("rollback").catch(() => undefined);
          break;
        }
      }
      const retained = Number((await w.query("select count(*) n from pg_locks where mode = 'SIReadLock'")).rows[0].n);
      await w.query("delete from lt_log").catch(() => undefined);
      await w.end();
      if (holder) {
        await holder.query("rollback").catch(() => undefined);
        await holder.end();
      }
      m[`retain_${variant}_commits`] = commits;
      m[`retain_${variant}_reached_error`] = failed ? "yes" : `no (fixture ${tables})`;
      m[`retain_${variant}_siread_rows_after`] = retained;
      if (failed) m[`retain_${variant}_error`] = `${failed.code}: ${failed.message} | HINT: ${failed.hint}`;
    }
    await c.end();
    log(`${tag} done`);
    return {
      id: `${ID}-${tag}`,
      title: `Predicate-lock exhaustion under SERIALIZABLE (${cfg.id})`,
      status: "info",
      detail: `one session reads ${fmt(Number(m.tables_point_read))} tables by point lookup before the first error; max_pred_locks_per_transaction ${cfg.pred}`,
      measurements: m,
    };
  } catch (e) {
    return { id: `${ID}-${tag}`, title: `Predicate-lock exhaustion under SERIALIZABLE (${cfg.id})`, status: "fail", detail: `threw: ${(e as Error).message}`, measurements: m };
  } finally {
    await srv.destroy();
  }
}

const mod: TestModule = {
  id: ID,
  title: "SERIALIZABLE: predicate-lock exhaustion vs max_pred_locks_per_transaction and concurrent sessions",
  where: "local",
  requires: [],
  destructive: true,
  async run(ctx: Ctx): Promise<TestResult[]> {
    const why = await skipReason();
    if (why) return [{ id: ID, title: this.title, status: "skip", detail: why }];
    const reps = Number(process.env.LT3_REPS ?? "1");
    const out: TestResult[] = [];
    for (const cfg of CONFIGS.filter((c) => want(process.env.LT3_CONFIGS, c.id))) {
      for (let rep = 0; rep < reps; rep++) out.push(await runConfig(cfg, rep, ctx.log));
    }
    return out;
  },
};

export default mod;
