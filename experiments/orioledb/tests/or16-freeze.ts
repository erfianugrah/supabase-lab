/**
 * OR16 - does an anti-wraparound autovacuum touch an OrioleDB table? Local
 * Docker, one container of the public supabase/postgres OrioleDB image (no
 * managed project). OR12 and OR14 read the transaction counters per write; this
 * ages the 32-bit Postgres xid on purpose and watches what the freeze machinery
 * does to an OrioleDB table next to a heap control in the same database.
 *
 * Setup: `or16_o` (USING orioledb) and `or16_h` (USING heap), `id int primary
 * key, v text`, 10,000 rows each. Server flags: `autovacuum_freeze_max_age =
 * 100000` (the minimum), `autovacuum_naptime = 5s`, `log_autovacuum_min_duration
 * = 0`. The xid burn is a PL/pgSQL loop of 200,000 `txid_current()` calls with a
 * COMMIT after each (override: OR16_XIDS), `synchronous_commit` off.
 *
 *   OR16a  build: image tag and digest, server_version, orioledb_version, settings
 *   OR16b  before: per table relkind, access method, relfrozenxid, age(), and the
 *          pg_stat_all_tables autovacuum counters; datfrozenxid age
 *   OR16c  burn: xids consumed, seconds
 *   OR16d  after, polled up to 90 s for the heap table's autovacuum to finish:
 *          the same readings, plus autovacuum log lines that name a table
 *   OR16e  an explicit `VACUUM (FREEZE, VERBOSE)` on each table: outcome, notices,
 *          relfrozenxid after
 *
 * Expected (OrioleDB docs, 64-bit own xids; OR14 shows an Oriole-only write takes
 * no Postgres xid): the heap table is frozen and autovacuumed, the OrioleDB table
 * keeps its relfrozenxid (probably 0 or a stale value) and shows no autovacuum.
 *
 * Not settled: behaviour at 2^31 xids (not driven), a hosted project's autovacuum
 * settings.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { Node, ensureOrioleExt, imageInfo, rndPw, skipReason, waitFor, withNodes, type Sess } from "../lib/local-rig";

const ID = "OR16";
const TITLE = "Anti-wraparound autovacuum on an OrioleDB table and a heap control";
const XIDS = () => {
  const n = Number(process.env.OR16_XIDS ?? 200_000);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 200_000;
};

const SETTINGS = { autovacuum_freeze_max_age: "100000", autovacuum_naptime: "5s", log_autovacuum_min_duration: "0", autovacuum_vacuum_cost_delay: "0" };

async function reading(s: Sess, rel: string): Promise<Record<string, string>> {
  const r = await s.q(
    `select c.relkind::text as relkind, coalesce(a.amname, '-') as am, c.relfrozenxid::text as relfrozenxid,
            age(c.relfrozenxid)::text as age, c.reltoastrelid::int as toast,
            coalesce(t.autovacuum_count, 0)::text as autovacuum_count, coalesce(t.vacuum_count, 0)::text as vacuum_count,
            coalesce(t.last_autovacuum::text, 'never') as last_autovacuum, coalesce(t.autoanalyze_count, 0)::text as autoanalyze_count,
            coalesce(t.n_live_tup, 0)::text as n_live_tup
       from pg_class c left join pg_am a on a.oid = c.relam left join pg_stat_all_tables t on t.relid = c.oid
      where c.oid = 'public.${rel}'::regclass`,
  );
  if (!r.ok) return { [`${rel}_error`]: r.err ?? "?" };
  const row = r.rows[0] ?? {};
  const m: Record<string, string> = {};
  for (const [k, v] of Object.entries(row)) m[`${rel}_${k}`] = String(v);
  return m;
}

const mod: TestModule = {
  id: ID,
  title: TITLE,
  where: "local",
  requires: [],
  destructive: true,
  timeoutMs: 40 * 60_000,
  async run(_ctx: Ctx): Promise<TestResult[]> {
    const why = await skipReason();
    if (why) return [{ id: ID, title: TITLE, status: "skip", detail: why }];
    const node = new Node({ name: "lab155-or16-db", port: 55516, settings: SETTINGS }, rndPw());
    const out: TestResult[] = [];
    try {
      await withNodes({ nodes: [node] }, async () => {
        const s = await node.session(1_800_000);
        try {
          out.push({
            id: `${ID}a`,
            title: `${TITLE}: build`,
            status: "info",
            measurements: {
              ...(await imageInfo(s)),
              extension: await ensureOrioleExt(s),
              autovacuum: await s.one("show autovacuum"),
              autovacuum_freeze_max_age: await s.one("show autovacuum_freeze_max_age"),
              vacuum_freeze_min_age: await s.one("show vacuum_freeze_min_age"),
              autovacuum_naptime: await s.one("show autovacuum_naptime"),
            },
          });
          await s.c.query("create table public.or16_o (id int primary key, v text) using orioledb");
          await s.c.query("create table public.or16_h (id int primary key, v text) using heap");
          for (const t of ["or16_o", "or16_h"]) await s.c.query(`insert into public.${t} select g, md5(g::text) from generate_series(1, 10000) g`);
          await s.q("analyze");

          const dbAge = () => s.one("select age(datfrozenxid)::text from pg_database where datname = current_database()");
          const before: Record<string, string> = { ...(await reading(s, "or16_o")), ...(await reading(s, "or16_h")), db_age: await dbAge(), next_xid: await s.one("select txid_current()::text") };
          out.push({ id: `${ID}b`, title: `${TITLE}: before`, status: "info", measurements: before });

          const n = XIDS();
          const t0 = Date.now();
          await s.c.query("set synchronous_commit = off");
          const burn = await s.q(`do $$ begin for i in 1..${n} loop perform txid_current(); commit; end loop; end $$`);
          const x1 = Number(await s.one("select txid_current()")) - Number(before.next_xid);
          out.push({
            id: `${ID}c`,
            title: `${TITLE}: xid burn`,
            status: burn.ok ? "info" : "fail",
            detail: burn.ok ? `${n} transactions, next xid advanced ${x1} in ${Math.round((Date.now() - t0) / 1000)} s` : (burn.err ?? ""),
            measurements: { requested: n, xid_advance: x1, seconds: Math.round((Date.now() - t0) / 1000) },
          });
          if (!burn.ok) return;

          // Poll for the heap table's anti-wraparound autovacuum (the counter moves after it finishes).
          const heapDone = await waitFor(async () => {
            const h = await reading(s, "or16_h");
            return Number(h.or16_h_autovacuum_count) > 0 ? h : undefined;
          }, 90_000, 3000);
          const after: Record<string, string> = { ...(await reading(s, "or16_o")), ...(await reading(s, "or16_h")), db_age: await dbAge() };
          const lines = await node.logMatches(/automatic (aggressive )?vacuum|anti-?wraparound/i, 8);
          out.push({
            id: `${ID}d`,
            title: `${TITLE}: after`,
            status: "info",
            detail: `heap autovacuum ${heapDone.ok ? `finished within ${Math.round(heapDone.ms / 1000)} s` : "not seen within 90 s"}; oriole autovacuum_count ${after.or16_o_autovacuum_count}; oriole relfrozenxid ${before.or16_o_relfrozenxid} -> ${after.or16_o_relfrozenxid}; heap relfrozenxid ${before.or16_h_relfrozenxid} -> ${after.or16_h_relfrozenxid}`,
            measurements: { ...after, heap_autovacuum_seen: String(heapDone.ok), autovacuum_log_lines: String(lines.length) },
            evidence: lines.join("\n").slice(0, 2000),
          });

          for (const t of ["or16_o", "or16_h"]) {
            const v = await s.q(`vacuum (freeze, verbose) public.${t}`);
            const post = await reading(s, t);
            out.push({
              id: `${ID}e-${t}`,
              title: `${TITLE}: explicit VACUUM (FREEZE) on ${t}`,
              status: "info",
              detail: v.ok ? `ok; relfrozenxid ${before[`${t}_relfrozenxid`]} -> ${post[`${t}_relfrozenxid`]}` : `error ${v.code}: ${v.err}`,
              measurements: { outcome: v.ok ? "ok" : `ERR ${v.code}`, ...post },
              evidence: v.notices.join("\n").slice(0, 2000),
            });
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
