/**
 * OR18 - native logical replication from an OrioleDB publisher to a heap
 * subscriber. OR07a decoded the stream with no subscriber attached; OR13 wrote a
 * hosted subscriber test and never ran it. Here two local containers of the
 * public supabase/postgres OrioleDB image share a user network: the publisher
 * holds an OrioleDB table and a heap control, the subscriber holds heap tables
 * of the same names (`USING heap`: the image defaults new tables to orioledb)
 * and a native `CREATE SUBSCRIPTION`.
 *
 * Tables on both sides: `or18_o`, `or18_h`, `id int primary key, v text`; 100
 * rows each before the subscription exists, one publication for both.
 *
 *   OR18a  build of both containers
 *   OR18b  CREATE SUBSCRIPTION outcome; seconds until both tables read `r` in
 *          pg_subscription_rel; row count and md5 of all rows on both sides
 *   OR18c  3 INSERT, 2 UPDATE, 1 DELETE: seconds until the md5 matches per table
 *   OR18d  a primary-key change (`update ... set id = 5005 where id = 5`)
 *   OR18e  a TOAST-size row (about 640 kB of incompressible text): md5 and length
 *   OR18f  TRUNCATE on the publisher, 30 s wait: row counts on both sides, per
 *          table (expected: the heap control is emptied; the OrioleDB table is
 *          not, upstream orioledb PR 1442), then the subscription's apply and
 *          sync error counters
 *
 * Waits poll the subscriber up to 30 s and record a timeout as a result.
 *
 * Not settled: DDL during replication, an OrioleDB subscriber, tables without a
 * primary key, REPLICA IDENTITY FULL, volume or lag under load.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { Node, digestSql, ensureOrioleExt, imageInfo, rndPw, skipReason, waitFor, withNodes, type Sess } from "../lib/local-rig";

const ID = "OR18";
const TITLE = "Logical replication, OrioleDB publisher to heap subscriber";
const TABLES = ["or18_o", "or18_h"] as const;

const digest = async (s: Sess, t: string): Promise<{ n: number; h: string }> => {
  const r = await s.q(digestSql(`public.${t}`));
  return r.ok ? { n: Number(r.rows[0]?.n), h: String(r.rows[0]?.h) } : { n: -1, h: `error: ${r.err}` };
};

/** Poll until the subscriber's digest of `t` equals the publisher's. */
async function converge(pub: Sess, sub: Sess, t: string, maxMs = 30_000): Promise<{ ok: boolean; ms: number; pub: { n: number; h: string }; sub: { n: number; h: string } }> {
  const w = await waitFor(async () => {
    const [a, b] = [await digest(pub, t), await digest(sub, t)];
    return a.h === b.h && a.n === b.n ? true : undefined;
  }, maxMs, 500);
  return { ok: w.ok, ms: w.ms, pub: await digest(pub, t), sub: await digest(sub, t) };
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
    const net = "lab155-or18-net";
    const pubNode = new Node({ name: "lab155-or18-pub", port: 55518, net }, pw);
    const subNode = new Node({ name: "lab155-or18-sub", port: 55519, net }, pw);
    const out: TestResult[] = [];
    try {
      await withNodes({ net, nodes: [pubNode, subNode] }, async () => {
        const pub = await pubNode.session();
        const sub = await subNode.session();
        try {
          out.push({
            id: `${ID}a`,
            title: `${TITLE}: build`,
            status: "info",
            measurements: { ...(await imageInfo(pub)), subscriber_server_version: await sub.one("show server_version"), publisher_ext: await ensureOrioleExt(pub), subscriber_ext: await ensureOrioleExt(sub), wal_level: await pub.one("show wal_level") },
          });
          await pub.c.query("create table public.or18_o (id int primary key, v text) using orioledb");
          await pub.c.query("create table public.or18_h (id int primary key, v text) using heap");
          await sub.c.query("create table public.or18_o (id int primary key, v text) using heap");
          await sub.c.query("create table public.or18_h (id int primary key, v text) using heap");
          for (const t of TABLES) await pub.c.query(`insert into public.${t} select g, md5(g::text) from generate_series(1, 100) g`);
          await pub.c.query("create publication p18 for table public.or18_o, public.or18_h");

          const conn = `host=${pubNode.o.name} port=5432 dbname=postgres user=supabase_admin password=${pw}`;
          const created = await sub.q(`create subscription s18 connection '${conn}' publication p18`);
          const ready = await waitFor(async () => {
            const r = await sub.q("select count(*)::int as n, count(*) filter (where srsubstate = 'r')::int as r from pg_subscription_rel");
            return r.ok && Number(r.rows[0]?.n) >= 2 && r.rows[0]?.n === r.rows[0]?.r ? true : undefined;
          }, 30_000, 500);
          const initial: Record<string, string | number> = {
            create_subscription: created.ok ? "ok" : `ERR ${created.code}: ${created.err}`,
            tables_ready: String(ready.ok),
            ready_seconds: Math.round(ready.ms / 100) / 10,
          };
          for (const t of TABLES) {
            const [a, b] = [await digest(pub, t), await digest(sub, t)];
            initial[`${t}_pub_rows`] = a.n;
            initial[`${t}_sub_rows`] = b.n;
            initial[`${t}_md5_equal`] = String(a.h === b.h);
          }
          initial.rel_states = await sub.one("select string_agg(srrelid::regclass::text || '=' || srsubstate::text, ',') from pg_subscription_rel");
          out.push({ id: `${ID}b`, title: `${TITLE}: CREATE SUBSCRIPTION and initial copy`, status: created.ok && ready.ok ? "info" : "fail", detail: `subscription ${initial.create_subscription}; tables ready ${ready.ok} in ${initial.ready_seconds} s`, measurements: initial });
          if (!created.ok) return;

          const step = async (id: string, title: string, sqlFor: (t: string) => string[]) => {
            for (const t of TABLES) for (const q of sqlFor(t)) await pub.c.query(q);
            for (const t of TABLES) {
              const r = await converge(pub, sub, t);
              out.push({
                id: `${ID}${id}-${t}`,
                title: `${TITLE}: ${title} (${t})`,
                status: r.ok ? "pass" : "fail",
                detail: r.ok ? `md5 equal after ${Math.round(r.ms / 100) / 10} s (${r.pub.n} rows)` : `no match within 30 s: publisher ${r.pub.n} rows, subscriber ${r.sub.n} rows`,
                measurements: { table: t, converged: String(r.ok), seconds: Math.round(r.ms / 100) / 10, pub_rows: r.pub.n, sub_rows: r.sub.n },
              });
            }
          };
          await step("c", "INSERT x3, UPDATE x2, DELETE x1", (t) => [
            `insert into public.${t} values (101, 'a'), (102, 'b'), (103, 'c')`,
            `update public.${t} set v = 'u-' || id where id in (1, 2)`,
            `delete from public.${t} where id = 50`,
          ]);
          await step("d", "primary-key change 5 -> 5005", (t) => [`update public.${t} set id = 5005 where id = 5`]);
          await step("e", "TOAST-size row", (t) => [`insert into public.${t} select 9000, string_agg(md5(g::text || random()::text), '') from generate_series(1, 20000) g`]);
          out.push({
            id: `${ID}e-len`,
            title: `${TITLE}: TOAST row length on the subscriber`,
            status: "info",
            measurements: { pub_o: await pub.one("select length(v)::text from public.or18_o where id = 9000"), sub_o: await sub.one("select length(v)::text from public.or18_o where id = 9000"), sub_h: await sub.one("select length(v)::text from public.or18_h where id = 9000") },
          });

          for (const t of TABLES) await pub.c.query(`truncate public.${t}`);
          const trWait = await waitFor(async () => {
            const c = await sub.one("select (select count(*) from public.or18_h)::text");
            return c === "0" ? true : undefined;
          }, 30_000, 500);
          await new Promise((r) => setTimeout(r, trWait.ok ? 5000 : 0)); // let an OrioleDB TRUNCATE, if sent, arrive after the heap one
          const tr: Record<string, string | number> = { heap_truncate_seen: String(trWait.ok), heap_truncate_seconds: Math.round(trWait.ms / 100) / 10 };
          for (const t of TABLES) {
            tr[`${t}_pub_rows`] = (await digest(pub, t)).n;
            tr[`${t}_sub_rows`] = (await digest(sub, t)).n;
          }
          const stats = await sub.q("select apply_error_count, sync_error_count from pg_stat_subscription_stats where subname = 's18'");
          tr.apply_error_count = String(stats.rows[0]?.apply_error_count ?? "?");
          tr.sync_error_count = String(stats.rows[0]?.sync_error_count ?? "?");
          tr.sub_logs = (await subNode.logMatches(/error|truncat/i, 4)).join(" | ").slice(0, 600);
          const replicated = (name: string) => (Number(tr[`${name}_sub_rows`]) === 0 ? "replicated" : "NOT replicated");
          out.push({
            id: `${ID}f`,
            title: `${TITLE}: TRUNCATE on the publisher`,
            status: "info",
            detail: `heap control ${replicated("or18_h")}; OrioleDB table ${replicated("or18_o")} (subscriber rows ${tr.or18_o_sub_rows} of ${tr.or18_o_pub_rows} on the publisher)`,
            measurements: tr,
          });
        } finally {
          await pub.end();
          await sub.end();
        }
      });
    } catch (e) {
      out.push({ id: `${ID}-error`, title: TITLE, status: "fail", detail: (e as Error).message.slice(0, 400) });
    }
    return out;
  },
};

export default mod;
