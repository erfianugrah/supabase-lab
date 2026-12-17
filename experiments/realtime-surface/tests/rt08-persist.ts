/**
 * RT08 - client and REST `persist` on Broadcast, and its error codes.
 *
 * Claims (https://supabase.com/docs/guides/realtime/broadcast#store-messages,
 * blog https://supabase.com/blog/realtime-replay-generally-available): a
 * sender sets `persist` (true = 72 h, or `{ ttl }` 1 to 259200 s) on a
 * WebSocket `send()` (supabase-js >= 2.119.0, protocol 2.0.0), on `httpSend()`
 * or on the REST single-message endpoint, and Realtime stores the message in
 * `realtime.messages` when an insert policy allows the extension
 * `persistence`; with only `broadcast` allowed the message is delivered but
 * not stored; `ack: true` resolves `'ok'` or an error code
 * (`persistence_unauthorized`, `persistence_rate_limit`,
 * `persistence_timeout`, `persistence_invalid_ttl`, the last one also blocks
 * delivery); REST answers 422 on a public channel or a ttl that is not an
 * integer 1 to 259200, and the batch endpoint ignores `persist`; `send()`
 * resolves `'error'` on a public channel, with protocol 1.0.0, or before the
 * channel is subscribed. Without `persist` nothing changes (RT03e control).
 *
 * One throwaway project, two users (sender, receiver), supabase-js 2.120.1
 * (`supabase-js-gl`), and two policy variants on `realtime.messages`:
 *   A  insert with check extension in ('broadcast','persistence'); select true
 *   B  insert with check extension = 'broadcast';                   select true
 * Every case reads `realtime.messages` over SQL (rows, extension,
 * `expires_at - inserted_at`) and whether a second client, joined live,
 * received the message. Each variant ends with a fresh replay subscriber.
 *
 * Not measured: `persistence_rate_limit` (RT12), `persistence_timeout` (needs a
 * slow database), the dashboard.
 *
 * DESTRUCTIVE: creates and deletes a project.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { ddl, dropMessagePolicies, errText, makeUser, pgConnect, rows, skipWithoutOrg, sleep, warmMessages, withProject, type Proj, type TestUser } from "../lib/rt";
import { clientVersions, closeClient, dbNowMs, gUser, leave, lifecycleResult, listen, restBatch, restSend, type Gc } from "../lib/lw16";

const policies = (variant: "A" | "B") => `${dropMessagePolicies}
  create policy rt08_read on realtime.messages for select to authenticated using (true);
  create policy rt08_write on realtime.messages for insert to authenticated
    with check (${variant === "A" ? "extension in ('broadcast','persistence')" : "extension = 'broadcast'"});`;

const mod: TestModule = {
  id: "RT08",
  title: "Broadcast persist: WebSocket send with ack, httpSend, REST single and batch, error codes",
  where: "local",
  requires: ["pat"],
  destructive: true,
  async run(ctx: Ctx): Promise<TestResult[]> {
    const out: TestResult[] = [];
    const put = (r: TestResult) => out.push(r);
    const skip = skipWithoutOrg(ctx, "RT08", "RT08");
    if (skip) return skip;
    try {
      await withProject(ctx, "lw16-rt08", async (p: Proj) => {
        const v = clientVersions();
        const warm = await warmMessages(p);
        const cols = await rows(p, `select column_name || ':' || data_type as c from information_schema.columns where table_schema='realtime' and table_name='messages' order by ordinal_position`);
        put({
          id: "RT08-setup",
          title: "RT08-setup: client versions and realtime.messages columns",
          status: warm.partitionMs >= 0 ? "pass" : "fail",
          detail: `supabase-js ${v.supabase_js}, realtime-js ${v.realtime_js}; realtime.messages columns ${cols.map((r) => r.c).join(", ")}`,
          measurements: { supabase_js: v.supabase_js, realtime_js: v.realtime_js, partition_after_connect_ms: warm.partitionMs },
        });
        const sender: TestUser = await makeUser(p, "rt08s");
        const recv: TestUser = await makeUser(p, "rt08r");
        const pg = await pgConnect(p);
        let seqNo = 0;

        const rowsFor = async (topic: string, tag: string) => {
          const r = (
            await pg.query(
              `select count(*)::int as n, coalesce(string_agg(distinct extension, ','), '-') as ext,
                      coalesce(min(extract(epoch from (expires_at - inserted_at)))::text, 'null') as ttl_s,
                      coalesce(string_agg(distinct event, ','), '-') as ev, coalesce(bool_or(private)::text, '-') as priv
                 from realtime.messages where topic = $1 and payload::text ~ $2`,
              [topic, `"c": ?"${tag}"`],
            )
          ).rows[0];
          return r as { n: number; ext: string; ttl_s: string; ev: string; priv: string };
        };

        // Live-receiver counts: the first run read them after a fixed 2.5 s and several messages that the receiver did
        // get (they are in its final list) were counted 0. Poll up to LIVE_WAIT_MS for the first arrival instead, and
        // re-check every tag that read 0 at the end of the variant (`late` in the replay result).
        const LIVE_WAIT_MS = 8000;
        const zeroLive: Array<{ id: string; tag: string }> = [];
        const record = async (variant: string, topic: string, tag: string, result: string, liveFn: () => number, detail = "") => {
          await sleep(1500);
          const r = await rowsFor(topic, tag);
          const tw = Date.now();
          let live = liveFn();
          while (live === 0 && Date.now() - tw < LIVE_WAIT_MS) {
            await sleep(250);
            live = liveFn();
          }
          const liveMs = live > 0 ? Date.now() - tw : -1;
          if (live === 0 && topic === `rt08:${variant}`) zeroLive.push({ id: `RT08-${variant}-${tag}`, tag });
          const id = `RT08-${variant}-${tag}`;
          put({
            id,
            title: `${id}: ${detail || tag}`,
            status: "info",
            detail: `result ${result}; stored rows ${r.n} (extension ${r.ext}, expires_at - inserted_at ${r.ttl_s} s, event ${r.ev}, private ${r.priv}); live receiver got ${live}${live > 0 ? ` (first seen ${liveMs} ms after the row check)` : ` (none within ${LIVE_WAIT_MS} ms)`}`,
            measurements: { result, stored: r.n, extension: r.ext, ttl_s: r.ttl_s, live, live_wait_ms: liveMs },
          });
          return r;
        };

        for (const variant of ["A", "B"] as const) {
          await ddl(p, policies(variant));
          await sleep(1500);
          const t0 = (await dbNowMs(pg)) - 1000;
          const topic = `rt08:${variant}`;
          const rxClient = await gUser(p, recv);
          const rx = await listen(rxClient, topic);
          const liveOf = (tag: string) => rx.got.filter((m) => m.c === tag && !m.replayed).length;
          put({ id: `RT08-${variant}-policy`, title: `RT08-${variant}-policy: receiver joined under variant ${variant}`, status: rx.joined ? "pass" : "fail", detail: `receiver ${rx.status}`, measurements: { receiver_join: rx.status } });

          /* ---- WebSocket send, ack true, a ttl grid ---- */
          const wsCases: Array<[string, unknown]> = [
            ["true", true],
            ["ttl5", { ttl: 5 }],
            ["ttl1", { ttl: 1 }],
            ["ttlmax", { ttl: 259200 }],
            ["ttl0", { ttl: 0 }],
            ["ttlover", { ttl: 259201 }],
            ["ttlfrac", { ttl: 1.5 }],
            ["ttlneg", { ttl: -1 }],
            ["ttlstr", { ttl: "60" }],
            ["false", false],
            ["none", undefined],
          ];
          for (const [k, persist] of wsCases) {
            const c = await gUser(p, sender);
            const tx = await listen(c, topic, { ack: true });
            const tag = `ws-${k}`;
            let res = "";
            try {
              res = String(await tx.ch.send({ type: "broadcast", event: "evt", payload: { c: tag, i: ++seqNo }, ...(persist === undefined ? {} : { persist }) }));
            } catch (e) {
              res = `threw ${errText(e)}`;
            }
            await record(variant, topic, tag, res, () => liveOf(tag), `WebSocket send ack:true persist ${JSON.stringify(persist ?? "absent")} (sender ${tx.status})`);
            await leave(tx);
            await closeClient(c);
          }
          // ack:false
          for (const [k, persist] of [["true", true], ["ttl0", { ttl: 0 }]] as Array<[string, unknown]>) {
            const c = await gUser(p, sender);
            const tx = await listen(c, topic, { ack: false });
            const tag = `wsnoack-${k}`;
            const t = Date.now();
            let res = "";
            try {
              res = String(await tx.ch.send({ type: "broadcast", event: "evt", payload: { c: tag, i: ++seqNo }, persist }));
            } catch (e) {
              res = `threw ${errText(e)}`;
            }
            await record(variant, topic, tag, `${res} (${Date.now() - t} ms)`, () => liveOf(tag), `WebSocket send ack:false persist ${JSON.stringify(persist)}`);
            await leave(tx);
            await closeClient(c);
          }

          /* ---- httpSend ---- */
          {
            const c = await gUser(p, sender);
            for (const [k, persist] of [["true", true], ["ttl60", { ttl: 60 }], ["ttl0", { ttl: 0 }], ["ttlover", { ttl: 259201 }], ["none", undefined]] as Array<[string, unknown]>) {
              const ch = (c as any).channel(topic, { config: { private: true } });
              const tag = `http-${k}`;
              const r = await ch.httpSend("evt", { c: tag, i: ++seqNo }, persist === undefined ? {} : { persist }).catch((e: unknown) => ({ success: false, error: errText(e) }));
              await record(variant, topic, tag, JSON.stringify(r), () => liveOf(tag), `httpSend persist ${JSON.stringify(persist ?? "absent")}`);
              await c.removeChannel(ch);
            }
            await closeClient(c);
          }

          /* ---- raw REST, single endpoint ---- */
          for (const [k, q] of [
            ["true", "private=true&persist=true"],
            ["ttl60", "private=true&persist[ttl]=60"],
            ["ttl0", "private=true&persist[ttl]=0"],
            ["ttlover", "private=true&persist[ttl]=259201"],
            ["ttlfrac", "private=true&persist[ttl]=1.5"],
            ["ttlabc", "private=true&persist[ttl]=abc"],
            ["false", "private=true&persist=false"],
            ["none", "private=true"],
            ["public", "private=false&persist=true"],
            ["noprivate", "persist=true"],
          ] as Array<[string, string]>) {
            const tag = `rest-${k}`;
            const r = await restSend(p, sender.token, topic, "evt", { c: tag, i: ++seqNo }, q);
            await record(variant, topic, tag, `HTTP ${r.status} ${r.text.slice(0, 120)}`, () => liveOf(tag), `REST single endpoint ?${q}`);
          }

          /* ---- raw REST, batch endpoint ---- */
          for (const [k, q, withField] of [["query", "persist=true", false], ["field", "", true], ["both", "persist=true", true]] as Array<[string, string, boolean]>) {
            const tag = `batch-${k}`;
            const r = await restBatch(p, sender.token, [{ topic, event: "evt", payload: { c: tag, i: ++seqNo }, private: true, ...(withField ? { persist: true } : {}) }], q);
            await record(variant, topic, tag, `HTTP ${r.status} ${r.text.slice(0, 120)}`, () => liveOf(tag), `REST batch endpoint ${q || "(no query)"}${withField ? " + persist field on the message" : ""}`);
          }

          /* ---- public channel, protocol 1.0.0, old client, unsubscribed channel (variant A only: the policy is not what decides these) ---- */
          if (variant === "A") {
            const pubTopic = "rt08:pub";
            const pubRxClient = await gUser(p, recv);
            const pubRx = await listen(pubRxClient, pubTopic, { private: false });
            {
              const c = await gUser(p, sender);
              const tx = await listen(c, pubTopic, { private: false, ack: true });
              const tag = "pub-ws";
              const res = String(await tx.ch.send({ type: "broadcast", event: "evt", payload: { c: tag, i: ++seqNo }, persist: true }).catch((e: unknown) => `threw ${errText(e)}`));
              await record("A", pubTopic, tag, res, () => pubRx.got.filter((m) => m.c === tag).length, `WebSocket send persist:true on a public channel (sender ${tx.status})`);
              const ch = (c as any).channel(pubTopic, { config: { private: false } });
              const h = await ch.httpSend("evt", { c: "pub-http", i: ++seqNo }, { persist: true }).catch((e: unknown) => ({ success: false, error: errText(e) }));
              await record("A", pubTopic, "pub-http", JSON.stringify(h), () => pubRx.got.filter((m) => m.c === "pub-http").length, "httpSend persist:true on a public channel");
              await closeClient(c);
            }
            await closeClient(pubRxClient);
            {
              const c = await gUser(p, sender, { vsn: "1.0.0" });
              const tx = await listen(c, topic, { ack: true });
              const tag = "vsn1-ws";
              const res = String(await tx.ch.send({ type: "broadcast", event: "evt", payload: { c: tag, i: ++seqNo }, persist: true }).catch((e: unknown) => `threw ${errText(e)}`));
              await record("A", topic, tag, res, () => liveOf(tag), `supabase-js ${v.supabase_js} with realtime vsn 1.0.0 (sender ${tx.status})`);
              await closeClient(c);
            }
            {
              const oldSpec: string = "supabase-js-2-90";
              const { createClient: createOld } = (await import(oldSpec)) as { createClient: typeof import("supabase-js-gl").createClient };
              const old = createOld(p.url, p.anon, { auth: { persistSession: false, autoRefreshToken: false } });
              const { error } = await old.auth.signInWithPassword({ email: sender.email, password: sender.password });
              const tag = "old-ws";
              let res = "";
              if (error) res = `sign-in failed ${error.message}`;
              else {
                const ch = old.channel(topic, { config: { private: true, broadcast: { ack: true } } } as any);
                await new Promise<void>((resolve) => {
                  const t = setTimeout(resolve, 15_000);
                  ch.subscribe((s: string) => {
                    if (s === "SUBSCRIBED" || s === "CHANNEL_ERROR" || s === "TIMED_OUT") {
                      clearTimeout(t);
                      resolve();
                    }
                  });
                });
                res = String(await (ch as any).send({ type: "broadcast", event: "evt", payload: { c: tag, i: ++seqNo }, persist: true }).catch((e: unknown) => `threw ${errText(e)}`));
              }
              await record("A", topic, tag, res, () => liveOf(tag), "supabase-js 2.90.0 (pinned old client, no persist support) send with persist:true");
              await closeClient(old as unknown as Gc);
            }
            {
              const c = await gUser(p, sender);
              const ch = (c as any).channel(topic, { config: { private: true, broadcast: { ack: true } } });
              const tag = "unsub-ws";
              const res = String(await ch.send({ type: "broadcast", event: "evt", payload: { c: tag, i: ++seqNo }, persist: true }).catch((e: unknown) => `threw ${errText(e)}`));
              await record("A", topic, tag, res, () => liveOf(tag), "send persist:true on a channel never subscribed");
              await closeClient(c);
            }
            // RT03e control: 3 WebSocket sends and 3 httpSend, no persist
            {
              const c = await gUser(p, sender);
              const tx = await listen(c, topic, { ack: true });
              const wsRes: string[] = [];
              for (let k = 1; k <= 3; k++) wsRes.push(String(await tx.ch.send({ type: "broadcast", event: "evt", payload: { c: `ctl-ws${k}`, i: ++seqNo } })));
              const httpRes: string[] = [];
              for (let k = 1; k <= 3; k++) httpRes.push(JSON.stringify(await tx.ch.httpSend("evt", { c: `ctl-http${k}`, i: ++seqNo })));
              await sleep(3000);
              const n = (await pg.query(`select count(*)::int as n from realtime.messages where topic = $1 and payload::text ~ '"c": ?"ctl-'`, [topic])).rows[0].n;
              put({
                id: "RT08-A-control",
                title: "RT08-A-control: RT03e again, 3 WebSocket send and 3 httpSend without persist",
                status: n === 0 ? "pass" : "info",
                detail: `send results [${wsRes}]; httpSend results [${httpRes}]; stored rows ${n}; live receiver got ${rx.got.filter((m) => m.c.startsWith("ctl-")).length} of 6`,
                measurements: { stored: n, ws_ok: wsRes.filter((x) => x === "ok").length, http_ok: httpRes.filter((x) => x.includes('"success":true')).length },
              });
              await closeClient(c);
            }
          }

          /* ---- a fresh replay subscriber for the variant ---- */
          const rClient = await gUser(p, recv);
          const rp = await listen(rClient, topic, { replay: { since: t0, limit: 100 }, settleMs: 4000 });
          const live = rx.got.filter((m) => !m.replayed).map((m) => m.c);
          const late = zeroLive.filter((z) => liveOf(z.tag) > 0).map((z) => z.tag);
          const stored = (await pg.query(`select payload::text as t from realtime.messages where topic = $1 order by inserted_at`, [topic])).rows.map((r) => (/"c": ?"([^"]+)"/.exec(String(r.t)) ?? [])[1] ?? "?");
          put({
            id: `RT08-${variant}-replay`,
            title: `RT08-${variant}-replay: a fresh subscriber with replay since the start of the variant, limit 100`,
            status: "info",
            detail: `join ${rp.status}; replayed ${rp.got.filter((m) => m.replayed).length} (${rp.got.map((m) => m.c).join(",")}); rows in the table ${stored.length} (${stored.join(",")}); live receiver got ${live.length}; tags that read 0 live within ${LIVE_WAIT_MS} ms but arrived later: ${late.length ? late.join(",") : "none"}`,
            measurements: { late_live: late.length, replayed: rp.got.filter((m) => m.replayed).length, rows_in_table: stored.length, live_received: live.length, replay_equals_table: rp.got.map((m) => m.c).join(",") === stored.join(",") ? 1 : 0 },
            evidence: `table rows (oldest first): ${stored.join(",")}\nreplayed: ${rp.got.map((m) => m.c).join(",")}\nlive: ${live.join(",")}\nfirst replayed raw: ${rp.got[0]?.raw ?? "-"}`,
          });
          await leave(rp);
          await closeClient(rClient);
          await leave(rx);
          await closeClient(rxClient);
        }
        await pg.end();
      });
    } catch (e) {
      put({ id: "RT08", title: "RT08", status: "fail", detail: `module threw: ${errText(e)}` });
    }
    put(lifecycleResult("RT08", "lw16-rt08"));
    return out;
  },
};
export default mod;
