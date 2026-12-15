Realtime Replay is now generally available

Skip to content

- 
- 
- 
- 
- 
- 

- 

- 

- 

Sign inStart your project

Dashboard

Blog / product

# Realtime Replay is now generally available

11 Dec 2026
·
7 minute read

Leandro PereiraEngineering

Filipe CabaçoEngineering

Realtime Replay is now generally available.

If you've built chat, a live feed, or a multiplayer app on Realtime Broadcast, you've seen this happen. A phone goes offline or a browser tab sleeps, Broadcast keeps delivering to everyone who's still connected, and when that person comes back, the messages they missed are gone.

Replay fixes that. Add `persist` to the messages you want to keep, and when a user joins or reconnects, Realtime replays the ones they missed. Replay is no longer limited to messages sent from your database: you can store and replay messages sent from a client library or the REST API too. Try it on multiplayer.dev: join the chat and you'll see the latest messages from before you arrived.

Stored messages go into `realtime.messages`, a table in your own Postgres database, so you can query them with SQL like any other rows. RLS policies on that table decide who can store and replay messages.

Customers have been running Replay in production for months. Last week, Realtime replayed 8.9 million messages, with a median replay time of 7 ms. Since the first release, we've reworked how Realtime delivers and stores messages, raised the replay limit from 25 to 100 messages, and added protection under load.

## What you can build

- Give late joiners context. When a user joins a chat room, live event feed, or dashboard, they first see the latest messages.

- Show what's new right now. Store news items, scores, or status updates with a short expiry. A client that joins sees the latest ones, and Replay stops returning each one once it expires.

- Replay a session step by step. Store each step of a multiplayer session, such as an AI agent run, a chat, or a game. New viewers replay the most recent steps, in the order they were sent.

Structured is built around one idea: plan your day on your phone, finish it on your Mac, check it on your watch. Supabase Realtime keeps every device in sync the moment a task changes, so for more than a million planners it always feels like a single timeline. It just works, and it let us focus on the product instead of building sync infrastructure ourselves.

Leo Mehlig, Founder of Structured

## What it took to get to GA

Replay runs on Broadcast, the infrastructure behind every Realtime channel. Before putting a GA label on it, we wanted Broadcast to be faster and harder to break, and storing messages to be safe for your database.

Faster delivery when many subscribers are connected. Realtime runs on a cluster of servers, called nodes, in each region, and every client connects to one of them. Broadcasts between regions now go through one node per region, and within a region, a broadcast is routed only to the nodes that have subscribers. When a node then delivers the message to its subscribers, it shares one copy of the encoded message across all of them instead of copying it for each subscriber. In our benchmark of a single broadcast to 1,000 subscribers on one node, a 10 KB message went from 37 ms to 1 ms, and a 1 MB message from 3.9 seconds to 10 ms. The full numbers are in realtime#2405.

Stable under load. Each connection has a limit on how many broadcasts it can send per second. Realtime slows down a client that sends faster, and its extra messages wait in a queue. If that queue gets too long, Realtime stops the channel and sends the client an error. Before, the queue could grow until the channel ran out of memory.

Storing messages doesn't slow down delivery. To replay a message later, Realtime stores it in your database. Delivery doesn't wait for that write, so subscribers get the message right away. With `ack: true`, the sender gets confirmation once the message is stored.

Storing protects your database. Realtime caps how many messages each connection can store per second. It writes them in batches, and if your database starts failing, writes pause until it recovers.

More messages per replay. A client can now replay up to 100 messages when it joins, up from 25. The default stays at 25. Messages come back in the order each sender sent them, including messages sent in the same database transaction.

Better observability. We now measure replay latency, replayed messages per project, and end-to-end broadcast latency, so we catch problems in any project before you do.

## Get started

Using a coding agent? The Replay section of the Broadcast guide has a prompt you can paste into your agent to add Replay to your app.

1. Allow users to send, store and read

Realtime checks the RLS policies on `realtime.messages` before it stores or replays a message, so start with the policies.

Replay and `persist` work on private channels (channels created with `private: true`). To send and store, a user needs an `insert` policy on `realtime.messages` that allows two values in the `extension` column: `broadcast` to send, and `persistence` to store. One policy can cover both:

`

_10
create policy "authenticated can send and store broadcast on topic"
_10
on "realtime"."messages"
_10
for insert
_10
to authenticated
_10
with check (
_10
  (select realtime.topic()) = 'room:1'
_10
  and realtime.messages.extension in ('broadcast', 'persistence')
_10
);
`

Everyone who joins the channel needs a `select` policy, and that same policy lets them replay messages.

`

_10
create policy "authenticated can read all messages on topic"
_10
on "realtime"."messages"
_10
for select
_10
to authenticated
_10
using (
_10
  (select realtime.topic()) = 'room:1'
_10
);
`

2. Join the channel and replay missed messages

Set `replay` when you create the channel:

`

_22
const channel = supabase.channel('room:1', {
_22
  config: {
_22
    private: true,
_22
    broadcast: {
_22
      ack: true, // send() resolves once the message is delivered and stored
_22
      replay: {
_22
        since: Date.now() - 60 * 60 * 1000, // Unix timestamp in ms: replay the last hour
_22
        limit: 10, // 25 by default, up to 100
_22
      },
_22
    },
_22
  },
_22
})
_22

_22
channel
_22
  .on('broadcast', { event: 'message' }, (payload) => {
_22
    if (payload?.meta?.replayed) {
_22
      console.log('Replayed message: ', payload)
_22
    } else {
_22
      console.log('This is a new message', payload)
_22
    }
_22
  })
_22
  .subscribe()
`

Replayed messages arrive in the same `broadcast` handler as new ones, with `meta.replayed` set to `true`.

3. Send a message with `persist`

Add `persist` to a send to store the message for replay. Use it for messages worth replaying, like chat messages, game moves, or document edits, and skip short-lived ones like typing indicators.

`

_10
// Stored for 72 hours, or set persist: { ttl } in seconds
_10
const result = await channel.send({
_10
  type: 'broadcast',
_10
  event: 'message',
_10
  payload: { text: 'Hello' },
_10
  persist: true,
_10
})
_10
console.log(result) // 'ok' when delivered and stored
`

- Update `supabase-js` to 2.119.0 or later to send with `persist`.

- For the RLS policies private channels need, read the Realtime authorization guide.

- If you already use Broadcast, nothing changes until you add `persist` to a send. Replay still returns messages you send with Broadcast from the Database.

Realtime Replay is available today on all Supabase projects and in local development, at no extra cost. Try it out, and share your feedback on the Realtime GitHub repo.

Dec 7 — 11
- 
Day 1Mon 7 Dec
- Supabase Storage: Versioning
- 
Day 2Tue 8 Dec
- Scoped access for Supabase MCP
- 
Day 3Wed 9 Dec
- Secure database access for Trusted Partners
- 
Day 4Thu 10 Dec
- Supabase CLI v3 with agentic debugging
- Connected Logs
- 
Day 5Fri 11 Dec
- Official Supabase SDKs for Flutter, Swift, Python, Kotlin, Go, and Terraform
- Realtime Replay is now generally available(this post)

Get your own Launch Week 16 card.Make your card

## AI tools
Ask ChatGPTAsk ClaudeCopy as MarkdownPrefer on Google

Previous post

#### Official Supabase SDKs for Flutter, Swift, Python, Kotlin, Go, and Terraform
11 December 2026

Next post

#### Connected Logs: find the root cause faster, with your agents
10 December 2026

realtime

On this page

What you can buildWhat it took to get to GAGet started

## AI tools
Ask ChatGPTAsk ClaudeCopy as MarkdownPrefer on Google

## Build in a weekend, scale to millions
Start your projectRequest a demo

## 

- 
- 
- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

- 

