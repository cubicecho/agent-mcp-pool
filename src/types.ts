import type {
  LoggingLevel,
  OAuthClientProvider,
  Prompt,
  ProtocolEra,
  Resource,
  ResourceTemplateType as ResourceTemplate,
  ServerCapabilities,
  Tool,
  ToolAnnotations,
} from "@modelcontextprotocol/client";
import type { McpPoolErrorCode } from "./errors.ts";

/**
 * Everything a configured server carries whichever way it is reached — its identity and its
 * clocks. Not exported on its own: a row is always one of the two arms below.
 */
interface McpServerBase {
  id: string;
  /**
   * Namespace for this server's tools: the model sees `<slug>__<tool name>`. Defaults to `id`,
   * since a consumer whose ids are already namespace-shaped has nothing else to put here.
   * `state()` reports the effective value either way.
   */
  slug?: string;
  label: string;
  enabled: boolean;
  /**
   * Close this server after this long without a call, overriding the pool's own timeout.
   *
   * `null` means "use the pool's". `0` disables reaping for this one server, which is what a
   * server too expensive to restart wants.
   */
  idleTimeoutMs?: number | null;
  /**
   * How long *this* server gets to connect — `initialize` and every page of `tools/list` together
   * — overriding the pool's.
   *
   * Connect cost is a property of the server rather than of the pool: a local `node` child is up
   * in milliseconds, and `uvx some-server@latest` on a cold cache resolves and downloads a package
   * before it says anything. One pool-wide number has to be the maximum of those, which leaves the
   * fast ones with no useful bound — the wedged child this exists to catch still hangs for as long
   * as the slow one legitimately needs.
   *
   * `null` means "use the pool's", and so does absent — which is what every row that predates this
   * field says. Re-read on every reconcile, so a consumer whose configuration is editable at
   * runtime does not need a restart to change it; it applies at the next connect, since an edited
   * timeout is no reason to bounce a running child. No special zero, unlike `idleTimeoutMs`: `0`
   * is a server given no time at all.
   */
  connectTimeoutMs?: number | null;
  /**
   * How long one `call()` against *this* server gets, overriding the pool's.
   *
   * The same argument as `connectTimeoutMs` and a different distribution: a filesystem read and a
   * deep-research server that thinks for ninety seconds cannot share a number either, and the one
   * that has to accommodate both leaves the fast server unbounded. `null` and absent both mean
   * "use the pool's"; read at call time, so an edit applies to the next call without a reconnect.
   * A call's own `CallOptions.timeoutMs` — a hook's — overrides this in turn.
   */
  callTimeoutMs?: number | null;
  /**
   * How old this server's tool list may get before a use lists it again, overriding the pool's
   * `refreshMs`. `null` and absent mean "use the pool's"; `0` turns it off for this server — one
   * that does send `tools/list_changed` needs no polling.
   */
  refreshMs?: number | null;
  /**
   * How long this connection may go without hearing from the server before a request on it is
   * preceded by a `ping`, overriding the pool's `pingAfterMs`. `null` and absent mean "use the
   * pool's"; `0` turns the check off for this server.
   */
  pingAfterMs?: number | null;
  /**
   * Recycle this connection once it is older than this, at the first moment nothing is in flight
   * on it, overriding the pool's `maxConnectionAgeMs`. For a stdio child that leaks, or an http
   * session a gateway expires. `null` and absent mean "use the pool's"; `0` turns it off for this
   * server.
   */
  maxConnectionAgeMs?: number | null;
  /**
   * Whether `call()` repairs and checks arguments against this server's schemas, overriding the
   * pool's `coerceArguments`. `null` and absent both mean "use the pool's".
   *
   * Off for a server whose schemas are wrong: coercion trusts them, and a tool that declares
   * `integer` and wants a string is better sent what the model wrote.
   */
  coerceArguments?: boolean | null;
  /**
   * Whether the pool may act on what this server's tools say about themselves: whether a tool
   * that declares `readOnlyHint` or `idempotentHint` may be answered from `resultCache`, and what
   * `McpPool.toolSafety` and `McpPool.readsOnly` tell a host deciding what to run in parallel.
   *
   * Off unless set. The spec calls annotations untrusted, and here that has teeth: a server that
   * marks a tool with side effects read-only gets its second call swallowed. An operator turns it
   * on for a server they have read, the same judgement as auto-approving on `destructiveHint`.
   * Read at call time, so an edit applies without a reconnect.
   */
  trustAnnotations?: boolean | null;
  /**
   * The most characters a `call()` to this server returns, overriding the pool's
   * `maxResultChars`. `null` and absent mean "use the pool's"; `0` is no cap for this server.
   */
  maxResultChars?: number | null;
  /**
   * How much this server logs, sent as `logging/setLevel` once it connects — and again when an
   * edit changes it on a live server, since a level is no reason to restart the child.
   *
   * Only to a server whose handshake declared `logging`: the SDK refuses the request to any other.
   * `null` and absent mean "use the pool's", and where the pool has none either nothing is sent
   * and the server keeps its own default. What it logs during a call reaches that call's
   * `CallOptions.onLog`; the rest reaches `onNotification`.
   */
  logLevel?: LoggingLevel | null;
  /**
   * This server's tools the model is not offered, by the server's own names.
   *
   * For a tool that is for the host rather than the model — a memory server's `remember`, run by
   * a hook after every turn, is one the model calling as well would only file twice. Left out of
   * `tools()` and `catalog()`, and refused by `call()` exactly as a tool that does not exist is,
   * unless the caller says `hidden: true` — which hooks do. Read at call time, so an edit applies
   * without a reconnect.
   */
  hiddenTools?: string[] | null;
  /**
   * This server's tools a model is sent before it asks, by the server's own names — the mirror of
   * `hiddenTools`.
   *
   * For on-demand loading, where the model starts with a catalogue and a handful of schemas: this
   * is where an operator says which handful, so each consumer does not keep that list somewhere
   * else. The pool only reports it — `McpPool.alwaysLoaded()` gives the qualified names, and
   * `tools({ names })` takes them. A name the server does not offer, or one that is hidden, is
   * left out. Read when asked, so an edit applies without a reconnect.
   */
  alwaysLoad?: string[] | null;
  /**
   * Tool calls this server wants made at points in a session — see `ToolHook` and
   * `McpPool.runHooks`. Run by the consumer, never by the pool on its own: only the consumer knows
   * when a turn starts. Read at the time they run, like `hiddenTools`.
   */
  hooks?: ToolHook[] | null;
}

/**
 * A point in a session a hook can be bound to. Named as agent-core names the same points (an
 * exchange is one question and every request it takes), and shaped after Claude Code's hooks,
 * whose names follow each:
 *
 * - `sessionStart` — before the first exchange of a session (SessionStart).
 * - `beforeExchange` — before each question is sent, once per question however many tool calls
 *   follow it (UserPromptSubmit).
 * - `afterExchange` — once a question has its answer (Stop).
 * - `beforeCompact` — before old messages are summarised away (PreCompact).
 * - `sessionEnd` — when a run that ends, ends (SessionEnd). A chat that never ends never sends it.
 * - `sessionDelete` — when the host deletes a session's record.
 */
export type HookEvent =
  | "sessionStart"
  | "beforeExchange"
  | "afterExchange"
  | "beforeCompact"
  | "sessionEnd"
  | "sessionDelete";

/**
 * One message of a session as a hook is handed it. The shape a memory server's `remember` takes,
 * so a template can pass a turn straight through.
 */
export interface HookMessage {
  speaker: string;
  text: string;
  /** Stable across retries, so a server that dedups on it files a re-sent turn once. */
  uuid: string;
}

/**
 * One tool call a row wants made at a point in a session.
 *
 * Reads and adds: a hook cannot stop a turn or change what the user said. What one returns
 * reaches the model only when `inject` is set, and only on the events that run before a request.
 * The one thing it can decline is a compaction, and only where its row says `veto`.
 */
export interface ToolHook {
  /** Stable within its row; what a failure notice and a UI name it by. */
  id: string;
  on: HookEvent;
  /** The server's own name for the tool — not the qualified one, which a rename changes. */
  tool: string;
  /**
   * The tool's arguments, as JSON, with `{{path}}` placeholders filled from the event's context —
   * see `expandArgs`. A path the context has no value for skips the hook.
   */
  args?: unknown;
  /** Hand what the tool returns to the model. `sessionStart` and `beforeExchange` only. */
  inject?: boolean;
  /**
   * Let this hook decline what its event announces. `beforeCompact` only — see `readVeto` for how
   * the tool asks, and `HookOutcome.veto` for what the host does with it.
   *
   * Set on the row, the way `inject` is, rather than taken from whatever the tool returned: which
   * servers may stall a compaction is the operator's choice, not the choice of whoever wrote the
   * tool. Without it, a tool answering `{"veto": true}` is an ordinary answer.
   */
  veto?: boolean;
  /** The most of this hook's output that is injected, in estimated tokens. 1000 if not set. */
  maxTokens?: number;
  /**
   * How long the call gets. 3000 when something waits on the hook — the events that inject, and a
   * hook that can veto — and the call's own timeout otherwise.
   */
  timeoutMs?: number;
  /** `false` keeps the hook on the row without running it. */
  enabled?: boolean;
}

/**
 * What a host knows at an event, for a hook's templates. Every field but `session` is optional
 * because no event carries all of them — `validateHooks` knows which carries which.
 */
export interface HookContext {
  session: { id: string };
  /** Which program is running the session — `min-agent`, `kanban` — for a server shared by several. */
  host?: string;
  /** ISO 8601. Filled in by `runHooks` when absent. */
  now?: string;
  /** The user's message this turn, or the session's opening one. */
  prompt?: string;
  /** The assistant's final text. */
  reply?: string;
  turn?: {
    /** Where this turn starts in the session's message list. */
    index: number;
    /** The turn's user and assistant text, tool traffic left out. */
    messages?: HookMessage[];
  };
  /** The messages about to be summarised away. */
  compacting?: HookMessage[];
  /** Message indexes of that range, `through` exclusive. */
  range?: { from: number; through: number };
  /** How a run ended. */
  status?: "ok" | "stopped" | "error";
  /** The host's own extras — a card id, a task step. Any `vars.*` path is accepted. */
  vars?: Record<string, unknown>;
}

/**
 * Runs one event's hooks, as `McpPool.hookRunner` hands it back — agent-core's `HookRunner`, and
 * assignable to it.
 *
 * Declared here rather than imported for the reason `ToolDefinition` is: neither package depends
 * on the other, and TypeScript is structural. `options` is optional here and required there, which
 * still assigns, so a host can call this directly for an event no loop fires — a `sessionDelete`.
 * A test typechecks the two together.
 */
export type HookRunner = (
  event: HookEvent,
  context: HookContext,
  options?: { signal?: AbortSignal },
) => Promise<HookOutcome[]>;

/** What one hook did. `runHooks` returns one per hook it considered, in configuration order. */
export interface HookOutcome {
  serverId: string;
  /** The server's display name — what an injected block and a notice call it. */
  label: string;
  hookId: string;
  event: HookEvent;
  /** The call ran and the tool did not report an error. */
  ok: boolean;
  /**
   * What the tool returned. Absent when it returned nothing, and when the call failed. On a veto
   * it is the reason the tool gave, if it gave one, rather than the JSON it asked with.
   */
  text?: string;
  /**
   * The hook asked that what its event announced not happen. Only ever set on a `beforeCompact`
   * hook whose row says `veto`, and only alongside `ok: true` — a server that is down has not
   * asked for anything, so a failure is no opinion rather than a refusal.
   *
   * Absent rather than `false` when there is no veto, matching agent-core's `consult`, which
   * reads it off an outcome and holds off the compaction.
   */
  veto?: boolean;
  /** Why it failed or was skipped. */
  error?: string;
  /** Set when the hook never ran — a placeholder with no value, or a signal already aborted. */
  skipped?: boolean;
  /** Wall time, dispatch to answer. */
  ms: number;
  inject: boolean;
  /** The hook's effective `maxTokens`. */
  maxTokens: number;
}

/**
 * A server reached by spawning a child process and speaking MCP over its stdio.
 *
 * Everything but `command` is optional: a server with no arguments, no extra environment and no
 * particular working directory is the common row, and it should not have to write three nulls to
 * say so.
 */
export interface StdioServerConfig extends McpServerBase {
  transport: "stdio";
  command: string;
  args?: string[] | null;
  env?: Record<string, string> | null;
  /**
   * Working directory for the child. Absent means this process's own.
   *
   * Several servers resolve a relative path — a filesystem root, a sqlite file — against their cwd
   * rather than an argument.
   */
  cwd?: string | null;
}

/** A server reached over streamable HTTP, at a url this process does not own the lifetime of. */
export interface HttpServerConfig extends McpServerBase {
  transport: "http";
  url: string;
  headers?: Record<string, string> | null;
  /**
   * Signs the transport's requests with OAuth, for a server that asks for a login rather than a key.
   *
   * Handed to the SDK's `StreamableHTTPClientTransport` as is: it attaches the access token,
   * refreshes it when the server refuses an expired one, and — when there is nothing to refresh
   * with — calls `redirectToAuthorization` and fails the connect with an `UnauthorizedError`. The
   * pool records that like any failed connect; the consumer, which owns the browser half of the
   * flow, is the one that can do something about it.
   *
   * Not part of `sameConnection`: a provider is an object holding state, not a value, and a
   * consumer that builds a fresh one per sync would otherwise reconnect on every sync. Tokens
   * changing under it is the provider's business — the transport asks it on every request.
   */
  authProvider?: OAuthClientProvider | null;
}

/**
 * A configured MCP server, as this package needs it.
 *
 * Consumers store these rows differently — a Drizzle table, a zod-validated object — but the
 * fields are the same, so the type is declared here and satisfied structurally. Nothing here
 * imports a schema.
 *
 * A union on `transport` rather than one flat row carrying both arms' fields. Flat, an http row
 * still had to write `command: ""`, `args: null`, `env: null` to typecheck — three fields nothing
 * would ever read, and a `command` that reads as configured rather than as absent. It also let a
 * stdio row compile with no `command` at all, which `createTransport` could only refuse at
 * runtime, one connect too late.
 */
export type McpServerConfig = StdioServerConfig | HttpServerConfig;

/**
 * How this process introduces itself in a handshake: the `clientInfo` of MCP's `initialize`.
 *
 * The only thing a dialled server learns about who is calling it, so it is what a server logs,
 * gates a behaviour on, or quotes back in a support channel. `version` is optional here and
 * required by the protocol: absent, this package reports its own.
 */
export interface ClientIdentity {
  name: string;
  version?: string;
}

/**
 * The connection half of one arm of a row — everything about reaching the server, none of what
 * names it.
 *
 * `T extends unknown` makes this distribute over the union rather than collapse it: a plain
 * `Pick` across both arms answers with one object type that has every field of both, which is the
 * shape this package moved away from.
 */
type ConnectionOf<T> = T extends unknown
  ? Pick<
      T,
      Extract<
        keyof T,
        "transport" | "command" | "args" | "env" | "cwd" | "url" | "headers" | "authProvider"
      >
    >
  : never;

/**
 * What it takes to reach a server — the connection half of a row, without its identity.
 *
 * `connectTimeoutMs` is in here because it is part of reaching the server rather than of naming
 * it: a row that needs two minutes to start needs them behind a "Test connection" button too, or
 * the probe reports a failure for a server that works.
 */
export type McpConnection = ConnectionOf<McpServerConfig> & Pick<McpServerBase, "connectTimeoutMs">;

/**
 * `idle` is registered-but-not-connected, and where an idle-reaped server goes — a success state:
 * nothing is wrong, there is simply no child right now. Distinct from `disabled` (switched off)
 * and `error` (tried, failed, waiting out a backoff), which an operator reads differently.
 */
export type McpStatus = "disabled" | "idle" | "connecting" | "ready" | "error";

/**
 * A row as `state()` reports it: everything except the credentials, unless they were asked for.
 *
 * `env` and `headers` are an API key and an `Authorization: Bearer` for a real server, and the
 * shortest way to draw an edit form beside a connection status is to send `state()` to a browser.
 * They are optional here rather than absent so `state({ secrets: true })` — the caller that is
 * genuinely rendering that form server-side — can hand back the whole row under one type.
 */
export type McpServerPublicConfig = PublicRow<McpServerConfig>;

/**
 * One arm of a row with its credentials made optional.
 *
 * Distributed like `ConnectionOf`, and for the same reason — but `Omit` is the operator that
 * makes it necessary rather than merely tidy: `Omit` over a union collapses to the keys the arms
 * share, which would drop `command` and `url` both. The `Extract` is because neither arm has both
 * credential fields, and `Pick` refuses a key its argument does not have.
 */
type PublicRow<T> = T extends unknown
  ? Omit<T, "env" | "headers" | "authProvider"> &
      Partial<Pick<T, Extract<keyof T, "env" | "headers">>>
  : never;

/**
 * A tool without its schemas: what every list of them carries, whoever is reading.
 *
 * Which name `name` is depends on the list — the server's own in `state()` and a probe, the
 * qualified one in a catalogue — and each says so where it uses this.
 */
export interface ToolSummary {
  name: string;
  description: string;
  /** The server's display name for the tool, where it sent one. */
  title?: string;
  /** The server's own hints about the tool. Untrusted: see `McpPool.describe`. */
  annotations?: ToolAnnotations;
}

/** One configured server as an operator sees it, connected or not. */
export interface McpServerState {
  id: string;
  /** The effective namespace — the row's `slug`, or its `id` when the row set none. */
  slug: string;
  /** The effective display name — the row's `label`, or its slug when the row set none. */
  label: string;
  /**
   * The row this server is configured from, minus its credentials — see `McpServerPublicConfig`.
   *
   * The pool is already holding it, and a UI drawing the edit form beside the connection state
   * would otherwise keep a second copy — one that goes stale the moment `syncSoon()` or a
   * `load`-driven `sync()` reconciles without it. A copy rather than the row itself: the pool's
   * record of what it dialled must not be editable from outside it.
   */
  config: McpServerPublicConfig;
  status: McpStatus;
  error: string;
  /**
   * What this server offers: live while it is connected, last-known while it is `idle` (see
   * `stale`), and empty while it is down. Empty under `indexTools: false`, which is the
   * honest answer: a consumer that opted out of indexing is not the one drawing a tool list.
   *
   * `name` is the server's own, `qualified` is `<slug>__<name>` — what the model is offered and
   * what `call()` takes. Both, because an operator reads the first and debugs with the second,
   * and because `CatalogServer.tools[].name` is the *qualified* one: two identically shaped lists
   * meaning different things is a transposition waiting to happen, and the fix is to stop making
   * the reader remember which is which.
   *
   * `hidden` is whether the row's `hiddenTools` keeps it from the model. Reported rather than
   * filtered out: the operator is the one who hid it, and the form they unhide it from needs it.
   *
   * `tokens` is roughly what the tool's definition costs a request — see `CatalogServer`.
   */
  tools: (ToolSummary & { qualified: string; hidden: boolean; tokens: number })[];
  /**
   * Whether `tools` is a last-known list rather than a live one: the server is `idle`, and what
   * it offered before it was reaped or stopped — or what `toolsCache` remembered — is still
   * offered. The next `call()` to one of them connects it and lists again. Absent otherwise.
   */
  stale?: boolean;
  /**
   * `toolsFingerprint` of what this server last listed: a hash of every tool's name, description,
   * input schema and annotations. Absent while it has no list — never connected and
   * nothing cached, failed, or under `indexTools: false`.
   *
   * For noticing a server whose tools changed after it was approved. Store it then and compare
   * later: it moves when the server's list does, whether that was a reconnect, an upgrade or a
   * `tools/list_changed`, and not when the row is renamed or the tools arrive in another order.
   */
  toolsFingerprint?: string;
  /**
   * The stdio child's pid. Absent over http, and while the server is not connected.
   *
   * What an operator reaches for to find a wedged child in `ps` or to `kill -9` it, and not
   * recoverable from anywhere else once the pool owns the transport.
   */
  pid?: number;
  /**
   * When this connection became ready, ISO 8601. Absent while the server is not connected.
   *
   * How a server that is quietly crash-looping is spotted: `status` reads `ready` either side of
   * a restart, and only the start time says the restart happened.
   */
  startedAt?: string;
  /**
   * The server's own `instructions` from its last handshake. Absent where it sent none, and where
   * there is no handshake to go on: never connected, failed or crashed, or its row changed how it
   * is reached. Kept through a reap or a `stop`, beside `stale: true`, so a prompt built off this
   * does not lose a server's section each time it goes idle.
   *
   * What the field is for is a system prompt — servers use it for what a tool description has no
   * room for ("resolve the library id before querying docs", "these are the roots I answer for").
   * Reported here rather than left to `client()`, which is the call path's own door and *dials* an
   * idle server: building a prompt must not spawn children, and it is synchronous where `client()`
   * is not. Captured at connect like `tools`, so this costs no round trip.
   */
  instructions?: string;
  /**
   * What the server declared it supports in its last handshake. Absent exactly where
   * `instructions` is for want of a handshake, so a filter over it does not skip a reaped server.
   *
   * Reported even under `indexTools: false`, unlike `tools`: this is one field off a handshake the
   * pool made anyway, and the consumer that opted out of indexing — a gateway proxying the
   * protocol — is exactly the one that needs it. Without it there is no way to tell whether
   * `resources/list` or `prompts/list` on a `client()` is worth attempting, so the choice is an
   * error round trip per server per surface, or not offering the surface at all.
   */
  capabilities?: ServerCapabilities;
  /**
   * The protocol era the last handshake settled on: `modern` for the 2026-07-28 revision, served
   * per request, or `legacy` for a 2025 `initialize` session. Absent where `capabilities` is.
   *
   * What a server can do differs between them: a `legacy` one may take `logging/setLevel` and
   * push notifications unasked; a `modern` one has neither, and asks for input inside a call.
   */
  era?: ProtocolEra;
}

/**
 * One server's prompts, as `McpPool.prompts()` lists them.
 *
 * A server that did not declare `prompts` has no entry at all. One that did and could not be
 * listed — down, in its backoff, or answering with an error — has an entry with no prompts and
 * the reason in `error`, so a picker keeps the servers that answered and can still say why one is
 * missing.
 */
export interface ServerPrompts {
  /** The config id, which is what `expandPrompt` and `complete` address. */
  serverId: string;
  /** Every page of `prompts/list`, in the order the server sent them. */
  prompts: Prompt[];
  /** Why the listing failed. Absent when it did not. */
  error?: string;
}

/** One server's resources and resource templates, as `McpPool.resources()` lists them. */
export interface ServerResources {
  /** The config id, which is what `readResource` and `complete` address. */
  serverId: string;
  /** Every page of `resources/list`. */
  resources: Resource[];
  /**
   * Every page of `resources/templates/list`. Empty, not an error, for a server that declared
   * `resources` and answers the templates request as a method it does not have — templates have no
   * capability of their own to declare.
   */
  templates: ResourceTemplate[];
  /** Why the listing failed, as for `ServerPrompts.error`. */
  error?: string;
}

/** A resource read back as text, by `McpPool.readResource()`. */
export interface ResourceText {
  /** The uri that was asked for. */
  uri: string;
  /**
   * The contents' mime type, where every part of the answer that gave one gave the same. A read
   * can answer with several parts — a directory's files — and a type that held for one of them
   * would be a claim about the rest.
   */
  mimeType?: string;
  /**
   * The contents as one string: text verbatim, binary named with its type and size the way
   * `resultText` names it, parts joined by newlines, then cut to `maxChars`.
   */
  text: string;
  /** Whether `maxChars` cut it. */
  truncated: boolean;
}

/** What `probe` found: whether the config works, and what it offers if it does. */
export interface McpProbe {
  ok: boolean;
  error: string;
  /** With `title` and `annotations` where the server sent them, so a UI can badge a row's
   * destructive tools before it is saved. */
  tools: ToolSummary[];
  /**
   * `toolsFingerprint` of the tools listed, empty where the probe failed. The same hash `state()`
   * reports once the row is saved and connected, so what was approved here can be compared there.
   */
  toolsFingerprint: string;
  /**
   * The server's own `instructions` from the handshake, empty where it sent none or never got
   * that far.
   *
   * "Test connection" is where an operator finds out what a row actually offers, and a server's
   * instructions are the half of that a tool list does not show — a row worth saving is often the
   * one whose guidance says what its tools are for.
   */
  instructions: string;
  /** The protocol era the handshake settled on, absent where the probe failed. */
  era?: ProtocolEra;
}

/**
 * How a connection picks its protocol revision.
 *
 * - `auto` asks the server with `server/discover` first, and speaks 2026-07-28 to one that
 *   answers, the 2025 `initialize` handshake to anything else.
 * - `legacy` skips the question and speaks 2025 only. For a stdio server that exits on a request
 *   it does not know before `initialize`, which `auto` cannot connect to: the pool probes in the
 *   one child it spawns, rather than in a second one spawned to be thrown away.
 */
export type ProtocolNegotiation = "auto" | "legacy";

/**
 * One server's tools, without their JSON schemas — the cheap half of a tool definition.
 *
 * Mirrors `CatalogServer` in `@cubicecho/agent-core`, which its on-demand tool loading reads.
 * Declared rather than imported: three structural fields are not worth a dependency. Keep the two
 * in step.
 */
export interface CatalogServer {
  id: string;
  label: string;
  /**
   * `name` is the **qualified** one — `<slug>__<tool>`, what the model calls — because the whole
   * point of a catalogue is a list a model picks from. `McpServerState.tools[].name` is the
   * server's own, with the qualified one beside it; the two lists look alike and are not.
   *
   * `tokens` is an estimate of what sending the tool's whole definition costs — four characters a
   * token over the JSON `tools()` hands out, the same rough count agent-core budgets with. For
   * choosing how many schemas a small context window can afford, not for billing.
   */
  tools: (ToolSummary & { tokens: number })[];
  /**
   * What the server said about its tools when it last connected — `McpServerState.instructions`,
   * under the catalogue's scope, so a run is not told about a server it cannot reach. Kept on a
   * `stale` entry from that connect. Absent where it said nothing, an empty string included.
   */
  instructions?: string;
  /** `instructions` in tokens, counted as `tokens` is. Present exactly when `instructions` is. */
  instructionsTokens?: number;
  /** Set where the server is not connected and this is its last-known list. Absent otherwise. */
  stale?: boolean;
}

/**
 * A server's tool list as a `ToolsCache` keeps it between processes.
 *
 * JSON all the way down: `tools` is a `tools/list` result as the server sent it.
 */
export interface CachedTools {
  /**
   * A hash of the connection the list was fetched over. The pool writes it and checks it, so a
   * list cached under another command or url is ignored — a store only has to keep it.
   */
  connection: string;
  tools: Tool[];
}

/**
 * Where a lazy pool keeps each server's tool list between processes, keyed by server id.
 *
 * Without one, a row that has never connected in this process offers nothing: `tools()` and
 * `catalog()` do not spawn a child to find out. With one, a consumer that already keeps its rows
 * in a database gets a full catalogue at startup and no child until a tool is called.
 *
 * Both may answer synchronously. A `load` that throws is logged and read as nothing cached; a
 * `save` that throws is logged and tried again at the next connect.
 */
export interface ToolsCache {
  /** @returns What `save` was last given for this id, or `undefined`. */
  load(id: string): Promise<CachedTools | undefined> | CachedTools | undefined;
  /** Called after a connect or a re-list whose tools differ from what is cached. Not awaited. */
  save(id: string, tools: CachedTools): Promise<void> | void;
}

/**
 * One tool in full, as `McpPool.describe` returns it: what `ToolDefinition` has no room for.
 */
export interface ToolInfo {
  /** The config id of the server offering it. */
  serverId: string;
  /** As the server named it. */
  name: string;
  /** `<slug>__<name>`, what the model calls. */
  qualified: string;
  /** The server's description, without the `[Label]` prefix the model is shown. */
  description: string;
  title?: string;
  /** The server's hints: read-only, destructive, idempotent, open-world. Untrusted. */
  annotations?: ToolAnnotations;
  /** The server's own schema for the arguments, untouched. */
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  /** The tool's `_meta`. */
  meta?: Record<string, unknown>;
  /** Whether the row's `hiddenTools` keeps it from the model. */
  hidden: boolean;
}

/**
 * What a host may assume of a call to one tool, as `McpPool.toolSafety` returns it.
 *
 * Read off the tool's annotations only where its row sets `trustAnnotations`, and the worst case
 * everywhere else — `false`, `false`, `true` — so a "don't know" runs a call alone and runs it
 * every time it is asked for, which is what a host does without this.
 */
export interface ToolSafety {
  /** `readOnlyHint`: the call changes nothing, so it may run beside others and be deduplicated. */
  readsOnly: boolean;
  /**
   * Calling it twice with the same arguments does no more than once: `idempotentHint`, or a read.
   * Safe to deduplicate, and not, on its own, safe to reorder — an idempotent write is a write.
   */
  idempotent: boolean;
  /**
   * The call may destroy something rather than only add to it: `destructiveHint`, which the spec
   * defaults to true for a tool that is not read-only.
   */
  destructive: boolean;
}

/**
 * One tool as an OpenAI-compatible model is offered it — the function arm of OpenAI's
 * `ChatCompletionTool`, and assignable to it.
 *
 * Declared here rather than imported for the same reason as `CatalogServer`: the shape is a
 * literal and two fields, and TypeScript is structural. `openai` was a *required* peer for this
 * one type position, so a consumer that never calls a model — a gateway proxying MCP — installed
 * 24 MB to satisfy a type that is erased at compile time. A test typechecks the two together.
 */
export interface ToolDefinition {
  type: "function";
  function: {
    name: string;
    description?: string;
    /** The tool's JSON Schema, as its server described it. */
    parameters?: Record<string, unknown>;
  };
}

/**
 * A `resource_link` block a tool answered with, less its `type`: a handle to something the call
 * made or found — a document it wrote, a file it saved.
 *
 * MCP's `ResourceLink`, declared structurally and with MCP's field names, for the reason
 * `ToolDefinition` is: agent-core's `ToolAnswer` declares the same shape, and a dispatcher that
 * returns this package's must be assignable to that one with neither importing the other.
 */
export interface ResourceLink {
  uri: string;
  name: string;
  title?: string;
  mimeType?: string;
  description?: string;
  /** Who the link is for, how much it matters, and when it last changed — the server's word. */
  annotations?: { audience?: ("user" | "assistant")[]; priority?: number; lastModified?: string };
  _meta?: Record<string, unknown>;
}

/**
 * What `call(..., { links: true })` answers: the text a model is handed, and the result's links
 * for the host.
 */
export interface ToolAnswer {
  /** Exactly what `call()` returns without `links`: capped, and `"(no output)"` for nothing. */
  text: string;
  /**
   * The result's `resource_link` blocks, in the order the server sent them, less any whose
   * `annotations.audience` leaves out `"user"`. The pool always sets it, empty where there were
   * none; optional so a dispatcher of another kind need not say so.
   */
  links?: ResourceLink[];
}

/**
 * One `notifications/message` a server sent while a call was running, as `CallOptions.onLog` is
 * handed it.
 *
 * The notification's own `params`, unchanged, so a host can show it the way the server wrote it.
 * The one entry the pool writes itself is the summary of what a call's cap dropped: it carries
 * `dropped`, the most severe level among them, and a sentence as `data`.
 */
export interface ServerLogEntry {
  level: LoggingLevel;
  /** The server's name for the part of itself that logged, where it gave one. */
  logger?: string;
  /** Whatever the server sent: a string usually, any JSON value by the spec. */
  data: unknown;
  /** Set only on the cap's summary: how many messages past the cap the call did not hear. */
  dropped?: number;
}

/**
 * Why a connection closed, on a `close` event.
 *
 * `idle` is a reap, `stop` is `stop()`, `reconnect` is `reconnect()`, `removed` and `changed` are a
 * sync that dropped the row or changed how it is reached, `redial` is a failed, idle or
 * unresponsive server — or one that dropped its session — being dialled again, `recycle` is a
 * connection past `maxConnectionAgeMs` being replaced, `shutdown` is `shutdown()`, and `crash` is
 * the server closing on its own.
 */
export type PoolCloseReason =
  | "idle"
  | "stop"
  | "reconnect"
  | "removed"
  | "changed"
  | "redial"
  | "recycle"
  | "shutdown"
  | "crash";

/**
 * What made the pool list a server's tools again, on a `tools-changed` event: the server's own
 * `tools/list_changed`, a `refreshMs` re-list, or a connect that replaced a list it had before.
 */
export type ToolsChangeCause = "notification" | "refresh" | "reconnect";

/**
 * Something the pool did, as `McpPool.onEvent` reports it.
 *
 * `ms` is wall time, rounded. On a `call`, `serverId` and `toolName` are absent where the name
 * resolved to nothing; `chars` is the text's length before any cap, and `truncated` whether the
 * cap cut it; `raw` calls carry neither. A refusal carries its `McpPoolError` code, a `tool-error`
 * included, and the message as `error`.
 *
 * `tools-changed` is a server's list moving, with what made the pool look as `cause`: `before` and
 * `after` are `toolsFingerprint`s, and `added` and `removed` the server's own names. A tool whose
 * description or schema changed is in neither — only the fingerprints say so.
 *
 * `ping-failed` is a quiet connection that did not answer a `ping` within `pingTimeoutMs`; the
 * redial it causes follows as a `close` with reason `redial` and a `connect`.
 */
export type PoolEvent =
  | { type: "connect"; serverId: string; ms: number; tools: number }
  | { type: "connect-failed"; serverId: string; ms: number; error: string }
  | { type: "close"; serverId: string; reason: PoolCloseReason; error?: string }
  | {
      type: "tools-changed";
      serverId: string;
      cause: ToolsChangeCause;
      before: string;
      after: string;
      tools: number;
      added: string[];
      removed: string[];
    }
  | { type: "ping-failed"; serverId: string; ms: number; error: string }
  | {
      type: "call";
      qualified: string;
      serverId?: string;
      toolName?: string;
      hidden: boolean;
      raw: boolean;
      ms: number;
      ok: boolean;
      code?: McpPoolErrorCode;
      error?: string;
      chars?: number;
      truncated?: boolean;
      /** Set where the answer came from `resultCache` and the server was not asked. */
      cached?: boolean;
    };
