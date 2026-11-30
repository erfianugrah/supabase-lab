/**
 * K10 - why the first fanout-api call after a deploy answers 502.
 *
 * K05 saw it on every fresh `make bff-deploy` (2026-10-08 to 10-13): the
 * function's own all-failed 502, all four upstreams `timeout` at ~801 ms,
 * 3-4 s of wall time. The inferred cause was cold `upstream-mock` isolates
 * past fanout-api's 800 ms per-call timeout; the mock's own logs were never
 * read. This module separates the hypotheses on a throwaway project:
 *
 *   S  the bff-deploy shape on a new project: deploy mock, deploy fanout-api,
 *      set the two secrets, then call fanout-api (first, then second)
 *   A  redeploy both functions, call fanout-api (first, then second)
 *   B  redeploy both functions, call the four mock endpoints directly (two
 *      parallel passes), then call fanout-api (first, then second)
 *   C  redeploy only upstream-mock (fanout-api stays warm), call fanout-api
 *
 * Cold mocks past the timeout predict: A and C answer 502, B answers 200.
 * A 502 in B says something else; C 200 with A 502 points at fanout-api's
 * own cold start. Every call records status, wall time, response headers and
 * the function's per-upstream report; afterwards the logs endpoint is read
 * for function_edge_logs and function_logs, and each row is put in the
 * window of the call it happened during (execution time, status, Boot rows).
 * Raw log rows go to evidence/k10-logs-<stamp>.json (gitignored: they carry
 * the project ref).
 *
 * Known limit (run 2026-10-26): a mock request that fanout-api abandoned at
 * its timeout writes no function_edge_logs row, and its Boot row lands after
 * the first call ended, so the window assignment counts it in the SECOND
 * call's window (first windows show mock_boots 0, second windows 7-8). Read
 * Boot timing from the raw dump, or add a gap between first and second calls.
 *
 * Self-provisioning like K06/K07 (lib/scratch-project.ts, prefix
 * PVLAB_PROJECT_PREFIX), so `destructive`; deletes the project at the end.
 * PVLAB_K10_ROUNDS (default 3) sets how many A/B/C rounds run.
 *   sx SUPABASE_ACCESS_TOKEN -- make first-call-probe
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { $ } from "bun";
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { logsQuery } from "../../../harness/src/platform";
import { api, claimsOf, passwordToken, provision, teardown, type Scratch } from "../lib/scratch-project";
import { assign, normalise, summarise, type RawLogRow, type Window } from "../lib/first-call";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SQL_FILES = ["sql/00-baseline.sql", "sql/10-app.sql", "sql/50-fanout.sql"].map((f) => `${ROOT}${f}`);
const ENDPOINTS = ["profile", "feed", "inbox", "stats"] as const;
const TITLE = "first fanout-api call after a deploy: cold upstream-mock vs cold fanout-api";
const LOG_WAIT_MS = 120_000;

interface Call {
  label: string;
  start: number;
  end: number;
  status: number;
  wall_ms: number;
  body: Record<string, unknown> | null;
  text: string;
  headers: Record<string, string>;
}

async function timedGet(label: string, url: string, headers: Record<string, string>): Promise<Call> {
  const start = Date.now();
  const t0 = performance.now();
  try {
    const r = await fetch(url, { headers, signal: AbortSignal.timeout(30_000) });
    const text = await r.text();
    const wall = Math.round(performance.now() - t0);
    let body: Record<string, unknown> | null = null;
    try {
      body = JSON.parse(text) as Record<string, unknown>;
    } catch {
      /* not JSON: keep text */
    }
    const h: Record<string, string> = {};
    r.headers.forEach((v, k) => {
      if (k !== "set-cookie") h[k] = v;
    });
    return { label, start, end: Date.now(), status: r.status, wall_ms: wall, body, text: text.slice(0, 2000), headers: h };
  } catch (e) {
    return { label, start, end: Date.now(), status: 0, wall_ms: Math.round(performance.now() - t0), body: null, text: String((e as Error).message), headers: {} };
  }
}

const HEADER_KEYS = ["server-timing", "sb-request-id", "x-served-by", "x-deno-execution-id", "cf-ray", "x-sb-edge-region", "content-type"];

const mod: TestModule = {
  id: "K10",
  title: TITLE,
  where: "local",
  requires: ["pat"],
  destructive: true, // provisions and deletes its own project
  async run(ctx: Ctx): Promise<TestResult[]> {
    if (!ctx.orgs.team) return [{ id: "K10", title: TITLE, status: "skip", detail: "PVLAB_ORG_TEAM not set" }];
    if (!Bun.which("supabase")) return [{ id: "K10", title: TITLE, status: "skip", detail: "supabase CLI not found" }];
    const rounds = Math.max(1, Number(process.env.PVLAB_K10_ROUNDS ?? 3) || 3);
    const results: TestResult[] = [];
    const calls: Call[] = [];
    const deploys: Record<string, number> = {};
    let s: Scratch | undefined;
    const tRun = Date.now();
    try {
      s = await provision(ctx, "cold", SQL_FILES, (p) => readFileSync(p, "utf8"));
      const scr = s;
      const provisionS = Math.round((Date.now() - tRun) / 1000);
      const jwt = await passwordToken(scr, "alice@example.com");
      const userId = String(claimsOf(jwt).sub ?? "");
      const apiKey = crypto.randomUUID().replaceAll("-", "") + crypto.randomUUID().replaceAll("-", "");
      const fnBase = `${scr.url}/functions/v1`;

      const deploy = async (slug: "upstream-mock" | "fanout-api", tag: string) => {
        const t = Date.now();
        const flags = slug === "upstream-mock" ? ["--no-verify-jwt"] : [];
        const d = await $`supabase functions deploy ${slug} --remote=${scr.ref} --yes --workdir ${ROOT} --use-api ${flags}`
          .env({ ...process.env, SUPABASE_ACCESS_TOKEN: ctx.pat ?? "" })
          .quiet()
          .nothrow();
        if (d.exitCode !== 0) throw new Error(`deploy ${slug} (${tag}) failed: ${d.stderr.toString().slice(0, 400)}`);
        deploys[`${tag}_${slug === "upstream-mock" ? "mock" : "fanout"}_deploy_ms`] = Date.now() - t;
      };
      const fanout = async (label: string) => {
        const c = await timedGet(label, `${fnBase}/fanout-api?refresh=1&k10=${label}`, { apikey: scr.publishableKey, Authorization: `Bearer ${jwt}` });
        calls.push(c);
        ctx.log(`${label}: http ${c.status} in ${c.wall_ms} ms`);
        return c;
      };
      const warmMocks = async (label: string) => {
        const t = Date.now();
        const cs = await Promise.all(
          ENDPOINTS.map((e) => timedGet(`${label}-${e}`, `${fnBase}/upstream-mock/${e}?k10=${label}`, { "x-api-key": apiKey, "x-user-id": userId })),
        );
        calls.push(...cs);
        ctx.log(`${label}: ${cs.map((c) => `${c.label.split("-").pop()}=${c.status}/${c.wall_ms}ms`).join(" ")} (${Date.now() - t} ms)`);
      };

      // S: the `make bff-deploy` order on a new project, secrets last.
      await deploy("upstream-mock", "S");
      await deploy("fanout-api", "S");
      const sec = await api(ctx, "POST", `/projects/${scr.ref}/secrets`, [
        { name: "UPSTREAM_API_KEY", value: apiKey },
        { name: "UPSTREAM_BASE_URL", value: `${fnBase}/upstream-mock` },
      ]);
      if (sec.status >= 300) throw new Error(`secrets: http ${sec.status}`);
      const listed = await api(ctx, "GET", `/projects/${scr.ref}/secrets`);
      const names = ((listed.json ?? []) as { name?: string }[]).map((x) => x.name);
      if (!names.includes("UPSTREAM_API_KEY") || !names.includes("UPSTREAM_BASE_URL")) throw new Error("upstream secrets not listed after set");
      await fanout("S-first");
      await fanout("S-second");

      for (let r = 1; r <= rounds; r++) {
        await deploy("upstream-mock", `R${r}A`);
        await deploy("fanout-api", `R${r}A`);
        await fanout(`R${r}A-first`);
        await fanout(`R${r}A-second`);

        await deploy("upstream-mock", `R${r}B`);
        await deploy("fanout-api", `R${r}B`);
        await warmMocks(`R${r}B-warm1`);
        await warmMocks(`R${r}B-warm2`);
        await fanout(`R${r}B-first`);
        await fanout(`R${r}B-second`);

        await deploy("upstream-mock", `R${r}C`);
        await fanout(`R${r}C-first`);
        await fanout(`R${r}C-second`);
      }
      const tCallsEnd = Date.now();

      // Logs: Shutdown rows lag minutes, Boot and edge rows less; wait, then read both sources.
      ctx.log(`waiting ${LOG_WAIT_MS / 1000} s for log ingestion`);
      await Bun.sleep(LOG_WAIT_MS);
      const fnList = await api(ctx, "GET", `/projects/${scr.ref}/functions`);
      const fnIds: Record<string, "fanout" | "mock"> = {};
      for (const f of (fnList.json ?? []) as { id?: string; slug?: string }[]) {
        if (f.id && f.slug === "fanout-api") fnIds[f.id] = "fanout";
        if (f.id && f.slug === "upstream-mock") fnIds[f.id] = "mock";
      }
      const since = new Date(tRun - 60_000).toISOString().slice(0, 23).replace("T", " ");
      const raw: RawLogRow[] = [];
      const logErrors: string[] = [];
      for (const src of ["function_edge_logs", "function_logs"]) {
        const q = `select timestamp, source, event_message, toString(log_attributes) as attrs from logs where source = '${src}' and timestamp >= toDateTime64('${since}', 6) order by timestamp asc limit 2000`;
        let lg = await logsQuery({ ...ctx, ref: scr.ref }, q, 2);
        for (let i = 0; i < 4 && /Too Many|Throttl|Backend error/i.test(lg.error); i++) {
          await Bun.sleep(20_000);
          lg = await logsQuery({ ...ctx, ref: scr.ref }, q, 2);
        }
        if (lg.error) logErrors.push(`${src}: ${lg.error}`);
        raw.push(...(lg.rows as RawLogRow[]));
      }
      const stamp = new Date(tRun).toISOString().replace(/[:.]/g, "-");
      try {
        mkdirSync("evidence", { recursive: true });
        writeFileSync(`evidence/k10-logs-${stamp}.json`, JSON.stringify({ fnIds, calls, raw }, null, 1));
      } catch (e) {
        ctx.log(`raw log dump not written: ${(e as Error).message}`);
      }
      const rows = raw.map((x) => normalise(x, fnIds));
      // Windows: every fanout call, and each direct warm pass as one window.
      const windows: Window[] = [];
      for (const c of calls) {
        if (c.label.includes("-warm")) {
          const pass = c.label.replace(/-(profile|feed|inbox|stats)$/, "");
          const w = windows.find((x) => x.label === pass);
          if (w) {
            w.start = Math.min(w.start, c.start);
            w.end = Math.max(w.end, c.end);
          } else windows.push({ label: pass, start: c.start, end: c.end });
        } else windows.push({ label: c.label, start: c.start, end: c.end });
      }
      const byWindow = assign(rows, windows);
      const assigned = [...byWindow.values()].reduce((n, xs) => n + xs.length, 0);

      results.push({
        id: "K10.setup",
        title: "setup: project, functions, secrets, log read",
        status: "info",
        measurements: {
          provision_s: provisionS,
          rounds,
          calls_s: Math.round((tCallsEnd - tRun) / 1000),
          log_rows_edge: raw.filter((x) => x.source === "function_edge_logs").length,
          log_rows_fn: raw.filter((x) => x.source === "function_logs").length,
          log_rows_in_call_windows: assigned,
          ...deploys,
        },
        ...(logErrors.length ? { detail: logErrors.join("; ") } : {}),
      });

      for (const w of windows) {
        const sum = summarise(byWindow.get(w.label) ?? []);
        const m: Record<string, number | string> = {};
        let detail = "";
        if (w.label.includes("-warm")) {
          const cs = calls.filter((c) => c.label.startsWith(`${w.label}-`));
          for (const c of cs) m[`${c.label.split("-").pop()}`] = `${c.status}/${c.wall_ms}ms`;
          m.max_wall_ms = Math.max(...cs.map((c) => c.wall_ms));
        } else {
          const c = calls.find((x) => x.label === w.label)!;
          m.status = c.status;
          m.wall_ms = c.wall_ms;
          const b = c.body ?? {};
          if (typeof b.total_ms === "number") m.total_ms = b.total_ms;
          const ups = (b.upstreams ?? {}) as Record<string, { status?: string; ms?: number }>;
          for (const e of ENDPOINTS) if (ups[e]) m[`up_${e}`] = `${ups[e]!.status}/${ups[e]!.ms}ms`;
          // Gateway time outside fanOut's own clock (worker boot, JWT checks, network).
          if (typeof b.total_ms === "number") m.wall_minus_total_ms = c.wall_ms - (b.total_ms as number);
          const hdr = Object.fromEntries(HEADER_KEYS.filter((k) => c.headers[k]).map((k) => [k, c.headers[k]]));
          detail = `headers ${JSON.stringify(hdr)}${c.status !== 200 ? `; body ${c.text.slice(0, 1500)}` : ""}`;
        }
        for (const [k, v] of Object.entries(sum)) m[k] = v;
        const timeline = (byWindow.get(w.label) ?? [])
          .map((r) => `${r.t - w.start}ms ${r.source === "function_logs" ? "fn" : "edge"}/${r.fn || "?"} ${r.eventType || r.status}${r.execMs !== null ? ` exec=${r.execMs}` : ""}${r.bootMs !== null ? ` boot=${r.bootMs}` : ""}`)
          .join("; ");
        results.push({
          id: `K10.${w.label}`,
          title: w.label.includes("-warm") ? "direct upstream-mock calls (four in parallel)" : "fanout-api call",
          status: "info",
          measurements: m,
          detail: [detail, timeline ? `logs: ${timeline}` : "logs: none in window"].filter(Boolean).join(" | "),
        });
      }

      // Verdict counts, first calls only.
      const firsts = (arm: string) => calls.filter((c) => /^R\d+/.test(c.label) && c.label.endsWith(`${arm}-first`));
      const n502 = (cs: Call[]) => cs.filter((c) => c.status === 502).length;
      const a = firsts("A");
      const b = firsts("B");
      const cc = firsts("C");
      const sFirst = calls.find((c) => c.label === "S-first")!;
      const seconds = calls.filter((c) => c.label.endsWith("-second"));
      results.push({
        id: "K10.verdict",
        title: "first-call 502s per arm (S new project, A both cold, B mocks warmed first, C only the mock redeployed)",
        status: "info",
        measurements: {
          S_first_status: sFirst.status,
          A_first_502: `${n502(a)} of ${a.length}`,
          B_first_502: `${n502(b)} of ${b.length}`,
          C_first_502: `${n502(cc)} of ${cc.length}`,
          second_calls_502: `${n502(seconds)} of ${seconds.length}`,
          A_first_wall_ms: a.map((c) => c.wall_ms).join(","),
          B_first_wall_ms: b.map((c) => c.wall_ms).join(","),
          C_first_wall_ms: cc.map((c) => c.wall_ms).join(","),
        },
      });
    } catch (e) {
      results.push({ id: "K10", title: TITLE, status: "fail", detail: `aborted: ${(e as Error).message}` });
    } finally {
      const note = await teardown(ctx, s).catch((e) => `teardown error: ${(e as Error).message}`);
      ctx.log(`teardown: ${note}`);
      results.push({ id: "K10.teardown", title: "project removed", status: "info", detail: note });
    }
    return results;
  },
};

export default mod;
