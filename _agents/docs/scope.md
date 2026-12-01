# Scope a run to some servers

How to hold one agent run to a subset of the servers. A scope is a set of server ids passed to each method; the pool keeps no per-run state.

**A scope left out is every server. An empty scope is no servers.** An agent with no servers linked passes `[]` and is offered nothing.

```ts
import type { McpPool } from "@cubicecho/agent-mcp-pool";

export async function turn(pool: McpPool, agent: { serverIds: string[] }) {
  const servers = agent.serverIds;

  const tools = pool.tools({ servers });
  const some = pool.tools({ names: ["git__git_status"], servers });
  const catalog = pool.catalog(servers); // positional: it takes nothing else

  const answer = await pool.call("git__git_status", { repo_path: "." }, { servers });
  return { tools, some, catalog, answer };
}
```

One id goes in an array too: a bare string is [refused](common-mistakes.md#passing-one-id-as-a-string-scope).

`call()` also takes the scope alone as its third argument: `pool.call(name, input, servers)`.

| Method | Where the scope goes |
| --- | --- |
| `tools`, `search`, `describe`, `toolSafety`, `readsOnly`, `prompts`, `resources` | `servers` in its options |
| `call`, `runHooks`, `expandPrompt`, `readResource`, `complete` | `servers` in its options |
| `catalog`, `alwaysLoaded` | its one argument |
| `hookRunner` | `servers` in its options, copied when the runner is made |
| `client`, `use`, `stop`, `reconnect`, `state`, `probe` | none: these are the host's own |

## What a scoped run sees

- `call()` checks the scope itself, so a model that remembers a tool from a wider run still cannot reach it.
- A tool outside the scope is refused with the message for a tool that does not exist. The error's `code` is `out-of-scope` rather than `unknown-tool`, for the host's log. Do not show the code to the model.
- A server outside the scope is refused by `expandPrompt`, `readResource` and `complete` with the message for a server that is not configured.
- A scoped `call()` starts no server outside the scope, even when the name could be one of its tools.
- `toolSafety` answers the worst case for a tool outside the scope, and `describe` answers `undefined`.

`client()` and `use()` take no scope. Never pass them a server id a model chose.
