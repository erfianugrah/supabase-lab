/**
 * SS20 (validation half) - lifecycle policy limits, replace semantics and error
 * codes. The expiry half (does Storage delete noncurrent versions after
 * `noncurrentDays`) takes days and is the two-phase module SS20b.
 *
 * Claims (https://supabase.com/docs/guides/storage/buckets/lifecycle-policies,
 * saved in docs/research/raw/2026-12-15-lw16/src-storage-lifecycle.md; storage-js
 * docstrings in src-storage-js-2.116.0-excerpts.md):
 *   - a policy holds 1 to 1,000 rules; `id` optional, up to 255 characters,
 *     generated when omitted; rule ids unique when set (storage-js);
 *   - `status` `Enabled` or `Disabled` (required); `filter` required and must
 *     be `{}` ("Prefix, tag, and size filters aren't supported");
 *   - `noncurrentVersionExpiration` required; `noncurrentDays` an integer >= 1;
 *     `newerNoncurrentVersions` optional, 1 to 100; the only action;
 *   - `updateBucketLifecycle` "replaces the entire policy";
 *   - `getBucketLifecycle` with no policy fails with `NoSuchLifecycleConfiguration`;
 *   - "no effect until you turn on versioning" (whether a policy can be SET on a
 *     DISABLED bucket is not stated: recorded).
 *
 *   SS20a  validation grid on a versioned bucket through raw `PUT
 *          /bucket/{id}/lifecycle`: accept cases and refuse cases scored against
 *          the docs, edge shapes recorded unscored (string numbers, 1.5, extra
 *          keys, duplicate ids)
 *   SS20b1 replace semantics, get/delete/get, delete twice, the supabase-js
 *          calls (error name and message for a missing policy)
 *   SS20c  policy on a DISABLED bucket, a SUSPENDED bucket, a missing bucket;
 *          versioning enabled afterwards keeps the policy
 *
 * One project `ss-lw16-ss20-<epoch>` in the lab org (Team plan), ap-southeast-1,
 * deleted in `finally`. Expiry: see ss20b-lifecycle-expiry.ts.
 *
 * DESTRUCTIVE: one project. Cost: minutes of default compute.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { closeProject, mkBucket, openProject, raw, rawLine, sdkLine, sdkVersions, setStatus, type Lw, type Raw } from "../lw16";

const rule = (over: Record<string, unknown> = {}, nve: Record<string, unknown> = { noncurrentDays: 1 }) => ({
  id: "r1",
  status: "Enabled",
  filter: {},
  noncurrentVersionExpiration: nve,
  ...over,
});

interface Case {
  label: string;
  body: unknown;
  expect: "accept" | "refuse" | null;
  /** doc line the expectation comes from */
  src?: string;
}

const mod: TestModule = {
  id: "SS20",
  title: "lifecycle policy: rule limits, replace semantics, error codes (expiry wait is SS20b)",
  where: "local",
  requires: ["pat"],
  destructive: true,
  async run(ctx: Ctx): Promise<TestResult[]> {
    if (!ctx.orgs.pro) return [{ id: "SS20", title: "SS20", status: "skip", detail: "PVLAB_ORG_PRO not set (pass the Team org slug)" }];
    const out: TestResult[] = [];
    let ref = "";
    try {
      let lw: Lw;
      try {
        lw = await openProject(ctx, "ss20");
      } catch (e) {
        ref = (e as { ref?: string }).ref ?? "";
        throw e;
      }
      ref = lw.p.ref;
      if (lw.capabilityObjectVersioning !== true) {
        out.push({ id: "SS20", title: "SS20 blocked", status: "skip", detail: `capabilities.object_versioning=${lw.capabilityObjectVersioning} (SS13)` });
        return out;
      }
      const sdk = sdkVersions();
      const B = await mkBucket(lw, "lc", "ENABLED");
      const put = (b: string, body: unknown): Promise<Raw> => raw(lw, "PUT", `/bucket/${b}/lifecycle`, { body });
      const get = (b: string): Promise<Raw> => raw(lw, "GET", `/bucket/${b}/lifecycle`);
      const del = (b: string): Promise<Raw> => raw(lw, "DELETE", `/bucket/${b}/lifecycle`);
      const manyRules = (n: number) => Array.from({ length: n }, (_, i) => rule({ id: `rule-${i}` }));

      // ---- SS20a: validation grid ----
      {
        const m: Record<string, string> = { ...sdk, org_plan: lw.plan, storage_version: lw.storageVersion };
        const cases: Case[] = [
          { label: "A01_minimal_noncurrentDays_1", body: { rules: [rule()] }, expect: "accept", src: "noncurrentDays 1 or more" },
          { label: "A02_newerNoncurrentVersions_1", body: { rules: [rule({}, { noncurrentDays: 5, newerNoncurrentVersions: 1 })] }, expect: "accept", src: "newer 1 to 100" },
          { label: "A03_newerNoncurrentVersions_100", body: { rules: [rule({}, { noncurrentDays: 5, newerNoncurrentVersions: 100 })] }, expect: "accept", src: "newer 1 to 100" },
          { label: "A04_id_255_chars", body: { rules: [rule({ id: "x".repeat(255) })] }, expect: "accept", src: "id up to 255 characters" },
          { label: "A05_id_omitted", body: { rules: [{ status: "Enabled", filter: {}, noncurrentVersionExpiration: { noncurrentDays: 1 } }] }, expect: "accept", src: "Storage generates one if you omit it" },
          { label: "A06_status_Disabled", body: { rules: [rule({ status: "Disabled" })] }, expect: "accept", src: "Disabled keeps the rule stored" },
          { label: "A07_1000_rules", body: { rules: manyRules(1000) }, expect: "accept", src: "1 to 1,000 rules" },
          { label: "A08_noncurrentDays_3650", body: { rules: [rule({}, { noncurrentDays: 3650 })] }, expect: "accept", src: "1 or more" },
          { label: "A09_two_rules", body: { rules: [rule({ id: "a" }, { noncurrentDays: 30 }), rule({ id: "b" }, { noncurrentDays: 7, newerNoncurrentVersions: 3 })] }, expect: "accept", src: "more than one rule" },
          { label: "R01_1001_rules", body: { rules: manyRules(1001) }, expect: "refuse", src: "1 to 1,000 rules" },
          { label: "R02_empty_rules", body: { rules: [] }, expect: "refuse", src: "1 to 1,000 rules" },
          { label: "R03_id_256_chars", body: { rules: [rule({ id: "x".repeat(256) })] }, expect: "refuse", src: "id up to 255 characters" },
          { label: "R04_noncurrentDays_0", body: { rules: [rule({}, { noncurrentDays: 0 })] }, expect: "refuse", src: "Must be 1 or more" },
          { label: "R05_noncurrentDays_minus1", body: { rules: [rule({}, { noncurrentDays: -1 })] }, expect: "refuse", src: "Must be 1 or more" },
          { label: "R06_newer_0", body: { rules: [rule({}, { noncurrentDays: 5, newerNoncurrentVersions: 0 })] }, expect: "refuse", src: "Accepts 1 to 100" },
          { label: "R07_newer_101", body: { rules: [rule({}, { noncurrentDays: 5, newerNoncurrentVersions: 101 })] }, expect: "refuse", src: "Accepts 1 to 100" },
          { label: "R08_filter_prefix", body: { rules: [rule({ filter: { prefix: "a/" } })] }, expect: "refuse", src: "Prefix, tag, and size filters aren't supported" },
          { label: "R09_filter_tag", body: { rules: [rule({ filter: { tag: { key: "k", value: "v" } } })] }, expect: "refuse", src: "tag filters" },
          { label: "R10_filter_size", body: { rules: [rule({ filter: { objectSizeGreaterThan: 1 } })] }, expect: "refuse", src: "size filters" },
          { label: "R11_filter_omitted", body: { rules: [{ id: "r1", status: "Enabled", noncurrentVersionExpiration: { noncurrentDays: 1 } }] }, expect: "refuse", src: "filter Required" },
          { label: "R12_status_missing", body: { rules: [{ id: "r1", filter: {}, noncurrentVersionExpiration: { noncurrentDays: 1 } }] }, expect: "refuse", src: "status Required" },
          { label: "R13_status_lowercase", body: { rules: [rule({ status: "enabled" })] }, expect: "refuse", src: "Enabled / Disabled" },
          { label: "R14_nve_missing", body: { rules: [{ id: "r1", status: "Enabled", filter: {} }] }, expect: "refuse", src: "noncurrentVersionExpiration Required" },
          { label: "R15_nve_without_noncurrentDays", body: { rules: [rule({}, { newerNoncurrentVersions: 2 })] }, expect: "refuse", src: "noncurrentDays Required" },
          { label: "R16_duplicate_ids", body: { rules: [rule({ id: "dup" }), rule({ id: "dup" }, { noncurrentDays: 2 })] }, expect: "refuse", src: "storage-js: ids must be unique when set" },
          { label: "R17_no_rules_key", body: {}, expect: "refuse", src: "1 to 1,000 rules" },
          { label: "R18_rules_null", body: { rules: null }, expect: "refuse", src: "1 to 1,000 rules" },
          { label: "E01_other_action_expiration", body: { rules: [{ ...rule(), expiration: { days: 1 } }] }, expect: null, src: "only action" },
          { label: "E02_other_action_alone", body: { rules: [{ id: "r1", status: "Enabled", filter: {}, expiration: { days: 1 } }] }, expect: "refuse", src: "only action is noncurrentVersionExpiration" },
          { label: "E03_noncurrentDays_string", body: { rules: [rule({}, { noncurrentDays: "30" })] }, expect: null },
          { label: "E04_noncurrentDays_1.5", body: { rules: [rule({}, { noncurrentDays: 1.5 })] }, expect: null, src: "Integer" },
          { label: "E05_newer_1.5", body: { rules: [rule({}, { noncurrentDays: 5, newerNoncurrentVersions: 1.5 })] }, expect: null, src: "Integer" },
          { label: "E06_unknown_rule_key", body: { rules: [{ ...rule(), color: "blue" }] }, expect: null },
          { label: "E07_unknown_top_level_key", body: { rules: [rule()], extra: 1 }, expect: null },
          { label: "E08_noncurrentDays_huge_2147483647", body: { rules: [rule({}, { noncurrentDays: 2147483647 })] }, expect: null },
          { label: "E09_noncurrentDays_huge_1e10", body: { rules: [rule({}, { noncurrentDays: 1e10 })] }, expect: null },
          { label: "E10_empty_id", body: { rules: [rule({ id: "" })] }, expect: null },
        ];
        const bad: string[] = [];
        for (const c of cases) {
          const r = await put(B, c.body);
          const accepted = r.status >= 200 && r.status < 300;
          m[c.label] = `${accepted ? "accepted" : "refused"} ${r.status} ${accepted ? "" : r.text.replace(/\s+/g, " ").slice(0, 150)}`.trim();
          if (c.expect === "accept" && !accepted) bad.push(`${c.label} (doc: ${c.src}) refused`);
          if (c.expect === "refuse" && accepted) bad.push(`${c.label} (doc: ${c.src}) accepted`);
          if (accepted && c.label === "A05_id_omitted") {
            const g = await get(B);
            m.A05_generated_id = JSON.stringify((g.json as any)?.rules?.[0]?.id ?? g.text.slice(0, 100));
            if (!(g.json as any)?.rules?.[0]?.id) bad.push("A05 no generated id in GET");
          }
          if (accepted && c.label === "A01_minimal_noncurrentDays_1") {
            const g = await get(B);
            m.A01_get_shape = JSON.stringify(g.json ?? g.text).slice(0, 300);
          }
        }
        out.push({
          id: "SS20a",
          title: `lifecycle validation grid: ${cases.filter((c) => c.expect === "accept").length} accept, ${cases.filter((c) => c.expect === "refuse").length} refuse (scored), ${cases.filter((c) => c.expect === null).length} edge cases recorded`,
          status: bad.length ? "fail" : "pass",
          detail: bad.length ? `differs from doc at: ${bad.join("; ")}` : "every scored accept and refuse case matches the docs",
          measurements: m,
        });
      }

      // ---- SS20b1: replace, get, delete ----
      {
        const m: Record<string, string> = {};
        const bad: string[] = [];
        await del(B);
        const g0 = await get(B);
        m.get_no_policy = rawLine(g0);
        if (!/NoSuchLifecycleConfiguration/i.test(g0.text)) bad.push("get with no policy did not answer NoSuchLifecycleConfiguration");
        const sg0 = await lw.sb.storage.getBucketLifecycle(B);
        m.sdk_get_no_policy = sdkLine(sg0);
        await put(B, { rules: [rule({ id: "A" }, { noncurrentDays: 30 }), rule({ id: "B" }, { noncurrentDays: 7 })] });
        m.after_put_A_B = ids((await get(B)).json);
        await put(B, { rules: [rule({ id: "C" }, { noncurrentDays: 3, newerNoncurrentVersions: 2 })] });
        const gC = await get(B);
        m.after_put_C_only = ids(gC.json);
        m.after_put_C_body = JSON.stringify(gC.json).slice(0, 300);
        if (ids(gC.json) !== "C") bad.push(`replace left ${ids(gC.json)} (doc: the whole policy is replaced)`);
        // the same through supabase-js
        const su = await lw.sb.storage.updateBucketLifecycle(B, { rules: [{ id: "D", status: "Enabled", filter: {}, noncurrentVersionExpiration: { noncurrentDays: 2 } }] });
        m.sdk_update = sdkLine(su) + ` data=${JSON.stringify(su.data)?.slice(0, 120)}`;
        const sg = await lw.sb.storage.getBucketLifecycle(B);
        m.sdk_get = sg.error ? sdkLine(sg) : JSON.stringify(sg.data).slice(0, 200);
        const d1 = await lw.sb.storage.deleteBucketLifecycle(B);
        m.sdk_delete = sdkLine(d1) + ` data=${JSON.stringify(d1.data)?.slice(0, 100)}`;
        m.get_after_delete = rawLine(await get(B));
        m.delete_again = rawLine(await del(B));
        const sd = await lw.sb.storage.updateBucketLifecycle(B, { rules: [{ id: "bad", status: "Enabled", filter: { prefix: "x" } as any, noncurrentVersionExpiration: { noncurrentDays: 1 } }] });
        m.sdk_update_bad_filter = sdkLine(sd);
        out.push({ id: "SS20b1", title: "replace semantics, get/delete, NoSuchLifecycleConfiguration (raw and supabase-js)", status: bad.length ? "fail" : "pass", detail: bad.length ? bad.join("; ") : "whole-policy replace and NoSuchLifecycleConfiguration match the docs", measurements: m });
      }

      // ---- SS20c: bucket states ----
      {
        const m: Record<string, string> = {};
        const D = await mkBucket(lw, "lcd", "DISABLED");
        const dp = await put(D, { rules: [rule()] });
        m.put_on_DISABLED_bucket = rawLine(dp);
        m.get_on_DISABLED_bucket = rawLine(await get(D));
        await setStatus(lw, D, "ENABLED");
        m.get_after_enabling_versioning = rawLine(await get(D));
        const S = await mkBucket(lw, "lcs", "SUSPENDED");
        m.put_on_SUSPENDED_bucket = rawLine(await put(S, { rules: [rule()] }));
        m.get_on_SUSPENDED_bucket = rawLine(await get(S));
        m.put_on_missing_bucket = rawLine(await put("no-such-bucket-ss-lw16", { rules: [rule()] }));
        m.get_on_missing_bucket = rawLine(await get("no-such-bucket-ss-lw16"));
        m.delete_bucket_with_policy = sdkLine(await lw.sb.storage.deleteBucket(D));
        out.push({ id: "SS20c", title: "policy on a DISABLED, SUSPENDED and missing bucket; versioning enabled after the policy; delete a bucket that has a policy", status: "info", detail: `put on DISABLED: ${String(m.put_on_DISABLED_bucket).split(" ")[0]}; on SUSPENDED: ${String(m.put_on_SUSPENDED_bucket).split(" ")[0]}`, measurements: m });
      }
    } catch (e) {
      out.push({ id: "SS20", title: "SS20 aborted", status: "fail", detail: `threw: ${(e as Error).message}` });
    } finally {
      if (ref) {
        const del = await closeProject(ctx, ref, "ss20");
        out.push({ id: "SS20_teardown", title: "project deleted", status: del.status >= 200 && del.status < 300 ? "info" : "fail", detail: `DELETE HTTP ${del.status} at ${del.at}` });
      }
    }
    return out;
  },
};

const ids = (j: any) => ((j?.rules ?? []) as Array<{ id?: string }>).map((r) => r.id).join(",");

export default mod;
