/**
 * A16 - which control-plane changes does the organization audit log record,
 * and does an entry carry the values that changed?
 *
 * A13 (2026-09-08) saw a `PATCH config/auth` recorded with actor, role,
 * method, description, status, target and timestamp, and no payload. This
 * module fires four more action families, each with a nonce carried IN THE
 * VALUE it sets, so a reader can tell from one entry whether the new value is
 * in it:
 *
 *   A16a  PATCH /v1/projects/{ref}/database/password (temporary value, then
 *         restored to the lab password)
 *   A16b  POST /v1/projects/{ref}/network-restrictions/apply adding a
 *         TEST-NET-2 /32 alongside the existing ranges, then restored
 *   A16c  PATCH config/auth site_url to https://<nonce>.example.com, restored
 *   A16d  v2 log drain: create (webhook to https://example.com/<nonce>),
 *         update (new description), delete
 *   A16e  the operator's Dashboard reading, supplied as PVLAB_AUDIT_OBSERVED
 *         (verbatim, not interpreted), like A13b
 *
 * The organization audit log has no API path (A07b), so this module records
 * WHEN each call returned and with which status; the reading is a human one.
 *
 * DESTRUCTIVE: resets the database password twice (ends on the lab password),
 * changes and restores network restrictions and site_url, creates and deletes
 * a log drain (Team plan; billed per drain-hour while it exists).
 *
 * OPERATOR STEP: open the organization audit log, filter to this project, and
 * for each row of the A16 timestamp list say whether an entry exists and
 * whether it shows the nonce. Pass it back as e.g.
 *   PVLAB_AUDIT_OBSERVED='pw=yes/no-values,netr=yes/no-values,auth=yes/no-values,drain_create=no,drain_update=no,drain_delete=no'
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types.js";
import { mgmt, mgmtBase } from "../../../harness/src/mgmt.js";
import { nonce } from "../lib/audit.js";

interface Shot {
  action: string;
  at: string;
  status: number;
  note: string;
}

async function v2(ctx: Ctx, method: string, path: string, body?: unknown): Promise<{ status: number; text: string; json: unknown }> {
  const base = mgmtBase(ctx).replace(/\/v1$/, "/v2");
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { Authorization: `Bearer ${ctx.pat}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    /* not json */
  }
  return { status: res.status, text, json };
}

const short = (t: string) => t.replace(/\s+/g, " ").slice(0, 160);
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

const mod: TestModule = {
  id: "A16",
  title: "organization audit log: password reset, network restrictions, auth config, log drains (operator read)",
  where: "local",
  requires: ["pat"],
  destructive: true,
  async run(ctx: Ctx): Promise<TestResult[]> {
    const out: TestResult[] = [];
    const shots: Shot[] = [];
    const shoot = async (action: string, note: string, call: () => Promise<{ status: number; text: string }>) => {
      const at = new Date().toISOString();
      const r = await call();
      shots.push({ action, at, status: r.status, note: r.status >= 300 ? `${note} - ${short(r.text)}` : note });
      // Spacing so each entry is its own row in the Dashboard list.
      await pause(15_000);
      return r;
    };

    // A16a - password reset, with a value that is not the lab password, then back.
    const tmpPw = `A16tmp${nonce()}${nonce()}Q9`;
    if (ctx.dbPassword) {
      await shoot("pw_reset_temp", "PATCH database/password to a temporary value", () =>
        mgmt(ctx, "PATCH", `/projects/${ctx.ref}/database/password`, { password: tmpPw }),
      );
      await shoot("pw_reset_restore", "PATCH database/password back to the lab password", () =>
        mgmt(ctx, "PATCH", `/projects/${ctx.ref}/database/password`, { password: ctx.dbPassword }),
      );
    } else {
      shots.push({ action: "pw_reset", at: "-", status: 0, note: "skipped: DB_PASSWORD absent, cannot restore" });
    }

    // A16b - network restrictions: add a TEST-NET-2 /32 beside what is there.
    const nr = await mgmt(ctx, "GET", `/projects/${ctx.ref}/network-restrictions`);
    const cfg = ((nr.json as { config?: { dbAllowedCidrs?: string[]; dbAllowedCidrsV6?: string[] } } | undefined)?.config ?? {}) as {
      dbAllowedCidrs?: string[];
      dbAllowedCidrsV6?: string[];
    };
    const v4 = cfg.dbAllowedCidrs ?? ["0.0.0.0/0"];
    const v6 = cfg.dbAllowedCidrsV6 ?? ["::/0"];
    const marker32 = `198.51.100.${10 + Math.floor(Math.random() * 240)}/32`;
    await shoot("netr_add", `apply network restrictions adding ${marker32}`, () =>
      mgmt(ctx, "POST", `/projects/${ctx.ref}/network-restrictions/apply`, { dbAllowedCidrs: [...v4, marker32], dbAllowedCidrsV6: v6 }),
    );
    await shoot("netr_restore", `apply network restrictions back to ${v4.join(",")}`, () =>
      mgmt(ctx, "POST", `/projects/${ctx.ref}/network-restrictions/apply`, { dbAllowedCidrs: v4, dbAllowedCidrsV6: v6 }),
    );

    // A16c - auth config value change with the nonce in the value.
    const auth = await mgmt(ctx, "GET", `/projects/${ctx.ref}/config/auth`);
    const siteUrl = String(((auth.json ?? {}) as Record<string, unknown>).site_url ?? "http://localhost:3000");
    const siteMarker = `https://a16site${nonce()}.example.com`;
    await shoot("auth_site_url", `PATCH config/auth site_url=${siteMarker}`, () =>
      mgmt(ctx, "PATCH", `/projects/${ctx.ref}/config/auth`, { site_url: siteMarker }),
    );
    await shoot("auth_site_url_restore", `PATCH config/auth site_url back to ${siteUrl}`, () =>
      mgmt(ctx, "PATCH", `/projects/${ctx.ref}/config/auth`, { site_url: siteUrl }),
    );

    // A16d - log drain lifecycle on the v2 route.
    const drainUrl = `https://example.com/a16drain${nonce()}`;
    const drainName = `a16${nonce()}`;
    const created = await shoot("drain_create", `create webhook drain ${drainName} -> ${drainUrl}`, () =>
      v2(ctx, "POST", `/projects/${ctx.ref}/analytics/log-drains`, {
        data: { type: "log_drain", attributes: { name: drainName, description: "a16 create", backend_type: "webhook", config: { url: drainUrl, http: "http1", gzip: false } } },
      }),
    );
    const cj = (created as { json?: unknown }).json as { data?: { id?: string | number }; id?: string | number } | undefined;
    const drainId = String(cj?.data?.id ?? cj?.id ?? "");
    if (drainId) {
      const desc = `a16update${nonce()}`;
      await shoot("drain_update", `update drain ${drainId} description=${desc}`, () =>
        v2(ctx, "PUT", `/projects/${ctx.ref}/analytics/log-drains/${drainId}`, {
          data: { type: "log_drain", attributes: { name: drainName, description: desc, backend_type: "webhook", config: { url: drainUrl, http: "http1", gzip: false } } },
        }),
      );
      await shoot("drain_delete", `delete drain ${drainId}`, () => v2(ctx, "DELETE", `/projects/${ctx.ref}/analytics/log-drains/${drainId}`));
    } else {
      shots.push({ action: "drain_update/delete", at: "-", status: 0, note: "skipped: create returned no id" });
    }
    const leftover = await v2(ctx, "GET", `/projects/${ctx.ref}/analytics/log-drains`);

    const list = shots.map((s) => `${s.at}  ${s.action}  HTTP ${s.status}  ${s.note}`).join("\n");
    out.push({
      id: "A16a-d",
      title: "control-plane actions fired at recorded UTC times (compare against the org audit log)",
      status: shots.every((s) => s.status > 0 && s.status < 300) ? "pass" : "info",
      detail: `${shots.length} actions. ${shots.filter((s) => s.status > 0 && s.status < 300).length} returned 2xx. Drains left on the project afterwards: HTTP ${leftover.status} ${short(leftover.text)}. Nonces to look for in each entry: temporary password (not printed), ${marker32}, ${siteMarker}, ${drainUrl}.`,
      measurements: Object.fromEntries(shots.map((s) => [`${s.action}_status`, s.status])),
      evidence: list,
    });

    const observed = process.env.PVLAB_AUDIT_OBSERVED ?? "";
    out.push({
      id: "A16e",
      title: "what the organization audit log showed (operator-supplied)",
      status: observed ? "info" : "skip",
      detail: observed
        ? `operator reading, verbatim: "${observed}". A human Dashboard read, not a measurement (no API path, A07b).`
        : "not supplied. Read the organization audit log against the A16a-d timestamp list and re-run A16 with PVLAB_AUDIT_OBSERVED set, or record the reading in the RUNLOG.",
      measurements: { observation_supplied: String(Boolean(observed)), observation: observed || "none" },
    });
    return out;
  },
};
export default mod;
