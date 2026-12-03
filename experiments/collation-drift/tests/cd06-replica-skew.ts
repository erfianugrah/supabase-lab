/**
 * CD06 - a physical replica on a newer image than its primary. The support
 * pattern: the replica reports a collation version mismatch the primary does
 * not, and someone proposes ALTER DATABASE ... REFRESH COLLATION VERSION.
 *
 * Arm deb12-deb13 (Debian 12 primary, Debian 13 standby; glibc 2.36 / ICU 72
 * against glibc 2.41 / ICU 76). Steps, per database provider where noted:
 *
 *   1. primary on the A image: fixture built (600 rows per prefix group);
 *   2. standby on the B image from `pg_basebackup -R -X stream` of that
 *      primary, over a private docker network;
 *   3. standby: the connect warning, recorded against computed version,
 *      pg_is_in_recovery(), the CD02 consequences (index path, sequential
 *      path, amcheck), and what ALTER DATABASE ... REFRESH COLLATION VERSION
 *      answers there;
 *   4. primary (A image): the same connection and versions, then REINDEX of
 *      t_bt and t_expl and ALTER DATABASE ... REFRESH on the primary, wait
 *      for the standby to replay them, and the standby's consequences and
 *      warning again;
 *   5. primary stopped and restarted on the B image (same data directory),
 *      standby left running; on the primary: warning, consequences, REINDEX,
 *      REFRESH; wait for replay; the standby's consequences and warning.
 *
 * Pass band: step 3 shows the mismatch warning on the standby and none on the
 * primary; step 4 leaves the standby's wrong index results unchanged (the
 * rebuilt index is built in the A library's order and replicated as such);
 * step 5 clears them on both. A deviation is recorded as `fail`. Whether step
 * 3 shows wrong results depends on the library change, so for a database where
 * no group changed side (libc here) wrongness is recorded and not required.
 *
 * Not measured here: logical replication; a standby on an older image than
 * its primary; replication lag under load; Supabase's own replica machinery;
 * restart_lsn or slot behaviour.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { ARMS, NET, PORT, Rig, SBY, SRV, outcome, skipReason, sleep, tryq, one, password, type Arm } from "../lib/rig";
import { $ } from "bun";
import { DB, PROVIDERS, buildFixture, createDatabases, flippedGroups, measure, versions, type Provider } from "../lib/drift";

const ID = "CD06";
const ROWS = 600;

const wrong = (r: Record<string, string | number>, t: string) =>
  `viol ${r[`${t}_order_violations_via_index`]}, missed ${r[`${t}_point_lookups_missed_via_index`]}, amcheck ${String(r[`${t}_bt_index_check_t_bt`] ?? "").slice(0, 12)}`;

async function waitReplay(rig: Rig, db: string, standbyPort: number): Promise<string> {
  const lsn = await rig.withClient(db, async (k) => String(await one(k.c, "select pg_current_wal_lsn()")));
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const ok = await rig.withClient(db, async (k) => one<boolean>(k.c, "select coalesce(pg_last_wal_replay_lsn() >= $1::pg_lsn, false)", [lsn]), { port: standbyPort });
    if (ok) return lsn;
    await sleep(500);
  }
  return `${lsn} (replay not reached in 60 s)`;
}

async function run(arm: Arm): Promise<TestResult> {
  const m: Record<string, string | number> = {};
  const dev: string[] = [];
  const SBY_PORT = PORT + 1;
  m.primary_image = arm.a.label;
  m.standby_image = arm.b.label;
  const rig = new Rig(arm);
  await rig.create();
  try {
    await $`docker network create ${NET}`.quiet();
    // 1. primary on A
    await rig.start(arm.a, [], ["--network", NET]);
    await rig.withClient("postgres", (k) => createDatabases(k.c));
    for (const p of PROVIDERS) await rig.withClient(DB[p], (k) => buildFixture(k.c, p, ROWS));
    await rig.exec(["sh", "-c", "echo 'host replication all all scram-sha-256' >> \"$PGDATA/pg_hba.conf\""], SRV, "postgres");
    await rig.withClient("postgres", (k) => tryq(k.c, "select pg_reload_conf()"));

    // 2. standby on B from a base backup
    const script =
      `set -e; gosu postgres pg_basebackup -h ${SRV} -U postgres -D /var/lib/postgresql/data -R -X stream -c fast; ` +
      `exec docker-entrypoint.sh postgres -c listen_addresses='*' -c log_min_messages=warning`;
    await $`docker run -d --name ${SBY} --memory 1g --network ${NET} -p ${`127.0.0.1:${SBY_PORT}:5432`} -v /var/lib/postgresql/data -e PGPASSWORD --entrypoint bash ${arm.b.ref} -c ${script}`
      .env({ ...process.env, PGPASSWORD: password() })
      .quiet();
    await rig.waitReady(arm.b, SBY_PORT, SBY);
    m.standby_in_recovery = await rig.withClient("postgres", (k) => one<string>(k.c, "select pg_is_in_recovery()::text"), { port: SBY_PORT });

    // 3. standby as built
    const st: Record<Provider, Record<string, string | number>> = { libc: {}, icu: {} };
    for (const p of PROVIDERS) {
      const k = await rig.client(DB[p], { port: SBY_PORT });
      m[`${p}_standby_connect_warning`] = k.notices.join(" || ") || "(none)";
      const v = await versions(k.c, p);
      m[`${p}_standby_recorded`] = v.recorded;
      m[`${p}_standby_computed`] = v.actual;
      m[`${p}_standby_groups_changed_side`] = (await flippedGroups(k.c, p)).join(" ") || "(none)";
      st[p] = await measure(k.c, p, "s3");
      m[`${p}_standby_wrongness_initial`] = wrong(st[p], "s3");
      m[`${p}_standby_bt_index_parent_check`] = String(st[p].s3_bt_index_parent_check_t_bt ?? "").slice(0, 90);
      m[`${p}_standby_refresh_attempt`] = outcome(await tryq(k.c, `alter database ${DB[p]} refresh collation version`));
      await k.c.end();
      const pk = await rig.client(DB[p]);
      m[`${p}_primary_connect_warning`] = pk.notices.join(" || ") || "(none)";
      const pv = await versions(pk.c, p);
      m[`${p}_primary_recorded_computed`] = `${pv.recorded} / ${pv.actual}`;
      await pk.c.end();
      if (v.recorded !== v.actual && !k.notices.some((n) => n.includes("version mismatch"))) dev.push(`${p}: standby versions differ but no warning`);
      if (pk.notices.length) dev.push(`${p}: warning on the A-image primary`);
    }

    // 4. maintenance on the A-image primary
    for (const p of PROVIDERS) {
      await rig.withClient(DB[p], async (k) => {
        m[`${p}_primary_a_reindex`] = outcome(await tryq(k.c, "reindex index t_bt")) + " / " + outcome(await tryq(k.c, "reindex index t_expl"));
        m[`${p}_primary_a_refresh`] = outcome(await tryq(k.c, `alter database ${DB[p]} refresh collation version`));
      });
    }
    m.replay_after_a_maintenance = await waitReplay(rig, "postgres", SBY_PORT);
    for (const p of PROVIDERS) {
      const k = await rig.client(DB[p], { port: SBY_PORT });
      m[`${p}_standby_connect_warning_after_a_maintenance`] = k.notices.join(" || ") || "(none)";
      const r = await measure(k.c, p, "s4");
      m[`${p}_standby_wrongness_after_a_maintenance`] = wrong(r, "s4");
      if (wrong(st[p], "s3") !== wrong(r, "s4")) dev.push(`${p}: standby results changed after maintenance on the A primary (${wrong(st[p], "s3")} -> ${wrong(r, "s4")})`);
      await k.c.end();
    }

    // 5. primary moved to the B image, then repaired
    await rig.stop(SRV);
    await rig.start(arm.b, [], ["--network", NET]);
    for (const p of PROVIDERS) {
      const k = await rig.client(DB[p]);
      m[`${p}_primary_b_connect_warning`] = k.notices.join(" || ") || "(none)";
      m[`${p}_primary_b_wrongness`] = wrong(await measure(k.c, p, "p5"), "p5");
      m[`${p}_primary_b_reindex`] = outcome(await tryq(k.c, "reindex index t_bt")) + " / " + outcome(await tryq(k.c, "reindex index t_expl"));
      m[`${p}_primary_b_refresh`] = outcome(await tryq(k.c, `alter database ${DB[p]} refresh collation version`));
      await k.c.end();
    }
    m.replay_after_b_maintenance = await waitReplay(rig, "postgres", SBY_PORT);
    for (const p of PROVIDERS) {
      const k = await rig.client(DB[p], { port: SBY_PORT });
      m[`${p}_standby_connect_warning_after_b_maintenance`] = k.notices.join(" || ") || "(none)";
      const v = await versions(k.c, p);
      m[`${p}_standby_recorded_after_b_maintenance`] = v.recorded;
      const r = await measure(k.c, p, "s5");
      m[`${p}_standby_wrongness_after_b_maintenance`] = wrong(r, "s5");
      if (v.recorded !== v.actual) dev.push(`${p}: standby recorded ${v.recorded} != computed ${v.actual} after the primary's REFRESH replicated`);
      if (!/^viol 0, missed 0, amcheck ok$/.test(wrong(r, "s5"))) dev.push(`${p}: standby still wrong after REINDEX on the B primary (${wrong(r, "s5")})`);
      await k.c.end();
    }
  } finally {
    await rig.destroy();
  }
  return {
    id: `${ID}-${arm.id}`,
    title: `Replica on a newer image than its primary (${arm.title})`,
    status: dev.length ? "fail" : "pass",
    detail: dev.length ? `deviations: ${dev.join("; ")}` : "mismatch on the standby only; maintenance on the A primary did not help; moving the primary to B and repairing there did",
    measurements: m,
  };
}

const mod: TestModule = {
  id: ID,
  title: "Physical replica on a newer image than its primary",
  where: "local",
  requires: [],
  destructive: true,
  async run(_ctx: Ctx): Promise<TestResult[]> {
    const why = await skipReason();
    if (why) return [{ id: ID, title: this.title, status: "skip", detail: why }];
    const arm = ARMS.find((a) => a.id === "deb12-deb13") as Arm;
    try {
      return [await run(arm)];
    } catch (e) {
      return [{ id: `${ID}-${arm.id}`, title: this.title, status: "fail", detail: `threw: ${(e as Error).message}` }];
    }
  },
};

export default mod;
