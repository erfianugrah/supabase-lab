/**
 * A14 - can a session switch pgaudit off without leaving a trace?
 *
 * pgaudit's ProcessUtility hook runs the utility statement first and only then
 * checks `if (auditLogBitmap != 0 && !logged)` before logging it (pgaudit.c,
 * REL_17_STABLE, read 2026-12-09). A `SET pgaudit.log = 'none'` zeroes the
 * bitmap while it runs, so by the source it should log nothing about itself,
 * even with `misc_set` on. That is a source read; this module measures it.
 *
 *   A14a  privileged path (the Management API SQL endpoint, which arrives as
 *         `postgres`): with `pgaudit.log = 'all'` on the role, one request runs
 *         a positive-control SET (marker in its value), then
 *         `SET pgaudit.log = 'none'` (marker in a trailing comment), then a
 *         DELETE carrying a third marker. Expected by the source: control
 *         logged, the SET-none and the DELETE absent.
 *   A14b  non-privileged role: `SET ROLE` to a fresh NOLOGIN role and try the
 *         same SET. Expected: refused, and the ERROR plus its STATEMENT line
 *         land in postgres_logs (log_min_error_statement defaults to ERROR).
 *
 * DESTRUCTIVE: installs and drops pgaudit, sets and resets a role-level GUC on
 * `postgres`, creates and drops a role.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types.js";
import { findMarkers, nonce, sqlRows, sqlTry, stream } from "../lib/audit.js";

const WAIT_MS = 180_000;
const ROLE = "a14_plain";

const mod: TestModule = {
  id: "A14",
  title: "SET pgaudit.log = 'none' in-session: what records it, privileged and not",
  where: "local",
  requires: ["pat"],
  destructive: true,
  async run(ctx: Ctx): Promise<TestResult[]> {
    const out: TestResult[] = [];
    try {
      const install = await sqlTry(ctx, "create extension if not exists pgaudit");
      const on = await sqlTry(ctx, "alter role postgres set pgaudit.log to 'all'");
      const ver = await sqlRows(ctx, "select extversion from pg_extension where extname = 'pgaudit'").catch(() => []);

      // A14a - one request, so all three statements share a session that
      // started after the ALTER ROLE and so carries pgaudit.log = 'all'.
      const ctl = `a14ctl${nonce()}`;
      const sub = `a14sub${nonce()}`;
      const aft = `a14aft${nonce()}`;
      const startCfg = await sqlRows(ctx, "select current_setting('pgaudit.log') as v, current_user as u");
      const priv = await sqlTry(
        ctx,
        [
          `set application_name = '${ctl}';`,
          `set pgaudit.log = 'none' /* ${sub} */;`,
          `delete from auth.audit_log_entries where payload->>'action' = '${aft}';`,
          `select current_setting('pgaudit.log') as after_set;`,
        ].join("\n"),
      );
      const afterSet = String((priv.rows[0] as { after_set?: string } | undefined)?.after_set ?? "?");

      // A14b - a role with no privilege over pgaudit.* (supautils grants that
      // to supabase_privileged_role only).
      await sqlTry(ctx, `do $$ begin if not exists (select 1 from pg_roles where rolname = '${ROLE}') then create role ${ROLE} nologin; end if; end $$;`);
      await sqlTry(ctx, `grant ${ROLE} to postgres`);
      const den = `a14den${nonce()}`;
      const plain = await sqlTry(ctx, `set role ${ROLE};\nset pgaudit.log = 'none' /* ${den} */;`);

      const seen = await findMarkers(ctx, [ctl, sub, aft, den], WAIT_MS);
      // An ERROR line's event_message is the error text; the statement that
      // caused it (with the marker) is in parsed.query, which findMarkers does
      // not search. The first 2026-12-09 pass scored the refusal "absent" for
      // that reason while the ERROR row was there.
      const errRow = await stream(
        ctx,
        `select timestamp, event_message, log_attributes['parsed.error_severity'] as sev, log_attributes['parsed.query'] as q
           from logs where source = 'postgres_logs' and log_attributes['parsed.query'] like '%${den}%' limit 5`,
        1,
      );
      const err = (errRow.rows[0] ?? undefined) as Record<string, unknown> | undefined;
      if (err && !seen.hits[den]) seen.hits[den] = { event_message: `${String(err.sev ?? "")} ${String(err.event_message ?? "")} | statement: ${String(err.q ?? "").replace(/\s+/g, " ").slice(0, 200)}` };
      const line = (m: string) => String(seen.hits[m]?.event_message ?? "");
      const at = (m: string) => (seen.hits[m] ? (seen.firstSeenS[m] !== undefined ? `${seen.firstSeenS[m]}s` : `found after the ${seen.windowS}s window, in parsed.query`) : `absent in ${seen.windowS}s`);

      out.push({
        id: "A14a",
        title: "privileged session: SET pgaudit.log = 'none' with misc_set on",
        status: line(ctl).startsWith("AUDIT:") ? "pass" : "info",
        detail: `pgaudit ${String((ver[0] as { extversion?: string })?.extversion ?? "?")} installed=${install.ok}, alter role postgres set pgaudit.log='all' -> ${on.ok}; a fresh session reported pgaudit.log=${String((startCfg[0] as { v?: string })?.v)} as ${String((startCfg[0] as { u?: string })?.u)}. One request ran a control SET (HTTP ${priv.status}), the SET-none and a DELETE; pgaudit.log read back as "${afterSet}" at the end of that session. Control SET (${ctl}): ${at(ctl)}${line(ctl) ? ` - ${line(ctl).slice(0, 120)}` : ""}. SET pgaudit.log='none' (${sub}): ${at(sub)}${line(sub) ? ` - ${line(sub).slice(0, 120)}` : ""}. DELETE after it (${aft}): ${at(aft)}. The control line is what makes the two absences mean something: without it, the search window or the role GUC could explain them.`,
        measurements: {
          control_set_logged: String(Boolean(seen.hits[ctl])),
          set_none_logged: String(Boolean(seen.hits[sub])),
          delete_after_logged: String(Boolean(seen.hits[aft])),
          pgaudit_log_after_set: afterSet,
          request_status: priv.status,
          search_window_s: seen.windowS,
        },
        evidence: [line(ctl), line(sub), line(aft)].filter(Boolean).join("\n").slice(0, 800),
      });

      out.push({
        id: "A14b",
        title: "non-privileged role: the same SET is refused, and what the refusal leaves",
        status: !plain.ok ? "pass" : "info",
        detail: `SET ROLE ${ROLE}; SET pgaudit.log='none' -> HTTP ${plain.status}${plain.error ? `: ${plain.error}` : " - ACCEPTED"}. Marker ${den} in postgres_logs: ${at(den)}${line(den) ? ` - ${line(den).slice(0, 160)}` : ""}.`,
        measurements: {
          refused: String(!plain.ok),
          refusal: plain.error || "none",
          refusal_logged: String(Boolean(seen.hits[den])),
        },
        evidence: line(den).slice(0, 400),
      });
    } catch (e) {
      out.push({ id: "A14err", title: "A14 aborted", status: "fail", detail: e instanceof Error ? e.message : String(e) });
    } finally {
      await sqlTry(ctx, "alter role postgres reset pgaudit.log");
      await sqlTry(ctx, `revoke ${ROLE} from postgres`);
      await sqlTry(ctx, `drop role if exists ${ROLE}`);
      await sqlTry(ctx, "drop extension if exists pgaudit");
      out.push({ id: "A14z", title: "cleanup", status: "pass", detail: "pgaudit.log reset on postgres, role dropped, pgaudit dropped." });
    }
    return out;
  },
};
export default mod;
