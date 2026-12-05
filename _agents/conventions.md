# Conventions

The invariants the code keeps, for anyone changing it. Each one is here because breaking it is easy and
the break is quiet. What a consumer needs to know of them is in [`docs/`](docs/01-install.md).

- [Choices](#choices)
- [Scope and names](#scope-and-names)
- [Connections and the queue](#connections-and-the-queue)
- [Tool lists](#tool-lists)
- [Calls and results](#calls-and-results)
- [What the pool reports](#what-the-pool-reports)
- [Attribution](#attribution)
- [Hooks](#hooks)
- [Packaging](#packaging)

## Choices

| Choice | Why |
| --- | --- |
| **`@modelcontextprotocol/client` as a peer** | `client()` hands the consumer a real `Client`, so the SDK has to be *their* copy. Two copies in one process means two versions of the protocol and a type that does not match itself. |
| **No `openai` dependency at all** | `tools()` returns a locally declared `ToolDefinition`, assignable to `OpenAI.ChatCompletionTool` because TypeScript is structural. As a required peer it cost a consumer that never calls a model 24MB for two erased type positions; `openai` stays a devDependency, and a test annotation holds the two shapes together. |
| **No agent-core dependency** | `HookRunner`, `ToolAnswer`, `ResourceLink` and `CatalogServer` are declared structurally for the same reason. The hook-runner tests hold the first assignable. |
| **`undici` as a dependency** | Node exposes no way to set the idle time of its own `fetch`, and a global dispatcher would change every request the consumer makes rather than the pool's. |
| **Vitest over `node:test`** | The suites spawn real child processes and assert on what is left running afterwards; the `--coverage` integration is what found the untested http transport. |
| **`.ts` import specifiers** | With `rewriteRelativeImportExtensions`, source imports resolve as written and are rewritten on build — no `.js` that means `.ts`. |

## Scope and names

**Absent scope is every server; empty scope is none.** `tools`, `catalog` and `call` all take an
optional set of ids, and the two cases must never collapse — "this agent has no servers linked"
is a real and correct state, and collapsing it silently gives a scoped run the whole pool.

**A wake is scoped and targeted.** The servers a name could have come from, inside the run's
scope — not every idle one, and not every failed one. Refusing after the child is up refuses
nothing that matters, and starting it tells the caller the server exists.

**Two arguments of the same type get named, not ordered.** `tools({ names, servers })` takes one
object because the positional pair was two collections of strings, and transposing them answered
with an empty array — indistinguishable from a run scoped to servers that offer nothing.

**A qualified name is resolved whole, never split on `__`.** Names past 64 characters keep 57 of
them plus a hash of the whole, so the split of a shortened name is a tool its server never had.

**A wire name is what OpenAI accepts, not what MCP allows.** `[A-Za-z0-9_-]` only — a dot is legal
in an MCP tool name and illegal in a `function.name`, and the API refuses the request rather than
the tool, so one server's `fs.read` costs the model every other server's tools. The hash on a
truncated name is of the name *before* the substitution, or `a.b` and `a_b` stop being distinguishable
exactly when the hash is the only thing left distinguishing them.

**Nothing is silently overwritten in the index.** Two rows with the same slug, or two tool names
that substitute alike, get a deterministic winner — the lower id, the earlier listing — and the
loser is left out of `tools()`, `catalog()` and `call()` alike, and logged once. Decided over
every entry, not just the `ready` ones: a tie broken among those is a tie broken by the idle
clock, so the name moves after a reap and moves back on the next call.

**A bad list is refused at save time, not by `sync()`.** `validateServers` exists because a
duplicate id or a shared slug is invisible to `validateServerConfig` — one row cannot see it. It
is not wired into `sync()` on purpose: rows are edited from a UI, and throwing on one bad row
takes down every other server in the pool.

**mcp-router's namespacing is not this one.** It looks identical, but it splits names a *foreign* MCP
client invented, longest-prefix-first, and applies the same scheme to resource URIs and prompt names.
Unify the two on this truncation and its resource URIs corrupt.

## Connections and the queue

**Reconciles are queued, never concurrent.** Two interleaving syncs both spawn a child for the
same edited server and the second orphans the first — a live process with nothing holding a
handle to close it.

**Every connect goes through `ensure()` or `wake()`, and both are queued.** A warm `call` touches
the idle clock directly rather than taking a queue hop it does not need; what must not have two
doors is the *dialling*, or two of them race for the same child. The clock is touched on every
use, wherever that use enters.

**A reap is a success path, not a crash.** An idle-closed server goes to `idle` with no error and
no `failedAt`, so no backoff stands between it and the next call. Only a real failure sets
`error`. And it is gated on the timer it was armed with: `clearTimeout` on a fired timer cancels
nothing, so a use landing between the fire and the queued close is only visible as a handle that
is no longer the reap's.

**A reap keeps the list and a crash drops it.** `park` leaves `tools` in place and `onClose`
clears them: an `error` row that still listed tools would read as a server that is down and
offering them. And the index reads `ready` off the status, never off `entry.client`, because a
parked entry is `idle` for the length of the close its client is still going through.

**Stale state is renewed on use, never on a timer.** `refreshMs` re-lists a *connected* server
whose list is older than that, behind the `tools()`, `catalog()` or `call()` that noticed, and
an unchanged fingerprint adopts nothing — the index keeps the very objects it had. `pingAfterMs`
pings a connection that has heard nothing for that long before a request goes out on it (in
`attempt`, so `call()` and `use()` alike, and in a refresh), and only with nothing in flight: a
server busy with a long call is not quiet. Any answer, an error response included, is alive.
`maxConnectionAgeMs` recycles at the first moment nothing is in flight — before a request, or as
the last one settles. All three replace a connection through `renew`, the one door a dropped
session already used. A ping inside queued work must not await `renew`, which queues behind it.

**Every connection negotiates its era, and the era decides what is sent.** The client probes with
`server/discover` and settles on `modern` (2026-07-28) or `legacy` (2025); `protocol: "legacy"`
skips the probe. `logging/setLevel`, `ping` and the session-lost redial are `legacy` only; on
`modern` the liveness probe is `server/discover`, and list changes arrive only on a
`subscriptions/listen` stream the pool opens after the connect and reopens if the server drops it.
A stdio probe runs in the pool's own child (a subclass of the SDK transport), never a sibling the
SDK would spawn and throw away: the pool promises one child per server.

**Pages are requested one at a time, never through the SDK's walk.** `listTools()` with no cursor
aggregates every page itself, under its own page cap, and stops quietly on a repeated cursor. The
drain sends each page as a plain request and keeps its own budget and refusals; `call()` passes
the indexed tool as `toolDefinition`, so output validation does not depend on the SDK's cache.

**A connect timeout is a deadline, not a per-request allowance.** `initialize` and every page of
the drain spend one clock — `requestBudget` is the countdown they share. Handing the same number
to each request instead makes the real ceiling `timeout × (1 + pages)`, and the page count is not
knowable when a consumer picks the number.

## Tool lists

**`tools()` and `catalog()` never connect a server. `call()` and `client()` do.** A cold server
is listed off its last-known tools — what it had when it was reaped or stopped, or what
`toolsCache` held — marked `stale`. The index holds those with no `client`, and a call wakes the
one server that owns the name, after the scope and hidden refusals rather than before them.

**`tools/list` is drained, never read one page deep.** Page size is the server's choice, and a
tool left on page two is not merely unlisted — it is absent from `index`, so `call()` refuses it
as one that does not exist. `drain` in `listing.ts` is the one walk, behind `listAllTools`,
`listAllPrompts`, `listAllResources` and `listAllResourceTemplates`; a fifth list goes through it
rather than growing its own loop without the guards. And only where the handshake declared the
capability: a prompts-only server answers `tools/list` with Method not found, so `dial` and
`relist` read `getServerCapabilities()?.tools` first and index nothing without it — asking anyway
failed the connect and left the half the server does offer unreachable.

**A re-list swaps the list where the entry stands.** `tools()` answers in configuration order and
then the server's own, and that order is what a prompt cache's prefix is made of — so a
`tools/list_changed` replaces `entry.tools` in place and reindexes, never appends. It is queued
like a connect, gated on the client it arrived on, and a failed walk keeps the old list.

**The tools cache is written behind the connect, never in front of it.** `remember` is not
awaited and its failure is a log line; a store that is slow or down costs the next cold start's
catalogue and nothing on this one. It is stamped with `connectionFingerprint` — a hash, since two
of the fields are `env` and `headers`.

**A fingerprint is of what the server said, not of what the pool made of it.** Name, description,
input schema and annotations, sorted — never the slug, the label or the listing order, or a rename
reads as a rug pull.

**`search()` ranks a tool by its own name, not its qualified one.** The qualified name carries the
slug, and a slug scored as a name puts every tool of a server called `files` level with
`read_file`. The server's slug and label are searched as their own, lightest field.

**`alwaysLoaded()` answers only names `tools()` would hand back.** `alwaysLoad` is an operator's
list written against a server that can change under it; a name passed on unfiltered is one
`tools()` skips and logs every turn.

**A definition is handed out, not copied.** The agent loop rebuilds its tool array every iteration, so
`tools()` returns the pool's own frozen objects and an edit fails at the edit. Shallow: `parameters` is the
server's own schema, passed through untouched.

## Calls and results

**The result cache believes an annotation only where the row says to.** `readOnlyHint` or
`idempotentHint`, *and* `trustAnnotations` on the row; a caller's `cache: true` cannot stand in for
either, since a caller cannot vouch for a tool. The lookup sits after the scope and hidden
refusals and after coercion, and anything that is not read-only clears its server's entries —
before and after, since a read can land while the write is in flight. `toolSafety()` and
`readsOnly()` read the annotations through the same `safetyOf`, so what is cached and what a host
runs in parallel cannot disagree; every "don't know" there is the worst case.

**A block that came with text arrives as that text.** `resultText` names what has none (`[image
content]`) rather than dropping it, but the rule is written per block type, not on `block.text`:
an embedded text `resource` and a `resource_link`'s uri are answers the server did send, and a
placeholder is where the model loses them for good.

**A call's session reaches only a server that declared `com.cubicecho/session`.** `sessionParams` reads
the extension off the connection's capabilities per attempt, since a redial may reach a server that
changed its mind, and the cache key carries the session wherever it was sent: a server told the
session may answer each one differently, so a hit across sessions would hand one conversation
another's answer.

## What the pool reports

**What the handshake already returned is reported, not re-fetched.** `instructions` and
`capabilities` reach a consumer through `state()`, synchronously and off the cached `initialize`.
The other door, `client()`, *dials* — so routing a system prompt through it spawns children under
`lazy` or after a reap, which is the opposite of what reading a string should cost. They are held on
the entry, not read off the client a reap clears: kept through a reap, a stop and a redial of the
same connection, dropped by a crash, a failed dial or a changed connection — mcp-router's rule. Not
in `unlist`, which a reap of a server listing nothing goes through. `catalog()` carries
`instructions` too, so agent-core can render them without a `state()` read per host.

**The pool holds its own copy of every row, and `state()` hands back another.** An entry aliasing
the caller's object makes `sameConnection` compare a row against itself, so an in-place edit never
reconnects. `state()` also drops `env` and `headers` unless asked: the documented reader of that
row is a UI, and a UI is a browser.

**Prompts and resources are asked of the servers that declared them, off the kept handshake.**
The SDK is not strict about capabilities, so a request to a server that never declared `prompts`
goes out and comes back "method not found" — a broken server, to anyone reading it. `prompts()`
and `resources()` read the capability off `entry.handshake`, which a reap keeps; a server never
connected is not dialled to ask. A server that fails is an entry with `error`, never a rejection
of the whole listing, since a picker wants the servers that answered. `expandPrompt` and
`readResource` check the live client and refuse `unsupported`; `complete` answers `[]` instead,
because a form calls it on every keystroke. `promptText` is the one expansion rule — hosts had two
copies of it.

## Attribution

**A server's log message is a call's only when that call is the one request in flight.** The SDK
hands a notification handler the notification alone and its transports drop which stream carried
it, so elimination is the whole of the attribution: two in flight is no answer, and the message
goes to `onNotification`. `logSinks` is keyed by the same promise `track` holds, so `relayLog` can
go from "the one request running here" to the call that made it. One relayed to `onLog` is not
also handed to `onNotification`; past `maxLogsPerCall` it is, and the call gets one summary.

**An elicitation is a call's by the same elimination.** `elicit` asks the sole call in flight's
own `onElicit`, then the pool-wide one, then answers `decline`; `elicitSinks` is keyed by the
promise `track` holds, like `logSinks`. Neither era names the call: a 2025 request handler gets no
related request id, and a 2026-07-28 input request is put to the same handler by the SDK with a
context it makes up, whose id is the server's input key. A call's wait ends when the call settles, with a `cancel`. A repeat
of a request id a call in flight is already answering is that call's, before any elimination: a
resumed stream replays a question, and a person must not answer it twice.

**A paused clock is the pool's, not the SDK's.** `pauseTimeoutOnElicit` runs the call on a
`pausableDeadline` and pushes the SDK's `timeout` to the longest timer, since the SDK's cannot
stop. A `modern` call always runs on one, unpaused unless asked: its questions are asked between
two requests, where no SDK timer is running. A handler's answer is `cancel` once its signal aborts,
whether or not the handler listens, since the SDK waits on the answer before it sees the abort. Its abort is mapped to `timeout`, after the caller's `signal` is mapped to `aborted`. It
starts with the first request, not the connect, and a redial's request shares it.

**Roots and sampling are not offered.** They are the other two client capabilities, and both are
deprecated in the 2026-07-28 revision's release candidate.

## Hooks

**A hook is a tool call, never a command.** Rows are edited from UIs, so a hook that ran a shell
line would make editing the server list the same permission as running anything on the host.

**`runHooks` never rejects.** Every path resolves as an outcome, including a failure, a timeout,
an abort or a placeholder with no value. Hosts await it on a turn's path and rely on that. A new
failure mode goes through `settle()`, never out as a throw. Two paths still break this: `settle()` calls
`onNotice` unguarded, and `expandArgs` throws for an interpolated value JSON cannot hold.

**A veto is granted by the row and only asked for by the tool.** `ToolHook.veto` is what lets a
`beforeCompact` hook decline a compaction; the tool's `{"veto": true}` without it is an ordinary
answer. Inferring it from the output would make "connected a server" the same permission as "can
stall this session's compaction". And it is only ever set beside `ok: true` — agent-core reads a
failure as no opinion, so a memory server that is down must not stall every compaction.

**Hooks may call hidden tools; the model may not.** `call(..., { hidden: true })` is for the host's
own calls. Never pass it for a name a model sent, since keeping those tools from the model is the
whole point of `hiddenTools`.

## Packaging

**`prepare` builds, and is a no-op in an installed tree.** It is the hook that runs when a consumer
installs from a git URL, and npm also re-runs it inside an installed tarball, where there is nothing to
build with. So `scripts/prepare.mjs` ships, is the only script that does, imports nothing outside Node, and
exits 0 where `tsconfig.build.json` is absent. `build` is all it runs, so `build` must not need anything a
git checkout lacks after an install.

**`llms.txt` is generated at pack time and gitignored.** `prepack` builds and runs `agent-docs llms`, which
indexes `_agents/docs/` and the doc comments. Edit the page or the doc comment. `@cubicecho/agent-docs` is a
dev dependency, so only `prepack` may call it: `prepare` runs in consumers' trees and must not.

**The browser entries import nothing from Node or the SDK at runtime.** `hooks.ts` and `servers.ts`, and
everything they import, stay that way, or a consumer's bundle breaks. `tsconfig.browser.json` compiles
them with no Node types, and `tests/entries.test.ts` walks their import graph.
