/**
 * RS00 - what the rig runs: the image builds, each PostgREST version's own
 * `--version`, the server's logging settings as the image ships them next to
 * the compiled-in defaults (boot_val), the multixact freeze limit, and the
 * role-level timeouts the image sets.
 *
 * Read-only. One Postgres container, no PostgREST requests.
 *
 * Not settled here: anything about a hosted project. The hosted PostgREST
 * build, the platform's logging configuration and its log shipping are not
 * observable from this rig.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { PG_IMAGE, PG_TAG, VERSIONS } from "../lib/versions";
import { docker, embeddedHasqlTransaction, hostContext, one, setting, skipReason, withStack } from "../lib/rig";
import { STOCK_LOG_SETTINGS } from "../lib/measure";

const ID = "RS00";

const mod: TestModule = {
  id: ID,
  title: "Rig inventory: images, PostgREST versions, logging settings as shipped",
  where: "local",
  requires: [],
  destructive: true,
  // A hang (a promise that never settles) abandons this module only and still writes the artifact.
  timeoutMs: 1_200_000,
  async run(_ctx: Ctx): Promise<TestResult[]> {
    const why = await skipReason();
    if (why) return [{ id: ID, title: this.title, status: "skip", detail: why }];
    const m: Record<string, string | number> = { ...(await hostContext()) };
    const dev: string[] = [];
    try {
      m.postgres_image_tag = PG_TAG;
      m.postgres_image_ref = PG_IMAGE;
      for (const v of VERSIONS) {
        const ver = (await docker(["run", "--rm", "--memory", "256m", v.ref, "postgrest", "--version"])).out.trim();
        const insp = await docker(["image", "inspect", v.ref, "--format", "{{.Architecture}} {{.Id}}"]);
        m[`postgrest_${v.v}_reports`] = ver;
        m[`postgrest_${v.v}_image_arch_and_id`] = insp.out.trim();
        m[`postgrest_${v.v}_digest`] = v.ref.split("@")[1] ?? "";
        const lib = await embeddedHasqlTransaction(v.ref);
        m[`postgrest_${v.v}_hasql_transaction_in_binary`] = lib;
        if (lib !== v.hasqlTransaction) dev.push(`${v.v}: binary carries hasql-transaction ${lib}, table says ${v.hasqlTransaction}`);
      }
      await withStack(VERSIONS[0]!, async (s) => {
        const c = await s.ctl();
        m.postgres_server_version = await one(c, "select current_setting('server_version')");
        m.postgres_arch = String(await one(c, "select version()")).replace(/^PostgreSQL [^ ]+ on /, "").split(",")[0] ?? "";
        for (const name of STOCK_LOG_SETTINGS) {
          const r = (await c.query("select setting, boot_val, source from pg_settings where name = $1", [name])).rows[0] as { setting: string; boot_val: string; source: string };
          m[`${name}_as_shipped`] = r.setting;
          m[`${name}_source`] = r.source;
          m[`${name}_boot_val`] = r.boot_val;
        }
        m.logging_collector_as_shipped = await setting(c, "logging_collector");
        m.log_destination_as_shipped = await setting(c, "log_destination");
        m.autovacuum_multixact_freeze_max_age = await setting(c, "autovacuum_multixact_freeze_max_age");
        m.max_connections = await setting(c, "max_connections");
        const roles = (await c.query("select rolname, rolconfig from pg_roles where rolname in ('anon','authenticated','authenticator','service_role') order by rolname")).rows as {
          rolname: string;
          rolconfig: string[] | null;
        }[];
        for (const r of roles) m[`role_${r.rolname}_config`] = r.rolconfig ? r.rolconfig.join(" ") : "(none)";
        // log_statement as the `postgres` and `authenticator` roles see it: supabase_admin carries its own role setting.
        for (const u of ["postgres", "authenticator"] as const) {
          const cu = await s.client(u);
          try {
            m[`log_statement_for_${u}`] = await setting(cu, "log_statement");
          } finally {
            await cu.end();
          }
        }
      });
    } catch (e) {
      return [{ id: ID, title: this.title, status: "fail", detail: `threw: ${(e as Error).message}`, measurements: m }];
    }
    if (dev.length) return [{ id: ID, title: this.title, status: "fail", detail: `deviations from lib/versions.ts: ${dev.join("; ")}`, measurements: m }];
    return [{ id: ID, title: this.title, status: "info", detail: "inventory", measurements: m }];
  },
};

export default mod;
