# Domain model

The words this repo uses, and how the things they name relate. The code, the doc comments and
`_agents/docs/` use these and no synonyms.

| Term | Means |
| --- | --- |
| **Server** | An MCP server the pool is configured to reach: a stdio command or an http url |
| **Row** | The configuration of one server (`McpServerConfig`), owned by the consumer. The pool holds a copy |
| **Entry** | The pool's record of one row: its copy, its status, its client and its tools. Internal; reported by `state()` |
| **Connection** | One open client to a server. An entry has at most one, and outlives many |
| **Slug** | The namespace of a server's tools: the row's `slug`, else its `id` |
| **Qualified name** | `<slug>__<tool name>` as the model sees it: substituted, at most 64 characters, resolved whole |
| **Index** | Qualified name to tool and client, over every `ready` and `idle` entry. What `tools()` and `call()` read |
| **Run** | One agent turn. The pool keeps nothing per run |
| **Scope** | The server ids a run may reach. Absent is every server, empty is none |
| **Use** | What a request makes of a server: it restarts the idle clock and connects a cold server |
| **Hook** | A tool call a row names for the host to make at a point in a session |
| **Host**, **consumer** | The program that owns the pool, its rows and its process |

## Entry states

| Status | Enters when | Leaves when |
| --- | --- | --- |
| `disabled` | the row's `enabled` is false | the row is enabled |
| `idle` | lazily registered, reaped or stopped | a use, `reconnect()`, or an edit to how it is reached on an eager pool |
| `connecting` | it is being dialled | the handshake and the tool list finish or fail |
| `ready` | connected | it is reaped, stopped, replaced, or the connection closes |
| `error` | a dial failed or a connection closed on its own | a sync or use past the backoff, `reconnect()`, or `stop()` |

**Cold** is `idle`. A cold entry may hold a **last-known** tool list, marked `stale`; an `error` entry never
holds one. **Parked** is closed on purpose and able to come back: what a reap and a `stop()` both do.

A connection is **replaced** by a **redial** (the server failed, dropped its session, or did not answer a
ping), a **recycle** (past its age) or a `reconnect()`.
