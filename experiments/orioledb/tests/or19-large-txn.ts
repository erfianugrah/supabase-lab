/**
 * OR19 - a transaction larger than `logical_decoding_work_mem` on an OrioleDB
 * publisher, with the subscription's `streaming` option off and on. The
 * OrioleDB documentation lists no streaming of in-progress transactions, so the
 * interesting outcome is what a subscriber sees: delivery at commit, an error,
 * or a stall. Two local containers of the public supabase/postgres OrioleDB
 * image on a user network (publisher with `logical_decoding_work_mem = 64kB`,
 * the minimum, so 20,000 rows spill; subscriber with heap tables).
 *
 * Per mode (`off`, `on`): tables `or19_o_<mode>` (USING orioledb) and
 * `or19_h_<mode>` (USING heap) on both sides (`id int primary key, v text`), one
 * publication, one subscription `s19_<mode>` created with `streaming = <mode>`
 * and waited to `r`. Then one transaction on the publisher inserts 20,000 rows
 * (about 200 bytes each) into both tables, is held open 5 s, then committed.
 *
 *   OR19a  build
 *   OR19b-<mode>  subscriber row counts while the transaction is still open (the
 *          expected answer is 0 in both modes), seconds from COMMIT until both
 *          tables hold 20,000 rows on the subscriber (timeout 60 s: a stall is a
 *          recorded result), md5 equality, the slot's spill and stream counters on
 *          the publisher (`pg_stat_replication_slots`), error counters on the
 *          subscriber, and the log lines that mention streaming or errors
 *   OR19c-<mode>  a small INSERT afterwards: is the subscription still applying
 *
 * Not settled: parallel apply (`streaming = parallel`), transactions of many
 * subtransactions, lag under concurrent load, the default 64 MB memory setting.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { Node, digestSql, ensureOrioleExt, imageInfo, rndPw, skipReason, waitFor, withNodes, type Sess } from "../lib/local-rig";

const ID = "OR19";
const TITLE = "Large transaction on an OrioleDB publisher, streaming off and on";
const ROWS = () => {
  const n = Number(process.env.OR19_ROWS ?? 20_000);
  return Number.isFinite(n) && n >= 1000 ? Math.floor(n) : 20_000;
};
// OR19_SET: which tables the publication and the big transaction cover (#445).
const SET = (): "both" | "heap" | "oriole" => {
  const v = process.env.OR19_SET ?? "both";
  return v === "heap" || v === "oriole" ? v : "both";
};
const sec = (ms: number) => Math.round(ms / 100) / 10;

async function count(s: Sess, t: string): Promise<number> {
  const r = await s.q(`select count(*)::int as n from public.${t}`);
  return r.ok ? Number(r.rows[0]?.n) : -1;
}

const mod: TestModule = {
  id: ID,
  title: TITLE,
  where: "local",
  requires: [],
  destructive: true,
  timeoutMs: 30 * 60_000,
  async run(_ctx: Ctx): Promise<TestResult[]> {
    const why = await skipReason();
    if (why) return [{ id: ID, title: TITLE, status: "skip", detail: why }];
    const pw = rndPw();
    const net = "lab155-or19-net";
    const pubNode = new Node({ name: "lab155-or19-pub", port: 55520, net, settings: { logical_decoding_work_mem: "64kB", max_replication_slots: "10" } }, pw);
    const subNode = new Node({ name: "lab155-or19-sub", port: 55521, net }, pw);
    const out: TestResult[] = [];
    const rows = ROWS();
    try {
      await withNodes({ net, nodes: [pubNode, subNode] }, async () => {
        const pub = await pubNode.session(180_000);
        const sub = await subNode.session(180_000);
        try {
          out.push({
            id: `${ID}a`,
            title: `${TITLE}: build`,
            status: "info",
            measurements: { ...(await imageInfo(pub)), table_set: SET(), subscriber_server_version: await sub.one("show server_version"), publisher_ext: await ensureOrioleExt(pub), subscriber_ext: await ensureOrioleExt(sub), logical_decoding_work_mem: await pub.one("show logical_decoding_work_mem"), rows },
          });
          for (const mode of ["off", "on"] as const) {
            const to = `or19_o_${mode}`;
            const th = `or19_h_${mode}`;
            await pub.c.query(`create table public.${to} (id int primary key, v text) using orioledb`);
            await pub.c.query(`create table public.${th} (id int primary key, v text) using heap`);
            await sub.c.query(`create table public.${to} (id int primary key, v text) using heap`);
            await sub.c.query(`create table public.${th} (id int primary key, v text) using heap`);
            const set = SET();
            const tabs = set === "heap" ? [th] : set === "oriole" ? [to] : [to, th];
            await pub.c.query(`create publication p19_${mode} for table ${tabs.map((t) => `public.${t}`).join(", ")}`);
            const conn = `host=${pubNode.o.name} port=5432 dbname=postgres user=supabase_admin password=${pw}`;
            const created = await sub.q(`create subscription s19_${mode} connection '${conn}' publication p19_${mode} with (streaming = ${mode})`);
            if (!created.ok) {
              out.push({ id: `${ID}b-${mode}`, title: `${TITLE}: streaming = ${mode}`, status: "fail", detail: `CREATE SUBSCRIPTION: ${created.err}` });
              continue;
            }
            const ready = await waitFor(async () => {
              const r = await sub.q("select count(*)::int as n, count(*) filter (where srsubstate = 'r')::int as r from pg_subscription_rel where srrelid::regclass::text = any($1)", [tabs]);
              return r.ok && Number(r.rows[0]?.n) === tabs.length && r.rows[0]?.r === tabs.length ? true : undefined;
            }, 30_000, 500);
            if (!ready.ok) {
              out.push({ id: `${ID}b-${mode}`, title: `${TITLE}: streaming = ${mode}`, status: "fail", detail: "tables not ready within 30 s" });
              continue;
            }

            // One transaction, held open, then committed.
            const big = await pubNode.session(180_000);
            let during: Record<string, number> = {};
            let committedAt = 0;
            try {
              await big.c.query("begin");
              for (const t of tabs) await big.c.query(`insert into public.${t} select g, repeat(md5(g::text), 6) from generate_series(1, ${rows}) g`);
              await new Promise((r) => setTimeout(r, 5000));
              during = Object.fromEntries(await Promise.all(tabs.map(async (t) => [`${t}_sub_rows`, await count(sub, t)])));
              committedAt = Date.now();
              await big.c.query("commit");
            } catch (e) {
              out.push({ id: `${ID}b-${mode}`, title: `${TITLE}: streaming = ${mode}`, status: "fail", detail: `publisher transaction failed: ${(e as Error).message.slice(0, 200)}` });
              continue;
            } finally {
              await big.end();
            }
            const done = await waitFor(async () => ((await Promise.all(tabs.map((t) => count(sub, t)))).every((n) => n === rows) ? true : undefined), 60_000, 500);
            const eq: Record<string, string> = {};
            for (const t of tabs) {
              const [a, b] = [await pub.q(digestSql(`public.${t}`)), await sub.q(digestSql(`public.${t}`))];
              eq[`${t}_md5_equal`] = String(a.ok && b.ok && a.rows[0]?.h === b.rows[0]?.h);
            }
            const slot = await pub.q(`select spill_txns, spill_count, spill_bytes, stream_txns, stream_count, stream_bytes from pg_stat_replication_slots where slot_name = 's19_${mode}'`);
            const errs = await sub.q(`select apply_error_count, sync_error_count from pg_stat_subscription_stats where subname = 's19_${mode}'`);
            const logs = [...(await pubNode.logMatches(/stream|error|fatal|terminat/i, 4)), ...(await subNode.logMatches(/stream|error|fatal|terminat/i, 4))];
            const after: Record<string, number> = Object.fromEntries(await Promise.all(tabs.map(async (t) => [`${t}_sub_rows`, await count(sub, t)])));
            out.push({
              id: `${ID}b-${mode}`,
              title: `${TITLE}: streaming = ${mode}`,
              status: done.ok ? "pass" : "fail",
              detail: done.ok
                ? `delivered ${sec(Date.now() - committedAt)} s after COMMIT; subscriber rows before COMMIT ${JSON.stringify(during)}`
                : `no delivery within 60 s of COMMIT (subscriber rows ${JSON.stringify(after)}; before COMMIT ${JSON.stringify(during)})`,
              measurements: {
                streaming: mode,
                rows_per_table: rows,
                ...Object.fromEntries(Object.entries(during).map(([k, v]) => [`before_commit_${k}`, v])),
                delivered: String(done.ok),
                seconds_to_deliver: sec(done.ms),
                ...Object.fromEntries(Object.entries(after).map(([k, v]) => [`final_${k}`, v])),
                ...eq,
                ...Object.fromEntries(Object.entries(slot.rows[0] ?? {}).map(([k, v]) => [`slot_${k}`, String(v)])),
                apply_error_count: String(errs.rows[0]?.apply_error_count ?? "?"),
                sync_error_count: String(errs.rows[0]?.sync_error_count ?? "?"),
              },
              evidence: logs.join("\n").slice(0, 2000),
            });
            const t0 = tabs[0];
            await pub.c.query(`insert into public.${t0} values (${rows + 1}, 'after'), (${rows + 2}, 'after')`);
            const small = await waitFor(async () => ((await count(sub, t0)) === (done.ok ? rows + 2 : (after[`${t0}_sub_rows`] ?? 0) + 2) ? true : undefined), 20_000, 500);
            out.push({
              id: `${ID}c-${mode}`,
              title: `${TITLE}: small INSERT afterwards, streaming = ${mode}`,
              status: small.ok ? "pass" : "fail",
              detail: small.ok ? `applied in ${sec(small.ms)} s` : "not applied within 20 s",
              measurements: { applied: String(small.ok), seconds: sec(small.ms) },
            });
          }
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
