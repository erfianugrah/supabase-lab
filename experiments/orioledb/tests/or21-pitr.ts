/**
 * OR21 - a point-in-time-recovery analogue for an OrioleDB table, in local
 * Docker. OR09 recorded that the hosted PITR add-on refused an OrioleDB project
 * (alpha image) and no restore of an OrioleDB table was ever attempted. The
 * image ships a WAL-G wrapper (`admin-mgr wal-push`) with its settings commented
 * out in `wal-g.conf`, and WAL-G needs object storage, so this module uses what
 * plain Postgres offers: `archive_command` copying segments into a Docker volume
 * (set with `-c` flags, which override the include files), `pg_basebackup`, and
 * a second container started from the copy with `restore_command` and
 * `recovery_target_time`. That measures whether OrioleDB data is recoverable
 * from a base backup plus WAL to a target time. It does not measure the hosted
 * PITR product, WAL-G, or the platform's restore-to-new flow.
 *
 * The image's `pg_hba.conf` has no `replication` line; the primary container
 * appends `local replication all trust` to its own copy before it starts.
 *
 *   OR21a  build
 *   OR21b  base backup: `pg_basebackup -X stream -c fast` run inside the primary
 *          (outcome, output tail, size); seed row in `or21_o` (USING orioledb)
 *          and `or21_h` (USING heap) written before it
 *   OR21c  marker rows A (ids 1-5) committed, target time T taken 1.5 s later,
 *          marker rows B (ids 11-15) committed 1.5 s after T, WAL switched, wait
 *          up to 90 s for the archiver to hold the last segment; archiver counters
 *   OR21d  restore: a second container whose data directory is the copy of the
 *          base backup, `recovery.signal`, `recovery_target_time = T`,
 *          `recovery_target_action = promote`; seconds until it answers; rows per
 *          marker in each table; recovery log lines
 *
 * Expected: both tables hold the seed row and A and not B. A failure at any step
 * is the result (an error from pg_basebackup on an OrioleDB cluster, recovery that
 * ends without the target, an OrioleDB table that lacks A).
 *
 * Not settled: recovery with no target (to the end of WAL), a base backup taken
 * under write load, WAL-G, a hosted restore, incremental backups.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { Node, ensureOrioleExt, imageInfo, rndPw, skipReason, walAtLeast, waitFor, withNodes } from "../lib/local-rig";

const ID = "OR21";
const TITLE = "Base backup + archived WAL restored to a target time, OrioleDB table and heap control";
const VOL = "lab155-or21-arch";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const PRI_PREP = `mkdir -p /wal-archive && chown postgres:postgres /wal-archive && chmod 700 /wal-archive
echo 'local replication all trust' >> /etc/postgresql/pg_hba.conf`;

const RESTORE_PREP = `set -e
mkdir -p /var/lib/postgresql/data
cp -a /wal-archive/base/. /var/lib/postgresql/data/
touch /var/lib/postgresql/data/recovery.signal
chown -R postgres:postgres /var/lib/postgresql/data
chmod 700 /var/lib/postgresql/data`;

const mod: TestModule = {
  id: ID,
  title: TITLE,
  where: "local",
  requires: [],
  destructive: true,
  timeoutMs: 30 * 60_000,
  async run(_ctx: Ctx): Promise<TestResult[]> {
    const why = await skipReason();
    if (why) return [{ id: ID, title: TITLE, status: "skip", detail: why }];
    const pw = rndPw();
    const pri = new Node(
      {
        name: "lab155-or21-pri",
        port: 55522,
        volumes: [`${VOL}:/wal-archive`],
        prep: PRI_PREP,
        settings: { archive_mode: "on", archive_command: "test ! -f /wal-archive/%f && cp %p /wal-archive/%f", archive_timeout: "10", max_wal_senders: "10" },
      },
      pw,
    );
    const out: TestResult[] = [];
    let target = "";
    let restore: Node | undefined;
    try {
      await withNodes({ volumes: [VOL], nodes: [pri] }, async () => {
        const s = await pri.session();
        try {
          out.push({ id: `${ID}a`, title: `${TITLE}: build`, status: "info", measurements: { ...(await imageInfo(s)), extension: await ensureOrioleExt(s), archive_mode: await s.one("show archive_mode"), archive_command: await s.one("show archive_command"), wal_level: await s.one("show wal_level") } });
          await s.c.query("create table public.or21_o (id int primary key, tag text) using orioledb");
          await s.c.query("create table public.or21_h (id int primary key, tag text) using heap");
          for (const t of ["or21_o", "or21_h"]) await s.c.query(`insert into public.${t} values (0, 'seed')`);
          await s.q("checkpoint");

          const bb = await pri.sh("pg_basebackup -h /var/run/postgresql -U supabase_admin -D /wal-archive/base -X stream -c fast 2>&1; echo exit=$?");
          const size = await pri.sh("du -sm /wal-archive/base | cut -f1");
          const bbOk = /exit=0\s*$/.test(bb.out);
          out.push({
            id: `${ID}b`,
            title: `${TITLE}: base backup`,
            status: bbOk ? "info" : "fail",
            detail: bbOk ? `pg_basebackup ok, ${size.out} MB` : `pg_basebackup failed: ${bb.out.slice(-300)}`,
            measurements: { outcome: bbOk ? "ok" : "failed", size_mb: size.out, tail: bb.out.slice(-200) },
          });
          if (!bbOk) return;

          for (const t of ["or21_o", "or21_h"]) await s.c.query(`insert into public.${t} select g, 'A' from generate_series(1, 5) g`);
          await sleep(1500);
          target = await s.one("select to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS.US') || '+00'");
          await sleep(1500);
          for (const t of ["or21_o", "or21_h"]) await s.c.query(`insert into public.${t} select g, 'B' from generate_series(11, 15) g`);
          const seg = await s.one("select pg_walfile_name(pg_switch_wal())");
          const arch = await waitFor(async () => {
            const r = await s.q("select last_archived_wal from pg_stat_archiver");
            return walAtLeast(r.rows[0]?.last_archived_wal as string | undefined, seg) ? true : undefined;
          }, 90_000, 1000);
          const st = await s.q("select archived_count, failed_count, last_failed_wal from pg_stat_archiver");
          const files = await pri.sh("ls /wal-archive | wc -l");
          out.push({
            id: `${ID}c`,
            title: `${TITLE}: markers and WAL archive`,
            status: arch.ok ? "info" : "fail",
            detail: arch.ok ? `target time ${target}; last segment ${seg} archived after ${Math.round(arch.ms / 100) / 10} s` : `segment ${seg} not archived within 90 s`,
            measurements: { target_time: target, switched_segment: seg, archived: String(arch.ok), archived_count: String(st.rows[0]?.archived_count ?? "?"), failed_count: String(st.rows[0]?.failed_count ?? "?"), archive_dir_entries: files.out },
          });
          if (!arch.ok) return;
          await pri.stop();

          restore = new Node(
            {
              name: "lab155-or21-restore",
              port: 55523,
              volumes: [`${VOL}:/wal-archive:ro`],
              prep: RESTORE_PREP,
              settings: { restore_command: "cp /wal-archive/%f %p", recovery_target_time: target, recovery_target_action: "promote", archive_mode: "off" },
            },
            pw,
          );
          const t0 = Date.now();
          try {
            await restore.up();
          } catch (e) {
            out.push({ id: `${ID}d`, title: `${TITLE}: restore`, status: "fail", detail: `restore container did not come up: ${(e as Error).message.slice(0, 400)}`, evidence: (await restore.logs(40)).slice(0, 1500) });
            return;
          }
          const secs = Math.round((Date.now() - t0) / 100) / 10;
          const r = await restore.session();
          try {
            const m: Record<string, string | number> = { restore_seconds: secs, in_recovery: await r.one("select pg_is_in_recovery()::text"), orioledb_version: await r.one("select orioledb_version()") };
            const ok: Record<string, boolean> = {};
            for (const t of ["or21_o", "or21_h"]) {
              const rows = await r.one(`select string_agg(id::text || tag, ',' order by id) from public.${t}`);
              m[`${t}_rows`] = rows;
              ok[t] = /(^|,)5A(,|$)/.test(rows) && /(^|,)0seed(,|$)/.test(rows) && !/B/.test(rows);
              m[`${t}_has_A_and_no_B`] = String(ok[t]);
            }
            const lines = await restore.logMatches(/recovery|restored log file|consistent|target|promot|redo/i, 10);
            out.push({
              id: `${ID}d`,
              title: `${TITLE}: restore to ${target}`,
              status: ok.or21_o && ok.or21_h ? "pass" : "fail",
              detail: `OrioleDB table rows: ${m.or21_o_rows}; heap rows: ${m.or21_h_rows}; target ${target}`,
              measurements: m,
              evidence: lines.join("\n").slice(0, 2500),
            });
          } finally {
            await r.end();
          }
        } finally {
          await s.end();
          await restore?.down(); // before withNodes removes the archive volume it mounts
        }
      });
    } catch (e) {
      out.push({ id: `${ID}-error`, title: TITLE, status: "fail", detail: (e as Error).message.slice(0, 400) });
    } finally {
      await restore?.down();
    }
    return out;
  },
};

export default mod;
