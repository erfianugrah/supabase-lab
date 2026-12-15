> Note for AI agents: For other pages, see [llms.txt](https://supabase.com/docs/llms.txt).

# Realtime limits

Look up Realtime limits by plan, such as concurrent connections, messages per second, and payload sizes, and the errors Realtime returns when you exceed one.

Look up Realtime limits by plan and the errors Realtime returns when you exceed one. Check this page when you see any of the following:

- A Channel join refused with `too_many_channels`, `too_many_connections`, or `too_many_joins`, or a disconnect for `tenant_events`
- A join error whose `reason` starts with `ChannelRateLimitReached`, `ConnectionRateLimitReached`, or `ClientJoinRateLimitReached`
- The **Realtime Messages** or **Realtime Concurrent Peak Connections** section of your organization's [**Usage**](https://supabase.com/dashboard/org/_/usage) page

To increase a limit, upgrade from the Free plan or [contact support](https://supabase.com/dashboard/support/new).

## Limits by plan

The following table compares the Realtime limits on each plan.

| Limit                                                                                       | Free     | Pro      | Team     | Enterprise |
| ------------------------------------------------------------------------------------------- | -------- | -------- | -------- | ---------- |
| **Concurrent connections**                                                                  | 200      | 10,000   | 10,000   | 10,000+    |
| **Messages per second**                                                                     | 100      | 2,500    | 2,500    | 2,500+     |
| **Channel joins per second**                                                                | 100      | 2,500    | 2,500    | 2,500+     |
| **Channels per connection**                                                                 | 100      | 100      | 100      | 100+       |
| **Presence keys per object**                                                                | 10       | 10       | 10       | 10+        |
| **Presence messages per second**                                                            | 20       | 1,000    | 1,000    | 1,000+     |
| **Presence calls per client, per 30 seconds**                                               | 5        | 5        | 5        | 5          |
| **Broadcast payload size**                                                                  | 256 KB   | 3,000 KB | 3,000 KB | 3,000+ KB  |
| **Postgres change payload size** ([payload limit details](#postgres-changes-payload-limit)) | 1,024 KB | 1,024 KB | 1,024 KB | 1,024+ KB  |
| **Replay retention** ([Replay](https://supabase.com/docs/guides/realtime/broadcast#replay)) | 72 hours | 72 hours | 72 hours | 72 hours   |
| **Replay messages per request**                                                             | 100      | 100      | 100      | 100        |

The following notes apply to every limit in the table:

- All limits are configurable per project. On any paid plan, including Pro, [contact support](https://supabase.com/dashboard/support/new) to increase them.
- Pro and Team have the same limits, with or without a spend cap.
- Paid plans keep some limits in place to protect budgets.

## Postgres changes payload limit

When this limit is reached, the `new` and `old` record payloads only include the fields with a value size of less than or equal to 64 bytes.

## Limit errors

When you exceed a limit, errors appear in the following places:

- **Logs**: check the [Realtime logs](https://supabase.com/dashboard/project/_/database/realtime-logs) inside your project Dashboard.
- **WebSocket errors**: use your browser's developer tools to find the WebSocket initiation request and view individual messages.

Some limits can cause a Channel join to be refused. Realtime will reply with one of the following WebSocket messages:

### `too_many_channels`

[Too many channels currently joined](https://supabase.com/kb/troubleshooting/realtime-too-many-channels-error) for a single connection.

### `too_many_connections`

[Too many total concurrent connections](https://supabase.com/kb/troubleshooting/realtime-concurrent-peak-connections-quota-jdDqcp) for a project.

### `too_many_joins`

Too many Channel joins per second.

### `tenant_events`

Connections will be disconnected if your project is generating too many messages per second. `supabase-js` will reconnect automatically when the message throughput decreases below your plan limit. An `event` is a WebSocket message delivered to, or sent from a client.

## Related resources

To set, pay for, or troubleshoot these limits, see the following pages:

- [Realtime settings](https://supabase.com/docs/guides/realtime/settings): set a project's limits, up to the ceilings your plan allows.
- [Realtime pricing](https://supabase.com/docs/guides/realtime/pricing): how messages and peak connections are billed.
- [Operational error codes](https://supabase.com/docs/guides/realtime/error_codes): every operational error code Realtime returns, including the ones for these limits.
- [Realtime Inspector](https://realtime.supabase.com/inspector/new): reproduce an error and share those connection details with Supabase support.
