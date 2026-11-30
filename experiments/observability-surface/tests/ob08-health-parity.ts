/**
 * OB08 - the Health detection check against the Health Check Advisors: four
 * designed loads, each placed on one side of each rule's threshold, read from
 * both surfaces.
 *
 * Rules under test (see lib/ob08-rules.ts for the exact wording):
 *   detection check  per source (`edge_logs`, `auth_logs`), last complete UTC
 *                    hour against the preceding one: >= 20 server errors,
 *                    >= 1%, >= 2x the preceding rate, >= 100 responses in both
 *                    windows or "unable to assess". Source: the docs page
 *                    https://supabase.com/docs/guides/observability/detecting
 *                    (read 2026-10-23). Read here by running the page's SQL
 *                    verbatim on the logs endpoint with an explicit hour window
 *                    (the surface the agent prompts reach through `query_logs`).
 *   advisor          `POST /v2/projects/{ref}/advisors/run`, the four
 *                    `log_*_error_rate_high` lints; OB02 measured the rule as
 *                    >= 5 failing 5xx in each of two consecutive five-minute
 *                    buckets. Polled every 30 s.
 *
 * Two Micro projects run side by side (same hours, no shared traffic):
 *   P1  H0 (partial hour): clean REST, one GET every 2 s
 *       H1 load A: 1200 clean REST GETs + 25 PT500 RPC calls spread evenly
 *          (one every 144 s, so 2-3 per bucket, never 5): about 2%
 *       H2 load B: 190 clean GETs + 10 PT500 calls, 5 in each of buckets 2 and 3
 *          (minute 10-20): 5%, more than twice A's rate, under 20 errors
 *   P2  H0: clean Auth, one `GET /auth/v1/admin/users?per_page=1` every 2 s
 *       H1 load D: about 1030 clean Auth calls + 25 admin user creates that a
 *          raising BEFORE INSERT trigger on auth.users turns into 500s, 5 in each
 *          of buckets 2-6. Question: does `auth_logs.log_attributes['status']`
 *          carry the status the check reads, and do the same requests count in
 *          `edge_logs` too
 *       H2 load C: 25 PT500 calls (5 in each of buckets 2-6) + clean GETs up to
 *          99 `edge_logs` rows in the hour (a top-up at minute 55 counts what the
 *          logs endpoint already holds and sends the rest)
 * Predictions: A detection finding / advisor silent; B detection clear (count) /
 * advisor fires; C detection unable to assess / advisor fires; D advisor (auth)
 * fires, detection on auth_logs depends on the status attribute.
 *
 * Reads: the detection SQL per project for windows H0, H1, H2 at H+3 min after
 * each boundary and once more at H3+5 min (the final read is the one scored);
 * per-window status breakdowns and the `auth_logs` attribute keys. Raw requests,
 * polls and reads go to evidence/<stamp>/ob08.json (gitignored).
 *
 * Project names start `ob08-` rather than `ob-surface-`: `make cleanup`
 * deletes every `ob-surface-` project, and a parallel module run's cleanup
 * would end this one's three-hour window.
 *
 * Not settled: other sources the docs do not name (storage, functions), the
 * Security access-failure variant of the same query, the agent prompts that
 * wrap the check (OB07), traffic shapes other than these four, other regions
 * and plans. n = 1 per load.
 *
 * DESTRUCTIVE: creates and deletes two projects; about 2.5 h wall clock.
 */
import { appendFileSync, writeFileSync } from "node:fs";
import { mgmt } from "../../../harness/src/mgmt";
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { type Lint, type ObProject, dropProject, evidencePath, iso, makeProject, runAdvisors, sleep, sql } from "../lib/ob";
import { type HourCounts, type Verdict, advisorPredicts, detectionVerdict } from "../lib/ob08-rules";

const HOUR = 3_600_000;
const MIN = 60_000;
const POLL_MS = 30_000;

/** The detection check's query, verbatim from the docs page (2026-10-23). */
export const DETECTION_SQL = `select source,
  count() as events,
  countIf(status between 100 and 599) as responses,
  countIf(status between 500 and 599) as server_errors,
  countIf(status in (401, 403)) as access_failures,
  countIf(status is null or status < 100 or status > 599) as unknown_status
from (
  select source,
    toInt32OrNull(if(source = 'edge_logs',
      log_attributes['response.status_code'], log_attributes['status'])) as status
  from logs
  where source in ('edge_logs', 'auth_logs')
)
group by source
order by source
limit 2;`;

const BREAKDOWN_SQL = `select source,
  if(source = 'edge_logs', log_attributes['response.status_code'], log_attributes['status']) as st,
  count() as n
from logs where source in ('edge_logs', 'auth_logs')
group by source, st order by source, n desc limit 40`;

const AUTH_KEYS_SQL = `select arrayJoin(mapKeys(log_attributes)) as k, count() as n
from logs where source = 'auth_logs' group by k order by n desc limit 60`;

type Kind = "clean_rest" | "fail_rest" | "clean_auth" | "fail_auth";
interface Ev {
  at: number;
  kind: Kind;
  load: string;
}
interface Sent {
  t: number;
  kind: Kind;
  load: string;
  status: number;
}
interface Poll {
  t: number;
  status: number;
  lints: { name: string; observed_at?: string; detail?: string }[];
}
interface Read {
  t: number;
  window: string;
  q: string;
  status: number;
  rows: unknown[];
  error: string;
}
interface ProjState {
  label: "P1" | "P2";
  proj?: ObProject;
  setupError?: string;
  sent: Sent[];
  polls: Poll[];
  reads: Read[];
  topUp?: { t: number; counted: number; added: number };
}

async function setup(ctx: Ctx): Promise<void> {
  const r = await sql(
    ctx,
    `create table public.ob_probe(id int primary key); insert into public.ob_probe values (1);
     grant select on table public.ob_probe to anon;
     alter table public.ob_probe enable row level security;
     create policy ob_anon_read on public.ob_probe for select to anon using (true);
     create function public.ob_boom() returns void language plpgsql as $$ begin raise sqlstate 'PT500' using message = 'ob induced'; end $$;
     grant execute on function public.ob_boom() to anon;
     create function public.ob_block() returns trigger language plpgsql as $$ begin raise exception 'ob induced'; end $$;
     create trigger ob_t before insert on auth.users for each row execute function public.ob_block();`,
  );
  if (r.status >= 300) throw new Error(`setup: ${r.error}`);
}

async function send(ctx: Ctx, kind: Kind, n: number): Promise<number> {
  const base = `https://${ctx.apiHost}`;
  const anon = { apikey: ctx.anonKey!, authorization: `Bearer ${ctx.anonKey}`, "content-type": "application/json" };
  const svc = { apikey: ctx.serviceKey!, authorization: `Bearer ${ctx.serviceKey}`, "content-type": "application/json" };
  try {
    let res: Response;
    if (kind === "clean_rest") res = await fetch(`${base}/rest/v1/ob_probe?limit=1`, { headers: anon });
    else if (kind === "fail_rest") res = await fetch(`${base}/rest/v1/rpc/ob_boom`, { method: "POST", headers: anon, body: "{}" });
    else if (kind === "clean_auth") res = await fetch(`${base}/auth/v1/admin/users?per_page=1`, { headers: svc });
    else res = await fetch(`${base}/auth/v1/admin/users`, { method: "POST", headers: svc, body: JSON.stringify({ email: `ob6-${n}-${Date.now()}@example.com`, password: "Passw0rd!xx", email_confirm: true }) });
    await res.arrayBuffer();
    return res.status;
  } catch {
    return 0;
  }
}

/** Logs endpoint with an explicit [start, end) window (the shared helper only does "last N hours"). */
async function logsWindow(ctx: Ctx, q: string, startMs: number, endMs: number): Promise<{ status: number; rows: unknown[]; error: string }> {
  const qs = `sql=${encodeURIComponent(q)}&iso_timestamp_start=${encodeURIComponent(iso(startMs))}&iso_timestamp_end=${encodeURIComponent(iso(endMs))}`;
  let r = await mgmt(ctx, "GET", `/projects/${ctx.ref}/analytics/endpoints/logs?${qs}`, undefined, 60_000);
  for (let i = 0; i < 4 && (r.status === 429 || r.throttled); i++) {
    await sleep(15_000);
    r = await mgmt(ctx, "GET", `/projects/${ctx.ref}/analytics/endpoints/logs?${qs}`, undefined, 60_000);
  }
  const j = (r.json ?? {}) as { result?: unknown[]; error?: unknown };
  return { status: r.status, rows: Array.isArray(j.result) ? j.result : [], error: j.error ? JSON.stringify(j.error).slice(0, 300) : r.status >= 300 ? r.text.slice(0, 300) : "" };
}

/** Evenly spaced events: n of `kind` across [from, to). */
function spread(n: number, from: number, to: number, kind: Kind, load: string, offsetFrac = 0.5): Ev[] {
  const gap = (to - from) / n;
  return [...Array(n)].map((_, k) => ({ at: Math.round(from + (k + offsetFrac) * gap), kind, load }));
}
/** `per` events in each listed five-minute bucket of the hour starting at h, 60 s apart from second 20. */
function inBuckets(h: number, buckets: number[], per: number, kind: Kind, load: string): Ev[] {
  return buckets.flatMap((b) => [...Array(per)].map((_, k) => ({ at: h + b * 5 * MIN + 20_000 + k * MIN, kind, load })));
}

function schedule(label: "P1" | "P2", ready: number, H1: number): Ev[] {
  const H2 = H1 + HOUR;
  const H3 = H2 + HOUR;
  const evs: Ev[] = [];
  if (label === "P1") {
    for (let t = ready; t < H1 - 10_000; t += 2000) evs.push({ at: t, kind: "clean_rest", load: "H0" });
    evs.push(...spread(1200, H1, H2, "clean_rest", "A"), ...spread(25, H1, H2, "fail_rest", "A"));
    evs.push(...spread(190, H2, H3, "clean_rest", "B"), ...inBuckets(H2, [2, 3], 5, "fail_rest", "B"));
  } else {
    for (let t = ready; t < H1 - 10_000; t += 2000) evs.push({ at: t, kind: "clean_auth", load: "H0" });
    evs.push(...spread(1030, H1, H2, "clean_auth", "D"), ...inBuckets(H1, [2, 3, 4, 5, 6], 5, "fail_auth", "D"));
    // C: 70 clean by minute 50, the top-up loop adds the rest up to 99 rows
    evs.push(...spread(70, H2, H2 + 50 * MIN, "clean_rest", "C"), ...inBuckets(H2, [2, 3, 4, 5, 6], 5, "fail_rest", "C"));
  }
  return evs.sort((a, b) => a.at - b.at);
}

const log = (s: string) => console.error(`[OB08 ${new Date().toISOString()}] ${s}`);

async function drive(st: ProjState, evs: Ev[]): Promise<void> {
  const ctx = st.proj!.ctx;
  let n = 0;
  for (const e of evs) {
    const wait = e.at - Date.now();
    if (wait > 0) await sleep(wait);
    const t = Date.now();
    const i = ++n;
    void send(ctx, e.kind, i).then((status) => st.sent.push({ t, kind: e.kind, load: e.load, status }));
  }
}

async function pollAdvisors(st: ProjState, until: number): Promise<void> {
  const ctx = st.proj!.ctx;
  while (Date.now() < until) {
    const t = Date.now();
    let r = await runAdvisors(ctx).catch(() => ({ status: 0, lints: [] as Lint[], raw: "", retryAfter: "" }));
    for (let k = 0; k < 3 && r.status === 429; k++) {
      await sleep(Math.max(15_000, Number(r.retryAfter || 0) * 1000));
      r = await runAdvisors(ctx).catch(() => ({ status: 0, lints: [] as Lint[], raw: "", retryAfter: "" }));
    }
    st.polls.push({ t, status: r.status, lints: r.lints.map((l) => ({ name: l.name, observed_at: l.observed_at, detail: (l.detail ?? "").replace(/\s+/g, " ").slice(0, 240) })) });
    if (r.lints.length) log(`${st.label} advisor: ${r.lints.map((l) => l.name).join(",")}`);
    await sleep(Math.max(0, t + POLL_MS - Date.now()));
  }
}

async function readWindows(st: ProjState, hours: { name: string; start: number }[], tag: string): Promise<void> {
  const ctx = st.proj!.ctx;
  for (const w of hours) {
    for (const [qn, q] of [["detect", DETECTION_SQL], ["breakdown", BREAKDOWN_SQL], ["authkeys", AUTH_KEYS_SQL]] as const) {
      const r = await logsWindow(ctx, q, w.start, w.start + HOUR);
      st.reads.push({ t: Date.now(), window: `${tag}:${w.name}`, q: qn, ...r });
      await sleep(1500);
    }
  }
  log(`${st.label} read ${tag}: ${hours.map((h) => h.name).join(",")}`);
}

/** C: at minute 55 of H2, count P2's edge_logs rows so far and send clean GETs up to 99. */
async function topUpC(st: ProjState, H2: number): Promise<void> {
  const at = H2 + 55 * MIN;
  await sleep(Math.max(0, at - Date.now()));
  const r = await logsWindow(st.proj!.ctx, `select count() as n from logs where source = 'edge_logs'`, H2, Date.now());
  const counted = Number((r.rows[0] as { n?: number } | undefined)?.n ?? -1);
  const sentC = st.sent.filter((s) => s.load === "C").length;
  // rows not yet ingested: anything sent but not counted is already on its way
  const base = Math.max(counted, sentC);
  const added = counted < 0 ? 0 : Math.max(0, 99 - base);
  st.topUp = { t: Date.now(), counted, added };
  log(`P2 C top-up: counted ${counted}, sent ${sentC}, adding ${added}`);
  for (let i = 0; i < added; i++) {
    const t = Date.now();
    void send(st.proj!.ctx, "clean_rest", 900 + i).then((status) => st.sent.push({ t, kind: "clean_rest", load: "C", status }));
    await sleep(2000);
  }
}

function counts(st: ProjState, windowName: string, source: string): HourCounts | undefined {
  const rd = [...st.reads].reverse().find((r) => r.window === windowName && r.q === "detect");
  const row = (rd?.rows as Record<string, unknown>[] | undefined)?.find((x) => x.source === source);
  if (!row) return undefined;
  return {
    events: Number(row.events),
    responses: Number(row.responses),
    server_errors: Number(row.server_errors),
    access_failures: Number(row.access_failures),
    unknown_status: Number(row.unknown_status),
  };
}

const fmt = (c: HourCounts | undefined) => (c ? `${c.server_errors}/${c.responses} (events ${c.events}, unknown ${c.unknown_status})` : "no row");
const vstr = (v: Verdict) => `${v.outcome}: ${v.reason}`;

function advisorSummary(st: ProjState, lint: string, from: number, to: number): { fired: string; first: string; last: string; detail: string } {
  const hits = st.polls.filter((p) => p.t >= from && p.t < to && p.lints.some((l) => l.name === lint));
  const d = hits[0]?.lints.find((l) => l.name === lint)?.detail ?? "-";
  return { fired: hits.length ? "yes" : "no", first: hits[0] ? iso(hits[0].t) : "-", last: hits.length ? iso(hits[hits.length - 1]!.t) : "-", detail: d.slice(0, 200) };
}

function otherLints(st: ProjState, from: number, to: number): string {
  return [...new Set(st.polls.filter((p) => p.t >= from && p.t < to).flatMap((p) => p.lints.map((l) => l.name)))].join(",") || "none";
}

const mod: TestModule = {
  id: "OB08",
  title: "Health detection check vs Health Check Advisors: four loads on either side of each rule",
  where: "local",
  requires: ["pat"],
  destructive: true,
  async run(ctx: Ctx): Promise<TestResult[]> {
    if (!ctx.orgs.pro) return [{ id: "OB08", title: this.title, status: "skip", detail: "PVLAB_ORG_PRO not set" }];
    const states: ProjState[] = [
      { label: "P1", sent: [], polls: [], reads: [] },
      { label: "P2", sent: [], polls: [], reads: [] },
    ];
    const refsFile = process.env.OB08_REFS_FILE;
    const evFile = evidencePath("ob08.json");
    const dump = () => writeFileSync(evFile, JSON.stringify(states.map((s) => ({ label: s.label, setupError: s.setupError, name: s.proj?.name, topUp: s.topUp, sent: s.sent.map((x) => ({ ...x, t: iso(x.t) })), polls: s.polls.map((p) => ({ ...p, t: iso(p.t) })), reads: s.reads.map((r) => ({ ...r, t: iso(r.t) })) })), null, 1));
    let H1 = 0;
    try {
      await Promise.all(
        states.map(async (s, i) => {
          await sleep(i * 5000);
          s.proj = await makeProject(ctx, `${s.label.toLowerCase()}`, "ob08-");
          if (refsFile) appendFileSync(refsFile, `${s.proj.ref} ${s.proj.name} created ${new Date().toISOString()}\n`);
          await setup(s.proj.ctx);
          log(`${s.label} ready (${Math.round(s.proj.healthyMs / 1000)} s to healthy)`);
        }),
      );
      const ready = Date.now();
      // H0 keeps at least 4 minutes of baseline traffic (>= 100 responses at one per 2 s)
      H1 = Math.ceil((ready + 4 * MIN) / HOUR) * HOUR;
      const H0 = H1 - HOUR;
      const H2 = H1 + HOUR;
      const H3 = H2 + HOUR;
      log(`H1=${iso(H1)} H2=${iso(H2)} end~${iso(H3 + 6 * MIN)}`);
      const hours = [
        { name: "H0", start: H0 },
        { name: "H1", start: H1 },
        { name: "H2", start: H2 },
      ];
      const reader = async () => {
        for (const [at, upto] of [
          [H1 + 3 * MIN, 1],
          [H2 + 3 * MIN, 2],
          [H3 + 3 * MIN, 3],
          [H3 + 6 * MIN, 3],
        ] as const) {
          await sleep(Math.max(0, at - Date.now()));
          for (const s of states) await readWindows(s, hours.slice(0, upto), at === H3 + 6 * MIN ? "final" : `at${upto}`);
          dump();
        }
      };
      await Promise.all([
        ...states.map((s) => drive(s, schedule(s.label, ready, H1))),
        ...states.map((s) => pollAdvisors(s, H3 + 6 * MIN)),
        topUpC(states[1]!, H2),
        reader(),
      ]);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      for (const s of states) s.setupError ??= msg;
      log(`error: ${msg}`);
    } finally {
      dump();
      for (const s of states) if (s.proj) log(`${s.label} delete: HTTP ${await dropProject(ctx, s.proj.ref)}`);
    }
    if (!H1) return [{ id: "OB08", title: this.title, status: "fail", detail: states[0]!.setupError ?? "setup failed" }];

    const H2 = H1 + HOUR;
    const H3 = H2 + HOUR;
    const [p1, p2] = states as [ProjState, ProjState];
    const sentOf = (s: ProjState, load: string) => s.sent.filter((x) => x.load === load);
    const statusCounts = (xs: Sent[]) => JSON.stringify(xs.reduce<Record<string, number>>((a, x) => ((a[`${x.kind}:${x.status}`] = (a[`${x.kind}:${x.status}`] ?? 0) + 1), a), {}));
    const failTimes = (xs: Sent[]) => xs.filter((x) => x.kind.startsWith("fail")).map((x) => x.t);

    const row = (id: string, s: ProjState, load: string, cur: string, prev: string, lint: string, from: number, to: number): TestResult => {
      const xs = sentOf(s, load);
      const ve = detectionVerdict(counts(s, `final:${cur}`, "edge_logs"), counts(s, `final:${prev}`, "edge_logs"));
      const va = detectionVerdict(counts(s, `final:${cur}`, "auth_logs"), counts(s, `final:${prev}`, "auth_logs"));
      const adv = advisorSummary(s, lint, from, to + 10 * MIN);
      const pred = advisorPredicts(failTimes(xs));
      return {
        id: `OB08 ${id}`,
        title: `OB08 load ${id} (${s.label} ${cur})`,
        status: "info",
        detail: `detect edge_logs ${ve.outcome}, auth_logs ${va.outcome}; advisor ${lint} fired=${adv.fired}`,
        measurements: {
          window: `${iso(from)}..${iso(to)}`,
          sent: xs.length,
          sent_status: statusCounts(xs),
          detect_edge_cur: fmt(counts(s, `final:${cur}`, "edge_logs")),
          detect_edge_prev: fmt(counts(s, `final:${prev}`, "edge_logs")),
          detect_edge: vstr(ve),
          detect_auth_cur: fmt(counts(s, `final:${cur}`, "auth_logs")),
          detect_auth_prev: fmt(counts(s, `final:${prev}`, "auth_logs")),
          detect_auth: vstr(va),
          advisor_lint: lint,
          advisor_fired: adv.fired,
          advisor_first_seen: adv.first,
          advisor_last_seen: adv.last,
          advisor_detail: adv.detail,
          advisor_rule_predicted_at: pred > 0 ? iso(pred) : "never",
          other_lints_in_window: otherLints(s, from, to + 10 * MIN),
          top_up: id === "C" ? JSON.stringify(s.topUp ?? {}) : "-",
        },
      };
    };
    return [
      row("A", p1, "A", "H1", "H0", "log_data_api_error_rate_high", H1, H2),
      row("B", p1, "B", "H2", "H1", "log_data_api_error_rate_high", H2, H3),
      row("C", p2, "C", "H2", "H1", "log_data_api_error_rate_high", H2, H3),
      row("D", p2, "D", "H1", "H0", "log_auth_error_rate_high", H1, H2),
    ];
  },
};
export default mod;
