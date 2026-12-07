/**
 * R11 - is the Storage CDN cache per PoP, and which PoPs hold a copy.
 *
 * R05 measures cache behaviour from ONE vantage. For a Seoul project the
 * residency question is where cached copies of an object end up: if the cache
 * is per PoP, a reader in Korea warms ICN and a reader elsewhere warms that
 * reader's PoP, so a copy exists outside Korea as soon as anyone outside Korea
 * reads it. One public object with a name no earlier run used, read in turn
 * from:
 *   A  this machine (colo SIN on 2026-12-07)
 *   C  the residency-vantage function pinned with x-region to the project
 *      region (its requests enter at ICN, R08)
 *   B  the function unpinned (ran in ap-southeast-1 on 2026-12-07; enters at SIN)
 *
 * Reading the rows: if A's first read MISSes, C's first read MISSes at ICN and
 * C's second HITs, the caches are separate per PoP. If C's first read HITs
 * straight after A's miss, the PoPs share an upper tier. B reading after A in
 * the same PoP shows whether two vantages in one PoP share an entry.
 *
 * Asserts only that the object was readable (HTTP 200) from every vantage; the
 * cache statuses are the finding. Creates one public bucket + object and
 * deletes them in the run.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { VANTAGE_SLUG, deployFunction, getKeys, h, projectRegion, vantage } from "../lib";

const BUCKET = "r11-public";

const mod: TestModule = {
  id: "R11",
  title: "Storage CDN cache across PoPs",
  where: "local",
  requires: ["pat"],
  destructive: true, // bucket + object + the vantage function; cleaned up in-run
  async run(ctx: Ctx): Promise<TestResult[]> {
    const region = await projectRegion(ctx);
    const keys = await getKeys(ctx);
    if (!region || !keys.anon || !keys.service) return [{ id: "R11a", title: this.title, status: "fail", detail: "missing region or keys" }];
    const dep = await deployFunction(ctx, VANTAGE_SLUG);
    if (!dep.ok) return [{ id: "R11a", title: this.title, status: "fail", detail: `deploy failed: ${dep.detail}` }];

    const base = `https://${ctx.apiHost}`;
    const svc = { apikey: keys.service, Authorization: `Bearer ${keys.service}` };
    const name = `pop-${Date.now()}.txt`;
    const url = `${base}/storage/v1/object/public/${BUCKET}/${name}`;
    try {
      await fetch(`${base}/storage/v1/bucket`, {
        method: "POST",
        headers: { ...svc, "content-type": "application/json" },
        body: JSON.stringify({ id: BUCKET, name: BUCKET, public: true }),
      });
      const up = await fetch(`${base}/storage/v1/object/${BUCKET}/${name}`, {
        method: "POST",
        headers: { ...svc, "content-type": "text/plain" },
        body: `r11 ${Date.now()}`,
      });
      if (up.status !== 200) return [{ id: "R11a", title: this.title, status: "fail", detail: `object upload HTTP ${up.status}` }];

      const rows: string[] = [];
      let allOk = true;
      const local = async (label: string) => {
        const res = await fetch(url);
        await res.arrayBuffer();
        if (res.status !== 200) allOk = false;
        rows.push(`${label}: HTTP ${res.status} ${h(res.headers, "cf-cache-status") || "absent"} colo ${h(res.headers, "cf-ray").split("-")[1] ?? "?"} age ${h(res.headers, "age") || "0"}`);
      };
      const fn = async (label: string, pin?: string) => {
        const v = await vantage(ctx, keys.anon!, "object", { url }, pin);
        const r = v.result as Record<string, string | number>;
        if (r.status !== 200) allOk = false;
        rows.push(`${label} (ran in ${v.region || "?"}): HTTP ${r.status} ${r.cache} colo ${r.colo} age ${r.age}`);
      };

      await local("1 A this machine, first read");
      await local("2 A this machine, repeat");
      await fn("3 C function pinned, first read", region);
      await fn("4 C function pinned, repeat", region);
      await fn("5 B function unpinned, first read");
      await fn("6 B function unpinned, repeat");
      await local("7 A this machine, again");

      const m: Record<string, string> = { project_region: region };
      for (const r of rows) m[`read_${r.split(" ")[0]}`] = r.slice(2);
      return [
        {
          id: "R11a",
          title: this.title,
          status: allOk ? "info" : "fail",
          detail: rows.join(" | "),
          measurements: m,
        },
      ];
    } finally {
      await fetch(`${base}/storage/v1/bucket/${BUCKET}/empty`, { method: "POST", headers: svc }).catch(() => {});
      await fetch(`${base}/storage/v1/bucket/${BUCKET}`, { method: "DELETE", headers: svc }).catch(() => {});
    }
  },
};
export default mod;
