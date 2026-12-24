import { describe, expect, test } from "bun:test";
import { digestSql, redact, waitFor, walAtLeast } from "./local-rig";

describe("local-rig helpers", () => {
  test("redact removes every occurrence of the secret", () => {
    expect(redact("a SECRET b SECRET", "SECRET")).toBe("a *** b ***");
    expect(redact("nothing", "")).toBe("nothing");
  });
  test("walAtLeast compares segment names of one timeline", () => {
    const a = "000000010000000000000005";
    expect(walAtLeast(a, a)).toBe(true);
    expect(walAtLeast("000000010000000000000006", a)).toBe(true);
    expect(walAtLeast("000000010000000000000004", a)).toBe(false);
    expect(walAtLeast(null, a)).toBe(false);
  });
  test("digestSql orders by the key and tolerates nulls", () => {
    const q = digestSql("public.t");
    expect(q).toContain("order by id");
    expect(q).toContain("coalesce(v::text, '~')");
  });
  test("waitFor returns the value, or ok false at the deadline", async () => {
    let n = 0;
    const hit = await waitFor(async () => (++n >= 3 ? "x" : undefined), 2000, 5);
    expect(hit.ok).toBe(true);
    expect(hit.value).toBe("x");
    const miss = await waitFor(async () => undefined, 30, 5);
    expect(miss.ok).toBe(false);
  });
});
