# Install and connect a first pool

What to install, which entry point to import from, and the smallest pool that offers one server's tools to a model and answers its calls.

```sh
npm install @cubicecho/agent-mcp-pool @modelcontextprotocol/client
```

`@modelcontextprotocol/client`, the v2 client SDK, is the one required peer dependency: `client()` returns the SDK's own `Client`, so the pool and the app must share one copy, or `instanceof` fails between the two. `/testing` also needs `@cubicecho/mcp-host`, an optional peer, as a dev dependency. `openai` is not needed. `tools()` returns `ToolDefinition`, which is declared here and assignable to OpenAI's `ChatCompletionTool`.

The package is ESM only and needs Node 22 or later. TypeScript needs `moduleResolution` set to `bundler`, `node16` or `nodenext` to see the subpath entries.

## Entry points

| Import from | For | Runs in a browser |
| --- | --- | --- |
| `@cubicecho/agent-mcp-pool` | `McpPool` and everything else a host uses | No: it spawns children |
| `@cubicecho/agent-mcp-pool/hooks` | Validating hooks and shaping what they return | Yes |
| `@cubicecho/agent-mcp-pool/servers` | Validating, importing and comparing rows | Yes |
| `@cubicecho/agent-mcp-pool/testing` | In-process servers and a test pool | No |

The root also exports everything in `/hooks` and `/servers`. It does not export `/testing`.

## The minimal pool

A server is a row. `sync()` connects every enabled row, `tools()` is what the model is offered, `call()` runs what it asked for, and `shutdown()` closes the children.

```ts
import { McpPool } from "@cubicecho/agent-mcp-pool";

const pool = new McpPool({
  clientName: "my-agent",
  clientVersion: "1.0.0",
  load: async () => [
    {
      id: "git",
      label: "Git",
      enabled: true,
      transport: "stdio",
      command: "uvx",
      args: ["mcp-server-git"],
    },
  ],
});

await pool.sync();
for (const { label, status, error } of pool.state()) {
  if (status === "error") console.error(`${label}: ${error}`);
}

const tools = pool.tools(); // pass to the model as its `tools`
console.log(tools.map((tool) => tool.function.name)); // ["git__git_status", ...]

console.log(await pool.call("git__git_status", { repo_path: "." }));
await pool.shutdown();
```

- The constructor connects nothing. Until the first `sync()`, `state()`, `tools()` and `catalog()` are empty.
- `sync()` resolves when a server fails to connect, too. Read `state()` for which did.
- `call()` returns a string for a tool message. Its arguments may be the parsed object or, while [coercion](arguments.md) is on, the model's raw JSON string.
- `id`, `label`, `enabled` and `transport` are required on every row. A row with no `enabled` is disabled.

## clientName and clientVersion

Together they are the `clientInfo` of the MCP handshake, which is all a server learns about who is calling. Set both. `clientName` defaults to `agent-mcp-pool` and `clientVersion` to this package's version, so setting only the name reports your name beside the pool's version.

## Pick a page

| The app | Reads |
| --- | --- |
| Stores rows, or shows their status | [Rows and state](rows-and-state.md), and [Editing rows](editing-rows.md) for a form |
| Runs agents that may each reach only some servers | [Scope](scope.md) |
| Has many servers, or runs for weeks | [Lifecycle](lifecycle.md) |
| Has a small context window | [Tools on demand](tools-on-demand.md), [Results](results.md) |
| Auto-approves, parallelises or caches calls | [Tool safety](tool-safety.md) |
| Shows prompts or resources | [Prompts and resources](prompts-resources.md) |
| Proxies MCP | [Raw clients](raw-clients.md) |
| Answers failures over HTTP, or sets timeouts | [Failure and timeouts](failure-and-timeouts.md) |
| Runs tools at points in a session | [Hooks](hooks.md) |
| Tells servers which conversation a call is part of | [Sessions](sessions.md) |
| Upgrades from 4.x | [Migrating to 5.0](migrating-to-5.md) |

Read [common mistakes](common-mistakes.md) in every case: most of them fail silently.
