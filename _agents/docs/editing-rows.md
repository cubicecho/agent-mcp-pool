# Edit rows in a form

How to import, validate and compare server rows, in a browser or on the server, before the pool is handed them. Both entries here import nothing from Node or the SDK at runtime.

## Import a pasted config

`fromMcpServersJson` reads the config Claude Desktop, Claude Code, Cursor, VS Code and most server READMEs use, as text or parsed:

```ts
import { fromMcpServersJson, validateServerConfig } from "@cubicecho/agent-mcp-pool/servers";

export function importPaste(text: string) {
  const rows = fromMcpServersJson(text, { env: {} });
  const problems = rows.flatMap((row) =>
    validateServerConfig(row).map((problem) => `${row.id}: ${problem}`),
  );
  return { rows, problems };
}
```

- It reads `{ "mcpServers": { … } }`, VS Code's `{ "servers": { … } }`, `{ "fs": { … } }`, and one server's bare body. A bare body needs `{ name }` for its id.
- Each key becomes the row's `id`, `slug` and `label`. `"disabled": true` becomes `enabled: false`.
- A `url` with no `type` is http. `sse` throws, because the pool speaks streamable HTTP only.
- It throws for text that is not JSON, a paste with no server, and an unknown `type`. Everything else a row can have wrong is left for `validateServerConfig`.
- `${VAR}` and `${VAR:-default}` are filled from `env`, which defaults to `process.env` where there is one. Pass `env: {}` on a server that imports other people's configs, or a paste can read this process's environment into a row. A variable with no value and no default is left as written, so the form shows what still needs filling in.

## Validate before saving

```ts
import { validateServerConfig, validateServers } from "@cubicecho/agent-mcp-pool/servers";

/** One row, from a form. */
export const rowErrors = (row: unknown) => validateServerConfig(row);

/** The whole list it is saved into. */
export function checkList(rows: unknown) {
  const errors = validateServers(rows);
  return errors.length > 0 ? { ok: false as const, errors } : { ok: true as const };
}
```

- Both take any shape and report every problem, one message each. An empty array means the row or list is fine.
- `validateServerConfig` covers a missing `id`, `label`, `enabled`, `command` or `url`, a url that is not http, a timeout that is not a whole number, an id or slug that cannot namespace tool names, an unknown `logLevel`, and the row's hooks.
- `validateServers` adds the two problems only a list can have: an id used twice, and two rows with the same effective slug. `sync()` refuses neither, so check here. See [Naming](naming.md#when-two-tools-want-one-name).
- Neither asks whether the server answers. That is [`probe()`](failure-and-timeouts.md#test-a-row-before-saving-it).

`LOG_LEVELS` lists the `logLevel` values for a select box, least severe first.

## Validate hooks alone

```ts
import { HOOK_EVENTS, hookVars, validateHooks } from "@cubicecho/agent-mcp-pool/hooks";

export const hookErrors = (hooks: unknown) => validateHooks(hooks);

/** What a template on each event may name. */
export const placeholders = Object.fromEntries(HOOK_EVENTS.map((event) => [event, hookVars(event)]));
```

`INJECT_EVENTS` and `VETO_EVENTS` are the events where `inject` and `veto` are allowed. See [Hooks](hooks.md).

## Tell whether an edit restarts the server

```ts
import { type McpServerConfig, sameConnection } from "@cubicecho/agent-mcp-pool/servers";

export const restarts = (before: McpServerConfig, after: McpServerConfig) =>
  !sameConnection(before, after);
```

It is the pool's own test, so use it instead of comparing rows yourself. A row read from `state()` has no `env` or `headers`, so compare against one read with `state({ secrets: true })` or from your own store.
