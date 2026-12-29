import { expect, test } from "bun:test";
import { activityWindow, cpuBetween, latSummary, metricsWindow, parseMetrics, pct } from "./stats.mjs";

test("pct is nearest rank", () => {
  expect(pct([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 99)).toBe(10);
  expect(pct([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 50)).toBe(5);
  expect(pct([], 50)).toBe(-1);
});

test("latSummary counts over-threshold samples", () => {
  const s = latSummary([1, 2, 30, 60]);
  expect(s.n).toBe(4);
  expect(s.over20).toBe(2);
  expect(s.over50).toBe(1);
  expect(s.max).toBe(60);
});

const text = (idle0: number, busy0: number, idle1: number, busy1: number, wait: number) =>
  [
    `node_cpu_seconds_total{cpu="0",mode="idle",supabase_identifier="x"} ${idle0}`,
    `node_cpu_seconds_total{cpu="0",mode="user",supabase_identifier="x"} ${busy0}`,
    `node_cpu_seconds_total{cpu="1",mode="idle",supabase_identifier="x"} ${idle1}`,
    `node_cpu_seconds_total{cpu="1",mode="system",supabase_identifier="x"} ${busy1}`,
    `pgbouncer_pools_client_waiting_connections{database="postgres",user="postgres",supabase_identifier="x"} ${wait}`,
    `pgbouncer_stats_client_wait_seconds_total{database="postgres",user="postgres"} ${wait}`,
  ].join("\n");

test("parseMetrics and cpuBetween give per-core busy", () => {
  const a = parseMetrics(text(100, 0, 100, 0, 0));
  const b = parseMetrics(text(110, 90, 190, 10, 3));
  const c = cpuBetween(a, b);
  expect(c.cores["0"]).toBe(90);
  expect(c.cores["1"]).toBe(10);
  expect(c.max_core).toBe(90);
  expect(c.overall).toBe(50);
});

test("metricsWindow reads gauge max and counter delta", () => {
  const scr = [
    { t: 0, ...parseMetrics(text(0, 0, 0, 0, 0)) },
    { t: 10, ...parseMetrics(text(5, 5, 5, 5, 4)) },
    { t: 20, ...parseMetrics(text(9, 9, 9, 9, 1)) },
  ];
  const w = metricsWindow(scr, 5, 20);
  expect(w.gauges_max.client_waiting_connections).toBe(4);
  expect(w.counter_delta.client_wait_seconds_total).toBe(1);
});

test("activityWindow ignores errors", () => {
  const w = activityWindow([{ t: 1, auth_backends: 2, total: 5, active: 1, idle_in_txn: 0, idle: 4 }, { t: 2, err: "x" }], 0, 5);
  expect(w.samples).toBe(1);
  expect(w.auth_backends_max).toBe(2);
});

import { stepLines } from "./rebuild.mjs";
test("stepLines reads step starts from run.log against the run date", () => {
  const log = "[04:47:14] S01 baseline 0/s rep 1\n[04:48:14]   ok/s - errors -\n[05:28:13] S28 plaintext 200/s rep 2\n";
  const s = stepLines(log, "2026-12-29");
  expect(s.map((x) => x.id)).toEqual(["S01", "S28"]);
  expect(s[1]).toMatchObject({ variant: "plaintext", rate: 200, rep: 2, t_log: Date.parse("2026-12-29T05:28:13Z") });
});
