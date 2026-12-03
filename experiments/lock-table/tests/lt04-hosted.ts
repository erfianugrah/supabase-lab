/**
 * LT04 - HOSTED SCAFFOLD, NOT APPLIED. What a hosted project runs for the
 * lock-table settings, and whether the platform accepts a change and restarts.
 *
 * Self-skips unless PVLAB_REF (an existing project the owner agreed to restart)
 * and a PAT are present; the write arm additionally needs LT04_APPLY=1. It also
 * needs --destructive, because the write arm restarts the database. This round
 * ran none of it: the RUNLOG lists LT04 as "not run".
 *
 * Arms, in order:
 *   R1  read: SHOW max_locks_per_transaction, max_connections,
 *       max_prepared_transactions, max_pred_locks_per_transaction through the
 *       read-only SQL endpoint, with pg_settings.source and context. Run it once
 *       per compute size (max_connections reads 90 / 160 / 240 / 380 / 480 for
 *       Small / Large / XL / 2XL / 4XL in this lab's other modules, so the same
 *       project resized between runs gives one row per size).
 *   R2  read: GET /v1/projects/{ref}/config/database/postgres, recording
 *       whether max_locks_per_transaction is present, null or a number.
 *   W1  write (LT04_APPLY=1): PATCH the same endpoint with
 *       { max_locks_per_transaction: 128 } and no restart flag, then poll R1
 *       every 5 s for up to 10 min recording (a) the HTTP status and body of
 *       the PATCH, (b) whether the project restarted by itself (connection
 *       failures during the poll, pg_postmaster_start_time() changing),
 *       (c) the time until SHOW reads 128.
 *   W2  (LT04_APPLY=1) the same with restart_database: true, for the case W1
 *       left the value pending.
 *   W3  (LT04_APPLY=1) put the original value back (the endpoint cannot be
 *       shown to unset an override; the arm records what GET returns after).
 *
 * What the public documents say, read 2026-12-03 and NOT tested here: the
 * custom-postgres-config page lists max_locks_per_transaction as "CLI only"
 * with Restart "Yes" and the example `--config max_locks_per_transaction=128`
 * (max_pred_locks_per_transaction and max_prepared_transactions are not in
 * its table), and says Restart "Yes" parameters make the CLI restart the
 * database and any read replicas, with `--no-restart` to defer. The live
 * OpenAPI spec (api.supabase.com/api/v1-json, read 2026-12-03) has
 * max_locks_per_transaction (integer, 10 to 2147483640) and restart_database
 * (boolean) in UpdatePostgresConfigBody and max_locks_per_transaction in
 * PostgresConfigResponse_Output. The CLI command `supabase postgres-config
 * update` is not run by this module; W1/W2 call the endpoint it documents.
 *
 * Not settled by any local module: the hosted default per compute size, whether
 * the write is accepted for the project's plan and role, the restart duration
 * and the downtime a client sees.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { mgmt } from "../../../harness/src/mgmt";

const ID = "LT04";
const NAMES = ["max_locks_per_transaction", "max_connections", "max_prepared_transactions", "max_pred_locks_per_transaction"];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Row {
  name: string;
  setting: string;
  source: string;
  context: string;
  pending_restart: boolean;
}

async function readSettings(ctx: Ctx): Promise<{ rows: Row[]; startedAt: string; status: number }> {
  const q = `select name, setting, source, context, pending_restart from pg_settings where name in (${NAMES.map((n) => `'${n}'`).join(",")}) order by name`;
  const r = await mgmt(ctx, "POST", `/projects/${ctx.ref}/database/query/read-only`, { query: q });
  const t = await mgmt(ctx, "POST", `/projects/${ctx.ref}/database/query/read-only`, { query: "select pg_postmaster_start_time()::text as t" });
  const first = Array.isArray(t.json) ? (t.json[0] as { t?: string } | undefined) : undefined;
  return { rows: Array.isArray(r.json) ? (r.json as Row[]) : [], startedAt: first?.t ?? "", status: r.status };
}

const cells = (rows: Row[]): Record<string, string | number> => {
  const m: Record<string, string | number> = {};
  for (const r of rows) {
    m[r.name] = r.setting;
    m[`${r.name}__source`] = r.source;
    m[`${r.name}__context`] = r.context;
    m[`${r.name}__pending_restart`] = String(r.pending_restart);
  }
  return m;
};

const mod: TestModule = {
  id: ID,
  title: "Hosted: max_locks_per_transaction default per compute size, settability and restart (scaffold, not applied)",
  where: "local",
  requires: ["pat"],
  destructive: true,
  async run(ctx: Ctx): Promise<TestResult[]> {
    if (!ctx.ref) return [{ id: ID, title: this.title, status: "skip", detail: "PVLAB_REF not set: hosted scaffold, not applied" }];
    const out: TestResult[] = [];
    try {
      const r1 = await readSettings(ctx);
      out.push({
        id: `${ID}-R1`,
        title: "Lock-table settings on the project (read-only SQL endpoint)",
        status: r1.rows.length ? "info" : "fail",
        detail: r1.rows.length ? `max_connections ${r1.rows.find((r) => r.name === "max_connections")?.setting}` : `read-only query returned HTTP ${r1.status} and no rows`,
        measurements: { ...cells(r1.rows), postmaster_started: r1.startedAt },
      });
      const g = await mgmt(ctx, "GET", `/projects/${ctx.ref}/config/database/postgres`);
      const body = (g.json ?? {}) as Record<string, unknown>;
      out.push({
        id: `${ID}-R2`,
        title: "GET config/database/postgres: max_locks_per_transaction field",
        status: "info",
        detail: `HTTP ${g.status}`,
        measurements: {
          http_status: g.status,
          has_max_locks_per_transaction: String("max_locks_per_transaction" in body),
          max_locks_per_transaction: body.max_locks_per_transaction === undefined ? "absent" : String(body.max_locks_per_transaction),
          max_connections: body.max_connections === undefined ? "absent" : String(body.max_connections),
        },
      });
      if (process.env.LT04_APPLY !== "1") {
        out.push({ id: `${ID}-W`, title: "Write arms W1-W3", status: "skip", detail: "LT04_APPLY=1 not set: the write arms restart the project and were not run" });
        return out;
      }
      const original = Number(r1.rows.find((r) => r.name === "max_locks_per_transaction")?.setting ?? "64");
      const target = original === 128 ? 192 : 128;
      for (const arm of ["W1", "W2"] as const) {
        const before = await readSettings(ctx);
        const t0 = Date.now();
        const put = await mgmt(ctx, "PATCH", `/projects/${ctx.ref}/config/database/postgres`, arm === "W2" ? { max_locks_per_transaction: target, restart_database: true } : { max_locks_per_transaction: target });
        const trail: string[] = [];
        let appliedAfter: number | null = null;
        let failures = 0;
        let restartSeen = "no";
        while (Date.now() - t0 < 600_000) {
          await sleep(5000);
          try {
            const s = await readSettings(ctx);
            const v = s.rows.find((r) => r.name === "max_locks_per_transaction");
            if (s.startedAt && before.startedAt && s.startedAt !== before.startedAt) restartSeen = "yes (postmaster start time changed)";
            if (v && Number(v.setting) === target) {
              appliedAfter = (Date.now() - t0) / 1000;
              break;
            }
            trail.push(`${Math.round((Date.now() - t0) / 1000)}s:${v?.setting ?? "?"}${v?.pending_restart ? "(pending)" : ""}`);
          } catch {
            failures++;
          }
        }
        out.push({
          id: `${ID}-${arm}`,
          title: `PATCH max_locks_per_transaction=${target}${arm === "W2" ? " with restart_database" : ""}`,
          status: "info",
          detail: appliedAfter === null ? "value not read back within 10 min" : `read back after ${appliedAfter.toFixed(0)} s`,
          measurements: {
            http_status: put.status,
            response_body: put.text.slice(0, 300),
            seconds_until_value_reads_target: appliedAfter ?? "not within 600",
            poll_failures: failures,
            restart_seen: restartSeen,
            poll_trail: trail.slice(0, 40).join(" "),
          },
        });
        if (appliedAfter !== null) break;
      }
      const back = await mgmt(ctx, "PATCH", `/projects/${ctx.ref}/config/database/postgres`, { max_locks_per_transaction: original, restart_database: true });
      await sleep(30_000);
      const after = await mgmt(ctx, "GET", `/projects/${ctx.ref}/config/database/postgres`);
      out.push({
        id: `${ID}-W3`,
        title: "Put the original value back",
        status: "info",
        detail: `PATCH HTTP ${back.status}`,
        measurements: { patch_status: back.status, get_status: after.status, max_locks_per_transaction_after: String((after.json as Record<string, unknown> | undefined)?.max_locks_per_transaction ?? "absent") },
      });
    } catch (e) {
      out.push({ id: ID, title: this.title, status: "fail", detail: `threw: ${(e as Error).message}` });
    }
    return out;
  },
};

export default mod;
