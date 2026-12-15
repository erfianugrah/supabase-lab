/**
 * K12 - REST and GraphQL return the same rows under RLS, per user.
 *
 * Signs in alice (Sales) and carol (Marketing) with the publishable key, then
 * reads public.purchase_requests through the Data API (PostgREST) and through
 * /graphql/v1 (pg_graphql) as each user and as anon. The kit revokes the
 * table from anon and scopes SELECT to the reader's department by RLS, so:
 * anon gets no rows on either API; each user gets a non-empty set; the two
 * users' sets are disjoint; REST and GraphQL agree for the same user.
 *
 * Setup is idempotent: `create extension if not exists pg_graphql` through
 * the Management API SQL route (pg_graphql is absent on new projects, DD02).
 * The demo needs it on anyway. Covers the RLS half of the lab plan's GQ01
 * (docs/research/2026-12-15-lw16-test-plan.md); mutations, paging and
 * relations are not covered here.
 *
 * Needs: the seed (evidence/users-<ref>.json; override with PVLAB_USERS_FILE).
 */
import { readFileSync } from "node:fs";
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { mgmt } from "../../../harness/src/mgmt";

const GQL = "{ purchase_requestsCollection(first: 100) { edges { node { id } } } }";

async function publishableKey(ctx: Ctx): Promise<string> {
  const r = await mgmt(ctx, "GET", `/projects/${ctx.ref}/api-keys?reveal=true`);
  const keys = (r.json ?? []) as { type?: string; api_key?: string }[];
  const k = keys.find((x) => x.type === "publishable")?.api_key;
  if (!k) throw new Error(`no publishable key (http ${r.status})`);
  return k;
}

async function signIn(ctx: Ctx, pub: string, email: string, password: string): Promise<string> {
  const r = await fetch(`https://${ctx.apiHost}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: pub, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (!r.ok) throw new Error(`sign-in ${email}: http ${r.status}`);
  return ((await r.json()) as { access_token: string }).access_token;
}

type Read = { status: number; ids: string[] | null; note: string };

async function viaRest(ctx: Ctx, pub: string, jwt?: string): Promise<Read> {
  const r = await fetch(`https://${ctx.apiHost}/rest/v1/purchase_requests?select=id`, {
    headers: { apikey: pub, ...(jwt ? { Authorization: `Bearer ${jwt}` } : {}) },
  });
  const text = await r.text();
  if (!r.ok) return { status: r.status, ids: null, note: text.slice(0, 200) };
  const rows = JSON.parse(text) as { id: string }[];
  return { status: r.status, ids: rows.map((x) => x.id).sort(), note: "" };
}

async function viaGraphql(ctx: Ctx, pub: string, jwt?: string): Promise<Read> {
  const r = await fetch(`https://${ctx.apiHost}/graphql/v1`, {
    method: "POST",
    headers: { apikey: pub, "Content-Type": "application/json", ...(jwt ? { Authorization: `Bearer ${jwt}` } : {}) },
    body: JSON.stringify({ query: GQL }),
  });
  const text = await r.text();
  let j: { data?: { purchase_requestsCollection?: { edges: { node: { id: string } }[] } | null }; errors?: { message: string }[] };
  try {
    j = JSON.parse(text);
  } catch {
    return { status: r.status, ids: null, note: text.slice(0, 200) };
  }
  const coll = j.data?.purchase_requestsCollection;
  if (!coll) return { status: r.status, ids: null, note: (j.errors ?? []).map((e) => e.message).join("; ").slice(0, 200) };
  return { status: r.status, ids: coll.edges.map((e) => e.node.id).sort(), note: "" };
}

const same = (a: string[] | null, b: string[] | null) => !!a && !!b && a.length === b.length && a.every((x, i) => x === b[i]);
const desc = (x: Read) => (x.ids ? `${x.ids.length} rows (http ${x.status})` : `no rows: http ${x.status} ${x.note}`);

const mod: TestModule = {
  id: "K12",
  title: "REST and GraphQL return the same rows under RLS, per user",
  where: "local",
  requires: ["pat"],
  async run(ctx: Ctx): Promise<TestResult[]> {
    if (!ctx.ref) return [{ id: "K12", title: this.title, status: "skip", detail: "no project ref (PVLAB_REF)" }];
    const usersFile = process.env.PVLAB_USERS_FILE ?? `evidence/users-${ctx.ref}.json`;
    let pub: string;
    let alice: string;
    let carol: string;
    try {
      const ext = await mgmt(ctx, "POST", `/projects/${ctx.ref}/database/query`, {
        query: "create extension if not exists pg_graphql",
      });
      if (ext.status >= 300) throw new Error(`create extension: http ${ext.status} ${ext.text.slice(0, 200)}`);
      const creds = JSON.parse(readFileSync(usersFile, "utf8")) as Record<string, string>;
      const pw = (e: string) => {
        if (!creds[e]) throw new Error(`${e} missing from ${usersFile}`);
        return creds[e];
      };
      pub = await publishableKey(ctx);
      alice = await signIn(ctx, pub, "alice@example.com", pw("alice@example.com"));
      carol = await signIn(ctx, pub, "carol@example.com", pw("carol@example.com"));
    } catch (e) {
      return [{ id: "K12", title: this.title, status: "fail", detail: `setup: ${(e as Error).message}` }];
    }

    const [aR, aG, cR, cG, nR, nG] = await Promise.all([
      viaRest(ctx, pub, alice),
      viaGraphql(ctx, pub, alice),
      viaRest(ctx, pub, carol),
      viaGraphql(ctx, pub, carol),
      viaRest(ctx, pub),
      viaGraphql(ctx, pub),
    ]);
    ctx.log(`alice REST ${desc(aR)}, GraphQL ${desc(aG)}; carol REST ${desc(cR)}, GraphQL ${desc(cG)}; anon REST ${desc(nR)}, GraphQL ${desc(nG)}`);

    const empty = (x: Read) => !x.ids || x.ids.length === 0;
    const disjoint = !!aR.ids && !!cR.ids && aR.ids.every((id) => !cR.ids!.includes(id));
    const r = (n: number, title: string, pass: boolean, detail: string): TestResult => ({
      id: `K12.${String(n).padStart(2, "0")}`,
      title,
      status: pass ? "pass" : "fail",
      detail,
    });
    return [
      r(1, "anon gets no purchase_requests rows over REST", empty(nR), desc(nR)),
      r(2, "anon gets no purchase_requests rows over GraphQL", empty(nG), desc(nG)),
      r(3, "alice and carol each get a non-empty set over REST", !empty(aR) && !empty(cR), `alice ${desc(aR)}; carol ${desc(cR)}`),
      r(4, "alice's and carol's sets are disjoint (department RLS)", disjoint, disjoint ? "no shared ids" : "shared ids or a missing set"),
      r(5, "GraphQL returns the same rows as REST for alice", same(aR.ids, aG.ids), `REST ${desc(aR)}; GraphQL ${desc(aG)}`),
      r(6, "GraphQL returns the same rows as REST for carol", same(cR.ids, cG.ids), `REST ${desc(cR)}; GraphQL ${desc(cG)}`),
    ];
  },
};

export default mod;
