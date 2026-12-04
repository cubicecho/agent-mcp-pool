# Migrating to 5.0

What changes for a host moving from 4.x, built on the v1 SDK, to 5.0, built on the v2 client SDK that speaks both the 2025 protocol and 2026-07-28.

## Dependencies

```sh
npm uninstall @modelcontextprotocol/sdk
npm install @modelcontextprotocol/client
npm install -D @cubicecho/mcp-host # only for @cubicecho/agent-mcp-pool/testing
```

The peer is now `@modelcontextprotocol/client` ^2.4. `client()` and `use()` hand back its `Client`, so code that calls the SDK directly moves to v2 too:

| v1 | v2 |
| --- | --- |
| `@modelcontextprotocol/sdk/client/index.js`, `/types.js`, `/client/auth.js` | `@modelcontextprotocol/client` |
| `@modelcontextprotocol/sdk/client/stdio.js` | `@modelcontextprotocol/client/stdio` |
| `McpError`, `ErrorCode` | `ProtocolError`, `ProtocolErrorCode` for what a server answered; `SdkError`, `SdkErrorCode` for what the client decided (timeouts, a closed connection) |
| `StreamableHTTPError` (`.code` is the HTTP status) | `SdkHttpError` (`.status`) |
| `client.setRequestHandler(SomeRequestSchema, ...)` | `client.setRequestHandler("method/name", ...)` |
| `client.callTool(params, schema, options)` | `client.callTool(params, options)` |
| `client.listTools()` reads one page | with no cursor it reads every page |

`ResourceTemplate`, re-exported from the root, is still the type it was: v2 names it `ResourceTemplateType`.

## Protocol eras

Every connection now asks the server for 2026-07-28 first and falls back to the 2025 `initialize` handshake. `state()` and `probe()` report which as `era`: `modern` or `legacy`.

- A `modern` server takes no `logLevel`: the 2026 revision has no `logging/setLevel`.
- A `modern` server sends list changes only on a stream the pool opens, which it does after connecting. `onNotification` sees them as before.
- A `modern` server asks for input by answering the call with an input request. The pool's `onElicit` and a call's `onElicit` answer it the same way, and `call()` still resolves to the final result.
- A stdio server that exits on a request it does not know before `initialize` cannot be connected with the probe. Set `protocol: "legacy"` on the pool for it. The probe runs in the one child the pool spawns, not in a second one.
- `sessionLost(transport, error, era)` takes the era. It is never true on `modern`, which has no session.

## Testing

`echoServer()` is now built on `@cubicecho/mcp-host` and speaks both eras, settling on `modern`. `legacyOnly: true` serves only 2025. It returns an `EchoServer`: the low-level SDK `Server` is gone, so replace a handler with the `handlers` option, and reach the running instance as `.live` (`.live.sendToolListChanged()`, `.live.close()`). `echoServerFactory()` serves the same server over HTTP.
