import { describe, expect, test } from "bun:test";
import type { Ctx } from "../../../harness/src/types";
import mod from "../tests/rp05-migration-rollback";
import { flagsLine, gitBranchSkipped, logRollbackSql, orderLabel, splitLog } from "./rollback";

describe("logRollbackSql", () => {
  test("a stored rollback that records which step ran, one statement", () => {
    expect(logRollbackSql("rp_order_log", "o2")).toBe("insert into public.rp_order_log(step) values ('o2')");
  });

  test("refuses a table or tag that is not a plain identifier, so no quoting can break the SQL", () => {
    expect(() => logRollbackSql("rp_order_log", "o1'); drop table x; --")).toThrow();
    expect(() => logRollbackSql("public.rp_order_log", "o1")).toThrow();
    expect(() => logRollbackSql("rp_order_log", "")).toThrow();
  });
});

describe("splitLog", () => {
  test("comma list in id order, empty string is no rows", () => {
    expect(splitLog("o3,o2,o1")).toEqual(["o3", "o2", "o1"]);
    expect(splitLog("")).toEqual([]);
    expect(splitLog("o1")).toEqual(["o1"]);
  });

  test("an unreadable log (HTTP text) is null, not an empty list", () => {
    expect(splitLog("HTTP 400 relation does not exist")).toBeNull();
  });
});

describe("orderLabel", () => {
  const applied = ["o1", "o2", "o3"];

  test("newest first is the reverse of the apply order", () => {
    expect(orderLabel(applied, ["o3", "o2", "o1"])).toBe("reverse of apply order");
  });

  test("oldest first is the apply order", () => {
    expect(orderLabel(applied, ["o1", "o2", "o3"])).toBe("apply order");
  });

  test("nothing logged: no stored rollback ran", () => {
    expect(orderLabel(applied, [])).toBe("none ran");
  });

  test("a log that could not be read is not read as none ran", () => {
    expect(orderLabel(applied, null)).toBe("unreadable");
  });

  test("a prefix of the run is partial, whichever way it went", () => {
    expect(orderLabel(applied, ["o3", "o2"])).toBe("partial");
    expect(orderLabel(applied, ["o1"])).toBe("partial");
  });

  test("a different permutation, a repeat or an unknown step is other", () => {
    expect(orderLabel(applied, ["o2", "o3", "o1"])).toBe("other");
    expect(orderLabel(applied, ["o3", "o3", "o2"])).toBe("other");
    expect(orderLabel(applied, ["o3", "zz", "o1"])).toBe("other");
  });

  test("one applied step has no order to read", () => {
    expect(orderLabel(["a"], ["a"])).toBe("n/a (fewer than two steps)");
  });

  test("two applied steps: the two orders are not confused with partial", () => {
    expect(orderLabel(["a", "b"], ["b", "a"])).toBe("reverse of apply order");
    expect(orderLabel(["a", "b"], ["a", "b"])).toBe("apply order");
  });
});

describe("flagsLine", () => {
  test("name=value pairs in the given order", () => {
    expect(flagsLine([["fa", "true"], ["fb", "false"], ["fc", "HTTP 400 x"]])).toBe("fa=true,fb=false,fc=HTTP 400 x");
  });
});

describe("gitBranchSkipped", () => {
  test("a skip with the reason in the report, not a silent omission", () => {
    const r = gitBranchSkipped();
    expect(r.id).toBe("RP05k");
    expect(r.status).toBe("skip");
    expect(r.detail).toMatch(/dashboard-only/);
    expect(r.detail).toMatch(/git-connected/);
  });
});

describe("RP05 module", () => {
  test("skips with a reason when no Pro org is supplied", async () => {
    const got = await mod.run({ orgs: {} } as unknown as Ctx);
    const r = Array.isArray(got) ? got : [got];
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ id: "RP05", status: "skip" });
  });
});
