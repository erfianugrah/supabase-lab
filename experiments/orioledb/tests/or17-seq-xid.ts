/**
 * OR17 - does `nextval()` on a sequence give an OrioleDB-only transaction a
 * Postgres xid? OR14 (hosted) showed a write to an OrioleDB table alone takes no
 * Postgres xid when the key is supplied. OrioleDB's documentation says a
 * sequence default forces xid allocation unless the sequence is cached. Local
 * Docker, one container of the public supabase/postgres OrioleDB image.
 *
 * Postgres allocates an xid in `nextval()` only on the calls that write a
 * sequence WAL record (the first call after a checkpoint and then every 32nd
 * value, `SEQ_LOG_VALS`), and a session's `CACHE n` makes most calls skip the
 * sequence entirely, so each variant runs 200 single-insert transactions on one
 * connection and counts how many held an xid before COMMIT
 * (`pg_current_xact_id_if_assigned()` not null), plus which transaction numbers
 * were the first ten of them. Variants (all USING orioledb unless named):
 *
 *   control    key supplied by the client, no sequence
 *   serial     `id serial primary key` (CACHE 1)
 *   identity   `generated always as identity`
 *   cache100   serial, then `ALTER SEQUENCE ... CACHE 100`
 *   heap       a heap table with `serial`, for comparison
 *   nextval    OrioleDB table, key supplied, plus an explicit `select nextval()`
 *              on a CACHE 1 sequence in the transaction
 *   fresh1 / fresh100   serial CACHE 1 and CACHE 100, a NEW connection for each
 *              of 40 transactions (a per-session cache cannot help)
 *
 * Not settled: a pooled workload with many sessions sharing one sequence, a
 * sequence in a subtransaction, `pg_current_xact_id_if_assigned()` after COMMIT.
 */
import { Client } from "pg";
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { Node, ensureOrioleExt, imageInfo, rndPw, skipReason, withNodes, type Sess } from "../lib/local-rig";

const ID = "OR17";
const TITLE = "Postgres xid taken by an OrioleDB insert that uses a sequence";
const N = () => {
  const n = Number(process.env.OR17_TXNS ?? 200);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 200;
};

interface Tally {
  txns: number;
  withXid: number;
  firstTen: string;
  firstTxnXid: boolean;
}

/** Run `n` transactions, each `body(i)` then a read of the assigned xid, then COMMIT. */
async function tally(open: () => Promise<{ c: Client; close: () => Promise<void> }>, n: number, perTxnConnection: boolean, body: (i: number) => string[]): Promise<Tally> {
  let withXid = 0;
  const idx: number[] = [];
  let first = false;
  let cur = perTxnConnection ? undefined : await open();
  try {
    for (let i = 1; i <= n; i++) {
      const h = cur ?? (await open());
      await h.c.query("begin");
      for (const sql of body(i)) await h.c.query(sql);
      const r = await h.c.query("select pg_current_xact_id_if_assigned()::text as x");
      const has = r.rows[0]?.x !== null;
      if (has) {
        withXid++;
        if (idx.length < 10) idx.push(i);
        if (i === 1) first = true;
      }
      await h.c.query("commit");
      if (perTxnConnection) await h.close();
    }
  } finally {
    if (cur) await cur.close();
  }
  return { txns: n, withXid, firstTen: idx.join(","), firstTxnXid: first };
}

const mod: TestModule = {
  id: ID,
  title: TITLE,
  where: "local",
  requires: [],
  destructive: true,
  timeoutMs: 20 * 60_000,
  async run(_ctx: Ctx): Promise<TestResult[]> {
    const why = await skipReason();
    if (why) return [{ id: ID, title: TITLE, status: "skip", detail: why }];
    const pw = rndPw();
    const node = new Node({ name: "lab155-or17-db", port: 55517 }, pw);
    const out: TestResult[] = [];
    try {
      await withNodes({ nodes: [node] }, async () => {
        const s: Sess = await node.session();
        const open = async () => {
          const c = new Client({ host: "127.0.0.1", port: 55517, user: "supabase_admin", password: pw, database: "postgres", connectionTimeoutMillis: 10_000 });
          c.on("error", () => undefined);
          await c.connect();
          return { c, close: async () => void (await c.end().catch(() => undefined)) };
        };
        try {
          out.push({ id: `${ID}a`, title: `${TITLE}: build`, status: "info", measurements: { ...(await imageInfo(s)), extension: await ensureOrioleExt(s) } });
          const ddl = [
            "create table public.or17_control (id int primary key, v int) using orioledb",
            "create table public.or17_serial (id serial primary key, v int) using orioledb",
            "create table public.or17_identity (id int generated always as identity primary key, v int) using orioledb",
            "create table public.or17_cache100 (id serial primary key, v int) using orioledb",
            "alter sequence public.or17_cache100_id_seq cache 100",
            "create table public.or17_heap (id serial primary key, v int) using heap",
            "create table public.or17_nextval (id int primary key, v int) using orioledb",
            "create sequence public.or17_s1 cache 1",
            "create table public.or17_fresh1 (id serial primary key, v int) using orioledb",
            "create table public.or17_fresh100 (id serial primary key, v int) using orioledb",
            "alter sequence public.or17_fresh100_id_seq cache 100",
          ];
          for (const d of ddl) await s.c.query(d);
          out.push({
            id: `${ID}b`,
            title: `${TITLE}: sequences`,
            status: "info",
            measurements: { sequences: await s.one("select string_agg(sequencename || '=cache' || cache_size, ',' order by sequencename) from pg_sequences where schemaname = 'public'") },
          });
          const n = N();
          const cases: Array<[string, number, boolean, (i: number) => string[]]> = [
            ["control", n, false, (i) => [`insert into public.or17_control values (${i}, 1)`]],
            ["serial", n, false, () => ["insert into public.or17_serial (v) values (1)"]],
            ["identity", n, false, () => ["insert into public.or17_identity (v) values (1)"]],
            ["cache100", n, false, () => ["insert into public.or17_cache100 (v) values (1)"]],
            ["heap", n, false, () => ["insert into public.or17_heap (v) values (1)"]],
            ["nextval", n, false, (i) => [`insert into public.or17_nextval values (${i}, 1)`, "select nextval('public.or17_s1')"]],
            ["fresh1", 40, true, () => ["insert into public.or17_fresh1 (v) values (1)"]],
            ["fresh100", 40, true, () => ["insert into public.or17_fresh100 (v) values (1)"]],
          ];
          for (const [label, cnt, fresh, body] of cases) {
            try {
              const t = await tally(open, cnt, fresh, body);
              out.push({
                id: `${ID}c-${label}`,
                title: `${TITLE}: ${label}`,
                status: "info",
                detail: `${label}: ${t.withXid} of ${t.txns} transactions held a Postgres xid before COMMIT (first ten: ${t.firstTen || "none"})`,
                measurements: { variant: label, txns: t.txns, txns_with_pg_xid: t.withXid, first_txn_had_xid: String(t.firstTxnXid), first_ten_with_xid: t.firstTen || "none" },
              });
            } catch (e) {
              out.push({ id: `${ID}c-${label}`, title: `${TITLE}: ${label}`, status: "fail", detail: (e as Error).message.slice(0, 300) });
            }
          }
        } finally {
          await s.end();
        }
      });
    } catch (e) {
      out.push({ id: `${ID}-error`, title: TITLE, status: "fail", detail: (e as Error).message.slice(0, 400) });
    }
    return out;
  },
};

export default mod;
