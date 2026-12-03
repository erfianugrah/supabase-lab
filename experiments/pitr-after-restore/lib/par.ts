/**
 * Pure helpers and marker I/O for the pitr-after-restore modules.
 *
 * The experiment is a ledger: markers are written at known database-clock
 * instants, restore targets are chosen BETWEEN two of them, and after every
 * restore the markers that are still there are read back. Everything that
 * decides a target or compares two lists is pure and tested here; the writes
 * and reads go through the Management API SQL endpoint, the same path
 * restore-paths uses (`rp_marker`, `addMarker`).
 */
import { sql } from "../../../harness/src/platform";
import type { Subject } from "../../restore-paths/lib/rp";

export const PREFIX = "par-";

/* ---------- targets ---------- */

/** A marker: its label and the database clock (unix seconds, fractional) at the insert. */
export interface Marker {
  label: string;
  unix: number;
}

/**
 * A whole-second restore target strictly between two marker instants, at least
 * `marginS` from each. The target is a whole unix second and RP06/RP08 found
 * acknowledged rows within about 0.8 s before it missing, so a marker nearer
 * than that would make "kept" and "lost" a coin toss rather than a result.
 * Null when the gap is too narrow.
 */
export function pickTarget(prevUnix: number, nextUnix: number, marginS = 3): number | null {
  const lo = Math.ceil(prevUnix + marginS);
  const hi = Math.floor(nextUnix - marginS);
  if (hi < lo) return null;
  return Math.floor((lo + hi) / 2);
}

/** The labels either side of a target, from a list of markers in any order. */
export function betweenLabels(target: number, markers: Marker[]): { before: string; after: string } {
  const sorted = [...markers].sort((a, b) => a.unix - b.unix);
  const before = [...sorted].reverse().find((m) => m.unix <= target);
  const after = sorted.find((m) => m.unix > target);
  return { before: before?.label ?? "(none)", after: after?.label ?? "(none)" };
}

/* ---------- the platform's range ---------- */

/** "Recovery time target must be within range: <earliest> <= t <= <latest>" (RP02c), unix seconds. */
export function parseRange(text: string): { earliest: number; latest: number } | null {
  const m = /(\d{9,})\s*<=\s*t\s*<=\s*(\d{9,})/.exec(text);
  return m ? { earliest: Number(m[1]), latest: Number(m[2]) } : null;
}

export type Placement = "before the window" | "inside the window" | "after the window" | "no window quoted";

/** Where a target sits against the window `GET database/backups` (or a refusal) quoted. */
export function placeTarget(target: number, w: { earliest: number | null; latest: number | null }): Placement {
  if (w.earliest === null || w.latest === null) return "no window quoted";
  if (target < w.earliest) return "before the window";
  if (target > w.latest) return "after the window";
  return "inside the window";
}

export interface WindowView {
  earliest: number | null;
  latest: number | null;
  pitr: boolean;
  physicalBackups: number;
}

/** How the two ends moved between two readings, in seconds (positive = later); "n/a" when either reading lacks the end. */
export function windowMove(a: WindowView, b: WindowView): { earliest: number | "n/a"; latest: number | "n/a" } {
  return {
    earliest: a.earliest !== null && b.earliest !== null ? b.earliest - a.earliest : "n/a",
    latest: a.latest !== null && b.latest !== null ? b.latest - a.latest : "n/a",
  };
}

export const windowLine = (w: WindowView): string => `${w.earliest ?? "none"}..${w.latest ?? "none"} (pitr ${w.pitr}, ${w.physicalBackups} physical backups listed)`;

/* ---------- what survived ---------- */

export interface Survivors {
  kept: string[];
  lost: string[];
  /** Present although the plan did not expect the label to exist on this path (a write that came back from another timeline). */
  unplanned: string[];
}

/** Compare the labels present with the labels written so far (`written`), in write order. */
export function survivors(present: string[], written: string[]): Survivors {
  const have = new Set(present);
  const known = new Set(written);
  return {
    kept: written.filter((l) => have.has(l)),
    lost: written.filter((l) => !have.has(l)),
    unplanned: present.filter((l) => !known.has(l)),
  };
}

export const survivorLine = (s: Survivors): string => `kept [${s.kept.join(",") || "-"}] lost [${s.lost.join(",") || "-"}]${s.unplanned.length ? ` unplanned [${s.unplanned.join(",")}]` : ""}`;

/* ---------- ledger ---------- */

export interface LedgerRow {
  n: number;
  arm: string;
  target: number;
  between: string;
  placement: Placement;
  http: number | string;
  body: string;
  attempts: number;
  windowBefore: string;
  windowAfter: string;
  survivors: string;
}

export const ledgerLine = (r: LedgerRow): string =>
  `#${r.n} ${r.arm}: target ${r.target} (between ${r.between}; ${r.placement} quoted at the call ${r.windowBefore}) -> HTTP ${r.http} ${r.body.slice(0, 160)}${r.attempts > 1 ? ` after ${r.attempts} attempts` : ""}; window after ${r.windowAfter}; ${r.survivors}`;

/* ---------- marker I/O ---------- */

export const MARKER_SQL = `
create table if not exists public.par_marker (id serial primary key, label text not null, written_unix numeric not null);
grant select, insert on table public.par_marker to anon, authenticated, service_role;
grant usage, select on sequence public.par_marker_id_seq to service_role;
notify pgrst, 'reload schema';
`;

/** Insert one marker; returns the database clock it carries, or null with the error. */
export async function writeMarker(s: Subject, label: string): Promise<{ unix: number | null; error: string }> {
  const safe = label.replace(/[^a-z0-9_-]/gi, "");
  const r = await sql(s.ctx, `insert into public.par_marker(label, written_unix) values ('${safe}', extract(epoch from clock_timestamp())) returning written_unix::text as u`);
  if (r.status !== 201 || !r.rows[0]) return { unix: null, error: `HTTP ${r.status} ${r.error}`.slice(0, 160) };
  return { unix: Number(r.rows[0].u), error: "" };
}

/** Labels in the table, write order; null when the read failed (a restore is still settling). */
export async function readLabels(s: Subject): Promise<string[] | null> {
  const r = await sql(s.ctx, "select label from public.par_marker order by id");
  return r.status === 201 ? r.rows.map((x) => String(x.label)) : null;
}

export async function postmasterStart(s: Subject): Promise<string> {
  const r = await sql(s.ctx, "select extract(epoch from pg_postmaster_start_time())::bigint::text as t");
  return r.status === 201 && r.rows[0] ? String(r.rows[0].t) : "unreadable";
}

/** The timeline Postgres is on, when the role may read it; "unreadable" otherwise (the recovery log lines carry it too). */
export async function timelineId(s: Subject): Promise<string> {
  const r = await sql(s.ctx, "select timeline_id::text as t from pg_control_checkpoint()");
  return r.status === 201 && r.rows[0] ? String(r.rows[0].t) : `unreadable (HTTP ${r.status})`;
}

/* ---------- a window watched over time (PAR02) ---------- */

export interface WindowSample {
  /** Local clock when the read was made, unix seconds. */
  atUnix: number;
  view: WindowView;
}

export interface WindowSummary {
  samples: number;
  /** Readings in which the platform quoted both ends. */
  quoted: number;
  earliestMoves: number;
  latestMoves: number;
  /** Age of the upper bound at the read (read time minus latest), seconds: median and maximum. */
  latestAgeP50: number | "n/a";
  latestAgeMax: number | "n/a";
  widthMin: number | "n/a";
  widthMax: number | "n/a";
  physicalMax: number;
}

/** Counts how often each end moved and how stale the upper bound ran, from a series of readings. */
export function summariseWindows(samples: WindowSample[]): WindowSummary {
  const q = samples.filter((s) => s.view.earliest !== null && s.view.latest !== null);
  const moves = (pick: (v: WindowView) => number | null) => {
    let n = 0;
    let prev: number | null = null;
    for (const s of samples) {
      const x = pick(s.view);
      if (x !== null && prev !== null && x !== prev) n++;
      if (x !== null) prev = x;
    }
    return n;
  };
  const ages = q.map((s) => s.atUnix - (s.view.latest as number)).sort((a, b) => a - b);
  const widths = q.map((s) => (s.view.latest as number) - (s.view.earliest as number));
  return {
    samples: samples.length,
    quoted: q.length,
    earliestMoves: moves((v) => v.earliest),
    latestMoves: moves((v) => v.latest),
    latestAgeP50: ages.length ? Math.round(ages[Math.floor((ages.length - 1) / 2)] as number) : "n/a",
    latestAgeMax: ages.length ? Math.round(ages[ages.length - 1] as number) : "n/a",
    widthMin: widths.length ? Math.min(...widths) : "n/a",
    widthMax: widths.length ? Math.max(...widths) : "n/a",
    physicalMax: samples.reduce((m, s) => Math.max(m, s.view.physicalBackups), 0),
  };
}
