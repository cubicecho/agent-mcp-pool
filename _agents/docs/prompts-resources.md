# Prompts, resources and completion

How to list the servers' prompts and resources, expand a prompt, read a resource as text, and complete an argument, under the same scope the tools have.

```ts
import type { McpPool } from "@cubicecho/agent-mcp-pool";

export async function browse(pool: McpPool, servers: string[]) {
  const prompts = await pool.prompts({ servers }); // [{ serverId, prompts, error? }]
  const resources = await pool.resources({ servers }); // [{ serverId, resources, templates, error? }]
  return { prompts, resources };
}

export async function use(pool: McpPool, serverId: string, servers: string[], signal: AbortSignal) {
  const text = await pool.expandPrompt(serverId, "greet", { name: "Ada" }, { servers, signal });
  const read = await pool.readResource(serverId, "file:///notes.md", {
    servers,
    signal,
    maxChars: 20_000,
  });
  const values = await pool.complete(
    serverId,
    { type: "ref/prompt", name: "greet" }, // or { type: "ref/resource", uri: <the template> }
    { name: "name", value: "A" },
    { language: "en" }, // the arguments already filled in
    { servers, signal },
  );
  return { text, read, values };
}
```

## Listing

- Only enabled servers in scope whose last handshake declared the capability are asked. A server that has never connected has no entry, so a lazy pool lists nothing until something connects its servers.
- A reaped or stopped server is still listed, and is connected to answer.
- Each list is read to its last page. A repeated cursor, or more than a thousand pages, is a failure.
- A server that fails keeps its entry, with an empty list and the reason in `error`. The others still answer.
- A server that declared `resources` and has no templates method lists no templates.

## One server's prompt or resource

- **`expandPrompt`** returns one string. One message arrives verbatim; several are joined with their roles in front. Content that is not text is named in brackets, as in a [tool result](results.md#the-text).
- **`readResource`** returns `{ uri, mimeType?, text, truncated }`. Text parts are verbatim and a blob is `[resource <uri> <mime>, <size> omitted]`. `maxChars` cuts the text as `truncateText` does. `mimeType` is there when every part that gave one gave the same.
- **`complete`** returns the server's suggestions, or `[]` from a server that did not declare `completions`, so a form can ask on every keystroke.

## Failures

| Failure | Rejects with |
| --- | --- |
| The server did not declare the capability (`expandPrompt`, `readResource`) | `McpPoolError` `unsupported` |
| The server is outside `servers` | `McpPoolError` `out-of-scope` |
| `signal` aborted | `McpPoolError` `aborted` |
| The server is unknown, disabled, in backoff or will not connect | `McpPoolError`, as from `client()` |
| The server refused, or the request timed out | the SDK's `McpError`, passed through |

A timeout here is the SDK's `McpError` with code `-32001`, not the `timeout` code `call()` gives. The bound is the row's `callTimeoutMs`, else the pool's, else the SDK's 60s. For a listing it covers the whole walk.

Every request goes through [`use()`](raw-clients.md), so a server that dropped its session is connected again once. `promptText(result)` and `resourceContentsText(contents)` are the same flattenings for results you fetched yourself.
