/**
 * RC03 - a new key that reaches only some nodes, behind a GET round-robin
 * router: what share of requests fail, and does the partial rollout stay
 * visible as 401s rather than being routed around?
 *
 * Ledger Q3 / H3 of docs/plans/2026-10-02-replica-cluster-tpa.md, local rung
 * (RC05 is the managed twin). Per PostgREST version, three nodes (a primary
 * with the writes, b and c standbys) start with the HS256 key alone. The
 * router under test is the pg-router Worker under `wrangler dev`, primary =
 * node a, replicas = b and c, with a tap in front of each node that names the
 * node in the answer (lib/router.ts). The new Ed25519 key is then rolled out
 * one node at a time - none, a, a+b, a+b+c - by rewriting that node's key set
 * and sending SIGUSR2; after each step the module sends
 *
 *   - 300 GETs through the router with an EdDSA token, 10 in flight
 *   - 50 POSTs through the router with the same token
 *   - 50 GETs with an HS256 token (the traffic that must not break)
 *   - one GET straight to each node with the EdDSA token
 *
 * and reads `/__admin/metrics`. Prediction: GETs succeed in proportion to the
 * updated standbys (0, 0, ~150, 300 of 300), POSTs follow node a alone (50 of
 * 50 from the step that updates a), HS256 GETs always succeed, and the 401s
 * trip no circuit (the router counts only 5xx and network failures as
 * failures, so a refused token stays a 401 at the client). The replica list
 * holds b and c only, so a GET never reaches a: the step that updates only a
 * is the one where every EdDSA GET fails while writes work.
 *
 * Needs the Postgres trio (`make pg-up`) and a checkout of the router with its
 * dependencies installed (`PG_ROUTER_DIR`, `bun install` there). Local vantage.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { removeAll, prepare, versionsOf } from "../lib/run";
import { setJwks, signalReload, startNode } from "../lib/docker";
import { edToken, hsOnlyJwks, hsToken, mixedJwks, newKeys } from "../lib/jwks";
import { READ_PATH, WRITE_PATH, call, callMany, histogram, share, untilTrue } from "../lib/probe";
import { NODES, nodeUrl, type NodeId, type Rig, type Version } from "../lib/rig";
import { ROUTED_PREFIX, circuitVerdict, circuits, startRouter, startTaps, type RunningRouter, type Taps } from "../lib/router";

const ID = "RC03";
const GETS = 300;
const POSTS = 50;
const HS_GETS = 50;
/** Allowed distance from the proportional share, in requests out of 300 (round robin gives 150 each; a few go astray if the cursor starts mid-pair). */
const TOLERANCE = 30;

/** Rollout steps: step i updates NODES[i - 1]. */
const STEPS = ["none", "a", "a+b", "a+b+c"] as const;

const mod: TestModule = {
  id: ID,
  title: "Partial key rollout behind pg-router: GET share per node, POSTs to the primary, circuits under 401s",
  where: "local",
  requires: [],
  timeoutMs: 1_800_000,

  async run(ctx: Ctx): Promise<TestResult[]> {
    const p = await prepare(ctx, ID, this.title);
    if ("out" in p) return p.out;
    const rig = p.rig;
    const skip = (detail: string): TestResult[] => [{ id: ID, title: this.title, status: "skip", detail }];
    if (!rig.routerDir) return skip("PVLAB_ENDPOINT_ROUTER_DIR not set (`make probe PG_ROUTER_DIR=<checkout of the router>`)");
    if (!existsSync(join(rig.routerDir, "node_modules", "wrangler"))) return skip("the router checkout has no node_modules/wrangler (run `bun install` there)");

    const taps = startTaps(rig);
    const router = await startRouter(rig);
    if ("error" in router) {
      taps.stop();
      return [{ id: ID, title: this.title, status: "fail", detail: router.error }];
    }
    const out: TestResult[] = [];
    try {
      for (const v of versionsOf(ctx)) out.push(await oneVersion(v, rig, taps, router));
    } finally {
      taps.stop();
      const left = await router.stop();
      if (left) out.push({ id: `${ID}-cleanup`, title: "router left running", status: "info", detail: left });
    }
    return out;
  },
};

async function oneVersion(v: Version, rig: Rig, taps: Taps, router: RunningRouter): Promise<TestResult> {
  const id = `${ID}-${v}`;
  const title = `PostgREST ${v}: key rolled out a, then b, then c behind pg-router`;
  const keys = await newKeys();
  const ed = await edToken(keys.ed);
  const hs = await hsToken(keys, null);
  const m: Record<string, string | number> = { postgrest: v };
  const problems: string[] = [];
  try {
    for (const n of NODES) {
      const s = await startNode(rig, v, n, hsOnlyJwks(keys));
      if (!s.ok) return { id, title, status: "fail", detail: `node ${n} did not start: ${s.detail}`, measurements: m };
    }
    taps.retarget(v);
    const updated: NodeId[] = [];
    const summary: string[] = [];
    for (let i = 0; i < STEPS.length; i++) {
      if (i > 0) {
        const n = NODES[i - 1]!;
        await setJwks(rig, v, n, mixedJwks(keys));
        await signalReload(v, n);
        const ms = await untilTrue(async () => (await call(nodeUrl(rig, v, n), "GET", READ_PATH, ed)).status === 200, 20_000, 50);
        m[`s${i}_pickup_ms_${n}`] = ms;
        if (ms < 0) problems.push(`step ${STEPS[i]}: node ${n} did not accept the new key within 20 s of the reload`);
        updated.push(n);
      }
      const gets = await callMany(GETS, 10, () => call(router.url, "GET", `${ROUTED_PREFIX}${READ_PATH}`, ed));
      const posts = await callMany(POSTS, 5, () => call(router.url, "POST", `${ROUTED_PREFIX}${WRITE_PATH}`, ed));
      const hsGets = await callMany(HS_GETS, 10, () => call(router.url, "GET", `${ROUTED_PREFIX}${READ_PATH}`, hs));
      const direct = await Promise.all(NODES.map(async (n) => `${n}:${(await call(nodeUrl(rig, v, n), "GET", READ_PATH, ed)).status}`));
      const verdict = circuitVerdict(await circuits(router));
      const standbys = updated.filter((n) => n !== "a").length;
      const getOk = gets.filter((r) => r.status === 200).length;
      const expectGet = (GETS * standbys) / 2;
      const postOk = posts.filter((r) => r.status === 201).length;
      const degraded = [...gets, ...posts, ...hsGets].filter((r) => r.degraded).length;
      const s = `s${i}`;
      Object.assign(m, {
        [`${s}_updated`]: updated.join("+") || "none",
        [`${s}_get_ok`]: `${getOk}/${GETS}`,
        [`${s}_get_b`]: share(gets, [200], "b"),
        [`${s}_get_c`]: share(gets, [200], "c"),
        [`${s}_get_statuses`]: histogram(gets),
        [`${s}_post_ok`]: `${postOk}/${POSTS}`,
        [`${s}_post_statuses`]: histogram(posts),
        [`${s}_hs_get_ok`]: share(hsGets, [200]),
        [`${s}_direct_eddsa`]: direct.join(" "),
        [`${s}_degraded`]: degraded,
        [`${s}_circuits`]: verdict,
      });
      summary.push(`${STEPS[i]}: GET ${getOk}/${GETS} (b ${share(gets, [200], "b")}, c ${share(gets, [200], "c")}), POST ${postOk}/${POSTS}, HS256 GET ${share(hsGets, [200])}, direct ${direct.join(" ")}`);
      if (Math.abs(getOk - expectGet) > TOLERANCE) problems.push(`step ${STEPS[i]}: ${getOk}/${GETS} GETs succeeded, expected about ${expectGet}`);
      if (postOk !== (updated.includes("a") ? POSTS : 0)) problems.push(`step ${STEPS[i]}: ${postOk}/${POSTS} POSTs succeeded, expected ${updated.includes("a") ? POSTS : 0}`);
      if (hsGets.some((r) => r.status !== 200)) problems.push(`step ${STEPS[i]}: HS256 GETs were refused (${histogram(hsGets)})`);
      if (verdict !== "closed") problems.push(`step ${STEPS[i]}: circuits ${verdict}`);
      if (degraded) problems.push(`step ${STEPS[i]}: ${degraded} answers came from the primary because no replica looked healthy`);
    }
    return {
      id,
      title,
      status: problems.length ? "fail" : "pass",
      detail: `${summary.join(" | ")}${problems.length ? ` | PROBLEMS: ${problems.join("; ")}` : ""}`,
      measurements: m,
    };
  } finally {
    await removeAll(v);
  }
}

export default mod;
