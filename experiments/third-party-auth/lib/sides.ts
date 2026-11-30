/**
 * The three data-plane verifiers TPA07/TPA08 ask about, probed with one token
 * each: PostgREST (a table read), Storage (a private object download) and
 * Realtime (a private channel join). Each probe returns the status and the
 * verifier's own answer text, so a refusal is quoted verbatim rather than
 * summarised as "401".
 *
 * Fixtures (`setupSides`): a one-row table readable by `authenticated`, a
 * private bucket holding `a.txt` readable by `authenticated`, and a
 * realtime.messages SELECT policy for `authenticated` on topics under
 * `<prefix>:`. Every policy is claim-free on purpose: here the only question
 * is whether the verifier accepts the token's signature, not what RLS does
 * with its claims (TPA05/TPA06 cover that).
 */
import type { Ctx } from "../../../harness/src/types";
import { sql } from "../../../harness/src/platform";
import { apiGet, sleep } from "./idp";
import { RtSock } from "./rtws";

export interface SideResult {
  status: number | string;
  ok: boolean;
  text: string;
}

export interface SideFixtures {
  table: string;
  bucket: string;
  topicPrefix: string;
  notes: string;
}

async function storageReq(ctx: Ctx, method: string, path: string, key: string, bearer: string, body?: string, contentType = "application/json"): Promise<{ status: number; text: string }> {
  const headers: Record<string, string> = { apikey: key, Authorization: `Bearer ${bearer}` };
  if (body !== undefined) headers["Content-Type"] = contentType;
  const res = await fetch(`https://${ctx.apiHost}${path}`, { method, headers, body, signal: AbortSignal.timeout(20_000) }).catch((e) => e as Error);
  if (res instanceof Error) return { status: 0, text: res.message };
  return { status: res.status, text: (await res.text()).replace(/\s+/g, " ").slice(0, 240) };
}

/** Create the table, bucket, object and policies. `name` is a short module tag like `tpa07`. */
export async function setupSides(ctx: Ctx, name: string, svc: string): Promise<SideFixtures> {
  const table = `${name}_ping`;
  const bucket = `${name}-priv`;
  const topicPrefix = name;
  const q = async (text: string) => {
    const r = await sql(ctx, text);
    if (r.status >= 300) throw new Error(`sql ${r.status}: ${r.error}`);
  };
  await q(`create table if not exists public.${table} (id int primary key)`);
  await q(`insert into public.${table} values (1) on conflict do nothing`);
  await q(`alter table public.${table} enable row level security`);
  await q(`drop policy if exists ${name}_ping_read on public.${table}`);
  await q(`create policy ${name}_ping_read on public.${table} for select to authenticated using (true)`);
  // SQL-created tables need explicit Data API grants (see the second-sweep fix, #219).
  await q(`grant select on public.${table} to authenticated`);
  await storageReq(ctx, "DELETE", `/storage/v1/bucket/${bucket}`, svc, svc);
  const mk = await storageReq(ctx, "POST", `/storage/v1/bucket`, svc, svc, JSON.stringify({ id: bucket, name: bucket, public: false }));
  const up = await storageReq(ctx, "POST", `/storage/v1/object/${bucket}/a.txt`, svc, svc, `${name}-secret`, "text/plain");
  await q(`drop policy if exists ${name}_obj_read on storage.objects`);
  await q(`create policy ${name}_obj_read on storage.objects for select to authenticated using (bucket_id = '${bucket}')`);
  await q(`drop policy if exists ${name}_rt_read on realtime.messages`);
  await q(`create policy ${name}_rt_read on realtime.messages for select to authenticated using (realtime.topic() like '${topicPrefix}:%')`);
  return { table, bucket, topicPrefix, notes: `bucket ${mk.status}, upload ${up.status}` };
}

export async function teardownSides(ctx: Ctx, name: string, svc: string): Promise<string> {
  const bucket = `${name}-priv`;
  const empty = await storageReq(ctx, "POST", `/storage/v1/bucket/${bucket}/empty`, svc, svc, "{}");
  await sleep(2_000);
  const del = await storageReq(ctx, "DELETE", `/storage/v1/bucket/${bucket}`, svc, svc);
  await sql(ctx, `drop policy if exists ${name}_obj_read on storage.objects`);
  await sql(ctx, `drop policy if exists ${name}_rt_read on realtime.messages`);
  await sql(ctx, `drop table if exists public.${name}_ping`);
  return `bucket empty ${empty.status} delete ${del.status}`;
}

/**
 * Probes one token against each side. Realtime uses one long-lived socket per
 * prober and a fresh private topic per probe; the socket is reopened if
 * Realtime closed it.
 */
export class SideProber {
  private sock: RtSock | null = null;
  private n = 0;
  private warmed = false;
  /** Every time the Realtime socket had to be reopened, and why (TPA08 reports these). */
  socketEvents: string[] = [];

  constructor(
    private ctx: Ctx,
    private anon: string,
    private fx: SideFixtures,
  ) {}

  async rest(token: string): Promise<SideResult> {
    const r = await apiGet(this.ctx, `/rest/v1/${this.fx.table}?select=id`, this.anon, token);
    return { status: r.status, ok: r.status === 200, text: r.text.replace(/\s+/g, " ").slice(0, 240) };
  }

  async storage(token: string): Promise<SideResult> {
    const r = await storageReq(this.ctx, "GET", `/storage/v1/object/authenticated/${this.fx.bucket}/a.txt`, this.anon, token);
    return { status: r.status, ok: r.status === 200, text: r.text };
  }

  async realtime(token: string): Promise<SideResult> {
    try {
      return await this.realtimeOnce(token);
    } catch (e) {
      this.socketEvents.push(`${new Date().toISOString()} probe threw ${e instanceof Error ? e.message : String(e)}`);
      this.sock?.close();
      this.sock = null;
      return { status: "threw", ok: false, text: e instanceof Error ? e.message : String(e) };
    }
  }

  private async realtimeOnce(token: string): Promise<SideResult> {
    if (!this.sock || !this.sock.isOpen) {
      if (this.sock) this.socketEvents.push(`${new Date().toISOString()} reopen after ${this.sock.closedWhy || "socket not open"}`);
      this.sock?.close();
      this.sock = new RtSock(this.ctx.apiHost, this.anon);
      const opened = await this.sock.open();
      if (!opened) return { status: "no_socket", ok: false, text: this.sock.closedWhy || "socket did not open" };
      if (!this.warmed) {
        // A public join creates the day's realtime.messages partition; a
        // private join before it answers MissingPartition (realtime-surface
        // RT03, and TPA07 run 1's control row).
        await this.sock.join("warmup", { private: false });
        await sleep(2_000);
        this.warmed = true;
      }
    }
    const topic = `${this.fx.topicPrefix}:p${this.n++}`;
    const r = await this.sock.join(topic, { private: true }, token, 10_000);
    if (r.status === "ok") this.sock.push(`realtime:${topic}`, "phx_leave", {}, r.joinRef);
    return { status: r.status, ok: r.status === "ok", text: r.status === "ok" ? "joined" : r.detail.slice(0, 240) };
  }

  /** `/auth/v1/user` - the control: managed GoTrue refuses third-party tokens (TPA01). */
  async gotrue(token: string): Promise<SideResult> {
    const r = await apiGet(this.ctx, `/auth/v1/user`, this.anon, token);
    return { status: r.status, ok: r.status === 200, text: r.text.replace(/\s+/g, " ").slice(0, 240) };
  }

  close(): void {
    this.sock?.close();
  }
}

export const SIDES = ["rest", "storage", "realtime"] as const;
export type Side = (typeof SIDES)[number];
