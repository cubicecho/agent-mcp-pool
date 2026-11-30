# Raw clients: client() and use()

How to reach the parts of MCP that `tools()` and `call()` do not carry, such as subscriptions or a proxied request, over the pool's own connections.

```ts
import { listAllResources, type McpPool } from "@cubicecho/agent-mcp-pool";

export const resourcesOf = (pool: McpPool, id: string) =>
  pool.use(id, (client) => listAllResources(client));

export async function subscribe(pool: McpPool, id: string, uri: string) {
  await pool.use(id, (client) => client.subscribeResource({ uri }));
}
```

## use(id, run)

`use()` hands `run` the server's connected SDK `Client`, connecting it first if it is cold or past its backoff. Prefer it to `client()`:

- A streamable HTTP server that restarted or reaped the session keeps answering, with `404` or `400`, so the transport never closes. `use()` sees the first such refusal, connects again and calls `run` **once more** with the new client. The refusal comes before the server dispatches anything, so a `tools/call` sent again has not run twice.
- Requests that share the dead client share one redial, which waits for those still running.
- The [ping and recycle](lifecycle.md#keep-a-long-lived-pool-current) clocks apply.

`run` may be called twice, so use the client it is given and make no change in it that cannot be repeated before the request. Any other failure is passed through. `call()` does the same on its own.

## client(id)

`client()` returns the same `Client` without the retry. Ask for it each time instead of keeping it: a reap, redial or restart replaces it. A resource subscription ends with the connection that made it, so subscribe again on the server's `connect` [event](notifications-and-events.md#events). `sessionLost(client.transport, error)` is the test `use()` applies, for a host that keeps its own clients.

Both reject with an `McpPoolError`: `unknown-server`, `disabled`, `backoff` or `connect-failed`. Both skip the scope check, so never pass either an id a model chose.

A request on a client from `client()` is not counted as running on the connection. It does not hold off a recycle, and the idle clock is not restarted by it.

## Walk a list to its end

MCP lists are paginated and the server picks the page size, so one `listTools()` may be a fraction of the list. `listAllTools`, `listAllPrompts`, `listAllResources` and `listAllResourceTemplates` follow the cursor:

```ts
import { listAllTools, type McpPool } from "@cubicecho/agent-mcp-pool";

export const toolsOf = (pool: McpPool, id: string) =>
  pool.use(id, (client) => listAllTools(client, { timeout: 10_000 }));
```

`timeout` bounds the whole walk and not each page. Every other option goes to each page. A repeated cursor, or more than a thousand pages, throws.

Ask only a server that declared the capability: read `capabilities` from [`state()`](rows-and-state.md#instructions-and-capabilities). The SDK sends the request to one that did not, and it comes back "method not found".
