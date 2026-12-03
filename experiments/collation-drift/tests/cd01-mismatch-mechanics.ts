/**
 * CD01 - mismatch mechanics. An A image runs initdb and creates two databases
 * (libc en_US.utf8 and ICU en-US) with a text fixture; the B image starts on
 * the same data directory. Per arm and per database provider the module records:
 *
 *   - the recorded version (pg_database.datcollversion) against the version the
 *     B image computes (pg_database_collation_actual_version), and the same for
 *     the explicit collation the second index uses (pg_collation);
 *   - the exact WARNING (message, DETAIL, HINT) a new connection receives,
 *     and the warnings that later statements raise on that connection
 *     (default-collation index, explicit-collation index, CREATE INDEX);
 *   - how many such lines the B server log holds after the probe connections;
 *   - whether the sort of the corpus and of every code point from 160 to
 *     262143 is the same on A and on B, and which fixture groups changed
 *     side;
 *   - which libc and locale data files the running backend has mapped on A
 *     and on B (the question behind "the version Postgres reports is the
 *     bundled glibc while the system one is loaded").
 *
 * Pass band: the connect warning appears exactly when the recorded and the
 * computed version strings differ. A deviation is recorded as `fail`; it is not
 * retried. Whether the sort order changed is a recorded observation, not part
 * of the pass band (CD02 and CD04 are where that is judged).
 *
 * Not measured here: any hosted project; PostgreSQL 18 or later; the builtin
 * provider; locales other than en_US / en-US.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { arms, skipReason, SRV, type Arm } from "../lib/rig";
import { DB, PROVIDERS, codepointFingerprint, corpusFingerprint, flippedGroups, versions, withDrift, EXPL, type Provider } from "../lib/drift";
import { mappedLibs, warningsPerStatement } from "../lib/probe";

const ID = "CD01";

async function runArm(arm: Arm): Promise<TestResult> {
  const m: Record<string, string | number> = {};
  const dev: string[] = [];
  m.a_image = arm.a.label;
  m.a_image_ref = arm.a.ref.replace(/^.*@/, "@").slice(0, 20);
  m.b_image = arm.b.label;
  m.b_image_ref = arm.b.ref.replace(/^.*@/, "@").slice(0, 20);

  await withDrift(arm, async (d) => {
    for (const p of PROVIDERS) {
      const a = d.a[p];
      m[`${p}_a_server_version`] = a.versions.server;
      m[`${p}_recorded_on_a`] = a.versions.recorded;
      m[`${p}_actual_on_a`] = a.versions.actual;
      m[`${p}_expl_collation`] = a.versions.explCollation;
      m[`${p}_expl_recorded_on_a`] = a.versions.explRecorded;
      const first = await d.rig.client(DB[p]);
      const connectNotices = [...first.notices];
      m[`${p}_connect_warning_count`] = connectNotices.length;
      m[`${p}_connect_warning`] = connectNotices.join(" || ") || "(none)";
      const v = await versions(first.c, p);
      m[`${p}_b_server_version`] = v.server;
      m[`${p}_recorded_on_b`] = v.recorded;
      m[`${p}_actual_on_b`] = v.actual;
      m[`${p}_expl_recorded_on_b`] = v.explRecorded;
      m[`${p}_expl_actual_on_b`] = v.explActual;
      const differs = v.recorded !== v.actual;
      const warned = connectNotices.some((n) => n.includes("has a collation version mismatch"));
      if (differs !== warned) dev.push(`${p}: versions ${differs ? "differ" : "match"} but the connect warning was ${warned ? "present" : "absent"}`);

      const stmts = await warningsPerStatement(d.rig, DB[p], [
        ["point_lookup_default_collation_index", "select count(*) from t where k = 'x'"],
        ["order_by_default_collation", "select k from t order by k limit 1"],
        ["comparison_explicit_collation", `select 'a' collate "${EXPL[p]}" < 'b'`],
        ["index_lookup_explicit_collation_index", `select count(*) from t where k collate "${EXPL[p]}" = 'x'`],
        ["create_index_default_collation", "create index t_tmp on t (k)"],
        ["drop_index", "drop index t_tmp"],
      ]);
      for (const [k, val] of Object.entries(stmts)) m[`${p}_stmt_${k}`] = val;
      const mapped = await mappedLibs(first.c);
      m[`${p}_a_mapped_libc`] = a.mapped.libc;
      m[`${p}_a_mapped_locale_data`] = a.mapped.localeData;
      m[`${p}_a_mapped_icu`] = a.mapped.icu;
      m[`${p}_b_mapped_libc`] = mapped.libc;
      m[`${p}_b_mapped_locale_data`] = mapped.localeData;
      m[`${p}_b_mapped_icu`] = mapped.icu;

      const corpus = await corpusFingerprint(first.c);
      const cps = await codepointFingerprint(first.c);
      m[`${p}_corpus_strings`] = corpus.n;
      m[`${p}_corpus_sort_same_as_a`] = corpus.md5 === a.corpus.md5 ? "yes" : "no";
      m[`${p}_codepoints_sorted`] = cps.n;
      m[`${p}_codepoint_sort_same_as_a`] = cps.md5 === a.codepoints.md5 ? "yes" : "no";
      m[`${p}_groups_recorded_on_a`] = a.orientation;
      m[`${p}_groups_that_changed_side`] = (await flippedGroups(first.c, p)).join(" ") || "(none)";
      await first.c.end();
    }
    // The cluster's other databases carry their own record.
    for (const db of ["postgres", "template1"]) {
      const k = await d.rig.client(db);
      const n = [...k.notices];
      const r = (
        await k.c.query(
          `select datlocprovider::text p, coalesce(datcollversion,'(null)') rec,
                  coalesce(pg_database_collation_actual_version(oid),'(null)') act from pg_database where datname = $1`,
          [db],
        )
      ).rows[0] as { p: string; rec: string; act: string };
      m[`${db}_db_provider_recorded_actual`] = `${r.p === "i" ? "icu" : r.p === "c" ? "libc" : r.p}: ${r.rec} / ${r.act}`;
      m[`${db}_db_connect_warning_count`] = n.length;
      await k.c.end();
    }
    const log = await d.rig.logs(SRV);
    for (const p of PROVIDERS) {
      const lines = log.split("\n").filter((l) => l.includes(`database "${DB[p]}" has a collation version mismatch`));
      m[`${p}_b_server_log_mismatch_lines`] = lines.length;
      const by: Record<string, number> = {};
      for (const l of lines) {
        const t = /\[\d+\] (.+?) WARNING:/.exec(l)?.[1] ?? "unparsed";
        by[t] = (by[t] ?? 0) + 1;
      }
      m[`${p}_b_server_log_mismatch_lines_by_backend_type`] = Object.entries(by).map(([t, n]) => `${t}: ${n}`).join("; ") || "(none)";
    }
    const sample = log.split("\n").find((l) => l.includes("has a collation version mismatch"));
    m.b_server_log_first_mismatch_line = sample ? sample.replace(/^\S+ \S+ \S+ \[\d+\] /, "") : "(none)";
  });

  return {
    id: `${ID}-${arm.id}`,
    title: `Mismatch mechanics (${arm.title})`,
    status: dev.length ? "fail" : "pass",
    detail: dev.length ? `deviations: ${dev.join("; ")}` : "connect warning present exactly when the recorded and computed versions differ",
    measurements: m,
  };
}

const mod: TestModule = {
  id: ID,
  title: "Collation version mismatch: warning text, versions, sort fingerprints, mapped libraries",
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
