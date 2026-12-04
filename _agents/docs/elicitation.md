# Elicitation: answer a server's questions

How to let a server ask the user something in the middle of a tool call, pool-wide or per call. With neither option set the pool does not declare the capability, so a server refuses to ask and its tool fails.

## Pool-wide

```ts
import { McpPool } from "@cubicecho/agent-mcp-pool";

declare function askUser(message: string, signal: AbortSignal): Promise<string | undefined>;

export const pool = new McpPool({
  clientName: "my-agent",
  onElicit: async (serverId, params, { signal }) => {
    const name = await askUser(`${serverId}: ${params.message}`, signal);
    return name ? { action: "accept", content: { name } } : { action: "decline" };
  },
});
```

`params` carries `requestedSchema` for a form, or `url` for a link to open. Only `form` is declared unless `elicitationModes: ["form", "url"]` says the host can open a link. A handler that throws is logged and answered `cancel`.

## Per call

A host with several conversations on one server asks the person whose call caused the question. `elicitation: true` declares the capability with no pool-wide handler:

```ts
import { type ElicitHandler, McpPool } from "@cubicecho/agent-mcp-pool";

const pool = new McpPool({ clientName: "my-agent", elicitation: true });

export const remove = (path: string, ask: ElicitHandler) =>
  pool.call("files__delete", { path }, { timeoutMs: 5 * 60_000, onElicit: ask });
```

A question goes to the first of these:

1. the call running on that connection, when it is the only request running there and it has an `onElicit`;
2. the pool's `onElicit`;
3. nobody, and it is answered `decline`.

The SDK does not say which call a question belongs to, so with two requests running on one server neither call's handler is asked.

A question the server sends again under the same request id, as a resumed stream replays it, gets the first one's answer while that call runs. The handler is asked once.

## Timeouts

The call's timeout keeps running while a person answers, unless the call sets `pauseTimeoutOnElicit`. Then the clock stops while a question attributed to the call waits, and runs on with what was left once it is answered. That question goes to the call's `onElicit`, else the pool's.

```ts
import type { ElicitHandler, McpPool } from "@cubicecho/agent-mcp-pool";

export const remove = (pool: McpPool, path: string, ask: ElicitHandler) =>
  pool.call("files__delete", { path }, {
    timeoutMs: 30_000, // the tool's own work
    pauseTimeoutOnElicit: true, // a person reading the question is not the tool being slow
    elicitTimeoutMs: 10 * 60_000, // how long one question may wait
    onElicit: ask,
  });
```

`elicitTimeoutMs` bounds one question's wait: past it, the handler's `signal` aborts and the server is answered `cancel`. Set it on the pool for every question, or on a call for the questions that call answers. Without it, a paused call waits on a person until its `signal` aborts.

When the call settles first, its handler's `signal` aborts and the server is answered `cancel`. A paused call that runs out of time on its own work still fails with `timeout`.

The pool does not offer roots or sampling.
