/**
 * LT02 - how many tables each operation survives in ONE transaction before
 * SQLSTATE 53200 "out of shared memory" (the max_locks_per_transaction hint),
 * at the default max_locks_per_transaction and at 256, with max_connections
 * at 90 (the hosted Small value in AGENTS.md, DC01) and 160 (Large).
 *
 * Per configuration (one server, started with the settings as `-c` options):
 *   LT02-cal  advisory locks one transaction can take before 53200 (the lock
 *             table's capacity in entries for one backend), against the two
 *             formulas (the docs one and the MaxBackends one)
 *   LT02a     CREATE TABLE ... (identity PK) in one transaction, counted inside
 *             one PL/pgSQL block with an exception handler (exact N), then
 *             confirmed as plain statements at N and N+1
 *   LT02b     DROP SCHEMA ... CASCADE over N tables, one statement
 *             (bracket by blocks of 50, then exact)
 *   LT02c1    ALTER TABLE ... OWNER TO for N tables in one transaction (exact)
 *   LT02c2    REASSIGN OWNED BY <roles owning N tables> TO <role>
 *   LT02d     pg_dump --schema-only of N tables, then psql --single-transaction
 *             (and pg_restore --single-transaction on the default config) into a
 *             fresh database; N bracketed to a block of 50
 *   LT02e     pg_dump --schema-only of N tables (ACCESS SHARE on each table)
 *   LT02s     locks per table by shape (plain vs rich: FK, 2 indexes, RLS
 *             policy, trigger) for DROP SCHEMA and ALTER OWNER
 *
 * Every probe rolls back, so one fixture serves a whole configuration. A
 * search that reaches LT_MAX_TABLES (default 14000) without a failure is
 * reported as "not reached", never as a failure point.
 *
 * Five further configurations (max_connections 100, 240, 380, 480 at the
 * default, and max_prepared_transactions 50) run the capacity calibration only.
 *
 * Knobs (env): LT_CONFIGS (comma list of config ids, a trailing * for a prefix; default all),
 * LT_OPS (default cal,a,b,c1,c2,d,e,s), LT_MAX_TABLES, LT_RESTORE_TOOLS
 * (default psql; "psql,pg_restore" adds pg_restore), LT_REPS (repeat each
 * configuration; default 1).
 *
 * Not settled: hosted projects (LT04), operations on objects other than
 * tables, the same operations from a pooler connection.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import {
  type Loop, BLOCK, Fixture, advisoryCapacity, createLoop, createPlain, dropSchemas, dumpTables,
  lockKinds, locksAfter, ownerLoop, ownerLoopPlain, readSizeSettings, reassignOwned, restoreTables,
} from "../lib/ops";
import { bisect, docsSlots, edgeNear, fmt, nominalSlots, searchMax, selected, trail, type SearchResult } from "../lib/locks";
import { type ImageKey, IMAGES, Server, one, skipReason } from "../lib/rig";

const ID = "LT02";

interface Cfg {
  id: string;
  image: ImageKey;
  mc: number;
  mlpt: number;
  note: string;
  /** Run only these operations here (default: whatever LT_OPS selects). */
  ops?: string[];
  /** Further settings passed to the server. */
  extra?: Record<string, string | number>;
}

export const CONFIGS: Cfg[] = [
  { id: "sb17-mc90-l64", image: "sb17", mc: 90, mlpt: 64, note: "Small max_connections, default max_locks_per_transaction" },
  { id: "sb17-mc90-l256", image: "sb17", mc: 90, mlpt: 256, note: "Small, max_locks_per_transaction x4" },
  { id: "sb17-mc160-l64", image: "sb17", mc: 160, mlpt: 64, note: "Large max_connections, default" },
  { id: "sb17-mc160-l256", image: "sb17", mc: 160, mlpt: 256, note: "Large, x4" },
  { id: "sb17b-mc90-l64", image: "sb17b", mc: 90, mlpt: 64, note: "supabase 17.11 image: separates the supabase image from the 17.11 minor", ops: ["cal", "a", "b", "c1", "c2", "s"] },
  { id: "sb15-mc90-l64", image: "sb15", mc: 90, mlpt: 64, note: "PG 15 image, Small, default" },
  { id: "stock17-mc90-l64", image: "stock17", mc: 90, mlpt: 64, note: "stock control, Small, default" },
  { id: "sb17-mc90-l10", image: "sb17", mc: 90, mlpt: 10, note: "lowest allowed max_locks_per_transaction: failure reachable for the tools" },
  // capacity only (advisory-lock calibration): the image's own max_connections and the other hosted sizes
  { id: "sb17-mc100-l64", image: "sb17", mc: 100, mlpt: 64, note: "the image's own max_connections", ops: ["cal"] },
  { id: "sb17-mc240-l64", image: "sb17", mc: 240, mlpt: 64, note: "XL max_connections", ops: ["cal"] },
  { id: "sb17-mc380-l64", image: "sb17", mc: 380, mlpt: 64, note: "2XL max_connections", ops: ["cal"] },
  { id: "sb17-mc480-l64", image: "sb17", mc: 480, mlpt: 64, note: "4XL max_connections", ops: ["cal"] },
  { id: "sb17-mc90-l64-pt50", image: "sb17", mc: 90, mlpt: 64, note: "max_prepared_transactions 50: the second term of the formula", ops: ["cal"], extra: { max_prepared_transactions: 50 } },
];

const want = selected;
const MAX_TABLES = Number(process.env.LT_MAX_TABLES ?? 14000);

const loopCells = (l: Loop) => ({ err_sqlstate: l.code ?? "-", err_message: l.msg ?? "-", err_hint: l.hint ?? "-" });

async function runConfig(cfg: Cfg, allOps: Set<string>, rep: number, log: (m: string) => void): Promise<TestResult[]> {
  const ops = cfg.ops ? new Set([...allOps].filter((o) => cfg.ops?.includes(o))) : allOps;
  const out: TestResult[] = [];
  const tag = `${cfg.id}${rep > 0 ? `-r${rep + 1}` : ""}`;
  const srv = new Server({ image: cfg.image, settings: { max_connections: cfg.mc, max_locks_per_transaction: cfg.mlpt, ...(cfg.extra ?? {}) } });
  try {
    await srv.start();
    const f = new Fixture(srv);
    await f.setup();
    const c = await srv.client("lt");
    const sz = await readSizeSettings(c);
    const version = await one(c, "select current_setting('server_version')");
    const shm = await one(c, "select current_setting('shared_memory_size')");
    const base: Record<string, string | number> = {
      image: IMAGES[cfg.image].label,
      server_version: version,
      max_connections: sz.max_connections,
      max_locks_per_transaction: sz.max_locks_per_transaction,
      max_prepared_transactions: sz.max_prepared_transactions,
      autovacuum_max_workers: sz.autovacuum_max_workers,
      max_worker_processes: sz.max_worker_processes,
      max_wal_senders: sz.max_wal_senders,
      shared_memory_size: shm,
      docs_formula_slots: docsSlots(sz.max_locks_per_transaction, sz),
      maxbackends_formula_slots: nominalSlots(sz.max_locks_per_transaction, sz),
    };
    const res = (suffix: string, title: string, detail: string, m: Record<string, string | number>, evidence?: string): void => {
      out.push({ id: `${ID}${suffix}-${tag}`, title: `${title} (${cfg.id})`, status: "info", detail, measurements: { ...base, ...m }, evidence });
    };
    const fail = (suffix: string, e: unknown): void => {
      out.push({ id: `${ID}${suffix}-${tag}`, title: `${ID}${suffix} (${cfg.id})`, status: "fail", detail: `threw: ${(e as Error).message}` });
    };

    // calibration: the lock table's capacity in entries, as advisory locks in one transaction
    const cal = await advisoryCapacity(c);
    base.advisory_capacity = cal.n;
    base.advisory_over_maxbackends_formula = Number((cal.n / Number(base.maxbackends_formula_slots)).toFixed(3));
    if (ops.has("cal"))
      res("-cal", "Lock-table capacity in one transaction (advisory locks)", `${fmt(cal.n)} entries before 53200`, loopCells(cal));

    // locks per table, measured on one and two blocks
    const lpt: Record<string, number> = {};
    if (ops.has("a") || ops.has("b") || ops.has("c1") || ops.has("c2") || ops.has("d") || ops.has("e")) {
      await f.ensure(2 * BLOCK);
      const d1 = await dropSchemas(c, f, BLOCK, true);
      const d2 = await dropSchemas(c, f, 2 * BLOCK, true);
      lpt.b = ((d2.locks ?? 0) - (d1.locks ?? 0)) / BLOCK;
      const r1 = await reassignOwned(c, f, BLOCK, true);
      const r2 = await reassignOwned(c, f, 2 * BLOCK, true);
      lpt.c2 = ((r2.locks ?? 0) - (r1.locks ?? 0)) / BLOCK;
      const o1 = await locksAfter(c, "select * from public.lt_owner_loop($1, $2)", [BLOCK, f.newOwner()]);
      const o2 = await locksAfter(c, "select * from public.lt_owner_loop($1, $2)", [2 * BLOCK, f.newOwner()]);
      lpt.c1 = (o2 - o1) / BLOCK;
      const a1 = await locksAfter(c, "select * from public.lt_create_loop($1)", [BLOCK]);
      const a2 = await locksAfter(c, "select * from public.lt_create_loop($1)", [2 * BLOCK]);
      lpt.a = (a2 - a1) / BLOCK;
      base.locks_per_table_create = lpt.a;
      base.locks_per_table_drop_schema = lpt.b;
      base.locks_per_table_alter_owner = lpt.c1;
      base.locks_per_table_reassign_owned = lpt.c2;
    }
    const predict = (per: number) => Math.max(BLOCK, Math.floor(cal.n / Math.max(per, 1)));

    if (ops.has("a")) {
      try {
        let lim = Math.min(MAX_TABLES * 2, Math.ceil(predict(lpt.a ?? 5) * 1.6));
        let r = await createLoop(c, lim);
        while (r.code === null && lim < MAX_TABLES * 2) {
          lim = Math.min(MAX_TABLES * 2, lim * 2);
          r = await createLoop(c, lim);
        }
        const capped = r.code === null;
        let edge = "not run (capped)";
        let headline = r.n;
        if (!capped) {
          const e = await edgeNear(async (n) => (await createPlain(c, n)).ok, r.n, 6);
          edge = e.maxOk === null ? `window of +-6 around ${r.n} did not bracket (${trail(e.probes)})` : `plain statements: ${fmt(e.maxOk)} ok, ${fmt(e.maxOk + 1)} fail`;
          if (e.maxOk !== null) headline = e.maxOk;
        }
        res(
          "a",
          "One transaction creates N tables (identity PK)",
          capped ? `no failure up to ${fmt(r.n)} tables (limit of this probe)` : `${fmt(headline)} tables created as plain statements, the next failed`,
          {
            max_tables_ok: headline,
            counted_in_plpgsql_block: r.n,
            reached: capped ? "no (probe limit)" : "yes",
            predicted_from_capacity: Math.floor(cal.n / Math.max(lpt.a ?? 1, 1)),
            plain_statement_edge: edge,
            lock_targets_after_100_tables: await lockKinds(c, "select * from public.lt_create_loop($1)", [100]),
            ...loopCells(r),
          },
        );
      } catch (e) {
        fail("a", e);
      }
    }

    const blockSearch = async (
      per: number,
      probe: (n: number) => Promise<{ ok: boolean; err?: string; hint?: string }>,
      refine: boolean,
    ): Promise<{ r: SearchResult; last: { err?: string; hint?: string } }> => {
      const last: { err?: string; hint?: string } = {};
      const ok = async (n: number) => {
        const a = await probe(n);
        if (!a.ok) {
          last.err = a.err;
          last.hint = a.hint;
        }
        return a.ok;
      };
      let r = await searchMax({ predict: predict(per), step: BLOCK, cap: MAX_TABLES, ok });
      if (refine && r.minFail !== null) {
        const fine = await bisect(r.maxOk, r.minFail, 1, ok, [...r.probes]);
        r = { ...fine, capped: false };
      }
      return { r, last };
    };
    const edgeCells = (r: SearchResult, last: { err?: string; hint?: string }, per?: number) => ({
      max_tables_ok: r.maxOk,
      min_tables_fail: r.minFail ?? "none up to cap",
      reached: r.capped ? `no (cap ${fmt(MAX_TABLES)})` : "yes",
      predicted_from_capacity: per ? Math.floor(cal.n / per) : "-",
      probes: trail(r.probes),
      err_message: last.err ?? "-",
      err_hint: last.hint ?? "-",
    });

    if (ops.has("b")) {
      try {
        const { r, last } = await blockSearch(lpt.b ?? 8, (n) => dropSchemas(c, f, n), true);
        res("b", "DROP SCHEMA ... CASCADE over N tables", r.capped ? `no failure up to ${fmt(MAX_TABLES)} tables` : `${fmt(r.maxOk)} ok, ${fmt(r.minFail ?? 0)} failed`, edgeCells(r, last, lpt.b));
      } catch (e) {
        fail("b", e);
      }
    }

    if (ops.has("c1")) {
      try {
        let lim = Math.min(MAX_TABLES, Math.ceil(predict(lpt.c1 ?? 5) * 1.5));
        await f.ensure(lim);
        let r = await ownerLoop(c, f, lim);
        while (r.code === null && lim < MAX_TABLES) {
          lim = Math.min(MAX_TABLES, lim * 2);
          await f.ensure(lim);
          r = await ownerLoop(c, f, lim);
        }
        const capped = r.code === null;
        let edge = "not run (capped)";
        let headline = r.n;
        if (!capped) {
          const e = await edgeNear(async (n) => (await ownerLoopPlain(c, f, n)).ok, r.n, 6);
          edge = e.maxOk === null ? `window of +-6 around ${r.n} did not bracket (${trail(e.probes)})` : `plain statements: ${fmt(e.maxOk)} ok, ${fmt(e.maxOk + 1)} fail`;
          if (e.maxOk !== null) headline = e.maxOk;
        }
        res(
          "c1",
          "ALTER TABLE ... OWNER TO for N tables in one transaction",
          capped ? `no failure up to ${fmt(r.n)} tables (fixture size)` : `${fmt(headline)} tables changed as plain statements, the next failed`,
          { max_tables_ok: headline, counted_in_plpgsql_block: r.n, reached: capped ? "no (fixture size)" : "yes", predicted_from_capacity: Math.floor(cal.n / Math.max(lpt.c1 ?? 1, 1)), plain_statement_edge: edge, ...loopCells(r) },
        );
      } catch (e) {
        fail("c1", e);
      }
    }

    if (ops.has("c2")) {
      try {
        const { r, last } = await blockSearch(lpt.c2 ?? 5, (n) => reassignOwned(c, f, n), true);
        res("c2", "REASSIGN OWNED over the roles owning N tables", r.capped ? `no failure up to ${fmt(MAX_TABLES)} tables` : `${fmt(r.maxOk)} ok, ${fmt(r.minFail ?? 0)} failed`, edgeCells(r, last, lpt.c2));
      } catch (e) {
        fail("c2", e);
      }
    }

    if (ops.has("d")) {
      const tools = (process.env.LT_RESTORE_TOOLS ?? "psql").split(",").map((s) => s.trim()) as ("psql" | "pg_restore")[];
      for (const tool of tools) {
        try {
          const last: { out?: string } = {};
          const ok = async (n: number) => {
            const t = await restoreTables(f, n, tool);
            if (!t.ok) last.out = t.out;
            else if (t.restored !== n) throw new Error(`restore reported success but restored ${t.restored} of ${n} tables`);
            return t.ok;
          };
          const r = await searchMax({ predict: Math.floor(predict(lpt.a ?? 7) * 0.8), step: BLOCK, cap: MAX_TABLES, ok });
          res(
            `d-${tool === "psql" ? "psql" : "pgrestore"}`,
            `pg_dump --schema-only then ${tool} --single-transaction`,
            r.capped ? `no failure up to ${fmt(MAX_TABLES)} tables` : `${fmt(r.maxOk)} ok, ${fmt(r.minFail ?? 0)} failed`,
            { max_tables_ok: r.maxOk, min_tables_fail: r.minFail ?? "none up to cap", reached: r.capped ? `no (cap ${fmt(MAX_TABLES)})` : "yes", probes: trail(r.probes), resolution_tables: BLOCK },
            last.out,
          );
        } catch (e) {
          fail(`d-${tool}`, e);
        }
      }
    }

    if (ops.has("e")) {
      try {
        const last: { out?: string } = {};
        const ok = async (n: number) => {
          const t = await dumpTables(f, n);
          if (!t.ok) {
            if (!t.lockTable) throw new Error(`pg_dump failed for another reason: ${t.out}`);
            last.out = t.out;
          }
          return t.ok;
        };
        const r = await searchMax({ predict: cal.n, step: BLOCK, cap: MAX_TABLES, ok });
        res(
          "e",
          "pg_dump of N tables (one transaction, ACCESS SHARE on each)",
          r.capped ? `no failure up to ${fmt(MAX_TABLES)} tables` : `${fmt(r.maxOk)} ok, ${fmt(r.minFail ?? 0)} failed`,
          { max_tables_ok: r.maxOk, min_tables_fail: r.minFail ?? "none up to cap", reached: r.capped ? `no (cap ${fmt(MAX_TABLES)})` : "yes", predicted_from_capacity: cal.n, probes: trail(r.probes), resolution_tables: BLOCK },
          last.out,
        );
      } catch (e) {
        fail("e", e);
      }
    }

    if (ops.has("s") && rep === 0) {
      try {
        const rf = new Fixture(srv, { db: "lt_rich", shape: "rich", rolePrefix: "lr_o_" });
        await rf.setup();
        await rf.ensure(2 * BLOCK);
        const rc = await srv.client("lt_rich");
        const d1 = await dropSchemas(rc, rf, BLOCK, true);
        const d2 = await dropSchemas(rc, rf, 2 * BLOCK, true);
        const o1 = await locksAfter(rc, "select * from public.lt_owner_loop($1, $2)", [BLOCK, rf.newOwner()]);
        const o2 = await locksAfter(rc, "select * from public.lt_owner_loop($1, $2)", [2 * BLOCK, rf.newOwner()]);
        await rc.end();
        const dropRich = ((d2.locks ?? 0) - (d1.locks ?? 0)) / BLOCK;
        const ownRich = (o2 - o1) / BLOCK;
        res("s", "Locks per table by shape", `DROP SCHEMA ${lpt.b} (plain) vs ${dropRich} (rich) entries per table`, {
          shape_plain: "identity PK: table, PK index, sequence, TOAST table",
          shape_rich: "plain + FK to a parent, UNIQUE, second index, CHECK, RLS policy, row trigger",
          locks_per_table_drop_plain: lpt.b ?? 0,
          locks_per_table_drop_rich: dropRich,
          locks_per_table_owner_plain: lpt.c1 ?? 0,
          locks_per_table_owner_rich: ownRich,
          tables_at_capacity_drop_plain: Math.floor(cal.n / Math.max(lpt.b ?? 1, 1)),
          tables_at_capacity_drop_rich: Math.floor(cal.n / Math.max(dropRich, 1)),
        });
      } catch (e) {
        fail("s", e);
      }
    }
    await c.end();
  } finally {
    await srv.destroy();
  }
  log(`${tag}: ${out.length} results`);
  return out;
}

const mod: TestModule = {
  id: ID,
  title: "Failure points vs table count: create, DROP SCHEMA, ownership, dump, restore",
  where: "local",
  requires: [],
  destructive: true,
  async run(ctx: Ctx): Promise<TestResult[]> {
    const why = await skipReason();
    if (why) return [{ id: ID, title: this.title, status: "skip", detail: why }];
    const ops = new Set((process.env.LT_OPS ?? "cal,a,b,c1,c2,d,e,s").split(",").map((s) => s.trim()));
    const reps = Number(process.env.LT_REPS ?? "1");
    const out: TestResult[] = [];
    for (const cfg of CONFIGS.filter((c) => want(process.env.LT_CONFIGS, c.id))) {
      for (let rep = 0; rep < reps; rep++) {
        try {
          out.push(...(await runConfig(cfg, ops, rep, ctx.log)));
        } catch (e) {
          out.push({ id: `${ID}-${cfg.id}`, title: `${this.title} (${cfg.id})`, status: "fail", detail: `threw: ${(e as Error).message}` });
        }
      }
    }
    return out;
  },
};

export default mod;
