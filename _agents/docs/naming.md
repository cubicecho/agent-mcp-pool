# Tool names

How a server's tool becomes the name a model calls, and what happens when two tools want the same name.

A tool is offered as `<slug>__<tool name>`. `slug` defaults to the row's `id`, and `state()` reports the effective one.

1. Every character outside `A-Z a-z 0-9 _ -` becomes `_`, so `fs.read` on `files` is `files__fs_read`. OpenAI refuses a request with any other character in a tool name, and that refusal costs the model every other tool too.
2. A name over 64 characters keeps its first 57 and ends in `_` and six hex digits of a SHA-256 of the whole name as the server gave it.

A name that fits and needs no substitution is unchanged. `qualify(slug, tool)` builds a name by these rules, and `SEPARATOR` is the `__`.

## Resolve a name, never split it

The first `__` is not a boundary: a shortened name is a tool its server never had, a slug may contain `__`, and substituted characters cannot be put back.

```ts
import type { McpPool } from "@cubicecho/agent-mcp-pool";

export function origin(pool: McpPool, qualified: string) {
  const info = pool.describe(qualified, { hidden: true }); // hidden: the host is asking, not a model
  return info && { serverId: info.serverId, tool: info.name };
}
```

In the other direction, find a tool by its server's name in `state()` and read `qualified`:

```ts
import type { McpPool } from "@cubicecho/agent-mcp-pool";

export const qualifiedName = (pool: McpPool, serverId: string, tool: string) =>
  pool
    .state()
    .find(({ id }) => id === serverId)
    ?.tools.find(({ name }) => name === tool)?.qualified;
```

## When two tools want one name

Nothing is overwritten. The loser is left out of `tools()`, `catalog()` and `call()`, and the clash is logged once at `error`.

| Clash | Keeps the name |
| --- | --- |
| Two rows with one effective slug | The lower `id`, compared as strings, so `"10"` beats `"9"` |
| Two tools of one server, such as `fs.read` and `fs_read` | The one listed first |

A slug clash counts **every** row, a disabled, stopped or failed one included. Disabling the winner does not free the name; give one row another slug.

Check a list before saving it. `sync()` does not refuse one, since one bad row would take every server down:

```ts
import { validateServers } from "@cubicecho/agent-mcp-pool";

export const problems = (rows: unknown) => validateServers(rows);
```
