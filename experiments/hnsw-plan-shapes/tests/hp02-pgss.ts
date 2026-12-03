/**
 * HP02 - what pg_stat_statements, pg_stat_activity and the server log record
 * when the query embedding is a bound parameter and when it is inlined as a
 * literal, and what eviction at a small pg_stat_statements.max does.
 *
 * Image: pgvector/pgvector:0.8.7-pg17 (PostgreSQL 17.12, pgvector 0.8.7), with
 * shared_preload_libraries=pg_stat_statements, pg_stat_statements.max=100,
 * track_planning=on and every other pg_stat_statements setting at its default
 * (track=top, track_utility=on). Table `items` holds the first 20,000 rows of
 * the HP01 dataset with an HNSW index; the table is only there so the
 * statements run, nothing in HP02 depends on its size.
 *
 *   HP02a-<form>  one result per statement form: 20 distinct query vectors x
 *                 10 repeats = 200 executions after pg_stat_statements_reset()
 *                 (round-robin over forms, 3 rounds; cells are the median and
 *                 min-max over the rounds). Cells: entries (rows in the view
 *                 for the form's statements), calls, query text length, whether
 *                 the embedding's digits are visible in the stored query text,
 *                 mean planning and execution time from the view, client wall
 *                 time per call.
 *   HP02b         pg_stat_activity.query for a statement blocked behind a
 *                 table lock, literal against parameter, at the default
 *                 track_activity_query_size; and the server-log line each form
 *                 produces under log_min_duration_statement = 0.
 *   HP02c         eviction: pg_stat_statements.max = 100; one statement run
 *                 1,260 times, one run 3 times, one run once, then 400
 *                 distinct statements each run once; the view after each step,
 *                 pg_stat_statements_info.dealloc, and which of the three
 *                 survive. Also: 100 statements differing only in a column
 *                 alias.
 *   HP02d         the ARRAY[...] literal form gave several entries with one
 *                 stored text in HP02a; three cases over the same 20 vectors
 *                 test whether integer-formatted elements (`0`) cause it.
 *
 * Forms (embedding = the 384-number vector):
 *   param_unnamed   `$1` through the extended protocol, unnamed statement
 *   param_named     `$1`, a named prepared statement (node-postgres `name`)
 *   lit_string      `'[...]'` string literal, simple protocol
 *   lit_cast        `'[...]'::vector`
 *   lit_array       `(ARRAY[n, n, ...]::real[])::vector`
 *   lit_cte         literal in a WITH x AS MATERIALIZED (...) distance column
 *   prepare_exec    PREPARE once, EXECUTE p('[...]') per call
 *   explain_lit     EXPLAIN (ANALYZE) with the literal inline
 *   cursor_lit      DECLARE c CURSOR FOR ... with the literal, then CLOSE
 *
 * Pass/fail: none; every result is "info".
 *
 * Not settled by this module: pg_stat_statements.max on a hosted project
 * (whether it can be changed there was not checked), PostgreSQL 18
 * constant-list squashing (this runs PostgreSQL
 * 17.12), a driver that sends the literal differently from node-postgres, and
 * what the Supabase image does (HP02 runs on the pgvector image only).
 */
import type { Client } from "pg";
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { loadTable, makeQueries, type Query } from "../lib/data";
import { median, round, spread } from "../lib/plan";
import { primary, one, skipReason, tryq, withRig, type Rig } from "../lib/rig";

const ID = "HP02";
const NQ = 20;
const REPEATS = 10;
const ROUNDS = 3;

interface Form {
  key: string;
  /** Statements for one execution; the module runs them in order on one connection. */
  run: (c: Client, q: Query) => Promise<void>;
  setup?: (c: Client) => Promise<void>;
  teardown?: (c: Client) => Promise<void>;
}

const BASE = "select id from items order by embedding <=> ";
const body = (q: Query) => q.lit.slice(1, -1);

const FORMS: Form[] = [
  {
    key: "param_unnamed",
    run: async (c, q) => void (await c.query(`${BASE}$1 limit 10`, [q.lit])),
  },
  {
    key: "param_named",
    run: async (c, q) => void (await c.query({ name: "hp02_named", text: `${BASE}$1 limit 10`, values: [q.lit] })),
  },
  { key: "lit_string", run: async (c, q) => void (await c.query(`${BASE}'${q.lit}' limit 10`)) },
  { key: "lit_cast", run: async (c, q) => void (await c.query(`${BASE}'${q.lit}'::vector limit 10`)) },
  {
    key: "lit_array",
    run: async (c, q) => void (await c.query(`${BASE}(ARRAY[${body(q)}]::real[])::vector limit 10`)),
  },
  {
    key: "lit_cte",
    run: async (c, q) =>
      void (await c.query(
        `with x as materialized (select id, embedding <=> '${q.lit}' as d from items) select id from x order by d limit 10`,
      )),
  },
  {
    key: "prepare_exec",
    setup: async (c) => void (await c.query(`prepare hp02p as ${BASE}$1 limit 10`)),
    run: async (c, q) => void (await c.query(`execute hp02p('${q.lit}')`)),
    // Not `deallocate all`: that would also drop param_named's driver-side prepared statement.
    teardown: async (c) => void (await c.query("deallocate hp02p")),
  },
  { key: "explain_lit", run: async (c, q) => void (await c.query(`explain (analyze, timing off) ${BASE}'${q.lit}' limit 10`)) },
  {
    key: "cursor_lit",
    run: async (c, q) => {
      await c.query("begin");
      await c.query(`declare hp02c cursor for ${BASE}'${q.lit}' limit 10`);
      await c.query("close hp02c");
      await c.query("commit");
    },
  },
];

/** Entries of the view that belong to the measured form, i.e. not the module's own probes or housekeeping. */
const NOISE = /pg_stat_statements|^(begin|commit|rollback|deallocate|set|reset|show)\b|pg_stat_activity|pg_stat_file/i;

async function entries(c: Client) {
  const r = await c.query(
    `select query, calls, rows, plans, mean_plan_time, mean_exec_time from pg_stat_statements order by calls desc`,
  );
  return (r.rows as { query: string; calls: string; rows: string; plans: string; mean_plan_time: number; mean_exec_time: number }[]).filter(
    (e) => !NOISE.test(e.query),
  );
}

interface FormRound {
  entries: number;
  calls: number;
  qlenMax: number;
  qlenMin: number;
  distinctTexts: number;
  digitsVisible: boolean;
  head: string;
  meanPlan: number;
  meanExec: number;
  wallMs: number;
  textFileBytes: number;
}

async function oneRound(c: Client, f: Form, qs: Query[]): Promise<FormRound> {
  await c.query("select pg_stat_statements_reset()");
  if (f.setup) await f.setup(c);
  const t0 = performance.now();
  for (let i = 0; i < REPEATS; i++) for (const q of qs) await f.run(c, q);
  const wall = performance.now() - t0;
  if (f.teardown) await f.teardown(c);
  const es = await entries(c);
  const calls = es.reduce((s, e) => s + Number(e.calls), 0);
  const wPlan = es.reduce((s, e) => s + e.mean_plan_time * Number(e.plans), 0);
  const nPlan = es.reduce((s, e) => s + Number(e.plans), 0);
  const wExec = es.reduce((s, e) => s + e.mean_exec_time * Number(e.calls), 0);
  const file = await tryq(c, "select (pg_stat_file('pg_stat_tmp/pgss_query_texts.stat')).size as size");
  return {
    entries: es.length,
    calls,
    qlenMax: Math.max(0, ...es.map((e) => e.query.length)),
    qlenMin: es.length ? Math.min(...es.map((e) => e.query.length)) : 0,
    distinctTexts: new Set(es.map((e) => e.query)).size,
    digitsVisible: es.some((e) => /-?0\.\d{3,}/.test(e.query)),
    head: es[0]?.query.slice(0, 110) ?? "",
    meanPlan: nPlan ? wPlan / nPlan : NaN,
    meanExec: calls ? wExec / calls : NaN,
    wallMs: wall / (REPEATS * qs.length),
    textFileBytes: file.ok ? Number(file.rows[0]?.size) : -1,
  };
}

async function partA(r: Rig, qs: Query[]): Promise<TestResult[]> {
  const c = await r.client();
  const acc = new Map<string, FormRound[]>();
  for (let round_ = 0; round_ < ROUNDS; round_++) {
    const order = FORMS.map((_, i) => FORMS[(i + round_) % FORMS.length]!);
    for (const f of order) {
      const fr = await oneRound(c, f, qs);
      acc.set(f.key, [...(acc.get(f.key) ?? []), fr]);
    }
  }
  await c.end();
  return FORMS.map((f) => {
    const rs = acc.get(f.key)!;
    const first = rs[0]!;
    const m = (g: (x: FormRound) => number, d = 3) => spread(rs.map(g), d);
    const same = (g: (x: FormRound) => string | number | boolean) => new Set(rs.map(g)).size === 1;
    return {
      id: `${ID}a-${f.key}`,
      title: `pg_stat_statements, form ${f.key} (${primary().tag})`,
      status: "info" as const,
      detail: `${first.entries} entries for ${first.calls} calls; query text ${first.qlenMin}-${first.qlenMax} chars; embedding digits visible: ${first.digitsVisible}`,
      measurements: {
        executions_per_round: REPEATS * NQ,
        entries: first.entries,
        entries_stable_over_rounds: same((x) => x.entries) ? "yes" : "no",
        calls_total: first.calls,
        query_text_chars_max: first.qlenMax,
        query_text_chars_min: first.qlenMin,
        distinct_stored_texts: first.distinctTexts,
        embedding_digits_in_stored_query: first.digitsVisible ? "yes" : "no",
        pgss_text_file_bytes_after_round: first.textFileBytes,
        mean_plan_ms: m((x) => x.meanPlan),
        mean_exec_ms: m((x) => x.meanExec),
        wall_ms_per_call: m((x) => x.wallMs),
        stored_query_head: first.head,
      },
    };
  });
}

/** pg_stat_activity.query of a statement blocked behind a lock, and the log line each form writes. */
async function partB(r: Rig, qs: Query[]): Promise<TestResult[]> {
  const q = qs[0]!;
  const out: Record<string, string | number> = {};
  out.track_activity_query_size = await (async () => {
    const c = await r.client();
    const v = await one<string>(c, "show track_activity_query_size");
    await c.end();
    return v;
  })();
  const locker = await r.client();
  await locker.query("begin");
  await locker.query("lock table items in access exclusive mode");
  const forms: { key: string; text: string; values: unknown[] }[] = [
    { key: "param", text: `${BASE}$1 limit 10`, values: [q.lit] },
    { key: "lit_string", text: `${BASE}'${q.lit}' limit 10`, values: [] },
  ];
  const logMarker = `hp02b_${Date.now()}`;
  for (const f of forms) {
    const blocked = await r.client();
    await blocked.query("set log_min_duration_statement = 0");
    await blocked.query(`set application_name = '${logMarker}_${f.key}'`);
    const pid = Number(await one(blocked, "select pg_backend_pid()"));
    const pending = blocked.query(f.text, f.values).catch(() => undefined);
    const watcher = await r.client();
    let len = -1;
    let q1 = "";
    for (let i = 0; i < 40; i++) {
      const row = await watcher.query("select query, wait_event_type from pg_stat_activity where pid = $1", [pid]);
      if (row.rows[0]?.wait_event_type === "Lock") {
        q1 = String(row.rows[0].query);
        len = q1.length;
        break;
      }
      await new Promise((res) => setTimeout(res, 100));
    }
    out[`activity_query_chars_${f.key}`] = len;
    out[`statement_chars_sent_${f.key}`] = f.values.length ? f.text.length : f.text.length;
    out[`bound_value_chars_${f.key}`] = f.values.length ? String(f.values[0]).length : 0;
    await watcher.end();
    await locker.query("commit"); // releases the lock for this form
    await pending;
    await blocked.end();
    await locker.query("begin");
    await locker.query("lock table items in access exclusive mode");
  }
  await locker.query("commit");
  await locker.end();
  // Server log: line lengths for each form's duration line.
  const logs = (await r.logs()).split("\n");
  for (const f of forms) {
    const lines = logs.filter((l) => l.includes(`${logMarker}_${f.key}`) || false);
    out[`log_lines_mentioning_form_${f.key}`] = lines.length;
  }
  // The log prefix of the pgvector image's default log_line_prefix has no application name,
  // so match on the statement shape instead.
  const dur = logs.filter((l) => /duration: [\d.]+ ms\s+(statement|execute)/.test(l) && /embedding <=>/.test(l));
  const dur2 = logs.filter((l) => /DETAIL:\s+parameters: \$1 = '\[/i.test(l));
  out.log_duration_lines_with_embedding_statement = dur.length;
  out.log_max_line_chars_with_embedding_statement = Math.max(0, ...dur.map((l) => l.length));
  out.log_parameter_detail_lines = dur2.length;
  out.log_max_parameter_detail_line_chars = Math.max(0, ...dur2.map((l) => l.length));
  out.log_parameter_max_length = await (async () => {
    const c = await r.client();
    const v = await one<string>(c, "show log_parameter_max_length");
    await c.end();
    return v;
  })();
  return [
    {
      id: `${ID}b`,
      title: `Embedding in pg_stat_activity and the server log (${primary().tag})`,
      status: "info",
      detail: `blocked statement shown as ${out.activity_query_chars_param} chars (parameter) and ${out.activity_query_chars_lit_string} chars (literal)`,
      measurements: out,
    },
  ];
}

interface Step {
  distinct: number;
  rows: number;
  dealloc: number;
  hot: string;
  warm: string;
  cold: string;
  churned: number;
}

/** pg_stat_statements.max = 100: a hot, a warm and a cold statement, then 400 distinct ones. */
async function partC(r: Rig, qs: Query[]): Promise<TestResult[]> {
  const c = await r.client();
  const probe = await r.client();
  await c.query("select pg_stat_statements_reset()");
  const max = await one<string>(probe, "show pg_stat_statements.max");
  // Column aliases are not part of the statement identity, so 100 alias variants are one entry.
  for (let i = 1; i <= 100; i++) await c.query(`select id as alias${i} from items order by embedding <=> $1 limit 10`, [qs[0]!.lit]);
  const aliasEntries = Number(
    (await probe.query("select count(*) n from pg_stat_statements where query like 'select id as alias%'")).rows[0].n,
  );
  await c.query("select pg_stat_statements_reset()");
  // hot: 1,260 calls; warm: 3 calls; cold: 1 call. Distinct column lists keep the three apart.
  for (let i = 0; i < 1260; i++) await c.query(`select id, tenant${BASE.slice("select id".length)}$1 limit 10`, [qs[i % qs.length]!.lit]);
  for (let i = 0; i < 3; i++) await c.query(`select id, tenant_c${BASE.slice("select id".length)}$1 limit 10`, [qs[0]!.lit]);
  await c.query("select 1 as hp02_cold");
  const state = async (distinct: number): Promise<Step> => {
    const v = await probe.query(
      `select query, calls from pg_stat_statements
        where query like 'select id, tenant from items order by embedding%'
           or query like 'select id, tenant_c from items order by embedding%'
           or query like '%hp02_cold%'
           or query like 'select id from items where tenant in (%'`,
    );
    const rows = Number((await probe.query("select count(*) n from pg_stat_statements")).rows[0].n);
    const dealloc = Number((await probe.query("select dealloc from pg_stat_statements_info")).rows[0].dealloc);
    const find = (re: RegExp) => {
      const hit = (v.rows as { query: string; calls: string }[]).find((x) => re.test(x.query));
      return hit ? `present calls=${hit.calls}` : "evicted";
    };
    const churned = (v.rows as { query: string }[]).filter((x) => /where tenant in \(/.test(x.query)).length;
    return {
      distinct,
      rows,
      dealloc,
      hot: find(/^select id, tenant from items/),
      warm: find(/^select id, tenant_c from items/),
      cold: find(/hp02_cold/),
      churned,
    };
  };
  const steps: Step[] = [await state(0)];
  // 400 distinct statements: IN lists of 1..400 constants (PostgreSQL 17 keeps one entry per list length).
  for (let i = 1; i <= 400; i++) {
    const list = Array.from({ length: i }, (_, k) => k).join(",");
    await c.query(`select id from items where tenant in (${list}) order by embedding <=> $1 limit 10`, [qs[i % qs.length]!.lit]);
    if ([50, 100, 150, 200, 300, 400].includes(i)) steps.push(await state(i));
  }
  const info = await probe.query("select dealloc, stats_reset is not null as has_reset from pg_stat_statements_info");
  const final = steps[steps.length - 1]!;
  await c.end();
  await probe.end();
  const measurements: Record<string, string | number> = {
    pg_stat_statements_max: max,
    hot_executions: 1260,
    warm_executions: 3,
    cold_executions: 1,
    distinct_statements_run_once: "400 (IN lists of 1 to 400 constants)",
    alias_variants_run_100_entries: aliasEntries,
    dealloc_final: Number(info.rows[0].dealloc),
    view_rows_final: final.rows,
    hot_final: final.hot,
    warm_final: final.warm,
    cold_final: final.cold,
    churned_statements_present_final: final.churned,
  };
  for (const s of steps) {
    measurements[`after_${s.distinct}_distinct`] = `view rows ${s.rows}; dealloc ${s.dealloc}; hot ${s.hot}; warm ${s.warm}; cold ${s.cold}; churned present ${s.churned}`;
  }
  return [
    {
      id: `${ID}c`,
      title: `pg_stat_statements eviction at max = ${max} (${primary().tag})`,
      status: "info",
      detail: `dealloc ${final.dealloc}; hot ${final.hot}; warm ${final.warm}; cold ${final.cold}`,
      measurements,
    },
  ];
}

/**
 * HP02d: why does the ARRAY[...] literal form produce several entries with one stored text?
 * Reading under test: a constant written without a decimal point (an integer 0) is a different
 * node from a numeric constant, so vectors with integers at different positions get different
 * query ids. Three cases over the same 20 vectors, one execution each.
 */
async function partD(r: Rig, qs: Query[]): Promise<TestResult[]> {
  const c = await r.client();
  const probe = await r.client();
  const toNums = (q: Query) => body(q).split(",");
  const intPositions = (nums: string[]) => nums.map((s, i) => (/^-?\d+$/.test(s) ? i : -1)).filter((i) => i >= 0).join(".");
  const cases: { key: string; make: (q: Query, i: number) => string[] }[] = [
    { key: "shortest_repr", make: (q) => toNums(q) },
    { key: "all_decimal_point", make: (q) => toNums(q).map((s) => (/^-?\d+$/.test(s) ? `${s}.0` : s)) },
    { key: "one_integer_at_position_i", make: (q, i) => toNums(q).map((s, k) => (k === i ? "0" : /^-?\d+$/.test(s) ? `${s}.0` : s)) },
  ];
  const m: Record<string, string | number> = { vectors: qs.length };
  for (const k of cases) {
    await probe.query("select pg_stat_statements_reset()");
    const patterns = new Set<string>();
    for (const [i, q] of qs.entries()) {
      const nums = k.make(q, i);
      patterns.add(intPositions(nums));
      await c.query(`${BASE}(ARRAY[${nums.join(",")}]::real[])::vector limit 10`);
    }
    const es = (await entries(probe)).filter((e) => /ARRAY\[/.test(e.query));
    m[`${k.key}_entries`] = es.length;
    m[`${k.key}_distinct_stored_texts`] = new Set(es.map((e) => e.query)).size;
    m[`${k.key}_distinct_integer_position_patterns_in_the_20_vectors`] = patterns.size;
  }
  await c.end();
  await probe.end();
  return [
    {
      id: `${ID}d`,
      title: `ARRAY[...] literal: entries against integer-formatted elements (${primary().tag})`,
      status: "info",
      detail: `entries: shortest repr ${m.shortest_repr_entries}, all with a decimal point ${m.all_decimal_point_entries}, one integer at position i ${m.one_integer_at_position_i_entries}`,
      measurements: m,
    },
  ];
}

const mod: TestModule = {
  id: ID,
  title: "pg_stat_statements, pg_stat_activity and the log: literal embedding against bound parameter; eviction",
  where: "local",
  requires: [],
  async run(_ctx: Ctx): Promise<TestResult[]> {
    const why = await skipReason();
    if (why) return [{ id: ID, title: this.title, status: "skip", detail: why }];
    const img = primary();
    try {
      return await withRig(
        img,
        {
          role: "hp02",
          port: 55473,
          settings: {
            shared_preload_libraries: "pg_stat_statements",
            "pg_stat_statements.max": "100",
            "pg_stat_statements.track_planning": "on",
            maintenance_work_mem: "256MB",
          },
        },
        async (r) => {
          const c = await r.client();
          await c.query("create extension if not exists vector with schema public");
          await c.query("create extension if not exists pg_stat_statements");
          await loadTable(c, "items", 20_000);
          await c.query("create index items_hnsw on items using hnsw (embedding vector_cosine_ops)");
          await c.end();
          const qs = makeQueries(NQ);
          const a = await partA(r, qs);
          const b = await partB(r, qs);
          const cc = await partC(r, qs);
          const d = await partD(r, qs);
          return [...a, ...b, ...cc, ...d];
        },
      );
    } catch (e) {
      return [{ id: ID, title: this.title, status: "fail", detail: `threw: ${(e as Error).message}` }];
    }
  },
};

export default mod;
export { median, round };
