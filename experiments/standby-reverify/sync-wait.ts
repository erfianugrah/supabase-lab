// poll the standby every 250 ms until every table of the subscription is state 'r' (ready); print timeline
import { connect, now } from "./lib.ts";
const c = await connect("standby");
const t0 = Date.now(); let last = "";
while (Date.now() - t0 < 60000) {
  const r = await c.query("select (select string_agg(srsubstate::text, ',') from pg_subscription_rel) st, (select count(*) from public.lag_probe) n, (select count(*) from pg_stat_subscription where pid is not null) workers");
  const s = JSON.stringify(r.rows[0]);
  if (s !== last) { console.log(now(), `+${Date.now() - t0}ms`, s); last = s; }
  if (r.rows[0].st === "r") break;
  await new Promise((r) => setTimeout(r, 250));
}
await c.end();
