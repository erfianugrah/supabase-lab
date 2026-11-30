/**
 * OR13 - a native logical-replication subscriber on OrioleDB tables. The
 * publisher is the OrioleDB project; the subscriber is the heap project
 * (another hosted project, same org and region), connecting to the
 * publisher's direct host. OR07a stopped at the decoded stream; this attaches
 * a real `CREATE SUBSCRIPTION`.
 *
 * Publisher: `or13_o` (USING orioledb) and `or13_h` (USING heap) in the
 * OrioleDB project, `id int primary key, v text`, OR13_ROWS rows each (default
 * 10,000) before the subscription exists, one publication for both tables.
 * Subscriber: the same two tables (heap) and `CREATE SUBSCRIPTION ... CONNECTION
 * 'host=db.<publisher>.supabase.co ... sslmode=require' PUBLICATION ...`.
 *
 *   OR13a  CREATE SUBSCRIPTION: ok or the server's error, verbatim.
 *   OR13b  initial copy: seconds until both tables read `r` (ready) in
 *          `pg_subscription_rel`, and row counts and an md5 over every row on
 *          both sides.
 *   OR13c  streaming: 3 INSERT, 2 UPDATE, 1 DELETE and one 10,000-row INSERT
 *          per table on the publisher; seconds until the subscriber's md5
 *          matches, and the apply/sync error counters from
 *          `pg_stat_subscription_stats`.
 *
 * Cleanup drops the subscription (and with it the publisher's slot), the
 * publication and the tables. Runs on whatever the pair holds; OR12's go-tpc
 * tables are not touched.
 *
 * Not settled: Supabase Replication/ETL pipelines (a separate product with a
 * destination account), subscribers outside Supabase, DDL changes during
 * streaming, volume or lag under load.
 */
import type { Client } from "pg";
import { Client as PgClient } from "pg";
import { resolve6 } from "node:dns/promises";
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { ensurePair, skipWithoutOrg, sleep, tryQuery, type Proj } from "../lib/pair";

const ID = "OR13";
const TITLE = "Logical-replication subscriber (heap project) on OrioleDB tables";
const ROWS = () => {
  const n = Number(process.env.OR13_ROWS ?? 10000);
  return Number.isFinite(n) && n > 0 ? n : 10000;
};

async function direct(p: Proj): Promise<Client> {
  const host = `db.${p.ref}.supabase.co`;
  const [addr] = await resolve6(host);
  const c = new PgClient({ host: addr, port: 5432, user: "postgres", password: p.password, database: "postgres", ssl: { rejectUnauthorized: false, servername: host }, connectionTimeoutMillis: 20_000 });
  c.on("error", () => undefined);
  await c.connect();
  return c;
}

const MD5 = (t: string) => `select count(*)::int n, coalesce(md5(string_agg(id || ':' || coalesce(v, ''), ',' order by id)), '') h from public.${t}`;

async function digest(c: Client, t: string): Promise<{ n: number; h: string }> {
  const r = await tryQuery(c, MD5(t));
  return r.ok ? { n: Number(r.rows[0]?.n), h: String(r.rows[0]?.h) } : { n: -1, h: r.error };
}

async function waitMatch(pub: Client, sub: Client, tables: string[], maxS: number): Promise<{ s: number; matched: boolean }> {
  const t0 = performance.now();
  while ((performance.now() - t0) / 1000 < maxS) {
    let all = true;
    for (const t of tables) {
      const [a, b] = [await digest(pub, t), await digest(sub, t)];
      if (a.h !== b.h) all = false;
    }
    if (all) return { s: Math.round((performance.now() - t0) / 100) / 10, matched: true };
    await sleep(1_000);
  }
  return { s: maxS, matched: false };
}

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
    const pubP = pair.oriole;
    const subP = pair.heap;
    const out: TestResult[] = [];
    const pub = await direct(pubP);
    const sub = await direct(subP);
    const tables = ["or13_o", "or13_h"];
    try {
      await tryQuery(sub, "drop subscription if exists or13_sub");
      await tryQuery(pub, "drop publication if exists or13_pub");
      for (const t of tables) {
        await tryQuery(pub, `drop table if exists public.${t}`);
        await tryQuery(sub, `drop table if exists public.${t}`);
      }
      await pub.query("create table public.or13_o (id int primary key, v text) using orioledb");
      await pub.query("create table public.or13_h (id int primary key, v text) using heap");
      for (const t of tables) {
        await pub.query(`insert into public.${t} select g, md5(g::text) from generate_series(1, $1::int) g`, [ROWS()]);
        await sub.query(`create table public.${t} (id int primary key, v text)`);
      }
      const am = await tryQuery(pub, "select c.relname, a.amname from pg_class c join pg_am a on a.oid = c.relam where c.relname in ('or13_o', 'or13_h') order by 1");
      await pub.query("create publication or13_pub for table public.or13_o, public.or13_h");
      const conn = `host=db.${pubP.ref}.supabase.co port=5432 user=postgres password=${pubP.password} dbname=postgres sslmode=require`;
      const roles = await tryQuery(sub, "select string_agg(b.rolname, ',' order by b.rolname) r from pg_auth_members m join pg_roles b on b.oid = m.roleid join pg_roles u on u.oid = m.member where u.rolname = current_user and b.rolname like 'pg_%'");
      const t0 = performance.now();
      const cs = await tryQuery(sub, `create subscription or13_sub connection '${conn.replace(/'/g, "''")}' publication or13_pub`);
      const createS = Math.round((performance.now() - t0) / 100) / 10;
      out.push({
        id: `${ID}a`,
        title: `${TITLE}: CREATE SUBSCRIPTION`,
        status: cs.ok ? "pass" : "fail",
        detail: cs.ok ? `created in ${createS} s` : `refused: ${cs.error}`,
        measurements: { ok: String(cs.ok), create_s: createS, publisher_tables_am: am.ok ? am.rows.map((r) => `${r.relname}=${r.amname}`).join(",") : am.error, subscriber_role_pg_memberships: String(roles.rows[0]?.r ?? roles.error) },
        evidence: cs.error || undefined,
      });
      if (!cs.ok) return out;

      // Initial copy.
      const ts = performance.now();
      let states = "";
      for (let i = 0; i < 300; i++) {
        const r = await tryQuery(sub, "select string_agg(c.relname || '=' || s.srsubstate, ',' order by c.relname) st from pg_subscription_rel s join pg_class c on c.oid = s.srrelid");
        states = String(r.rows[0]?.st ?? r.error);
        if (states && !/=[^r]/.test(states) && states.split(",").length === 2) break;
        await sleep(1_000);
      }
      const syncS = Math.round((performance.now() - ts) / 100) / 10;
      const m: Record<string, number | string> = { sync_states: states, sync_s: syncS };
      for (const t of tables) {
        const [a, b] = [await digest(pub, t), await digest(sub, t)];
        m[`${t}_publisher_rows`] = a.n;
        m[`${t}_subscriber_rows`] = b.n;
        m[`${t}_md5_equal`] = String(a.h === b.h);
      }
      const okSync = tables.every((t) => m[`${t}_md5_equal`] === "true");
      out.push({ id: `${ID}b`, title: `${TITLE}: initial copy`, status: okSync ? "pass" : "fail", detail: `${states} after ${syncS} s; md5 equal: ${tables.map((t) => `${t}=${m[`${t}_md5_equal`]}`).join(", ")}`, measurements: m });

      // Streaming changes.
      const n = ROWS();
      for (const t of tables) {
        await pub.query(`insert into public.${t} values (${n + 1}, 'a'), (${n + 2}, 'b')`);
        await pub.query(`insert into public.${t} values (${n + 3}, 'c')`);
        await pub.query(`update public.${t} set v = 'u1' where id = 1`);
        await pub.query(`update public.${t} set v = 'u2' where id = ${n + 1}`);
        await pub.query(`delete from public.${t} where id = 2`);
        await pub.query(`insert into public.${t} select g, md5(g::text) from generate_series(${n + 10}, ${n + 10 + 9999}) g`);
      }
      const w = await waitMatch(pub, sub, tables, 180);
      const st = await tryQuery(sub, "select apply_error_count::int a, sync_error_count::int s from pg_stat_subscription_stats where subname = 'or13_sub'");
      const m2: Record<string, number | string> = { matched: String(w.matched), seconds_to_match: w.s, apply_error_count: Number(st.rows[0]?.a ?? -1), sync_error_count: Number(st.rows[0]?.s ?? -1) };
      for (const t of tables) {
        const [a, b] = [await digest(pub, t), await digest(sub, t)];
        m2[`${t}_publisher_rows`] = a.n;
        m2[`${t}_subscriber_rows`] = b.n;
      }
      out.push({ id: `${ID}c`, title: `${TITLE}: streamed changes`, status: w.matched ? "pass" : "fail", detail: `md5 matched on both tables after ${w.s} s: ${w.matched}`, measurements: m2 });
    } catch (e) {
      out.push({ id: `${ID}-error`, title: TITLE, status: "fail", detail: (e as Error).message.slice(0, 300) });
    } finally {
      const d = await tryQuery(sub, "drop subscription if exists or13_sub");
      await tryQuery(pub, "drop publication if exists or13_pub");
      for (const t of tables) {
        await tryQuery(pub, `drop table if exists public.${t}`);
        await tryQuery(sub, `drop table if exists public.${t}`);
      }
      const slots = await tryQuery(pub, "select count(*)::int n from pg_replication_slots where slot_name like 'or13%'");
      out.push({ id: `${ID}-cleanup`, title: `${TITLE}: cleanup`, status: "info", detail: `drop subscription ${d.ok ? "ok" : d.error}; publisher slots left ${slots.rows[0]?.n ?? slots.error}`, measurements: { slots_left: Number(slots.rows[0]?.n ?? -1) } });
      await pub.end().catch(() => undefined);
      await sub.end().catch(() => undefined);
    }
    return out;
  },
};

export default mod;
