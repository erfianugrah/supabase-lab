/**
 * R12 - how stable is "a cached private object is served after the policy is
 * tightened" (R05c), and does it hold at a second PoP.
 *
 * R05c failed in 4 of 4 runs on the Zurich project (2026-08-20 x3, 2026-11-17)
 * and 3 of 7 on a Seoul project (2026-12-07), passing in the other four with an
 * identical flow. A one-read verdict per run cannot tell a per-request outcome
 * from a per-run one, so this module repeats the denied read.
 *
 * Flow, one private bucket and object:
 *   1. permissive policy (all authenticated users may read)
 *   2. warm PoP SIN (this machine): user1 x2, user2 x1
 *   3. warm PoP ICN (the residency-vantage function pinned to the project
 *      region): user1 x2, user2 x1
 *   4. tighten the policy to user1 only
 *   5. read as user2 (denied): 10 back-to-back from SIN, then 10 back-to-back
 *      from ICN, then 5 more from SIN spaced 4 s apart
 *   6. read as user1 (allowed) from SIN, as the control that the object and
 *      the path still work
 *
 * Each sequence is recorded as `status/cache` pairs in order. `fail` if any
 * denied read returned 200; the sequence is the finding.
 * Creates and deletes one private bucket, three users and one policy in-run.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { VANTAGE_SLUG, deployFunction, getKeys, projectRegion, psql, vantage } from "../lib";

const PRIV = "r12-private";
const OBJ = "probe.txt";

const mod: TestModule = {
  id: "R12",
  title: "Denied reads of a cached private object, repeated, at two PoPs",
  where: "local",
  requires: ["pat", "db"],
  destructive: true, // bucket, object, users, policy, vantage function; cleaned up in-run
  async run(ctx: Ctx): Promise<TestResult[]> {
    const region = await projectRegion(ctx);
    const keys = await getKeys(ctx);
    if (!region || !keys.anon || !keys.service) return [{ id: "R12a", title: this.title, status: "fail", detail: "missing region or keys" }];
    const anonKey = keys.anon;
    const dep = await deployFunction(ctx, VANTAGE_SLUG);
    if (!dep.ok) return [{ id: "R12a", title: this.title, status: "fail", detail: `deploy failed: ${dep.detail}` }];

    const base = `https://${ctx.apiHost}`;
    const svc = { apikey: keys.service, Authorization: `Bearer ${keys.service}` };
    const anon = { apikey: anonKey, Authorization: `Bearer ${anonKey}` };
    const url = `${base}/storage/v1/object/authenticated/${PRIV}/${OBJ}`;

    async function createUser(email: string): Promise<{ id: string; token: string }> {
      const password = `Pw!${crypto.randomUUID()}`;
      const c = await fetch(`${base}/auth/v1/admin/users`, {
        method: "POST",
        headers: { ...svc, "content-type": "application/json" },
        body: JSON.stringify({ email, password, email_confirm: true }),
      });
      const u = (await c.json()) as { id?: string };
      const l = await fetch(`${base}/auth/v1/token?grant_type=password`, {
        method: "POST",
        headers: { ...anon, "content-type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const s = (await l.json()) as { access_token?: string };
      return { id: u.id ?? "", token: s.access_token ?? "" };
    }
    const readLocal = async (token: string): Promise<string> => {
      const res = await fetch(url, { headers: { apikey: anonKey, Authorization: `Bearer ${token}` } });
      await res.arrayBuffer();
      return `${res.status}/${res.headers.get("cf-cache-status") ?? "absent"}`;
    };
    const readIcn = async (token: string, n: number): Promise<{ seq: string; colo: string; ranIn: string }> => {
      const v = await vantage(ctx, anonKey, "object", { url, n: String(n) }, region, { "x-probe-apikey": anonKey, "x-probe-bearer": token });
      const r = v.result as Record<string, string | number>;
      return { seq: [r.sequence, `${r.status}/${r.cache}`].filter(Boolean).join(","), colo: String(r.colo), ranIn: v.region };
    };

    const userIds: string[] = [];
    try {
      await fetch(`${base}/storage/v1/bucket`, {
        method: "POST",
        headers: { ...svc, "content-type": "application/json" },
        body: JSON.stringify({ id: PRIV, name: PRIV, public: false }),
      });
      await fetch(`${base}/storage/v1/object/${PRIV}/${OBJ}`, {
        method: "POST",
        headers: { ...svc, "content-type": "text/plain" },
        body: `r12 ${Date.now()}`,
      });
      const pol = await psql(ctx, `create policy r12_read on storage.objects for select to authenticated using (bucket_id = '${PRIV}')`);
      if (!pol.ok) return [{ id: "R12a", title: this.title, status: "fail", detail: `policy setup failed: ${pol.out.slice(0, 200)}` }];
      const ts = Date.now();
      const u1 = await createUser(`r12-a-${ts}@example.com`);
      const u2 = await createUser(`r12-b-${ts}@example.com`);
      userIds.push(u1.id, u2.id);
      if (!u1.token || !u2.token) return [{ id: "R12a", title: this.title, status: "fail", detail: "user setup failed" }];

      const m: Record<string, string> = { project_region: region };
      m.warm_sin_user1 = [await readLocal(u1.token), await readLocal(u1.token)].join(",");
      m.warm_sin_user2 = await readLocal(u2.token);
      const w1 = await readIcn(u1.token, 2);
      const w2 = await readIcn(u2.token, 1);
      m.warm_icn_user1 = `${w1.seq} (colo ${w1.colo}, ran in ${w1.ranIn})`;
      m.warm_icn_user2 = `${w2.seq} (colo ${w2.colo})`;

      const tight = await psql(
        ctx,
        `drop policy r12_read on storage.objects; create policy r12_read on storage.objects for select to authenticated using (bucket_id = '${PRIV}' and auth.uid() = '${u1.id}'::uuid)`,
      );
      if (!tight.ok) return [{ id: "R12a", title: this.title, status: "fail", detail: `policy tighten failed: ${tight.out.slice(0, 200)}`, measurements: m }];

      const sin: string[] = [];
      for (let i = 0; i < 10; i++) sin.push(await readLocal(u2.token));
      const icn = await readIcn(u2.token, 10);
      const later: string[] = [];
      for (let i = 0; i < 5; i++) {
        await new Promise((r) => setTimeout(r, 4000));
        later.push(await readLocal(u2.token));
      }
      m.denied_user2_sin_back_to_back = sin.join(",");
      m.denied_user2_icn_back_to_back = `${icn.seq} (colo ${icn.colo})`;
      m.denied_user2_sin_4s_apart = later.join(",");
      m.allowed_user1_sin_after = await readLocal(u1.token);

      const all = [...sin, ...icn.seq.split(","), ...later];
      const served = all.filter((x) => x.startsWith("200/")).length;
      return [
        {
          id: "R12a",
          title: this.title,
          status: served > 0 ? "fail" : "pass",
          detail:
            `denied user2 read ${all.length} times after the policy was tightened: ${served} answered 200. ` +
            `SIN back-to-back: ${m.denied_user2_sin_back_to_back}; ICN back-to-back: ${m.denied_user2_icn_back_to_back}; SIN 4 s apart: ${m.denied_user2_sin_4s_apart}`,
          measurements: m,
        },
      ];
    } finally {
      await psql(ctx, `drop policy if exists r12_read on storage.objects`).catch(() => {});
      await fetch(`${base}/storage/v1/bucket/${PRIV}/empty`, { method: "POST", headers: svc }).catch(() => {});
      await fetch(`${base}/storage/v1/bucket/${PRIV}`, { method: "DELETE", headers: svc }).catch(() => {});
      for (const id of userIds) await fetch(`${base}/auth/v1/admin/users/${id}`, { method: "DELETE", headers: svc }).catch(() => {});
    }
  },
};
export default mod;
