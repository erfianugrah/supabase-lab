/**
 * CB07 - when a pg_cron job is still running at its next scheduled time, is the
 * next run queued (started when the first ends), skipped, or run alongside?
 *
 * The pg_cron README says pg_cron runs at most one instance of a job at a time
 * and a second run due before the first finishes is queued. Two jobs, read
 * from cron.job_run_details plus pg_stat_activity sampled every 2 s:
 *
 *   CB07a  '* * * * *' running pg_sleep(75): each run outlasts the period.
 *          Queued -> back-to-back starts about 75 s apart; skipped -> 120 s;
 *          concurrent -> 60 s with two sleepers at once.
 *   CB07b  interval '10 seconds' running pg_sleep(25).
 *
 * Measured per job over WINDOW_S: run start gaps, the gap from one run's end to
 * the next start, peak concurrent sleepers, and how many runs the schedule
 * would have fired against how many ran.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types.js";
import { ensureProject, runs, schedule, skipWithout, sleep, sql, unschedule, type RunRow } from "../lib/cb.js";

const WINDOW_S = Number(process.env.PVLAB_CB07_WINDOW_S || 330);

interface Arm { name: string; spec: string; sleepS: number; periodS: number }

function summarise(rs: RunRow[], arm: Arm, t0: number, t1: number) {
  const done = rs.filter((r) => r.startMs > 0);
  const starts = done.map((r) => r.startMs);
  const gaps = starts.slice(1).map((s, i) => Math.round((s - starts[i]!) / 100) / 10);
  const endToStart = done.slice(1).map((r, i) => (done[i]!.endMs > 0 ? Math.round((r.startMs - done[i]!.endMs) / 100) / 10 : -1));
  let overlap = 0;
  for (let i = 1; i < done.length; i++) if (done[i - 1]!.endMs > 0 && done[i]!.startMs < done[i - 1]!.endMs) overlap++;
  const due = Math.floor((t1 - t0) / 1000 / arm.periodS);
  return { runs: done.length, due, gaps, endToStart, overlap, statuses: [...new Set(done.map((r) => r.status))].join(",") };
}

const mod: TestModule = {
  id: "CB07",
  title: "pg_cron job still running at its next scheduled time: queued, skipped or concurrent",
  where: "local",
  requires: ["pat"],
  destructive: true,
  async run(ctx: Ctx): Promise<TestResult[]> {
    const skip = skipWithout(ctx, "CB07", this.title);
    if (skip) return skip;
    const { ref } = await ensureProject(ctx);
    const arms: Arm[] = [
      { name: "cb07-minute", spec: "* * * * *", sleepS: 75, periodS: 60 },
      { name: "cb07-10s", spec: "10 seconds", sleepS: 25, periodS: 10 },
    ];
    for (const a of arms) await unschedule(ctx, ref, a.name);
    const t0 = Date.now();
    const ids: number[] = [];
    for (const a of arms) ids.push((await schedule(ctx, ref, a.name, a.spec, `select pg_sleep(${a.sleepS})`)).jobid);
    const peak: Record<number, number> = { 75: 0, 25: 0 };
    while (Date.now() - t0 < WINDOW_S * 1000) {
      const r = await sql(ctx, ref, `select query, count(*)::int as n from pg_stat_activity where state = 'active' and query in ('select pg_sleep(75)','select pg_sleep(25)') group by 1`, 15_000);
      for (const row of r.rows) { const s = String(row.query).includes("75") ? 75 : 25; peak[s] = Math.max(peak[s]!, Number(row.n)); }
      await sleep(2_000);
    }
    const t1 = Date.now();
    for (const a of arms) await unschedule(ctx, ref, a.name);
    await sleep(80_000); // let a run in progress finish and record its end_time
    const out: TestResult[] = [];
    for (const [i, a] of arms.entries()) {
      const s = summarise(await runs(ctx, ref, ids[i]!), a, t0, t1);
      const verdict = s.overlap > 0 || peak[a.sleepS]! > 1 ? "concurrent" : s.endToStart.length && s.endToStart.every((g) => g >= 0 && g < 2) ? "queued (next starts as the previous ends)" : "skipped or other (see gaps)";
      out.push({
        id: i === 0 ? "CB07a" : "CB07b",
        title: `CB07${i === 0 ? "a" : "b"}: '${a.spec}' running pg_sleep(${a.sleepS})`,
        status: "info",
        detail: `${verdict}. ${s.runs} runs started in ${Math.round((t1 - t0) / 1000)} s against ${s.due} schedule points; start gaps ${s.gaps.join(", ")} s; previous end to next start ${s.endToStart.join(", ")} s; overlapping runs ${s.overlap}; peak concurrent sleepers ${peak[a.sleepS]}; statuses ${s.statuses}.`,
        measurements: { verdict, runs_started: s.runs, schedule_points: s.due, start_gaps_s: s.gaps.join(","), end_to_next_start_s: s.endToStart.join(","), overlapping_runs: s.overlap, peak_concurrent: peak[a.sleepS]!, statuses: s.statuses },
      });
    }
    return out;
  },
};
export default mod;
