/**
 * CD02 - what a changed collation does to indexes that were built under the
 * old one. Fixture and measurements are in lib/drift.ts: 6 prefix groups of
 * 1,500 keys per database (9,000 rows in t and in u), a btree on the default
 * collation (t_bt), a btree on an explicit collation (t_expl) and a unique
 * index (u_uq). The A image builds them; the B image starts on the same data
 * directory and everything is read without any maintenance first.
 *
 * Read per database provider (libc, icu):
 *
 *   - groups that changed side (observed by recomputing the order on B);
 *   - ORDER BY through the index against the sort of the same rows;
 *     "order violations via index" counts adjacent pairs out of order under
 *     B's comparison, so a swap of whole groups shows as the few boundaries;
 *   - point lookups missed: keys of t whose equality lookup through the index
 *     returns no row, against the same count by sequential scan (always 0 by
 *     construction: every key exists once);
 *   - bt_index_check(..., heapallindexed) and bt_index_parent_check(...) on
 *     t_bt, bt_index_check on t_expl;
 *   - the duplicate probe: every 5th key of t inserted again into u (1,800
 *     attempts), counting what the unique index admitted;
 *   - REINDEX of t_bt and t_expl, then the same reads; REINDEX of u_uq while
 *     duplicates are in it (a unique violation is expected), then deleting
 *     the duplicates and REINDEX again.
 *
 * Pass band, per database: if some group changed side, the index path must
 * show a wrong result (a missed lookup or an order violation) while the
 * sequential path shows none, and REINDEX must remove it; if no group changed
 * side, nothing may be wrong. A deviation is recorded as `fail`.
 *
 * Not measured here: GIN/GiST/hash indexes; collations other than the
 * database default and one explicit one; partitioning by text ranges;
 * foreign keys on text; any hosted project.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { arms, outcome, skipReason, tryq, one, type Arm } from "../lib/rig";
import { DB, PROVIDERS, dupProbe, flippedGroups, measure, versions, withDrift, type Provider } from "../lib/drift";

const ID = "CD02";

async function runArm(arm: Arm): Promise<TestResult> {
  const m: Record<string, string | number> = {};
  const dev: string[] = [];
  m.a_image = arm.a.label;
  m.b_image = arm.b.label;

  await withDrift(arm, async (d) => {
    for (const p of PROVIDERS) {
      const pre = `${p}_`;
      const a = d.a[p];
      m[`${pre}a_versions_recorded_actual`] = `${a.versions.recorded} / ${a.versions.actual}`;
      for (const [k, v] of Object.entries(a.baseline)) if (!k.includes("plan") && !k.includes("first3")) m[`${pre}${k}`] = v;
      await d.rig.withClient(DB[p], async (k) => {
        const v = await versions(k.c, p);
        m[`${pre}b_versions_recorded_actual`] = `${v.recorded} / ${v.actual}`;
        const flipped = await flippedGroups(k.c, p);
        m[`${pre}groups_that_changed_side`] = flipped.join(" ") || "(none)";
        const b = await measure(k.c, p, "b");
        for (const [key, val] of Object.entries(b)) m[`${pre}${key}`] = val;
        m[`${pre}b_plan_order_by`] = String(b.b_plan_order_by);
        const bad = (r: Record<string, string | number>, t: string) =>
          Number(r[`${t}_order_violations_via_index`]) > 0 || Number(r[`${t}_point_lookups_missed_via_index`]) > 0 || Number(r[`${t}_expl_index_order_violations`]) > 0;
        const seqBad = Number(b.b_order_violations_via_sort) + Number(b.b_point_lookups_missed_via_seqscan);
        const idxBad = bad(b, "b");
        if (flipped.length && !idxBad) dev.push(`${p}: ${flipped.length} group(s) changed side but the index path showed no wrong result`);
        if (!flipped.length && idxBad) dev.push(`${p}: no group changed side but the index path showed a wrong result`);
        if (seqBad !== 0) dev.push(`${p}: the sequential path was wrong (${seqBad})`);

        const dup = await dupProbe(k.c);
        for (const [key, val] of Object.entries(dup)) m[`${pre}${key}`] = val;
        if (!flipped.length && Number(dup.dup_admitted_by_unique_index) !== 0) dev.push(`${p}: duplicates admitted without a changed group`);
        m[`${pre}u_bt_index_check`] = outcome(await tryq(k.c, "select bt_index_check('u_uq'::regclass, true)"));

        // Repair path.
        m[`${pre}reindex_t_bt`] = outcome(await tryq(k.c, "reindex index t_bt"));
        m[`${pre}reindex_t_expl`] = outcome(await tryq(k.c, "reindex index t_expl"));
        const r = await measure(k.c, p, "r");
        for (const [key, val] of Object.entries(r)) if (!key.includes("plan") && !key.includes("first3")) m[`${pre}${key}`] = val;
        if (bad(r, "r")) dev.push(`${p}: still wrong after REINDEX`);
        m[`${pre}reindex_u_uq_with_duplicates`] = outcome(await tryq(k.c, "reindex index u_uq"));
        const del = await tryq(
          k.c,
          `delete from u where ctid in (select ctid from (select ctid, row_number() over (partition by k order by ctid) rn from u) s where rn > 1)`,
        );
        m[`${pre}delete_duplicates`] = del.ok ? "ok" : outcome(del);
        m[`${pre}reindex_u_uq_after_delete`] = outcome(await tryq(k.c, "reindex index u_uq"));
        m[`${pre}u_rows_after_repair`] = await one<number>(k.c, "select count(*)::int from u");
        m[`${pre}u_bt_index_check_after_repair`] = outcome(await tryq(k.c, "select bt_index_check('u_uq'::regclass, true)"));
        const u2 = await dupProbe(k.c);
        m[`${pre}dup_admitted_after_repair`] = u2.dup_admitted_by_unique_index ?? "";
      });
    }
  });

  return {
    id: `${ID}-${arm.id}`,
    title: `Index consequences after the library change (${arm.title})`,
    status: dev.length ? "fail" : "pass",
    detail: dev.length ? `deviations: ${dev.join("; ")}` : "index path wrong exactly where a group changed side; sequential path right; REINDEX repairs",
    measurements: m,
  };
}

const mod: TestModule = {
  id: ID,
  title: "Consequences of a collation change: ORDER BY, lookups, unique index, amcheck, REINDEX",
  where: "local",
  requires: [],
  destructive: true,
  async run(_ctx: Ctx): Promise<TestResult[]> {
    const why = await skipReason();
    if (why) return [{ id: ID, title: this.title, status: "skip", detail: why }];
    const out: TestResult[] = [];
    for (const arm of arms()) {
      try {
        out.push(await runArm(arm));
      } catch (e) {
        out.push({ id: `${ID}-${arm.id}`, title: this.title, status: "fail", detail: `threw: ${(e as Error).message}` });
      }
    }
    return out;
  },
};

export default mod;
export type { Provider };
