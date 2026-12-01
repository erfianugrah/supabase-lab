/**
 * RC04 - changing a node's `jwt-secret`: does a config reload pick it up
 * without a restart, how long does that take, and what does a restart cost
 * under steady load?
 *
 * Ledger Q4 / H4 of docs/plans/2026-10-02-replica-cluster-tpa.md. The reload
 * mechanism comes from the PostgREST v11 configuration docs ("Configuration
 * Reloading"): `jwt-secret` is marked reloadable, a config file change is
 * applied on SIGUSR2, and environment variables cannot change on a running
 * process, so each node reads its key set from a file (`jwt-secret =
 * "@/etc/postgrest/jwks.json"`, lib/rig.ts) and a change is a rewrite plus a
 * signal. Per PostgREST version, on node a:
 *
 *   reload   start with the HS256 key alone; with HS256 GETs running at
 *            RC04_RATE_HZ (default 50, chosen for the run, not measured),
 *            rewrite the file to the mixed set and send SIGUSR2; poll with an
 *            EdDSA token every 25 ms. Columns: time to the first EdDSA 200,
 *            HS256 requests refused during it.
 *   restart  the same change with `docker restart` instead of the signal:
 *            time to the first EdDSA 200 and the refused-request window of
 *            the HS256 stream (from the first non-200 sample to the last, and
 *            how many got no answer).
 *   old key  start with the HS256 key and Ed25519 key 1; a token from key 1
 *            is accepted; rewrite the set to HS256 + key 2 (key 1 removed),
 *            reload, and poll the key-1 token until it is refused. CHANGELOG
 *            #4014 (fixed in 12.2.9, "JWT cache allows old tokens after the
 *            jwt-secret is changed in a config reload") makes 12.2.3 the
 *            version to watch; this runs the default config, with no JWT
 *            cache setting, so it measures what a default node does.
 *
 * Grade: pass when the reload variant accepts the new key within 15 s and
 * refuses no HS256 request; fail otherwise (H4's restart branch: the restart
 * columns then size the window).
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { nodeLogs, removeNode, restartNode, setJwks, signalReload, startNode } from "../lib/docker";
import { edToken, hsOnlyJwks, hsToken, jwksOf, mixedJwks, newKeys, generateIdp } from "../lib/jwks";
import { READ_PATH, call, refusals, startLoad, untilTrue } from "../lib/probe";
import { nodeUrl, type Rig, type Version } from "../lib/rig";
import { prepare, versionsOf } from "../lib/run";

const ID = "RC04";
const BUDGET_MS = 15_000;
const POLL_MS = 25;

const mod: TestModule = {
  id: ID,
  title: "jwt-secret change per PostgREST version: reload (SIGUSR2) vs restart, refused-request window under load",
  where: "local",
  requires: [],
  timeoutMs: 1_800_000,

  async run(ctx: Ctx): Promise<TestResult[]> {
    const p = await prepare(ctx, ID, this.title);
    if ("out" in p) return p.out;
    const rate = Math.max(1, Number(ctx.endpoints["rate_hz"] ?? process.env.RC04_RATE_HZ ?? 50) || 50);
    const out: TestResult[] = [];
    for (const v of versionsOf(ctx)) out.push(await oneVersion(v, p.rig, rate));
    return out;
  },
};

async function oneVersion(v: Version, rig: Rig, rate: number): Promise<TestResult> {
  const id = `${ID}-${v}`;
  const title = `PostgREST ${v}: jwt-secret change by reload, by restart, and the old key afterwards`;
  const m: Record<string, string | number> = { postgrest: v, rate_hz: rate };
  const notes: string[] = [];
  const base = nodeUrl(rig, v, "a");
  try {
    const keys = await newKeys();
    const ed = await edToken(keys.ed);
    const hs = await hsToken(keys, null);

    // reload
    let s = await startNode(rig, v, "a", hsOnlyJwks(keys));
    if (!s.ok) return fail(id, title, m, `server did not start: ${s.detail}`);
    m.before_eddsa = (await call(base, "GET", READ_PATH, ed)).status;
    m.before_hs = (await call(base, "GET", READ_PATH, hs)).status;
    let load = startLoad(base, READ_PATH, hs, rate);
    await Bun.sleep(500);
    await setJwks(rig, v, "a", mixedJwks(keys));
    let t0 = load.now();
    const signalled = await signalReload(v, "a");
    const reloadMs = await untilTrue(async () => (await call(base, "GET", READ_PATH, ed)).status === 200, BUDGET_MS, POLL_MS);
    await Bun.sleep(500);
    await load.stop();
    m.reload_signal_sent = signalled ? 1 : 0;
    m.reload_first_eddsa_200_ms = reloadMs < 0 ? `not within ${BUDGET_MS}` : reloadMs;
    const rr = refusals(load.samples, t0);
    const reloadSamples = load.samples.length;
    m.reload_hs_refused = rr.count;
    m.reload_hs_samples = reloadSamples;

    // restart
    s = await startNode(rig, v, "a", hsOnlyJwks(keys));
    if (!s.ok) return fail(id, title, m, `server did not start for the restart run: ${s.detail}`);
    load = startLoad(base, READ_PATH, hs, rate);
    await Bun.sleep(500);
    await setJwks(rig, v, "a", mixedJwks(keys));
    t0 = load.now();
    const back = await restartNode(rig, v, "a");
    const restartMs = await untilTrue(async () => (await call(base, "GET", READ_PATH, ed)).status === 200, BUDGET_MS, POLL_MS);
    await Bun.sleep(500);
    await load.stop();
    const rs = refusals(load.samples, t0);
    m.restart_answering_again = back ? 1 : 0;
    m.restart_first_eddsa_200_ms = restartMs < 0 ? `not within ${BUDGET_MS}` : restartMs;
    m.restart_hs_refused = rs.count;
    m.restart_hs_no_answer = rs.noAnswer;
    m.restart_hs_window_ms = rs.windowMs;
    m.restart_hs_refused_from_ms = rs.count ? rs.firstMs - t0 : "none";
    m.restart_hs_refused_until_ms = rs.count ? rs.lastMs - t0 : "none";

    // old key after a reload
    const key2 = await generateIdp("EdDSA");
    const old = await edToken(keys.ed);
    s = await startNode(rig, v, "a", mixedJwks(keys));
    if (!s.ok) return fail(id, title, m, `server did not start for the old-key run: ${s.detail}`);
    m.old_key_before = (await call(base, "GET", READ_PATH, old)).status;
    await setJwks(rig, v, "a", jwksOf(keys.hsJwk, key2.publicJwk));
    await signalReload(v, "a");
    const newOk = await untilTrue(async () => (await call(base, "GET", READ_PATH, await edToken(key2))).status === 200, BUDGET_MS, POLL_MS);
    const oldGone = await untilTrue(async () => (await call(base, "GET", READ_PATH, old)).status === 401, 10_000, POLL_MS);
    m.old_key_reload_new_key_200_ms = newOk < 0 ? `not within ${BUDGET_MS}` : newOk;
    m.old_key_refused_after_ms = oldGone < 0 ? "still accepted after 10000" : oldGone;

    // A baseline that was not a 200 (e.g. 503 PGRST002 before the schema cache
    // loaded) proves nothing about the old key, so it cannot grade a pass
    // (2026-12-01: 11.2.0 and 12.2.3 'passed' on a 503 baseline).
    const baselineOk = m.old_key_before === 200;
    const reloadWorks = reloadMs >= 0 && rr.count === 0 && baselineOk;
    if (!baselineOk) notes.push(`the old key's baseline read answered ${m.old_key_before}, not 200, so the run is not graded`);
    else if (!reloadWorks) notes.push(reloadMs < 0 ? `a reload did not make the node accept the new key within ${BUDGET_MS} ms` : `${rr.count} HS256 requests were refused during the reload`);
    return {
      id,
      title,
      status: reloadWorks ? "pass" : "fail",
      detail:
        `reload: first EdDSA 200 after ${m.reload_first_eddsa_200_ms} ms, ${rr.count} of ${reloadSamples} HS256 requests refused; ` +
        `restart: first EdDSA 200 after ${m.restart_first_eddsa_200_ms} ms, ${rs.count} HS256 requests refused over ${rs.windowMs} ms starting ${m.restart_hs_refused_from_ms} ms after the trigger (${rs.noAnswer} unanswered); ` +
        `old key: accepted before (${m.old_key_before}), refused after the reload ${m.old_key_refused_after_ms} ms${notes.length ? `; ${notes.join("; ")}` : ""}`,
      measurements: m,
      evidence: reloadWorks ? undefined : await nodeLogs(v, "a", 30),
    };
  } finally {
    await removeNode(v, "a");
  }
}

function fail(id: string, title: string, m: Record<string, string | number>, detail: string): TestResult {
  return { id, title, status: "fail", detail, measurements: m };
}

export default mod;
