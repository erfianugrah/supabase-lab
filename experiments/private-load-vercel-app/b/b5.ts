// B5: least-privilege NOBYPASSRLS role over the transaction pooler, claims set per transaction.
import { pgClient, errOf, secret, sql, log } from "./lib";
const users = secret("users.json"); const { app_reader } = users.rolepw; const dbPass = secret("project.json").db_pass;
const { u1, u2 } = users;
const Q = "select owner::text, body from public.notes order by body";
const claim = (id: string) => JSON.stringify({ sub: id, role: "authenticated" });
const summary = (rows: any[]) => `${rows.length} rows [${rows.map((r) => r.body).join(",")}]`;
const try_ = async (f: () => Promise<string>) => { try { return await f(); } catch (e) { return `ERROR ${errOf(e)}`; } };
const roles = await sql("select rolname, rolbypassrls, rolsuper, rolinherit from pg_roles where rolname in ('app_reader','loader','postgres','authenticator','anon','authenticated','service_role') order by 1");
log(`| B5 | roles | ${JSON.stringify(roles)} |`);
const c = await pgClient("app_reader", app_reader);
const state = async (cl: any) => (await cl.query("select current_user cu, current_setting('request.jwt.claims', true) cl, pg_backend_pid() pid")).rows[0];
log(`| B5 | app_reader, no SET ROLE, no claims | ${await try_(async () => summary((await c.query(Q)).rows))} |`);
const tx = async (cl: any, id: string | null, local = true) => {
  await cl.query("begin");
  try {
    await cl.query("set local role authenticated");
    if (id) await cl.query("select set_config('request.jwt.claims', $1, $2)", [claim(id), local]);
    const rows = (await cl.query(Q)).rows; const pid = (await cl.query("select pg_backend_pid() p")).rows[0].p;
    await cl.query("commit"); return { rows, pid };
  } catch (e) { await cl.query("rollback"); throw e; }
};
log(`| B5 | set local role authenticated, no claims | ${await try_(async () => summary((await tx(c, null)).rows))} |`);
for (const [n, u] of [["u1", u1], ["u2", u2]] as const) log(`| B5 | set local role + claims local, ${n} | ${await try_(async () => summary((await tx(c, u.id)).rows))} |`);
const after = await state(c);
log(`| B5 | same client, next statement after commit | current_user=${after.cu} claims=${JSON.stringify(after.cl)} |`);
log(`| B5 | same client, next tx set role without claims | ${await try_(async () => summary((await tx(c, null)).rows))} |`);

// 20 interleaved clients, two users, 10 transactions each
const clients = await Promise.all(Array.from({ length: 20 }, () => pgClient("app_reader", app_reader)));
const seen = new Map<number, Set<string>>(); let txs = 0, wrong = 0, leakedAfter = 0, afterChecks = 0, errors: string[] = [];
await Promise.all(clients.map(async (cl, i) => {
  const [name, u] = i % 2 ? ["u2", u2] : ["u1", u1];
  for (let j = 0; j < 10; j++) {
    try {
      await cl.query("begin"); await cl.query("set local role authenticated");
      await cl.query("select set_config('request.jwt.claims', $1, true)", [claim(u.id)]);
      await cl.query("select pg_sleep(0.02)");
      const rows = (await cl.query(Q)).rows; const pid = (await cl.query("select pg_backend_pid() p")).rows[0].p;
      await cl.query("commit"); txs++;
      if (!seen.has(pid)) seen.set(pid, new Set()); seen.get(pid)!.add(name);
      if (rows.length !== (name === "u1" ? 3 : 2) || rows.some((r: any) => r.owner !== u.id)) wrong++;
      const s = await state(cl); afterChecks++; if (s.cl || s.cu !== "app_reader") leakedAfter++;
    } catch (e) { errors.push(errOf(e)); await cl.query("rollback").catch(() => {}); }
  }
}));
log(`| B5 | 20 clients x 10 tx, 2 users, local | tx=${txs} wrong_result=${wrong} leaked_after=${leakedAfter}/${afterChecks} errors=${errors.length}${errors[0] ? " " + errors[0] : ""} backends=${seen.size} backends_serving_both_users=${[...seen.values()].filter((s) => s.size === 2).length} |`);

// session-scoped set_config(..., false)
const setter = await pgClient("app_reader", app_reader);
await setter.query("begin"); await setter.query("select set_config('request.jwt.claims', $1, false)", [claim(u1.id)]);
const spid = (await setter.query("select pg_backend_pid() p")).rows[0].p; await setter.query("commit");
let sawClaims = 0, sameBackend = 0, total = 0, rowsViaLeak: string | null = null;
for (let round = 0; round < 3; round++) await Promise.all(clients.map(async (cl) => {
  const s = await state(cl); total++;
  if (s.pid === spid) sameBackend++;
  if (s.cl) sawClaims++;
}));
for (const cl of clients) {
  await cl.query("begin"); await cl.query("set local role authenticated");
  const s = await state(cl); const rows = (await cl.query(Q)).rows; await cl.query("commit");
  if (s.cl && rows.length) { rowsViaLeak = `${summary(rows)} with no claims set by this transaction`; break; }
}
const own = await state(setter);
log(`| B5 | set_config(..., false) by one client | setter next stmt claims_present=${!!own.cl}; other clients: ${sawClaims}/${total} statements saw u1 claims (statements landing on setter backend: ${sameBackend}); role-only tx on another client: ${rowsViaLeak ?? "no leaked rows in 20 tries"} |`);

// reconnect: does the claim outlive the client that set it?
await setter.end(); for (const cl of clients) await cl.end(); await c.end();
const fresh = await Promise.all(Array.from({ length: 20 }, () => pgClient("app_reader", app_reader)));
let freshSaw = 0; for (let round = 0; round < 3; round++) await Promise.all(fresh.map(async (cl) => { if ((await state(cl)).cl) freshSaw++; }));
log(`| B5 | after the setter disconnected, 20 new clients | ${freshSaw}/60 statements saw the claims |`);
for (const cl of fresh) await cl.end();

const pg = await pgClient("postgres", dbPass);
log(`| B5 | postgres login, same query, no claims | ${await try_(async () => summary((await pg.query(Q)).rows))} |`);
log(`| B5 | postgres login, set local role authenticated, no claims | ${await try_(async () => summary((await tx(pg, null)).rows))} |`);
await pg.end();
