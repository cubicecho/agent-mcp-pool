# Lifecycle: lazy, idle, stop and renewal

When the pool connects, closes and replaces a server's connection, and which options change that. The default is to connect every enabled server on `sync()` and keep it connected.

- [Lazy and idle servers](#lazy-and-idle-servers)
- [What a cold server offers](#what-a-cold-server-offers)
- [Keep tool lists between processes](#keep-tool-lists-between-processes)
- [Stop and restart one server](#stop-and-restart-one-server)
- [Shut down](#shut-down)
- [Crashes and the backoff](#crashes-and-the-backoff)
- [Keep a long-lived pool current](#keep-a-long-lived-pool-current)
- [Skip the tool index](#skip-the-tool-index)

## Lazy and idle servers

For a gateway with many servers that are idle most of the time:

```ts
import { McpPool, type McpServerConfig } from "@cubicecho/agent-mcp-pool";

export const gateway = (load: () => Promise<McpServerConfig[]>) =>
  new McpPool({
    load,
    lazy: true, // sync() registers a server; its first use connects it
    idleTimeoutMs: 300_000, // close a server after five minutes without a use
  });
```

| Connects a cold server | Never connects |
| --- | --- |
| `call`, `client`, `use`, `expandPrompt`, `readResource`, `complete`, `runHooks` | `tools`, `catalog`, `search`, `alwaysLoaded`, `describe`, `toolSafety`, `readsOnly`, `state` |

`prompts()` and `resources()` connect a cold server that declared the capability at its last handshake, and leave out one that has never connected. `complete()` connects nothing where the kept handshake declared no `completions`.

- `idleTimeoutMs` restarts at each use. A row's own `idleTimeoutMs` overrides it, and `0` on the row keeps that server open.
- **The clock starts when a use starts, and a call still running when it fires is cut off** with `MCP error -32000: Connection closed`. Set `idleTimeoutMs` above the longest call.
- A reaped server goes to `idle` with no error and no backoff, so its next use connects it at once.
- The idle timer does not keep the process alive.

## What a cold server offers

A server that was reaped or stopped keeps its last-known tools. `tools()`, `catalog()` and `search()` still offer them, and `state()` and `catalog()` mark the server `stale: true` until it connects.

A call to a last-known tool connects that one server, after the scope and `hiddenTools` checks. If the server comes back with a different list, the list is replaced, a `tools-changed` event fires, and a call to a tool that is gone is refused as one that does not exist.

A crashed server, at `error`, keeps no list.

## Keep tool lists between processes

A lazy pool's first boot knows no tools. `toolsCache` gives it a list without connecting anything:

```ts
import { type CachedTools, McpPool, type McpServerConfig } from "@cubicecho/agent-mcp-pool";

const store = new Map<string, CachedTools>(); // any store, keyed by server id

export const cached = (load: () => Promise<McpServerConfig[]>) =>
  new McpPool({
    load,
    lazy: true,
    toolsCache: {
      load: (id) => store.get(id),
      save: (id, tools) => {
        store.set(id, tools);
      },
    },
  });
```

- `load` is asked for each row `sync()` registers without connecting. Both methods may return a promise.
- `save` gets each list the store does not already hold, on a connect or a re-list. It is not awaited. A failing store is logged and costs the next cold start its catalogue.
- A list fetched over another command, url, `env` or `headers` is ignored. The entry holds a hash of them, so it holds no secret.
- Delete a row's entry when you delete the row.

## Stop and restart one server

```ts
import type { McpPool } from "@cubicecho/agent-mcp-pool";

export async function operate(pool: McpPool, id: string) {
  await pool.stop(id); // close the child, keep the row at `idle`
  await pool.reconnect(id); // close it and connect again, changed or not
}
```

- `stop()` clears the error and the backoff. The server stays stopped through later `sync()` calls until something uses it, its row changes how it is reached, or `reconnect()`.
- Call `stop()` before deleting what a server has open, such as its files. An id the pool does not know is ignored.
- `reconnect()` connects under `lazy` too. It never connects a disabled row. It also reconciles every other row, so a pool with no `load` needs the rows: `reconnect(id, rows)`.
- Both close the connection without waiting for calls running on it. Those calls fail.

## Shut down

`await pool.shutdown()` closes every server and forgets them. Open stdio children keep the process alive, so call it before exiting. The pool is usable afterwards: `sync()` builds it again, and `onNotification` and `onEvent` listeners are still subscribed.

## Crashes and the backoff

A connection that closes on its own moves the server to `error`, takes its tools out of the index, and records the last of the child's stderr as the error, where it wrote any.

A failed server is left alone for `crashBackoffMs` (5000 by default). After that, the next `sync()`, `call()` to a name it could own, `client()` or `use()` connects it. Nothing retries on a timer.

## Keep a long-lived pool current

Three clocks replace what goes stale without any notification. Each is a pool option with a row field of the same name, where `null` is the pool's and `0` is off:

```ts
import { McpPool, type McpServerConfig } from "@cubicecho/agent-mcp-pool";

export const longLived = (load: () => Promise<McpServerConfig[]>) =>
  new McpPool({
    load,
    refreshMs: 15 * 60_000, // the default
    pingAfterMs: 5 * 60_000, // the default
    pingTimeoutMs: 5000, // the default; pool-wide only
    maxConnectionAgeMs: 24 * 60 * 60_000, // off unless set
  });
```

**`refreshMs`** lists a connected server's tools again when its list is older than this, on the next `tools()`, `catalog()`, `search()` or `call()` that touches it. The use that noticed gets the old list. An unchanged list changes nothing, so a prompt cache holds. A changed one fires `tools-changed` with `cause: "refresh"`. Turn it off on the row of a server that sends `tools/list_changed`.

**`pingAfterMs`** pings a connection that has heard nothing from its server for this long, before sending a request on it. No answer within `pingTimeoutMs` fires `ping-failed`, and the server is connected again and the request sent there. An error response counts as an answer. Nothing is pinged while a request is running on the connection.

**`maxConnectionAgeMs`** replaces an older connection at the first moment no request is running on it, with close reason `recycle`. Set it for a child that leaks memory, or an http session a gateway expires.

The ping and the recycle happen for requests through `call()`, `use()` and the prompt and resource methods, not for requests on a client you kept from `client()`.

## Skip the tool index

A gateway that passes `tools/list` through to its own client does not need the pool to list tools:

```ts
import { McpPool, type McpServerConfig } from "@cubicecho/agent-mcp-pool";

export const proxy = (load: () => Promise<McpServerConfig[]>) =>
  new McpPool({ load, lazy: true, indexTools: false });
```

This saves a request per page of tools on each connect, and a server that wedges on `tools/list` still connects. `tools()`, `catalog()` and `state().tools` are then always empty, and `call()` refuses every name without connecting anything. Use [`client()` and `use()`](raw-clients.md). `probe()` still lists tools, and the prompt and resource methods still work.
