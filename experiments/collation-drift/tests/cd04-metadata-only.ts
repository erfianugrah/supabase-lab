/**
 * CD04 - is there a mismatch that is metadata only: a recorded collation
 * version that differs from the computed one while the sort order does not?
 *
 * Three parts, each a result:
 *
 *   CD04-<arm>   per arm and provider: does the version differ (recorded on A,
 *                computed on B), is the sort of the 9,463-string corpus and of
 *                the 259,934 code points from U+00A0 to U+3FFFF the same on A and
 *                on B, and does a table of 30,000 identifier-style keys (hyphen,
 *                underscore, dot, mixed case, accents) with a UNIQUE index built
 *                on A behave on B: lookups missed through the index, order
 *                violations, bt_index_check, duplicates admitted by re-inserts.
 *                15,000 of the keys are 3,000 codes in five spellings that
 *                differ only in punctuation or a space ("AB-0001", "AB 0001",
 *                "AB.0001", "AB_0001", "AB0001"), the shape a glibc tie-break
 *                change can reorder; 15,000 are distinct identifier-style keys. The class is written next to the numbers:
 *                "version differs, sort identical on the probes",
 *                "version differs, sort differs" or "version same".
 *   CD04-synthetic  one image, no library change: datcollversion of a database
 *                is overwritten by hand, the connect warning and the sort are
 *                read, then REFRESH puts the computed version back. This is a
 *                construction (a superuser UPDATE of a catalog), not something
 *                an upgrade does; it shows what the warning keys on.
 *   CD04-supabase-libs  per supabase/postgres image: which libc and which locale
 *                data the running backend maps (pg_read_file of its own
 *                /proc/self/maps), the glibc and ICU store paths in the image,
 *                the base OS, and the libc and ICU versions Postgres reports.
 *                This is the measurement behind "Postgres reports the bundled
 *                glibc while the system one is loaded".
 *
 * Pass band: wherever the corpus sort, the code point sort and the group
 * orientation are all identical on A and B, the identifier fixture must show
 * zero wrong results and a clean amcheck (a sort that did not change cannot
 * break an index); where they differ the numbers are recorded and not judged
 * here (CD02 judges them). `fail` marks a deviation.
 *
 * Probe limits: "identical" is over these probes (en_US and en-US only, the
 * strings and code points above), not over every string. A change confined to
 * a string shape the probes lack would not show.
 */
import type { Client } from "pg";
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { ARMS, IMG, Rig, arms, outcome, skipReason, tryq, one, type Arm, type Image } from "../lib/rig";
import { DB, PROVIDERS, codepointFingerprint, corpusFingerprint, createDatabases, flippedGroups, versions, withDrift, type Provider, buildFixture, measure } from "../lib/drift";
import { mappedLibs } from "../lib/probe";

const ID = "CD04";

async function buildKeys(c: Client): Promise<void> {
  await c.query("create table w (id int primary key, kind text not null, k text not null)");
  // 'tie': 3,000 codes in five spellings that differ only in punctuation or a space
  // (AB-0001, AB 0001, AB.0001, AB_0001, AB0001); 'distinct': 15,000 identifier-style
  // keys whose letters and digits never repeat (hyphen, underscore, dot, mixed case, accents).
  await c.query(
    `insert into w
     select (cd - 1) * 5 + v + 1, 'tie',
            (array['AB-', 'AB ', 'AB.', 'AB_', 'AB'])[v + 1] || lpad(cd::text, 4, '0')
     from generate_series(1, 3000) cd, generate_series(0, 4) v`,
  );
  await c.query(
    `insert into w
     select 15000 + n, 'distinct', case n % 6
       when 0 then 'user-' || md5(n::text)
       when 1 then 'user_' || md5(n::text)
       when 2 then 'user.' || substr(md5(n::text), 1, 12) || '@example.com'
       when 3 then 'SKU-' || lpad((n % 5000)::text, 5, '0') || '-' || chr(65 + n % 26)
       when 4 then 'jos' || chr(233) || '-' || substr(md5(n::text), 1, 8)
       else 'Mixed ' || initcap(substr(md5(n::text), 1, 10)) end
     from generate_series(1, 15000) n`,
  );
  await c.query("create unique index w_uq on w (k)");
  await c.query("analyze w");
  await c.query(
    `create function cd_w_dup(m int, kd text) returns table(attempted int, admitted int) language plpgsql as $f$
     declare r record; a int := 0; ok int := 0;
     begin
       for r in select k from w where kind = kd and id % m = 0 loop
         a := a + 1;
         begin insert into w values (100000 + a + (case when kd = 'tie' then 0 else 50000 end), kd, r.k); ok := ok + 1; exception when unique_violation then null; end;
       end loop;
       return query select a, ok;
     end $f$`,
  );
}

async function keysMeasure(c: Client): Promise<Record<string, string | number>> {
  const m: Record<string, string | number> = {};
  await c.query("set enable_seqscan = off; set enable_sort = off; set enable_bitmapscan = off");
  for (const kd of ["tie", "distinct"]) {
    m[`keys_${kd}_missed_via_index`] = await one<number>(
      c,
      "select count(*)::int from w a where a.kind = $1 and (select count(*) from w b where b.k = a.k) = 0",
      [kd],
    );
  }
  m.keys_order_violations_via_index = await one<number>(
    c,
    "select count(*)::int from (select k, lag(k) over () pk from (select k from w order by k offset 0) s) x where pk is not null and k < pk",
  );
  await c.query("reset enable_seqscan; reset enable_sort; reset enable_bitmapscan");
  m.keys_bt_index_check = outcome(await tryq(c, "select bt_index_check('w_uq'::regclass, true)"));
  for (const kd of ["tie", "distinct"]) {
    const d = (await c.query("select * from cd_w_dup(10, $1)", [kd])).rows[0] as { attempted: number; admitted: number };
    m[`keys_${kd}_dup_attempted`] = d.attempted;
    m[`keys_${kd}_dup_admitted`] = d.admitted;
  }
  return m;
}

async function runArm(arm: Arm): Promise<TestResult> {
  const m: Record<string, string | number> = {};
  const dev: string[] = [];
  m.a_image = arm.a.label;
  m.b_image = arm.b.label;
  await withDrift(
    arm,
    async (d) => {
      for (const p of PROVIDERS) {
        await d.rig.withClient(DB[p], async (k) => {
          const a = d.a[p];
          const v = await versions(k.c, p);
          const corpus = await corpusFingerprint(k.c);
          const cps = await codepointFingerprint(k.c);
          const flipped = await flippedGroups(k.c, p);
          const differs = v.recorded !== v.actual;
          const same = corpus.md5 === a.corpus.md5 && cps.md5 === a.codepoints.md5 && flipped.length === 0;
          m[`${p}_recorded_on_a`] = v.recorded;
          m[`${p}_computed_on_b`] = v.actual;
          m[`${p}_corpus_sort_identical`] = corpus.md5 === a.corpus.md5 ? "yes" : "no";
          m[`${p}_codepoint_sort_identical`] = cps.md5 === a.codepoints.md5 ? "yes" : "no";
          m[`${p}_groups_changed_side`] = flipped.join(" ") || "(none)";
          const km = await keysMeasure(k.c);
          for (const [key, val] of Object.entries(km)) m[`${p}_${key}`] = val;
          m[`${p}_class`] = !differs ? "version same" : same ? "version differs, sort identical on the probes" : "version differs, sort differs";
          const wrongKeys =
            Number(km.keys_tie_missed_via_index) + Number(km.keys_distinct_missed_via_index) + Number(km.keys_order_violations_via_index) +
            Number(km.keys_tie_dup_admitted) + Number(km.keys_distinct_dup_admitted);
          if (differs && same && (wrongKeys !== 0 || km.keys_bt_index_check !== "ok")) {
            dev.push(`${p}: sort identical on the probes but the identifier fixture showed wrong results`);
          }
          // Control: the one arm where the glibc sort changes must be detected by amcheck on the tie keys.
          if (arm.id === "ubu1804-deb12" && p === "libc" && km.keys_bt_index_check === "ok") dev.push("control: amcheck did not flag the tie keys across the glibc 2.28 boundary");
        });
      }
    },
    { build: buildKeys },
  );
  return {
    id: `${ID}-${arm.id}`,
    title: `Version differs, sort identical? (${arm.title})`,
    status: dev.length ? "fail" : "pass",
    detail: dev.length ? `deviations: ${dev.join("; ")}` : "no case of an identical sort with wrong index results",
    measurements: m,
  };
}

async function runSynthetic(): Promise<TestResult> {
  const arm = ARMS.find((a) => a.id === "deb12-deb13") as Arm;
  const m: Record<string, string | number> = {};
  const dev: string[] = [];
  m.image = arm.a.label;
  const rig = new Rig(arm);
  await rig.create();
  try {
    await rig.start(arm.a);
    await rig.withClient("postgres", (k) => createDatabases(k.c));
    await rig.withClient(DB.libc, async (k) => {
      await k.c.query("create extension amcheck");
      await buildFixture(k.c, "libc", 300);
    });
    const before = await rig.withClient(DB.libc, async (k) => ({ v: await versions(k.c, "libc"), c: await corpusFingerprint(k.c), n: k.notices.length }));
    m.recorded_before = before.v.recorded;
    m.computed = before.v.actual;
    m.connect_warnings_before = before.n;
    await rig.withClient("postgres", async (k) => {
      const u = await tryq(k.c, "update pg_database set datcollversion = '1.0' where datname = 'cd_libc'");
      m.update_pg_database_as_superuser = outcome(u);
    });
    const after = await rig.withClient(DB.libc, async (k) => {
      const out = { v: await versions(k.c, "libc"), c: await corpusFingerprint(k.c), notices: [...k.notices], me: await measure(k.c, "libc", "s") };
      return out;
    });
    m.recorded_after_update = after.v.recorded;
    m.connect_warning_after_update = after.notices.join(" || ") || "(none)";
    m.corpus_sort_identical = after.c.md5 === before.c.md5 ? "yes" : "no";
    m.order_violations_via_index = after.me.s_order_violations_via_index ?? "";
    m.point_lookups_missed_via_index = after.me.s_point_lookups_missed_via_index ?? "";
    m.bt_index_check_t_bt = after.me.s_bt_index_check_t_bt ?? "";
    await rig.withClient(DB.libc, async (k) => {
      m.refresh = outcome(await tryq(k.c, `alter database ${DB.libc} refresh collation version`));
    });
    const fin = await rig.withClient(DB.libc, async (k) => ({ v: await versions(k.c, "libc"), n: k.notices.length }));
    m.recorded_after_refresh = fin.v.recorded;
    m.connect_warnings_after_refresh = fin.n;
    if (after.notices.length === 0) dev.push("no warning after the version was overwritten");
    if (m.corpus_sort_identical !== "yes") dev.push("sort changed without a library change");
    if (fin.v.recorded !== fin.v.actual) dev.push("REFRESH did not restore the computed version");
  } finally {
    await rig.stop();
    await rig.destroy();
  }
  return {
    id: `${ID}-synthetic`,
    title: "Constructed metadata-only mismatch (datcollversion overwritten, same library)",
    status: dev.length ? "fail" : "pass",
    detail: dev.length ? `deviations: ${dev.join("; ")}` : "warning raised, sort and indexes untouched, REFRESH restored the computed version",
    measurements: m,
  };
}

/** Which libc and locale data one supabase/postgres image actually uses. */
async function supabaseLibs(img: Image): Promise<Record<string, string | number>> {
  const arm: Arm = { id: `libs-${img.id}`, title: img.label, a: img, b: img };
  const m: Record<string, string | number> = {};
  const rig = new Rig(arm);
  await rig.create();
  try {
    await rig.start(img);
    await rig.withClient("postgres", async (k) => {
      await tryq(k.c, "create database cd_libc template template0 encoding 'UTF8' locale_provider libc lc_collate 'en_US.utf8' lc_ctype 'en_US.utf8'");
    });
    await rig.withClient(DB.libc, async (k) => {
      const v = await versions(k.c, "libc");
      m.reported_libc_version = v.actual;
      const icu = await versions(k.c, "icu").catch(() => undefined);
      m.reported_icu_collation_version = icu?.explActual ?? "";
      const mp = await mappedLibs(k.c);
      m.mapped_libc = mp.libc;
      m.mapped_locale_data = mp.localeData;
      m.mapped_icu = mp.icu;
      m.server_version = v.server;
    });
    const os = await rig.exec(["sh", "-c", ". /etc/os-release; echo $ID $VERSION_ID; ls /lib/ld-musl* 2>/dev/null | head -1; ls -d /nix/store/*-glibc-[0-9]*[0-9] /nix/store/*-glibc-locales-*[0-9] /nix/store/*-icu4c-[0-9]*[0-9] 2>/dev/null | sed 's#/nix/store/[a-z0-9]*-##' | tr '\\n' ' '; echo; readlink /nix/var/nix/profiles/default/lib/locale/locale-archive | sed 's#/nix/store/[a-z0-9]*-##'"], undefined, "root");
    const lines = os.out.split("\n");
    m.base_os_id_version = lines[0] ?? "";
    m.system_libc_loader = lines[1] ?? "";
    m.glibc_and_icu_dirs_in_store = lines[2] ?? "";
    m.default_locale_archive_target = lines[3] ?? "";
  } finally {
    await rig.stop();
    await rig.destroy();
  }
  return m;
}

async function runLibs(): Promise<TestResult[]> {
  const imgs = [IMG.sb176, IMG.sb1711, IMG.sb1711b];
  const out: TestResult[] = [];
  for (const img of imgs) {
    if (!arms().some((a) => a.a.id === img.id || a.b.id === img.id)) continue;
    try {
      const m = await supabaseLibs(img);
      out.push({ id: `${ID}-libs-${img.id}`, title: `Libraries behind ${img.label}`, status: "info", detail: "libc and locale data mapped by the backend", measurements: m });
    } catch (e) {
      out.push({ id: `${ID}-libs-${img.id}`, title: `Libraries behind ${img.label}`, status: "fail", detail: `threw: ${(e as Error).message}` });
    }
  }
  return out;
}

const mod: TestModule = {
  id: ID,
  title: "Metadata-only mismatch: version differs, sort identical",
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
    try {
      out.push(await runSynthetic());
    } catch (e) {
      out.push({ id: `${ID}-synthetic`, title: this.title, status: "fail", detail: `threw: ${(e as Error).message}` });
    }
    out.push(...(await runLibs()));
    return out;
  },
};

export default mod;
export type { Provider };
