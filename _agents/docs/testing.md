# Test against the pool

How to test code that uses a pool with in-process servers and no child process, or with a real stdio child, from the `/testing` entry.

```ts
import assert from "node:assert/strict";
import { echoServer, makePool, memoryRow } from "@cubicecho/agent-mcp-pool/testing";

const pool = makePool({ servers: { echo: () => echoServer() } });
await pool.sync([memoryRow("echo")]);
assert.equal(await pool.call("echo__add", { a: 1, b: 2 }), 'add({"a":1,"b":2})');
await pool.shutdown();
```

- `makePool` takes every `McpPool` option and is silent. `servers` maps a name to a builder, called on each connect, because an SDK server connects once.
- `memoryRow(id, over)` is a row for the server of that name. `over` sets any field.
- A builder returns any SDK `McpServer` or `Server`, so a test can use your own server.

## The echo server

It lists `ping`, `echo`, `add` and `read` (`ECHO_TOOLS`), and answers `name({...arguments})`. `read` has a title, annotations and an output schema. An argument changes the answer:

| Argument | Does |
| --- | --- |
| `sleepMs` | waits first |
| `fail` | answers `isError`, with a string as the message |
| `empty` | answers no content |
| `image` | answers an image block |
| `repeat` | answers that many characters |
| `structured` | answers `structuredContent`, mirrored as text |
| `elicit` | asks the client for a `name`, and answers with the reply |

`echoServer({ tools, instructions })` lists other tools and sends instructions. It speaks both protocol eras, and settles on 2026-07-28; `legacyOnly: true` serves only the 2025 handshake. Run MCP tests on both. `handlers(server)` runs on each instance after the echo handlers, to replace one, and `.live` is the instance serving the latest connection, for `sendToolListChanged()`.

`echoServerFactory(options)` is the same server as an `@cubicecho/mcp-host` factory, to serve over HTTP: `createMcpHttpHandler(echoServerFactory())`.

## Your own pool options

`memoryTransport(servers)` is what `makePool` passes as `createTransport`. Use it to give a pool built elsewhere in-process servers, matched by the host of a `memory://` url:

```ts
import { McpPool } from "@cubicecho/agent-mcp-pool";
import { echoServer, memoryRow, memoryTransport } from "@cubicecho/agent-mcp-pool/testing";

export const pool = new McpPool({
  log: {},
  createTransport: memoryTransport({ echo: () => echoServer({ instructions: "Say hi." }) }),
  load: async () => [memoryRow("echo", { hiddenTools: ["ping"] })],
});
```

## A real child

`echoServerPath` is a stdio script serving the same tools, on both eras. `MCP_ECHO_INSTRUCTIONS` in its `env` sets its instructions.

```ts
import type { StdioServerConfig } from "@cubicecho/agent-mcp-pool";
import { echoServerPath } from "@cubicecho/agent-mcp-pool/testing";

export const row: StdioServerConfig = {
  id: "echo",
  label: "Echo",
  enabled: true,
  transport: "stdio",
  command: process.execPath,
  args: [echoServerPath],
};
```
