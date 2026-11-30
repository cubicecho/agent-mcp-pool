# Failure, timeouts and probing

Which errors the pool throws and what to do with each, how long connects and calls wait, and how to test a row before saving it.

- [Error codes](#error-codes)
- [What call() says about a server that is down](#what-call-says-about-a-server-that-is-down)
- [Other errors](#other-errors)
- [Connect timeouts](#connect-timeouts)
- [Call timeouts](#call-timeouts)
- [Test a row before saving it](#test-a-row-before-saving-it)

## Error codes

A refusal from the pool is an `McpPoolError` with a `code`. `httpStatusFor(code)` is the status an HTTP gateway answers it with.

```ts
import { httpStatusFor, type McpPool, McpPoolError } from "@cubicecho/agent-mcp-pool";

export async function clientOr(pool: McpPool, id: string) {
  try {
    return { client: await pool.client(id) };
  } catch (error) {
    if (!(error instanceof McpPoolError)) throw error;
    const { code, message, detail, retryAt } = error;
    return { status: httpStatusFor(code), message, detail, retryAt };
  }
}
```

| Code | From | Means | Status |
| --- | --- | --- | --- |
| `unknown-server` | `client`, `use`, prompts and resources | No row has that id | 404 |
| `disabled` | the same | The row is off | 404 |
| `backoff` | the same | Failed recently and not dialled. `retryAt` says when it will be | 503 |
| `connect-failed` | the same | Dialled just now and could not connect | 502 |
| `unsupported` | `expandPrompt`, `readResource` | The server did not declare the capability | 404 |
| `unknown-tool` | `call` | No connected server offers it, or it is hidden | 404 |
| `out-of-scope` | `call`, prompts and resources | The run may not reach it. The message is `unknown-tool`'s or `unknown-server`'s | 404 |
| `invalid-arguments` | `call` | The arguments fail the tool's schema after [coercion](arguments.md) | 400 |
| `tool-error` | `call` | The server ran the tool and it failed. The message is the tool's text | 502 |
| `timeout` | `call`, a hook's wait | Ran out of time. `timeoutMs` is the bound | 504 |
| `aborted` | `call`, prompts and resources | Its `signal` aborted. `cause` is the signal's `reason` | 499 |
| `no-configs` | `sync`, `reconnect` | No rows were passed and the pool has no `load` | 500 |

`detail` is the reason the connect failed: the child's stderr where it wrote any. `serverId` and `toolName` are set where the pool knows them.

Give the model a `call()` error's `message`. Retry `backoff` after `retryAt`, and `timeout` where the tool is [safe to repeat](tool-safety.md). Do not retry `invalid-arguments` or `tool-error` unchanged.

## What call() says about a server that is down

`call()` first connects a server that is cold or past its backoff. If that fails, or the server is still in its backoff, the call is refused as `unknown-tool`, with the message for a tool that does not exist. `call()` never throws `connect-failed` or `backoff`; read `state()` for the server's `error`.

## Other errors

A protocol error from the server, and a connection that closes during a call, reach the caller as the SDK's `McpError`. A connection closed by `stop()`, `reconnect()`, `shutdown()` or an idle reap while a call runs on it is one of these.

`sync()` does not reject when a server fails to connect. The server goes to `error` in `state()` and to the log.

## Connect timeouts

`connectTimeoutMs` bounds a whole connect: `initialize` and every page of `tools/list` together. A connect that runs out fails instead of keeping a short list. Unset, each request gets the SDK's 60s. One wedged server holds a `sync()` open for this long, so pick what startup can afford, and give a slow server its own:

```ts
import { McpPool, type StdioServerConfig } from "@cubicecho/agent-mcp-pool";

const docs: StdioServerConfig = {
  id: "docs",
  label: "Docs",
  enabled: true,
  transport: "stdio",
  command: "uvx",
  args: ["some-mcp-server@latest"], // may download a package first
  connectTimeoutMs: 120_000,
};

export const pool = new McpPool({ connectTimeoutMs: 10_000, load: async () => [docs] });
```

`null` or absent on a row is the pool's. `0` is no time at all, not "off". An edit applies at the next connect and does not restart a running server.

## Call timeouts

`callTimeoutMs` bounds one request. The nearest wins: the call's `timeoutMs`, the row's `callTimeoutMs`, the pool's, else the SDK's 60s.

```ts
import { type HttpServerConfig, McpPool } from "@cubicecho/agent-mcp-pool";

const research: HttpServerConfig = {
  id: "research",
  label: "Research",
  enabled: true,
  transport: "http",
  url: "https://research.example.com/mcp",
  callTimeoutMs: 180_000, // this server
};

const pool = new McpPool({ callTimeoutMs: 30_000 }); // the pool
await pool.sync([research]);

export const ask = (query: string, signal: AbortSignal) =>
  pool.call("research__ask", { query }, { timeoutMs: 60_000, signal }); // this call
```

- It covers the request and not the connect before it: a call to a cold server waits for `connectTimeoutMs` as well.
- Progress notifications do not extend it. Use [`client()`](raw-clients.md) with the SDK's `resetTimeoutOnProgress` for that.
- It also bounds prompt and resource requests, where running out is the SDK's `McpError` and not `timeout`.

## Test a row before saving it

`probe()` connects a row that may not be saved, lists its tools and hangs up. It never rejects.

```ts
import { type McpPool, type McpServerConfig, probe } from "@cubicecho/agent-mcp-pool";

/** "Test connection", as this pool would dial it. */
export async function test(pool: McpPool, row: McpServerConfig) {
  const { ok, error, tools, toolsFingerprint, instructions } = await pool.probe(row);
  return ok ? { tools, toolsFingerprint, instructions } : { error };
}

/** The same without a pool. */
export const testAlone = (row: McpServerConfig) =>
  probe(row, { name: "my-gateway", version: "1.4.0" }, { timeoutMs: 5_000 });
```

- `error` is the child's stderr where it wrote any.
- `pool.probe()` uses the pool's client name and version, `childEnv`, `fetch` and `createTransport`. It stores nothing and touches no connected server.
- `-probe` is added to the client name, so a server's log tells a test apart.
- `pool.probe()` waits for the row's `connectTimeoutMs`, else the pool's `probeTimeoutMs`, else its `connectTimeoutMs`. The free `probe()` waits for its `timeoutMs`, else the row's `connectTimeoutMs`. Both fall back to the SDK's 60s per request.
- The free `probe()` takes a name alone too: `probe(row, "my-gateway")`.
