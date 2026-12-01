# Common mistakes

Mistakes that type-check or start without an error and then go wrong quietly, each with what happens and the fix.

- [Passing an empty scope for every server](#passing-an-empty-scope-for-every-server)
- [Passing one id as a string scope](#passing-one-id-as-a-string-scope)
- [Leaving enabled off a row](#leaving-enabled-off-a-row)
- [Never calling sync](#never-calling-sync)
- [Exiting without shutdown](#exiting-without-shutdown)
- [Waiting for sync to reject](#waiting-for-sync-to-reject)
- [Relying on sync to reject a bad list](#relying-on-sync-to-reject-a-bad-list)
- [Splitting a qualified name on __](#splitting-a-qualified-name-on-__)
- [Saving a row read from state](#saving-a-row-read-from-state)
- [Putting a secret in args or url](#putting-a-secret-in-args-or-url)
- [Expecting resultCache alone to cache](#expecting-resultcache-alone-to-cache)
- [Setting idleTimeoutMs below the longest call](#setting-idletimeoutms-below-the-longest-call)
- [Keeping the client from client()](#keeping-the-client-from-client)
- [Reading unknown-tool as a tool that is gone](#reading-unknown-tool-as-a-tool-that-is-gone)
- [Expecting tools from a lazy pool at first boot](#expecting-tools-from-a-lazy-pool-at-first-boot)
- [Treating timeoutMs as the whole wait](#treating-timeoutms-as-the-whole-wait)
- [Throwing from onNotice](#throwing-from-onnotice)

## Passing an empty scope for every server

An empty scope is no servers. `tools({ servers: [] })` and `catalog([])` answer with nothing, and `call(…, { servers: [] })` is refused with "no connected MCP server offers a tool called …". Leave `servers` out for every server.

```ts
import type { McpPool } from "@cubicecho/agent-mcp-pool";

export const all = (pool: McpPool) => pool.tools();
export const none = (pool: McpPool) => pool.tools({ servers: [] });
```

## Passing one id as a string scope

A scope is an `Iterable<string>`, and a string is one, of its letters, so `tools({ servers: "git" })` compiles. Every method that takes a scope throws a `TypeError` for it (`pass ["git"], not "git"`), or rejects where it answers a promise. `runHooks` never rejects, so it logs an error and runs no hooks. Wrap the id in an array.

```ts
import type { McpPool } from "@cubicecho/agent-mcp-pool";

export const forServer = (pool: McpPool, id: string) => pool.tools({ servers: [id] });
```

## Leaving enabled off a row

A row from JSON or plain JavaScript with no `enabled` is registered as `disabled` and offers nothing. `validateServerConfig` reports it.

```ts
import { McpPool, validateServers } from "@cubicecho/agent-mcp-pool";

export async function start(json: string) {
  const rows = JSON.parse(json);
  const problems = validateServers(rows);
  if (problems.length > 0) throw new Error(problems.join("\n"));
  const pool = new McpPool();
  await pool.sync(rows);
  return pool;
}
```

## Never calling sync

A pool with a `load` does not call it by itself, so `tools()` is `[]` until the first `sync()`.

```ts
import { McpPool, type McpServerConfig } from "@cubicecho/agent-mcp-pool";

export async function open(load: () => Promise<McpServerConfig[]>) {
  const pool = new McpPool({ load });
  await pool.sync();
  return pool;
}
```

## Exiting without shutdown

An open stdio child keeps the Node process alive, so a script that ends without closing the pool hangs.

```ts
import type { McpPool } from "@cubicecho/agent-mcp-pool";

export async function main(pool: McpPool, run: () => Promise<void>) {
  try {
    await pool.sync();
    await run();
  } finally {
    await pool.shutdown();
  }
}
```

## Waiting for sync to reject

`sync()` resolves when a server cannot connect, so a `try` around it sees nothing. Read `state()`.

```ts
import type { McpPool } from "@cubicecho/agent-mcp-pool";

export async function failures(pool: McpPool) {
  await pool.sync();
  return pool.state().filter(({ status }) => status === "error");
}
```

## Relying on sync to reject a bad list

Two rows with one effective slug do not throw. The lower id wins, even where it is disabled, and the other row's tools are missing from `tools()`, `catalog()` and `call()`, with one log line. Two rows with one id are worse: one of them is dropped, and where they reach different servers a child can be left running that `shutdown()` never closes. Check the list when it is saved.

```ts
import { validateServers } from "@cubicecho/agent-mcp-pool";

export const mayBeSaved = (rows: unknown) => validateServers(rows).length === 0;
```

## Splitting a qualified name on __

Names past 64 characters are cut and end in a hash, and characters OpenAI refuses are replaced, so the split names a tool the server never had. Ask the pool.

```ts
import type { McpPool } from "@cubicecho/agent-mcp-pool";

export const serverOf = (pool: McpPool, qualified: string) =>
  pool.describe(qualified, { hidden: true })?.serverId;
```

## Saving a row read from state

`state()` leaves out `env` and `headers`, so a row saved back from it has lost its credentials, and the next `sync()` restarts the server without them. Ask for them, on the server only.

```ts
import type { McpPool, McpServerConfig } from "@cubicecho/agent-mcp-pool";

export function rename(pool: McpPool, id: string, label: string): McpServerConfig | undefined {
  const found = pool.state({ secrets: true }).find((server) => server.id === id);
  return found && { ...found.config, label };
}
```

`authProvider` is never reported, so put it back yourself.

## Putting a secret in args or url

`state()` strips `env` and `headers` and nothing else. A key in `args`, in a url's query or in a hook's `args` is sent to whatever reads `state()`. Use `env` for a stdio server and `headers` for an http one.

```ts
import type { HttpServerConfig } from "@cubicecho/agent-mcp-pool";

export const search = (key: string): HttpServerConfig => ({
  id: "search",
  label: "Search",
  enabled: true,
  transport: "http",
  url: "https://search.example.com/mcp",
  headers: { Authorization: `Bearer ${key}` },
});
```

## Expecting resultCache alone to cache

Nothing is cached unless the row also sets `trustAnnotations` and the tool declares `readOnlyHint` or `idempotentHint`. `cache: true` on a call adds nothing.

```ts
import { type HttpServerConfig, McpPool } from "@cubicecho/agent-mcp-pool";

const notes: HttpServerConfig = {
  id: "notes",
  label: "Notes",
  enabled: true,
  transport: "http",
  url: "https://notes.example.com/mcp",
  trustAnnotations: true,
};

export const pool = new McpPool({ resultCache: {}, load: async () => [notes] });
```

## Setting idleTimeoutMs below the longest call

The idle clock starts when a use starts and does not wait for it, so a call that outlasts it fails with `MCP error -32000: Connection closed`. Set it above the longest call timeout, or `0` on the slow server's row.

```ts
import { McpPool } from "@cubicecho/agent-mcp-pool";

export const pool = new McpPool({ callTimeoutMs: 60_000, idleTimeoutMs: 300_000 });
```

## Keeping the client from client()

A reap, restart or redial replaces the client, and a remote server that dropped its session refuses every request on the old one while the server reads `ready`. Use `use()`, or ask for the client each time.

```ts
import type { McpPool } from "@cubicecho/agent-mcp-pool";

export const ping = (pool: McpPool, id: string) => pool.use(id, (client) => client.ping());
```

## Reading unknown-tool as a tool that is gone

`call()` answers `unknown-tool` for a server that is in its backoff or would not start too, with the same message. Look at the server before dropping the tool from a saved list.

```ts
import { type McpPool, McpPoolError } from "@cubicecho/agent-mcp-pool";

export function isGone(pool: McpPool, serverId: string, error: unknown) {
  if (!(error instanceof McpPoolError) || error.code !== "unknown-tool") return false;
  return pool.state().find(({ id }) => id === serverId)?.status === "ready";
}
```

## Expecting tools from a lazy pool at first boot

`tools()`, `catalog()` and `search()` never connect a server, so a lazy pool offers nothing from one that has not connected in this process, and `prompts()` and `resources()` leave it out. Keep the lists in a [`toolsCache`](lifecycle.md#keep-tool-lists-between-processes), or connect once at startup:

```ts
import type { McpPool } from "@cubicecho/agent-mcp-pool";

export async function warm(pool: McpPool) {
  await Promise.allSettled(pool.state().map(({ id }) => pool.client(id)));
}
```

## Treating timeoutMs as the whole wait

`timeoutMs` and `callTimeoutMs` bound the request. A call to a cold server waits for the connect first, under `connectTimeoutMs`. Set both.

```ts
import { McpPool } from "@cubicecho/agent-mcp-pool";

export const pool = new McpPool({ lazy: true, connectTimeoutMs: 10_000, callTimeoutMs: 30_000 });
```

## Throwing from onNotice

`runHooks` resolves for every hook that fails, but an `onNotice` that throws makes it reject, which then fails the turn. Keep the listener from throwing.

```ts
import type { McpPool } from "@cubicecho/agent-mcp-pool";

export const runner = (pool: McpPool, notes: string[]) =>
  pool.hookRunner({ onNotice: (notice) => void notes.push(notice) });
```
