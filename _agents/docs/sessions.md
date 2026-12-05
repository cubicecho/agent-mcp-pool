# Name a call's session

How to tell a server which session, meaning the host's conversation, a call belongs to, so a server that
groups its work by conversation can. This is the `com.cubicecho/session` extension. It is not the
transport's `Mcp-Session-Id`, which the pool manages itself.

```ts
import type { McpPool } from "@cubicecho/agent-mcp-pool";

export async function callFor(pool: McpPool, chat: { sessionId: string }, name: string, args: unknown) {
  return pool.call(name, args, { session: chat.sessionId });
}
```

- **Only a server that asks is told.** The pool sends `_meta["com.cubicecho/session"] = { id }` only to a
  server whose capabilities declare `com.cubicecho/session`. Any other server gets the call without it, so a
  third-party server can't link the calls of one conversation. A server built on `@cubicecho/mcp-host`
  declares it by installing `sessionExtension`, and reads it with `sessionOf(ctx)`.
- **Every connection says it may send one.** The pool declares the extension in its client capabilities.
- **Use an opaque id.** It is 1 to 255 printable characters without spaces, trimmed. Anything else throws a
  `TypeError` before the call is sent. Use a random id, never a name or an email.
- **It groups calls and grants nothing.** A server must not authorize with it, or change what it lists.
- **Cached results are kept per session** for a server that is told the session, since it may answer each one
  differently.
- Works on both eras: a 2025-era server declares extensions in its `initialize` result.
