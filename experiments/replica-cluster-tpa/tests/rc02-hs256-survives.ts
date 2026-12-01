/**
 * RC02 - do existing HS256 tokens survive adding an Ed25519 key to the JWKS?
 *
 * Ledger Q2 / H2 of docs/plans/2026-10-02-replica-cluster-tpa.md, the
 * no-regression question: adding a key must not break the tokens already in
 * use. Per PostgREST version (11.2.0, 12.2.3, 16.6), node a, the same HS256
 * tokens are sent under two key sets: the HS256 `oct` key alone (baseline)
 * and that key plus the new `OKP` key (the mixed set). Each set is a fresh
 * container, so a key set is judged on its own and not on a reload.
 *
 * Three tokens per set: no `kid` in the header, the `oct` key's kid, and a
 * kid the set does not hold. PostgREST's CHANGELOG puts the `kid` rule at
 * 13.0.0 ("if the JWT contains a kid, PostgREST looks for the key in the
 * jwt-secret; if it does not, it tries each key in turn"), so the unknown-kid
 * column is expected to differ between 11.2.0 / 12.2.3 and 16.6; it is
 * recorded, not graded. The grade is the other four: both baseline tokens and
 * both mixed-set tokens must read the seed table.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { nodeLogs, removeNode, startNode } from "../lib/docker";
import { hsOnlyJwks, hsToken, mixedJwks, newKeys } from "../lib/jwks";
import { READ_PATH, call } from "../lib/probe";
import { nodeUrl } from "../lib/rig";
import { prepare, versionsOf } from "../lib/run";

const ID = "RC02";

const mod: TestModule = {
  id: ID,
  title: "PostgREST per version: HS256 tokens (no kid, kid, unknown kid) under the HS-only JWKS and under the mixed JWKS",
  where: "local",
  requires: [],
  timeoutMs: 600_000,

  async run(ctx: Ctx): Promise<TestResult[]> {
    const p = await prepare(ctx, ID, this.title);
    if ("out" in p) return p.out;
    const rig = p.rig;
    const out: TestResult[] = [];
    const keys = await newKeys();
    const tokens = { nokid: await hsToken(keys, null), kid: await hsToken(keys, keys.hsKid), wrongkid: await hsToken(keys, "no-such-kid") };
    for (const v of versionsOf(ctx)) {
      try {
        const m: Record<string, string | number> = { postgrest: v };
        const notes: string[] = [];
        let graded = true;
        for (const [set, jwks] of [["hs_only", hsOnlyJwks(keys)], ["mixed", mixedJwks(keys)]] as const) {
          const started = await startNode(rig, v, "a", jwks);
          if (!started.ok) {
            graded = false;
            notes.push(`${set}: server did not start: ${started.detail}`);
            continue;
          }
          for (const [name, tok] of Object.entries(tokens)) {
            const r = await call(nodeUrl(rig, v, "a"), "GET", READ_PATH, tok);
            m[`${set}_${name}`] = r.status === 200 ? 200 : `${r.status} ${r.code}`.trim();
            if (name !== "wrongkid" && r.status !== 200) graded = false;
          }
        }
        out.push({
          id: `${ID}-${v}`,
          title: `PostgREST ${v}: HS256 tokens before and after the Ed25519 key joins the JWKS`,
          status: graded ? "pass" : "fail",
          detail: `HS-only set: no kid ${m.hs_only_nokid ?? "-"}, oct kid ${m.hs_only_kid ?? "-"}, unknown kid ${m.hs_only_wrongkid ?? "-"}; mixed set: no kid ${m.mixed_nokid ?? "-"}, oct kid ${m.mixed_kid ?? "-"}, unknown kid ${m.mixed_wrongkid ?? "-"}${notes.length ? `; ${notes.join("; ")}` : ""}`,
          measurements: m,
          evidence: notes.length ? `${notes.join("\n")}\n${await nodeLogs(v, "a", 20)}` : undefined,
        });
      } finally {
        await removeNode(v, "a");
      }
    }
    return out;
  },
};
export default mod;
