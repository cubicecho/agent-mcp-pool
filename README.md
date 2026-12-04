<!-- AI agents: read llms.txt and _agents/docs/ for the full, version-matched API. -->

# @cubicecho/agent-mcp-pool

A pool of long-lived [Model Context Protocol](https://modelcontextprotocol.io) clients for an agent
loop. Hand it a list of servers, and it connects them, offers all their tools to an OpenAI-compatible
model as `<slug>__<tool name>`, and runs the calls the model makes.

A stdio MCP server is a child process, and starting one per run costs more than the run. The pool keeps
connections open and shares them, and it handles what comes with that: edits to the server list, crashes,
sessions that go stale, tool names two servers both want, and runs that may reach only some of the
servers. Where the list is stored stays yours: a database table, a config file or an array.

## Install

```sh
npm install @cubicecho/agent-mcp-pool @modelcontextprotocol/client
```

Node 22 or later, ESM only.

## Quick start

Save this as `quick-start.mjs` and run `node quick-start.mjs`. The server it starts is a small echo
server that ships in the package; put the command of any stdio MCP server in its place.

```js
import { McpPool } from "@cubicecho/agent-mcp-pool";
import { echoServerPath } from "@cubicecho/agent-mcp-pool/testing";

const pool = new McpPool({
  clientName: "quick-start",
  clientVersion: "1.0.0",
  // Where your rows come from. Called again on every sync().
  load: async () => [
    {
      id: "echo",
      label: "Echo",
      enabled: true,
      transport: "stdio",
      command: process.execPath,
      args: [echoServerPath],
    },
  ],
});

await pool.sync();

// Send these to the model as its `tools`.
const tools = pool.tools();
console.log(tools.map((tool) => tool.function.name));

// Run the call the model made. The result is text for a tool message.
console.log(await pool.call("echo__add", { a: 1, b: 2 }));

await pool.shutdown();
```

## Documentation

- [Install and a first pool](https://github.com/cubicecho/agent-mcp-pool/blob/main/_agents/docs/01-install.md)
- [Rows, sync and state](https://github.com/cubicecho/agent-mcp-pool/blob/main/_agents/docs/rows-and-state.md)
- [Edit rows in a form](https://github.com/cubicecho/agent-mcp-pool/blob/main/_agents/docs/editing-rows.md), in a browser too
- [Scope a run to some servers](https://github.com/cubicecho/agent-mcp-pool/blob/main/_agents/docs/scope.md)
- [Lifecycle](https://github.com/cubicecho/agent-mcp-pool/blob/main/_agents/docs/lifecycle.md): lazy and idle servers, restarts, renewal
- [Load tools on demand](https://github.com/cubicecho/agent-mcp-pool/blob/main/_agents/docs/tools-on-demand.md)
- [Tool metadata and safety](https://github.com/cubicecho/agent-mcp-pool/blob/main/_agents/docs/tool-safety.md): approvals, parallel calls, the result cache
- [Argument coercion](https://github.com/cubicecho/agent-mcp-pool/blob/main/_agents/docs/arguments.md)
- [Tool results](https://github.com/cubicecho/agent-mcp-pool/blob/main/_agents/docs/results.md)
- [Prompts, resources and completion](https://github.com/cubicecho/agent-mcp-pool/blob/main/_agents/docs/prompts-resources.md)
- [Raw clients](https://github.com/cubicecho/agent-mcp-pool/blob/main/_agents/docs/raw-clients.md), for proxying MCP
- [Hooks](https://github.com/cubicecho/agent-mcp-pool/blob/main/_agents/docs/hooks.md): tool calls at points in a session
- [Failure, timeouts and probing](https://github.com/cubicecho/agent-mcp-pool/blob/main/_agents/docs/failure-and-timeouts.md)
- [Logging, notifications and events](https://github.com/cubicecho/agent-mcp-pool/blob/main/_agents/docs/notifications-and-events.md)
- [Elicitation](https://github.com/cubicecho/agent-mcp-pool/blob/main/_agents/docs/elicitation.md)
- [Transports, environment and connections](https://github.com/cubicecho/agent-mcp-pool/blob/main/_agents/docs/transports.md)
- [Tool names](https://github.com/cubicecho/agent-mcp-pool/blob/main/_agents/docs/naming.md)
- [Testing](https://github.com/cubicecho/agent-mcp-pool/blob/main/_agents/docs/testing.md)
- [Common mistakes](https://github.com/cubicecho/agent-mcp-pool/blob/main/_agents/docs/common-mistakes.md)
- [Every export](https://cdn.jsdelivr.net/npm/@cubicecho/agent-mcp-pool/llms.txt), as `llms.txt`
- [Changelog](https://github.com/cubicecho/agent-mcp-pool/blob/main/CHANGELOG.md)

## License

[MIT](https://github.com/cubicecho/agent-mcp-pool/blob/main/LICENSE)
