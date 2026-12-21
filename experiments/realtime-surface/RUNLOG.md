# realtime-surface RUNLOG

Chronological record of what was run. Projects were created on a Pro-plan
organisation, region ap-southeast-1, default compute (RT05: resized to Small;
RT06: created at Small or Large),
no add-ons, and deleted by the module that created them. Org slugs and project refs are not recorded.
Vantage: a local macOS machine (not in the project's region); the current
`@supabase/supabase-js` is whatever the installed package.json said at run time
(RT01a records it), and the old client is the one pinned in this directory's
`package.json`. Every count is n=1 per row on one project unless a row says
otherwise (RT05: two reps per burst row, one for its two over-range pool
probes; RT06: two reps per row on two of its three projects). Published
artifacts: `out/2026-10-10/`, `out/2026-10-22/`, `out/2026-10-26/` and
`out/2026-10-28/` (redacted, with `.facts.md` beside each).

Sources for the claims each module is measured against:

- Postgres Changes filters and `select`:
  https://supabase.com/blog/postgres-changes-filters-and-column-selection
- Broadcast binary payloads:
  https://supabase.com/changelog/46834-realtime-broadcast-now-supports-binary-payloads
- Broadcast Replay: https://supabase.com/docs/guides/realtime/broadcast
- Changes during a disconnect and per-subscriber authorization cost:
  https://supabase.com/blog/realtime-or-pipelines-how-to-choose-the-right-tool
  (published 2026-05-05; fetched 2026-10-10 for the two quotes RT02 cites: "If a
  client disconnects for 30 seconds and reconnects, the changes that happened
  during those 30 seconds are gone." and "With 100 subscribers watching a
  table, one INSERT generates 100 authorization queries.").

## 2026-10-10 - RT01 (Postgres Changes: filters, select, DELETE, revoked column)

Artifact: `out/2026-10-10/run-2026-10-10T01-04-48-057Z.json` (24 pass, 0 fail).
Client: supabase-js as recorded in RT01a. Table `rt01_t` (id identity PK, n,
team, status, email, flag, note, secret), RLS off, in the `supabase_realtime`
publication, `anon` subscriber unless stated.

Docs claim, then measurement:

- **Operators and AND (RT01b).** Claim: comma = AND; `like`, `ilike`, `is`,
  `match`, `imatch`, `isdistinct` and a `not.` prefix. Measured: 19 filters, each
  on its own channel against one 8-row INSERT batch, each compared with
  `select id ... where <equivalent SQL predicate>` on the same rows. All 19
  delivered exactly the oracle's ids. Covered: `team=eq.a` (4 of 8);
  `team=eq.a,status=eq.open` (2); three columns `team=eq.a,status=eq.open,flag=eq.true`
  (1); two conditions on one column `n=gt.2,n=lt.6` (3); `in` (5); `like.a%` (1) vs
  `ilike.a%` (2); `is.null` (2), `is.true` (3), `is.false` (3); `match.^[a-d]` (4)
  vs `imatch.^[a-d]` (5); `isdistinct.active` (6, the two NULL-note rows included);
  `not.eq.open` (3, the NULL-status row excluded, as SQL does); `not.like.a%` (6);
  `not.in.(a,b)` (1); `not.is.null` (6); `team=eq.a,status=not.eq.open` (2);
  `email=ilike.a%,flag=is.true` (2). The unfiltered control received 8 of 8.
  Not measured: OR (the blog says AND only), the `postgresChangesFilter()`
  builder's output, filters on other column types (timestamps, uuids, arrays),
  a large batch.
- **`select` (RT01c).** Claim: only the listed columns, PK always included.
  Measured, one INSERT, a `note`-only UPDATE, a `status` UPDATE, one DELETE:
  `select: ['status']` delivered INSERT keys `id,status` (PK added);
  `['id','team']` and `['status','email']` likewise. The `note`-only UPDATE
  still produced an UPDATE event for subscribers whose `select` excluded
  `note` (2 UPDATE events each, `new` trimmed to the selected columns plus
  `id`, `old` carrying `id` only). DELETE events carried `old` = `{id}` and an
  empty `new` with and without `select`. The unselected control received all 8
  columns on INSERT and UPDATE. `select: ['nope']` (no such column): the
  subscribe callback reported `SUBSCRIBED`, the channel's `system` event
  carried `status: error` with `invalid column for select nope`, and 0 events
  arrived.
- **DELETE under a filter (RT01d).** Claim: DELETE carries only the PK, so
  column filters cannot be evaluated. With replica identity `default`, 4 rows
  seeded (2 with team a) and then deleted: `team=eq.a` (event `*`) received 0
  DELETE events; `team=eq.a,status=eq.open` (DELETE) 0; a PK filter
  `id=eq.<id>` 1; unfiltered DELETE 4. With replica identity `full`
  (`alter table ... replica identity full`), the same shape: `team=eq.a` 2 of 2,
  the AND filter 1 of 1, PK filter 1, unfiltered 4, and `old` carried all 8
  columns. The blog does not mention replica identity; the full-identity rows
  are the lab's finding, n=1, WAL volume under `full` not measured.
  An UPDATE that moved a row out of `team=eq.a` produced no event for the
  `team=eq.a` subscriber; the UPDATE that moved it back in produced 1 (`new.team`
  `a`).
- **`select` naming a column revoked from the subscribing role (RT01e).**
  Setup: `revoke select on table from authenticated` then column grants for
  every column except `secret`; `has_column_privilege('authenticated', ...,
  'secret', 'select')` false; PostgREST as that user: `42501 permission denied
  for table rt01_t` for `select=secret`. Measured, user signed in on the
  client: no `select` (all columns): INSERT, both UPDATEs and the DELETE
  arrived and `secret` was absent from every payload; `select: ['id','team']`
  arrived normally; `select: ['id','secret']`: subscribe callback `SUBSCRIBED`,
  `system` event `status: error ... invalid column for select secret`, 0
  events; `filter: 'secret=eq.s'`: `system` error `invalid column for filter
  secret`, 0 events. Control, `anon` (table-level select intact) with
  `select: ['id','secret']`: 4 events, `secret` present (`s1`, `s1`, `s2`).
  So the documented requirement holds; the failure is not surfaced by the
  subscribe status callback and shows only in the `system` event.
- **Delivered events with and without a filter (RT01f).** 20 INSERTs, 10 with
  team a: unfiltered subscriber 20 events, `team=eq.a` 10, `team=eq.a` plus
  `select: ['id']` 10. Billing messages were not read: the usage endpoint that
  carries them refuses a PAT (see `image-transformations` I10), and
  `usage.api-counts` `total_realtime_requests` read 7 before and 7 after the
  20 events, so it does not count them. "Filtered events cost fewer messages"
  rests on delivery counts only; that billing counts delivered events is the
  docs' statement, not measured.
- **Fresh-project warm-up (RT01a, RT02-setup).** On five fresh projects (RT01
  three times, RT02 twice) the first change event reached the subscriber about
  eleven seconds after it subscribed (artifact values in milliseconds: 10655,
  10635, 10870 in RT01; 10748, 10790 in RT02), with a canary INSERT sent when it
  joined and another every 10 s. On the three projects whose runs recorded which
  canary arrived, it was the second (sent about 10 s after the first) each time;
  the first canary's event was not delivered. The two earlier runs did not
  record the index. On these three projects, then, a subscribe that said
  `SUBSCRIBED` was not proof the change stream was wired (n=1 per row; five
  projects, one run each). Lost versus late is not separated: the harness waits
  1.5 s (`sleep(1500)` in `lib/rt.ts`, a code constant, not a measured
  timing) after the second canary's event, and the first canary's event had
  not arrived by then.

## 2026-10-10 - RT02 (loss during a disconnect, heartbeat canary)

Artifact: `out/2026-10-10/run-2026-10-10T00-55-32-188Z.json`. Table `rt02_t`
(phase, seq, `updated_at default now()`), RLS off, anon subscriber, rows
written with the service key over PostgREST at 1 per second. The socket was
closed by the client with code 4000, so the server saw a clean close; this is
not a network partition.

- **RT02a, client reconnects after 30 s** (`reconnectAfterMs` fixed at 30 s):
  3 rows before the drop, 25 during, 3 after the rejoin. Received 3/3, **0/25**,
  3/3. Status log: `SUBSCRIBED`, then `CHANNEL_ERROR` (4.7 s from the start),
  then `SUBSCRIBED` (34.7 s from the start), a rejoin delay after the drop of
  (30.1 s). None of the 25 gap rows was delivered at or after the rejoin.
- **RT02b, manual `disconnect()` then `connect()` after 30 s**, 25 rows in
  between: the original channel was in state `joined` after `connect()` with
  no re-subscribe call, received 0 of the 25 gap rows and the 1 row inserted
  afterwards; a fresh channel on the same client received 0 of the 25 as well.
- **RT02c, heartbeat-row canary.** A second table's single row is updated every
  2 s (heartbeat) and 40 data rows are written at 1 per second; at t=10 s the
  socket is dropped and never reconnects on its own. The watcher declares the
  subscription stale after 6 s without a heartbeat event, tears the client
  down, subscribes a new one, then backfills with `updated_at > last_seen`
  over REST and merges by id. Measured: staleness was declared (4.8 s after the
  drop; the last heartbeat had arrived before the drop), the new subscription
  joined in 0.1 s, the backfill query returned in under 0.1 s; 9 rows live on
  the first channel, 26 on the second, 5 backfilled, 0 backfilled rows also seen
  live, **0 of 40 missing** after the union. The `>` boundary was not stressed:
  rows here have distinct `now()` values, so two rows committed with the same
  `updated_at` as `last_seen` is reasoned, not measured, as the case `>` would
  drop.
- Not measured: the blog's "With 100 subscribers watching a table, one INSERT generates 100 authorization queries"; a
  gap longer than 30 s; a server-side drop or a real network cut.

## 2026-10-10 - RT03 (Broadcast Replay)

Artifact: `out/2026-10-10/run-2026-10-10T00-55-32-188Z.json`. 26 messages sent
with `select realtime.send(jsonb_build_object('i', n), 'evt', topic, true)` as
separate autocommit statements (26 distinct `inserted_at` values; the
spacing between them was not recorded), policies allowing `authenticated` to select and insert on
`realtime.messages`, an authenticated user signed in on the client.

- **Cap (RT03b).** Docs: at most 25, private channels only. Measured, a fresh
  subscriber per `limit`, `since` before the first message: omitted gave **25**
  messages, `i` 2 to 26, ascending (the newest 25, message 1 not delivered);
  `limit: 10` gave `i` 17 to 26; `limit: 25` gave 25; `limit: 26` and `limit:
  100` gave 25 with no join error. Every replayed message carried
  `meta.replayed`.
- **`since` window (RT03c).** `since` = floor of the epoch milliseconds of
  message 13's `inserted_at`, and that plus one millisecond, both with `limit:
  25`: 13 messages, `i` 14 to 26. An unpublished dev-output iteration on a reused project (not in `out/`)
  returned 14 messages including 13 for the first value; the boundary at
  sub-millisecond resolution is not settled.
- **Public channel (RT03d).** supabase-js refuses at construction (`tried to
  use replay on public channel`). A raw WebSocket join with `private: false`
  and a replay config got `{"status":"error","response":{"reason":
  "UnableToReplayMessages: Replay is not allowed for public channels"}}` and 0
  broadcast frames. `realtime.send(..., private => false)` still wrote 1 row to
  `realtime.messages`.
- **Client-sent messages (RT03e).** 3 messages by WebSocket `send` and 3 by
  `httpSend` on a private topic, all acknowledged (`ok`, `success: true`): 0
  rows in `realtime.messages` for the topic and a later replay subscriber got
  0. Replay covered the database-sent messages only, as the docs say.
- **First private use of a fresh project (RT03-warm, RT04-warm).** Before the
  first Realtime connection `realtime.messages` was absent with 0 partitions
  (RT03 project) or present with 0 partitions (RT04 project); the first join
  answered after 187 and 171 milliseconds, and a partition for the current UTC
  day existed 5261 and 178 milliseconds later. In an earlier run whose artifact
  is `out/2026-10-10/run-2026-10-10T00-29-34-398Z.json` (the same modules on two
  other fresh projects, no wait for the partition) `realtime.send` persisted 0
  of 26 rows (RT03a) and the first private join answered `CHANNEL_ERROR
  (MissingPartition: Realtime was unable to find the expected messages
  partition)` (RT03b, RT04-setup). The modules now wait for the partition.
- Not measured: the 72-hour partition boundary and the "last 3 days" in the
  announcement (the docs text read here says at least 72 hours and at most 4 days);
  `since` older than the retention; ordering when two messages share an
  `inserted_at`.

## 2026-10-10 - RT04 (binary Broadcast)

Artifact: `out/2026-10-10/run-2026-10-10T00-55-32-188Z.json`. Private topic with
select and insert policies; two receivers signed in as the same user, one on the
current supabase-js and one on the old pinned client (RT04-setup records both
versions); 16-byte payload `00 01 02 03 7f 80 c8 fe ff 00 ff 00 10 20 40 80`,
plus a 4096-byte payload over WebSocket `Uint8Array`.

Claim: binary over WebSocket (`ArrayBuffer` or `ArrayBufferView`), REST
(`application/octet-stream`) and `realtime.send_binary(bytea)`; the changelog
names minimum client versions for WebSocket and `httpSend`, a minimum Realtime
server version, and says older clients drop binary silently.

| send path | current receiver | old receiver |
|---|---|---|
| WebSocket `send` with an `ArrayBuffer` | 1 event, `ArrayBuffer`, bytes equal | 0 events |
| WebSocket `send` with a `Uint8Array` (16 B and 4096 B) | 1 event, a JSON object keyed `"0"`..`"15"` (the typed array JSON-encoded), not binary | same JSON object |
| `httpSend` with a `Uint8Array` | 1 event, `ArrayBuffer`, bytes equal | 0 events |
| raw `POST` `application/octet-stream` | 1 event, `ArrayBuffer`, bytes equal | 0 events |
| `realtime.send_binary(bytea, ...)` | 1 event, `ArrayBuffer`, bytes equal | 0 events |
| JSON controls (WebSocket, `httpSend`, raw REST, `realtime.send`) | 1 event each, equal | 1 event each, equal |

- The old receiver saw nothing at all for binary, including no other event
  names, which is the silent drop. It joined and received JSON normally.
- **Where the docs and the run differ (RT04a).** A `Uint8Array` passed to
  WebSocket `send` on the current client arrived as the JSON-encoded object on
  both receivers; only an `ArrayBuffer` went binary. `httpSend` converted a
  `Uint8Array` correctly. The old client sending a `Uint8Array` by WebSocket
  or `httpSend` (RT04b) also produced the JSON-encoded object at the current
  receiver. The 4096-byte row is the `Uint8Array` case only; a 4096-byte
  `ArrayBuffer` was not sent.
- **Stored form (RT04d).** The database send left rows with `extension`
  `broadcast`, `payload` null and a 16-byte `binary_payload`.
- **RLS (RT04c).** Topic with no select policy: the join answered
  `CHANNEL_ERROR (Unauthorized: You do not have permissions to read from this
  Channel topic: rt04:denied)`; the anon key joining the policy-allowed topic:
  the same error. Select-only topic: WebSocket binary and JSON sends by the
  authenticated user errored, raw REST binary and JSON with the user token
  answered 403, with the anon key 403, and a raw REST binary send with the
  secret API key answered 202 and the reader got the binary event. A leftover
  permissive `with check (true)` policy from an earlier module on a reused
  project made the select-only topic writable in an unpublished iteration;
  policies OR together, and the module now drops every policy on
  `realtime.messages` first.
- Not measured: client versions between the two used (so the changelog's
  minimum versions are not located), the Realtime server version, binary on
  `realtime.send_binary(..., private => false)`, an `ArrayBuffer` larger than
  16 bytes over WebSocket, any size limit.

## 2026-10-26 - RT05 on 2XL (subscription bursts at 2000 and 5000 joins)

Artifact: `out/2026-10-26/run-2026-10-26T01-21-52-456Z.json` (15 results,
all `info`). Lab commit 353bfb7 plus the uncommitted `RT05_COMPUTE`,
`RT05_BOUNDS` and `RT05_BC_LEVELS` knobs. Run started 01:21:52 UTC and
finished 01:33:06 UTC. The project was not created by RT05: it was the
data-api-capacity DC13/DC14 project (created Small through `POST
/v1/projects`, ap-southeast-1, resized Small -> XL -> 2XL by DC13, then
DC14's `db_pool` arms left it at `db_pool` 200), reused through
`PVLAB_PEER_RT`, and deleted after this run (DELETE 200 at 01:42:50 UTC by
`lib/cleanup.ts` in data-api-capacity, list mode then showed none). Before
RT05 it had served DC13's three 100-join bursts on a different table.
Settings: `RT05_COMPUTE=ci_2xlarge` (RT05-setup read `max_connections` 380,
no resize needed), `RT05_LEVELS=2000,5000`, `RT05_POOLS=20`,
`RT05_BOUNDS=` (no over-range probes), `RT05_BC_LEVELS=5000`, two reps.
Shape per burst as in the 2026-10-22 section below.

- **Config as read (RT05a-read):** `connection_pool` 5,
  `postgres_changes_pool` null, `max_concurrent_users` 10000,
  `max_joins_per_second` 2500, `max_channels_per_client` 100 (the
  2026-10-22 Small project read `connection_pool` 2).
- **No failure of any class at either level, either pool.** Every burst
  joined every channel: `pc` at the default pool 2000 of 2000 and 5000 of
  5000 (two reps each), `pc` at `postgres_changes_pool` 20 the same, `bc`
  5000 of 5000 (two reps). No `Too many database timeouts`, no join error,
  no rate-limit reply, 2000 or 5000 of the sockets opened every time,
  `realtime.subscription` held the ready count on every `pc` row (not read
  on `bc` rows), `pg_postmaster_start_time` unchanged. On Small (2026-10-22)
  the default pool gave the timeout to 1421 and 1611 of 5000; on 2XL it gave
  it to 0 and 0. H1 (RT05c-2000, RT05c-5000) was therefore not exercised on
  2XL: `info`, [0,0] at both.
- **Pool connections:** `realtime_subscription_manager_pub` peaked at 7 on
  every default-pool row (Small: 4) and 20 on every pool-20 row;
  `realtime_connect` at 5 on every row.

| row | ready | join to ready p50 / p95 ms | fan-out p50 / p95 / max ms |
| --- | --- | --- | --- |
| default `pc` 2000 r1 | 2000/2000 | 2051 / 2938 | 612 / 825 / 836 |
| default `pc` 2000 r2 | 2000/2000 | 633 / 1192 | 628 / 840 / 1262 |
| default `pc` 5000 r1 | 5000/5000 | 1607 / 3005 | 1041 / 1458 / 1465 |
| default `pc` 5000 r2 | 5000/5000 | 1571 / 2987 | 1074 / 1480 / 1490 |
| default `bc` 5000 r1 | 5000/5000 | 639 / 1184 | 46 / 623 / 674 |
| default `bc` 5000 r2 | 5000/5000 | 689 / 1318 | 46 / 465 / 872 |
| pool 20 `pc` 2000 r1 | 2000/2000 | 2044 / 2937 | 647 / 848 / 852 |
| pool 20 `pc` 2000 r2 | 2000/2000 | 273 / 502 | 174 / 375 / 381 |
| pool 20 `pc` 5000 r1 | 5000/5000 | 632 / 1192 | 623 / 1029 / 1250 |
| pool 20 `pc` 5000 r2 | 5000/5000 | 641 / 1210 | 1289 / 2764 / 2828 |

- Join to ready at 5000, `pc`: default pool 1607 and 1571 ms p50, pool 20
  632 and 641 ms; on Small (2026-10-22) default 2964 and 2864 ms for the
  ready channels, pool 20 2038 and 2028 ms. The first burst at each config
  on 2XL (2000 r1, default and pool 20) was the slowest of its pair (2051
  and 2044 ms against 633 and 273 ms); why was not separated.
- Fan-out of one insert at 5000: `bc` p50 46 ms both reps, `pc` p50 1041 and
  1074 ms (default pool) and 623 and 1289 ms (pool 20). One local process
  received every frame, so its own scheduling is inside these figures, as on
  Small.
- Not measured on 2XL: a level that makes the default pool time out (none
  above 5000 was run), `postgres_changes_pool` 1, the over-range values, a
  project created at 2XL rather than resized to it, several channels per
  socket, more than one client address.

## 2026-10-22 - RT05 (subscription bursts: Postgres Changes pool, private Broadcast)

Artifact: `out/2026-10-22/run-2026-10-22T22-53-26-669Z.json` (1 pass, 4 fail).
The four `fail` rows are RT05c at 100, 500, 1000 and 2000 joins. RT05c grades
H1 (below), not joins: it compares the default `postgres_changes_pool` with
`postgres_changes_pool` 20, and at those four levels neither of those two
settings produced a timeout, so H1 was not exercised there; under those two
settings every channel at those levels joined except 27 in the project's
first burst (below). After
this run the module grades such rows `info` (`tests/rt05-subscription-burst.ts`,
the RT05c status line); the data is unchanged. Run started 2026-10-22 22:53:26
UTC and finished 2026-10-23 00:00:42 UTC. One project on the Pro organisation,
ap-southeast-1, resized to Small before the first burst (RT05-setup read
`max_connections` 90, the Small figure in compute-disk D01), Postgres 17.11.
The module deleted it (HTTP 200 in the local run log, not in `out/`); a `GET
/v1/projects` afterwards listed no `rt-*` project.

Claims measured against: the Realtime settings page
(https://supabase.com/docs/guides/realtime/settings, "Postgres Changes
connection pool size", default 2, range 1 to 20, "Too low: subscription
creation times out during bursts. Clients receive a `postgres_changes` system
error with `Too many database timeouts` and retry after 5 to 10 seconds."), the
limits page (https://supabase.com/docs/guides/realtime/limits) and the Postgres
Changes page's single-thread, per-subscriber authorisation note. The two
hypotheses: H1, a burst at the default `postgres_changes_pool` gets `Too many
database timeouts` and the same burst at `postgres_changes_pool` 20 gets none;
H2, private Broadcast fed by a database trigger joins every channel at every
burst size.

Shape, the same for every burst row: 10 Auth users, all members of one tenant
in `rt05_members`; table `rt05_items` with a select policy for `authenticated`
that checks membership through `(select auth.uid())`; an AFTER INSERT trigger
on it calling `realtime.send(..., private => true)` on topic
`rt05:tenant:<tenant>`, and a `realtime.messages` select policy on the same
membership. N WebSockets from one local process (anon key in the URL), opened
at 100 per second, one channel each, joined with a user session token
(round-robin over the 10 users); then all N `phx_join` frames sent in one loop
with no pacing (how long the loop took was not recorded). The client is raw
protocol and never rejoins or retries, so each outcome below is the server's
first answer to one join. A Postgres Changes channel (`pc`) counts as ready on
`system {extension: postgres_changes, status: ok}`; a private Broadcast channel
(`bc`) on the `phx_reply` ok. After the channels settle, canary inserts every
2 s until one arrives, then one measured insert; fan-out latency is from that
insert's return on the orchestrator to each channel's receipt, on the same
clock. Two reps per burst row, except the two over-range probes
(RT05b-bound21 and RT05b-bound100, 500 joins, one rep each).

- **Config as created (RT05a-read).** `postgres_changes_pool` null,
  `connection_pool` 2, `max_concurrent_users` 10000, `max_joins_per_second`
  2500, `max_channels_per_client` 100. The limits page's Pro column says 500
  concurrent connections and 500 joins per second; this project read the
  values in the limits page's "Pro (no spend cap)" and Team columns (10000 and
  2500). Which of those applies to this organisation (its spend-cap state) was
  not read. Because 5000 fitted under 10000, the module did not PATCH
  `max_concurrent_users`.
- **Pool connections seen.** Realtime's connections were sampled from
  `pg_stat_activity` once a second while each burst settled. The ones named
  `realtime_subscription_manager_pub` peaked at 4 on every default-config row
  but the first (8), and at 1, 20, 21 and 81 with `postgres_changes_pool` set
  to 1, 20, 21 and 100. That name tracking the setting is the basis for reading
  it as the Postgres Changes pool. With the setting null it held 4 of those
  connections where the docs give a default of 2; explicit settings from 2 to
  19 were not tested. **Correction 2026-10-26:** "the docs" here is the
  settings page's default of 2. The concepts page's table of default pool
  sizes (https://supabase.com/docs/guides/realtime/concepts, "Subscription
  management") gives 4 for Small, which is what was measured; DC13 in
  data-api-capacity read 4 on Small and 7 on XL and 2XL, the table's figures.
- **H1 held at 5000 joins and at no lower level.** Default config: 1421 of 5000
  and 1611 of 5000 channels got `system` `{:error, "Too many database
  timeouts"}` (`pc_error`), and `realtime.subscription` held 3579 and 3389
  rows, the ready count. 500, 1000 and 2000 joins: every channel ready, both
  reps. 100 joins: rep 2 100 of 100; rep 1 73 of 100, the project's first burst
  (next bullet), with no timeouts. With `postgres_changes_pool` 20: every
  channel ready at every level, including 5000 of 5000 in both reps
  (RT05c-5000 pass). With `postgres_changes_pool` 1 the timeouts started at a
  lower level: 1234 and 1202 of 2000, 3858 and 3829 of 5000; 1000 joins and
  below all ready. Whether a channel that got the timeout would have recovered
  through the retry the settings page describes was not measured.
- **No other failure class appeared**, apart from the first burst on the new
  project: 100 joins, 26 `join_error` `UnableToConnectToProject` and 1
  `phx_error`; the second rep 100 of 100. No rate-limit reply
  (`ClientJoinRateLimitReached`, `ConnectionRateLimitReached`,
  `too_many_joins`), no socket failure (5000 of 5000 opened every time), no
  `no_reply`. `pg_postmaster_start_time` did not change across any burst.
- **Join to ready, p50 / p95.** At 5000: default `pc` 2964 / 5690 and 2864 /
  5688 ms (ready channels only), `postgres_changes_pool` 20 `pc` 2038 / 3863
  and 2028 / 3860 ms, `bc` (default config) 1730 / 3266 and 2067 / 3646 ms. At
  1000: default `pc` 825 / 1490 and 730 / 1380 ms, `postgres_changes_pool` 1
  `pc` 2600 / 4872 and 2595 / 4937 ms, `postgres_changes_pool` 20 `pc` 422 /
  798 and 426 / 779 ms, `bc` (default config) 374 / 668 and 376 / 679 ms.
- **H2 held: private Broadcast joined every channel at every level** (100 to
  5000, both reps, no error; `bc` ran at the default config only), and every
  ready channel of both kinds received the measured insert (delivered equals
  ready on all 42 burst rows).
- **Fan-out of one insert, p50 / p95 / max ms.** `bc` (default config): 6/7/7
  and 4/6/6 at 100; 9/14/15 and 9/11/11 at 500; 14/225/226 and 17/226/227 at
  1000; 30/442/652 and 18/234/237 at 2000; 234/877/1771 and 235/874/887 at
  5000. `pc`, default config: 375/376/376 (73 ready) and 463/465/465 at 100;
  572/575/581 and 613/616/864 at 500; 209/427/428 and 678/891/892 at 1000;
  483/693/700 and 873/1294/1299 at 2000; 909/1338/1760 (3579 ready) and
  936/1352/1358 (3389 ready) at 5000. `pc`, `postgres_changes_pool` 20:
  45/46/46 and 512/513/513 at 100; 1286/1701/1709 and 1270/1457/1688 at 5000
  (5000 of 5000). One process received every frame, so at 5000 sockets the
  client's own scheduling is inside both kinds' figures; that share was not
  separated.
- **The pool's upper bound is not enforced at the documented 20.** PATCH
  `postgres_changes_pool` 21 and 100 both answered 204 and read back (the
  OpenAPI schema gives 1 to 100). After a 500-join burst with
  `postgres_changes_pool` 21: 30 client backends of `max_connections` 90, and
  a Management API query answered 201. After a 500-join burst with
  `postgres_changes_pool` 100: `realtime_subscription_manager_pub` peaked at
  81 during the burst, client backends afterwards were 90 of 90, and a
  Management API query answered `503 Failed to run sql query: FATAL: 53300:
  sorry, too many clients already` (RT05a-bound100-conns).
- Not measured: whether a channel that got `Too many database timeouts`
  recovers through the documented retry or needs a rejoin (the client never
  retries, and the module stops watching once every channel has settled);
  several channels per socket; `filter=` subscriptions; compute above Small;
  joins from more than one client address; how the platform counts joins per
  second against the 2500 read here; explicit `postgres_changes_pool` values
  from 2 to 19; any `connection_pool` (the Realtime authorisation pool) other
  than 2.

Unpublished dev iterations the same day, all on one reused dev project, a
different project from the artifact's (nothing from them is in `out/`): the
orchestrator's pooler session was terminated with `57P01` (administrator
command) shortly after the Small resize and the unhandled error killed the
run, so the module reconnects now and records `postmaster_restarted`; the
measured insert picked its tenant with `limit 1` and hit an earlier run's
tenant, so neither kind received it (0 of N), and the insert now names the
tenant; re-issuing user tokens before every burst ended one iteration with a
failed password grant, so tokens are re-issued every 40 minutes; one iteration
began while another still had `postgres_changes_pool` 21 set and met `53300`
at setup, two runs on one project, so not counted. By the local shell clock
(not in `out/`), the dev project was healthy by 22:39 UTC and deleted at 22:53
UTC on 2026-10-22.

**Host sleep audit (2026-10-26, #234): no figure in this section is
affected.** Six sleeps of the orchestrator Mac, 1142 s in all (23:17:28 to
23:52:48 UTC), fell inside this run's wall span; walking the module across
them lands 11 s from `finishedAt`
(`../platform-downtime/out/2026-10-26/host-sleep/overlap.txt`). RT05 is one
module, so the tool cannot place single rows, but every row's timings are
wall-clock (`Date.now()` in `lib/burst.ts`) and none holds a sleep of 100 to
262 s: across the 42 burst rows the longest burst wall time was 7176 ms,
join to ready 6208 ms, canary wait 1595 ms, fan-out 1771 ms and teardown
18376 ms. Every channel not ready on any row has a server reply
(`Too many database timeouts`, or the first burst's 26 join errors and 1
`phx_error`), so no socket went quiet across a sleep. The sleeps fell
between bursts. One teardown (pool 20, 500 joins, r1) read -1, no zero
`realtime.subscription` count within its 90 s wall-clock wait, which a
sleep in teardown would also give; teardown is not quoted above.

## 2026-10-28 - RT06 (filtered vs unfiltered Postgres Changes at 5000 joins, per-user private Broadcast)

Question: an app gives each user a notification feed. A load test put 5000
clients on one shared public topic, each with an unfiltered INSERT binding
on an RLS-protected notifications table (shape A); the app gives each user
its own channel with one INSERT binding filtered by `user_id=eq.<uid>`
(shape B). Does shape A measure the app's join cost, what does each shape
cost per inserted row, and what does private per-user Broadcast cost the
database per message?

Claims measured against: the Postgres Changes page
(https://supabase.com/docs/guides/realtime/postgres-changes, "Postgres
Changes authorizes every event against each subscriber. When you make a
single change to a table with 100 subscribed users, Realtime performs 100
authorization checks"), and the authorization page
(https://supabase.com/docs/guides/realtime/authorization, "Client access
policies are cached for the duration of the connection. Your database is
not queried for every Channel message.").

Artifacts, three projects, each created and deleted by RT06 (lab commit
21c54ae plus the uncommitted RT06 module):

| run | artifact | compute at creation | shape reps | Broadcast send reps |
| --- | --- | --- | --- | --- |
| S1 | `out/2026-10-28/run-2026-10-28T08-30-00-876Z.json` | Small | 2 per shape | 2 per rate |
| L | `out/2026-10-28/run-2026-10-28T08-45-04-130Z.json` | Large | 2 per shape | 2 per rate |
| S2 | `out/2026-10-28/run-2026-10-28T09-01-27-519Z.json` | Small | 1 per shape | 1 per rate |

S1 ran 08:30:00 to 08:44:08 UTC, L 08:45:04 to 09:01:15, S2 09:01:27 to
09:10:38. Each project was created with `desired_instance_size` (S1 and S2
`small`, L `large`; `max_connections` read 90 and 160), not resized. Two
unpublished dev runs at 200 and 300 clients came first (projects deleted,
HTTP 200 in the local log). A `GET /v1/projects` at 09:10 UTC listed no `rt-*`
project. S2 exists because S1's node CPU read -1 on every row (the module
computed each window before the metrics endpoint's cached snapshot had moved
past it; fixed before L and S2 by an `RT06-cpu` row written at the end).

Setup, the same on all three (RT06-setup): Realtime config as created,
`postgres_changes_pool` null, `connection_pool` 5, `max_concurrent_users`
10000, `max_joins_per_second` 2500. 5000 users inserted into `auth.users`
with one SQL statement (544, 383 and 548 ms). Access tokens minted on the
orchestrator as HS256 under the legacy JWT secret from `GET
/v1/projects/{ref}/postgrest`, `sub` = the user id, `role` and `aud`
`authenticated`. RT06-tokens passed on all three: a minted token and a
password-grant session token each joined a filtered binding and received
their own row and not the other's. Table `rt06_notifications` with RLS
`using (user_id = (select auth.uid()))` for `authenticated`, an index on
`user_id`. Raw protocol frames (`lib/peruser.ts`): one WebSocket per user,
one channel per socket, sockets opened at 100 per second, then all 5000
joins sent at once. Shape A topic `rt06-shared` for every client; shape B
topic `rt06-n:<uid>` with `filter` `user_id=eq.<uid>`. Both shapes: one
`INSERT` binding on `public.rt06_notifications`, `private: false`.

Database cost is pg_stat_statements' `total_exec_time` delta over the phase
for statements not run by the module's own `postgres` sessions; every such
statement quoted below ran as `supabase_admin`. Node CPU is the metrics
endpoint's `node_cpu_seconds_total` (2 CPUs reported on Small and on Large),
whose snapshot moved about once a minute, so a phase's figure is the busy
share across one or two whole snapshot intervals: coarse, and it includes
socket opening, delivery and teardown.

### Joins (RT06b)

| run, row | ready of 5000 | `Too many database timeouts` | join to ready p50 / p95 ms | first join to last settled ms | subscription statement calls / ms |
| --- | --- | --- | --- | --- | --- |
| S1 A r1 | 5000 | 0 | 2939 / 5591 | 5944 | 5000 / 5180 |
| S1 B r1 | 4916 | 84 | 3028 / 5706 | 6063 | 4916 / 5750 |
| S1 A r2 | 5000 | 0 | 2877 / 5391 | 5707 | 5000 / 4841 |
| S1 B r2 | 4782 | 218 | 3027 / 5690 | 6033 | 4782 / 5828 |
| S2 A r1 | 3380 | 1620 | 2964 / 5716 | 6269 | 3380 / 3856 |
| S2 B r1 | 3279 | 1721 | 3085 / 5703 | 6480 | 3279 / 4345 |
| L A r1 | 5000 | 0 | 2802 / 5285 | 5597 | 2471 + 2529 / 1537 + 1526 |
| L B r1 | 5000 | 0 | 2955 / 5550 | 5909 | 5000 / 3764 |
| L A r2 | 5000 | 0 | 2685 / 5227 | 5548 | 5000 / 3131 |
| L B r2 | 5000 | 0 | 2931 / 5496 | 5837 | 5000 / 3572 |

- The only failure class was `pc_error` `{:error, "Too many database
  timeouts"}`, and only on Small. It hit both shapes and followed the
  project more than the shape: on S1 shape A had 0 and 0 and shape B 84
  and 218; on S2 shape A had 1620 and shape B 1721. Large had none in four
  bursts. No join error, socket failure or rate-limit reply on any row;
  5000 of 5000 sockets opened every time.
- "Subscription statement" is the one `supabase_admin` statement that
  starts `with candidates as ( select pub.schemaname, pub.tablename from
  pg_publication_tables pub ...`, run once per ready channel (plus `BEGIN`
  and `COMMIT`). Its call count equalled the ready count on every row, so
  a channel that got the timeout left no subscription statement in
  pg_stat_statements (L A r1 split it over two query ids). Per ready
  channel (derived, ms over calls): shape A 0.97 and 1.04 ms against shape
  B 1.17 and 1.22 ms on S1, 1.14 against 1.33 ms on S2, 0.61 and 0.63
  against 0.71 and 0.75 ms on L. The filtered binding's join took 13 to 26
  per cent more database time per channel than the unfiltered one on each
  project and rep pair; join to ready p50 was 89 to 246 ms higher for shape
  B in each pair.
- `realtime.subscription` held one row per ready channel in both shapes:
  shape A 1 distinct `filters` value, shape B one per channel.
  `realtime_subscription_manager_pub` peaked at 4 connections on every row,
  Small and Large.
- Teardown (every socket closed until `realtime.subscription` read 0):
  14197 to 18442 ms on S1, 16257 and 16364 ms on S2, 4214 to 6177 ms on L.

### Delivery of 20 rows (RT06b)

After a canary row had reached its owner (1 canary on every row), 20 rows
were inserted in one statement, one each for 20 ready clients spread over
the fleet. "WAL statement" is the `supabase_admin` statement starting
`SELECT wal->>$5 as type, wal->>$6 as schema, ...` (the Postgres Changes
poll), its pg_stat_statements delta over the delivery window.

| run, row | delivered to owner | misdelivered | latency p50 / p95 ms | WAL statement calls / ms |
| --- | --- | --- | --- | --- |
| S1 A r1 | 20 of 20 | 0 | 9486 / 9490 | 7 / 9332 |
| S1 B r1 | 20 of 20 | 0 | 7966 / 7967 | 8 / 7862 |
| S1 A r2 | 20 of 20 | 0 | 9851 / 9853 | 8 / 9482 |
| S1 B r2 | 20 of 20 | 0 | 7839 / 7843 | 8 / 7599 |
| S2 A r1 | 20 of 20 | 0 | 7256 / 7259 | 7 / 7273 |
| S2 B r1 | 20 of 20 | 0 | 6666 / 6667 | 7 / 6418 |
| L A r1 | 20 of 20 | 0 | 5841 / 5843 | 8 / 5514 |
| L B r1 | 20 of 20 | 0 | 4796 / 4797 | 9 / 4409 |
| L A r2 | 20 of 20 | 0 | 5380 / 5383 | 8 / 5414 |
| L B r2 | 20 of 20 | 0 | 4583 / 4592 | 8 / 4380 |

- Both shapes delivered each row to its owner and to no one else: 20
  clients received a row, 0 duplicates, 0 channel errors after ready. Under
  shape A that is the RLS policy at work, since every client held an
  unfiltered binding on the same table.
- Latency is from the INSERT's return on the orchestrator to arrival. The
  20 rows arrived together (p50 and p95 within 9 ms of each other).
- The WAL statement's time over the window covers 20 rows plus that
  window's empty polls. Shape B's was 0.80 to 0.88 of shape A's in each
  project and rep pair (derived). Inference, not separated by this run: the
  per-row cost scales with the 5000 subscriptions in both shapes, and the
  `user_id=eq` filter trims it by 12 to 20 per cent instead of reducing it to
  the one matching subscriber. The run does not show where inside the
  statement the filter is applied.
- Node CPU (RT06-cpu, coarse, whole burst): L shape A 12.6 and 12.4 per
  cent, shape B 6.8 and 8.6; S2 shape A 14.8, shape B 12.7. S1 not read.

### Private per-user Broadcast (RT06c)

5000 private channels, topic `user:<uid>`, one per user. The
`realtime.messages` select policy for `authenticated`:
`extension = 'broadcast' and (select realtime.topic()) = 'user:' || (select
auth.uid())::text and public.rt06_policy_hit()`, the last a volatile
function that calls `nextval` on a sequence (not rolled back with the
authorisation transaction), so the sequence counts policy evaluations.
Sends: `public.rt06_send_batch(jsonb)`, a plpgsql loop calling
`realtime.send(payload, 'note', 'user:<uid>', true)` per message, issued
every 50 ms with that tick's messages on up to 4 pooler sessions, each
message to the next ready user in turn, for 60 s.

| run | ready of 5000 | join to ready p50 / p95 ms | policy evaluations during joins | `realtime.authorize` statement calls / ms |
| --- | --- | --- | --- | --- |
| S1 | 5000 | 905 / 1683 | 5000 | 5000 / 2363 |
| L | 5000 | 648 / 1220 | 5000 | 5000 / 1612 |
| S2 | 5000 | 981 / 1825 | 5000 | 5000 / 2395 |

| run, rate, rep | sent | delivered to the intended client | latency p50 / p95 / max ms | send statement ms per message | policy evaluations during sends |
| --- | --- | --- | --- | --- | --- |
| S1 50/s r1 | 2998 | 2998 | 14 / 20 / 357 | 0.193 | 0 |
| S1 200/s r1 | 11990 | 11990 | 16 / 23 / 306 | 0.134 | 0 |
| S1 50/s r2 | 2999 | 2999 | 14 / 20 / 229 | 0.2 | 0 |
| S1 200/s r2 | 11999 | 11999 | 16 / 21 / 515 | 0.142 | 0 |
| S2 50/s r1 | 2997 | 2997 | 14 / 19 / 337 | 0.24 | 0 |
| S2 200/s r1 | 11995 | 11995 | 17 / 22 / 242 | 0.161 | 0 |
| L 50/s r1 | 2999 | 2999 | 13 / 18 / 374 | 0.148 | 0 |
| L 200/s r1 | 11998 | 11998 | 14 / 19 / 481 | 0.09 | 0 |
| L 50/s r2 | 2999 | 2999 | 12 / 17 / 91 | 0.147 | 0 |
| L 200/s r2 | 11994 | 11994 | 14 / 20 / 349 | 0.091 | 0 |

- Authorisation ran once per join and not per message: 5000 policy
  evaluations for 5000 joins on every project, one `realtime.authorize` call
  per join (0.32 to 0.48 ms each, derived), and 0 evaluations during each
  of the ten send phases. This agrees with the authorization page.
- Every message reached its user's channel, none another channel; no send
  error, no channel error or close. Latency is from the batch being issued
  on the orchestrator to arrival there, so it includes the pooler round trip.
- Database cost per message is the send statement's pg_stat_statements time
  divided by messages. It fell at 200 per second, where each statement
  carried about four times as many messages; a statement per message (or a
  trigger per row) was not run. The `supabase_admin` statement time in the
  same windows was the Postgres Changes poll (127 to 130 calls per phase),
  not per message.
- `realtime.messages` grew by one row per message (S1 1146880 to 13246464
  bytes over 5 partitions across its four phases; L 1155072 to 13205504),
  about 404 and 402 bytes per row for a payload of a key and a timestamp
  (derived).
- Node CPU (coarse): L 2.7, 3.7, 3.3 and 2.4 per cent; S2 4.6 and 2.6 per
  cent. They do not rise with the send rate: at this resolution the sends
  are not separable from the idle baseline.

### Not run

A permissive policy under shape A (every client receiving every row); a
`postgres_changes_pool` other than as created; what a timed-out client does
next (the raw client never retries); more than one client address; Realtime's
own CPU; a statement or trigger per message; payloads above a few dozen
bytes; sizes other than Small and Large.

## 2026-12-17 - LW16 Realtime lane (RT07, RT08, RT10, RT11, RT12, RT14)

Run 2026-12-17 local time (the artifacts are stamped 2026-12-16T22:49 to
23:06 UTC and sit in `out/2026-12-16/`). Unlike the entries above these
projects were created in the Team-plan lab org, ap-southeast-1, default
compute, from the same local vantage; one throwaway project per module,
deleted by the module (every `lifecycle` row shows HTTP 200). Client for every
arm: supabase-js 2.120.1 with realtime-js 2.120.1 (`supabase-js-gl`);
RT08 also drives the pinned supabase-js 2.90.0. Every count is n=1 on one
project. Claims come from the Broadcast page
(https://supabase.com/docs/guides/realtime/broadcast, Replay and Store
messages sections) and the Replay GA post
(https://supabase.com/blog/realtime-replay-generally-available). RT09
(retention, two-phase; started 2026-12-16 22:47:22 UTC on a kept Team-org
project, results due by 2026-12-20, work-supabase-lab#405) and RT13 (billing
meter, dashboard only, not run) are not in this entry.

Artifacts (redacted, `.facts.md` beside each), all in `out/2026-12-16/`:
RT08 `run-2026-12-16T22-49-51-069Z`, RT07 `run-2026-12-16T22-49-59-961Z`,
RT11 `run-2026-12-16T22-56-32-521Z`, RT14 `run-2026-12-16T22-57-33-996Z`,
RT12 `run-2026-12-16T22-59-09-530Z`, RT10 `run-2026-12-16T22-59-38-774Z`.

Module bugs against platform findings. One module bug, in RT08: the first run
(2026-12-16, not published) read the live receiver's count after a fixed 2.5 s
and several messages the receiver did get were counted 0 (they were in its final
list); the rest of that run agreed with the one below. The module now polls up
to 8 s for the first arrival and re-checks, at the end of each variant, every
tag that read 0. In the published run all 37 cases where the receiver got the message saw it on the
first poll (0 to 1 ms after the row check) and the end-of-variant re-check found
no late arrival in either variant. I did not find what made the first run's reads
late (a slower first run is a guess; not tested). RT10 got one added variant (c4,
below) after its first run; that run's other rows are unchanged in the rerun.
Everything else below is a platform measurement.

### RT08 - `persist` on WebSocket send, httpSend and REST

Claim: a client or REST message with `persist` is stored when an insert policy
allows the extension `persistence`; with only `broadcast` allowed it is
delivered but not stored; `ack: true` returns an error code; REST answers 422 on
a public channel or a bad ttl; the batch endpoint ignores `persist`.
Verdict: confirmed; the observations marked below are not in the docs text.
Policy A = insert check `extension in ('broadcast','persistence')`,
policy B = `extension = 'broadcast'`; select true on both.

- Under A, `persist: true` stored 1 row for WebSocket `send`, `httpSend` and
  REST (`ok`, `{"success":true}`, HTTP 202), also `ttl` 5, 1, 259200 and
  `"60"` (a string, accepted: `expires_at - inserted_at` 59.999 s). Stored
  `expires_at - inserted_at` was 259199.999 s for `true` and 4.9995, 0.9999 s
  for ttl 5 and 1 (to within 1 ms below the value). `ack: false` with
  `persist: true` stored too (the call returned in 1 ms). Observation: the stored `extension` column reads `broadcast` on every stored
  row, never `persistence`; the policy sees `persistence` for the check only.
- Invalid ttl: WebSocket `send` with ttl 0, 259201, 1.5 or -1 returned
  `persistence_invalid_ttl`, stored 0 rows and delivered 0 (the docs say the
  last part: invalid ttl blocks delivery); `ack: false` with ttl 0 returned `ok`
  and also delivered 0. `httpSend` ttl 0 and 259201 returned `{"success":false,
  "error":"persist ttl must be a positive integer of seconds from 1 to
  259200"}`; the REST endpoint answered HTTP 422 with the same message for ttl
  0, 259201, 1.5 and `abc`. `persist=false` and no `persist` returned ok, stored
  0 and delivered (control: 3 WebSocket sends and 3 `httpSend` without `persist`,
  6 of 6 delivered, 0 rows, as RT03e).
- Policy B: `persist: true` and every valid ttl returned `persistence_unauthorized`
  on `ack: true`, stored 0 rows, and the live receiver still got the message
  (5 of 5 valid-ttl sends delivered). `httpSend` and REST with `persist` under
  B returned success/202, stored 0 rows and delivered: those two callers are told nothing when the policy refuses storage (the
  WebSocket `ack: true` path returns a code). `ack: false` under B returned `ok`, stored 0,
  delivered.
- Public channel and REST: REST `persist=true` with `private=false` or with no
  `private` returned 422 `{"errors":{"persist":["can only be used on private
  channels"]}}`; `httpSend` on a public channel returned `success:false`, "cannot
  store a message on a public channel"; a WebSocket `send` with `persist` on a
  public channel returned `error`. In none of the three was the message
  delivered (0 live).
- Batch endpoint: `persist` as a query parameter, as a field on the message and
  both returned 202, stored 0 rows, delivered 1 (ignored, as documented).
- Protocol 1.0.0 (`vsn: "1.0.0"`): `send` returned `error` with the client
  warning "Realtime send() cannot store a message with protocol 1.0.0. Use
  httpSend() or connect with vsn 2.0.0." and delivered 0. A `send` on a channel
  never subscribed returned `error` ("fell back to REST and cannot store this
  message"), delivered 0.
- supabase-js 2.90.0 (no `persist` support in its `send`): `send` with
  `persist: true` returned `ok`, stored 0 rows, delivered 1 (the field was
  ignored; delivery without storage and no error).
- Replay after variant A: a fresh subscriber with `since` at the start and
  `limit` 100 got 5 messages (`ws-true`, `ws-ttlmax`, `wsnoack-true`,
  `http-true`, `rest-true`) while the table held 10 rows. The 5 missing are the
  rows with a ttl of 60 s or less (ttl 5, 1, `"60"`, `httpSend` 60, REST 60),
  whose `expires_at` had passed when the subscriber joined; their rows stay in
  the table (see RT09, run by another session, for ttl against retention).
  Variant B replayed 0, table 0.
- Not measured: `persistence_rate_limit` (RT12), `persistence_timeout` (needs a
  slow database), the dashboard.

### RT07 - Replay at the GA ceilings (re-run of RT03)

Claim: `limit` 1 to 100, default 25, the newest N oldest first; messages in one
transaction keep send order. Verdict: confirmed for the range; differs from RT03
(2026-10-10) on `limit` 26 and on the over-range values. 120 database-sent
messages, `since` before the first.

- `limit` omitted, `null` or `replay: {}` (no limit): 25 messages, ids 96 to 120.
  `limit` 1: 1 (id 120). 25: 25. **100: 100 (ids 21 to 120). 101 and 1000: 100,
  no error, clamped.** `limit` 26: **26 messages (ids 95 to 120)**; RT03b (the
  same call at the 25 cap) returned 25. Replayed messages all carry
  `meta.replayed`.
- Out of range: `limit` 0 and -1 each returned 1 message (id 120), no error: they
  are coerced, not refused. `limit` `"25"` (string) and 1.5 returned
  `CHANNEL_ERROR(UnableToReplayMessages: Replay params are not valid)` with 0
  messages (same on a raw WebSocket join, 0 broadcast frames).
- `since`: missing returned the newest 10 (with `limit` 10); a string value
  errored with the same "Replay params are not valid"; a future `since` returned
  0 with status ok; `since: 0` and a `since` in seconds (about 1.8e9, read as
  milliseconds in January 1970) both returned the newest 10.
- Order: 50 messages sent in 5 transactions of 10 gave 50 distinct
  `inserted_at` values (so one timestamp per message, not per transaction); three
  fresh subscribers each got ids 1 to 50 ascending and equal to the send order.
- `since` boundary (settles RT03c's open point): for messages 30, 60 and 90
  (microsecond remainders of `inserted_at` 886, 537, 819) a `since` equal to the
  floor of its milliseconds, and one millisecond less, returned the message;
  one millisecond more excluded it, on three subscribers each. `since` is compared
  inclusively against `inserted_at`.

### RT10 - Replay and Broadcast authorization policies

Claim: the select policy that lets a user join also lets them replay; storing
needs an insert policy that allows `persistence`; a revoked user keeps receiving
until the token expires. Verdict: confirmed; the open question (does replay
apply a policy per stored row) is answered: no, the policy is evaluated at the
join. Principals: U1 (tenant a), U2 (tenant b), an anonymous-sign-in user (role
`authenticated`, `is_anonymous` true), the anon-key client. 6 stored rows on
`room:1` (tenant alternating a, b), 3 on `room:2`; each cell is a fresh join with
`replay {since, limit 100}`.

- No policy: every principal refused on both rooms (`Unauthorized: You do not
  have permissions to read from this Channel topic`). `select ... topic =
  'room:1'` `to authenticated`: U1, U2 and the anonymous user got 6 of 6 on
  `room:1`; all refused on `room:2`; the anon-key client refused on both.
- Payload predicate (`payload->>'tenant'` = the JWT's `user_metadata.tenant`):
  every principal, including the tenant-a user, was refused at the join on both
  rooms: the join check runs the policy with no stored row, so a predicate on
  the payload fails it. A predicate that the join passes and tenant-b rows fail
  (`payload->>'tenant' is distinct from 'b'`, variant c4, added for this) returned
  all 6 to U1, U2 and the anonymous user, including the three tenant-b rows to
  everyone: the policy is not applied per stored row. `extension = 'broadcast'`
  returned 6 (all rows are broadcast); `extension = 'persistence'` refused every
  principal at the join.
- `to anon` only: the anon-key client in, authenticated users out. Excluding
  `is_anonymous` (policy `... ::boolean is not true`): U1 and U2 got 6 on
  `room:1` and 3 on `room:2`, the anonymous user was refused.
- Revocation: with U1 connected (6 replayed), dropping every policy and then
  sending a database message: U1 received it (1 of 1, the still-connected channel
  is not re-authorised per message, consistent with RT06c); a new join by U1 was
  refused.
- Insert policies, WebSocket `send` with `persist: true`, `ack: true`, live
  receiver U2: broadcast only: `persistence_unauthorized`, 0 rows stored, delivered
  (1). Both extensions: `ok`, 1 row, delivered; the anonymous user the same (it is
  `authenticated`). Policy excluding `is_anonymous`: the anonymous user got
  `unauthorized` (not `persistence_unauthorized`), 0 rows and delivered 0: the
  whole send is refused, unlike under the broadcast-only policy; without `persist` it got `error` (0 delivered); U1
  `ok`, stored. `to anon` insert policy: the anon-key client `ok`, stored and
  delivered; U1 (no authenticated insert policy) `unauthorized`, 0 rows, delivered 0. The
  per-case replay counts in the artifact (rows labelled 99 and 500) include
  earlier cases' rows; only the stored-row and delivery columns are used here.

### RT11 - Moderation by SQL

Claim: deleting a row in `realtime.messages` removes the message from later
replay; updating the `payload` of a JSON message edits it. Verdict: confirmed
as `postgres`; blocked for `authenticated` (no DELETE privilege). Seven messages
(5 persisted by `send`, 2 by `realtime.send`).

- Table owner `supabase_realtime_admin`, RLS on, not forced; `postgres` holds
  DELETE and UPDATE, `authenticated` holds SELECT, INSERT and UPDATE but not DELETE.
- As `postgres`: `delete` of message 2 (1 row) and `update payload || {...}` of
  message 4 (persisted) and message 6 (database-sent) (1 row each); a fresh
  replay returned ids 1,3,4,5,6,7 (2 gone) with the edited payloads on 4 and 6. A
  client already connected before the change received 0 messages from the
  moderation (history only changes for later joiners).
- As `authenticated`: with no update policy the update matched 0 rows
  (rowCount 0, no error); `delete` returned `permission denied for table
  messages` with or without a delete policy (the privilege is missing, so the
  policy never runs); with an update policy the update changed 1 row.
- `expires_at` into the past (set as `postgres`): on a persisted row it dropped
  the row from replay while the other persisted row stayed; on a database-sent
  row (no `expires_at`) the update returned rowCount 1 and the row dropped from
  replay too, so setting `expires_at` is a third way to hide a message.

### RT14 - Replay on reconnect

Claim: the client re-sends the same `since` on rejoin so it receives messages it
already has; at most `limit` of the newest come back. Compare RT02 (Postgres
Changes recovered 0 of 25). Verdict: confirmed. Socket closed with code 4000
(the RT02 method), `reconnectAfterMs` fixed at 8 s (rejoin after 7.3 to 7.8 s);
a second client sent the gap with `persist: true`, 5 messages live before the drop.

- S1 limit 10, gap 25: 10 arrived, ids 21 to 30, all `replayed`, 15 of the 25
  missed (6 to 20 never delivered), 0 duplicates of the 5 seen (the limit was
  filled by newer ones), ascending.
- S2 limit 100, gap 25: 30 arrived, ids 1 to 30: 25 of 25 missed ones recovered
  and the 5 already seen again (5 duplicates). A second drop with gap 3: 33
  arrived, all 30 earlier messages again plus 3 new (the `since` is the original
  start, not advanced).
- S3 limit 10, gap 3: 8 arrived (1 to 8), 5 duplicates. S4 limit 100, no gap: the
  5 seen messages arrived again (5 duplicates, 0 new). S5 limit 100, gap 5, manual
  `disconnect()` then `connect()`: 10 arrived (1 to 10) after 252 ms, 5 duplicates.
- Reading the channel's `since` from the client object returned nothing usable
  (`n/a` before and after); that it is not advanced is inferred from the arrivals.
  The gap messages were client-sent with `persist`; database-sent ones were not
  run.

### RT12 - Persist load, rate cap, payload size

Claim: Realtime caps stored messages per connection per second, writes in
batches, and `PersistenceLimitReached` appears in logs; payload up to 3000 KB on
Pro and Team. Verdict: the cap exists and returns `persistence_rate_limit`; its
value is not a single per-second number in this data; the log line was not
observed (blocked); the payload ceiling is confirmed at 3000 KB. One sender
connection, `persist: true`, `ack: true` unless noted; counts are acks, rows in
`realtime.messages` and deliveries to a second client.

- 20, 50 and 100 messages per second for 6 s (120, 300, 600): all `ok`, all
  stored, all delivered. 200 per second (1200 sent, 6 s): 800 `ok`, 400
  `persistence_rate_limit`, 800 stored, **1200 delivered**. 500 per second (2000
  sent in 4 s, last ack at 10 s): 1000 `ok`, 1000 `persistence_rate_limit`, 1000
  stored, 2000 delivered. 1000 per second (3000 sent in 3 s): 605 `ok`, 1111
  `persistence_rate_limit`, 1284 ack timeouts, 1399 stored, 2799 delivered of
  3000.
- `ack: false`: 200 per second (1000 sent): all `ok`, 749 stored, 1000 delivered;
  1000 per second (3000 sent): 900 stored, 1801 delivered. Messages over the cap
  were delivered but not stored; with `ack: false` the sender is not told.
- The sender's channel logged no status change in any phase, including 1000 per
  second. The comparison with client-sent 1000+ messages per second closing the
  channel (realtime-ceilings) was not repeated; whether `ack` timeouts at 1000
  per second came from the cap or from load on the connection is not separated.
- Logs: the management logs endpoint answered HTTP 200 with "Table
  \"realtime_logs\" does not exist." for the query used, so `PersistenceLimitReached`
  lines were neither found nor ruled out (blocked; the query form is the module's
  to fix).
- Payload (one `persist: true` message each): 1, 100, 256, 1000, 2000, 2900 and
  3000 KB all `ok`, stored 1 row, delivered 1 (text length of the stored payload
  1033 up to 3,000,036 bytes). 3100 KB returned `payload_size_exceeded`, 0 rows, 0
  delivered. The 256 KB Free ceiling was not run (Team org).
- Replay of large messages: 100 messages of 1 MB persisted (100 `ok`, rows stored 100, 95 MB as
  the module's table-size read reports it);
  a fresh subscriber with `limit` 100 received all 100 (100 MB as JSON text),
  first after 2.1 s, last after 3.4 s, ascending.
- Not tested: the pause when the database fails to accept writes.

## 2026-12-21 - RT09 ttl against retention: final reading at 97 h (Team lab org, ap-southeast-1)

One kept default-compute project in the Team lab org, started 2026-12-16
22:47:22 UTC (PHASE=start), read once more 2026-12-20 23:58:22 UTC
(PHASE=check FINAL=1, about 97.2 h after the messages were sent), then deleted
by the module (HTTP 200 at 23:58:32 UTC). The intermediate +24/+48/+71/+73/+76 h
reads were dropped by the owner, so RT09 has a start reading and this one.
n=1, one project, one message per ttl (1 s, 5 s, 3600 s, 86400 s,
`persist: true`) plus one `realtime.send` from the database. Prior art: RT03
(2026-10-10) could not observe the boundary.

At start (2026-12-16): replay at +3 s returned the 5 s message and not the
1 s one, at +8 s neither; `expires_at - inserted_at` equalled the ttl exactly
(`persist: true` gave 259200 s, `realtime.send` gave null); an insert or update
back-dating `inserted_at` was refused with `no partition of relation messages
found for row`.

At 97 h:

- All 6 rows were still selectable, all in partition `messages_2026_12_16`
  (range 2026-12-16 00:00 to 2026-12-17 00:00 UTC, which had closed about 95 h
  before the read). The docs say Realtime keeps messages for 72 hours and drops
  a whole daily partition at once; at 97 h the row age was 25 h past 72 and the
  partition's end 23 h past it, and the partition had not been dropped.
- Partitions present at the read: `messages_2026_12_15` (0 rows) through
  `messages_2026_12_23` (0 rows), so the oldest partition still attached was
  6 days old. What sets the drop is not measured here.
- Every ttl message (1 s to 86400 s and `persist: true`) was past its
  `expires_at`; replay since the start of the run returned only the
  `realtime.send` message (no `expires_at`), 97 h after it was sent.
- The replay subscription's first join returned `CHANNEL_ERROR`
  (`MissingPartition: Realtime was unable to find the expected messages
  partition`) and then `SUBSCRIBED` on the retry. Replay since four days back
  returned nothing (that window starts after the messages were sent).

What this does not settle: when the 12-16 partition is dropped (a read past
6 days was not taken), whether the MissingPartition join error repeats, and any
plan other than Team.

Artifact (redacted, `.facts.md` beside it): `out/2026-12-20/run-2026-12-20T23-58-22-398Z`.

## Harness lessons (2026-10-10, unpublished iterations)

- A client given only an `Authorization` header and `realtime.setAuth(token)`
  had its realtime token reset to the anon key at the client's next token
  refresh (the mechanism is inferred from the symptoms, not read from source).
  The first read of RT01e showed `secret` arriving in UPDATE payloads for an
  `authenticated` subscriber, and `httpSend` from the same client answered 401
  and 403 against a private topic that a raw request with the user token
  reached (202). With the user signed in on the client (`signInWithPassword`)
  neither happened, and the modules do that now.
- `removeAllChannels()` delivers `CLOSED` to the subscribe callback; a status
  read after teardown says `CLOSED`, not `SUBSCRIBED`. A readiness helper
  that read it afterwards reported failure on every healthy project for 120 s.
- Cleanup: every module deletes the project it creates in `finally`. The
  count of projects created across the unpublished iterations and the final
  runs was not logged, and no teardown listing is kept with the evidence, so
  this write-up does not state a count or a final `GET /projects` result.
