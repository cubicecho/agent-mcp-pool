# Argument coercion

How `call()` checks a model's arguments against the tool's `inputSchema`, what it repairs, and how to turn that off. It is on by default.

| The model sent | The schema says | Sent as |
| --- | --- | --- |
| `"5"` | `integer` or `number` | `5` |
| `"true"`, `"FALSE"` | `boolean` | `true`, `false` |
| `"null"` | `null` | `null` |
| `'{"a": 1}'`, `'[1, 2]'` | `object`, `array` | the parsed value |
| `5`, `true` | `string` | `"5"`, `"true"` |
| `""` or `null`, for an optional property | a type that is neither | left out |
| the whole input as a JSON string | | the parsed object |

It reads `type`, `properties`, `items`, `required` and an `enum` of primitives, at any depth. Nothing is added, and a property the schema does not name passes through. `anyOf`, `$ref` and formats are left to the server.

What still has the wrong type, is outside an `enum`, or is missing a required property is refused before the server sees it, as an `McpPoolError` with code `invalid-arguments` and a message the model can correct from:

```text
invalid arguments for "files__read": `limit` must be an integer, got "abc"; missing required `path`
```

The refusal comes after the scope and hiding checks, so it never confirms that a tool the run may not reach exists.

## Turn it off

The nearest setting wins: the call's, then the row's, then the pool's. Off sends the input exactly as given. Turn it off on the row of a server whose schemas are wrong.

```ts
import { McpPool, type StdioServerConfig } from "@cubicecho/agent-mcp-pool";

const legacy: StdioServerConfig = {
  id: "legacy",
  label: "Legacy",
  enabled: true,
  transport: "stdio",
  command: "legacy-server",
  coerceArguments: false, // this server
};

const pool = new McpPool({ coerceArguments: true }); // the pool; true is the default
await pool.sync([legacy]);
await pool.call("legacy__run", { count: "5" }, { coerce: false }); // this call
```

## Use it on its own

For arguments you send through a [raw client](raw-clients.md):

```ts
import { coerceArguments } from "@cubicecho/agent-mcp-pool";

const { args, problems } = coerceArguments('{"limit": "5"}', {
  type: "object",
  properties: { limit: { type: "integer" } },
});
console.log(args, problems); // { limit: 5 } []
```
