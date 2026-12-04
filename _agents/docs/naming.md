# Tool names

How a server's tool becomes the name a model calls, and what happens when two tools want the same name.

A tool is offered as `<slug>__<tool name>`. `slug` defaults to the row's `id`, and `state()` reports the effective one.

1. Every character outside `A-Z a-z 0-9 _ -` becomes `_`, so `fs.read` on `files` is `files__fs_read`. OpenAI refuses a request with any other character in a tool name, and that refusal costs the model every other tool too.
2. A name over 64 characters keeps its first 57 and ends in `_` and six hex digits of a SHA-256 of the whole name as the server gave it.

A name that fits and needs no substitution is unchanged.

## Resolve a name rather than split it

Splitting at the first `__` is exact only for some names: a shortened name is a tool its server never had, a slug may contain `__`, and substituted characters cannot be put back. With a pool at hand, resolve the name whole:

```ts
import type { McpPool } from "@cubicecho/agent-mcp-pool";

export function origin(pool: McpPool, qualified: string) {
  const info = pool.describe(qualified, { hidden: true }); // hidden: the host is asking, not a model
  return info && { serverId: info.serverId, tool: info.name };
}
```

Without a pool, `splitQualified(name)` takes a name apart at its first `__`. It returns `undefined` for a name with nothing on one side of the separator, and for a name that may have been shortened. `qualify(slug, tool)` builds the name, and `isJoinableSlug(slug)` says whether a slug's names split back exactly: no `__`, no trailing `_`, and only `A-Z a-z 0-9 _ -`.

```ts
import { isJoinableSlug, qualify, splitQualified } from "@cubicecho/agent-mcp-pool";

/** Checked when a slug is saved, so every name built from it splits back. */
export const slugProblem = (slug: string) =>
  isJoinableSlug(slug) ? undefined : `"${slug}" cannot be split back out of its tools' names`;

export const nameFor = (slug: string, tool: string) => qualify(slug, tool); // "files__fs_read" for fs.read

export function serverOf(name: string, slugs: ReadonlySet<string>) {
  const parts = splitQualified(name);
  return parts && slugs.has(parts.slug) ? parts : undefined;
}
```

The tool comes back as the model sees it, so `fs.read` comes back as `fs_read`. Match it against the server's tools with `qualify` when the name could hold such a character.

In the other direction, with a pool, find a tool by its server's name in `state()` and read `qualified`:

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
