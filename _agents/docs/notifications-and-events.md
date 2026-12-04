# Logging, notifications and events

How to hear what the pool does and what the servers send: the pool's own log, server notifications, a server's log during one call, and structured events.

- [The pool's log](#the-pools-log)
- [Server notifications](#server-notifications)
- [A server's log, per call](#a-servers-log-per-call)
- [Events](#events)

## The pool's log

The pool logs to `console` unless given a `log`. Both halves are optional, so `{}` is silence.

```ts
import { McpPool, type PoolLog } from "@cubicecho/agent-mcp-pool";

const log: PoolLog = { error: (message) => console.warn(message) }; // failures only

export const pool = new McpPool({ log });
```

## Server notifications

```ts
import type { McpPool } from "@cubicecho/agent-mcp-pool";

export const watch = (pool: McpPool, reload: (id: string) => void) =>
  pool.onNotification((id, notification) => {
    if (notification.method === "notifications/resources/list_changed") reload(id);
  });
```

`onNotification` hears every notification the SDK does not handle itself, with the id of the server that sent it, and returns a function that unsubscribes. A listener belongs to the pool, so it hears a server's startup and survives reconnects and `shutdown()`. One that throws is logged and skipped.

The pool acts on `tools/list_changed` as well as forwarding it: it lists that server's tools again and reindexes, so `tools()`, `catalog()` and `call()` follow without a reconnect. A failed re-list keeps the old list. A 2026-07-28 server sends list changes only on a `subscriptions/listen` stream: the pool opens one after connecting to a server that declares `listChanged`, and opens it again if the server drops it.

## A server's log, per call

Set a level, and pass `onLog` to hear what the server says while a call runs:

```ts
import { type HttpServerConfig, McpPool } from "@cubicecho/agent-mcp-pool";

const search: HttpServerConfig = {
  id: "search",
  label: "Search",
  enabled: true,
  transport: "http",
  url: "https://search.example.com/mcp",
  logLevel: "debug", // this server
};

const pool = new McpPool({ logLevel: "warning" }); // every server that logs
await pool.sync([search]);
await pool.call(
  "search__query",
  { q: "mcp" },
  { onLog: ({ level, logger, data }) => console.log(level, logger, data) },
);
```

- The level is sent on connect to a server that declared `logging`. With none set, nothing is sent and the server keeps its own. An edit reaches a live server at the next `sync()` without a restart; a removed level stays until the next connect.
- A message given to `onLog` is not given to `onNotification` too.
- A call hears at most `maxLogsPerCall` messages (50 by default). The rest go to `onNotification`, and the call hears one summary when it settles, with `dropped` set and the worst level among them.

**Which call a message belongs to is decided by elimination**, because the SDK's client does not say which request a notification came with. A message is a call's when that call is the only request running on the connection:

- With two running, whether another call, a hook, a `use()` or a prompt expansion, neither hears it, and it goes to `onNotification`.
- While a call is the only one, everything the server logs is heard as that call's, including lines about its own background work.
- A re-list, a ping, and a request on a kept `client()` are not counted, so a message during one can be credited to a call running beside it.

## Events

`onEvent` reports the same moments as data, for a tracer, metrics or an activity feed:

```ts
import type { McpPool } from "@cubicecho/agent-mcp-pool";

export const trace = (pool: McpPool) =>
  pool.onEvent((event) => {
    if (event.type === "call") {
      console.log(event.qualified, event.ms, event.ok, event.code);
    } else if (event.type === "close") {
      console.log(event.serverId, event.reason);
    }
  });
```

| Event | Carries |
| --- | --- |
| `connect` | `serverId`, `ms`, and the number of `tools` listed |
| `connect-failed` | `serverId`, `ms`, `error` |
| `close` | `serverId`, `reason`, and `error` for a crash |
| `tools-changed` | `serverId`, `cause`, `before` and `after` fingerprints, the number of `tools` now, and the names `added` and `removed` |
| `ping-failed` | `serverId`, `ms`, `error`. The redial follows |
| `call` | `qualified`; `serverId` and `toolName` once resolved; `ms`, `ok`, `hidden`, `raw`; `code` and `error` on a failure; `chars` before any cap and `truncated`, except on a `raw` call; `cached` on a [cache](tool-safety.md#answer-a-repeated-call-from-memory) hit |

| `close` reason | Because |
| --- | --- |
| `idle` | it was reaped |
| `stop`, `reconnect`, `shutdown` | that method was called |
| `removed`, `changed` | a sync dropped the row, or changed how it is reached |
| `redial` | it dropped its session or did not answer a ping |
| `recycle` | it was past `maxConnectionAgeMs` |
| `crash` | the server closed it |

`close` fires only for a connection that was open, and `state()` already shows where the server ended up.

`tools-changed` has `cause` `notification` (a `tools/list_changed`), `refresh` (a `refreshMs` re-list) or `reconnect` (a server came back with other tools than its last-known list). It fires only when the fingerprint moved. A tool whose description, schema or annotations changed is in neither `added` nor `removed`.

Listeners run synchronously. One that throws is logged and skipped.
