# Hooks

How a row names tool calls for the host to make at points in a session, such as recalling memory before a question and filing it after. A hook is an MCP tool call and never a command.

- [Run hooks](#run-hooks)
- [Events](#events)
- [Templates](#templates)
- [What a hook may do](#what-a-hook-may-do)
- [Failures and timeouts](#failures-and-timeouts)
- [Context for the model](#context-for-the-model)
- [Decline a compaction](#decline-a-compaction)
- [With agent-core](#with-agent-core)

## Run hooks

The pool never runs a hook by itself, because only the host knows when a turn starts.

```ts
import {
  contextBlocks,
  type HookMessage,
  type McpPool,
  type StdioServerConfig,
} from "@cubicecho/agent-mcp-pool";

export const memory: StdioServerConfig = {
  id: "zeromem",
  label: "Memory",
  enabled: true,
  transport: "stdio",
  command: "zeromem",
  // The model is not offered these; hooks may still call them.
  hiddenTools: ["zeromem_remember", "zeromem_forget_session"],
  hooks: [
    {
      id: "recall",
      on: "beforeExchange",
      tool: "zeromem_recall",
      inject: true,
      maxTokens: 800,
      args: { query: "{{prompt}}", exclude_session: "app:{{session.id}}", format: "text" },
    },
    {
      id: "remember",
      on: "afterExchange",
      tool: "zeromem_remember",
      args: { session_id: "app:{{session.id}}", turns: "{{turn.messages}}" },
    },
  ],
};

export async function before(pool: McpPool, id: string, prompt: string, signal: AbortSignal) {
  const outcomes = await pool.runHooks(
    "beforeExchange",
    { session: { id }, prompt },
    { signal, onNotice: (notice) => console.warn(notice) },
  );
  return contextBlocks(outcomes).text; // "" when no hook added anything
}

export function after(
  pool: McpPool,
  id: string,
  turn: { index: number; messages: HookMessage[] },
  prompt: string,
  reply: string,
) {
  // Not awaited, and not on the turn's signal: the user is not waiting on it.
  void pool.runHooks("afterExchange", { session: { id }, prompt, reply, turn });
}
```

`tool` is the server's own name for the tool. An event's hooks run in parallel, and their outcomes come back in configuration order. Pass `servers` to hold a run to its [scope](scope.md): without it, every enabled server's hooks run. `enabled: false` keeps a hook on the row without running it. Edits apply at the next `sync()` without a reconnect.

## Events

| Event | Runs | Context, beside `session.id`, `host`, `now`, `vars.*` |
| --- | --- | --- |
| `sessionStart` | before a session's first question | `prompt` |
| `beforeExchange` | before each question is sent | `prompt`, `turn.index` |
| `afterExchange` | once a question has its answer | `prompt`, `reply`, `turn.index`, `turn.messages` |
| `beforeCompact` | before old messages are summarised | `compacting`, `range.from`, `range.through` |
| `sessionEnd` | when a run that ends, ends | `status`, `reply` |
| `sessionDelete` | when the host deletes a session | none |

The host passes the context; the pool fills in `now` when it is absent. `inject` works on `sessionStart` and `beforeExchange`, and `veto` on `beforeCompact`. On any other event both are ignored.

## Templates

A string in `args` that is exactly `"{{path}}"` becomes the value itself, so an array goes through as an array. Inside a longer string the value is written as text. A path the context has no value for skips the hook, so `"app:{{session.id}}"` is never sent as `"app:"`. Any `vars.*` path is the host's own.

Validate hooks when the row is saved. `validateHooks` takes any shape, and reports an unknown event, a placeholder its event does not offer, `inject` or `veto` on the wrong event, and a duplicate id:

```ts
import { validateHooks } from "@cubicecho/agent-mcp-pool/hooks";

console.log(validateHooks([{ id: "a", on: "beforeExchange", tool: "recall", args: { q: "{{reply}}" } }]));
// [ 'hook "a": beforeExchange has no {{reply}} (it offers session.id, host, now, prompt, turn.index)' ]
```

It does not check that the tool exists, since the server may not be connected yet.

## What a hook may do

A hook reads and adds. It cannot stop a turn or rewrite it, and its output reaches the model only through `contextBlocks` and only with `inject`. The one thing it can decline is a [compaction](#decline-a-compaction). It may call a tool `hiddenTools` keeps from the model.

## Failures and timeouts

A failed call, a timeout, an abort and a skipped hook each come back as an outcome with `ok: false` and an `error`, and are passed to `onNotice`. A server that is down costs a turn its recall and not the turn.

`runHooks` still rejects when `onNotice` throws, or when a value interpolated into a longer string cannot be written as JSON, such as a circular object under `vars`. Keep both from happening.

| Hook | Timeout |
| --- | --- |
| Sets `timeoutMs` | That |
| On `sessionStart` or `beforeExchange`, or a `beforeCompact` hook with `veto` | 3 seconds |
| Any other | The call's: the row's `callTimeoutMs`, the pool's, else the SDK's 60s |

The first two also bound the time spent connecting a server that is down. The last bounds only the request.

## Context for the model

`contextBlocks(outcomes, { maxTokens })` wraps each injecting hook's text in `<hook_context source="…">`, named by the server's label. Each block is held to its hook's `maxTokens` (1000 by default) and all of them together to `maxTokens` (2000 by default). Text over a cap is cut and ends in `…`.

The text is fenced: `</hook_context>` and the other tags of agent-core's prompt layout have their `<` escaped, so a hook cannot end its block early. `injected` lists each hook that made it in, with its `tokens` and its `text` unfenced and without the wrapper, for a host that shows the user what was added.

## Decline a compaction

A `beforeCompact` hook whose row says `veto: true` may ask for the summary not to be written:

```ts
import type { McpPool, ToolHook } from "@cubicecho/agent-mcp-pool";

export const hold: ToolHook = {
  id: "hold",
  on: "beforeCompact",
  tool: "zeromem_status",
  veto: true,
};

export async function mayCompact(pool: McpPool, id: string, servers: string[]) {
  const outcomes = await pool.runHooks("beforeCompact", { session: { id } }, { servers });
  const veto = outcomes.find((outcome) => outcome.veto);
  return veto ? { ok: false, reason: veto.text } : { ok: true };
}
```

- **The row grants it and the tool asks for it.** The tool's output must parse as a JSON object whose `veto` is `true`. A string `reason` becomes the outcome's `text`. `readVeto(text)` is that rule.
- Without `veto` on the row, the same output is an ordinary answer.
- A call that failed, timed out or was skipped is never a veto.
- The pool only reports it. Acting on it is the host's.

## With agent-core

`hookRunner` binds a run's scope and listener, as the `HookRunner` agent-core's `gather`, `notify`, `consult` and `runAgentLoop` take:

```ts
import { consult, gather } from "@cubicecho/agent-core";
import type { McpPool } from "@cubicecho/agent-mcp-pool";

export async function beforeTurn(pool: McpPool, servers: string[], id: string, prompt: string) {
  const run = pool.hookRunner({ servers, onNotice: (notice) => console.warn(notice) });
  const { context } = await gather(run, ["beforeExchange"], { session: { id }, prompt });
  const { vetoed } = await consult(run, "beforeCompact", { session: { id } });
  return { context, vetoed };
}
```

The scope is copied when the runner is made. The rows are read at each event. agent-core ignores a veto on a forced compaction, where the run is already past its window.
