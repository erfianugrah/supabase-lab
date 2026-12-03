/**
 * Probes shared by several modules: which C library and locale data a running
 * backend has mapped, and per-statement warnings.
 */
import type { Client } from "pg";
import { tryq, type Rig } from "./rig";

export interface Mapped {
  libc: string;
  localeData: string;
  icu: string;
  otherGlibcInStore: string;
}

/**
 * Read the server process's own memory map through pg_read_file (superuser
 * only, no extra container capability: `docker exec` into the container was
 * refused /proc/<pid>/maps, because Docker drops CAP_SYS_PTRACE). The mapped
 * file names are the libc and the locale data the backend is actually using
 * once it has run a collation-sensitive query, which is what the version
 * string should be describing.
 */
export async function mappedLibs(c: Client, usedDefaultCollationFirst = true): Promise<Mapped> {
  if (usedDefaultCollationFirst) await tryq(c, "select 'a' < 'b'");
  const r = await tryq(
    c,
    `select distinct regexp_replace(l, '^.* ', '') p
     from regexp_split_to_table(pg_read_file('/proc/self/maps'), E'\\n') l
     where l ~ '/' order by 1`,
  );
  if (!r.ok) return { libc: `ERR ${r.err}`, localeData: "", icu: "", otherGlibcInStore: "" };
  const paths = r.rows.map((x) => String(x.p));
  const pick = (re: RegExp) => paths.filter((p) => re.test(p));
  const short = (a: string[]) =>
    a
      .map((p) => p.replace(/^\/nix\/store\/[a-z0-9]{32}-/, "/nix/store/<hash>-"))
      .filter((p, i, arr) => arr.indexOf(p) === i)
      .join(" ; ");
  const libc = pick(/\/(libc\.so\.6|libc-[0-9.]+\.so)$/);
  const loc = pick(/(locale-archive|\/LC_COLLATE)$/);
  const icu = pick(/libicui18n/);
  return {
    libc: short(libc) || "(none mapped)",
    localeData: short(loc) || "(none mapped: C or builtin locale only)",
    icu: short(icu) || "(none)",
    otherGlibcInStore: "",
  };
}

/**
 * Each statement runs on its OWN new connection, and the warnings counted are
 * those raised after the connection was established: the database-level
 * warning arrives at connect time and is reported separately, and a collation
 * warning is raised once per backend (the first use), so a shared connection
 * would show it on whichever statement came first.
 */
export async function warningsPerStatement(rig: Rig, db: string, stmts: [string, string][]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const [label, sql] of stmts) {
    const k = await rig.client(db);
    const from = k.mark();
    const t = await tryq(k.c, sql);
    const w = k.since(from);
    await k.c.end();
    out[label] = `${t.ok ? "ok" : `ERR ${t.code}`}; warnings after connect: ${w.length}${w.length ? ` (${w.map((x) => x.split(" | ")[0]).join(" / ")})` : ""}`;
  }
  return out;
}
