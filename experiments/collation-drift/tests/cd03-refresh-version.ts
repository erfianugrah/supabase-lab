/**
 * CD03 - what ALTER DATABASE ... REFRESH COLLATION VERSION does. Starting
 * point is the CD02 state: B image on the A image's data directory, indexes
 * built under the old library, versions recorded by the old one. Per database
 * provider the module:
 *
 *   1. reads the consequences (lib/drift.ts measure()) and the relation
 *      file nodes of t_bt, t_expl, u_uq;
 *   2. runs `ALTER DATABASE <db> REFRESH COLLATION VERSION` while connected to
 *      that database, and records the outcome, the notices it raised,
 *      pg_database.datcollversion afterwards, the warning a NEW connection gets,
 *      the same file nodes (a rewrite would change them), and re-reads the
 *      consequences and the duplicate probe;
 *   3. for the explicit collation: the warning raised on first use of it in a
 *      new session, `ALTER COLLATION "<name>" REFRESH VERSION`, the recorded
 *      pg_collation.collversion afterwards, the warning in another new session,
 *      and the consequences again;
 *   4. REINDEX of t_bt and t_expl (file nodes change) and the consequences
 *      again, and REINDEX of the unique index that now holds duplicates.
 *
 * The claim under test is "REFRESH COLLATION VERSION, no reindex needed". The
 * pass band is what the PostgreSQL documentation says the command does: it
 * records the new version and nothing else, so (a) the recorded version equals
 * the computed one afterwards, (b) the mismatch warning is gone, (c) no file
 * node changed, and (d) whatever was wrong in step 1 is exactly as wrong after
 * step 2 and step 3. A deviation from (a) to (d) is recorded as `fail`.
 * Databases where no group changed side (step 1 shows nothing wrong) still run
 * (a) to (c) and record that there was nothing to be wrong.
 *
 * Not measured here: what the hosted platform runs after an image bump;
 * logical-replication subscribers; concurrent sessions during the refresh.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { arms, outcome, skipReason, tryq, type Arm } from "../lib/rig";
import { DB, EXPL, PROVIDERS, dupProbe, flippedGroups, measure, versions, withDrift, type Provider } from "../lib/drift";

const ID = "CD03";

const nodes = async (c: import("pg").Client) =>
  ((await c.query("select string_agg(relname || '=' || relfilenode, ' ' order by relname) s from pg_class where relname in ('t_bt','t_expl','u_uq')")).rows[0] as { s: string }).s;

const wrongness = (m: Record<string, string | number>, t: string) =>
  `viol ${m[`${t}_order_violations_via_index`]}, expl viol ${m[`${t}_expl_index_order_violations`]}, missed ${m[`${t}_point_lookups_missed_via_index`]}, amcheck ${String(m[`${t}_bt_index_check_t_bt`]).slice(0, 12)}`;

async function runArm(arm: Arm): Promise<TestResult> {
  const m: Record<string, string | number> = {};
  const dev: string[] = [];
  m.a_image = arm.a.label;
  m.b_image = arm.b.label;

  await withDrift(arm, async (d) => {
    for (const p of PROVIDERS) {
      const pre = `${p}_`;
      const db = DB[p];
      const expl = EXPL[p];
      let before: Record<string, string | number> = {};
      let nodes0 = "";
      await d.rig.withClient(db, async (k) => {
        const v = await versions(k.c, p);
        m[`${pre}recorded_before`] = v.recorded;
        m[`${pre}actual`] = v.actual;
        m[`${pre}groups_that_changed_side`] = (await flippedGroups(k.c, p)).join(" ") || "(none)";
        before = await measure(k.c, p, "x0");
        nodes0 = await nodes(k.c);
        m[`${pre}x0_wrongness`] = wrongness(before, "x0");
        m[`${pre}file_nodes_before`] = nodes0;
      });
      const wrong0 = wrongness(before, "x0");
      const hadMismatch = String(m[`${pre}recorded_before`]) !== String(m[`${pre}actual`]);

      // 2. ALTER DATABASE ... REFRESH COLLATION VERSION
      await d.rig.withClient(db, async (k) => {
        const from = k.mark();
        const r = await tryq(k.c, `alter database ${db} refresh collation version`);
        m[`${pre}alter_database_refresh`] = outcome(r);
        m[`${pre}alter_database_refresh_notices`] = k.since(from).join(" || ") || "(none)";
      });
      const nw = await d.rig.client(db);
      m[`${pre}new_connection_warnings_after_db_refresh`] = nw.notices.length ? nw.notices.join(" || ") : "(none)";
      const v1 = await versions(nw.c, p);
      m[`${pre}recorded_after_db_refresh`] = v1.recorded;
      m[`${pre}explicit_collation_recorded_after_db_refresh`] = `${v1.explRecorded} (computed ${v1.explActual})`;
      const after1 = await measure(nw.c, p, "x1");
      m[`${pre}x1_wrongness`] = wrongness(after1, "x1");
      m[`${pre}file_nodes_after_db_refresh_unchanged`] = (await nodes(nw.c)) === nodes0 ? "yes" : "no";
      const dup1 = await dupProbe(nw.c);
      m[`${pre}dup_admitted_after_db_refresh`] = dup1.dup_admitted_by_unique_index ?? "";
      m[`${pre}u_duplicate_keys_after_db_refresh`] = dup1.u_duplicate_keys_after ?? "";
      await nw.c.end();
      if (hadMismatch) {
        if (v1.recorded !== v1.actual) dev.push(`${p}: recorded ${v1.recorded} != computed ${v1.actual} after the refresh`);
        if (nw.notices.some((x) => x.includes("has a collation version mismatch"))) dev.push(`${p}: database mismatch warning still raised after the refresh`);
      }
      if (m[`${pre}file_nodes_after_db_refresh_unchanged`] !== "yes") dev.push(`${p}: a file node changed in the refresh`);
      if (wrongness(after1, "x1") !== wrong0) dev.push(`${p}: consequences changed in the refresh (${wrong0} -> ${wrongness(after1, "x1")})`);

      // 3. explicit collation: warning on first use, ALTER COLLATION ... REFRESH VERSION
      const s1 = await d.rig.client(db);
      const f1 = s1.mark();
      await tryq(s1.c, `select 'a' collate "${expl}" < 'b'`);
      m[`${pre}explicit_collation_first_use_warning`] = s1.since(f1).join(" || ") || "(none)";
      const f2 = s1.mark();
      const rc = await tryq(s1.c, `alter collation "${expl}" refresh version`);
      m[`${pre}alter_collation_refresh`] = outcome(rc);
      m[`${pre}alter_collation_refresh_notices`] = s1.since(f2).join(" || ") || "(none)";
      await s1.c.end();
      const s2 = await d.rig.client(db);
      const f3 = s2.mark();
      await tryq(s2.c, `select 'a' collate "${expl}" < 'b'`);
      m[`${pre}explicit_collation_warning_after_alter_collation`] = s2.since(f3).join(" || ") || "(none)";
      const v2 = await versions(s2.c, p);
      m[`${pre}explicit_collation_recorded_after_alter_collation`] = `${v2.explRecorded} (computed ${v2.explActual})`;
      const after2 = await measure(s2.c, p, "x2");
      m[`${pre}x2_wrongness`] = wrongness(after2, "x2");
      if (wrongness(after2, "x2") !== wrong0) dev.push(`${p}: consequences changed after ALTER COLLATION REFRESH`);
      m[`${pre}file_nodes_after_alter_collation_unchanged`] = (await nodes(s2.c)) === nodes0 ? "yes" : "no";

      // 4. REINDEX
      m[`${pre}reindex_t_bt`] = outcome(await tryq(s2.c, "reindex index t_bt"));
      m[`${pre}reindex_t_expl`] = outcome(await tryq(s2.c, "reindex index t_expl"));
      const after3 = await measure(s2.c, p, "x3");
      m[`${pre}x3_wrongness`] = wrongness(after3, "x3");
      m[`${pre}file_nodes_after_reindex_changed`] = (await nodes(s2.c)) !== nodes0 ? "yes" : "no";
      if (wrongness(after3, "x3") !== "viol 0, expl viol 0, missed 0, amcheck ok") dev.push(`${p}: still wrong after REINDEX (${wrongness(after3, "x3")})`);
      m[`${pre}reindex_u_uq_with_duplicates`] = outcome(await tryq(s2.c, "reindex index u_uq"));
      await s2.c.end();
    }
  });

  return {
    id: `${ID}-${arm.id}`,
    title: `REFRESH COLLATION VERSION without REINDEX (${arm.title})`,
    status: dev.length ? "fail" : "pass",
    detail: dev.length ? `deviations: ${dev.join("; ")}` : "REFRESH recorded the version and changed nothing else; inconsistencies persisted until REINDEX",
    measurements: m,
  };
}

const mod: TestModule = {
  id: ID,
  title: "ALTER DATABASE ... REFRESH COLLATION VERSION without REINDEX",
  where: "local",
  requires: [],
  destructive: true,
  async run(_ctx: Ctx): Promise<TestResult[]> {
    const why = await skipReason();
    if (why) return [{ id: ID, title: this.title, status: "skip", detail: why }];
    const list = arms().filter((a) => ["deb11-deb12", "deb12-deb13", "ubu1804-deb12"].includes(a.id));
    const out: TestResult[] = [];
    for (const arm of list) {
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
