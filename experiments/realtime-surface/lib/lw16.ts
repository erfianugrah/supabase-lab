/**
 * Shared helpers for the Launch Week 16 Realtime arms (RT07 to RT14).
 *
 * The clients here come from `supabase-js-gl`, an npm alias for
 * `@supabase/supabase-js` 2.120.1 pinned in this directory's package.json:
 * `persist` needs supabase-js >= 2.119.0 and the repo root resolves 2.118.0,
 * so the modules RT01 to RT06 (which import `@supabase/supabase-js`) are not
 * touched. The Postgres, Management API and project helpers are the ones in
 * `rt.ts`.
 */
import { createClient } from "supabase-js-gl";
import WebSocket from "ws";
import { readFileSync } from "node:fs";
import { mgmt } from "../../../harness/src/mgmt";
import type { Ctx, TestResult } from "../../../harness/src/types";
import { errText, newState, projectLifecycle, sleep, subscribeAndWait, type Proj, type SubState, type TestUser } from "./rt";

export type Gc = ReturnType<typeof createClient>;

export function clientVersions(): { supabase_js: string; realtime_js: string } {
  const rd = (rel: string) => {
    try {
      return String(JSON.parse(readFileSync(new URL(rel, import.meta.url), "utf8")).version);
    } catch {
      return "unknown";
    }
  };
  return {
    supabase_js: rd("../node_modules/supabase-js-gl/package.json"),
    realtime_js: rd("../node_modules/supabase-js-gl/node_modules/@supabase/realtime-js/package.json"),
  };
}

export function gAnon(p: Proj, realtime?: Record<string, unknown>): Gc {
  return createClient(p.url, p.anon, {
    auth: { persistSession: false, autoRefreshToken: false },
    ...(realtime ? { realtime: realtime as never } : {}),
  });
}

/** A client signed in with a password (the session keeps the realtime token on the user's JWT, see userClient in rt.ts). */
export async function gUser(p: Proj, u: TestUser, realtime?: Record<string, unknown>): Promise<Gc> {
  const c = gAnon(p, realtime);
  const { error } = await c.auth.signInWithPassword({ email: u.email, password: u.password });
  if (error) throw new Error(`sign-in failed: ${error.message}`);
  return c;
}

/** Anonymous sign-in (needs `external_anonymous_users_enabled`); returns the client and the access token. */
export async function gAnonymousUser(p: Proj, realtime?: Record<string, unknown>): Promise<{ client: Gc; token: string; refresh: string; id: string }> {
  const c = gAnon(p, realtime);
  let lastErr = "";
  for (let i = 0; i < 12; i++) {
    const { data, error } = await c.auth.signInAnonymously();
    if (data?.session) return { client: c, token: data.session.access_token, refresh: data.session.refresh_token, id: data.session.user.id };
    lastErr = error?.message ?? "no session";
    await sleep(5000);
  }
  throw new Error(`anonymous sign-in failed: ${lastErr}`);
}

export async function enableAnonymousSignIns(ctx: Ctx, ref: string): Promise<number> {
  let st = 0;
  for (let i = 0; i < 6; i++) {
    const r = await mgmt({ ...ctx, ref }, "PATCH", `/projects/${ref}/config/auth`, { external_anonymous_users_enabled: true });
    st = r.status;
    if (st < 300) break;
    await sleep(10_000);
  }
  return st;
}

/** Set `user_metadata` for a user through the Auth admin API (RT10c carries a tenant claim). */
export async function setUserMetadata(p: Proj, id: string, meta: Record<string, unknown>): Promise<number> {
  const res = await fetch(`${p.url}/auth/v1/admin/users/${id}`, {
    method: "PUT",
    headers: { apikey: p.service, Authorization: `Bearer ${p.service}`, "Content-Type": "application/json" },
    body: JSON.stringify({ user_metadata: meta }),
  });
  return res.status;
}

export interface Msg {
  c: string;
  i: number;
  replayed: boolean;
  at: number;
  event: string;
  meta?: Record<string, unknown>;
  raw: string;
  bytes: number;
}

export interface Rx {
  st: SubState;
  got: Msg[];
  ch: any;
  client: Gc;
  ctorError: string;
  /** subscribe statuses joined with `>`, e.g. `SUBSCRIBED` or `CHANNEL_ERROR(reason)`. */
  status: string;
  joined: boolean;
}

const pick = (m: any, k: string): unknown => m?.payload?.[k] ?? m?.payload?.payload?.[k];

export interface ListenOpts {
  private?: boolean;
  ack?: boolean;
  self?: boolean;
  replay?: Record<string, unknown>;
  settleMs?: number;
  /** events to bind; default `evt` */
  events?: string[];
  timeoutMs?: number;
}

/** Join a channel on `client` and collect every Broadcast message, tagged with `meta.replayed`. */
export async function listen(client: Gc, topic: string, o: ListenOpts = {}): Promise<Rx> {
  const st = newState();
  const got: Msg[] = [];
  let ch: any;
  let ctorError = "";
  const config: Record<string, unknown> = { private: o.private ?? true, broadcast: { ack: o.ack ?? false, self: o.self ?? false, ...(o.replay ? { replay: o.replay } : {}) } };
  try {
    ch = client.channel(topic, { config } as any);
  } catch (e) {
    ctorError = errText(e);
    return { st, got, ch: undefined, client, ctorError, status: `ctor(${ctorError})`, joined: false };
  }
  for (const ev of o.events ?? ["evt"]) {
    ch.on("broadcast", { event: ev }, (m: any) => {
      got.push({ c: String(pick(m, "c") ?? ""), i: Number(pick(m, "i") ?? NaN), replayed: !!m?.meta?.replayed, at: Date.now(), event: String(m?.event ?? ev), meta: m?.meta, raw: JSON.stringify(m).slice(0, 400), bytes: JSON.stringify(m).length });
    });
  }
  await subscribeAndWait(ch, st, o.timeoutMs ?? 20_000);
  if (o.settleMs) await sleep(o.settleMs);
  const status = st.statusLog.map((l) => l.status + (l.err ? `(${l.err})` : "")).join(">") || st.status || "none";
  return { st, got, ch, client, ctorError, status, joined: st.statusLog.some((l) => l.status === "SUBSCRIBED") };
}

export async function leave(rx: Rx): Promise<void> {
  try {
    if (rx.ch) await rx.client.removeChannel(rx.ch);
  } catch {}
}

export async function closeClient(c: Gc): Promise<void> {
  try {
    await c.removeAllChannels();
  } catch {}
  try {
    await (c as any).realtime.disconnect();
  } catch {}
}

/** Drop the client's socket with a clean close (the RT02 method). */
export function dropSocket(c: Gc, code = 4000): void {
  const rt = (c as any).realtime;
  const sock = rt.socketAdapter?.getSocket?.() ?? rt.conn;
  const conn = sock?.conn ?? sock;
  conn?.close?.(code, "rt-lw16-drop");
}

export interface RawJoin {
  reply: string;
  status: string;
  reason: string;
  broadcasts: Array<{ c: string; i: number; replayed: boolean }>;
  frames: string[];
}

/** A raw Phoenix join (JSON vsn 1.0.0), so a bad `replay` value reaches the server without the client's own checks. */
export function rawJoin(p: Proj, token: string, topic: string, config: Record<string, unknown>, waitMs = 6000): Promise<RawJoin> {
  return new Promise((resolve) => {
    const frames: string[] = [];
    const broadcasts: RawJoin["broadcasts"] = [];
    let reply = "";
    let status = "";
    let reason = "";
    const ws = new WebSocket(`wss://${p.host}/realtime/v1/websocket?apikey=${p.anon}&vsn=1.0.0`);
    const done = () => {
      try {
        ws.close();
      } catch {}
      resolve({ reply: reply || "no reply", status: status || "none", reason, broadcasts, frames });
    };
    const timer = setTimeout(done, waitMs);
    ws.on("open", () =>
      ws.send(
        JSON.stringify({
          topic: `realtime:${topic}`,
          event: "phx_join",
          payload: { config: { broadcast: { ack: false, self: false, ...config }, presence: { enabled: false }, postgres_changes: [], private: true }, access_token: token },
          ref: "1",
          join_ref: "1",
        }),
      ),
    );
    ws.on("message", (d) => {
      const m = JSON.parse(d.toString()) as { event?: string; payload?: any };
      frames.push(`${m.event}:${JSON.stringify(m.payload).slice(0, 200)}`);
      if (m.event === "phx_reply" && !reply) {
        reply = JSON.stringify(m.payload).slice(0, 300);
        status = String(m.payload?.status ?? "");
        reason = String(m.payload?.response?.reason ?? "");
        if (status === "error") {
          clearTimeout(timer);
          setTimeout(done, 300);
        }
      }
      if (m.event === "broadcast") {
        const pl = m.payload?.payload ?? {};
        broadcasts.push({ c: String(pl.c ?? ""), i: Number(pl.i ?? NaN), replayed: !!m.payload?.meta?.replayed });
      }
    });
    ws.on("error", (e) => {
      reply = reply || `ws error ${errText(e)}`;
    });
  });
}

/** REST Broadcast (single or batch endpoint) with an exact query string. */
export async function restSend(
  p: Proj,
  token: string,
  topic: string,
  event: string,
  body: unknown,
  query: string,
): Promise<{ status: number; text: string }> {
  const res = await fetch(`${p.url}/realtime/v1/api/broadcast/${encodeURIComponent(topic)}/events/${event}${query ? `?${query}` : ""}`, {
    method: "POST",
    headers: { apikey: p.anon, Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, text: (await res.text()).replace(/\s+/g, " ").slice(0, 300) };
}

export async function restBatch(p: Proj, token: string, messages: unknown[], query = ""): Promise<{ status: number; text: string }> {
  const res = await fetch(`${p.url}/realtime/v1/api/broadcast${query ? `?${query}` : ""}`, {
    method: "POST",
    headers: { apikey: p.anon, Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messages }),
  });
  return { status: res.status, text: (await res.text()).replace(/\s+/g, " ").slice(0, 300) };
}

/** Project lifecycle rows (UTC create, UTC delete, delete HTTP status) for every project this process created under `label`. */
export function lifecycleResult(id: string, label: string): TestResult {
  const rows = projectLifecycle.filter((l) => l.label === label);
  return {
    id: `${id}-lifecycle`,
    title: `${id}-lifecycle: throwaway project created and deleted`,
    status: rows.length > 0 && rows.every((r) => r.kept || r.deleteStatus === 200) ? "pass" : "info",
    detail: rows.length
      ? rows.map((r) => `${r.name}: created ${r.createdAt}, ${r.kept ? "kept" : `deleted ${r.deletedAt ?? "never"} HTTP ${r.deleteStatus ?? "-"}`}`).join("; ")
      : "no project created in this process",
    measurements: { projects: rows.length, deleted_ok: rows.filter((r) => r.deleteStatus === 200).length },
  };
}

export const tagOf = (g: Msg[]) => g.map((m) => m.c || String(m.i));
export const seq = (g: Msg[]) => g.map((m) => m.i);
export const isAsc = (xs: number[]) => xs.every((v, k) => k === 0 || v > xs[k - 1]!);

/** Server-side clock in ms, so `since` values come from the same clock that stamps `inserted_at`. */
export async function dbNowMs(pg: { query: (q: string) => Promise<{ rows: any[] }> }): Promise<number> {
  return Number((await pg.query("select (extract(epoch from clock_timestamp())*1000)::bigint as ms")).rows[0].ms);
}
