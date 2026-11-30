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

## Timeouts

The call's timeout keeps running while a person answers, so pass a longer `timeoutMs`, or set the row's `callTimeoutMs`. When the call settles first, its handler's `signal` aborts and the server is answered `cancel`.

The pool does not offer roots or sampling.
