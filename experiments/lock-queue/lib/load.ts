/**
 * Steady read load for lock-queue: an open-loop generator with two request
 * kinds, both single-row reads of public.lq_items by primary key (they take
 * ACCESS SHARE on the table, the lock an ACCESS EXCLUSIVE migration queues
 * behind):
 *
 *   rest  GET PostgREST /lq_items?id=eq.N&select=id   (HTTP, anon role)
 *   pool  select id from lq_items where id = $1       (PgBouncer, role app_reader)
 *
 * Open loop: arrivals follow a fixed schedule (rate per second per kind) and
 * do not wait for answers, so a stalled service accumulates in-flight requests
 * the way real callers do. Two caps keep the harness itself honest:
 *   - maxInflight: arrivals over it are recorded as "shed" (counted bad), so
 *     the generator never builds an unbounded backlog of its own;
 *   - clientTimeoutMs: a request not answered by then is recorded "timeout".
 *     For the pool kind a timeout DESTROYS the client connection (the socket
 *     closes with the query still running), which is what a service giving up
 *     on a request does. With a long timeout (patient clients) it never fires.
 *
 * The pool kind goes through an application-side pg.Pool of `poolClients`
 * connections; waiting for one of those counts in the latency, like a service
 * whose own pool is exhausted.
 */
import { Pool } from "pg";
import type { Kind, Rec } from "./stats";

export interface LoadOpts {
  restUrl: string;
  pgbPort: number;
  password: string;
  restRate: number;
  poolRate: number;
  clientTimeoutMs: number;
  poolClients: number;
  maxInflight: number;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const now = () => performance.now();

/** Map a pg error to a short, stable status. Exported for tests. */
export function pgStatus(e: unknown): string {
  const x = e as { code?: string; message?: string };
  const msg = x.message ?? "";
  if (/query_wait_timeout/.test(msg)) return "pg 08P01 query_wait_timeout";
  if (/query_timeout/.test(msg)) return "pg 08P01 query_timeout";
  if (/too many clients|remaining connection slots/i.test(msg)) return "pg 53300 too many clients";
  if (/no more connections allowed/i.test(msg)) return "pg 08P01 max_client_conn";
  if (/terminated|closed|ECONNRESET|EPIPE/i.test(msg)) return "pg connection closed";
  return `pg ${x.code ?? "error"}`;
}

/** True when the connection is unusable after this error. */
export function pgFatal(e: unknown): boolean {
  const x = e as { code?: string; severity?: string; message?: string };
  return x.severity === "FATAL" || !x.code || /terminated|closed|ECONN|EPIPE/i.test(x.message ?? "");
}

export class Load {
  readonly recs: Rec[] = [];
  readonly marks: Record<string, number> = {};
  /** first PostgREST error message seen per status, e.g. "504 PGRST003" -> the message body text */
  readonly errorSamples = new Map<string, string>();
  t0 = 0;
  startedAtIso = "";
  private running = false;
  private inflight: Record<Kind, number> = { rest: 0, pool: 0 };
  private loops: Promise<void>[] = [];
  private pool: Pool;

  constructor(readonly o: LoadOpts) {
    this.pool = new Pool({
      host: "127.0.0.1",
      port: o.pgbPort,
      user: "app_reader",
      password: o.password,
      database: "lqdb",
      max: o.poolClients,
      connectionTimeoutMillis: 0,
      idleTimeoutMillis: 0,
    });
    this.pool.on("error", () => {});
  }

  /** ms since start. */
  t(): number {
    return now() - this.t0;
  }

  mark(name: string): number {
    const v = this.t();
    this.marks[name] = v;
    return v;
  }

  start(): void {
    this.t0 = now();
    this.startedAtIso = new Date().toISOString();
    this.running = true;
    if (this.o.restRate > 0) this.loops.push(this.arrivals("rest", this.o.restRate));
    if (this.o.poolRate > 0) this.loops.push(this.arrivals("pool", this.o.poolRate));
  }

  /** Stop sending, let in-flight requests settle for up to settleMs, record the rest as "unfinished". */
  async stop(settleMs = 10_000): Promise<Rec[]> {
    this.running = false;
    await Promise.all(this.loops);
    const deadline = now() + settleMs;
    while ((this.inflight.rest > 0 || this.inflight.pool > 0) && now() < deadline) await sleep(50);
    await this.pool.end().catch(() => {});
    return this.recs;
  }

  private async arrivals(kind: Kind, rate: number): Promise<void> {
    const iv = 1000 / rate;
    const base = now();
    for (let i = 0; this.running; i++) {
      const wait = base + i * iv - now();
      if (wait > 1) await sleep(wait);
      if (!this.running) break;
      this.fire(kind);
    }
  }

  private fire(kind: Kind): void {
    const sent = this.t();
    if (this.inflight[kind] >= this.o.maxInflight) {
      this.recs.push({ kind, sent, end: sent, ok: false, status: "shed" });
      return;
    }
    this.inflight[kind]++;
    const id = 1 + Math.floor(Math.random() * 2000);
    const run = kind === "rest" ? this.restReq(id) : this.poolReq(id);
    void run.then((res) => {
      this.inflight[kind]--;
      this.recs.push({ kind, sent, end: this.t(), ok: res.ok, status: res.status });
    });
  }

  private async restReq(id: number): Promise<{ ok: boolean; status: string }> {
    try {
      const r = await fetch(`${this.o.restUrl}/lq_items?id=eq.${id}&select=id`, { signal: AbortSignal.timeout(this.o.clientTimeoutMs) });
      const body = await r.text();
      if (r.status === 200) return { ok: true, status: "200" };
      let code = "";
      let message = "";
      try {
        const j = JSON.parse(body) as { code?: string; message?: string };
        code = String(j.code ?? "");
        message = String(j.message ?? "");
      } catch {
        /* not JSON */
      }
      const status = code ? `${r.status} ${code}` : String(r.status);
      if (!this.errorSamples.has(status)) this.errorSamples.set(status, message || body.slice(0, 120));
      return { ok: false, status };
    } catch (e) {
      const n = (e as { name?: string }).name;
      return { ok: false, status: n === "TimeoutError" || n === "AbortError" ? "timeout" : "http error" };
    }
  }

  private poolReq(id: number): Promise<{ ok: boolean; status: string }> {
    return new Promise((resolve) => {
      let settled = false;
      let client: { release: (err?: boolean | Error) => void; query: (q: string, v: unknown[]) => Promise<unknown> } | undefined;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        client?.release(true);
        resolve({ ok: false, status: "timeout" });
      }, this.o.clientTimeoutMs);
      this.pool.connect().then(
        (c) => {
          if (settled) {
            c.release();
            return;
          }
          client = c;
          c.query("select id from lq_items where id = $1", [id]).then(
            () => {
              if (settled) return;
              settled = true;
              clearTimeout(timer);
              c.release();
              resolve({ ok: true, status: "200" });
            },
            (e) => {
              if (settled) return;
              settled = true;
              clearTimeout(timer);
              c.release(pgFatal(e));
              resolve({ ok: false, status: pgStatus(e) });
            },
          );
        },
        (e) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve({ ok: false, status: pgStatus(e) });
        },
      );
    });
  }
}
