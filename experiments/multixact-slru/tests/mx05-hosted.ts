/**
 * MX05 - hosted project: scaffold only, nothing is applied.
 *
 * Question: does a hosted Postgres 17 project accept multixact_member_buffers
 * and multixact_offset_buffers through postgres-config (the Management API's
 * config/database/postgres)? Both are postmaster-context settings (MX00), so
 * a change needs a restart.
 *
 * This module is a scaffold. With a project ref and a PAT it only READS:
 *   - the project's Postgres version, and
 *   - the current postgres-config overrides, and whether either buffer key is
 *     already present in them.
 * It never sends a PUT, a PATCH or a restart. The request that would apply the
 * settings is written into the evidence as text so a person can run it
 * deliberately against a throwaway project, which this module does not do.
 *
 * Without a ref and PAT it self-skips (the usual case: the lab run is local).
 *
 * Doc side, read 2026-12-03 and not tested: the Supabase "Customizing Postgres
 * configs" page lists the settings that can be changed through the CLI or
 * SQL; neither multixact_member_buffers nor multixact_offset_buffers is in
 * that list (the mirror of the docs at HEAD has no occurrence of "multixact").
 * That is a statement about the documented list, not about what the API
 * accepts: doc-cited-not-tested.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { mgmt } from "../../../harness/src/mgmt";

const ID = "MX05";

const mod: TestModule = {
  id: ID,
  title: "Hosted: do postgres-config overrides carry the SLRU buffer settings (scaffold, read-only)",
  where: "local",
  requires: ["pat"],
  async run(ctx: Ctx): Promise<TestResult> {
    if (!ctx.ref) return { id: ID, title: this.title, status: "skip", detail: "no PVLAB_REF: the module needs a project to read; nothing is applied in any case" };
    const proj = await mgmt(ctx, "GET", `/projects/${ctx.ref}`);
    const cfg = await mgmt(ctx, "GET", `/projects/${ctx.ref}/config/database/postgres`);
    const keys = cfg.json && !Array.isArray(cfg.json) ? Object.keys(cfg.json) : [];
    const has = (k: string) => (keys.includes(k) ? "present in current overrides" : "not present in current overrides");
    const db = (proj.json as { database?: { version?: string } } | undefined)?.database;
    return {
      id: ID,
      title: this.title,
      status: "info",
      detail: `read only; project GET ${proj.status}, config GET ${cfg.status}; nothing applied`,
      measurements: {
        project_get_status: proj.status,
        config_get_status: cfg.status,
        postgres_version: db?.version ?? "not returned",
        multixact_member_buffers: has("multixact_member_buffers"),
        multixact_offset_buffers: has("multixact_offset_buffers"),
        applied: "no (scaffold: no write request is sent by this module)",
        not_measured: "whether the API accepts the settings, whether a restart follows, and whether latency changes",
      },
      evidence:
        "request a person would send to test acceptance on a throwaway project (NOT sent here): " +
        "PUT /v1/projects/{ref}/config/database/postgres with {\"multixact_member_buffers\": \"256\", \"multixact_offset_buffers\": \"128\"}",
    };
  },
};

export default mod;
