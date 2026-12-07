/**
 * R08 - which Cloudflare PoP fronts each API surface, from three vantages.
 *
 * R03 measured one vantage (the orchestrator) against a Zurich project. A
 * data-residency answer for a Seoul project needs the other side too: where
 * does traffic that starts INSIDE Korea enter the network, and where does the
 * platform's own compute (Edge Functions) run for a caller outside Korea?
 *
 * Vantages, all against ONE project in ap-northeast-2:
 *   A  this machine (the orchestrator; on 2026-12-07 a Cloudflare trace from it
 *      read colo=SIN loc=SG)
 *   B  the residency-vantage Edge Function, unpinned, invoked from A: it runs
 *      where the gateway places it (user-nearest per R04) and calls the
 *      project's public hostname from there
 *   C  the same function pinned with `x-region: ap-northeast-2`: an HTTP
 *      client whose egress is the Seoul Edge region
 *
 * A Cloudflare PoP code is the entry point of THAT request, so C answers "where
 * does traffic that originates in the Seoul region enter". It is not a Korean
 * end user on a Korean ISP: no such vantage exists in this lab, and the report
 * says so rather than generalising from C.
 *
 * Also records `cdn-cgi/trace` (colo and loc, never the address) from inside B
 * and C, which corroborates the x-sb-edge-region header with a second source,
 * and the runtime's SB_REGION / DENO_REGION variables.
 *
 * Asserts only that every sampled response carries `server: cloudflare`; PoP
 * and region values are properties of the vantage and recorded as measurements.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { VANTAGE_SLUG, ensureFunction, getKeys, h, projectRegion, vantage } from "../lib";

const SURFACES: Record<string, string> = {
  rest: "/rest/v1/",
  storage: "/storage/v1/bucket",
  auth: "/auth/v1/health",
  realtime: "/realtime/v1/api/ping",
};

type Sample = { status: number; server: string; colo: string };

function summarise(samples: Sample[]): string {
  const colos = [...new Set(samples.map((s) => s.colo || "?"))].join("+");
  const servers = [...new Set(samples.map((s) => s.server || "?"))].join("+");
  return `${colos} (${servers}, n=${samples.length})`;
}

const mod: TestModule = {
  id: "R08",
  title: "Cloudflare PoP per surface, from three vantages",
  where: "local",
  requires: ["pat"],
  destructive: true, // deploys the vantage function onto the probe project
  async run(ctx: Ctx): Promise<TestResult[]> {
    const region = await projectRegion(ctx);
    const keys = await getKeys(ctx);
    if (!region || !keys.anon || !keys.service) {
      return [{ id: "R08a", title: this.title, status: "fail", detail: "missing project region or keys" }];
    }
    const dep = await ensureFunction(ctx, VANTAGE_SLUG);
    if (!dep.ok) return [{ id: "R08a", title: this.title, status: "fail", detail: dep.note }];

    const results: TestResult[] = [];
    let allCloudflare = true;

    // A: this machine.
    const a: Record<string, Sample[]> = {};
    for (const [name, p] of Object.entries(SURFACES)) {
      a[name] = [];
      for (let i = 0; i < 3; i++) {
        const res = await fetch(`https://${ctx.apiHost}${p}`, {
          headers: { apikey: keys.anon, Authorization: `Bearer ${keys.anon}` },
        });
        await res.arrayBuffer();
        a[name]!.push({ status: res.status, server: h(res.headers, "server"), colo: h(res.headers, "cf-ray").split("-")[1] ?? "" });
      }
    }
    const direct = await fetch(`https://${ctx.ref}.storage.supabase.co/storage/v1/bucket`, {
      headers: { apikey: keys.anon, Authorization: `Bearer ${keys.anon}` },
    });
    await direct.arrayBuffer();
    const directSample: Sample = {
      status: direct.status,
      server: h(direct.headers, "server"),
      colo: h(direct.headers, "cf-ray").split("-")[1] ?? "",
    };
    const ma: Record<string, string | number> = { project_region: region };
    for (const [name, s] of Object.entries(a)) {
      ma[`${name}_pop`] = summarise(s);
      if (s.some((x) => x.server !== "cloudflare")) allCloudflare = false;
    }
    ma.storage_direct_host_pop = `${directSample.colo || "?"} (${directSample.server || "?"}, HTTP ${directSample.status})`;
    if (directSample.server !== "cloudflare") allCloudflare = false;
    results.push({
      id: "R08a",
      title: "vantage A: this machine",
      status: "info",
      detail: `REST ${ma.rest_pop}; Storage ${ma.storage_pop}; Auth ${ma.auth_pop}; Realtime ${ma.realtime_pop}; direct storage host ${ma.storage_direct_host_pop}`,
      measurements: ma,
    });

    // B and C: the function as a client.
    for (const [id, label, pin] of [
      ["R08b", "vantage B: Edge Function, unpinned", undefined],
      ["R08c", `vantage C: Edge Function, x-region: ${region}`, region],
    ] as const) {
      const tr = await vantage(ctx, keys.anon, "trace", {}, pin);
      const sf = await vantage(ctx, keys.anon, "surfaces", {}, pin);
      const trace = tr.result as Record<string, string>;
      const m: Record<string, string | number> = {
        invocation_status: sf.status,
        ran_in_x_sb_edge_region: sf.region || "absent",
        invocation_entry_pop: sf.invokeColo || "?",
        runtime_SB_REGION: sf.env.SB_REGION || "absent",
        runtime_DENO_REGION: sf.env.DENO_REGION || "absent",
        trace_colo: trace.colo ?? "?",
        trace_loc: trace.loc ?? "?",
      };
      for (const name of Object.keys(SURFACES)) {
        const s = (sf.result[name] ?? []) as Sample[];
        m[`${name}_pop`] = s.length ? summarise(s) : "no data";
        if (s.some((x) => x.server !== "cloudflare")) allCloudflare = false;
      }
      results.push({
        id,
        title: label,
        status: sf.status === 200 ? "info" : "fail",
        detail:
          `ran in ${m.ran_in_x_sb_edge_region} (trace ${m.trace_colo}/${m.trace_loc}); ` +
          `REST ${m.rest_pop}; Storage ${m.storage_pop}; Auth ${m.auth_pop}; Realtime ${m.realtime_pop}`,
        measurements: m,
      });
    }

    results.unshift({
      id: "R08",
      title: this.title,
      status: allCloudflare ? "pass" : "fail",
      detail: allCloudflare
        ? `every sampled response from every vantage carried server: cloudflare (function ${dep.note})`
        : "at least one sampled response did not carry server: cloudflare",
    });
    return results;
  },
};
export default mod;
