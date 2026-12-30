// B5 follow-up: does a session-scoped claim hand rows to a transaction that set none? 20 concurrent clients, then clear it.
import { pgClient, secret, log } from "./lib";
const users = secret("users.json"); const pw = users.rolepw.app_reader;
const setter = await pgClient("app_reader", pw);
await setter.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: users.u1.id, role: "authenticated" })]);
const cs = await Promise.all(Array.from({ length: 20 }, () => pgClient("app_reader", pw)));
let hits = 0, n = 0, sample = ""; const pids = new Set<number>();
await Promise.all(cs.map(async (c) => {
  for (let i = 0; i < 10; i++) {
    await c.query("begin"); await c.query("set local role authenticated");
    await c.query("select pg_sleep(0.02)");
    const rows = (await c.query("select body, pg_backend_pid() pid from public.notes order by body")).rows; await c.query("commit"); n++;
    if (rows.length) { hits++; pids.add(rows[0].pid); sample ||= rows.map((r: any) => r.body).join(","); }
  }
}));
log(`| B5 | ${n} tx with set local role only, 20 other clients, after one set_config(..., false) | ${hits}/${n} returned rows [${sample}] from ${pids.size} backend(s) |`);
await Promise.all(cs.map(async (c) => { for (let i = 0; i < 10; i++) await c.query("select set_config('request.jwt.claims', '', false), pg_sleep(0.02)"); }));
for (const c of [...cs, setter]) await c.end();
