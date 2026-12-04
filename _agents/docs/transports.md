# Transports, environment and connections

What a stdio child inherits, how http servers are reached and kept alive, how to sign in to one with OAuth, and how to plug in a transport of your own.

- [The child's environment](#the-childs-environment)
- [Connections to http servers](#connections-to-http-servers)
- [Servers that want a login](#servers-that-want-a-login)
- [A transport of your own](#a-transport-of-your-own)

## The child's environment

A stdio child inherits all of `process.env`, secrets included. `childEnv` is the list of variable names to pass on instead:

```ts
import { McpPool, MINIMAL_CHILD_ENV } from "@cubicecho/agent-mcp-pool";

export const pool = new McpPool({ childEnv: [...MINIMAL_CHILD_ENV, "HTTPS_PROXY"] });
```

The row's `env` is added on top. The SDK also adds its own short list of variables, such as `HOME`, `PATH`, `SHELL` and `USER`, so `childEnv: []` still passes those. A server that needed a variable you left out fails to start, and its stderr is the row's `error` in `state()`.

### Exactly the environment you list

`exactEnv: true` spawns the child through `ChildTransport` instead, which adds nothing: the child gets the `childEnv` variables and the row's `env`, and no others. Turn it on with a transport factory:

```ts
import { createTransport, McpPool } from "@cubicecho/agent-mcp-pool";

export const pool = new McpPool({
  childEnv: ["PATH", "HOME", "LANG", "TERM", "USER"],
  createTransport: (config, options) =>
    createTransport(config, { ...options, exactEnv: true, closeGraceMs: 5_000 }),
});
```

Stopping the child closes its stdin, then sends `SIGTERM`, then `SIGKILL`, waiting `closeGraceMs` (2 seconds by default) after each step. It spawns with Node's own `spawn` and no shell, so on Windows a `.cmd` command needs its extension.

To build one yourself, for a child that runs as another user and is signalled through a helper, pass the whole environment and a `signal` hook. `childEnvironment(allowed, own, base?)` builds the environment the way `createTransport` does:

```ts
import { ChildTransport, childEnvironment, MINIMAL_CHILD_ENV } from "@cubicecho/agent-mcp-pool";

declare function signalAs(pid: number | undefined, signal: string): Promise<void>;

export const transport = new ChildTransport({
  command: "uvx",
  args: ["mcp-server-fetch"],
  env: childEnvironment(MINIMAL_CHILD_ENV, { FETCH_TIMEOUT: "30" }),
  signal: (child, signal) => signalAs(child.pid, signal),
});
```

## Connections to http servers

The pool reaches http servers with `keepAliveFetch()`, which keeps an idle connection for 30 seconds. Node's own `fetch` keeps one for 4, so a call after a pause would open a new one.

```ts
import { keepAliveFetch, McpPool } from "@cubicecho/agent-mcp-pool";

export const patient = new McpPool({ fetch: keepAliveFetch(120_000) }); // another idle time

/** Or a fetch of your own, for a proxy. */
export const proxied = (viaProxy: typeof fetch) => new McpPool({ fetch: viaProxy });
```

- A server that answers `Keep-Alive: timeout=N` is taken at its word. Node's http server sends `timeout=5` unless its `keepAliveTimeout` is raised, so raise it on a server you run.
- A number above what a load balancer allows gets connections closed under the client.
- Each `keepAliveFetch()` has its own connections. Make one and share it.
- `createTransport` and the free `probe()` take `fetch` too, and share one `keepAliveFetch()` when given none. `pool.probe()` uses the pool's.

## Servers that want a login

Give the row an `authProvider`, the SDK's `OAuthClientProvider`. The transport signs each request with its token and refreshes it:

```ts
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type { McpPool } from "@cubicecho/agent-mcp-pool";

export async function connect(pool: McpPool, authProvider: OAuthClientProvider) {
  await pool.sync([
    {
      id: "ha",
      label: "Home Assistant",
      enabled: true,
      transport: "http",
      url: "https://ha.example/api/mcp",
      authProvider,
    },
  ]);
}

/** After the provider holds tokens: the next use connects at once. */
export const signedIn = (pool: McpPool) => pool.stop("ha");
```

With nothing to refresh, the SDK calls the provider's `redirectToAuthorization` and the connect fails with an `UnauthorizedError`, recorded like any failed connect. Opening that URL, taking the code at a callback, and calling the SDK's `auth(provider, { serverUrl, authorizationCode })` are the host's. Then `stop(id)` clears the backoff.

The provider is not part of what decides a restart, and `state()` never reports it.

## A transport of your own

`createTransport` replaces how every connection is built, for a socket, a worker or a [test](testing.md):

```ts
import { createTransport, McpPool, type TransportFactory } from "@cubicecho/agent-mcp-pool";

const build: TransportFactory = (config, options) => {
  console.log("dialling", config.transport);
  return createTransport(config, options); // the default
};

export const pool = new McpPool({ createTransport: build });
```

It gets the row and the pool's `childEnv` and `fetch`, and returns an unconnected SDK `Transport`. Throwing fails the connect like a child that will not start. `pool.probe()` uses it, and the free `probe()` takes it as an option. `readStderrTail(transport)` collects the end of a stdio child's stderr; call it before connecting.
