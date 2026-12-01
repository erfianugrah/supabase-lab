/**
 * RC01 - does each PostgREST version start with a JWKS holding an HS256 `oct`
 * key and an Ed25519 `OKP` key, and verify an EdDSA token from it?
 *
 * Ledger Q1 / hypothesis H1 of docs/plans/2026-10-02-replica-cluster-tpa.md:
 * an older major that cannot parse `OKP` keys would refuse every external
 * token, or fail to load the key set at all. Local rung, no project: one
 * PostgREST container per version (11.2.0, 12.2.3, 16.6) on node a of the
 * Docker Postgres trio (`make pg-up`).
 *
 * Per version: the server starts with the mixed key set and answers; an EdDSA
 * token carrying the registered kid reads the seed table (200); a well-formed
 * EdDSA token from another key with another kid is refused with 401 `PGRST301`
 * (the negative control: a 200 here would mean the server does not verify the
 * signature). Probes record the status and error code, never the token.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { removeNode, startNode, nodeLogs } from "../lib/docker";
import { edToken, generateIdp, mixedJwks, newKeys } from "../lib/jwks";
import { READ_PATH, call } from "../lib/probe";
import { nodeUrl } from "../lib/rig";
import { prepare, versionsOf } from "../lib/run";

const ID = "RC01";

const mod: TestModule = {
  id: ID,
  title: "PostgREST per version: mixed JWKS (HS256 + Ed25519) loads, EdDSA token accepted, unknown Ed25519 key refused",
  where: "local",
  requires: [],
  timeoutMs: 600_000,

  async run(ctx: Ctx): Promise<TestResult[]> {
    const p = await prepare(ctx, ID, this.title);
    if ("out" in p) return p.out;
    const rig = p.rig;
    const out: TestResult[] = [];
    const keys = await newKeys();
    const other = await generateIdp("EdDSA");
    for (const v of versionsOf(ctx)) {
      try {
        const started = await startNode(rig, v, "a", mixedJwks(keys));
        const base = nodeUrl(rig, v, "a");
        const good = started.ok ? await call(base, "GET", READ_PATH, await edToken(keys.ed)) : null;
        const bad = started.ok ? await call(base, "GET", READ_PATH, await edToken(other)) : null;
        const pass = !!good && !!bad && good.status === 200 && bad.status === 401 && bad.code === "PGRST301";
        out.push({
          id: `${ID}-${v}`,
          title: `PostgREST ${v}: mixed JWKS, EdDSA token and unknown-key control`,
          status: pass ? "pass" : "fail",
          detail: started.ok
            ? `EdDSA token with the registered kid: ${good!.status} ${good!.code}; Ed25519 token from an unknown key and kid: ${bad!.status} ${bad!.code} ${bad!.message}`
            : `server did not start: ${started.detail}`,
          measurements: {
            postgrest: v,
            server_answering: started.ok ? 1 : 0,
            eddsa_status: good?.status ?? "none",
            eddsa_code: good?.code || "-",
            unknown_key_status: bad?.status ?? "none",
            unknown_key_code: bad?.code || "-",
            unknown_key_message: bad?.message || "-",
          },
          evidence: started.ok ? undefined : started.detail,
        });
        if (!started.ok) out[out.length - 1]!.evidence = `${started.detail}\n${await nodeLogs(v, "a", 20)}`;
      } finally {
        await removeNode(v, "a");
      }
    }
    return out;
  },
};
export default mod;
