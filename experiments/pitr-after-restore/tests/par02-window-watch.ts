/**
 * PAR02 - the recoverable window over time, read endpoints only.
 *
 * Watches one project that already exists (PVLAB_PEER_PAR_SUBJECT=<ref>): every
 * PVLAB_PAR_EVERY_S (60) for PVLAB_PAR_WATCH_MIN (30) it reads `GET
 * database/backups` and `GET /projects/{ref}`. Nothing is written and nothing is
 * restored, so this module is not destructive and costs nothing beyond the
 * project it watches. It answers what PAR01 cannot afford to wait for:
 *
 *  - how the window's two ends move while nothing happens (RP06: the upper bound
 *    is the archiver's last archive time, 1 to 107 s old under a light writer, up
 *    to 752 s idle; this reads the same on a project of the owner's choosing);
 *  - how the ends moved across a restore the owner performs by hand or that
 *    PAR01 ran with PVLAB_PAR_KEEP=1 (start the watch, then restore: the
 *    earliest end and the physical-backup count are the columns that show
 *    whether the platform keeps the pre-restore history);
 *  - the project status through it (a restore shows as RESTORING).
 *
 * Self-skips without the peer. Runs from `make watch`.
 */
import { mgmt } from "../../../harness/src/mgmt";
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { sleep } from "../../restore-paths/lib/rp";
import { summariseWindows, windowLine, type WindowSample, type WindowView } from "../lib/par";

const EVERY_S = Number(process.env.PVLAB_PAR_EVERY_S ?? 60);
const WATCH_MIN = Number(process.env.PVLAB_PAR_WATCH_MIN ?? 30);
const MAX_EVIDENCE_LINES = 240;

const mod: TestModule = {
  id: "PAR02",
  title: "Recoverable window and project status watched over time (read endpoints only)",
  where: "local",
  requires: ["pat", "peer"],
  async run(ctx: Ctx): Promise<TestResult[]> {
    const ref = ctx.peers.par_subject ?? "";
    if (!ref) return [{ id: "PAR02", title: this.title, status: "skip", detail: "PVLAB_PEER_PAR_SUBJECT not set" }];
    const samples: WindowSample[] = [];
    const statuses: string[] = [];
    const lines: string[] = [];
    let http: number | string = "none";
    let meta = { walg: "?", pitr: "?", region: "?" };
    const t0 = Date.now();
    while (Date.now() - t0 < WATCH_MIN * 60_000) {
      const at = Math.floor(Date.now() / 1000);
      const b = await mgmt(ctx, "GET", `/projects/${ref}/database/backups`).catch(() => null);
      const p = await mgmt(ctx, "GET", `/projects/${ref}`).catch(() => null);
      http = b?.status ?? 0;
      const j = (b?.json ?? {}) as {
        walg_enabled?: boolean;
        pitr_enabled?: boolean;
        region?: string;
        backups?: { is_physical_backup: boolean; status: string }[];
        physical_backup_data?: { earliest_physical_backup_date_unix?: number; latest_physical_backup_date_unix?: number };
      };
      const view: WindowView = {
        earliest: j.physical_backup_data?.earliest_physical_backup_date_unix ?? null,
        latest: j.physical_backup_data?.latest_physical_backup_date_unix ?? null,
        pitr: Boolean(j.pitr_enabled),
        physicalBackups: (j.backups ?? []).filter((x) => x.is_physical_backup && x.status === "COMPLETED").length,
      };
      meta = { walg: String(j.walg_enabled ?? "?"), pitr: String(j.pitr_enabled ?? "?"), region: String(j.region ?? "?") };
      if (b?.status === 200) samples.push({ atUnix: at, view });
      const st = String((p?.json as { status?: string } | undefined)?.status ?? `HTTP ${p?.status ?? 0}`);
      if (statuses[statuses.length - 1] !== st) statuses.push(st);
      lines.push(`+${Math.round((Date.now() - t0) / 1000)}s backups HTTP ${b?.status ?? 0} ${windowLine(view)}; project ${st}`);
      await sleep(EVERY_S * 1000);
    }
    const sum = summariseWindows(samples);
    return [
      {
        id: "PAR02a",
        title: `window and status every ${EVERY_S} s for ${WATCH_MIN} min`,
        status: sum.quoted > 0 ? "info" : "fail",
        detail: `${sum.samples} reads, ${sum.quoted} quoted a window; earliest moved ${sum.earliestMoves} times, latest ${sum.latestMoves} times; upper bound age p50 ${sum.latestAgeP50} s, max ${sum.latestAgeMax} s; width ${sum.widthMin}..${sum.widthMax} s; most physical backups listed ${sum.physicalMax}; statuses ${statuses.join(" -> ")}; last backups HTTP ${http}; pitr ${meta.pitr}, walg ${meta.walg}`,
        measurements: {
          reads: sum.samples,
          reads_with_window: sum.quoted,
          earliest_moves: sum.earliestMoves,
          latest_moves: sum.latestMoves,
          latest_age_p50_s: sum.latestAgeP50,
          latest_age_max_s: sum.latestAgeMax,
          width_min_s: sum.widthMin,
          width_max_s: sum.widthMax,
          physical_backups_max: sum.physicalMax,
          statuses_seen: statuses.join(" -> "),
          pitr_enabled: meta.pitr,
        },
        evidence: lines.slice(0, MAX_EVIDENCE_LINES).join("\n"),
      },
    ];
  },
};

export default mod;
