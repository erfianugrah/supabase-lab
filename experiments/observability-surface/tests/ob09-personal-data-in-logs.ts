/**
 * OB09 - what personal data the platform writes into its logs, on a project
 * under default settings. Every answer comes from a marker the module plants
 * and then looks for through the logs endpoint, with a positive control, so
 * "absent" means "searched for, and the control was found".
 *
 *   Q1  `edge_logs` `request.cf` and request headers for a REST request: the
 *       full key list under `request.cf.`, a checklist of geolocation and
 *       identity fields (latitude, longitude, city, postalCode, region,
 *       country, asn, ...) as present/absent, and the header keys. Two
 *       vantages: this machine, and an Edge Function fetching the project's
 *       REST URL (the Mac here may reach `*.supabase.co` through a Cloudflare
 *       WARP split tunnel, which changes what the address and `cf` describe;
 *       the module records whether `cf-connecting-ip` equals the machine's
 *       own direct address, never the address).
 *   Q2  a unique-constraint violation through PostgREST (the unique column
 *       holds `marker-<tag>-u<arm>@example.com`, inserted twice): is the key
 *       value in `postgres_logs` (the `DETAIL: Key (email)=(...)` text is the
 *       row's `parsed.detail`; the statement text is `parsed.query`), and in
 *       `edge_logs`. Arms: a = RLS-enabled table, anon key; b = RLS-disabled
 *       table, anon key; c = RLS-enabled table, service_role key (bypasses
 *       RLS). The arms exist because Postgres omits the key value from the
 *       error DETAIL when row-level security applies to the user.
 *       Control cs: the same duplicate through the Management API SQL route
 *       as `postgres` (literal statement; DETAIL populated).
 *   Q3  a REST read with the marker in a filter: does `edge_logs` keep the
 *       full query string. Variants: simple, multi-parameter with a
 *       percent-encoded `@`, and ~2 KB and ~8 KB `in.(...)` lists with the
 *       marker at the tail.
 *   X   not asked, same sweep: the address the platform saw and the
 *       machine's own address searched in every source; an authenticated
 *       user's email and JWT claims (admin-created user, password sign-in, a
 *       REST read with its token).
 *
 * Positive controls: the Q3 read in `edge_logs`, a nonce-carrying DDL
 * statement in `postgres_logs` (default log_statement=ddl), and the cs
 * duplicate's DETAIL in `postgres_logs`. The search loop continues
 * OB09_TAIL_S (default 180 s) after the last control and expected row is
 * first seen, cap OB09_CAP_S (default 600 s) after the last send.
 *
 * Raw captures go to `evidence/<stamp>/` after `sanitizeRow`: geolocation,
 * address and header values are recorded as lengths, never as values.
 *
 * Not settled: other regions, a second client network that is not behind a
 * Cloudflare relay, log drains, the Dashboard Logs Explorer's own schema,
 * non-default `log_*` settings (measured elsewhere, see RUNLOG).
 *
 * DESTRUCTIVE: creates and deletes one project; ~6 to 10 minutes.
 */
import { writeFileSync } from "node:fs";
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { deployViaApi } from "../../edge-function-limits/lib/ef";
import { blob, cfFacts, cfUnion, ipHit, sanitizeRow, searchFacts, type LRow } from "../lib/ob09";
import { dropProject, evidencePath, logs, makeProject, sleep, sql } from "../lib/ob";

const POLL_MS = 10_000;
const TAIL_MS = Number(process.env.OB09_TAIL_S ?? 180) * 1000;
const CAP_MS = Number(process.env.OB09_CAP_S ?? 600) * 1000;

const FN = `Deno.serve(async (req) => {
  const b = await req.json();
  const h = { apikey: b.key, authorization: "Bearer " + b.key };
  const r = await fetch(b.url, { headers: h });
  await r.arrayBuffer();
  const x = await fetch(b.hdrUrl, { headers: h });
  return new Response(JSON.stringify({ status: r.status, hdrStatus: x.status, hdr: await x.json().catch(() => ({})) }), { headers: { "content-type": "application/json" } });
});`;

const fill = (n: number) => Array.from({ length: n }, (_, i) => `f${String(i).padStart(5, "0")}`).join(",");
const sec = (ms: number | undefined) => (ms === undefined ? "never" : String(Math.round(ms / 100) / 10));

async function req(url: string, init: RequestInit = {}): Promise<{ status: number; text: string }> {
  try {
    const r = await fetch(url, { ...init, signal: AbortSignal.timeout(60_000) });
    return { status: r.status, text: await r.text() };
  } catch (e) {
    return { status: 0, text: String(e) };
  }
}

async function logsPatient(pc: Ctx, q: string, hours = 2) {
  let r = await logs(pc, q, hours);
  for (let i = 0; i < 8 && (r.status === 429 || /Too Many|Throttler/i.test(r.error)); i++) {
    await sleep(20_000);
    r = await logs(pc, q, hours);
  }
  return r;
}

/** Server-side predicate: `m` in the message or in any attribute value. */
const has = (m: string) => `(position(event_message, '${m}') > 0 or arrayExists(v -> position(v, '${m}') > 0, mapValues(log_attributes)))`;

const mod: TestModule = {
  id: "OB09",
  title: "Personal data in platform logs: edge cf fields, constraint-violation DETAIL, query strings",
  where: "local",
  requires: ["pat"],
  destructive: true,
  async run(ctx: Ctx): Promise<TestResult[]> {
    if (!ctx.orgs.pro) return [{ id: "OB09", title: this.title, status: "skip", detail: "PVLAB_ORG_PRO not set" }];
    const out: TestResult[] = [];
    type MV = string | number | boolean | undefined;
    // Measurements are string | number: booleans become 1 / 0.
    const push = (r: Omit<TestResult, "measurements"> & { measurements?: Record<string, MV> }) =>
      out.push({
        ...r,
        measurements: r.measurements
          ? Object.fromEntries(Object.entries(r.measurements).map(([k, v]) => [k, typeof v === "boolean" ? (v ? 1 : 0) : (v ?? "")]))
          : undefined,
      });
    let ref = "";
    let stopPoll = false;
    try {
      const proj = await makeProject(ctx, "ob09");
      ref = proj.ref;
      const pc = proj.ctx;
      const run = Date.now().toString(36).slice(-6);
      const tag = `ob09${run}`;
      const [ta, tb, tc] = [`${tag}_a`, `${tag}_b`, `${tag}_c`];
      const em = (x: string) => `marker-${tag}-${x}@example.com`;
      const mk = (x: string) => `marker-${tag}-${x}`;
      const base = `https://${pc.apiHost}`;
      const anon = pc.anonKey!;
      const svc = pc.serviceKey!;
      const hdr = (key: string, extra: Record<string, string> = {}) => ({ apikey: key, authorization: `Bearer ${key}`, ...extra });
      const sent: Record<string, number> = {};
      const http: Record<string, unknown> = {};

      // ---- settings read-back (context for "default settings")
      const st = await sql(pc, "select name, setting from pg_settings where name in ('log_statement','log_min_duration_statement','log_min_error_statement','log_error_verbosity','log_parameter_max_length_on_error','log_connections','server_version') order by 1");
      const settings = ((st.rows ?? []) as Array<{ name: string; setting: string }>).map((r) => `${r.name}=${r.setting}`).join(" ");

      // ---- schema
      const tbl = (t: string) => `create table public.${t} (id bigserial primary key, email text not null, constraint ${t}_email_key unique (email));`;
      const ddl = await sql(
        pc,
        `${tbl(ta)} ${tbl(tb)} ${tbl(tc)}
         grant select, insert, update, delete on table public.${ta}, public.${tb}, public.${tc} to anon, authenticated, service_role;
         grant usage on all sequences in schema public to anon, authenticated, service_role;
         alter table public.${ta} enable row level security; alter table public.${tc} enable row level security;
         create policy ${tag}_p on public.${ta} for all to anon, authenticated using (true) with check (true);
         create function public.${tag}_hdrs() returns json language sql stable as $$ select current_setting('request.headers', true)::json $$;
         grant execute on function public.${tag}_hdrs() to anon;
         notify pgrst, 'reload schema';`,
      );
      if (ddl.status >= 300) throw new Error(`ddl: ${ddl.error}`);
      for (let i = 0; i < 20; i++) {
        const a = await req(`${base}/rest/v1/${ta}?select=id&limit=1`, { headers: hdr(anon) });
        const b = await req(`${base}/rest/v1/rpc/${tag}_hdrs`, { headers: hdr(anon) });
        if (a.status === 200 && b.status === 200) break;
        await sleep(3000);
      }

      let fnSent = false;
      let userReadOk = false;
      const watch: Record<string, (rows: LRow[]) => boolean> = {
        "edge:rd": (r) => r.some((x) => x.source === "edge_logs" && blob(x).includes(mk("rd"))),
        "edge:rm": (r) => r.some((x) => x.source === "edge_logs" && blob(x).includes(mk("rm"))),
        "edge:rl2": (r) => r.some((x) => x.source === "edge_logs" && blob(x).includes(mk("rl2"))),
        "edge:rl8": (r) => r.some((x) => x.source === "edge_logs" && blob(x).includes(mk("rl8"))),
        "edge:ua": (r) => r.filter((x) => x.source === "edge_logs" && x.log_attributes["request.method"] === "POST" && x.log_attributes["request.path"] === `/rest/v1/${ta}`).length >= 2,
        "edge:ub": (r) => r.filter((x) => x.source === "edge_logs" && x.log_attributes["request.method"] === "POST" && x.log_attributes["request.path"] === `/rest/v1/${tb}`).length >= 2,
        "edge:uc": (r) => r.filter((x) => x.source === "edge_logs" && x.log_attributes["request.method"] === "POST" && x.log_attributes["request.path"] === `/rest/v1/${tc}`).length >= 2,
        "pg:ua": (r) => pgDup(r, ta, "authenticator") !== undefined,
        "pg:ub": (r) => pgDup(r, tb, "authenticator") !== undefined,
        "pg:uc": (r) => pgDup(r, tc, "authenticator") !== undefined,
        "pg:cs": (r) => r.some((x) => x.source === "postgres_logs" && String(x.log_attributes["parsed.detail"] ?? "").includes(em("cs"))),
        "edge:fn": (r) => r.some((x) => x.source === "edge_logs" && blob(x).includes(mk("fn"))),
        "edge:auf": (r) => r.some((x) => x.source === "edge_logs" && blob(x).includes(mk("auf"))),
        "pg:ddl": (r) => r.some((x) => x.source === "postgres_logs" && blob(x).includes(`ddlctl-${tag}`)),
      };
      // ---- poller: starts before the first marker is sent, so lag = first returned - sent
      // (resolution: POLL_MS plus the query's own time). Everything carrying the run tag, any source.
      const controls = ["edge:rd", "pg:cs", "pg:ddl"];
      const firstSeen = new Map<string, number>();
      const polls: Array<{ t: number; status: number; error: string; rows: number; seen: number }> = [];
      let rows: LRow[] = [];
      let sendDoneAt = 0;
      let tailStart = 0;
      const expected = () => Object.keys(watch).filter((k) => (k !== "edge:fn" || fnSent) && (k !== "edge:auf" || userReadOk));
      const poller = (async () => {
        while (!stopPoll) {
          const t = Date.now();
          const q = await logsPatient(pc, `select source, id, timestamp, event_message, log_attributes from logs where ${has(tag)} order by timestamp asc limit 1000`);
          if (q.status === 200 && !q.error) {
            rows = q.rows as unknown as LRow[];
            for (const [k, f] of Object.entries(watch)) if (!firstSeen.has(k) && f(rows)) firstSeen.set(k, Date.now());
          }
          polls.push({ t, status: q.status, error: q.error, rows: q.rows.length, seen: firstSeen.size });
          if (sendDoneAt) {
            if (!tailStart && expected().every((k) => firstSeen.has(k))) tailStart = Date.now();
            if ((tailStart && Date.now() - tailStart >= TAIL_MS) || Date.now() - sendDoneAt >= CAP_MS) break;
          }
          await sleep(POLL_MS);
        }
      })();

      // ---- control: a DDL statement carrying a marker (default log_statement=ddl)
      sent.ddl = Date.now();
      await sql(pc, `comment on table public.${ta} is 'ddlctl-${tag}'`);

      // ---- own address as seen directly (Cloudflare trace, not through the project)
      const tr = await req("https://www.cloudflare.com/cdn-cgi/trace");
      const direct = /^ip=(.+)$/m.exec(tr.text)?.[1]?.trim() ?? "";
      const warp = /^warp=(.+)$/m.exec(tr.text)?.[1]?.trim() ?? "";

      // ---- Q1/Q3 reads from this machine
      const reads: Array<{ id: string; q: string; marker: string }> = [];
      reads.push({ id: "rd", q: `?email=eq.${em("rd")}&select=id`, marker: mk("rd") });
      reads.push({ id: "rm", q: `?select=id%2Cemail&email=eq.${encodeURIComponent(em("rm"))}&order=id.desc&limit=5`, marker: mk("rm") });
      reads.push({ id: "rl2", q: `?email=in.(${fill(280)},${em("rl2")})&select=id`, marker: mk("rl2") });
      reads.push({ id: "rl8", q: `?email=in.(${fill(1100)},${em("rl8")})&select=id`, marker: mk("rl8") });
      for (const r of reads) {
        sent[r.id] = Date.now();
        const x = await req(`${base}/rest/v1/${ta}${r.q}`, { headers: hdr(anon) });
        http[r.id] = x.status;
      }

      // ---- the address the project saw from this machine (RPC echo of request headers)
      const hd = await req(`${base}/rest/v1/rpc/${tag}_hdrs`, { headers: hdr(anon) });
      let macHdr: Record<string, string> = {};
      try {
        macHdr = JSON.parse(hd.text) as Record<string, string>;
      } catch {
        /* keep empty */
      }

      // ---- second vantage: an Edge Function fetching the REST URL and the header echo
      let fnHdr: Record<string, string> = {};
      const fslug = `${tag}fn`;
      const dep = await deployViaApi(pc, fslug, [{ name: "index.ts", content: FN }], { entrypoint_path: "index.ts", name: fslug, verify_jwt: false });
      http.fnDeploy = dep.status;
      if (dep.status < 300) {
        for (let i = 0; i < 20 && !fnSent; i++) {
          const t = Date.now();
          const x = await req(`${base}/functions/v1/${fslug}`, {
            method: "POST",
            headers: hdr(anon, { "content-type": "application/json" }),
            body: JSON.stringify({ url: `${base}/rest/v1/${ta}?email=eq.${em("fn")}&select=id`, hdrUrl: `${base}/rest/v1/rpc/${tag}_hdrs`, key: anon }),
          });
          http.fnInvoke = x.status;
          if (x.status === 200) {
            fnSent = true;
            sent.fn = t;
            try {
              fnHdr = (JSON.parse(x.text) as { hdr?: Record<string, string> }).hdr ?? {};
            } catch {
              /* keep empty */
            }
          } else await sleep(3000);
        }
      }

      // ---- Q2 arms: duplicate insert through PostgREST, then the SQL-route control
      const arms: Array<{ id: string; tbl: string; key: string; role: string }> = [
        { id: "a", tbl: ta, key: anon, role: "anon, RLS on" },
        { id: "b", tbl: tb, key: anon, role: "anon, RLS off" },
        { id: "c", tbl: tc, key: svc, role: "service_role, RLS on" },
      ];
      for (const a of arms) {
        const codes: number[] = [];
        let details = "n/a";
        for (let i = 0; i < 2; i++) {
          const x = await req(`${base}/rest/v1/${a.tbl}`, { method: "POST", headers: hdr(a.key, { "content-type": "application/json" }), body: JSON.stringify({ email: em(`u${a.id}`) }) });
          codes.push(x.status);
          if (x.status === 409) {
            try {
              const d = (JSON.parse(x.text) as { details?: string | null }).details;
              details = d === null || d === undefined ? "null" : d.includes(em(`u${a.id}`)) ? "key value present" : "present, no key value";
            } catch {
              details = "unparsed";
            }
          }
        }
        sent[`u${a.id}`] = Date.now();
        http[`u${a.id}`] = codes.join(",");
        http[`u${a.id}_details`] = details;
      }
      sent.cs = Date.now();
      const cs = await sql(pc, `insert into public.${ta}(email) values ('${em("cs")}'); insert into public.${ta}(email) values ('${em("cs")}')`);
      http.cs = cs.status;

      // ---- X: authenticated user (email in auth_logs expected, cited S18; JWT claims in the edge row?)
      const pw = `${crypto.randomUUID()}Aa1!`;
      let claimNames = "n/a";
      let claimSub = "";
      let claimSession = "";
      const mkUser = await req(`${base}/auth/v1/admin/users`, { method: "POST", headers: hdr(svc, { "content-type": "application/json" }), body: JSON.stringify({ email: em("au"), password: pw, email_confirm: true }) });
      http.userCreate = mkUser.status;
      sent.au = Date.now();
      const tok = await req(`${base}/auth/v1/token?grant_type=password`, { method: "POST", headers: hdr(anon, { "content-type": "application/json" }), body: JSON.stringify({ email: em("au"), password: pw }) });
      http.userSignIn = tok.status;
      try {
        const at = (JSON.parse(tok.text) as { access_token?: string }).access_token ?? "";
        const payload = JSON.parse(Buffer.from(at.split(".")[1] ?? "", "base64url").toString()) as Record<string, unknown>;
        claimNames = Object.keys(payload).sort().join(",");
        claimSub = String(payload.sub ?? "");
        claimSession = String(payload.session_id ?? "");
        sent.auf = Date.now();
        const rr = await req(`${base}/rest/v1/${ta}?email=eq.${em("auf")}&select=id`, { headers: { apikey: anon, authorization: `Bearer ${at}` } });
        http.userRead = rr.status;
        userReadOk = rr.status === 200;
      } catch {
        http.userRead = "no token";
      }
      const sendDone = Date.now();

      const sentFor: Record<string, number | undefined> = {
        "edge:rd": sent.rd, "edge:rm": sent.rm, "edge:rl2": sent.rl2, "edge:rl8": sent.rl8, "edge:fn": sent.fn, "edge:auf": sent.auf,
        "edge:ua": sent.ua, "edge:ub": sent.ub, "edge:uc": sent.uc, "pg:ua": sent.ua, "pg:ub": sent.ub, "pg:uc": sent.uc, "pg:cs": sent.cs, "pg:ddl": sent.ddl,
      };
      sendDoneAt = sendDone;
      await poller;
      const controlsOk = controls.every((c) => firstSeen.has(c));
      const lag = (k: string) => (firstSeen.has(k) ? firstSeen.get(k)! - (sentFor[k] ?? sendDone) : undefined);
      const lastControl = Math.max(...controls.map((c) => firstSeen.get(c) ?? 0));
      const searchedAfter = Date.now() - lastControl;

      // ---- cross-check each marker server-side, by source
      const markers: Record<string, string> = { rd: mk("rd"), rm: mk("rm"), rl2: mk("rl2"), rl8: mk("rl8"), fn: mk("fn"), ua: em("ua"), ub: em("ub"), uc: em("uc"), cs: em("cs"), au: em("au"), auf: mk("auf"), ddl: `ddlctl-${tag}` };
      const bySource: Record<string, string> = {};
      for (const [k, m] of Object.entries(markers)) {
        const r = await logsPatient(pc, `select source, count() as n from logs where ${has(m)} group by source order by source`);
        bySource[k] = r.error ? `error ${r.error.slice(0, 60)}` : (r.rows as Array<{ source: string; n: number }>).map((x) => `${x.source}:${x.n}`).join(" ") || "none";
      }

      // ---- address markers: whole-address matches per source (values never recorded)
      const seenMac = String(macHdr["cf-connecting-ip"] ?? "");
      const seenFn = String(fnHdr["cf-connecting-ip"] ?? "");
      const addr = async (ip: string) => {
        if (!ip) return "n/a";
        const r = await logsPatient(pc, `select source, id, timestamp, event_message, log_attributes from logs where ${has(ip)} limit 1000`);
        if (r.error) return `error ${r.error.slice(0, 60)}`;
        const c: Record<string, number> = {};
        for (const x of r.rows as unknown as LRow[]) if (ipHit(blob(x), ip)) c[x.source] = (c[x.source] ?? 0) + 1;
        return Object.entries(c).map(([s, n]) => `${s}:${n}`).sort().join(" ") || "none";
      };
      const addrSeenMac = await addr(seenMac);
      const addrDirect = direct && direct !== seenMac ? await addr(direct) : direct ? "same as seen" : "n/a";
      const addrSeenFn = seenFn && seenFn !== seenMac ? await addr(seenFn) : seenFn ? "same as mac seen" : "n/a";

      // ---- facts
      const edge = rows.filter((x) => x.source === "edge_logs");
      const find = (m: string) => edge.find((x) => blob(x).includes(m));
      const macRow = find(mk("rd"));
      const fnRow = fnSent ? find(mk("fn")) : undefined;
      const fnMark = mk("fn");
      const macRows = edge.filter((x) => !blob(x).includes(fnMark) && String(x.log_attributes["request.path"] ?? "").includes(tag));
      const cfm = macRow ? cfFacts(macRow.log_attributes) : undefined;
      const cff = fnRow ? cfFacts(fnRow.log_attributes) : undefined;
      const hv = (h: Record<string, string>, k: string) => String(h[k] ?? "");

      push({
        id: "OB09-controls",
        title: "positive controls and search coverage",
        status: controlsOk ? "pass" : "fail",
        detail: controlsOk ? `controls found; searched ${sec(searchedAfter)} s after the last control` : "a positive control was not found: absent results below are void",
        measurements: {
          settings,
          lag_s_edge_read: sec(lag("edge:rd")),
          lag_s_pg_ddl: sec(lag("pg:ddl")),
          lag_s_pg_detail_control: sec(lag("pg:cs")),
          searched_after_last_control_s: sec(searchedAfter),
          polls: polls.length,
          poll_ms: POLL_MS,
          expected_rows_seen: `${firstSeen.size}/${Object.keys(watch).length}`,
          missing: Object.keys(watch).filter((k) => !firstSeen.has(k)).join(",") || "none",
          http: JSON.stringify(http),
          direct_trace_warp: warp || "n/a",
        },
      });

      push({
        id: "OB09-q1",
        title: "Q1 edge_logs request.cf and headers, REST read from this machine",
        status: macRow ? "info" : "fail",
        detail: cfm ? `cf keys: ${cfm.cfKeys.join(", ")}` : "no edge row for the marked read",
        measurements: cfm
          ? {
              cf_keys: cfm.cfKeys.join(","),
              cf_checklist: cfm.checklist,
              cf_union_all_rows: cfUnion(macRows.map((x) => x.log_attributes)).join(","),
              edge_rows_in_union: macRows.length,
              request_header_keys: cfm.requestHeaderKeys.join(","),
              response_header_keys: cfm.responseHeaderKeys.join(","),
              jwt_keys: cfm.jwtKeys.join(","),
              all_keys_n: cfm.allKeys.length,
              colo: String(macRow!.log_attributes["request.cf.colo"] ?? ""),
              as_org_is_cloudflare: String(macRow!.log_attributes["request.cf.asOrganization"] ?? "") === "Cloudflare, Inc.",
              logged_ip_equals_direct_egress: String(macRow!.log_attributes["request.headers.cf_connecting_ip"] ?? "") === direct,
              project_saw_xff_equals_cf_connecting_ip: hv(macHdr, "x-forwarded-for") === seenMac,
              project_saw_sb_forwarded_for_equals_direct: hv(macHdr, "sb-forwarded-for") === direct,
              project_header_names: Object.keys(macHdr).sort().join(","),
            }
          : {},
      });

      push({
        id: "OB09-q1-fn",
        title: "Q1 second vantage: the same read made by an Edge Function",
        status: fnRow ? "info" : "skip",
        detail: fnRow && cff ? `cf keys: ${cff.cfKeys.join(", ")}` : `no function-vantage row (deploy ${http.fnDeploy}, invoke ${http.fnInvoke})`,
        measurements: cff
          ? {
              cf_keys: cff.cfKeys.join(","),
              cf_checklist: cff.checklist,
              request_header_keys: cff.requestHeaderKeys.join(","),
              same_cf_keys_as_machine: cff.cfKeys.join(",") === cfm?.cfKeys.join(","),
              as_org_is_cloudflare: String(fnRow!.log_attributes["request.cf.asOrganization"] ?? "") === "Cloudflare, Inc.",
              colo: String(fnRow!.log_attributes["request.cf.colo"] ?? ""),
              project_header_names: Object.keys(fnHdr).sort().join(","),
              xff_equals_cf_connecting_ip: hv(fnHdr, "x-forwarded-for") === seenFn,
              sb_forwarded_for_equals_cf_connecting_ip: hv(fnHdr, "sb-forwarded-for") === seenFn,
            }
          : {},
      });

      for (const a of arms) {
        const pg = pgDup(rows, a.tbl, "authenticator");
        const m = em(`u${a.id}`);
        const attrs = pg?.log_attributes ?? {};
        const posts = edge.filter((x) => x.log_attributes["request.method"] === "POST" && x.log_attributes["request.path"] === `/rest/v1/${a.tbl}`);
        push({
          id: `OB09-q2-${a.id}`,
          title: `Q2 duplicate key through PostgREST: ${a.role}`,
          status: pg ? "info" : "fail",
          detail: pg ? `postgres_logs row found; parsed.detail ${String(attrs["parsed.detail"] ?? "").length ? "non-empty" : "empty"}` : "no postgres_logs error row for the violation",
          measurements: {
            http_statuses: String(http[`u${a.id}`]),
            http_409_details: String(http[`u${a.id}_details`]),
            pg_row_found: !!pg,
            pg_row_lag_s: sec(lag(`pg:u${a.id}`)),
            pg_user: String(attrs["parsed.user_name"] ?? ""),
            pg_detail_len: String(attrs["parsed.detail"] ?? "").length,
            pg_detail_has_key_value: String(attrs["parsed.detail"] ?? "").includes(m),
            pg_query_has_placeholder: String(attrs["parsed.query"] ?? "").includes("$1"),
            pg_query_has_key_value: String(attrs["parsed.query"] ?? "").includes(m),
            pg_row_has_key_value_anywhere: pg ? blob(pg).includes(m) : false,
            edge_post_rows: posts.length,
            edge_post_statuses: posts.map((x) => String(x.log_attributes["response.status_code"] ?? "")).sort().join(","),
            edge_rows_have_key_value: posts.some((x) => blob(x).includes(m)),
            key_value_by_source: bySource[`u${a.id}`] ?? "",
          },
        });
      }

      const csRow = rows.find((x) => x.source === "postgres_logs" && String(x.log_attributes["parsed.detail"] ?? "").includes(em("cs")));
      push({
        id: "OB09-q2-cs",
        title: "Q2 control: the same duplicate through the Management API SQL route (postgres)",
        status: csRow ? "pass" : "fail",
        detail: csRow ? "DETAIL carries the key value" : "control row not found",
        measurements: {
          http: String(http.cs),
          pg_user: String(csRow?.log_attributes["parsed.user_name"] ?? ""),
          pg_app: String(csRow?.log_attributes["parsed.application_name"] ?? ""),
          pg_detail_has_key_value: String(csRow?.log_attributes["parsed.detail"] ?? "").includes(em("cs")),
          pg_query_has_literal: String(csRow?.log_attributes["parsed.query"] ?? "").includes(em("cs")),
          lag_s: sec(lag("pg:cs")),
          key_value_by_source: bySource.cs ?? "",
        },
      });

      for (const r of reads) {
        const row = find(r.marker);
        const f = row ? searchFacts(r.q, r.marker, row.log_attributes, row.event_message) : undefined;
        push({
          id: `OB09-q3-${r.id}`,
          title: `Q3 query string in edge_logs: ${r.id}`,
          status: row ? "info" : "fail",
          detail: f ? `search ${f.loggedLen} of ${f.sentLen} chars logged, equal=${f.equal}` : "no edge row for the marked read",
          measurements: f
            ? { http: String(http[r.id]), lag_s: sec(lag(`edge:${r.id}`)), ...f, key_value_by_source: bySource[r.id] ?? "" }
            : { http: String(http[r.id]), key_value_by_source: bySource[r.id] ?? "" },
        });
      }

      const aufRow = find(mk("auf"));
      push({
        id: "OB09-x-user",
        title: "X authenticated user: email in sources, JWT claims in the edge row",
        status: "info",
        detail: `user email by source: ${bySource.au}`,
        measurements: {
          http: JSON.stringify({ create: http.userCreate, signIn: http.userSignIn, read: http.userRead }),
          token_claim_names: claimNames,
          edge_jwt_keys: aufRow ? cfFacts(aufRow.log_attributes).jwtKeys.join(",") : "n/a",
          user_email_by_source: bySource.au ?? "",
          edge_row_has_user_email: aufRow ? blob(aufRow).includes(em("au")) : false,
          edge_row_has_user_id_claim: aufRow && claimSub ? blob(aufRow).includes(claimSub) : false,
          edge_row_has_session_id_claim: aufRow && claimSession ? blob(aufRow).includes(claimSession) : false,
        },
      });

      push({
        id: "OB09-x-address",
        title: "X client address: which sources hold the address the project saw, and this machine's own address",
        status: "info",
        measurements: {
          warp_flag_on_direct_trace: warp || "n/a",
          seen_by_project_from_machine_by_source: addrSeenMac,
          machine_direct_address_by_source: addrDirect,
          seen_by_project_from_function_by_source: addrSeenFn,
          machine_direct_equals_seen: !!direct && direct === seenMac,
        },
      });

      // ---- evidence (sanitised)
      writeFileSync(evidencePath("ob09-rows.json"), JSON.stringify(rows.map((r) => sanitizeRow(r, ref)), null, 1));
      writeFileSync(evidencePath("ob09-polls.json"), JSON.stringify({ tag, sent, http, polls, firstSeen: Object.fromEntries(firstSeen), bySource }, null, 1));
    } catch (e) {
      push({ id: "OB09", title: this.title, status: "fail", detail: String((e as Error).message ?? e) });
    } finally {
      stopPoll = true;
      if (ref) {
        const s = await dropProject(ctx, ref);
        push({ id: "OB09-teardown", title: "project deleted", status: s < 300 || s === 404 ? "pass" : "fail", detail: `DELETE HTTP ${s}` });
      }
    }
    return out;
  },
};

/** The postgres_logs error row of a unique violation on `tbl` raised by `user`. */
function pgDup(rows: LRow[], tbl: string, user: string): LRow | undefined {
  return rows.find(
    (x) =>
      x.source === "postgres_logs" &&
      String(x.event_message).includes("duplicate key value violates unique constraint") &&
      String(x.event_message).includes(`${tbl}_email_key`) &&
      String(x.log_attributes["parsed.user_name"] ?? "") === user,
  );
}

export default mod;
