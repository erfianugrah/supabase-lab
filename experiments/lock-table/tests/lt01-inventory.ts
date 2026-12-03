/**
 * LT01 - what the images ship for the lock-table settings, whether changing
 * them needs a restart, and who may change them.
 *
 * Per image (supabase/postgres 17.6.1.178, 17.11.0.004, 15.14.1.178, stock postgres:17-alpine),
 * started with no settings under test:
 *   - pg_settings rows for max_locks_per_transaction, max_connections,
 *     max_prepared_transactions, max_pred_locks_per_transaction (and its
 *     per-relation / per-page companions), plus the three that enlarge
 *     MaxBackends: autovacuum_max_workers, max_worker_processes,
 *     max_wal_senders; each with source, context, boot_val
 *   - the image's postgresql.conf lines for them (supabase images)
 *   - `ALTER SYSTEM SET max_locks_per_transaction = 128` as the superuser the
 *     rig uses and, on the supabase images, as the `postgres` role: the
 *     outcome, `pending_restart` after pg_reload_conf(), the value after a
 *     container restart and the restart time
 *   - `ALTER ROLE postgres SET max_locks_per_transaction` (the role-level path
 *     the docs use for other settings)
 *
 * Read-mostly: the ALTER SYSTEM test writes postgresql.auto.conf inside the
 * throwaway container, which is removed at the end.
 *
 * Not settled: the hosted projects' values (LT04), what the platform does
 * around a restart, and huge-page behaviour on other hosts.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { docsSlots, nominalSlots } from "../lib/locks";
import { readSizeSettings } from "../lib/ops";
import { type ImageKey, IMAGES, Server, one, outcome, skipReason, tryq } from "../lib/rig";

const ID = "LT01";
const NAMES = [
  "max_locks_per_transaction",
  "max_connections",
  "max_prepared_transactions",
  "max_pred_locks_per_transaction",
  "max_pred_locks_per_relation",
  "max_pred_locks_per_page",
  "autovacuum_max_workers",
  "max_worker_processes",
  "max_wal_senders",
  "superuser_reserved_connections",
  "shared_buffers",
  "huge_pages",
];

async function inventory(img: ImageKey): Promise<TestResult> {
  const srv = new Server({ image: img, data: "disk" });
  const key = IMAGES[img];
  try {
    await srv.start();
    const m: Record<string, string | number> = { image: key.label };
    const c = await srv.client("postgres");
    m.server_version = await one(c, "select current_setting('server_version')");
    m.shared_memory_size = await one(c, "select current_setting('shared_memory_size')");
    const rows = (
      await c.query(
        "select name, setting, coalesce(unit,'') unit, boot_val, source, context, pending_restart from pg_settings where name = any($1) order by name",
        [NAMES],
      )
    ).rows as Record<string, string>[];
    for (const r of rows) {
      m[r.name as string] = r.unit ? `${r.setting} ${r.unit}` : (r.setting as string);
      m[`${r.name}__source`] = r.source ?? "";
      m[`${r.name}__context`] = r.context ?? "";
      m[`${r.name}__boot_val`] = r.boot_val ?? "";
    }
    const sz = await readSizeSettings(c);
    m.docs_formula_slots = docsSlots(sz.max_locks_per_transaction, sz);
    m.maxbackends_formula_slots = nominalSlots(sz.max_locks_per_transaction, sz);
    const bg = await one(c, "select count(*)::int from pg_stat_activity where backend_type <> 'client backend'");
    m.non_client_backends_listed = bg;
    m.shared_preload_libraries = await one(c, "select current_setting('shared_preload_libraries')");
    if (key.kind === "supabase") {
      const g = await srv.sh(
        "grep -n -E '^#?(max_connections|max_locks_per_transaction|max_pred_locks_per_transaction|max_prepared_transactions|max_wal_senders|max_worker_processes) ' /etc/postgresql/postgresql.conf; echo ---; grep -rn -E 'max_locks|max_pred_locks|max_connections' /etc/postgresql-custom /etc/postgresql/logging.conf 2>/dev/null || echo 'none in /etc/postgresql-custom'",
      );
      m.image_conf_lines = g.out.replace(/\s+/g, " ").slice(0, 600);
    }
    await c.end();

    // ALTER SYSTEM as the rig superuser
    const sup = await srv.client("postgres");
    m.alter_system_as_superuser = outcome(await tryq(sup, "alter system set max_locks_per_transaction = 128"));
    await sup.query("select pg_reload_conf()");
    await new Promise((r) => setTimeout(r, 1500));
    const pend = (await sup.query("select setting, pending_restart from pg_settings where name = 'max_locks_per_transaction'")).rows[0] as { setting: string; pending_restart: boolean };
    m.after_reload_value = pend.setting;
    m.after_reload_pending_restart = String(pend.pending_restart);
    const fs = (await sup.query("select applied, error from pg_file_settings where name = 'max_locks_per_transaction' order by seqno desc limit 1")).rows[0] as { applied: boolean; error: string | null } | undefined;
    m.pg_file_settings_applied = fs ? String(fs.applied) : "no row";
    m.pg_file_settings_error = fs?.error ?? "-";
    await sup.end();
    const secs = await srv.restart();
    const after = await srv.client("postgres");
    m.after_restart_value = await one(after, "select current_setting('max_locks_per_transaction')");
    m.after_restart_source = await one(after, "select source from pg_settings where name = 'max_locks_per_transaction'");
    m.restart_seconds = Number(secs.toFixed(1));
    m.shared_memory_size_after = await one(after, "select current_setting('shared_memory_size')");
    await tryq(after, "alter system reset max_locks_per_transaction");
    await after.end();

    // the non-superuser `postgres` role (supabase images only: on the stock image `postgres` is the superuser)
    if (key.kind === "supabase") {
      const pg = await srv.client("postgres", "postgres");
      m.postgres_role_is_superuser = await one(pg, "select rolsuper::text from pg_roles where rolname = current_user");
      m.alter_system_as_postgres_role = outcome(await tryq(pg, "alter system set max_locks_per_transaction = 128"));
      m.alter_role_set_as_postgres_role = outcome(await tryq(pg, "alter role postgres set max_locks_per_transaction = 128"));
      m.set_session_as_postgres_role = outcome(await tryq(pg, "set max_locks_per_transaction = 128"));
      await pg.end();
    }
    return { id: `${ID}-${img}`, title: `Lock-table settings inventory (${key.label})`, status: "info", detail: `${m.server_version}: max_locks_per_transaction ${m.max_locks_per_transaction}, max_connections ${m.max_connections}`, measurements: m };
  } catch (e) {
    return { id: `${ID}-${img}`, title: `Lock-table settings inventory (${key.label})`, status: "fail", detail: `threw: ${(e as Error).message}` };
  } finally {
    await srv.destroy();
  }
}

const mod: TestModule = {
  id: ID,
  title: "Lock-table settings: image defaults, context, who can change them",
  where: "local",
  requires: [],
  destructive: true,
  async run(_ctx: Ctx): Promise<TestResult[]> {
    const why = await skipReason();
    if (why) return [{ id: ID, title: this.title, status: "skip", detail: why }];
    const out: TestResult[] = [];
    for (const img of ["sb17", "sb17b", "sb15", "stock17"] as ImageKey[]) out.push(await inventory(img));
    return out;
  },
};

export default mod;
