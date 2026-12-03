/**
 * Once-a-second server-side sampling while a load runs: PgBouncer `SHOW
 * POOLS` (the two login roles' pools), Postgres `pg_stat_activity` (a direct
 * superuser connection that never touches the locked table), and PostgREST's
 * admin `/metrics` pool gauges.
 *
 * Each source is single-flight with a 900 ms budget, so a slow source skips a
 * tick instead of piling up, and a failed read leaves that source's field
 * undefined for the second. A PostgREST gauge is read from the same endpoint
 * the lab's data-api-capacity runs scraped; `waiting` there counted requests
 * holding a connection as well as queued ones (source-read, v14.18), so it is
 * recorded as the gauge, not as a queue length.
 */
import type { Client } from "pg";
import type { Stack } from "./stack";

export interface PoolRow {
  cl_active: number;
  cl_waiting: number;
  sv_active: number;
  sv_idle: number;
  /** seconds the oldest waiting client has waited */
  maxwait: number;
}

export interface PgRow {
  backends: number;
  lock_waiting: number;
  idle_in_tx: number;
  active: number;
  auth_backends: number;
  reader_backends: number;
}

export interface RestRow {
  pool_max?: number;
  pool_available?: number;
  pool_waiting?: number;
  pool_timeouts_total?: number;
}

export interface Sample {
  /** ms since the load's t0 */
  t: number;
  auth?: PoolRow;
  reader?: PoolRow;
  pg?: PgRow;
  rest?: RestRow;
}

const PG_SQL = `
  select count(*)::int as backends,
         (count(*) filter (where wait_event_type = 'Lock'))::int as lock_waiting,
         (count(*) filter (where state = 'idle in transaction'))::int as idle_in_tx,
         (count(*) filter (where state = 'active'))::int as active,
         (count(*) filter (where usename = 'authenticator'))::int as auth_backends,
         (count(*) filter (where usename = 'app_reader'))::int as reader_backends
  from pg_stat_activity
  where backend_type = 'client backend' and pid <> pg_backend_pid()`;

/** Parse the pool gauges out of PostgREST's Prometheus text. Exported for tests. */
export function parseRestMetrics(text: string): RestRow {
  const get = (name: string): number | undefined => {
    const m = text.match(new RegExp(`^${name}\\s+([0-9.eE+-]+)\\s*$`, "m"));
    return m ? Number(m[1]) : undefined;
  };
  return {
    pool_max: get("pgrst_db_pool_max"),
    pool_available: get("pgrst_db_pool_available"),
    pool_waiting: get("pgrst_db_pool_waiting"),
    pool_timeouts_total: get("pgrst_db_pool_timeouts_total"),
  };
}

function poolRow(rows: Record<string, unknown>[], user: string): PoolRow | undefined {
  const r = rows.find((x) => x.database === "lqdb" && x.user === user);
  if (!r) return undefined;
  return {
    cl_active: Number(r.cl_active),
    cl_waiting: Number(r.cl_waiting),
    sv_active: Number(r.sv_active),
    sv_idle: Number(r.sv_idle),
    maxwait: Number(r.maxwait),
  };
}

const within = <T>(p: Promise<T>, ms: number): Promise<T> =>
  Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error("sample budget")), ms))]);

export class Sampler {
  readonly samples: Sample[] = [];
  private timer: ReturnType<typeof setInterval> | undefined;
  private busy = { pgb: false, pg: false, rest: false };
  private pgb?: Client;
  private pgc?: Client;
  private cur: Sample | undefined;

  constructor(
    private readonly stack: Stack,
    private readonly t: () => number,
    private readonly sources: { pgb: boolean; pg: boolean; rest: boolean },
  ) {}

  async start(): Promise<void> {
    if (this.sources.pgb) this.pgb = await this.stack.pgbAdmin();
    if (this.sources.pg) this.pgc = await this.stack.pg("postgres");
    this.timer = setInterval(() => this.tick(), 1000);
  }

  async stop(): Promise<Sample[]> {
    if (this.timer) clearInterval(this.timer);
    await this.pgb?.end().catch(() => {});
    await this.pgc?.end().catch(() => {});
    return this.samples;
  }

  private tick(): void {
    const s: Sample = { t: this.t() };
    this.samples.push(s);
    if (this.pgb && !this.busy.pgb) {
      this.busy.pgb = true;
      within(this.pgb.query("show pools"), 900)
        .then((r) => {
          s.auth = poolRow(r.rows, "authenticator");
          s.reader = poolRow(r.rows, "app_reader");
        })
        .catch(() => {})
        .finally(() => (this.busy.pgb = false));
    }
    if (this.pgc && !this.busy.pg) {
      this.busy.pg = true;
      within(this.pgc.query(PG_SQL), 900)
        .then((r) => {
          s.pg = r.rows[0] as PgRow;
        })
        .catch(() => {})
        .finally(() => (this.busy.pg = false));
    }
    if (this.sources.rest && !this.busy.rest) {
      this.busy.rest = true;
      within(fetch(`${this.stack.restAdminUrl}/metrics`).then((r) => r.text()), 900)
        .then((txt) => {
          s.rest = parseRestMetrics(txt);
        })
        .catch(() => {})
        .finally(() => (this.busy.rest = false));
    }
    this.cur = s;
  }
}

/** One evidence line per sample: t, pool waiting and active per role, backends, lock waiters, PostgREST gauges. */
export function renderSamples(samples: Sample[], originMs: number, fromS: number, toS: number): string {
  const head = "s from the migration start: pgbouncer authenticator cl_wait/sv_active, app_reader cl_wait/sv_active, postgres backends/lock-waiting/idle-in-tx, postgrest pool waiting/available";
  const lines = samples
    .map((x) => ({ x, s: Math.round((x.t - originMs) / 1000) }))
    .filter((y) => y.s >= fromS && y.s < toS)
    .map(({ x, s }) => {
      const a = x.auth ? `${x.auth.cl_waiting}/${x.auth.sv_active}` : "-";
      const b = x.reader ? `${x.reader.cl_waiting}/${x.reader.sv_active}` : "-";
      const p = x.pg ? `${x.pg.backends}/${x.pg.lock_waiting}/${x.pg.idle_in_tx}` : "-";
      const r = x.rest ? `${x.rest.pool_waiting ?? "-"}/${x.rest.pool_available ?? "-"}` : "-";
      return `${String(s).padStart(4)}: ${a} | ${b} | ${p} | ${r}`;
    });
  return [head, ...lines].join("\n");
}
