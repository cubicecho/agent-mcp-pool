# Rows, sync and state

How a server is described, how the pool is reconciled against a list of them, and what `state()` reports back. Read this when the app stores its own server rows or draws their status.

- [A row](#a-row)
- [Which edits restart a server](#which-edits-restart-a-server)
- [Where rows come from](#where-rows-come-from)
- [Reading state](#reading-state)
- [Credentials in state](#credentials-in-state)
- [Instructions and capabilities](#instructions-and-capabilities)
- [Noticing changed tools](#noticing-changed-tools)

## A row

A row is one of two shapes, told apart by `transport`. Each carries only its own fields, so an object literal with the other's fields fails TypeScript's excess-property check.

```ts
import type { HttpServerConfig, McpServerConfig, StdioServerConfig } from "@cubicecho/agent-mcp-pool";

const git: StdioServerConfig = {
  id: "git",
  label: "Git",
  enabled: true,
  transport: "stdio",
  command: "uvx",
  args: ["mcp-server-git"],
  env: { GIT_AUTHOR_NAME: "agent" },
  cwd: "/srv/repo",
};

const docs: HttpServerConfig = {
  id: "docs",
  slug: "library_docs",
  label: "Docs",
  enabled: true,
  transport: "http",
  url: "https://mcp.example.com/mcp",
  headers: { Authorization: "Bearer token" },
};

export const rows: McpServerConfig[] = [git, docs];
```

- `id` is how the host addresses the server: scopes, `client()`, `stop()` and every event use it.
- `slug` namespaces its tools (`library_docs__search`) and defaults to `id`. See [Naming](naming.md).
- `cwd` defaults to this process's. Set it for a server that resolves relative paths, such as a filesystem root or a sqlite file, against its working directory.
- `http` is streamable HTTP. There is no SSE transport.
- Every other field is optional, and `null` means the same as absent. The pages that cover them are [Lifecycle](lifecycle.md), [Failure and timeouts](failure-and-timeouts.md), [Tools on demand](tools-on-demand.md), [Tool safety](tool-safety.md) and [Hooks](hooks.md).

## Which edits restart a server

Only a change to what the connection is made of: `enabled`, `transport`, `command`, `args`, `env` and `cwd`, or `url` and `headers`. Absent, `null` and empty are the same. Any other edit is taken by the next `sync()` without a restart: a new `slug` or `label` renames the tools in place, and timeouts, `hiddenTools` and `hooks` apply from the next time they are read. `sameConnection(a, b)` is this test, exported for a host that decides before handing the row over.

`authProvider` is not compared, so a different provider object is used from the next connect.

## Where rows come from

Give the pool a `load`, and call `sync()` at boot and `syncSoon()` after every write:

```ts
import { McpPool, type McpServerConfig } from "@cubicecho/agent-mcp-pool";

const table = new Map<string, McpServerConfig>();
const pool = new McpPool({ clientName: "my-agent", load: async () => [...table.values()] });

await pool.sync();

export function save(row: McpServerConfig) {
  table.set(row.id, row);
  pool.syncSoon();
}

export async function status() {
  await pool.flush(); // reconciles an owed write now, so the answer includes it
  return pool.state();
}
```

- `syncSoon()` waits 50ms, so a hook inside a transaction does not read the table before its own write commits, and a batch of edits is one reconcile.
- `flush()` pays off an owed `syncSoon()` and waits for whatever is queued. It never rejects; a failed sync is logged.
- `sync()` rejects when `load` rejects. A server that cannot connect does not reject it.

Without a `load`, pass the rows every time:

```ts
import { McpPool, type McpServerConfig } from "@cubicecho/agent-mcp-pool";

const pool = new McpPool({ clientName: "my-gateway" });

export async function reconcile(rows: McpServerConfig[]) {
  await pool.sync(rows);
}

export async function closeAll() {
  await pool.sync([]); // closes and forgets every server
}
```

On such a pool, `sync()` and `reconnect(id)` with no rows reject with an `McpPoolError` of code `no-configs` and close nothing. `syncSoon()` logs the same refusal. Calls to `sync()` are queued, so they never run at once.

The pool copies each row. Editing an object already passed to `sync()` changes nothing until it is synced again.

## Reading state

`state()` reports every configured server in the order it was configured, with a copy of its row as `config`. Keep no second copy of the rows beside it: that one goes stale on the next `load`-driven sync.

```ts
import type { McpPool } from "@cubicecho/agent-mcp-pool";

export function report(pool: McpPool) {
  return pool.state().map(({ id, slug, label, config, status, error, tools, pid, startedAt }) => ({
    id,
    slug, // the effective namespace: the row's slug, else its id
    label, // the effective display name: the row's label, else its slug
    transport: config.transport,
    status,
    error,
    pid,
    startedAt,
    tools: tools.map((tool) => tool.qualified),
  }));
}
```

| `status` | Means |
| --- | --- |
| `disabled` | The row's `enabled` is false |
| `idle` | No connection, and nothing wrong: lazy, reaped or stopped. The next use connects it |
| `connecting` | Shaking hands |
| `ready` | Connected |
| `error` | Failed or crashed, and waiting out its backoff. `error` says why |

- Each of `tools` has `name`, the server's own, and `qualified`, what the model is offered and `call()` takes. In `catalog()` the qualified name is under `name`.
- `hidden` marks a tool `hiddenTools` keeps from the model. It is still listed here, so a form can offer to unhide it.
- `stale: true` means `tools` is a cold server's [last-known list](lifecycle.md#what-a-cold-server-offers).
- `pid` is the stdio child's, and absent over http. `startedAt` is when this connection became ready. Both are absent while nothing is connected. A `startedAt` that keeps moving is a server that is crash-looping.

## Credentials in state

`config` leaves out `env` and `headers`, so `state()` can be sent to a browser. Ask for them where the form is rendered on the server:

```ts
import type { McpPool } from "@cubicecho/agent-mcp-pool";

export const forEditing = (pool: McpPool) => pool.state({ secrets: true });
```

`authProvider` is never reported. A token in `args`, in `url` or in a hook's `args` is reported, secrets or not: put credentials in `env` and `headers`.

## Instructions and capabilities

`instructions` and `capabilities` are what the server's handshake returned. They are kept through a reap, a `stop()` and a redial of the same connection, and dropped by a crash, a failed connect or a row that now reaches something else. A server that never connected has none. Reading them connects nothing, so they can go straight into a system prompt:

```ts
import { type McpPool, serversWith } from "@cubicecho/agent-mcp-pool";

export function guidance(pool: McpPool) {
  return pool
    .state()
    .flatMap(({ label, instructions }) => (instructions ? [`## ${label}\n${instructions}`] : []))
    .join("\n\n");
}

/** Connected servers whose handshake declared prompts. */
export const withPrompts = (pool: McpPool) => serversWith(pool.state(), "prompts");
```

`era` is the protocol era the same handshake settled on: `modern` (2026-07-28) or `legacy` (2025). A `modern` server takes no `logLevel` and pushes nothing unasked; the pool opens a `subscriptions/listen` stream for its list changes. `protocol: "legacy"` on the pool skips the 2026 probe, for a stdio server that exits on a request it does not know before `initialize`.

Do not read them through `client()`, which connects an idle server. `serversWith` counts only `ready` servers. Both fields are reported under `indexTools: false`, unlike `tools`. Scoped runs read `instructions` from [`catalog()`](tools-on-demand.md).

## Noticing changed tools

`toolsFingerprint` is a hash of what a server last listed: every tool's name, description, input schema and annotations. Store it when an operator approves a server, and compare it later:

```ts
import type { McpPool, McpServerConfig } from "@cubicecho/agent-mcp-pool";

const approved = new Map<string, string>();

export async function approve(pool: McpPool, row: McpServerConfig) {
  const { ok, toolsFingerprint } = await pool.probe(row);
  if (ok) approved.set(row.id, toolsFingerprint);
}

export function changed(pool: McpPool) {
  return pool
    .state()
    .filter(({ id, toolsFingerprint }) => toolsFingerprint && toolsFingerprint !== approved.get(id))
    .map(({ id }) => id);
}
```

It moves when the list does: a reconnect to an upgraded server, a `tools/list_changed`, a re-list. It does not move when the row is renamed, or the same tools or schema keys arrive in another order. A cold server reports its last-known list's. It is absent while there is no list. `toolsFingerprint(tools)` hashes a `tools/list` result you fetched yourself.
