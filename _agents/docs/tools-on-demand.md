# Load tools on demand

How to send a model a catalogue and a few schemas instead of every tool's, for a context window that cannot hold them all. Nothing on this page connects a server: a cold one answers from its last-known list.

```ts
import type { McpPool, ToolDefinition } from "@cubicecho/agent-mcp-pool";

/** What the model is sent before it asks for anything. */
export function firstRequest(pool: McpPool, servers: string[], prompt: string) {
  const catalog = pool.catalog(servers); // every name and description, no schemas
  const likely = pool.search(prompt, { servers, limit: 8 }); // the catalogue, cut to this turn
  const tools = pool.tools({ names: pool.alwaysLoaded(servers), servers });
  return { catalog, likely, tools };
}

/** The schemas a model asked for by name. */
export function load(pool: McpPool, servers: string[], names: string[]): ToolDefinition[] {
  return pool.tools({ names, servers });
}
```

## The pieces

- **`catalog(servers)`** returns one entry per ready or cold server that offers a tool: `id`, `label`, and `tools` with the qualified name, description, title, annotations and `tokens`. `name` here is the **qualified** name. `state().tools` has the server's own under `name` and this one under `qualified`.
- **`instructions`** on an entry is what the server's handshake told a model about its tools, with `instructionsTokens` beside it. Both are absent where the server said nothing.
- **`search(query, { servers, limit })`** returns the same shape holding only matches: servers ordered by their best tool, tools best first, 10 in all unless `limit` says. It ranks by shared words: the tool's name, then title, then description, then the server's slug and label. Names split on punctuation and camelCase, and `read`, `reads` and `reading` are one word. `rankTools(query, tools)` ranks a list of your own the same way.
- **`alwaysLoad`** on a row names the tools a model should have from the first turn, by the server's own names. `alwaysLoaded(servers)` answers with their qualified names, leaving out any the server does not offer or the row hides.
- **`tools({ names, servers })`** returns definitions in the order of `names`, each once. A name nothing offers is skipped and logged. An empty `names` returns nothing; leave it out for every tool.

The definitions are the pool's own objects and are frozen. Copy one before changing it. `parameters` inside is the server's schema and is not frozen; do not edit it.

## Hide tools from the model

```ts
import type { StdioServerConfig } from "@cubicecho/agent-mcp-pool";

export const memory: StdioServerConfig = {
  id: "memory",
  label: "Memory",
  enabled: true,
  transport: "stdio",
  command: "memory-server",
  alwaysLoad: ["recall"],
  hiddenTools: ["remember", "forget"],
};
```

A hidden tool is left out of `tools()`, `catalog()`, `search()` and `alwaysLoaded()`, and `call()` refuses it as one that does not exist. The host's own calls pass `{ hidden: true }`, and [hooks](hooks.md) do so themselves. Never pass it for a name a model sent. Edits to either list apply at the next `sync()` without a reconnect.

## Count the cost

`tokens` on every tool in `catalog()`, `search()` and `state()` estimates its whole definition, at four characters a token over the JSON `tools()` returns.

`tools()` logs through `log.info` when the set it returns comes to more than `toolsTokenWarning` tokens (3000 by default, `0` for never). It says so once, and again only for a larger set. A runtime with a small default context, such as Ollama's 4096, truncates an oversized request without an error.

## Cap descriptions

OpenAI refuses a request whose function description is over 1024 characters, and one long description fails the whole request:

```ts
import { McpPool, type McpServerConfig } from "@cubicecho/agent-mcp-pool";

export const forOpenAi = (load: () => Promise<McpServerConfig[]>) =>
  new McpPool({ load, maxDescriptionChars: 1024 }); // unset is no cap
```

The count includes the `[Label] ` prefix the pool adds. `state()`, `catalog()` and `describe()` still report the server's text in full.

## Tool order

`tools()` answers in configuration order, then each server's own order, and a server that lists its tools again keeps its place. A prompt cache keyed on the tool array survives a change to one server's tools up to that server.
