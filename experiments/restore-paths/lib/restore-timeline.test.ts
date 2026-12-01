import { describe, expect, test } from "bun:test";
import {
  awaitRestoreSettled,
  HEALTHY,
  mergedTransitions,
  readSample,
  recordTimeline,
  restoreSettled,
  statusSample,
  summariseSeries,
  timelineMeasurements,
  type TimelineSample,
} from "./restore-timeline";

const T0 = 1_000_000;
const at = (s: number) => T0 + s * 1000;
const st = (s: number, status: string) => statusSample(at(s), status);
const rd = (s: number, ok: boolean, error?: string) => readSample(at(s), ok, error);

describe("summariseSeries (project status)", () => {
  test("a status that goes non-healthy, recovers and goes non-healthy again is read to the end", () => {
    // statusTimeline in rp.ts stopped at the first healthy read after the first
    // non-healthy one (RP08 R27 2: RESTORING at 10 s, healthy at 20 s). Every
    // sample after that was never taken. Here the second dip is in the series.
    const s = [st(0, HEALTHY), st(10, "RESTORING"), st(20, HEALTHY), st(30, HEALTHY), st(70, "RESTORING"), st(80, "RESTORING"), st(100, HEALTHY)];
    const r = summariseSeries(s, "status", T0);
    expect(r.firstBadS).toBe(10);
    expect(r.lastBadS).toBe(80);
    // runs: 10 -> 20 (10 s) and 70 -> 100 (30 s)
    expect(r.badTotalS).toBe(40);
    expect(r.backGoodS).toBe(20);
    expect(r.seen).toEqual([HEALTHY, "RESTORING", HEALTHY, "RESTORING", HEALTHY]);
    expect(r.samples).toBe(7);
  });

  test("a status that never leaves healthy reports never and zero", () => {
    const r = summariseSeries([st(0, HEALTHY), st(10, HEALTHY), st(20, HEALTHY)], "status", T0);
    expect(r.firstBadS).toBe("never");
    expect(r.lastBadS).toBe("never");
    expect(r.backGoodS).toBe("never");
    expect(r.badTotalS).toBe(0);
    expect(r.seen).toEqual([HEALTHY]);
  });

  test("a run still open at the last sample ends at that sample, not at 'now'", () => {
    const r = summariseSeries([st(0, HEALTHY), st(10, "COMING_UP"), st(20, "COMING_UP"), st(30, "COMING_UP")], "status", T0);
    expect(r.firstBadS).toBe(10);
    expect(r.lastBadS).toBe(30);
    expect(r.badTotalS).toBe(20);
    expect(r.backGoodS).toBe("never");
  });

  test("different non-healthy values in one run are one run", () => {
    const r = summariseSeries([st(0, HEALTHY), st(10, "RESTORING"), st(20, "COMING_UP"), st(30, HEALTHY)], "status", T0);
    expect(r.badTotalS).toBe(20);
    expect(r.seen).toEqual([HEALTHY, "RESTORING", "COMING_UP", HEALTHY]);
  });

  test("seconds are read from the origin, not from the first sample, and rest_read samples are ignored", () => {
    const r = summariseSeries([st(5, HEALTHY), rd(6, false, "HTTP 503"), st(15, "RESTORING"), st(25, HEALTHY)], "status", at(5));
    expect(r.firstBadS).toBe(10);
    expect(r.badTotalS).toBe(10);
    expect(r.samples).toBe(3);
  });

  test("input order does not matter", () => {
    const r = summariseSeries([st(20, HEALTHY), st(10, "RESTORING"), st(0, HEALTHY)], "status", T0);
    expect(r.firstBadS).toBe(10);
    expect(r.badTotalS).toBe(10);
  });
});

describe("summariseSeries (rest_read)", () => {
  test("failures, their modes and the window", () => {
    const s = [rd(0, true), rd(1, true), rd(2, false, "HTTP 503 PGRST002"), rd(3, false, "HTTP 503 PGRST002"), rd(4, false, "timed out"), rd(5, true), rd(6, true)];
    const r = summariseSeries(s, "rest_read", T0);
    expect(r.firstBadS).toBe(2);
    expect(r.lastBadS).toBe(4);
    expect(r.badTotalS).toBe(3);
    expect(r.modes).toEqual(["HTTP 503 PGRST002", "timed out"]);
  });
});

describe("mergedTransitions", () => {
  test("one line per change of the pair, status and rest_read on one clock", () => {
    const s: TimelineSample[] = [
      st(0, HEALTHY),
      rd(0, true),
      rd(1, true),
      st(10, "RESTORING"),
      rd(11, true),
      rd(58, false, "HTTP 503"),
      st(60, HEALTHY),
      rd(59, false, "HTTP 503"),
      rd(443, true),
      st(450, HEALTHY),
    ];
    expect(mergedTransitions(s, T0)).toEqual([
      "t+0s status=ACTIVE_HEALTHY rest_read=up",
      "t+10s status=RESTORING rest_read=up",
      "t+58s status=RESTORING rest_read=down",
      "t+60s status=ACTIVE_HEALTHY rest_read=down",
      "t+443s status=ACTIVE_HEALTHY rest_read=up",
    ]);
  });

  test("before a source has a sample it reads '-'", () => {
    expect(mergedTransitions([st(0, HEALTHY), rd(1, true)], T0)).toEqual(["t+0s status=ACTIVE_HEALTHY rest_read=-", "t+1s status=ACTIVE_HEALTHY rest_read=up"]);
  });
});

describe("restoreSettled", () => {
  const settle = 60_000;
  const healthyBoth = (from: number, to: number): TimelineSample[] => {
    const out: TimelineSample[] = [];
    for (let s = from; s <= to; s += 10) out.push(st(s, HEALTHY), rd(s, true));
    return out;
  };

  test("not settled while nothing has gone wrong: a null result is earned by waiting", () => {
    expect(restoreSettled(healthyBoth(0, 600), { originMs: T0, nowMs: at(600), settleMs: settle })).toBe(false);
  });

  test("not settled until settleMs after the last bad sample of either source", () => {
    const s = [...healthyBoth(0, 40), st(50, "RESTORING"), rd(52, false, "HTTP 503"), ...healthyBoth(60, 200)];
    expect(restoreSettled(s, { originMs: T0, nowMs: at(110), settleMs: settle })).toBe(false); // last bad 52 s, needs 112 s
    expect(restoreSettled(s, { originMs: T0, nowMs: at(112), settleMs: settle })).toBe(true);
  });

  test("a status that goes non-healthy after rest_read recovered pushes the end out", () => {
    const s = [...healthyBoth(0, 40), rd(50, false, "HTTP 503"), ...healthyBoth(60, 100), st(130, "RESTORING"), rd(130, true), st(150, HEALTHY), rd(150, true)];
    expect(restoreSettled(s, { originMs: T0, nowMs: at(180), settleMs: settle })).toBe(false); // last bad 130 s
    expect(restoreSettled(s, { originMs: T0, nowMs: at(190), settleMs: settle })).toBe(true);
  });

  test("not settled when one source has no good sample after the last bad one", () => {
    // status was never read again after RESTORING (throttled): nothing says it recovered
    const s = [st(0, HEALTHY), rd(0, true), st(10, "RESTORING"), rd(20, false, "HTTP 503"), rd(30, true), rd(100, true)];
    expect(restoreSettled(s, { originMs: T0, nowMs: at(300), settleMs: settle })).toBe(false);
  });

  test("a bad sample before the origin is not evidence of the restore", () => {
    const s = [rd(0, false, "HTTP 404"), ...healthyBoth(10, 600)];
    expect(restoreSettled(s, { originMs: at(5), nowMs: at(600), settleMs: settle })).toBe(false);
  });
});

describe("timelineMeasurements", () => {
  test("scalar columns for status and rest_read from one series", () => {
    const s: TimelineSample[] = [st(0, HEALTHY), rd(0, true), st(10, "RESTORING"), rd(15, false, "HTTP 503 PGRST002"), st(20, HEALTHY), rd(40, true), st(50, HEALTHY)];
    const m = timelineMeasurements(s, T0, { statusPollS: 10, statusUnread: 2 });
    expect(m.status_poll_s).toBe(10);
    expect(m.status_polls).toBe(4);
    expect(m.status_unread).toBe(2);
    expect(m.status_first_nonhealthy_s).toBe(10);
    expect(m.status_last_nonhealthy_s).toBe(10);
    expect(m.status_nonhealthy_s).toBe(10);
    expect(m.status_back_healthy_s).toBe(20);
    expect(m.statuses_seen).toBe("ACTIVE_HEALTHY -> RESTORING -> ACTIVE_HEALTHY");
    expect(m.status_final).toBe(HEALTHY);
    expect(m.rest_read_first_fail_s).toBe(15);
    expect(m.rest_read_last_fail_s).toBe(15);
    expect(m.rest_read_failed_s).toBe(25);
    expect(m.rest_read_modes).toBe("HTTP 503 PGRST002");
    expect(typeof m.timeline).toBe("string");
    for (const v of Object.values(m)) expect(["number", "string"]).toContain(typeof v);
  });

  test("never-failed series read 'never', not 0", () => {
    const m = timelineMeasurements([st(0, HEALTHY), rd(0, true)], T0, { statusPollS: 10, statusUnread: 0 });
    expect(m.status_first_nonhealthy_s).toBe("never");
    expect(m.rest_read_first_fail_s).toBe("never");
    expect(m.status_nonhealthy_s).toBe(0);
    expect(m.rest_read_modes).toBe("none");
  });

  test("the transitions column is capped", () => {
    const s: TimelineSample[] = [];
    for (let i = 0; i < 200; i++) s.push(rd(i, i % 2 === 0));
    expect(String(timelineMeasurements(s, T0, { statusPollS: 10, statusUnread: 0 }).timeline).length).toBeLessThanOrEqual(400);
  });
});

describe("recordTimeline", () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  test("polls both sources on one clock; an unreadable status is counted, not recorded", async () => {
    let n = 0;
    const rec = recordTimeline({
      readStatus: async () => {
        n += 1;
        return n === 2 ? null : n === 3 ? "RESTORING" : HEALTHY;
      },
      readProbe: { name: "rest_read", run: async () => ({ ok: true }) },
      statusEveryMs: 5,
      probeEveryMs: 5,
    });
    await sleep(80);
    const samples = await rec.stop();
    const status = samples.filter((x) => x.source === "status");
    expect(status.length).toBeGreaterThanOrEqual(3);
    expect(status.map((x) => x.state)).not.toContain("null");
    expect(status.some((x) => x.state === "RESTORING" && x.bad)).toBe(true);
    expect(rec.unreadStatus()).toBe(1);
    expect(samples.some((x) => x.source === "rest_read" && !x.bad)).toBe(true);
    // chronological
    for (let i = 1; i < samples.length; i++) expect(samples[i]!.atMs).toBeGreaterThanOrEqual(samples[i - 1]!.atMs);
  });

  test("a probe that throws is a failed sample with its text, and the loop goes on", async () => {
    let n = 0;
    const rec = recordTimeline({
      readStatus: async () => HEALTHY,
      readProbe: {
        name: "rest_read",
        run: async () => {
          n += 1;
          if (n === 1) throw new Error("socket closed");
          return { ok: true };
        },
      },
      statusEveryMs: 5,
      probeEveryMs: 5,
    });
    await sleep(60);
    const samples = await rec.stop();
    const reads = samples.filter((x) => x.source === "rest_read");
    expect(reads[0]).toMatchObject({ bad: true, state: "socket closed" });
    expect(reads.some((x) => !x.bad)).toBe(true);
  });

  test("stop() ends the loops: nothing is sampled afterwards", async () => {
    const rec = recordTimeline({
      readStatus: async () => HEALTHY,
      readProbe: { name: "rest_read", run: async () => ({ ok: true }) },
      statusEveryMs: 5,
      probeEveryMs: 5,
    });
    await sleep(30);
    const a = (await rec.stop()).length;
    await sleep(30);
    expect(rec.samples.length).toBe(a);
  });
});

describe("awaitRestoreSettled", () => {
  test("returns 'settled' once restoreSettled holds", async () => {
    let now = at(7);
    const samples: TimelineSample[] = [st(0, HEALTHY), rd(0, true), st(5, "RESTORING"), rd(6, false, "HTTP 503")];
    const r = await awaitRestoreSettled(
      { samples },
      {
        originMs: T0,
        settleMs: 60_000,
        maxMs: 600_000,
        now: () => now,
        sleep: async (ms) => {
          now += ms;
          // both sources healthy from 10 s on, sampled as time passes
          const s = Math.round((now - T0) / 1000);
          samples.push(st(s, HEALTHY), rd(s, true));
        },
      },
    );
    expect(r).toBe("settled");
    expect(now - at(6)).toBeGreaterThanOrEqual(60_000);
  });

  test("returns 'max_wait' when nothing ever goes wrong", async () => {
    let now = at(0);
    const samples: TimelineSample[] = [st(0, HEALTHY), rd(0, true)];
    const r = await awaitRestoreSettled(
      { samples },
      {
        originMs: T0,
        settleMs: 60_000,
        maxMs: 120_000,
        now: () => now,
        sleep: async (ms) => {
          now += ms;
          const s = Math.round((now - T0) / 1000);
          samples.push(st(s, HEALTHY), rd(s, true));
        },
      },
    );
    expect(r).toBe("max_wait");
    expect(now - T0).toBeGreaterThanOrEqual(120_000);
  });
});
