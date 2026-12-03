import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import type { TestModule } from "../../../harness/src/types";
import { IMAGES, PORT_FIRST, PORT_RANGE, Server } from "./rig";
import {
  addWaitRow,
  batchScript,
  cellOf,
  childTable,
  describe as describeSpec,
  emptyWait,
  latency,
  parseLog,
  parseSummary,
  pct,
  scripts,
  share,
  spec,
  spread,
  topWaits,
  updScript,
  updTable,
  waitPct,
} from "./workload";

const count = (s: string, re: RegExp) => (s.match(re) ?? []).length;

describe("batchScript", () => {
  test("fk batch inserts into the child table with a foreign key, one think sleep per row", () => {
    const s = batchScript(spec({ lock: "fk" }));
    expect(count(s, /^INSERT INTO child\(/gm)).toBe(10);
    expect(count(s, /^\\sleep 1 ms$/gm)).toBe(10);
    expect(s).not.toContain("SAVEPOINT");
    expect(s).not.toContain("FOR SHARE");
    expect(s.startsWith("\\set p random(1, :hot)\nBEGIN;\n")).toBe(true);
    expect(s.endsWith("COMMIT;\n")).toBe(true);
  });

  test("per-row savepoints wrap every insert and release it", () => {
    const s = batchScript(spec({ lock: "fk", savepoints: "per_row", rows: 4 }));
    expect(count(s, /^SAVEPOINT s\d+;$/gm)).toBe(4);
    expect(count(s, /^RELEASE SAVEPOINT s\d+;$/gm)).toBe(4);
  });

  test("one savepoint wraps the whole batch", () => {
    const s = batchScript(spec({ lock: "fk", savepoints: "one" }));
    expect(count(s, /SAVEPOINT/g)).toBe(2);
    expect(s.indexOf("SAVEPOINT s0;")).toBeLessThan(s.indexOf("INSERT"));
    expect(s.indexOf("RELEASE SAVEPOINT s0;")).toBeGreaterThan(s.lastIndexOf("INSERT"));
  });

  test("share takes FOR SHARE on the parent and inserts into the table without a foreign key", () => {
    const s = batchScript(spec({ lock: "share" }));
    expect(s).toContain("SELECT 1 FROM parent WHERE id = :p FOR SHARE;");
    expect(s).toContain("INSERT INTO child_nofk(");
    expect(s).not.toContain("INSERT INTO child(");
    expect(childTable(spec({ lock: "share" }))).toBe("child_nofk");
  });

  test("nofk takes no lock and inserts into child_nofk", () => {
    const s = batchScript(spec({ lock: "nofk" }));
    expect(s).not.toContain("FOR SHARE");
    expect(s).toContain("INSERT INTO child_nofk(");
  });

  test("thinkMs 0 emits no sleep", () => {
    expect(batchScript(spec({ thinkMs: 0 }))).not.toContain("\\sleep");
  });
});

describe("scripts", () => {
  test("no update: one script, weight 1", () => {
    const s = scripts(spec({}));
    expect(s.map((x) => x.name)).toEqual(["batch.sql"]);
    expect(s[0]?.weight).toBe(1);
  });

  test("parent update adds script 1 with the configured weights", () => {
    const s = scripts(spec({ upd: "parent", batchWeight: 99, updWeight: 1 }));
    expect(s.map((x) => [x.name, x.weight])).toEqual([["batch.sql", 99], ["upd.sql", 1]]);
    expect(s[1]?.body).toContain("UPDATE parent SET hits = hits + 1");
  });

  test("side update targets parent_stats, never the referenced parent", () => {
    expect(updScript("side")).toContain("UPDATE parent_stats");
    expect(updScript("side")).not.toContain("UPDATE parent ");
    expect(updTable(spec({ upd: "side" }))).toBe("parent_stats");
    expect(updTable(spec({ upd: "none" }))).toBeUndefined();
  });

  test("describe names lock, savepoints and update", () => {
    expect(describeSpec(spec({ lock: "fk", savepoints: "per_row", upd: "parent" }))).toBe("FK insert, 10 savepoints, parent update 9:1");
  });
});

describe("parseLog", () => {
  const log = [
    "0 1 15200 0 1700000000 123 0",
    "1 1 31000 1 1700000000 456 250",
    "2 1 failed",
    "",
    "3 2 14000 0 1700000001 789 100",
  ].join("\n");

  test("reads script, service time and schedule lag, counts odd lines", () => {
    const p = parseLog(log);
    expect(p.rows).toEqual([
      { script: 0, us: 15200, lagUs: 0 },
      { script: 1, us: 31000, lagUs: 250 },
      { script: 0, us: 14000, lagUs: 100 },
    ]);
    expect(p.odd).toBe(1);
  });

  test("a line without the lag field has zero lag", () => {
    expect(parseLog("0 1 100 0 1700000000 5").rows[0]?.lagUs).toBe(0);
  });
});

describe("percentiles", () => {
  test("nearest rank over 1..100", () => {
    const v = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(pct(v, 50)).toBe(50);
    expect(pct(v, 95)).toBe(95);
    expect(pct(v, 99)).toBe(99);
    expect(pct(v, 100)).toBe(100);
  });

  test("single value and empty", () => {
    expect(pct([7], 99)).toBe(7);
    expect(Number.isNaN(pct([], 50))).toBe(true);
  });

  test("latency filters by script and converts to milliseconds", () => {
    const rows = [
      { script: 0, us: 10_000, lagUs: 0 },
      { script: 0, us: 20_000, lagUs: 0 },
      { script: 1, us: 99_000, lagUs: 0 },
    ];
    const l = latency(rows, 0);
    expect(l.n).toBe(2);
    expect(l.p50).toBe(10);
    expect(l.max).toBe(20);
    expect(l.mean).toBe(15);
    expect(latency(rows, 1).n).toBe(1);
  });
});

describe("spread and cells", () => {
  test("median of odd and even counts, min and max", () => {
    expect(spread([3, 1, 2])).toEqual({ med: 2, min: 1, max: 3, n: 3 });
    expect(spread([4, 1, 2, 3]).med).toBe(2.5);
  });

  test("NaN values are dropped, not counted", () => {
    expect(spread([1, Number.NaN, 3]).n).toBe(2);
    expect(cellOf([])).toBe("n/a");
  });

  test("cell is median (min-max) with thousands separators from 1000", () => {
    expect(cellOf([30.1, 33.4, 35.8])).toBe("33.4 (30.1-35.8)");
    expect(cellOf([1200, 1500, 1800], 0)).toBe("1,500 (1,200-1,800)");
  });

  test("share is 0 for an empty whole", () => {
    expect(share(5, 0)).toBe(0);
    expect(share(1, 4)).toBe(25);
  });
});

describe("parseSummary", () => {
  test("reads processed, failed and tps", () => {
    const out = "number of transactions actually processed: 4210\nnumber of failed transactions: 0 (0.000%)\ntps = 210.4 (without initial connection time)";
    expect(parseSummary(out)).toEqual({ processed: 4210, failed: 0, aborted: false, tps: 210.4 });
  });

  test("an aborted run is flagged", () => {
    expect(parseSummary("pgbench: error: Run was aborted; the above results are incomplete.").aborted).toBe(true);
  });
});

describe("wait sampling", () => {
  test("counts only active backends, CPU when there is no wait event", () => {
    const w = emptyWait();
    addWaitRow(w, { state: "active", wait_event_type: "LWLock", wait_event: "MultiXactMemberSLRU" });
    addWaitRow(w, { state: "active", wait_event_type: "LWLock", wait_event: "BufferContent" });
    addWaitRow(w, { state: "active", wait_event_type: null, wait_event: null });
    addWaitRow(w, { state: "idle in transaction", wait_event_type: "Client", wait_event: "ClientRead" });
    expect(w.active).toBe(3);
    expect(w.idleInTx).toBe(1);
    expect(waitPct(w, /MultiXact/)).toBeCloseTo(33.33, 1);
    expect(waitPct(w, /^CPU$/)).toBeCloseTo(33.33, 1);
    expect(topWaits(w, 2)).toContain("LWLock:BufferContent 33%");
  });

  test("no samples reads as none", () => {
    expect(topWaits(emptyWait())).toBe("none");
    expect(waitPct(emptyWait(), /x/)).toBe(0);
  });
});

describe("rig", () => {
  test("every image is pinned by digest", () => {
    for (const img of Object.values(IMAGES)) expect(img.ref).toMatch(/@sha256:[0-9a-f]{64}$/);
  });

  test("a server must be named lab365-* and sit inside the assigned port range", () => {
    expect(() => new Server(IMAGES.stock17, "other-name", PORT_FIRST)).toThrow(/lab365-/);
    expect(() => new Server(IMAGES.stock17, "lab365-x", 5432)).toThrow(/outside/);
    expect(() => new Server(IMAGES.stock17, "lab365-x", PORT_RANGE[0])).not.toThrow();
    expect(new Server(IMAGES.supa17, "lab365-x", PORT_FIRST).adminUser).toBe("supabase_admin");
    expect(new Server(IMAGES.stock17, "lab365-x", PORT_FIRST).adminUser).toBe("postgres");
  });
});

describe("test modules", () => {
  const dir = resolve(import.meta.dir, "../tests");
  const files = readdirSync(dir).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));

  test("one module per file, id matches the file prefix, local vantage", async () => {
    const ids = new Set<string>();
    for (const f of files) {
      const m = (await import(resolve(dir, f))).default as TestModule;
      expect(f.toUpperCase().startsWith(m.id)).toBe(true);
      expect(m.where).toBe("local");
      expect(ids.has(m.id)).toBe(false);
      ids.add(m.id);
    }
    expect([...ids].sort()).toEqual(["MX00", "MX01", "MX02", "MX03", "MX04", "MX05", "MX06"]);
  });

  test("MX05 never writes: its source has no PUT, PATCH, POST or DELETE call", async () => {
    const src = await Bun.file(resolve(dir, "mx05-hosted.ts")).text();
    const code = src.split("\n").filter((l) => !l.trim().startsWith("*") && !l.trim().startsWith("//")).join("\n");
    expect(code).not.toMatch(/mgmt\([^)]*"(PUT|PATCH|POST|DELETE)"/);
    expect(code).toMatch(/mgmt\(ctx, "GET"/);
  });
});
