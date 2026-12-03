/**
 * Shared fixture and measurements for collation-drift (CD01 to CD06).
 *
 * Per arm the A image creates one cluster with two extra databases made from
 * template0:
 *
 *   cd_libc  locale provider libc, en_US.utf8
 *   cd_icu   locale provider icu,  en-US
 *
 * and in each a fixture whose keys are chosen so that a change of the
 * collation library flips the order of whole groups of keys:
 *
 *   t(k)  text keys <prefix><5-digit n>, one btree on the database default
 *         collation (t_bt) and one on an explicit collation (t_expl)
 *   u(k)  the same keys with a UNIQUE index (u_uq), for the duplicate probe
 *
 * Prefix groups (GROUPS below): the first entry is the base group and the
 * others are prefixes that the CANDIDATE characters change position against.
 * For ICU the candidates are characters whose position relative to "a"
 * differs between ICU 67, 72 and 76 (found by sorting every code point on each
 * Debian image); for libc they are punctuation prefixes ("k-", "k_", "k.")
 * whose order against "k<digit>" changed in glibc 2.28. The fixture does not
 * assume which images differ: `cd_orient` records, on the A image, whether
 * each group sorts before the base group, and the B image recomputes it, so a
 * flip is observed, not predicted.
 *
 * Every consequence is read twice: through the index (enable_seqscan off,
 * enable_sort off, plan recorded) and by a sequential scan plus sort, which
 * uses the comparison function directly and does not read the index.
 */
import type { Client } from "pg";
import { ascii, one, outcome, tryq, Rig, type Arm, type Conn } from "./rig";
import { mappedLibs, type Mapped } from "./probe";

export type Provider = "libc" | "icu";
export const PROVIDERS: Provider[] = ["libc", "icu"];
export const DB: Record<Provider, string> = { libc: "cd_libc", icu: "cd_icu" };
/** Explicit collation used by the second index (t_expl). */
export const EXPL: Record<Provider, string> = { libc: "en_US.utf8", icu: "und-x-icu" };

const cp = (n: number) => String.fromCodePoint(n);

/** Group prefixes; index 0 is the base group the others are compared against. */
export const GROUPS: Record<Provider, string[]> = {
  libc: ["k", "k-", "k_", "k.", "k:", "k "],
  // U+20A7 PESETA, U+20A8 RUPEE, U+20C0 SOM, U+2E53 (Unicode 14), U+1CC00 (Unicode 16)
  icu: ["a", cp(0x20a7), cp(0x20a8), cp(0x20c0), cp(0x2e53), cp(0x1cc00)],
};
export const ROWS_PER_GROUP = Number(process.env.CD_ROWS ?? "1500");

export async function createDatabases(c: Client): Promise<void> {
  await c.query(
    "create database cd_libc template template0 encoding 'UTF8' locale_provider libc lc_collate 'en_US.utf8' lc_ctype 'en_US.utf8'",
  );
  await c.query(
    "create database cd_icu template template0 encoding 'UTF8' locale_provider icu icu_locale 'en-US' lc_collate 'en_US.utf8' lc_ctype 'en_US.utf8'",
  );
}

export async function buildFixture(c: Client, p: Provider, rowsPerGroup = ROWS_PER_GROUP): Promise<void> {
  await c.query("create extension if not exists amcheck");
  await c.query("create table t (k text)");
  await c.query("create table u (k text)");
  await c.query("create table cd_orient (grp text primary key, before_base boolean)");
  await c.query(
    `insert into t select g || lpad(n::text, 5, '0') from unnest($1::text[]) g, generate_series(1, $2) n`,
    [GROUPS[p], rowsPerGroup],
  );
  await c.query("insert into u select k from t");
  await c.query("create index t_bt on t (k)");
  await c.query(`create index t_expl on t (k collate "${EXPL[p]}")`);
  await c.query("create unique index u_uq on u (k)");
  await c.query("analyze t");
  await c.query("analyze u");
  await c.query(
    `create function cd_dup_probe(m int) returns table(attempted int, admitted int, rejected int) language plpgsql as $f$
     declare r record; a int := 0; ok int := 0; rej int := 0;
     begin
       for r in select k from (select k, row_number() over (order by k collate "C") rn from t) s where rn % m = 0 loop
         a := a + 1;
         begin insert into u values (r.k); ok := ok + 1; exception when unique_violation then rej := rej + 1; end;
       end loop;
       return query select a, ok, rej;
     end $f$`,
  );
  await recordOrientation(c, p);
}

/** Does each group's first key sort before the base group's first key, under this database's default collation? */
async function orientation(c: Client, p: Provider): Promise<Record<string, boolean>> {
  const base = GROUPS[p][0] as string;
  const out: Record<string, boolean> = {};
  for (const g of GROUPS[p]) {
    out[g] = await one<boolean>(c, "select ($1::text || '00001') < ($2::text || '00001')", [g, base]);
  }
  return out;
}

async function recordOrientation(c: Client, p: Provider): Promise<void> {
  for (const [g, lt] of Object.entries(await orientation(c, p))) {
    await c.query("insert into cd_orient values ($1, $2)", [g, lt]);
  }
}

/** Groups whose side of the base group differs between the recorded (A) orientation and now. */
export async function flippedGroups(c: Client, p: Provider): Promise<string[]> {
  const now = await orientation(c, p);
  const rec = (await c.query("select grp, before_base from cd_orient")).rows as { grp: string; before_base: boolean }[];
  return rec.filter((r) => now[r.grp] !== r.before_base).map((r) => ascii(r.grp));
}

export async function recordedOrientation(c: Client): Promise<string> {
  const rec = (await c.query("select grp, before_base from cd_orient")).rows as { grp: string; before_base: boolean }[];
  return rec.map((r) => `${ascii(r.grp)}:${r.before_base ? "<" : ">"}`).join(" ");
}

// ---------------------------------------------------------------------------
// Versions
// ---------------------------------------------------------------------------

export interface Versions {
  server: string;
  provider: string;
  recorded: string;
  actual: string;
  explCollation: string;
  explRecorded: string;
  explActual: string;
}

export async function versions(c: Client, p: Provider): Promise<Versions> {
  const d = (
    await c.query(
      `select current_setting('server_version') sv, datlocprovider::text prov, coalesce(datcollversion, '(null)') rec,
              coalesce(pg_database_collation_actual_version(oid), '(null)') act
       from pg_database where datname = current_database()`,
    )
  ).rows[0] as { sv: string; prov: string; rec: string; act: string };
  const e = (
    await c.query(
      `select coalesce(collversion, '(null)') rec, coalesce(pg_collation_actual_version(oid), '(null)') act
       from pg_collation where collname = $1 and collnamespace = 'pg_catalog'::regnamespace`,
      [EXPL[p]],
    )
  ).rows[0] as { rec: string; act: string } | undefined;
  return {
    server: d.sv,
    provider: d.prov === "i" ? "icu" : d.prov === "c" ? "libc" : d.prov,
    recorded: d.rec,
    actual: d.act,
    explCollation: EXPL[p],
    explRecorded: e?.rec ?? "(no row)",
    explActual: e?.act ?? "(no row)",
  };
}

// ---------------------------------------------------------------------------
// Sort fingerprints
// ---------------------------------------------------------------------------

const CORPUS = `
  with c as (select chr(n) ch from generate_series(32, 126) n),
  w as (
    select a.ch || b.ch s from c a, c b
    union all select ch from c
    union all select a.ch || b.ch || d.ch from (select unnest(string_to_array('a,b,1,-,_, ,.', ',')) ch) a,
      (select unnest(string_to_array('a,b,1,-,_, ,.', ',')) ch) b, (select unnest(string_to_array('a,b,1,-,_, ,.', ',')) ch) d
  )
`;

/** md5 of the ordered corpus (9,000+ short ASCII strings) under the database default collation. */
export async function corpusFingerprint(c: Client): Promise<{ md5: string; n: number }> {
  const r = await c.query(
    `${CORPUS} select md5(string_agg(s, E'\\n' order by s, s collate "C")) m, count(*)::int n from (select distinct s from w) x`,
  );
  const row = r.rows[0] as { m: string; n: number };
  return { md5: row.m, n: row.n };
}

/** md5 of the code points 160 to 262143 (surrogates excluded) ordered as one-character strings. */
export async function codepointFingerprint(c: Client, upTo = 262143): Promise<{ md5: string; n: number }> {
  const r = await c.query(
    `select md5(string_agg(n::text, ',' order by chr(n), n)) m, count(*)::int n
     from (select n from generate_series(160, 55295) n union all select n from generate_series(57344, 65533) n
           union all select n from generate_series(65536, $1) n) x`,
    [upTo],
  );
  const row = r.rows[0] as { m: string; n: number };
  return { md5: row.m, n: row.n };
}

// ---------------------------------------------------------------------------
// Consequences
// ---------------------------------------------------------------------------

export interface Measure {
  [k: string]: string | number;
}

const FORCE_IDX = "set enable_seqscan = off; set enable_sort = off; set enable_bitmapscan = off";
const FORCE_SORT = "set enable_indexscan = off; set enable_indexonlyscan = off; set enable_bitmapscan = off";
const RESET = "reset enable_seqscan; reset enable_sort; reset enable_bitmapscan; reset enable_indexscan; reset enable_indexonlyscan";

async function plan(c: Client, sql: string): Promise<string> {
  const r = await c.query(`explain (costs off) ${sql}`);
  return (r.rows as { "QUERY PLAN": string }[]).map((x) => x["QUERY PLAN"].trim()).join(" > ");
}

const ORDER_VIOLATIONS = (col: string, extra = "") =>
  `select count(*)::int from (select k, lag(k) over () pk from (select k from t order by k${extra} offset 0) s) x where pk is not null and k < pk`;

/** Consequences on table t and the btree indexes, read through the index and without it. Prefix keys with `tag_`. */
export async function measure(c: Client, p: Provider, tag: string): Promise<Measure> {
  const m: Measure = {};
  const expl = EXPL[p];
  await c.query(FORCE_IDX);
  m[`${tag}_plan_order_by`] = await plan(c, "select k from t order by k");
  m[`${tag}_plan_lookup`] = await plan(c, "select count(*) from t where k = 'x'");
  m[`${tag}_order_violations_via_index`] = await one<number>(c, ORDER_VIOLATIONS("k"));
  m[`${tag}_expl_index_order_violations`] = await one<number>(
    c,
    `select count(*)::int from (select k, lag(k) over () pk from (select k from t order by k collate "${expl}" offset 0) s) x where pk is not null and k collate "${expl}" < pk collate "${expl}"`,
  );
  m[`${tag}_point_lookups_missed_via_index`] = await one<number>(
    c,
    "select count(*)::int from t a where (select count(*) from t b where b.k = a.k) = 0",
  );
  m[`${tag}_first3_via_index`] = ascii(
    String(await one(c, "select string_agg(k, ' ') from (select k from t order by k limit 3) s")),
  );
  await c.query(RESET);
  await c.query(FORCE_SORT);
  m[`${tag}_order_violations_via_sort`] = await one<number>(c, ORDER_VIOLATIONS("k"));
  m[`${tag}_point_lookups_missed_via_seqscan`] = await one<number>(
    c,
    "select count(*)::int from t a where (select count(*) from t b where b.k = a.k) = 0",
  );
  m[`${tag}_first3_via_sort`] = ascii(
    String(await one(c, "select string_agg(k, ' ') from (select k from t order by k limit 3) s")),
  );
  await c.query(RESET);
  const a = await tryq(c, "select bt_index_check('t_bt'::regclass, true)");
  const b = await tryq(c, "select bt_index_parent_check('t_bt'::regclass, true, true)");
  const e = await tryq(c, "select bt_index_check('t_expl'::regclass, true)");
  m[`${tag}_bt_index_check_t_bt`] = outcome(a);
  m[`${tag}_bt_index_parent_check_t_bt`] = outcome(b);
  m[`${tag}_bt_index_check_t_expl`] = outcome(e);
  return m;
}

/** Insert an existing key again for every m-th key; returns attempts, admitted, rejected and the duplicate keys now in u. */
export async function dupProbe(c: Client, m = 5): Promise<Measure> {
  const r = (await c.query("select * from cd_dup_probe($1)", [m])).rows[0] as { attempted: number; admitted: number; rejected: number };
  const dupKeys = await one<number>(c, "select count(*)::int from (select k from u group by k having count(*) > 1) s");
  const rows = await one<number>(c, "select count(*)::int from u");
  return {
    dup_attempted: r.attempted,
    dup_admitted_by_unique_index: r.admitted,
    dup_rejected_by_unique_index: r.rejected,
    u_rows_after: rows,
    u_duplicate_keys_after: dupKeys,
  };
}

// ---------------------------------------------------------------------------
// Scenario: A builds, B starts on the data directory
// ---------------------------------------------------------------------------

export interface ASnap {
  versions: Versions;
  corpus: { md5: string; n: number };
  codepoints: { md5: string; n: number };
  baseline: Measure;
  orientation: string;
  mapped: Mapped;
}

export interface Drift {
  arm: Arm;
  rig: Rig;
  a: Record<Provider, ASnap>;
}

/** Warnings a fresh connection to `db` receives, as an array of formatted strings. */
export async function connectNotices(rig: Rig, db: string): Promise<string[]> {
  const k = await rig.client(db);
  const out = [...k.notices];
  await k.c.end();
  return out;
}

/**
 * Build the fixture on the A image, snapshot it, stop, start the B image on the
 * same data directory, run `fn`, and always tear the rig down. `providers`
 * limits which databases are built (default both).
 */
export async function withDrift<T>(
  arm: Arm,
  fn: (d: Drift) => Promise<T>,
  o: { providers?: Provider[]; fixture?: boolean; rows?: number; build?: (c: Client, p: Provider) => Promise<void> } = {},
): Promise<T> {
  const providers = o.providers ?? PROVIDERS;
  const rig = new Rig(arm);
  await rig.create();
  try {
    await rig.start(arm.a);
    await rig.withClient("postgres", (k) => createDatabases(k.c));
    const a = {} as Record<Provider, ASnap>;
    for (const p of providers) {
      await rig.withClient(DB[p], async (k) => {
        if (o.fixture !== false) await buildFixture(k.c, p, o.rows);
        if (o.build) await o.build(k.c, p);
        const base = o.fixture !== false ? await measure(k.c, p, "a") : {};
        a[p] = {
          versions: await versions(k.c, p),
          corpus: await corpusFingerprint(k.c),
          codepoints: await codepointFingerprint(k.c),
          baseline: base,
          orientation: o.fixture !== false ? await recordedOrientation(k.c) : "",
          mapped: await mappedLibs(k.c),
        };
      });
    }
    await rig.stop();
    await rig.start(arm.b);
    return await fn({ arm, rig, a });
  } finally {
    await rig.stop();
    await rig.destroy();
  }
}

export type { Conn };
