# Tool metadata and safety

What a server says about a tool beyond its schema, how to decide on an approval from it, which calls may run together, and how to answer a repeated read from memory.

## Describe one tool

```ts
import type { McpPool } from "@cubicecho/agent-mcp-pool";

export function needsApproval(pool: McpPool, qualified: string, servers: string[]) {
  const info = pool.describe(qualified, { servers });
  if (!info) return true; // unknown, out of scope or hidden: call() would refuse it
  const { readOnlyHint, destructiveHint } = info.annotations ?? {};
  return !readOnlyHint && destructiveHint !== false;
}
```

`describe()` returns the tool's `annotations`, `title`, `outputSchema`, its untouched `inputSchema`, and its `_meta` as `meta`. It never connects. `hidden: true` in its options describes a hidden tool too. `state().tools`, `catalog()` and `probe()` carry `title` and `annotations`, so a form can badge a destructive tool before it is called.

**Annotations are the server's claims, not facts.** A server that says `readOnlyHint: true` has only said so. Trust them as far as you trust the server.

## Trust a server's annotations

`trustAnnotations: true` on a row lets the pool act on them. It is off unless set, and it is the operator's decision about that server. It is read by `toolSafety()`, `readsOnly()` and the result cache, and not by `describe()`.

## Which calls may run together

```ts
import type { McpPool } from "@cubicecho/agent-mcp-pool";

/** For agent-core's `runAgentLoop({ parallel: reads, dedupeToolCalls: reads })`. */
export const readsOf = (pool: McpPool, servers: string[]) => (call: { name: string }) =>
  pool.readsOnly(call.name, { servers });

export const safety = (pool: McpPool, name: string, servers: string[]) =>
  pool.toolSafety(name, { servers }); // { readsOnly, idempotent, destructive }
```

| Field | From | Means |
| --- | --- | --- |
| `readsOnly` | `readOnlyHint` | May run beside others and be sent once |
| `idempotent` | `idempotentHint`, or a read | May be sent once. An idempotent write may still not be reordered |
| `destructive` | `destructiveHint`, true unless the tool says otherwise or only reads | May destroy something |

The answer is `{ readsOnly: false, idempotent: false, destructive: true }` for an unknown name, one outside the scope, a hidden tool, a tool with no annotations, and a row without `trustAnnotations`. Both methods are synchronous and never connect.

## Answer a repeated call from memory

```ts
import { McpPool } from "@cubicecho/agent-mcp-pool";

const pool = new McpPool({ resultCache: { ttlMs: 30_000, maxEntries: 256 } }); // the defaults
await pool.sync([
  {
    id: "notes",
    label: "Notes",
    enabled: true,
    transport: "http",
    url: "https://notes.example.com/mcp",
    trustAnnotations: true,
  },
]);

await pool.call("notes__read", { path: "a" }); // asks the server
await pool.call("notes__read", { path: "a" }); // answered from memory
await pool.call("notes__read", { path: "a" }, { cache: false }); // asks, and keeps the new answer
```

A call is cached only where all three hold: the pool has `resultCache` (`{}` for the defaults), the row sets `trustAnnotations`, and the tool declares `readOnlyHint` or `idempotentHint`. Passing `cache: true` adds nothing.

- **The key is the tool and its arguments after coercion**, whatever the key order. `{ limit: "5" }` and `{ limit: 5 }` are one entry where the schema says integer.
- **The lookup comes after the refusals**, so a run never gets an answer for a tool it may not call.
- **A failure is never cached.**
- **An answer is kept whole** and cut to the `maxResultChars` of the call that asked. A `raw` call neither reads the cache nor fills it. A `links` call is answered like any other.
- **A server's answers are dropped** when its connection closes, when its tools change, and before and after any call to it that is not read-only, an idempotent write included.
- `ttlMs` bounds what the pool cannot see, such as a file edited by something else. Keep it at the length of a turn. `0` never expires an entry, and `maxEntries: 0` holds any number; past the limit the least recently used goes.

A hit has `cached: true` on its [`call` event](notifications-and-events.md#events).
