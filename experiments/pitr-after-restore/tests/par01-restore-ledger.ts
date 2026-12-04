/**
 * PAR01 - after a PITR restore, which restore points can still be selected, and
 * which writes survive a second restore?
 *
 * Question: restore-pitr accepted a target and the database went back to it.
 * The platform's recoverable window, read from `GET database/backups`, was
 * recorded before. After the restore, is a target on the part of the OLD
 * timeline that the restore discarded (later than the first target, earlier than
 * the restore call) still selectable, and what does a restore to it bring back?
 * Is a target before the first target selectable? One project, one ledger.
 *
 * What is already recorded, and not re-measured here as a finding:
 *  - RP02 (control restores), RP08 R29/R30 (cycles), RP10c: restore-pitr to a
 *    target, then a later restore to an instant AFTER the first restore, was
 *    accepted; each restore after the first started from a base backup whose
 *    redo LSN sat 2 segments past the previous restore's stop LSN, on timeline
 *    2 (RP08 R29 2, R30 2). "Nothing here picked an earlier backup or target."
 *  - RP02 R6 / RP10c: a write after the target is gone after the restore.
 *  - RP01 / RP04: `backups/restore {id}` (an earlier daily backup) answers 400
 *    "This endpoint is unavailable at the moment" on Pro and Team, and with
 *    pitr_7 the backups listing is empty (the window is in
 *    `physical_backup_data`), so restoring an earlier daily backup cannot be
 *    driven here; the first restore is a PITR restore.
 *
 * Shape (Micro by default, pitr_7; RP10a: pitr_7 on Micro answered 200):
 *   PAR01a  project, pitr_7, window ready, `par_marker` (label, database-clock
 *           unix), window W0
 *   PAR01b  markers p1..p4 PVLAB_PAR_SPACING_S (30) apart; wait until the
 *           quoted window's upper bound passes p4 (the archiver's last archive
 *           time, RP06); window W1
 *   PAR01c  restore #1 to T1, between p2 and p3 (retried every 60 s, up to 20 min, while
 *           the target is after the quoted window): outcome, the status and a
 *           Data API read on one clock (`restore-paths/lib/restore-timeline.ts`, #232), the
 *           labels that survived, window W2, the timeline Postgres reports
 *   PAR01d  markers q1, q2 written after restore #1, window W3
 *   PAR01e+ one restore per arm in PVLAB_PAR_ARMS (default `gap,pre`; opt-in
 *           `post`), in that order, each a single call unless the target is past
 *           the quoted window:
 *             gap  target between p3 and p4 (after T1, written before restore
 *                  #1: exists only on the discarded part of the old timeline)
 *             pre  target between p1 and p2 (before T1, on the part both
 *                  timelines share)
 *             post target between q1 and q2 (on the new timeline; RP02 control
 *                  shape)
 *           A refusal is recorded verbatim with the range it quotes. An accepted
 *           restore is followed by the label read, the window, a new marker, and
 *           the next arm runs on whatever state that left; the ledger line says
 *           so. Arms are interpreted in order, not as independent trials.
 *   PAR01l  the ledger: one line per restore, in order
 *   PAR01z  teardown: pitr_7 removed, project deleted
 *
 * A refusal or a surprising survivor list is data. `fail` means a step could not
 * complete (no project, no markers, no read after a restore), not that the
 * platform did something unexpected.
 *
 * DESTRUCTIVE and BILLABLE: one Micro project and pitr_7 for about 45 to 90
 * minutes (README). Env: PVLAB_ORG_PRO (or PVLAB_PAR_ORG_ROLE), PVLAB_PAR_ARMS,
 * PVLAB_PAR_SPACING_S, PVLAB_PAR_COMPUTE (default: the platform's default size),
 * PVLAB_PAR_ARCHIVE_WAIT_MIN (20), PVLAB_PAR_KEEP=1.
 */
import { mgmt } from "../../../harness/src/mgmt";
import { sql } from "../../../harness/src/platform";
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import {
  applyPitr7,
  archiverLine,
  backups,
  createProject,
  deleteProject,
  errText,
  randomPassword,
  recoveryLogLines,
  restReadProbe,
  sleep,
  subjectOf,
  waitPitrReady,
  waitProjectStatus,
  type Subject,
} from "../../restore-paths/lib/rp";
import { awaitRestoreSettled, readProjectStatus, recordTimeline, SETTLE_MS, STATUS_EVERY_MS, timelineMeasurements } from "../../restore-paths/lib/restore-timeline";
import {
  MARKER_SQL,
  PREFIX,
  betweenLabels,
  ledgerLine,
  parseRange,
  pickTarget,
  placeTarget,
  postmasterStart,
  readLabels,
  survivorLine,
  survivors,
  timelineId,
  windowLine,
  windowMove,
  writeMarker,
  type LedgerRow,
  type Marker,
  type WindowView,
} from "../lib/par";

const ORG_ROLE = process.env.PVLAB_PAR_ORG_ROLE ?? "pro";
const ARMS = (process.env.PVLAB_PAR_ARMS ?? "gap,pre").split(",").map((s) => s.trim()).filter(Boolean);
const SPACING_S = Number(process.env.PVLAB_PAR_SPACING_S ?? 30);
const COMPUTE = process.env.PVLAB_PAR_COMPUTE || undefined;
const ARCHIVE_WAIT_MS = Number(process.env.PVLAB_PAR_ARCHIVE_WAIT_MIN ?? 20) * 60_000;
const ACCEPT_RETRY_MS = 20 * 60_000;
const RESTORE_WINDOW_MAX_MS = 15 * 60_000;
const KNOWN_ARMS = ["gap", "pre", "post"];

const mod: TestModule = {
  id: "PAR01",
  title: "PITR restore ledger: which targets stay selectable after a restore, and which markers survive a second restore",
  where: "local",
  requires: ["pat"],
  destructive: true,
  timeoutMs: 4 * 60 * 60_000,
  async run(ctx: Ctx): Promise<TestResult[]> {
    const out: TestResult[] = [];
    const push = (r: TestResult) => {
      out.push(r);
      ctx.log(`${r.id} ${r.status}${r.detail ? `: ${r.detail.slice(0, 300)}` : ""}`);
    };
    const org = ctx.orgs[ORG_ROLE];
    if (!org) return [{ id: "PAR01", title: this.title, status: "skip", detail: `PVLAB_ORG_${ORG_ROLE.toUpperCase()} not set` }];
    const bad = ARMS.filter((a) => !KNOWN_ARMS.includes(a));
    if (bad.length) return [{ id: "PAR01", title: this.title, status: "fail", detail: `unknown arm(s) ${bad.join(",")}; known: ${KNOWN_ARMS.join(",")}` }];
    const keep = process.env.PVLAB_PAR_KEEP === "1";
    const pw = randomPassword();
    let ref = "";
    let pitrOn = false;
    const written: Marker[] = [];
    const ledger: LedgerRow[] = [];

    try {
      /* ---- PAR01a ---- */
      const created = await createProject(ctx, org, `${PREFIX}${Date.now().toString(36)}`, pw, COMPUTE);
      ref = created.ref;
      if (!ref) return [{ id: "PAR01a", title: "create", status: "fail", detail: `HTTP ${created.status} ${created.text}` }];
      const healthy = await waitProjectStatus(ctx, ref, "ACTIVE_HEALTHY", 10 * 60_000);
      if (!healthy.ok) throw new Error(`not healthy: ${healthy.last}`);
      const s: Subject = await subjectOf(ctx, ref);
      const enable = await applyPitr7(ctx, ref);
      pitrOn = enable.status < 300;
      const ready = pitrOn ? await waitPitrReady(s, 30 * 60_000) : { enabledS: "never", windowS: "never" };
      const ddl = await sql(s.ctx, MARKER_SQL);
      const view = async (): Promise<WindowView> => {
        const b = await backups(s);
        return { earliest: b.windowEarliest, latest: b.windowLatest, pitr: b.pitr, physicalBackups: b.physicalIds.length };
      };
      const w0 = await view();
      push({
        id: "PAR01a",
        title: `project${COMPUTE ? ` (${COMPUTE})` : " (platform default size)"}, pitr_7, window, par_marker`,
        status: pitrOn && ddl.status === 201 && ready.windowS !== "never" ? "pass" : "fail",
        detail: `pitr_7 HTTP ${enable.status}; enabled after ${ready.enabledS} s, window populated after ${ready.windowS} s; par_marker HTTP ${ddl.status} ${ddl.error}; window W0 ${windowLine(w0)}`,
        measurements: { pitr_http: enable.status, pitr_enabled_s: ready.enabledS, window_populated_s: ready.windowS, window_w0: windowLine(w0) },
      });
      if (!pitrOn || ddl.status !== 201 || ready.windowS === "never") return out;
      await sleep(8_000); // PostgREST schema cache reload for the Data API probe

      const mark = async (label: string): Promise<Marker | null> => {
        const r = await writeMarker(s, label);
        if (r.unix === null) return null;
        const m = { label, unix: r.unix };
        written.push(m);
        return m;
      };
      const waitArchive = async (afterUnix: number): Promise<{ latest: number | null; waitedS: number }> => {
        const t0 = Date.now();
        let w = await view();
        while ((w.latest ?? 0) < afterUnix + 2 && Date.now() - t0 < ARCHIVE_WAIT_MS) {
          await sleep(15_000);
          w = await view();
        }
        return { latest: w.latest, waitedS: Math.round((Date.now() - t0) / 1000) };
      };

      /* ---- PAR01b: markers on the original timeline ---- */
      const pre: Marker[] = [];
      for (const l of ["p1", "p2", "p3", "p4"]) {
        const m = await mark(l);
        if (!m) return [...out, { id: "PAR01b", title: "pre-restore markers", status: "fail", detail: `marker ${l} could not be written` }];
        pre.push(m);
        if (l !== "p4") await sleep(SPACING_S * 1000);
      }
      const [p1, p2, p3, p4] = pre as [Marker, Marker, Marker, Marker];
      const arch1 = await waitArchive(p4.unix);
      const w1 = await view();
      const archLine = await archiverLine(s);
      push({
        id: "PAR01b",
        title: `markers p1..p4 ${SPACING_S} s apart; quoted window passes p4`,
        status: (w1.latest ?? 0) >= p4.unix ? "pass" : "fail",
        detail: `p1..p4 at ${pre.map((m) => Math.floor(m.unix)).join(", ")} (database clock); window upper bound passed p4 after ${arch1.waitedS} s; W1 ${windowLine(w1)}; archiver ${archLine.line}`,
        measurements: { spacing_s: SPACING_S, archive_wait_s: arch1.waitedS, window_w1: windowLine(w1), window_move_w0_w1_latest_s: windowMove(w0, w1).latest },
      });
      if ((w1.latest ?? 0) < p4.unix) return out;

      /* ---- one restore, measured ---- */
      const restoreOnce = async (id: string, arm: string, target: number): Promise<"ok" | "refused" | "broken"> => {
        const before = await view();
        const pmBefore = await postmasterStart(s);
        const between = betweenLabels(target, written);
        // The Data API read must be up before the call, or the series starts out failing (RP10).
        const probe = restReadProbe(s, "par_marker");
        let restBefore = "down";
        for (let i = 0; i < 12 && restBefore !== "up"; i++) {
          const pr = await probe.run();
          restBefore = pr.ok ? "up" : (pr.error ?? "down");
          if (!pr.ok) await sleep(5_000);
        }
        const rec = recordTimeline({ readStatus: () => readProjectStatus(ctx, ref), readProbe: probe });
        const tr = Date.now();
        const attempts: string[] = [];
        let http = 0;
        let body = "";
        let tAccepted = 0;
        let accepted = false;
        let windowEnd = "not restored";
        let samples: Awaited<ReturnType<typeof rec.stop>> = [];
        try {
          const call = () => mgmt(ctx, "POST", `/projects/${ref}/database/backups/restore-pitr`, { recovery_time_target_unix: target });
          let r = await call();
          attempts.push(`0s HTTP ${r.status} ${r.text.slice(0, 120)}`);
          // Retry only while the target is past the quoted window (the archive has not caught up, RP02c); a refusal of a past target is the answer.
          const late = (text: string) => {
            const q = parseRange(text);
            return placeTarget(target, q ? { earliest: q.earliest, latest: q.latest } : { earliest: null, latest: null }) === "after the window";
          };
          while ((r.status < 200 || r.status >= 300) && Date.now() - tr < ACCEPT_RETRY_MS && (r.throttled || r.status === 429 || late(r.text))) {
            await sleep(60_000);
            r = await call();
            attempts.push(`${Math.round((Date.now() - tr) / 1000)}s HTTP ${r.status} ${r.text.slice(0, 120)}`);
          }
          http = r.status;
          body = r.text.slice(0, 200);
          accepted = r.status >= 200 && r.status < 300;
          tAccepted = Date.now();
          if (accepted) windowEnd = await awaitRestoreSettled(rec, { originMs: tAccepted, settleMs: SETTLE_MS, maxMs: RESTORE_WINDOW_MAX_MS });
        } finally {
          samples = await rec.stop();
        }
        // ACTIVE_HEALTHY is not readiness (RP08 R27 2): read until the table answers.
        let labels: string[] | null = null;
        for (let i = 0; i < 30 && labels === null; i++) {
          labels = await readLabels(s);
          if (labels === null) await sleep(15_000);
        }
        const after = await view();
        const surv = survivors(labels ?? [], written.map((m) => m.label));
        const pmAfter = await postmasterStart(s);
        const tl = await timelineId(s);
        const logs = accepted ? await recoveryLogLines(s, 1) : "(no restore)";
        const placement = placeTarget(target, { earliest: before.earliest, latest: before.latest });
        const row: LedgerRow = {
          n: ledger.length + 1,
          arm,
          target,
          between: `${between.before} and ${between.after}`,
          placement,
          http,
          body: body.replace(/\s+/g, " "),
          attempts: attempts.length,
          windowBefore: windowLine(before),
          windowAfter: windowLine(after),
          survivors: labels === null ? "labels unreadable" : survivorLine(surv),
        };
        ledger.push(row);
        const tm = accepted ? timelineMeasurements(samples, tAccepted, { statusPollS: STATUS_EVERY_MS / 1000, statusUnread: rec.unreadStatus() }) : {};
        push({
          id,
          title: `restore-pitr to ${arm === "first" ? "T1 (between p2 and p3)" : `the ${arm} target (between ${between.before} and ${between.after})`}`,
          status: accepted && labels !== null ? "info" : accepted ? "fail" : "info",
          detail: ledgerLine(row) + `; postmaster ${pmBefore} -> ${pmAfter}; timeline ${tl}; settle window ${windowEnd}`,
          measurements: {
            arm,
            target_unix: target,
            target_between: `${between.before} and ${between.after}`,
            target_placement: placement,
            restore_http: http,
            restore_attempts: attempts.length,
            accepted: String(accepted),
            markers_kept: surv.kept.join(","),
            markers_lost: surv.lost.join(","),
            markers_unplanned: surv.unplanned.join(","),
            window_before: windowLine(before),
            window_after: windowLine(after),
            window_earliest_move_s: windowMove(before, after).earliest,
            window_latest_move_s: windowMove(before, after).latest,
            postmaster_changed: String(pmBefore !== pmAfter),
            timeline_id: tl,
            window_end: windowEnd,
            rest_read_before: restBefore.slice(0, 80),
            ...tm,
          },
          evidence: `attempts:\n${attempts.join("\n")}\nrecovery log lines: ${logs}`,
        });
        return !accepted ? "refused" : labels === null ? "broken" : "ok";
      };

      /* ---- PAR01c: restore #1 ---- */
      const t1 = pickTarget(p2.unix, p3.unix);
      if (t1 === null) return [...out, { id: "PAR01c", title: "restore #1", status: "fail", detail: `spacing ${SPACING_S} s leaves no whole second 3 s from both p2 and p3` }];
      const ok1 = await restoreOnce("PAR01c", "first", t1);
      if (ok1 !== "ok") return out;
      const w2 = await view();

      /* ---- PAR01d: writes on the new timeline ---- */
      const q: Marker[] = [];
      for (const l of ["q1", "q2"]) {
        const m = await mark(l);
        if (!m) return [...out, { id: "PAR01d", title: "post-restore markers", status: "fail", detail: `marker ${l} could not be written after restore #1` }];
        q.push(m);
        if (l !== "q2") await sleep(SPACING_S * 1000);
      }
      const [q1, q2] = q as [Marker, Marker];
      const arch2 = await waitArchive(q2.unix);
      const w3 = await view();
      push({
        id: "PAR01d",
        title: "markers q1, q2 on the post-restore timeline; window before and after",
        status: "info",
        detail: `q1, q2 at ${q.map((m) => Math.floor(m.unix)).join(", ")}; window upper bound passed q2 after ${arch2.waitedS} s; W2 (just after restore #1) ${windowLine(w2)}; W3 ${windowLine(w3)}; W1 was ${windowLine(w1)}`,
        measurements: {
          window_w2: windowLine(w2),
          window_w3: windowLine(w3),
          earliest_move_w1_w3_s: windowMove(w1, w3).earliest,
          latest_move_w1_w3_s: windowMove(w1, w3).latest,
          physical_backups_w3: w3.physicalBackups,
        },
      });

      /* ---- PAR01e...: the arms ---- */
      let letter = "e".charCodeAt(0);
      for (const arm of ARMS) {
        const t =
          arm === "gap" ? pickTarget(p3.unix, p4.unix) : arm === "pre" ? pickTarget(p1.unix, p2.unix) : pickTarget(q1.unix, q2.unix);
        const id = `PAR01${String.fromCharCode(letter++)}`;
        if (t === null) {
          push({ id, title: `arm ${arm}`, status: "fail", detail: `no whole-second target 3 s from both neighbours at spacing ${SPACING_S} s` });
          continue;
        }
        const res = await restoreOnce(id, arm, t);
        if (res === "broken") {
          push({ id: `${id}x`, title: `arm ${arm} left the project unreadable`, status: "fail", detail: "stopping: later arms would run on an unknown state" });
          break;
        }
        // A refusal changed nothing. After an accepted restore, a new marker shows the project takes writes again.
        if (res === "ok") await mark(`s${ledger.length}`);
      }

      push({
        id: "PAR01l",
        title: "the ledger, one line per restore, in order",
        status: "info",
        detail: ledger.map(ledgerLine).join(" || ").slice(0, 1800),
        measurements: { restores_run: ledger.length, restores_accepted: ledger.filter((r) => r.http === 200 || r.http === 201).length, labels_written: written.map((m) => m.label).join(",") },
        evidence: ledger.map(ledgerLine).join("\n"),
      });
    } catch (e) {
      push({ id: "PAR01x", title: "PAR01 aborted", status: "fail", detail: errText(e) });
    } finally {
      if (ref && !keep) {
        const rm = pitrOn ? (await mgmt(ctx, "DELETE", `/projects/${ref}/billing/addons/pitr_7`).catch(() => ({ status: -1 }))).status : "-";
        const del = await deleteProject(ctx, ref);
        push({ id: "PAR01z", title: "teardown", status: del >= 200 && del < 300 ? "info" : "fail", detail: `DELETE pitr_7 HTTP ${rm}; DELETE project HTTP ${del}` });
      } else if (ref) {
        push({ id: "PAR01z", title: "teardown", status: "info", detail: "PVLAB_PAR_KEEP=1: project and pitr_7 left in place; delete par-* by hand (make sweep)" });
      }
    }
    return out;
  },
};

export default mod;
