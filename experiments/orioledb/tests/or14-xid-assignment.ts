/**
 * OR14 - which transaction id a write takes on an OrioleDB project. The launch
 * post says "OrioleDB uses 64-bit transaction IDs (XIDs) by default, so it
 * avoids Postgres's wraparound problem." OR12-xid counted the counters over a
 * go-tpc window; this reads them per transaction, so a write to an OrioleDB
 * table, a write to a heap table and a write to both can be told apart.
 *
 * In the OrioleDB project of the pair, over the direct connection, one table
 * per engine (`or14_o` USING orioledb, `or14_h` USING heap). For each case
 * (`orioledb`, `heap`, `both`), inside one transaction: the write (one INSERT
 * per table in the case), then `pg_current_xact_id_if_assigned()` (the 64-bit
 * xid8 form of the Postgres xid, null when the transaction has none) and
 * `orioledb_get_current_oxid()`; before the transaction, the snapshot's next
 * xid. Also: the SQL type of the OrioleDB counter and of `pg_current_xact_id()`.
 *
 * Not settled: a wraparound (2^32 transactions are not driven), and whether a
 * 64-bit counter is what the on-disk format stores per row (source, not run).
 */
import type { Client } from "pg";
import { Client as PgClient } from "pg";
import { resolve6 } from "node:dns/promises";
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { ensurePair, skipWithoutOrg, tryQuery, type Proj } from "../lib/pair";

const ID = "OR14";
const TITLE = "Transaction id taken by an OrioleDB, heap and mixed write";

async function direct(p: Proj): Promise<Client> {
  const host = `db.${p.ref}.supabase.co`;
  const [addr] = await resolve6(host);
  const c = new PgClient({ host: addr, port: 5432, user: "postgres", password: p.password, database: "postgres", ssl: { rejectUnauthorized: false, servername: host }, connectionTimeoutMillis: 20_000 });
  c.on("error", () => undefined);
  await c.connect();
  return c;
}

const one = async (c: Client, sql: string): Promise<string> => {
  const r = await tryQuery(c, sql);
  return r.ok ? String(Object.values(r.rows[0] ?? {})[0] ?? "null") : `error: ${r.error}`;
};

const mod: TestModule = {
  id: ID,
  title: TITLE,
  where: "local",
  requires: ["pat"],
  destructive: true,
  async run(ctx: Ctx): Promise<TestResult[]> {
    const skip = skipWithoutOrg(ctx, ID, TITLE);
    if (skip) return skip;
    const pair = await ensurePair(ctx);
    const c = await direct(pair.oriole);
    const out: TestResult[] = [];
    try {
      await tryQuery(c, "drop table if exists public.or14_o, public.or14_h");
      await c.query("create table public.or14_o (id int primary key) using orioledb");
      await c.query("create table public.or14_h (id int primary key) using heap");
      out.push({
        id: `${ID}a`,
        title: `${TITLE}: counter types`,
        status: "info",
        measurements: {
          orioledb_version: await one(c, "select orioledb_version()"),
          oxid_type: await one(c, "select pg_typeof(orioledb_get_current_oxid())::text"),
          xact_id_type: await one(c, "select pg_typeof(pg_current_xact_id_if_assigned())::text"),
          tables_am: await one(c, "select string_agg(c.relname || '=' || a.amname, ',' order by c.relname) from pg_class c join pg_am a on a.oid = c.relam where c.relname in ('or14_o', 'or14_h')"),
        },
      });
      const cases: Array<[string, string[]]> = [
        ["orioledb", ["or14_o"]],
        ["heap", ["or14_h"]],
        ["both", ["or14_o", "or14_h"]],
      ];
      let id = 0;
      for (const [label, tables] of cases) {
        const nextBefore = await one(c, "select pg_snapshot_xmax(pg_current_snapshot())::text");
        const oxidBefore = await one(c, "select orioledb_get_current_oxid()::text");
        await c.query("begin");
        id++;
        for (const t of tables) await c.query(`insert into public.${t} values (${id})`);
        const xid = await one(c, "select pg_current_xact_id_if_assigned()::text");
        const oxidIn = await one(c, "select orioledb_get_current_oxid()::text");
        await c.query("commit");
        const nextAfter = await one(c, "select pg_snapshot_xmax(pg_current_snapshot())::text");
        out.push({
          id: `${ID}b-${label}`,
          title: `${TITLE}: write to ${tables.join(" and ")}`,
          status: "info",
          detail: `${label}: Postgres xid in the transaction ${xid}; next xid ${nextBefore} -> ${nextAfter}; oxid ${oxidBefore} -> ${oxidIn}`,
          measurements: { case: label, pg_xid_in_txn: xid, next_xid_before: nextBefore, next_xid_after: nextAfter, oxid_before: oxidBefore, oxid_in_txn: oxidIn },
        });
      }
    } catch (e) {
      out.push({ id: `${ID}-error`, title: TITLE, status: "fail", detail: (e as Error).message.slice(0, 300) });
    } finally {
      await tryQuery(c, "rollback");
      await tryQuery(c, "drop table if exists public.or14_o, public.or14_h");
      await c.end().catch(() => undefined);
    }
    return out;
  },
};

export default mod;
