import { describe, expect, test } from "bun:test";
import type { Ctx } from "../../../harness/src/types";
import hosted, { hostedSkipReason } from "../tests/ea06-hosted";

const ctx = (over: Partial<Ctx>): Ctx => ({ ref: "", apiHost: "", ...over }) as unknown as Ctx;

describe("EA06 self-skips", () => {
  test("without a project ref", () => {
    expect(hostedSkipReason(ctx({}), {})).toMatch(/PVLAB_REF/);
  });
  test("without a PAT, then without an anon key, then without the opt-in", () => {
    expect(hostedSkipReason(ctx({ ref: "r" }), {})).toMatch(/SUPABASE_ACCESS_TOKEN/);
    expect(hostedSkipReason(ctx({ ref: "r", pat: "p" }), {})).toMatch(/SUPABASE_ANON_KEY/);
    expect(hostedSkipReason(ctx({ ref: "r", pat: "p", anonKey: "k" }), {})).toMatch(/PVLAB_EXTENSION_ACL_HOSTED=1/);
  });
  test("only the opt-in lets it through", () => {
    expect(hostedSkipReason(ctx({ ref: "r", pat: "p", anonKey: "k" }), { PVLAB_EXTENSION_ACL_HOSTED: "1" })).toBeUndefined();
  });
  test("the module returns one skip result and touches nothing when run without a ref", async () => {
    const r = [await hosted.run(ctx({}))].flat();
    expect(r).toHaveLength(1);
    expect(r[0]?.status).toBe("skip");
    expect(r[0]?.id).toBe("EA06");
  });
});
