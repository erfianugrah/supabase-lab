import { describe, expect, test } from "bun:test";
import {
  bisect,
  blockPlan,
  blockRole,
  blockSchema,
  classifyError,
  docsSlots,
  edgeNear,
  fmt,
  maxBackends,
  nominalSlots,
  selected,
  searchMax,
  textHitsLockTable,
  trail,
} from "./locks";
import { portFor } from "./rig";

const small = {
  max_connections: 90,
  autovacuum_max_workers: 3,
  max_worker_processes: 8,
  max_wal_senders: 10,
  max_prepared_transactions: 0,
};

describe("capacity formulas", () => {
  test("MaxBackends adds the auxiliary slots to max_connections", () => {
    expect(maxBackends(small)).toBe(90 + 3 + 1 + 8 + 10);
  });
  test("nominal slots multiply by MaxBackends plus prepared transactions", () => {
    expect(nominalSlots(64, small)).toBe(64 * 112);
    expect(nominalSlots(64, { ...small, max_prepared_transactions: 5 })).toBe(64 * 117);
  });
  test("the docs formula uses max_connections only", () => {
    expect(docsSlots(64, small)).toBe(64 * 90);
  });
});

describe("classifyError", () => {
  test("a 53200 whose hint names max_locks_per_transaction is the lock table", () => {
    expect(
      classifyError({ code: "53200", message: "out of shared memory", hint: 'You might need to increase "max_locks_per_transaction".' }),
    ).toBe("lock_table");
  });
  test("the PG15 hint without quotes is the lock table too", () => {
    expect(classifyError({ code: "53200", hint: "You might need to increase max_locks_per_transaction." })).toBe("lock_table");
  });
  test("the predicate hint is kept apart from the lock hint", () => {
    expect(classifyError({ code: "53200", hint: 'You might need to increase "max_pred_locks_per_transaction".' })).toBe("predicate_table");
  });
  test("a 53200 about something else is not either table", () => {
    expect(classifyError({ code: "53200", message: "out of memory", hint: "" })).toBe("other_53200");
  });
  test("other sqlstates and missing errors are other", () => {
    expect(classifyError({ code: "40001" })).toBe("other");
    expect(classifyError(undefined)).toBe("other");
  });
});

describe("textHitsLockTable", () => {
  test("matches a pg_dump failure line", () => {
    const t = 'pg_dump: error: query failed: ERROR:  out of shared memory\nHINT:  You might need to increase "max_locks_per_transaction".';
    expect(textHitsLockTable(t)).toBe(true);
  });
  test("does not match an unrelated error", () => {
    expect(textHitsLockTable("ERROR: relation does not exist")).toBe(false);
  });
});

/** A fake operation that survives up to `limit` tables. */
const upTo = (limit: number) => async (n: number) => n <= limit;

describe("searchMax", () => {
  test("finds the edge within one step when the prediction is low", async () => {
    const r = await searchMax({ predict: 100, step: 50, cap: 100_000, ok: upTo(1853) });
    expect(r.maxOk).toBe(1850);
    expect(r.minFail).toBe(1900);
    expect(r.capped).toBe(false);
  });
  test("finds the edge within one step when the prediction is high", async () => {
    const r = await searchMax({ predict: 9000, step: 50, cap: 100_000, ok: upTo(1853) });
    expect(r.maxOk).toBe(1850);
    expect(r.minFail).toBe(1900);
  });
  test("reports a cap that still passes as capped with no failure", async () => {
    const r = await searchMax({ predict: 500, step: 50, cap: 2000, ok: upTo(1_000_000) });
    expect(r).toMatchObject({ maxOk: 2000, minFail: null, capped: true });
  });
  test("a failure at the smallest size gives maxOk 0", async () => {
    const r = await searchMax({ predict: 500, step: 50, cap: 2000, ok: async () => false });
    expect(r.maxOk).toBe(0);
    expect(r.minFail).toBe(50);
  });
  test("probes are bounded: log-scale, not linear", async () => {
    const r = await searchMax({ predict: 100, step: 10, cap: 1_000_000, ok: upTo(12_345) });
    expect(r.probes.length).toBeLessThan(30);
  });
});

describe("bisect", () => {
  test("narrows a known bracket to step 1", async () => {
    const r = await bisect(1850, 1900, 1, upTo(1853));
    expect(r.maxOk).toBe(1853);
    expect(r.minFail).toBe(1854);
  });
  test("each probe is recorded in order", async () => {
    const r = await bisect(0, 16, 1, upTo(5));
    expect(r.probes.map((p) => p.n)).toEqual([8, 4, 6, 5]);
    expect(trail(r.probes)).toBe("8:FAIL 4:ok 6:FAIL 5:ok");
  });
});

describe("naming and formatting", () => {
  test("blockPlan splits into full blocks and a remainder", () => {
    expect(blockPlan(1853, 50)).toEqual({ full: 37, rem: 3 });
    expect(blockPlan(100, 50)).toEqual({ full: 2, rem: 0 });
  });
  test("block names sort lexically", () => {
    expect(blockSchema(7)).toBe("b0007");
    expect(blockRole(12)).toBe("lt_o_0012");
    expect([blockSchema(10), blockSchema(9)].sort()).toEqual(["b0009", "b0010"]);
  });
  test("fmt groups thousands", () => {
    expect(fmt(12064)).toBe("12,064");
  });
});

describe("ports", () => {
  test("slots map into 55451-55456 and refuse anything else", () => {
    expect(portFor(0)).toBe(55451);
    expect(portFor(5)).toBe(55456);
    expect(() => portFor(6)).toThrow();
    expect(() => portFor(-1)).toThrow();
  });
});

describe("edgeNear", () => {
  test("finds the edge inside the window", async () => {
    const r = await edgeNear(upTo(2403), 2400, 8);
    expect(r.maxOk).toBe(2403);
  });
  test("returns null when the edge is outside the window", async () => {
    expect((await edgeNear(upTo(100), 2400, 8)).maxOk).toBeNull();
    expect((await edgeNear(upTo(10_000), 2400, 8)).maxOk).toBeNull();
  });
});

describe("selected", () => {
  test("empty selects all", () => {
    expect(selected(undefined, "sb17-mc90-l64")).toBe(true);
    expect(selected("", "x")).toBe(true);
  });
  test("a token is an exact id, so one id does not drag in its longer siblings", () => {
    expect(selected("sb17-mc90-l64", "sb17-mc90-l64")).toBe(true);
    expect(selected("sb17-mc90-l64", "sb17-mc90-l64-pt50")).toBe(false);
  });
  test("a trailing star is a prefix", () => {
    expect(selected("sb17-mc90-*", "sb17-mc90-l256")).toBe(true);
    expect(selected("sb17-mc90-*", "sb17-mc160-l64")).toBe(false);
  });
  test("a comma list selects any member", () => {
    expect(selected("a, b", "b")).toBe(true);
    expect(selected("a, b", "c")).toBe(false);
  });
});
