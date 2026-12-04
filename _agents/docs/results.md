# Tool results

What `call()` returns: the text a result is flattened to, how to cap it, and how to get the links or the raw blocks instead.

## The text

`call()` returns a string for a tool message. A result's content blocks are joined with newlines:

| Block | Becomes |
| --- | --- |
| `text` | its `text` |
| `resource` with text | the resource's `text` |
| `resource` with a blob | `[resource <uri> <mime>, <size> omitted]` |
| `resource_link` | `[resource_link <uri> — <name>: <description>]` |
| `image`, `audio` | `[image image/png, 42 KB omitted]` |
| anything else | `[<type> content]` |

- A result with no text and a `structuredContent` becomes that structure as JSON. Text that only repeats the structure, pretty-printed, becomes the compact JSON.
- A result with nothing at all becomes `(no output)`.
- A result with `isError` is thrown as an `McpPoolError` with code `tool-error` and the text as its message.

`resultText(result)` is the same flattening, for a `tools/call` result you fetched through a [raw client](raw-clients.md) or with `raw: true`. It returns `""` for a result with nothing in it, or `fallback` where you pass one. `isToolError(result)` says whether the result is the tool reporting a failure:

```ts
import { type CallToolResult, isToolError, resultText } from "@cubicecho/agent-mcp-pool";

export function answer(result: CallToolResult): string {
  if (isToolError(result)) {
    throw new Error(resultText(result, { fallback: "The tool failed and said nothing more." }));
  }
  return resultText(result);
}
```

## Cap the size

The nearest setting wins: the call's, then the row's, then the pool's. Unset is no cap, and `0` removes one.

```ts
import { type HttpServerConfig, McpPool } from "@cubicecho/agent-mcp-pool";

const fetcher: HttpServerConfig = {
  id: "fetch",
  label: "Fetch",
  enabled: true,
  transport: "http",
  url: "https://fetch.example.com/mcp",
  maxResultChars: 4_000, // this server
};

const pool = new McpPool({ maxResultChars: 16_000 }); // the pool
await pool.sync([fetcher]);
await pool.call("fetch__get", { url: "https://example.com" }, { maxResultChars: 0 }); // this call
```

Over the cap, two thirds of the budget come from the start of the text and one third from its end, with the marker on its own line between. The cap includes the marker.

```text
[truncated: kept 15958 of 204800 chars]
```

A `tool-error` message is cut the same way. `truncateText(text, maxChars)` is the same cut, exported.

## Get the links too

`links: true` returns `{ text, links }`: the text for the model, and the result's `resource_link` blocks for the host to keep.

```ts
import type { McpPool } from "@cubicecho/agent-mcp-pool";

/** agent-core's dispatcher. */
export const dispatcher = (pool: McpPool, servers: string[]) => (call: { name: string; args: unknown }) =>
  pool.call(call.name, call.args, { servers, links: true });
```

- `text` is exactly what `call()` returns without the option, and `isError` still throws.
- `links` is always an array, in the server's order. A link whose `annotations.audience` leaves out `"user"` is dropped from it; its uri is still in `text`. An embedded `resource` is not a link.
- `ToolAnswer` is assignable to agent-core's type of the same shape.
- `resultLinks(result)` reads the links off a result you already have.

## Get the raw result

```ts
import type { McpPool } from "@cubicecho/agent-mcp-pool";

export async function render(pool: McpPool, servers: string[]) {
  const result = await pool.call("charts__render", { kind: "bar" }, { servers, raw: true });
  return { failed: result.isError === true, blocks: result.content };
}
```

`raw: true` keeps the scope check, hiding, coercion and the timeout. Nothing is truncated, an `isError` result is returned and not thrown, and the [result cache](tool-safety.md#answer-a-repeated-call-from-memory) is not used. It outranks `links`.
