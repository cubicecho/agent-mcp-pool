import {
  type CallToolResult,
  Client,
  type ElicitRequestParams,
  type ElicitResult,
  type FetchLike,
  type LoggingLevel,
  type Notification,
  type PromptReference,
  type ProtocolEra,
  ProtocolError,
  ProtocolErrorCode,
  type RequestId,
  type ResourceTemplateReference,
  SdkError,
  SdkErrorCode,
  type ServerCapabilities,
  type Tool,
  type ToolAnnotations,
} from "@modelcontextprotocol/client";
import { coerceArguments } from "./arguments.ts";
import { copyConfig, inScope, reportedConfig, scope } from "./config.ts";
import { LONGEST_TIMER_MS, type PausableDeadline, pausableDeadline } from "./deadline.ts";
import { dial } from "./dial.ts";
import { errorMessage, McpPoolError } from "./errors.ts";
import { connectionFingerprint, toolsFingerprint } from "./fingerprint.ts";
import { runHooks } from "./hook-runner.ts";
import {
  type ListedTool,
  listAllPrompts,
  listAllResources,
  listAllResourceTemplates,
  listAllTools,
} from "./listing.ts";
import { labelOf, namespaceOwners, slugOf } from "./namespace.ts";
import { couldQualify, type PooledTool, pooledTool } from "./naming.ts";
import type {
  CallOptions,
  DescribeOptions,
  ElicitHandler,
  HookRunnerOptions,
  ListingOptions,
  McpPoolOptions,
  PoolLog,
  ReadResourceOptions,
  RunHooksOptions,
  SafetyOptions,
  SearchOptions,
  ServerRequestOptions,
  StateOptions,
  ToolsOptions,
} from "./options.ts";
import { probe as probeConfig } from "./probe.ts";
import { ResultCache } from "./result-cache.ts";
import {
  promptText,
  resourceContentsText,
  resultLinks,
  resultText,
  truncateText,
} from "./results.ts";
import { rankTools } from "./search.ts";
import { LOG_LEVELS, sameConnection } from "./servers.ts";
import { checkedSession, SESSION_EXTENSION_ID, sessionParams } from "./session-extension.ts";
import { canonicalJson, defined, estimateTokens } from "./shape.ts";
import {
  createTransport,
  readStderrTail,
  sessionLost,
  type TransportFactory,
} from "./transport.ts";
import type {
  CachedTools,
  CatalogServer,
  HookContext,
  HookEvent,
  HookOutcome,
  HookRunner,
  McpConnection,
  McpProbe,
  McpServerConfig,
  McpServerState,
  McpStatus,
  PoolCloseReason,
  PoolEvent,
  ProtocolNegotiation,
  ResourceText,
  ServerLogEntry,
  ServerPrompts,
  ServerResources,
  ToolAnswer,
  ToolDefinition,
  ToolInfo,
  ToolSafety,
  ToolsChangeCause,
} from "./types.ts";
import { DEFAULT_CLIENT_NAME, POOL_VERSION } from "./version.ts";

/** The SDK's own bound on a request, which a call with no timeout set runs under. */
const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;

/**
 * How long a failed server is left alone before anything dials it again.
 *
 * `syncSoon()` fires on every write to the server table, so without a floor a server that cannot
 * start is respawned once per keystroke in the admin UI.
 */
const CRASH_BACKOFF_MS = 5000;

/** How old a tool list gets before a use lists it again. See `McpPoolOptions.refreshMs`. */
const DEFAULT_REFRESH_MS = 15 * 60_000;

/** How long a connection may be quiet before a request on it pings first. See `pingAfterMs`. */
const DEFAULT_PING_AFTER_MS = 5 * 60_000;

/** How long a liveness ping waits: short, since a server that is up answers one at once. */
const DEFAULT_PING_TIMEOUT_MS = 5000;

/**
 * Whether a request's failure still means the server answered.
 *
 * An error response is the server talking, so it is alive; a ping it does not implement is the
 * same, and so is a result the SDK refused as malformed. The SDK's own timeout, a closed
 * connection, a request it would not send, or a transport that threw is silence.
 */
function answered(error: unknown) {
  if (error instanceof ProtocolError) return true;
  return error instanceof SdkError && error.code === SdkErrorCode.InvalidResult;
}

/** Whether a request failed on the SDK's own clock, or on a caller's signal it reports the same way. */
function timedOutInSdk(error: unknown) {
  return error instanceof SdkError && error.code === SdkErrorCode.RequestTimeout;
}

/**
 * Whether a request failed because its caller's `signal` aborted, rather than for anything the
 * server or the SDK's own timer did.
 *
 * The SDK rejects an aborted request with `SdkError(RequestTimeout, String(reason))` for any
 * reason that is not already an `SdkError` — the code its timer rejects with — and with the reason
 * itself where the signal aborted before the request went out. Read off the code alone, a run a
 * person stopped reported its tool as timed out, after a number that never ran out.
 */
function abortedBy(signal: AbortSignal | undefined, error: unknown): signal is AbortSignal {
  if (!signal?.aborted) return false;
  return error === signal.reason || timedOutInSdk(error);
}

/** Why `renew` is replacing a connection, which decides what it logs and reports. */
type RenewReason = "session" | "unresponsive" | "recycle";

interface Entry {
  config: McpServerConfig;
  client?: Client;
  status: McpStatus;
  error?: string;
  tools: PooledTool[];
  /** `toolsFingerprint` of the list `tools` was built from. Cleared with it. */
  fingerprint?: string;
  /**
   * `tools` is a last-known list: what an earlier connection listed, or what `toolsCache` held.
   * Only ever beside `idle` — a server that failed has no list at all.
   */
  stale?: boolean;
  /** A `tools/list_changed` has arrived that no re-list has started for yet. See `relist`. */
  relistOwed?: boolean;
  /** A `refreshMs` re-list is queued or running, so a burst of uses asks for one. */
  refreshing?: boolean;
  /**
   * When this connection last listed its tools, or tried to, as a `Date.now()` stamp — what
   * `refreshMs` is measured from. A failed walk counts, so a server that cannot list is asked once
   * per interval rather than on every use.
   */
  listedAt?: number;
  /**
   * Set while this entry is being torn down on purpose, so `onClose` can tell a shutdown we asked
   * for from a child that died on its own. Without it, `shutdown()` marks every server crashed on
   * the way out.
   */
  closing?: boolean;
  /** When this server last failed to start or dropped its connection. Drives the backoff. */
  failedAt?: number;
  /** The last of what this server's child wrote to stderr; usually why it would not start. */
  stderrTail?: () => string;
  /** Armed on each use when an idle timeout applies; disarmed whenever the client goes away. */
  idleTimer?: ReturnType<typeof setTimeout>;
  /** The stdio child's pid, while there is one. Cleared with the client it describes. */
  pid?: number;
  /** When this connection became ready, as a `Date.now()` stamp. Cleared with the client. */
  startedAt?: number;
  /**
   * What the server said about itself at its last connect. Kept through a reap, a stop and a
   * redial of the same connection, and dropped by a crash, a failed dial, or a row that now
   * reaches somewhere else — the rule mcp-router's gateway keeps for its own copy.
   */
  handshake?: Handshake;
}

/** The half of `initialize` a consumer reads back: what a server says it is for, and supports. */
interface Handshake {
  instructions?: string;
  capabilities?: ServerCapabilities;
  era?: ProtocolEra;
}

/** What a server sends when the set of tools it offers has changed. */
const TOOLS_LIST_CHANGED = "notifications/tools/list_changed";

/** How long to wait before opening a dropped `subscriptions/listen` stream again. */
const LISTEN_RETRY_MS = 1000;

/** What a server logs with: the logging utility's one notification. */
const LOG_MESSAGE = "notifications/message";

/** How many log messages one call hears before the rest are summarised. */
const DEFAULT_MAX_LOGS_PER_CALL = 50;

/** One call listening for its server's log: who hears it, and what the cap has kept back. */
interface LogSink {
  onLog: (entry: ServerLogEntry) => void;
  heard: number;
  dropped: number;
  /** The most severe level among the dropped, as an index into `LOG_LEVELS`. */
  worst: number;
}

/** One call answering the elicitations attributed to it: who answers, and what ends the wait. */
interface ElicitSink {
  /** The call's own handler. Absent, the pool-wide one answers for it. */
  onElicit?: ElicitHandler;
  /** Aborts when the call's request settles, however it settles. */
  settled: AbortSignal;
  /** The call's clock, where it stops while a question waits. Shared by every attempt. */
  deadline?: PausableDeadline;
  /** How long one question may wait, the call's own or the pool's. */
  timeoutMs?: number;
  /** Each question this attempt is answering, by request id: a repeat shares the first's answer. */
  asked: Map<RequestId, Promise<ElicitResult>>;
}

/** What a person who never answers is taken to have said. */
const CANCEL: ElicitResult = { action: "cancel" };

/**
 * A `notifications/message` read as an entry, or `undefined` for one that is not shaped like the
 * spec's — which is left to `onNotification`, where a listener can make of it what it likes.
 */
function logEntry(params: Notification["params"]): ServerLogEntry | undefined {
  const level = params?.level as LoggingLevel | undefined;
  if (!level || !LOG_LEVELS.includes(level) || !params || !("data" in params)) return undefined;
  const { logger } = params;
  return { level, ...(typeof logger === "string" ? { logger } : {}), data: params.data };
}

/** What `invoke` learns about a call on the way, for the `call` event. */
interface CallTrace {
  serverId?: string;
  toolName?: string;
  /** How much the tool said, before any cap and before `NO_OUTPUT` stood in for nothing. */
  chars?: number;
  truncated?: boolean;
  /** The answer came from the result cache. */
  cached?: boolean;
}

/** Milliseconds since a `performance.now()` reading, rounded: an event is not a benchmark. */
const elapsed = (started: number) => Math.round(performance.now() - started);

/** Whether a row keeps one of its tools from the model. */
const isHidden = (config: McpServerConfig, name: string) =>
  config.hiddenTools?.includes(name) ?? false;

/**
 * What a row lets the pool believe of one of its tools.
 *
 * The one reading of `trustAnnotations`: the result cache and `toolSafety()` both come here, so
 * what is cached and what a host runs side by side cannot disagree about a tool. Annotations are
 * the server's claims, so with no trust on the row — or no row, or no annotations — the answer is
 * the worst case, which is what a host assumes without asking.
 */
function safetyOf(
  config: McpServerConfig | undefined,
  annotations: ToolAnnotations | undefined,
): ToolSafety {
  if (!config?.trustAnnotations || !annotations) {
    return { readsOnly: false, idempotent: false, destructive: true };
  }
  const readsOnly = annotations.readOnlyHint === true;
  return {
    readsOnly,
    // The spec reads `idempotentHint` and `destructiveHint` only beside a tool that writes; a
    // read is idempotent and destroys nothing whatever else it says.
    idempotent: readsOnly || annotations.idempotentHint === true,
    destructive: !readsOnly && annotations.destructiveHint !== false,
  };
}

/** What `call()` answers when a tool returned nothing: a model must be told something. */
const NO_OUTPUT = "(no output)";

/** `call()`'s third argument in either of the shapes it accepts. */
function callOptions(options?: Iterable<string> | CallOptions): CallOptions {
  if (options === undefined) return {};
  if (typeof (options as Iterable<string>)[Symbol.iterator] === "function") {
    return { servers: options as Iterable<string> };
  }
  return options as CallOptions;
}

/**
 * One MCP client per configured server, exposing their tools to an agent loop as
 * `<slug>__<tool name>`.
 *
 * Connections are long-lived and shared across runs: a stdio server is a child process, and
 * spawning one per run would cost more than the run. `sync()` reconciles the pool against the
 * configured servers, on boot and after every write to them.
 *
 * A class rather than a singleton, so a consumer with two independent sets of servers — or a test
 * that wants a pool it can throw away — need not reach around a module global.
 */
export class McpPool {
  private entries = new Map<string, Entry>();
  /**
   * Qualified name -> the tool, and the client that answers it where one is connected.
   *
   * `client` is absent for a cold server's last-known tool: it is offered, and a call to it has to
   * wake the server first. `serverId` rides along so a run scoped to a few servers can be held to them by name: a caller
   * narrows what is offered, and `call` refuses the rest, since a model that remembers a tool
   * from a wider run would otherwise still reach it.
   */
  private index = new Map<string, { client?: Client; tool: PooledTool; serverId: string }>();

  /** What `toolsCache` holds for each server, as far as this pool knows. See `remember`. */
  private cached = new Map<string, string>();

  /** The name clashes the last `reindex` found, so a standing one is reported once, not per pass. */
  private clashes = new Set<string>();

  /** Everything currently subscribed to server→client notifications, across every server. */
  private listeners = new Set<(id: string, notification: Notification) => void>();
  private eventListeners = new Set<(event: PoolEvent) => void>();

  /** The requests still running on each client, so a redial can wait for them. See `renew`. */
  private inFlight = new WeakMap<Client, Set<Promise<unknown>>>();
  /** The calls in `inFlight` that asked to hear their server's log, by request. See `relayLog`. */
  private logSinks = new WeakMap<Promise<unknown>, LogSink>();
  /** The calls in `inFlight` that answer their own elicitations, by request. See `elicit`. */
  private elicitSinks = new WeakMap<Promise<unknown>, ElicitSink>();
  /** The redial each client that lost its session is being, or was, replaced by. See `renew`. */
  private renewals = new WeakMap<Client, Promise<void>>();
  /** When each client last heard anything from its server, as a `Date.now()` stamp. See `alive`. */
  private heard = new WeakMap<Client, number>();
  /** The liveness ping each client has outstanding, so a burst of requests sends one. */
  private pings = new WeakMap<Client, Promise<boolean>>();
  /** Which server each client is a connection to, for what a settling request has to look up. */
  private owners = new WeakMap<Client, string>();
  private readonly refreshMs: number;
  private readonly pingAfterMs: number;
  private readonly pingTimeoutMs: number;
  private readonly maxConnectionAgeMs?: number;
  private readonly lazy: boolean;
  private readonly idleTimeoutMs?: number;
  private readonly indexTools: boolean;

  private readonly load?: () => Promise<McpServerConfig[]>;
  private readonly clientName: string;
  private readonly clientVersion: string;
  private readonly log: PoolLog;
  private readonly crashBackoffMs: number;
  private readonly childEnv?: readonly string[];
  private readonly fetch?: FetchLike;
  private readonly connectTimeoutMs?: number;
  private readonly probeTimeoutMs?: number;
  private readonly callTimeoutMs?: number;
  private readonly coerceArguments: boolean;
  private readonly maxResultChars?: number;
  private readonly maxDescriptionChars?: number;
  private readonly logLevel?: LoggingLevel;
  private readonly maxLogsPerCall: number;
  private readonly toolsTokenWarning: number;
  /** The largest over-limit tool set `tools()` has reported. See `weigh`. */
  private weighed = 0;
  private readonly onElicit?: ElicitHandler;
  private readonly elicitTimeoutMs?: number;
  /** Whether connections declare elicitation: a pool-wide handler, or a host answering per call. */
  private readonly elicitation: boolean;
  private readonly elicitationModes: ("form" | "url")[];
  /** How each client picks its protocol revision. */
  private readonly protocol: ProtocolNegotiation;
  private readonly createTransport: TransportFactory;
  private readonly toolsCache?: McpPoolOptions["toolsCache"];
  /** Recent answers of tools that are safe to repeat, where the consumer asked for one. */
  private readonly results?: ResultCache<Required<ToolAnswer>>;

  /**
   * @param options See `McpPoolOptions`. All optional: a pool with no `load` is one driven by
   *   `sync(configs)` instead.
   */
  constructor({
    load,
    clientName = DEFAULT_CLIENT_NAME,
    clientVersion = POOL_VERSION,
    log,
    crashBackoffMs = CRASH_BACKOFF_MS,
    childEnv,
    fetch,
    connectTimeoutMs,
    probeTimeoutMs,
    callTimeoutMs,
    coerceArguments = true,
    maxResultChars,
    maxDescriptionChars,
    logLevel,
    maxLogsPerCall = DEFAULT_MAX_LOGS_PER_CALL,
    toolsTokenWarning = 3000,
    onElicit,
    elicitTimeoutMs,
    elicitation = false,
    elicitationModes = ["form"],
    protocol = "auto",
    lazy = false,
    idleTimeoutMs,
    refreshMs = DEFAULT_REFRESH_MS,
    pingAfterMs = DEFAULT_PING_AFTER_MS,
    pingTimeoutMs = DEFAULT_PING_TIMEOUT_MS,
    maxConnectionAgeMs,
    indexTools = true,
    createTransport: transportFactory = createTransport,
    toolsCache,
    resultCache,
  }: McpPoolOptions = {}) {
    this.load = load;
    this.clientName = clientName;
    this.clientVersion = clientVersion;
    this.crashBackoffMs = crashBackoffMs;
    this.childEnv = childEnv;
    this.fetch = fetch;
    this.connectTimeoutMs = connectTimeoutMs;
    this.probeTimeoutMs = probeTimeoutMs;
    this.callTimeoutMs = callTimeoutMs;
    this.coerceArguments = coerceArguments;
    this.maxResultChars = maxResultChars;
    this.maxDescriptionChars = maxDescriptionChars;
    this.logLevel = logLevel;
    this.maxLogsPerCall = maxLogsPerCall;
    this.toolsTokenWarning = toolsTokenWarning;
    this.onElicit = onElicit;
    this.elicitTimeoutMs = elicitTimeoutMs;
    this.elicitation = elicitation || onElicit !== undefined;
    this.elicitationModes = elicitationModes;
    this.protocol = protocol;
    this.lazy = lazy;
    this.idleTimeoutMs = idleTimeoutMs;
    this.refreshMs = refreshMs;
    this.pingAfterMs = pingAfterMs;
    this.pingTimeoutMs = pingTimeoutMs;
    this.maxConnectionAgeMs = maxConnectionAgeMs;
    this.indexTools = indexTools;
    this.createTransport = transportFactory;
    this.toolsCache = toolsCache;
    this.results = resultCache ? new ResultCache(resultCache) : undefined;
    this.log = log ?? {
      info: (message) => console.log(message),
      error: (message) => console.error(message),
    };
  }

  /**
   * Whatever the pool is already doing. Two callers interleaving in a reconcile both spawn a
   * child for the same entry, and the second overwrites the first — whose process is still
   * running with nothing left to close it. Chaining is enough; a sync is never on a hot path.
   */
  private running: Promise<void> = Promise.resolve();
  private pending?: ReturnType<typeof setTimeout>;
  /** A write has landed that the pool has not been reconciled for yet. */
  private owed = false;

  /**
   * Runs `work` after whatever is already queued. See `running`.
   *
   * @param work Runs once the queue reaches it.
   * @returns `work`'s own promise, rejection included — the copy that keeps the chain alive is a
   *   separate one.
   */
  private queue(work: () => Promise<void>): Promise<void> {
    const next = this.running.then(work);
    // The chain has to outlive a failure, or every later reconcile inherits its rejection. The
    // caller still gets the error; this copy only keeps the queue moving.
    this.running = next.catch(() => {});
    return next;
  }

  /**
   * Reconciles the pool against `configs`, or against `options.load` when given nothing.
   *
   * @param configs The servers to reconcile against. Omitted, `load` is asked — and on a pool
   *   built without one, that is a `no-configs` refusal rather than an empty set. Reconciling
   *   against nothing closes every server, and doing it because an argument was left off is the
   *   most destructive thing this API could do by accident. `sync([])` still means exactly that,
   *   from a caller who said so.
   * @returns Resolves when the reconcile this call queued has finished. Rejects with an
   *   `McpPoolError` of code `no-configs` when there is nothing to reconcile against.
   */
  sync(configs?: McpServerConfig[]): Promise<void> {
    return this.queue(() => this.reconcile(configs));
  }

  /**
   * Refuses a reconcile that has nothing to reconcile against, before it closes anything.
   *
   * An omitted `configs` used to fall through to `[]` on a pool with no `load` — the supported
   * shape for a consumer that owns its own rows and always passes them. That is the same code
   * path as a caller who really did drop every row, so every server was closed and forgotten with
   * no log line and no throw, and the next `client(id)` answered `unknown-server` for a row nobody
   * had removed. A `state()` of `[]` looks exactly like a pool that was never synced, which is
   * what made it quiet enough to reach a consumer's test suite as a bug in the consumer.
   *
   * `sync([])` still means "close everything": that is a caller saying so. Only the case where
   * nobody said it is refused.
   *
   * @param configs What the caller passed, `undefined` included — the case this is about.
   */
  private requireConfigs(configs?: McpServerConfig[]) {
    if (configs !== undefined || this.load) return;
    throw new McpPoolError(
      "no-configs",
      "This pool has no load(), so sync() and reconnect() need the configs to reconcile against. Pass [] to close every server.",
    );
  }

  /**
   * Tears one server's connection down and dials it again, changed or not.
   *
   * `sync` leaves an unchanged row alone, so it is no use when a server has wedged. Dropping the
   * entry first leaves the reconcile no choice but to connect it afresh.
   *
   * Unconditional, `lazy` included. A lazy reconcile registers a new entry at `idle` and waits
   * for a use, so without forcing the dial this method was a *stop* on a lazy pool: a caller
   * restarting a wedged server got a stopped one and a `state()` reading `idle`, and found out
   * only on the next call that spawned it. That the meaning of "reconnect" turned on a
   * constructor flag set somewhere else is the half of that which was not defensible. `stop()`
   * is the method for the other reading.
   *
   * @param id The server to drop and redial. An id the pool does not know is not an error; the
   *   reconcile still runs.
   * @param configs Passed on to that reconcile, exactly as `sync` takes it — including the
   *   `no-configs` refusal when it is omitted on a pool with no `load`. This is the easier of the
   *   two to leave off, since `reconnect(id)` reads as complete on its own.
   */
  reconnect(id: string, configs?: McpServerConfig[]): Promise<void> {
    return this.queue(async () => {
      // Before the close, not inside the reconcile: refusing after the entry is already gone
      // would leave the caller with the one server they named torn down as well as the error.
      this.requireConfigs(configs);
      const existing = this.entries.get(id);
      if (existing) {
        await this.close(existing, "reconnect");
        this.entries.delete(id);
      }
      await this.reconcile(configs, id);
    });
  }

  /**
   * Closes one server's connection, leaving the row registered and able to reconnect.
   *
   * The reap path without the clock: the server lands at `idle` with no `error` and no
   * `failedAt`, so no backoff stands between it and the next use — the same situation a timer
   * arrives at, reached by a person instead. `shutdown()` is every server and forgets them,
   * `sync()` only closes what the configs dropped, and neither is what an operator killing one
   * misbehaving child wants.
   *
   * A stopped server stays stopped: `reconcile` leaves an `idle` entry alone whether or not the
   * pool is lazy, so a later `sync()` over an unchanged row will not dial it again. Bringing it
   * back is a use — `call()` or `client()` — or `reconnect()`, which does not wait to be asked.
   *
   * @param id The server to close. An id the pool does not know is not an error: a caller
   *   stopping a child before deleting its row should not have to check first.
   * @returns Resolves once that child is closed, after whatever was already queued.
   */
  stop(id: string): Promise<void> {
    return this.queue(async () => {
      const entry = this.entries.get(id);
      if (!entry) return;
      await this.park(entry, "stop");
      this.log.info?.(`[mcp] ${slugOf(entry.config)}: stopped`);
    });
  }

  /**
   * Reconciles shortly after a write, rather than during it.
   *
   * A hook inside the mutation's transaction sees the table as it stood before the write it is
   * reacting to. Waiting also folds a batch of edits into one reconnect.
   *
   * For a pool with a `load` to go back to: without one there is no source to re-read, and the
   * debounced sync ends in the same `no-configs` refusal `sync()` gives, logged rather than
   * thrown since nobody is holding its promise.
   */
  syncSoon() {
    this.owed = true;
    clearTimeout(this.pending);
    this.pending = setTimeout(() => void this.settle(), 50);
    // A reconcile the pool has not got to yet is not a reason for the process to stay up, any
    // more than a pending reap is. `flush()` is how a caller that does want to wait for it says so.
    this.pending.unref?.();
  }

  private async settle() {
    // Cleared before the await, so from here on `owed` says a reconcile is *owed*, not that one
    // has finished. `flush` has to ask the queue about the latter.
    this.owed = false;
    await this.sync().catch((error) =>
      this.log.error?.(`[mcp] sync failed: ${errorMessage(error)}`),
    );
  }

  /**
   * Pays off a debounced reconnect now, for a reader who would otherwise see the pool as it stood
   * before their own write — "add a server", then "show me its status", milliseconds apart.
   *
   * The debounce is left standing rather than disarmed: the timer may belong to someone else's
   * write whose transaction has not committed.
   *
   * @returns Resolves once any owed reconcile, and whatever else was queued, have finished. Never
   *   rejects — a failed sync is logged, not thrown here.
   */
  async flush() {
    if (this.owed) await this.settle();
    // A debounce that has already fired is not a debt any more, and `owed` stays false for the
    // whole of the reconcile it started — which is the wait, not the end of it. The queue knows
    // about both, and awaiting it never rejects: `queue` keeps the chain alive past a failure.
    await this.running;
  }

  /**
   * Brings the entry set in line with the configured servers: closes what is gone, connects what
   * is new or changed, and leaves a healthy unchanged server alone.
   *
   * @param configs The wanted set, or `load`'s answer when omitted.
   * @param dial One id to connect even under `lazy`, so `reconnect` really does redial the
   *   server it was named for rather than registering it and leaving it for the next use.
   */
  private async reconcile(configs?: McpServerConfig[], dial?: string) {
    this.requireConfigs(configs);
    const wanted = configs ?? (this.load ? await this.load() : []);
    const keep = new Set(wanted.map((config) => config.id));
    for (const [id, entry] of this.entries) {
      if (!keep.has(id)) {
        // Deleted first, so a listener told it closed does not find it still in `state()`.
        this.entries.delete(id);
        // The consumer deletes a row's cached list with the row, so a row that comes back under
        // the same id starts with nothing known to be saved.
        this.cached.delete(id);
        await this.close(entry, "removed");
      }
    }
    await Promise.all(
      wanted.map(async (config) => {
        const existing = this.entries.get(config.id);
        // Read once, before `relabel` swaps the row in: it is the same answer afterwards, since a
        // relabel only happens where nothing about the connection moved.
        const same = existing !== undefined && sameConnection(existing.config, config);
        if (existing && same) {
          // Nothing about how to reach it moved, so the child stays up and a new name is applied
          // in place.
          this.relabel(existing, config);
          // Restarting a healthy server costs a process spawn for nothing, and nothing is wrong
          // with an idle one — not reconnecting it is what lazy is for. A failed one is what a
          // later sync should pick up, but not faster than the backoff.
          if (!this.retryDue(existing)) return;
        }
        if (existing) await this.close(existing, same ? "redial" : "changed");
        await this.connect(config, config.id === dial);
      }),
    );
    this.order(wanted);
    this.reindex();
  }

  /**
   * Puts the entries back in the order they were configured in.
   *
   * `reconcile` connects under `Promise.all`, so without this an operator's list reshuffles every
   * boot by whichever child was quickest. Rebuilt rather than sorted: the order is the caller's
   * array, and nothing on a row can reconstruct it.
   *
   * @param wanted The configs in the caller's order. Entries it does not name keep their places.
   */
  private order(wanted: McpServerConfig[]) {
    const ordered = new Map<string, Entry>();
    for (const { id } of wanted) {
      const entry = this.entries.get(id);
      if (entry) ordered.set(id, entry);
    }
    // Anything `wanted` did not name keeps its place: this method decides order, and dropping an
    // entry here would close nothing and leak its child.
    for (const [id, entry] of this.entries) if (!ordered.has(id)) ordered.set(id, entry);
    this.entries = ordered;
  }

  /**
   * Takes a server's new name without touching its connection.
   *
   * `slug` and `label` are baked into every tool's wire name and description at connect time, so
   * once a rename no longer restarts the server the derived half has to be rebuilt here — or the
   * model keeps being offered the old names.
   *
   * @param entry The live entry, mutated in place.
   * @param config Its new row. Only the derived half — names, descriptions, idle clock — is read.
   */
  private relabel(entry: Entry, config: McpServerConfig) {
    const renamed = slugOf(entry.config) !== slugOf(config) || entry.config.label !== config.label;
    const reclocked = entry.config.idleTimeoutMs !== config.idleTimeoutMs;
    const relevelled = this.levelOf(entry.config) !== this.levelOf(config);
    entry.config = copyConfig(config);
    // An edited idle timeout is no reason to restart the child, but the armed timer is still
    // running the old one, so re-arm rather than let it fire on a stale duration.
    if (reclocked) this.touch(entry);
    // Nor is a level. A level taken away is left as the server has it — there is no request that
    // means "back to your default" — and the next connect sends nothing.
    if (relevelled && entry.client) this.setLevel(entry, entry.client);
    if (!renamed) return;
    entry.tools = entry.tools.map((tool) => pooledTool(config, tool, this.maxDescriptionChars));
  }

  /** Whether a failed server is enabled, down, and has waited out its backoff. */
  private retryDue(entry: Entry) {
    if (!entry.config.enabled || entry.status !== "error") return false;
    return entry.failedAt === undefined || Date.now() - entry.failedAt >= this.crashBackoffMs;
  }

  /** Whether a use should dial this server: it is cold, or failed and past its backoff. */
  private dialDue(entry: Entry) {
    return entry.status === "idle" || this.retryDue(entry);
  }

  /**
   * Dials a server a use is waiting on, `lazy` or not, closing whatever was left of its last
   * connection first. Only ever from inside the queue — see `ensure`.
   */
  private async redial(entry: Entry) {
    await this.close(entry, "redial");
    await this.connect(entry.config, true);
  }

  /**
   * Connects whatever might answer a name the index does not know: the cold servers whose slug
   * could have produced it, and the failed ones that are due another attempt.
   *
   * `couldQualify` decides which those are, and it is exact in the direction that matters: every
   * server that really owns the name is woken. A name none of them could have produced is a name
   * no server has, and starting them to find that out is what a model inventing a tool used to
   * cost — one child process per configured server, dialled one after another, before the call
   * failed anyway. It gates the failed servers too: a crashed one used to be redialled by traffic
   * for any other server's tools, which is the same cost paid on the other path.
   *
   * The run's scope gates both. `call` re-checks the scope *after* this, so without it a run
   * scoped to one server could spawn a child for another by naming its tool — the whole case that
   * check exists for, since a model that has seen a name once will call it again from memory.
   * Refusing after the child is up refuses nothing that matters.
   *
   * Deliberately not a `sync()`: this runs from `call`, where the pool must not go back to `load`
   * for rows — a pool driven by explicit `sync(configs)` has no `load` at all, and asking an
   * absent one would reconcile against an empty set and close every server it has.
   *
   * @param qualifiedName The `<slug>__<tool>` a call asked for and the index could not answer.
   * @param allowed The run's scope, already a set. `undefined` is every server — see `scope`.
   */
  private wake(qualifiedName: string, allowed?: ReadonlySet<string>): Promise<void> {
    return this.queue(async () => {
      // Read inside the queue, like `ensure` does: another caller may have connected these while
      // this one waited, and dialling one twice is the orphaned child the queue exists to prevent.
      const candidates = [...this.entries.values()].filter(
        (entry) =>
          inScope(allowed, entry.config.id) &&
          couldQualify(slugOf(entry.config), qualifiedName) &&
          this.dialDue(entry),
      );
      for (const entry of candidates) await this.redial(entry);
      if (candidates.length > 0) this.reindex();
    });
  }

  /**
   * Rebuilt whenever the pool changes, so `call` resolves a name without scanning for it.
   *
   * Two servers can want the same name, and the index has one slot. The loser is left out and
   * said out loud rather than quietly overwritten: an overwrite gives the model a name that
   * dispatches to whichever server was `ready` at the time, so a reap moves it to the other
   * server and the next call moves it back.
   */
  private reindex() {
    this.index.clear();
    // Which of two rows sharing a namespace owns it, settled over every entry rather than the
    // `ready` ones that reach the index — see `namespaceOwners`.
    const { owner, shadowed } = namespaceOwners(
      Array.from(this.entries.values(), (entry) => entry.config),
    );
    const reported = new Set<string>();
    for (const [slug, lost] of shadowed) {
      const kept = owner.get(slug);
      const all = [kept, ...lost].sort();
      this.warnOnce(reported, `ns:${slug}:${all.join(",")}`, () =>
        this.log.error?.(
          `[mcp] ${all.join(", ")} all use the namespace "${slug}"; only ${kept}'s tools are ` +
            `offered — give the others a slug of their own`,
        ),
      );
    }

    for (const entry of this.entries.values()) {
      // A connected server's tools, and a cold one's last-known list. Read off the status rather
      // than off `entry.client`: a server being parked is `idle` before its client is closed, and
      // a call must not be dispatched to a client on its way out.
      const client = entry.status === "ready" ? entry.client : undefined;
      if (!client && entry.status !== "idle") continue;
      if (owner.get(slugOf(entry.config)) !== entry.config.id) continue;
      for (const tool of entry.tools) {
        // One server's own two tools can still land on one name: `qualify` substitutes every
        // character OpenAI refuses, so `fs.read` and `fs_read` become the same name once they are
        // legal. Listing order wins, since nothing else distinguishes them.
        const held = this.index.get(tool.qualified);
        if (held) {
          this.warnOnce(reported, `name:${entry.config.id}:${tool.qualified}`, () =>
            this.log.error?.(
              `[mcp] ${entry.config.id}/"${tool.name}" is not offered: it answers to ` +
                `"${tool.qualified}", which ${held.serverId}/"${held.tool.name}" already has`,
            ),
          );
          continue;
        }
        this.index.set(tool.qualified, { client, tool, serverId: entry.config.id });
      }
    }
    this.clashes = reported;
  }

  /**
   * Whether this entry is the one the index credits with a tool.
   *
   * `catalog` lists a ready server's tools straight off the entry, so without this a shadowed
   * server is browsed under names `call` refuses — the model picks a tool out of `load_tools`
   * and is told it does not exist.
   */
  private offers(entry: Entry, tool: PooledTool) {
    return this.index.get(tool.qualified)?.serverId === entry.config.id;
  }

  /**
   * Logs a clash the first reindex that finds it, and not again while it stands.
   *
   * A reindex runs on every connect, close and reap, so a misconfiguration nobody has fixed yet
   * would otherwise fill the log at the rate the pool churns. `clashes` is replaced each pass, so
   * one that is fixed and then made again is reported again.
   */
  private warnOnce(reported: Set<string>, key: string, warn: () => void) {
    reported.add(key);
    if (!this.clashes.has(key)) warn();
  }

  /**
   * A client for one connection, declaring what the pool's options let it answer.
   *
   * Capabilities are fixed at the handshake, so this is the one place they can be declared; an
   * elicitation handler set after the connect would be refused by the SDK as undeclared.
   *
   * The client negotiates its era at the connect: a server that answers `server/discover` is
   * spoken to on the 2026-07-28 revision, anything else through the 2025 `initialize` handshake.
   * The elicitation handler serves both. On a 2025 connection the server sends it as a request;
   * on a 2026 one the server answers the call itself with an input request, and the SDK hands
   * that to the same handler and sends the call again with the answer, so `call()` still
   * resolves to the final result.
   *
   * @param serverId The server this client will dial, for the elicitation handler to report.
   */
  private newClient(serverId: string): Client {
    const modes = Object.fromEntries(this.elicitationModes.map((mode) => [mode, {}]));
    const client = new Client(
      { name: this.clientName, version: this.clientVersion },
      {
        versionNegotiation: { mode: this.protocol },
        capabilities: {
          ...(this.elicitation ? { elicitation: modes } : {}),
          // "I may name a session": a server that declares the extension back is sent one per call.
          extensions: { [SESSION_EXTENSION_ID]: {} },
        },
      },
    );
    if (this.elicitation) {
      client.setRequestHandler("elicitation/create", (request, ctx) =>
        this.elicit(serverId, client, request.params, {
          signal: ctx.mcpReq.signal,
          requestId: ctx.mcpReq.id,
        }),
      );
    }
    return client;
  }

  /**
   * Puts one elicitation in front of whoever can answer it: the call that caused it where that
   * call can be named, then the pool-wide handler, then `decline`.
   *
   * Neither era names the call. On a 2025 connection the server sends the request with a related
   * id, but the client transports hand `onmessage` the message alone, so the handler's context
   * carries only the elicitation's own id. On a 2026-07-28 connection the server answers the call
   * with an input request, and the SDK fulfils it through this same handler with a context made
   * up for it: its id is the server's key for the input, and its signal follows the call's, but
   * nothing says which call. What is left is elimination, as for a log message — see `relayLog`.
   *
   * The elicitation's own id is still worth reading: a request the server sends again under the
   * same id, as a resumed stream replays it or a 2026 server asks again under the same key, is
   * the same question, and asking the person twice would make them answer twice. So a call
   * already answering that id is found first, whatever else is now in flight.
   *
   * @param serverId The server asking, for the handler to report.
   * @param client The connection it asked on.
   * @param params The request.
   * @param extra `signal` aborts when the server gives up on the request; `requestId` is its id.
   */
  private elicit(
    serverId: string,
    client: Client,
    params: ElicitRequestParams,
    extra: { signal: AbortSignal; requestId: RequestId },
  ): Promise<ElicitResult> {
    const { signal, requestId } = extra;
    const repeated = this.answering(client, requestId);
    if (repeated) return repeated;
    const only = this.soleRequest(client);
    const sink = only && this.elicitSinks.get(only);
    if (sink) {
      const asked = this.askForCall(sink, serverId, params, signal);
      sink.asked.set(requestId, asked);
      return asked;
    }
    if (this.onElicit) {
      return this.ask(this.onElicit, serverId, params, signal, this.elicitTimeoutMs);
    }
    // Declared for a host that answers per call, and no call can be named for this one.
    return Promise.resolve({ action: "decline" });
  }

  /** The answer a call in flight on `client` is already giving to `requestId`, if one is. */
  private answering(client: Client, requestId: RequestId): Promise<ElicitResult> | undefined {
    for (const request of this.inFlight.get(client) ?? []) {
      const asked = this.elicitSinks.get(request)?.asked.get(requestId);
      if (asked) return asked;
    }
    return undefined;
  }

  /**
   * One question put to the call it is attributed to, with that call's clock stopped while it
   * waits where the call asked for that.
   *
   * @param sink The call.
   * @param serverId The server asking.
   * @param params The request.
   * @param signal Aborts when the server gives up on the request.
   * @returns The answer; `cancel` once the call has settled, or when the wait runs out.
   */
  private async askForCall(
    sink: ElicitSink,
    serverId: string,
    params: ElicitRequestParams,
    signal: AbortSignal,
  ): Promise<ElicitResult> {
    const { settled, deadline } = sink;
    const handler = sink.onElicit ?? this.onElicit;
    if (!handler) return { action: "decline" };
    // Once the call has settled nothing is waiting on the answer: the server has given up on it,
    // or answered without it. A person who has not answered by then is a `cancel`.
    const gone = new Promise<ElicitResult>((resolve) => {
      if (settled.aborted) resolve(CANCEL);
      settled.addEventListener("abort", () => resolve(CANCEL), { once: true });
    });
    deadline?.pause();
    try {
      const ended = AbortSignal.any([signal, settled]);
      return await Promise.race([this.ask(handler, serverId, params, ended, sink.timeoutMs), gone]);
    } finally {
      deadline?.resume();
    }
  }

  /**
   * A handler, kept from throwing into the SDK's: a broken prompt is a `cancel`, not an error.
   *
   * @param signal Aborts when the answer is no longer wanted.
   * @param timeoutMs How long the answer may take, after which the server is answered `cancel`
   *   and the handler's signal aborts. Absent, as long as `signal` allows.
   */
  private async ask(
    handler: ElicitHandler,
    serverId: string,
    params: ElicitRequestParams,
    signal: AbortSignal,
    timeoutMs?: number,
  ): Promise<ElicitResult> {
    const expiry = timeoutMs == null ? undefined : AbortSignal.timeout(timeoutMs);
    // Answered `cancel` as soon as the answer is no longer wanted, whether or not the handler
    // listens for that. On a 2026-07-28 connection the SDK waits on this answer before it can
    // notice the call was stopped, so a handler that never settles would hold the call for ever.
    const late = new Promise<ElicitResult>((resolve) => {
      const cancel = () => resolve(CANCEL);
      if (signal.aborted) cancel();
      signal.addEventListener("abort", cancel, { once: true });
      expiry?.addEventListener("abort", cancel, { once: true });
    });
    try {
      const extra = { signal: expiry ? AbortSignal.any([signal, expiry]) : signal };
      return await Promise.race([handler(serverId, params, extra), late]);
    } catch (error) {
      this.log.error?.(`[mcp] ${serverId}: elicitation handler threw: ${errorMessage(error)}`);
      return CANCEL;
    }
  }

  /**
   * Registers a server as an entry and, unless the pool is lazy, dials it.
   *
   * @param row The row to connect, copied on the way in. A disabled one is registered at
   *   `disabled` and left there.
   * @param force Dial even under `lazy` — what a use does when it needs the child now.
   */
  private async connect(row: McpServerConfig, force = false) {
    // The pool's own copy from here on: an entry holding the caller's object is one the caller
    // can edit under it, and then `sameConnection` compares a row against itself.
    const config = copyConfig(row);
    const status = !config.enabled ? "disabled" : this.lazy && !force ? "idle" : "connecting";
    const entry: Entry = { config, status, tools: [] };
    // What this server was last known to offer, where this connect replaces an entry that reaches
    // the same server: the list a redial of a cold server is compared against.
    const prior = this.entries.get(config.id);
    const known = prior && sameConnection(prior.config, config) ? prior : undefined;
    // Carried over for the length of the dial, so a system prompt built while a reaped server
    // wakes still has its section. A changed row starts with none: the old handshake was another
    // server's.
    entry.handshake = known?.handshake;
    this.entries.set(config.id, entry);
    // Registered but not dialled: a lazy pool still reconciles the entry set on `sync`, so
    // `state()` is complete and a later use has something to connect. Only the child is deferred.
    if (status === "idle") await this.recall(entry);
    if (status !== "connecting") return;

    // Held outside the try so the catch can close it. Between `connect` resolving and
    // `entry.client` being set there is a live child that only this variable names.
    let client: Client | undefined;
    const started = performance.now();
    try {
      const dialled = this.newClient(config.id);
      client = dialled;
      // Before the connect, and per connection rather than once at construction: a server can
      // send `logging/message` or `tools/list_changed` during its own startup, and a handler
      // installed after `listTools` would have missed it.
      client.fallbackNotificationHandler = async (notification) => {
        this.heard.set(dialled, Date.now());
        if (notification.method === LOG_MESSAGE && this.relayLog(dialled, notification)) return;
        this.notify(config.id, notification);
        if (notification.method === TOOLS_LIST_CHANGED) this.relist(entry, dialled, "notification");
      };
      const transport = this.createTransport(config, {
        childEnv: this.childEnv,
        fetch: this.fetch,
      });
      // Listening before the connect, because a server that dies during startup says whatever it
      // has to say then, and the connect only reports that the pipe closed.
      entry.stderrTail = readStderrTail(transport);
      // The row first, the pool's default behind it: connect cost belongs to the server, and a
      // `uvx` package that downloads itself on first run and a local `node` child cannot share one
      // number without the fast one losing its bound. Read here rather than held on the entry, so
      // an edit reaches the next connect without a restart.
      const timeoutMs = config.connectTimeoutMs ?? this.connectTimeoutMs;
      // One budget across the whole connect rather than one per request: the number a consumer
      // picks is what its boot can afford to stall for. The list is skipped entirely when nothing
      // is going to read the index — see `indexTools`, where the walk is a round trip per page
      // for nobody.
      const tools = await dial(client, transport, { timeoutMs, listTools: this.indexTools });

      entry.client = client;
      entry.status = "ready";
      // Only reachable from inside this method — the transport is the pool's from here on, and an
      // operator with a wedged child has nothing else to find it in `ps` by.
      const pid = "pid" in transport ? transport.pid : undefined;
      entry.pid = typeof pid === "number" ? pid : undefined;
      entry.startedAt = Date.now();
      entry.listedAt = entry.startedAt;
      this.heard.set(client, entry.startedAt);
      this.owners.set(client, config.id);
      entry.handshake = {
        instructions: client.getInstructions(),
        capabilities: client.getServerCapabilities(),
        era: client.getProtocolEra(),
      };
      this.adopt(entry, tools);
      this.remember(entry, tools);
      this.setLevel(entry, client);
      this.listenForChanges(entry, client);
      // Installed only once the server is up: a child that dies mid-handshake is reported by
      // `connect` rejecting, and `onClose` firing then would race the success path below.
      client.onclose = () => this.onClose(entry);
      // Started here rather than on first use, so a server connected eagerly and never asked for
      // anything is reaped like any other.
      this.touch(entry);
      this.log.info?.(
        this.indexTools
          ? `[mcp] ${slugOf(config)}: ${entry.tools.length} tool(s)`
          : `[mcp] ${slugOf(config)}: connected`,
      );
      this.emit({
        type: "connect",
        serverId: config.id,
        ms: elapsed(started),
        tools: entry.tools.length,
      });
      // A cold server's last-known list was being offered until now. Where the server came back
      // offering something else, that is a change like any other.
      if (known?.fingerprint !== undefined) {
        this.announce(entry, known.fingerprint, known.tools, "reconnect");
      }
    } catch (error) {
      // The handshake got far enough to start a child and not far enough to hand it over. Nothing
      // else holds this client, so `close()` and `shutdown()` would never reach the process.
      await client?.close().catch(() => {});
      const reason = this.fail(entry, errorMessage(error));
      this.log.error?.(`[mcp] ${slugOf(config)}: ${reason}`);
      this.emit({
        type: "connect-failed",
        serverId: config.id,
        ms: elapsed(started),
        error: reason,
      });
    }
  }

  /**
   * Takes a `tools/list` result as what this server offers, and fingerprints it.
   *
   * What a connect and a re-list share, so the two cannot build a tool differently. Under
   * `indexTools: false` nothing was listed, and an entry with no list has no fingerprint either:
   * the hash of an empty list would read as a server that offers nothing.
   *
   * @param entry Mutated in place. The caller reindexes.
   * @param listed Every page of the server's tools, in the server's order.
   */
  private adopt(entry: Entry, listed: ListedTool[]) {
    entry.tools = listed.map((tool) =>
      pooledTool(
        entry.config,
        {
          name: tool.name,
          description: tool.description ?? "",
          parameters: (tool.inputSchema ?? { type: "object" }) as Record<string, unknown>,
          // Kept, not interpreted: the pool has no use for them, and a host deciding whether a
          // call needs a person's approval has no other way to see them.
          title: tool.title,
          annotations: tool.annotations,
          outputSchema: tool.outputSchema as Record<string, unknown> | undefined,
          meta: tool._meta,
        },
        this.maxDescriptionChars,
      ),
    );
    entry.fingerprint = this.indexTools ? toolsFingerprint(listed) : undefined;
    entry.stale = false;
  }

  /**
   * Gives a row that was registered without being dialled the tools `toolsCache` holds for it.
   *
   * A list fetched over another connection is not this row's, so it is left where it is: the
   * next connect overwrites it.
   */
  private async recall(entry: Entry) {
    if (!this.toolsCache || !this.indexTools) return;
    const { id } = entry.config;
    try {
      const held = await this.toolsCache.load(id);
      if (!held || held.connection !== connectionFingerprint(entry.config)) return;
      this.adopt(entry, held.tools as ListedTool[]);
      entry.stale = true;
      this.cached.set(id, `${held.connection}:${entry.fingerprint}`);
    } catch (error) {
      this.log.error?.(`[mcp] ${slugOf(entry.config)}: tools cache: ${errorMessage(error)}`);
    }
  }

  /**
   * Hands a fresh list to `toolsCache`, unless it is the one the cache already holds.
   *
   * Not awaited: a store that is slow must not hold a connect open, and one that fails has cost
   * nothing but the next cold start's catalogue.
   */
  private remember(entry: Entry, listed: ListedTool[]) {
    if (!this.toolsCache || !this.indexTools) return;
    const { id } = entry.config;
    const connection = connectionFingerprint(entry.config);
    const key = `${connection}:${entry.fingerprint}`;
    if (this.cached.get(id) === key) return;
    this.cached.set(id, key);
    const failed = (error: unknown) => {
      // Forgotten, so the next connect tries again rather than believing this one landed.
      if (this.cached.get(id) === key) this.cached.delete(id);
      this.log.error?.(`[mcp] ${slugOf(entry.config)}: tools cache: ${errorMessage(error)}`);
    };
    try {
      Promise.resolve(
        this.toolsCache.save(id, { connection, tools: listed as CachedTools["tools"] }),
      ).catch(failed);
    } catch (error) {
      failed(error);
    }
  }

  /**
   * Reports a server's tools having moved, if they did.
   *
   * @param entry The server, already holding its new list. The caller has reindexed.
   * @param before The fingerprint of the list it replaced.
   * @param had The tools of the list it replaced.
   * @param cause What made the pool look.
   * @returns Whether anything moved.
   */
  private announce(
    entry: Entry,
    before: string,
    had: readonly PooledTool[],
    cause: ToolsChangeCause,
  ) {
    const after = entry.fingerprint ?? "";
    if (after === before) return false;
    // A tool that kept its name may not have kept its meaning, or its annotations.
    this.results?.clear(entry.config.id);
    const was = new Set(had.map((tool) => tool.name));
    const now = new Set(entry.tools.map((tool) => tool.name));
    this.log.info?.(
      `[mcp] ${slugOf(entry.config)}: its tools changed, ${entry.tools.length} tool(s) now`,
    );
    this.emit({
      type: "tools-changed",
      serverId: entry.config.id,
      cause,
      before,
      after,
      tools: entry.tools.length,
      added: [...now].filter((name) => !was.has(name)),
      removed: [...was].filter((name) => !now.has(name)),
    });
    return true;
  }

  /**
   * Lists a connected server's tools again, because it said they changed or because the list it
   * has is older than `refreshMs`.
   *
   * The pool used to forward `tools/list_changed` and do nothing else, so the index stayed at
   * whatever the connect saw: `call()` refused a tool that now existed and offered one that was
   * gone, and the only way to catch up was a `reconnect()` that restarted the child.
   *
   * Queued, like everything that changes what an entry holds, and the entry keeps its place: the
   * list is swapped on the entry where it stands, so `tools()` still answers in configuration
   * order and then the server's own. An append would move every later definition and cost a
   * prompt cache its prefix on each change.
   *
   * A burst of notifications is one walk — `relistOwed` is cleared as the walk starts, so one
   * arriving during it still gets its own. A refresh is held by `refreshing` for its whole length
   * instead: nothing new has been said, so a use during the walk has nothing to add to it. A walk
   * that fails leaves the list as it was: a server that cannot answer `tools/list` just now has not
   * stopped offering what it offered.
   *
   * A quiet connection is pinged first, as a call's would be. One that does not answer is handed
   * to `renew`, whose connect lists the tools itself — not awaited, since the redial is queued
   * behind this very work.
   *
   * @param entry The server to list.
   * @param client The connection to list it on. A re-list for one that has since been replaced is
   *   dropped — the connect that replaced it listed the tools itself.
   * @param cause The server's notification, or the pool's own clock.
   */
  private relist(entry: Entry, client: Client, cause: "notification" | "refresh") {
    // A server that declared no `tools` has none to list again, and asking is Method not found —
    // a refresh against a prompts-only server would log that as a failure on every use.
    if (!this.indexTools || !client.getServerCapabilities()?.tools) return;
    if (cause === "notification") {
      if (entry.relistOwed) return;
      entry.relistOwed = true;
    } else {
      if (entry.refreshing || entry.relistOwed) return;
      entry.refreshing = true;
    }
    void this.queue(async () => {
      if (cause === "notification") entry.relistOwed = false;
      try {
        await this.walk(entry, client, cause);
      } finally {
        if (cause === "refresh") entry.refreshing = false;
      }
    });
  }

  /** `relist`'s work, from inside the queue. */
  private async walk(entry: Entry, client: Client, cause: "notification" | "refresh") {
    const current = () => this.entries.get(entry.config.id) === entry && entry.client === client;
    if (!current()) return;
    if (!(await this.alive(entry, client))) {
      if (current()) void this.renew(entry.config.id, client, "unresponsive");
      return;
    }
    if (!current()) return;
    const slug = slugOf(entry.config);
    // The same budget a connect gets, since it is the same walk against the same server.
    const timeoutMs = entry.config.connectTimeoutMs ?? this.connectTimeoutMs;
    entry.listedAt = Date.now();
    let listed: ListedTool[];
    try {
      listed = await listAllTools(client, timeoutMs == null ? undefined : { timeout: timeoutMs });
    } catch (error) {
      this.log.error?.(
        cause === "refresh"
          ? `[mcp] ${slug}: could not list its tools again: ${errorMessage(error)}`
          : `[mcp] ${slug}: could not list its changed tools: ${errorMessage(error)}`,
      );
      return;
    }
    this.heard.set(client, Date.now());
    // The server can have crashed while it was answering: `onClose` is not queued.
    if (!current()) return;
    const before = entry.fingerprint ?? "";
    const had = entry.tools;
    this.adopt(entry, listed);
    // A server may announce a change that changed nothing the pool reads, and some announce one
    // on every start; a refresh usually finds nothing. Nothing moved, so there is nothing to
    // reindex, save or tell anyone — and `tools()`, which reads the index, sends the same bytes.
    if (entry.fingerprint === before) return;
    this.remember(entry, listed);
    this.reindex();
    this.announce(entry, before, had, cause);
  }

  /**
   * Starts a `refreshMs` re-list of a server a use has just touched, where its list is due one.
   *
   * Only a connected server: one that is idle, reaped or down is never woken just to be asked,
   * and its next connect lists the tools anyway.
   */
  private refreshIfDue(entry: Entry) {
    const every = entry.config.refreshMs ?? this.refreshMs;
    const { client } = entry;
    if (!every || !this.indexTools || entry.status !== "ready" || !client) return;
    if (Date.now() - (entry.listedAt ?? 0) < every) return;
    this.relist(entry, client, "refresh");
  }

  /**
   * A connected server dropped its connection without being asked to.
   *
   * The pool used to have no idea: the entry stayed `ready`, `index` kept handing out its tools,
   * and the failure surfaced as a transport error inside a tool call. Marking it failed is also
   * what lets a later `sync` pick it back up.
   */
  private onClose(entry: Entry) {
    if (entry.closing) return;
    this.disarm(entry);
    this.forget(entry);
    this.results?.clear(entry.config.id);
    const reason = this.fail(entry, "the server closed the connection");
    // Cleared rather than kept as a last-known list, unlike a reap: `state()` must not read as a
    // server that is down but still has tools to offer.
    this.unlist(entry);
    this.reindex();
    this.log.error?.(`[mcp] ${slugOf(entry.config)}: ${reason}`);
    this.emit({ type: "close", serverId: entry.config.id, reason: "crash", error: reason });
  }

  /**
   * Forgets what a server offered, list and fingerprint together. The caller reindexes.
   *
   * Not the handshake: a reap goes through here for a server that lists nothing — every server
   * under `indexTools: false` — and that consumer is the one reading `capabilities`. A failure
   * drops it in `fail`, and a disabled entry never had one.
   */
  private unlist(entry: Entry) {
    entry.tools = [];
    entry.fingerprint = undefined;
    entry.stale = false;
  }

  /**
   * Marks a server failed and starts its backoff.
   *
   * @param fallback What went wrong as the pool saw it, used where the child said nothing.
   * @returns The reason recorded: what the child wrote to stderr on the way out, where it wrote
   *   anything — "ModuleNotFoundError: no module named mcp_server_git" beats "MCP error -32000:
   *   Connection closed".
   */
  private fail(entry: Entry, fallback: string) {
    entry.status = "error";
    // A failed dial carried the last connection's handshake in; an error row has none to report.
    entry.handshake = undefined;
    entry.error = entry.stderrTail?.() || fallback;
    entry.failedAt = Date.now();
    return entry.error;
  }

  /**
   * Closes a server that is not wanted for now, leaving it where the next use can start it.
   *
   * What a reap and a `stop` share. Everything is settled before the close rather than after it:
   * the close is awaited, and for its length an entry the index still credits with a client is
   * one a warm `call` dispatches to — on the client being closed. It is also what a listener told
   * the server closed reads from `state()`.
   *
   * The tools stay, marked `stale`: nothing went wrong, so what the server offered a moment ago is
   * the best account of what it will offer when a call brings it back. Dropping them is what made
   * a reaped server vanish from a catalogue until something happened to call it by name.
   *
   * @param entry Left `idle` with no `error` and no `failedAt`, so no backoff stands between it
   *   and the next use. A disabled one stays `disabled`: it is already off, for a reason `idle`
   *   would lose.
   * @param reason Why, for the `close` event.
   */
  private async park(entry: Entry, reason: "idle" | "stop") {
    if (entry.status !== "disabled") entry.status = "idle";
    entry.error = undefined;
    entry.failedAt = undefined;
    // A disabled server offers nothing, cold or otherwise.
    if (entry.status === "idle" && entry.tools.length > 0) entry.stale = true;
    else this.unlist(entry);
    this.reindex();
    await this.close(entry, reason);
  }

  /**
   * Closes a server's client and stops its idle clock, without touching its status.
   *
   * @param entry Marked `closing` first, so the close does not read as a crash to `onClose`.
   * @param reason Why, for the `close` event.
   */
  private async close(entry: Entry, reason: PoolCloseReason) {
    entry.closing = true;
    this.disarm(entry);
    // Whatever replaces this connection is a server that may answer differently — restarted,
    // re-pointed, or simply later than a reap.
    this.results?.clear(entry.config.id);
    const open = entry.client !== undefined;
    try {
      await entry.client?.close();
    } catch {
      // a server that died on its own is already closed
    }
    this.forget(entry);
    // Only for a connection there was: a redial of a server that is already down closes nothing,
    // and an event for it would read as a second close.
    if (open) this.emit({ type: "close", serverId: entry.config.id, reason });
  }

  /**
   * Drops everything that only describes a live connection.
   *
   * The pid and the start time have to go with the client that made them, or `state()` names a
   * process that is gone — and a pid is reused, so a stale one names somebody else's.
   */
  private forget(entry: Entry) {
    entry.client = undefined;
    entry.pid = undefined;
    entry.startedAt = undefined;
  }

  /**
   * Tool definitions for the model. Pass `names` to get only those — on-demand loading sends a
   * handful of schemas instead of every one.
   *
   * `servers` is the run's scope, applied here as well as in `catalog` because a name can also
   * arrive from `load_tools`, where the model rather than the pool chose it.
   *
   * @param options `names` and `servers` — see `ToolsOptions`. Named rather than positional
   *   because the two are the same type and transposing them answers with an empty array.
   */
  tools({ names, servers }: ToolsOptions = {}): ToolDefinition[] {
    const allowed = scope(servers);
    const definitions: ToolDefinition[] = [];
    let tokens = 0;
    // A model asking for the same tool twice would otherwise be sent two definitions under one
    // function name, which OpenAI rejects — a bad request rather than a bad answer, and one that
    // reads as the caller's bug. Caller order is kept; the first mention wins.
    const seen = new Set<string>();
    // Every server in scope when nothing was named, since a server listing nothing has no name in
    // the index to be touched by; only the owners of the names asked for otherwise.
    const touched = new Set<string>();
    for (const name of names ?? this.index.keys()) {
      const found = this.index.get(name);
      if (!found) {
        // Skipped either way — a name nothing offers is a tool the model is not sent, and its
        // next call says so plainly. Said out loud because the silent version is invisible to the
        // one caller it hurts: a consumer holding names from before a rename watches its agent
        // quietly lose tools, and nothing in this log ever mentioned it.
        if (!this.expected(name)) this.log.info?.(`[mcp] no tool named ${name} is offered`);
        continue;
      }
      if (!inScope(allowed, found.serverId)) continue;
      // Skipped silently even when asked for by name: to the model a hidden tool does not exist,
      // and "no tool named …" in the log would read as a rename that never happened.
      const owner = this.entries.get(found.serverId);
      if (owner && isHidden(owner.config, found.tool.name)) continue;
      touched.add(found.serverId);
      if (seen.has(found.tool.qualified)) continue;
      seen.add(found.tool.qualified);
      definitions.push(found.tool.definition);
      tokens += found.tool.tokens;
    }
    this.weigh(definitions.length, tokens);
    for (const entry of this.entries.values()) {
      const asked =
        names === undefined ? inScope(allowed, entry.config.id) : touched.has(entry.config.id);
      if (asked) this.refreshIfDue(entry);
    }
    return definitions;
  }

  /**
   * Says so when a tool set is bigger than a small context window can hold.
   *
   * Once, and again only for a set larger than the last one reported: an agent loop asks for its
   * tools every iteration, and on-demand loading asks for a different handful each time, so
   * anything keyed on the set itself would say it on every turn.
   */
  private weigh(count: number, tokens: number) {
    const limit = this.toolsTokenWarning;
    if (!limit || tokens <= limit || tokens <= this.weighed) return;
    this.weighed = tokens;
    this.log.info?.(
      `[mcp] ${count} tool definition(s) come to about ${tokens} tokens, past the ${limit} ` +
        `toolsTokenWarning is set to — a small context window truncates them silently`,
    );
  }

  /**
   * The tools each row's `alwaysLoad` names, as the names a model calls them by.
   *
   * What on-demand loading sends before the model has asked for anything:
   * `tools({ names: pool.alwaysLoaded(servers), servers })`. Only what `tools()` would hand back —
   * a name the server does not offer, a hidden one, or one another server holds is left out — so
   * the answer is never a name the model is then told does not exist. A cold server answers from
   * its last-known list. Never connects.
   *
   * @param servers The run's scope, read the same way `tools` reads it.
   * @returns Qualified names, servers in configuration order and each row's names in its own.
   */
  alwaysLoaded(servers?: Iterable<string>): string[] {
    const allowed = scope(servers);
    const out: string[] = [];
    for (const entry of this.entries.values()) {
      const wanted = entry.config.alwaysLoad;
      if (!wanted?.length || !inScope(allowed, entry.config.id)) continue;
      for (const name of new Set(wanted)) {
        const tool = entry.tools.find((candidate) => candidate.name === name);
        if (!tool || isHidden(entry.config, name) || !this.offers(entry, tool)) continue;
        out.push(tool.qualified);
      }
    }
    return out;
  }

  /**
   * Whether a name that missed the index might still turn up.
   *
   * A lazy pool's cold server may have no tools indexed and `tools()` deliberately does not
   * connect one, so a name that server could own is early rather than missing; same for one still
   * shaking hands. Anything else means no server that is going to answer has this tool.
   *
   * Deliberately not `error`. The pool cannot tell a caller's stale name from a model's invented
   * one, and the second arrives through `load_tools` as a matter of course — a level that says
   * "something is wrong" would be wrong most of the time it fired.
   *
   * @param qualifiedName The name that missed.
   * @returns True while some idle or connecting server could still own it.
   */
  private expected(qualifiedName: string) {
    // Nothing is ever going to turn up: with no indexing, connecting a server puts no tool in the
    // index, so every name misses for good.
    if (!this.indexTools) return false;
    for (const entry of this.entries.values()) {
      if (entry.status !== "idle" && entry.status !== "connecting") continue;
      if (couldQualify(slugOf(entry.config), qualifiedName)) return true;
    }
    return false;
  }

  /**
   * Listens for what the pool does: each connect and how long it took, each close and why, and
   * each `call()` with its duration, outcome and size.
   *
   * For a tracer, a metrics exporter or a UI's activity feed, which otherwise wrap every method.
   * `PoolLog` is for a person reading; this is for code. Listeners run synchronously as each thing
   * happens, and one that throws is logged and skipped.
   *
   * @param listener Called with every `PoolEvent`.
   * @returns Unsubscribes this listener.
   */
  onEvent(listener: (event: PoolEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  /**
   * Hands one event to every `onEvent` listener, synchronously.
   *
   * A throwing listener is logged and stepped over: events fire from inside a call, a connect
   * and a close, and a tracer's bug must not become the pool's.
   */
  private emit(event: PoolEvent) {
    for (const listener of this.eventListeners) {
      try {
        listener(event);
      } catch (error) {
        this.log.error?.(`[mcp] event listener threw on ${event.type}: ${errorMessage(error)}`);
      }
    }
  }

  /**
   * Subscribe to notifications from any connected server. Returns an unsubscribe function.
   *
   * The SDK drops whatever it does not handle, so without this a `tools/list_changed`,
   * `resources/updated` or `logging/message` goes nowhere — and a consumer relaying the protocol
   * onward has no other way to see them. The id comes first because a listener hears from every
   * server at once and the notification does not say which one sent it.
   *
   * A subscription to the pool rather than to a connection, so it outlives both: a server that
   * reconnects keeps delivering to it, and `shutdown()` — which documents that the pool stays
   * usable — leaves it in place, so a consumer that subscribed once at boot is still subscribed
   * after a shutdown and a fresh `sync()`. Unsubscribing is this function's job and nothing
   * else's.
   *
   * @param listener Called with the sending server's id and the notification. Throwing is
   *   contained — the other listeners still run.
   * @returns Unsubscribes. Safe to call more than once.
   */
  onNotification(listener: (id: string, notification: Notification) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Hands one notification to every listener.
   *
   * A throwing listener is logged and stepped over rather than allowed to take the others with
   * it: this runs inside the SDK's handler, where a rejection becomes a protocol-level error on a
   * server that did nothing wrong.
   *
   * @param id The server it came from — the notification itself does not say.
   * @param notification Whatever the SDK did not handle.
   */
  private notify(id: string, notification: Notification) {
    for (const listener of this.listeners) {
      try {
        listener(id, notification);
      } catch (error) {
        this.log.error?.(`[mcp] ${id}: notification listener threw: ${errorMessage(error)}`);
      }
    }
  }

  /** The level a row asks for: its own, else the pool's, else none at all. */
  private levelOf(config: McpServerConfig): LoggingLevel | undefined {
    return config.logLevel ?? this.logLevel;
  }

  /**
   * Sends a server the level its row asks for, if it asks for one and the server logs.
   *
   * Not awaited by the connect: a server that is slow to answer it is no less ready to answer a
   * tool, and the request is on the wire ahead of any call made after this, so the server reads
   * it first anyway. A refusal is a log line — a server that cannot be quietened is still one
   * whose tools work.
   *
   * @param entry The server, for its row and its name.
   * @param client The connection to set it on. Passed rather than read off the entry, since a
   *   connect sets the level before anything else could have replaced it.
   */
  private setLevel(entry: Entry, client: Client) {
    const level = this.levelOf(entry.config);
    // The SDK refuses the request itself to a server that did not declare `logging`, so this is
    // the same answer without a rejection to swallow. The 2026-07-28 revision has no
    // `logging/setLevel` at all: such a server logs to stderr or telemetry instead.
    if (!level || !client.getServerCapabilities()?.logging) return;
    if (client.getProtocolEra() === "modern") return;
    const timeoutMs = entry.config.callTimeoutMs ?? this.callTimeoutMs;
    client
      .setLoggingLevel(level, timeoutMs != null ? { timeout: timeoutMs } : undefined)
      .catch((error: unknown) => {
        // A connection closed under the request says nothing about the level.
        if (entry.client !== client) return;
        this.log.error?.(
          `[mcp] ${slugOf(entry.config)}: logging/setLevel ${level}: ${errorMessage(error)}`,
        );
      });
  }

  /**
   * Opens the stream a 2026-07-28 server sends its list changes on, for whatever lists it says
   * change.
   *
   * A 2025 server pushes `notifications/tools/list_changed` unasked; a 2026-07-28 one sends it
   * only on a `subscriptions/listen` stream the client opened. The SDK hands what arrives there to
   * the same notification handler, so `relist` and `onNotification` see both eras alike. Not
   * awaited by the connect, like `setLevel`: a server slow to acknowledge is no less ready.
   *
   * A stream the server drops is opened again while this is still the server's connection; one
   * the server ended on purpose, or that ended with the connection, is left closed.
   *
   * @param entry The server, for its name and to tell whether the connection is still current.
   * @param client The connection to listen on.
   */
  private listenForChanges(entry: Entry, client: Client) {
    if (client.getProtocolEra() !== "modern") return;
    const capabilities = client.getServerCapabilities();
    const filter = {
      toolsListChanged: capabilities?.tools?.listChanged === true,
      promptsListChanged: capabilities?.prompts?.listChanged === true,
      resourcesListChanged: capabilities?.resources?.listChanged === true,
    };
    if (!filter.toolsListChanged && !filter.promptsListChanged && !filter.resourcesListChanged) {
      return;
    }
    client.listen(filter).then(
      (subscription) => {
        void subscription.closed.then((how) => {
          if (how !== "remote" || entry.client !== client) return;
          setTimeout(() => {
            if (entry.client === client) this.listenForChanges(entry, client);
          }, LISTEN_RETRY_MS).unref();
        });
      },
      (error: unknown) => {
        if (entry.client !== client) return;
        this.log.error?.(
          `[mcp] ${slugOf(entry.config)}: subscriptions/listen: ${errorMessage(error)}`,
        );
      },
    );
  }

  /**
   * Hands a server's log message to the call it belongs to, where one can be named.
   *
   * Named by elimination: the SDK gives a notification handler the notification alone, and the
   * http transport drops which response stream carried it, so the only call a message can be
   * pinned on is the one request in flight on its connection. Two in flight is two candidates
   * and no answer. Past the call's cap the message is counted for the summary and left to
   * `onNotification`, as is one with no listening call.
   *
   * @param client The connection the message arrived on.
   * @param notification A `notifications/message`.
   * @returns Whether a call heard it, in which case nobody else is told.
   */
  private relayLog(client: Client, notification: Notification): boolean {
    const only = this.soleRequest(client);
    const sink = only && this.logSinks.get(only);
    const entry = sink && logEntry(notification.params);
    if (!sink || !entry) return false;
    if (sink.heard >= this.maxLogsPerCall) {
      sink.dropped += 1;
      sink.worst = Math.max(sink.worst, LOG_LEVELS.indexOf(entry.level));
      return false;
    }
    sink.heard += 1;
    this.hear(sink, entry);
    return true;
  }

  /**
   * Tells a call what the cap kept from it, once it has settled and the count is final.
   *
   * At the worst level among the dropped, so an error past the cap is not summarised as noise.
   */
  private summarise(sink: LogSink) {
    if (sink.dropped === 0) return;
    const { dropped } = sink;
    this.hear(sink, {
      level: LOG_LEVELS[sink.worst] ?? "debug",
      data: `${dropped} more message${dropped === 1 ? "" : "s"} dropped`,
      dropped,
    });
  }

  /** `onLog`, kept from throwing into the SDK's handler — the same reasoning as `notify`. */
  private hear(sink: LogSink, entry: ServerLogEntry) {
    try {
      sink.onLog(entry);
    } catch (error) {
      this.log.error?.(`[mcp] log listener threw: ${errorMessage(error)}`);
    }
  }

  /**
   * The connected client for a server, connecting it if it is idle or merely down.
   *
   * The single door every use goes through, so lazy connect and the idle clock cannot disagree
   * about what counts as a use.
   *
   * @param entry The server wanted.
   * @returns The entry as it stands afterwards, re-read from the map — a reconnect replaces the
   *   object, so this is not always the one passed in.
   */
  private async ensure(entry: Entry): Promise<Entry> {
    if (this.dialDue(entry)) {
      await this.queue(async () => {
        // Re-read inside the queue: another caller may have connected this server while this one
        // waited, and dialling it twice is the orphaned child the queue exists to prevent.
        const current = this.entries.get(entry.config.id);
        if (!current || !this.dialDue(current)) return;
        await this.redial(current);
        this.reindex();
      });
    }
    const current = this.entries.get(entry.config.id) ?? entry;
    this.touch(current);
    return current;
  }

  /** Restarts this server's idle clock. Called on every use, which is what "idle" measures. */
  private touch(entry: Entry) {
    this.disarm(entry);
    const timeout = entry.config.idleTimeoutMs ?? this.idleTimeoutMs;
    if (!timeout || !entry.client) return;
    // The handle is passed to its own callback so `reap` can tell whether it is still the timer
    // the entry is waiting on — see `reap`. Safe to close over: the callback cannot run before
    // the assignment it reads.
    const timer: ReturnType<typeof setTimeout> = setTimeout(() => this.reap(entry, timer), timeout);
    entry.idleTimer = timer;
    // A pool waiting to reap a server is not a reason for the process to stay up.
    timer.unref?.();
  }

  private disarm(entry: Entry) {
    if (entry.idleTimer === undefined) return;
    clearTimeout(entry.idleTimer);
    entry.idleTimer = undefined;
  }

  /**
   * Closes a server that has gone unused, leaving it able to come back.
   *
   * Deliberately not the crash path, though the index mutation is the same: no `error`, no
   * `failedAt`, so no backoff stands between this server and the next call that wants it. An
   * operator reading `state()` sees a server that is fine and simply not running.
   *
   * @param entry The server whose clock fired. Ignored if it has been replaced or is not `ready`.
   * @param timer The handle that fired, which is how a use that landed *after* it fired is seen
   *   here. `clearTimeout` on a fired timer does nothing, so a `touch` in the window between the
   *   fire and this queued work reaching the front cannot cancel it — it can only arm a new
   *   handle, which is what this compares against. Without it, a call arriving in that window has
   *   its client closed mid-flight and the model is handed a transport error from a server that
   *   was in use.
   */
  private reap(entry: Entry, timer: ReturnType<typeof setTimeout>) {
    void this.queue(async () => {
      const current = this.entries.get(entry.config.id);
      if (!current || current !== entry || current.idleTimer !== timer) return;
      if (current.status !== "ready") return;
      await this.park(current, "idle");
      this.log.info?.(`[mcp] ${slugOf(current.config)}: idle, closed`);
    });
  }

  /**
   * Names and descriptions only — the cheap half, for the on-demand catalogue.
   *
   * A server offering no tools is dropped rather than listed empty, or a prompt builder that
   * short-circuits on an empty catalogue spends its preamble introducing a list of nothing.
   * `state()` still reports the server: the operator wants that row.
   *
   * A cold server is listed off the tools it was last known to have, marked `stale` — the names a
   * model can ask for and a call can wake. Never connects.
   *
   * @param servers The run's scope, read the same way `tools` reads it.
   * @returns One entry per ready or cold server that has tools, in configuration order.
   */
  catalog(servers?: Iterable<string>): CatalogServer[] {
    return this.browsable(servers).map(({ entry, offered }) => this.listing(entry, offered));
  }

  /** Each server a catalogue lists, with the tools of it a model may be shown. */
  private browsable(servers?: Iterable<string>) {
    const allowed = scope(servers);
    const out: { entry: Entry; offered: PooledTool[] }[] = [];
    for (const entry of this.entries.values()) {
      // A cold server is listed off its last-known tools: `offers` reads the index, which holds
      // them, and a failed or disabled server's are not in it.
      if (entry.status !== "ready" && entry.status !== "idle") continue;
      if (!inScope(allowed, entry.config.id)) continue;
      // Answered from the list as it stands; a due re-list lands for the next one.
      this.refreshIfDue(entry);
      // Before the emptiness check, so a server whose every tool is hidden — or whose names all
      // belong to another server — drops out like one that offers none.
      const offered = entry.tools.filter(
        (tool) => !isHidden(entry.config, tool.name) && this.offers(entry, tool),
      );
      if (offered.length > 0) out.push({ entry, offered });
    }
    return out;
  }

  /** One server's catalogue entry, over the tools given. */
  private listing(entry: Entry, tools: readonly PooledTool[]): CatalogServer {
    const instructions = entry.handshake?.instructions;
    return {
      id: entry.config.id,
      label: labelOf(entry.config),
      // An empty string is a server that said nothing, and a heading over nothing is worse than
      // no heading.
      ...(instructions ? { instructions, instructionsTokens: estimateTokens(instructions) } : {}),
      tools: tools.map(({ qualified, description, title, annotations, tokens }) => ({
        name: qualified,
        description,
        ...defined({ title, annotations }),
        tokens,
      })),
      ...(entry.stale ? { stale: true } : {}),
    };
  }

  /**
   * The catalogue, cut down to the tools a query is about — a prompt-time shortlist.
   *
   * "Which of these 140 tools might this turn need" is a ranking every consumer would write the
   * same way, so it is written once: `rankTools`, word overlap over each tool's name, title and
   * description, and its server's slug and label. Everything `catalog()` says about scope, hiding
   * and cold servers holds, because this ranks the same tools. Never connects.
   *
   * @param query What the turn is about. One with no words in it matches nothing.
   * @param options `servers` is the run's scope; `limit` caps the tools returned, default 10.
   * @returns The servers holding a match, ordered by their best one, each with its matching tools
   *   best first. Empty when nothing shares a word with the query.
   */
  search(query: string, { servers, limit = 10 }: SearchOptions = {}): CatalogServer[] {
    const candidates = this.browsable(servers).flatMap(({ entry, offered }) => {
      const server = `${slugOf(entry.config)} ${labelOf(entry.config)}`;
      // By the server's own name for the tool: the qualified one carries the slug, and a slug
      // scored as a name puts every tool of a server called `files` level with `read_file`.
      return offered.map((tool) => ({
        name: tool.name,
        title: tool.title,
        description: tool.description,
        server,
        entry,
        tool,
      }));
    });
    // A Map keeps insertion order, so a server lands where its best tool ranked.
    const found = new Map<Entry, PooledTool[]>();
    for (const { entry, tool } of rankTools(query, candidates).slice(0, Math.max(0, limit))) {
      found.set(entry, [...(found.get(entry) ?? []), tool]);
    }
    return Array.from(found, ([entry, tools]) => this.listing(entry, tools));
  }

  /**
   * Everything the server said about one tool, by the name the model calls it.
   *
   * `tools()` stays OpenAI-shaped, so this is where a host reads what that shape has no room for:
   * `annotations` to auto-approve a read-only tool or ask before a destructive one, `outputSchema`
   * and the server's own `title`. **Annotations are the server's claims, not facts** — the spec
   * calls them untrusted, and a host should honour `destructiveHint` from a server it does not
   * trust no more than it would a tool description.
   *
   * Never connects, like `tools()`: a cold server answers from its last-known list, and a name on
   * one that has none answers `undefined`. Obeys the same
   * scope and the same hiding as `call()`, so it cannot confirm to a run that a tool it could not
   * call exists.
   *
   * @param qualifiedName `<slug>__<tool>`, resolved whole.
   * @param options `servers` is the run's scope; `hidden: true` answers for a hidden tool too.
   * @returns The tool, or `undefined` where `call()` would refuse it as unknown.
   */
  describe(
    qualifiedName: string,
    { servers, hidden = false }: DescribeOptions = {},
  ): ToolInfo | undefined {
    const allowed = scope(servers);
    const found = this.index.get(qualifiedName);
    if (!found) return undefined;
    if (!inScope(allowed, found.serverId)) return undefined;
    const entry = this.entries.get(found.serverId);
    const isHiddenTool = entry !== undefined && isHidden(entry.config, found.tool.name);
    if (isHiddenTool && !hidden) return undefined;
    const { name, qualified, description, parameters, title, annotations, outputSchema, meta } =
      found.tool;
    return {
      serverId: found.serverId,
      name,
      qualified,
      description,
      inputSchema: parameters,
      ...defined({ title, annotations, outputSchema, meta }),
      hidden: isHiddenTool,
    };
  }

  /**
   * What a host may assume of a call to one tool: whether it only reads, whether repeating it
   * does more than once, and whether it may destroy something.
   *
   * For agent-core's per-call `parallel` and `dedupeToolCalls` predicates, which otherwise each
   * host answers by re-deriving the trust rule. Read off the annotations only where the row sets
   * `trustAnnotations`, by the same reading the result cache makes, so the two cannot drift.
   *
   * Fails closed: an unknown name, one outside the scope, a hidden tool, a server that does not
   * annotate and one whose annotations are not trusted all answer the worst case —
   * `{ readsOnly: false, idempotent: false, destructive: true }`, which runs the call alone and
   * every time. Synchronous and off the index, so it is cheap per call; a cold server answers from
   * its last-known list, like `tools()`. Never connects.
   *
   * @param qualifiedName `<slug>__<tool>`, resolved whole.
   * @param options `servers` is the run's scope.
   */
  toolSafety(qualifiedName: string, { servers }: SafetyOptions = {}): ToolSafety {
    const allowed = scope(servers);
    const found = this.index.get(qualifiedName);
    const entry = found && this.entries.get(found.serverId);
    // A hidden tool is assumed the worst of, as `describe()` denies it: to a run it does not exist.
    if (
      !found ||
      !entry ||
      !inScope(allowed, found.serverId) ||
      isHidden(entry.config, found.tool.name)
    ) {
      return safetyOf(undefined, undefined);
    }
    return safetyOf(entry.config, found.tool.annotations);
  }

  /**
   * Whether a call to this tool only reads: `readOnlyHint` on a server whose row sets
   * `trustAnnotations`. False for anything else, including an unknown, hidden or out-of-scope
   * name, a server that does not annotate, and one whose annotations are not trusted.
   *
   * `toolSafety(name, options).readsOnly`, for the predicate a host hands straight on:
   * `const reads = (call) => pool.readsOnly(call.name, { servers })`.
   *
   * @param qualifiedName `<slug>__<tool>`, resolved whole.
   * @param options `servers` is the run's scope.
   */
  readsOnly(qualifiedName: string, options?: SafetyOptions): boolean {
    return this.toolSafety(qualifiedName, options).readsOnly;
  }

  /**
   * The connected MCP client for one server, by config id.
   *
   * Only the last mile of this pool is shaped for an agent loop; a consumer proxying the protocol
   * wants `listResources`, `getPrompt` and the rest that a string was never going to carry. This
   * hands back the client so the connection half can be used on its own. A server that is merely
   * down is retried first, as `call()` does.
   *
   * **This bypasses the scope check `call()` makes, by construction.** That guard is against a
   * model calling a name it remembers; a caller reaching for the client is not driving a model.
   * A disabled server is still refused — it is off, not merely unscoped.
   *
   * @param id The config id, not the slug.
   * @returns The connected client.
   * @throws {McpPoolError} `unknown-server`, `disabled`, `backoff` when a recent failure is still
   *   inside it, or `connect-failed` — the last carrying the child's stderr as `detail`.
   */
  async client(id: string): Promise<Client> {
    const entry = this.entries.get(id);
    if (!entry) {
      throw new McpPoolError("unknown-server", `no MCP server is configured with id "${id}"`, {
        serverId: id,
      });
    }
    const slug = slugOf(entry.config);
    if (!entry.config.enabled) {
      throw new McpPoolError("disabled", `the MCP server "${slug}" is disabled`, { serverId: id });
    }

    // Read before the dial, because afterwards the two are indistinguishable: a connect that
    // failed just now leaves exactly the state a backoff this call refused to break was already
    // in, and a caller in front of an HTTP API answers 502 to one and 503 to the other.
    const dialling = this.dialDue(entry);
    // The whole lazy path for a consumer that knows which server it wants: a cold entry is
    // dialled here, and a warm one has its idle clock restarted.
    const current = await this.ensure(entry);
    if (!current.client) {
      const message = `the MCP server "${slug}" is not connected${
        current.error ? `: ${current.error}` : ""
      }`;
      const backoff = !dialling && current.status === "error";
      throw new McpPoolError(backoff ? "backoff" : "connect-failed", message, {
        serverId: id,
        detail: current.error,
        retryAt: backoff ? (current.failedAt ?? 0) + this.crashBackoffMs : undefined,
      });
    }
    return current.client;
  }

  /**
   * Runs `run` against a server's client, on a new connection if the server has dropped the
   * session the current one was opened with.
   *
   * What a consumer holding `client()` would otherwise have to write itself: a remote server that
   * restarts or reaps a session keeps answering, so nothing closes and `client()` goes on handing
   * back a client whose every request is refused — see `sessionLost`. Here the first such refusal
   * redials the server and `run` is called once more with the new client. `call()` does the same.
   *
   * `run` may therefore be called twice, the second time only after a refusal that came before
   * the server dispatched anything. Requests sharing a client share one redial, and it waits for
   * the ones still in flight rather than closing the client under them.
   *
   * @param id The config id, not the slug.
   * @param run The request, or several. Use the client it is given rather than one kept from an
   *   earlier call.
   * @returns What `run` resolved with.
   * @throws {McpPoolError} Whatever `client()` throws, on the first connection or the second.
   *   Anything else `run` rejects with is passed through untouched.
   */
  use<T>(id: string, run: (client: Client) => Promise<T>): Promise<T> {
    return this.client(id).then((client) => this.attempt(id, client, () => this.client(id), run));
  }

  /**
   * Every prompt the servers in scope offer, each server's list read to its last page.
   *
   * Prompts are the user-controlled half of the protocol — a menu a person picks from, not a tool
   * a model calls — so this is for a host's picker. Only servers whose handshake declared
   * `prompts` are asked: the SDK sends the request to one that did not, and the "method not
   * found" that comes back would be an error per server per listing, indistinguishable from a
   * broken one. The handshake is the one kept through a reap, so a reaped server is still asked —
   * and, like `client()`, is dialled to answer. A server never connected has said nothing yet and
   * is left out.
   *
   * @param options `servers` is the scope: absent is every server, empty is none.
   * @returns One entry per server asked, in configuration order. A server that did not declare
   *   `prompts`, is disabled or is out of scope has no entry; one that failed to answer has an
   *   empty list and `error`, so one broken server does not empty a picker of the rest.
   */
  async prompts({ servers }: ListingOptions = {}): Promise<ServerPrompts[]> {
    return Promise.all(
      this.declaring("prompts", servers).map(async (entry) => {
        const serverId = entry.config.id;
        try {
          const prompts = await this.use(serverId, (client) =>
            listAllPrompts(client, this.requestOptions(serverId)),
          );
          return { serverId, prompts };
        } catch (error) {
          return { serverId, prompts: [], error: errorMessage(error) };
        }
      }),
    );
  }

  /**
   * Every resource and resource template the servers in scope offer, each list read to its last
   * page. Asked of the servers `prompts()` would ask, by `resources` instead.
   *
   * @param options `servers` is the scope.
   * @returns One entry per server asked, in configuration order, as `prompts()` returns them. A
   *   server that answers `resources/templates/list` as a method it does not have lists no
   *   templates rather than failing: templates have no capability of their own to declare.
   */
  async resources({ servers }: ListingOptions = {}): Promise<ServerResources[]> {
    return Promise.all(
      this.declaring("resources", servers).map(async (entry) => {
        const serverId = entry.config.id;
        try {
          const [resources, templates] = await this.use(serverId, (client) => {
            const options = this.requestOptions(serverId);
            return Promise.all([
              listAllResources(client, options),
              listAllResourceTemplates(client, options).catch((error: unknown) => {
                if (
                  error instanceof ProtocolError &&
                  error.code === ProtocolErrorCode.MethodNotFound
                ) {
                  return [];
                }
                throw error;
              }),
            ]);
          });
          return { serverId, resources, templates };
        } catch (error) {
          return { serverId, resources: [], templates: [], error: errorMessage(error) };
        }
      }),
    );
  }

  /**
   * One prompt expanded with its arguments, flattened to a single string by `promptText`.
   *
   * The string rather than the messages because every host that has asked for a prompt puts it in
   * one box — a task's prompt, a composer's draft. A host that wants the messages themselves has
   * `use()`.
   *
   * @param serverId The config id of the server that offers it.
   * @param name The prompt's name.
   * @param args Its arguments, as typed.
   * @param options `servers` refuses a server outside it; `signal` aborts.
   * @returns The expansion.
   * @throws {McpPoolError} `unsupported` for a server that did not declare `prompts`,
   *   `out-of-scope`, `aborted` where `signal` stopped the request, or whatever `client()` throws.
   *   The server's own refusal — a prompt it does not have, an argument missing — is passed
   *   through.
   */
  async expandPrompt(
    serverId: string,
    name: string,
    args?: Record<string, string>,
    options: ServerRequestOptions = {},
  ): Promise<string> {
    const result = await this.declared(serverId, "prompts", options, (client) =>
      client.getPrompt({ name, arguments: args }, this.requestOptions(serverId, options.signal)),
    );
    return promptText(result);
  }

  /**
   * One resource read back as text: text parts verbatim, binary named with its type and size,
   * the whole cut to `maxChars`.
   *
   * A string because the two readers are a model, which has a tool message to put it in, and a
   * preview, which has a text box. A host that wants the bytes has `use()`.
   *
   * @param serverId The config id of the server that offers it.
   * @param uri The resource's uri, or a template's once its variables are filled in.
   * @param options `maxChars` caps the text; `servers` and `signal` as for `expandPrompt`.
   * @returns The text, the mime type the parts agree on, and whether the cap cut it.
   * @throws {McpPoolError} As `expandPrompt` throws, for `resources`.
   */
  async readResource(
    serverId: string,
    uri: string,
    options: ReadResourceOptions = {},
  ): Promise<ResourceText> {
    const { contents } = await this.declared(serverId, "resources", options, (client) =>
      client.readResource({ uri }, this.requestOptions(serverId, options.signal)),
    );
    const { text, mimeType } = resourceContentsText(contents);
    const cut = truncateText(text, options.maxChars);
    return { uri, ...defined({ mimeType }), text: cut, truncated: cut !== text };
  }

  /**
   * What a server suggests for one argument of a prompt, or one variable of a resource template,
   * given what has been typed so far — the spec's `completion/complete`.
   *
   * Never an error for a server that cannot complete: one that did not declare `completions`
   * answers `[]`, without a round trip where the kept handshake already says so, so a UI can ask
   * on every keystroke without first finding out which servers are worth asking.
   *
   * @param serverId The config id of the server that offers the prompt or template.
   * @param ref `{ type: "ref/prompt", name }` or `{ type: "ref/resource", uri }`, the uri being
   *   the template's own.
   * @param argument The argument being filled in, and what is in it now.
   * @param context The arguments already filled in, which a server may narrow by — a repository's
   *   branches once its owner is known.
   * @param options `servers` and `signal` as for `expandPrompt`.
   * @returns The suggestions in the server's order; at most a hundred, by the spec.
   * @throws {McpPoolError} `out-of-scope`, `aborted` as for `expandPrompt`, or whatever
   *   `client()` throws. The server's own refusal is passed through.
   */
  async complete(
    serverId: string,
    ref: PromptReference | ResourceTemplateReference,
    argument: { name: string; value: string },
    context?: Record<string, string>,
    options: ServerRequestOptions = {},
  ): Promise<string[]> {
    this.inScopeOrRefuse(serverId, options.servers);
    const handshake = this.entries.get(serverId)?.handshake;
    if (handshake && !handshake.capabilities?.completions) return [];
    const request = this.use(serverId, async (client) => {
      // Read again off the connection: a server never connected had no handshake to go on, and a
      // redial may have answered differently from the one that was kept.
      if (!client.getServerCapabilities()?.completions) return [];
      const { completion } = await client.complete(
        { ref, argument, ...(context ? { context: { arguments: context } } : {}) },
        this.requestOptions(serverId, options.signal),
      );
      return completion.values;
    });
    return this.stoppable(serverId, options.signal, request);
  }

  /** The entries a listing asks: enabled, in scope, and declaring `capability` when last seen. */
  private declaring(capability: keyof ServerCapabilities, servers?: Iterable<string>): Entry[] {
    const allowed = scope(servers);
    return [...this.entries.values()].filter(
      (entry) =>
        entry.config.enabled &&
        inScope(allowed, entry.config.id) &&
        entry.handshake?.capabilities?.[capability],
    );
  }

  /**
   * Refuses a server outside a request's scope with the words for one that is not configured —
   * `call()`'s rule for a tool, and for the same reason.
   */
  private inScopeOrRefuse(serverId: string, servers: Iterable<string> | undefined) {
    if (inScope(scope(servers), serverId)) return;
    throw new McpPoolError("out-of-scope", `no MCP server is configured with id "${serverId}"`, {
      serverId,
    });
  }

  /**
   * One request to a server that must have declared `capability`, checked on the connection it
   * is about to be sent on rather than off the kept handshake — a server never connected has none
   * yet, and the request needs the dial anyway.
   */
  private declared<T>(
    serverId: string,
    capability: "prompts" | "resources",
    options: ServerRequestOptions,
    run: (client: Client) => Promise<T>,
  ): Promise<T> {
    this.inScopeOrRefuse(serverId, options.servers);
    const request = this.use(serverId, (client) => {
      if (!client.getServerCapabilities()?.[capability]) {
        const entry = this.entries.get(serverId);
        const slug = entry ? slugOf(entry.config) : serverId;
        throw new McpPoolError("unsupported", `the MCP server "${slug}" offers no ${capability}`, {
          serverId,
        });
      }
      return run(client);
    });
    return this.stoppable(serverId, options.signal, request);
  }

  /**
   * `request`, with a rejection that was `signal` aborting refused as `aborted` rather than passed
   * on as the SDK's timeout — see `abortedBy`.
   */
  private stoppable<T>(
    serverId: string,
    signal: AbortSignal | undefined,
    request: Promise<T>,
  ): Promise<T> {
    if (!signal) return request;
    return request.catch((error: unknown) => {
      if (!abortedBy(signal, error)) throw error;
      const entry = this.entries.get(serverId);
      const slug = entry ? slugOf(entry.config) : serverId;
      throw new McpPoolError("aborted", `the request to the MCP server "${slug}" was aborted`, {
        serverId,
        cause: signal.reason,
      });
    });
  }

  /**
   * The SDK options for a request to one server's prompts or resources: its call timeout, read as
   * `call()` reads it, and the caller's signal. Built only from what is set, since a
   * `timeout: undefined` is not the same to the SDK as none.
   */
  private requestOptions(serverId: string, signal?: AbortSignal) {
    const timeout = this.entries.get(serverId)?.config.callTimeoutMs ?? this.callTimeoutMs;
    return { ...(timeout != null ? { timeout } : {}), ...(signal ? { signal } : {}) };
  }

  /**
   * One request, sent again on a new connection where the first was refused for its session.
   *
   * @param id The server `client` belongs to.
   * @param client The client to try first.
   * @param fresh Reads the server's client again after a redial, by whichever door the caller
   *   came in through.
   * @param run The request.
   */
  private async attempt<T>(
    id: string,
    client: Client,
    fresh: () => Promise<Client>,
    run: (client: Client) => Promise<T>,
  ): Promise<T> {
    const again = async () => {
      await this.renew(id, client);
      const next = await fresh();
      return this.track(next, run(next));
    };
    // Already known to be dead and on its way out: a request sent on it now is refused at best,
    // and at worst is the one in flight when the redial closes it.
    if (this.renewals.has(client)) return again();
    const entry = this.entries.get(id);
    if (entry?.client === client) {
      // Old and with nothing in flight is the idle moment a recycle waits for, and this request
      // can be the first on the new connection instead of the last on the old one.
      if (this.overAge(entry, client)) {
        void this.renew(id, client, "recycle");
        return again();
      }
      const alive = this.alive(entry, client);
      // Awaited only when a ping went out, so a request on a connection that is not quiet costs
      // no extra turn of the event loop.
      if (alive !== true && !(await alive)) {
        if (entry.client === client) void this.renew(id, client, "unresponsive");
        return again();
      }
      if (this.renewals.has(client)) return again();
    }
    try {
      return await this.track(client, run(client));
    } catch (error) {
      if (!sessionLost(client.transport, error, client.getProtocolEra())) throw error;
      return again();
    }
  }

  /**
   * The one request the pool has in flight on `client`, or `undefined` for none or several: the
   * whole of what a server→client message can be attributed by, on either era.
   */
  private soleRequest(client: Client): Promise<unknown> | undefined {
    const running = this.inFlight.get(client);
    if (running?.size !== 1) return undefined;
    const [only] = running;
    return only;
  }

  /**
   * Holds `request` as in flight on `client` until it settles, and counts an answer as hearing
   * from the server. The last request out is the idle moment a recycle waits for.
   */
  private track<T>(client: Client, request: Promise<T>): Promise<T> {
    const running = this.inFlight.get(client) ?? new Set();
    this.inFlight.set(client, running);
    running.add(request);
    const done = (heard: boolean) => {
      running.delete(request);
      if (heard) this.heard.set(client, Date.now());
      if (running.size === 0) this.recycleIfOld(client);
    };
    request.then(
      () => done(true),
      (error: unknown) => done(answered(error)),
    );
    return request;
  }

  /**
   * Whether a connection has outlived `maxConnectionAgeMs` and nothing is in flight on it — the
   * moment it can be replaced without cutting anything off.
   */
  private overAge(entry: Entry, client: Client) {
    const max = entry.config.maxConnectionAgeMs ?? this.maxConnectionAgeMs;
    if (!max || entry.status !== "ready" || entry.startedAt === undefined) return false;
    if ((this.inFlight.get(client)?.size ?? 0) > 0) return false;
    return Date.now() - entry.startedAt >= max;
  }

  /** Recycles `client` in the background where it is its server's and past its age. */
  private recycleIfOld(client: Client) {
    const id = this.owners.get(client);
    const entry = id === undefined ? undefined : this.entries.get(id);
    if (!entry || id === undefined || entry.client !== client || this.renewals.has(client)) return;
    if (this.overAge(entry, client)) void this.renew(id, client, "recycle");
  }

  /**
   * Whether a connection still answers, asked with a `ping` only where it has gone quiet.
   *
   * Quiet is nothing heard for `pingAfterMs` — no answer, no notification — with nothing in
   * flight: a server busy with a long call is not silent, and pinging it then would test whether
   * it can answer two things at once. A burst of requests on one quiet connection shares one ping.
   *
   * @returns `true` at once where no ping is needed, so the caller can skip an await; otherwise
   *   whether the ping was answered. A failure is logged and emitted as `ping-failed`.
   */
  private alive(entry: Entry, client: Client): true | Promise<boolean> {
    const after = entry.config.pingAfterMs ?? this.pingAfterMs;
    if (!after) return true;
    if ((this.inFlight.get(client)?.size ?? 0) > 0) return true;
    if (Date.now() - (this.heard.get(client) ?? 0) < after) return true;
    const outstanding = this.pings.get(client);
    if (outstanding) return outstanding;
    const started = performance.now();
    // The 2026-07-28 revision has no `ping`; `server/discover` is the cheapest request it keeps.
    const options = { timeout: this.pingTimeoutMs };
    const probe =
      client.getProtocolEra() === "modern" ? client.discover(options) : client.ping(options);
    const ping = probe.then(
      () => true,
      (error: unknown) => {
        if (answered(error)) return true;
        const reason = errorMessage(error);
        // A connection already replaced is not worth reporting: whatever replaced it is the news.
        if (entry.client === client) {
          this.log.error?.(`[mcp] ${slugOf(entry.config)}: did not answer a ping: ${reason}`);
          this.emit({
            type: "ping-failed",
            serverId: entry.config.id,
            ms: elapsed(started),
            error: reason,
          });
        }
        return false;
      },
    );
    this.pings.set(client, ping);
    return ping.then((ok) => {
      this.pings.delete(client);
      if (ok) this.heard.set(client, Date.now());
      return ok;
    });
  }

  /**
   * Replaces a client whose server has dropped its session, once however many requests ask.
   *
   * Keyed by the client rather than the server: a burst of requests all hears the same refusal,
   * and each asking for its own redial would have the second close the connection the first had
   * just made. The entry is left as it is where it no longer holds this client — something else
   * replaced or stopped it first, and that is the newer decision.
   *
   * The same door serves a connection that stopped answering a ping, and one past
   * `maxConnectionAgeMs`: each is a client to replace once, after what is still in flight on it.
   *
   * @param id The server to redial.
   * @param stale The client that was refused.
   * @param why What is wrong with it, for the log and the `close` event's reason. Read only by the
   *   first caller for a client; a later one shares the redial already under way.
   * @returns Resolves once the redial has been tried. A failed one leaves the server at `error`,
   *   as any failed connect does.
   */
  private renew(id: string, stale: Client, why: RenewReason = "session"): Promise<void> {
    let renewed = this.renewals.get(stale);
    if (!renewed) {
      // Not every request on this client was refused: one sent before the session went may still
      // be streaming its answer, and closing the client now fails it for no reason of its own.
      renewed = Promise.allSettled([...(this.inFlight.get(stale) ?? [])]).then(() =>
        this.queue(async () => {
          const entry = this.entries.get(id);
          if (!entry || entry.client !== stale) return;
          const slug = slugOf(entry.config);
          this.log.info?.(
            why === "recycle"
              ? `[mcp] ${slug}: the connection is past maxConnectionAgeMs, recycling`
              : why === "unresponsive"
                ? `[mcp] ${slug}: the server did not answer a ping, redialling`
                : `[mcp] ${slug}: the server dropped its session, redialling`,
          );
          await this.close(entry, why === "recycle" ? "recycle" : "redial");
          await this.connect(entry.config, true);
          this.reindex();
        }),
      );
      this.renewals.set(stale, renewed);
    }
    return renewed;
  }

  /**
   * Runs one tool call and returns text for a tool message.
   *
   * `servers` is checked again here rather than trusted from the definitions the caller was
   * given: a model that has seen a tool name once will call it again from memory, and a run must
   * not reach a server it was not scoped to however it learned the name.
   *
   * @param qualifiedName `<slug>__<tool>`, resolved whole rather than split on `__`.
   * @param input The tool's arguments. Null or undefined is sent as `{}`.
   * @param options `CallOptions`, or the run's scope on its own as before. A tool outside the
   *   scope is refused as one that does not exist, and so is a hidden one unless `hidden` is set.
   * @returns With `raw`, the server's result as it came. With `links`, a `ToolAnswer`: the text
   *   below as `text`, and the result's `resource_link` blocks — see `resultLinks` — as `links`,
   *   from the cache as from the server. Otherwise the result as text, cut to
   *   `maxResultChars` where one is set — see `resultText` for what each kind of content block flattens
   *   to, including a server that answers with `structuredContent` and no blocks at all — or
   *   `"(no output)"` when the server returned nothing whatsoever. A tool that answers with
   *   `isError` throws instead. Where `resultCache` is on, a repeat of a call that is safe to
   *   repeat is answered without asking the server — see `McpPoolOptions.resultCache`.
   * @throws {McpPoolError} `unknown-tool` (a hidden tool included), or `out-of-scope` for a tool
   *   this run may not reach. All carry the same message, so the model cannot tell them apart.
   *   `invalid-arguments` where the arguments fail the tool's schema after coercion, with a
   *   message the model can correct from; `timeout` where the request ran out of time;
   *   `aborted` where `signal` stopped it, with the signal's reason as `cause`; and `tool-error`
   *   where the server answered `isError`.
   */
  call(
    qualifiedName: string,
    input: unknown,
    options: CallOptions & { raw: true },
  ): Promise<CallToolResult>;
  call(
    qualifiedName: string,
    input: unknown,
    options: CallOptions & { links: true; raw?: false },
  ): Promise<ToolAnswer>;
  call(
    qualifiedName: string,
    input: unknown,
    options?: Iterable<string> | (CallOptions & { raw?: false; links?: false }),
  ): Promise<string>;
  call(
    qualifiedName: string,
    input: unknown,
    options?: Iterable<string> | CallOptions,
  ): Promise<string | CallToolResult | ToolAnswer>;
  async call(
    qualifiedName: string,
    input: unknown,
    options?: Iterable<string> | CallOptions,
  ): Promise<string | CallToolResult | ToolAnswer> {
    return this.traced(qualifiedName, input, callOptions(options), {});
  }

  /**
   * `call()` with its options read and its trace in the caller's hands.
   *
   * @param trace Filled in as the call learns things. `call()` hands in one it never reads; a hook
   *   reads `chars` to tell a tool that said nothing from one that said something.
   */
  private async traced(
    qualifiedName: string,
    input: unknown,
    parsed: CallOptions,
    trace: CallTrace,
  ): Promise<string | CallToolResult | ToolAnswer> {
    // Nobody listening is the ordinary case, and it should cost a call nothing.
    if (this.eventListeners.size === 0) return this.invoke(qualifiedName, input, parsed, trace);
    const started = performance.now();
    const { hidden = false, raw = false } = parsed;
    const base = { type: "call" as const, qualified: qualifiedName, hidden, raw };
    try {
      const out = await this.invoke(qualifiedName, input, parsed, trace);
      // Only a raw answer can carry `isError`; every other shape threw it.
      const failed = raw && (out as CallToolResult).isError === true;
      this.emit({
        ...base,
        ...trace,
        ms: elapsed(started),
        ok: !failed,
        ...(failed ? { code: "tool-error" as const } : {}),
      });
      return out;
    } catch (error) {
      this.emit({
        ...base,
        ...trace,
        ms: elapsed(started),
        ok: false,
        ...(error instanceof McpPoolError ? { code: error.code } : {}),
        error: errorMessage(error),
      });
      throw error;
    }
  }

  /**
   * `call()`'s work, recording what the `call` event reports into `trace` as it learns it.
   *
   * @param options Already read by `callOptions`, so the two shapes `call()` accepts are told
   *   apart in one place.
   */
  private async invoke(
    qualifiedName: string,
    input: unknown,
    options: CallOptions,
    trace: CallTrace,
  ): Promise<string | CallToolResult | ToolAnswer> {
    const {
      servers,
      signal,
      timeoutMs: ownTimeoutMs,
      hidden = false,
      coerce: ownCoerce,
      maxResultChars: ownMaxResultChars,
      raw = false,
      links: withLinks = false,
      cache: useCache = true,
      onLog,
      onElicit,
      pauseTimeoutOnElicit = false,
      elicitTimeoutMs = this.elicitTimeoutMs,
    } = options;
    const session = checkedSession(options.session);
    const allowed = scope(servers);
    // Resolved by the whole qualified name rather than by splitting it: `qualify` shortens names
    // past 64 characters, and the split of a shortened name is a tool its server never had.
    const refusal = (code: "unknown-tool" | "out-of-scope", serverId?: string) =>
      new McpPoolError(code, `no connected MCP server offers a tool called "${qualifiedName}"`, {
        toolName: qualifiedName,
        serverId,
      });
    /** The tool as the index has it now, or the refusal a run that may not reach it is owed. */
    const resolve = () => {
      const held = this.index.get(qualifiedName);
      if (!held) return undefined;
      // A tool outside this run's scope is answered as one that does not exist, because to this
      // run it does not: "that server is not yours" would teach the model to ask again.
      if (!inScope(allowed, held.serverId)) throw refusal("out-of-scope", held.serverId);
      const owner = this.entries.get(held.serverId);
      // A hidden tool is one the model was never offered, so a call to it is answered the way a
      // call to a tool that does not exist is — the model is not to learn it is there.
      if (!hidden && owner && isHidden(owner.config, held.tool.name)) {
        throw refusal("unknown-tool", held.serverId);
      }
      return { ...held, entry: owner };
    };
    // One message for every refusal, so a run cannot learn that a server it was not scoped to
    // exists. The code separates them for a caller that wants the refusals in its own log.
    let found = resolve();
    // Waking a server can only help if connecting one would index something, so a pool that does
    // not index refuses here rather than spawning children that cannot answer either.
    if (!found?.client && this.indexTools) {
      // A crashed server took its tools out of the index, a lazy pool may never have put a cold
      // server's there, and a reaped one's are there with nothing connected to answer them.
      // Telling the model a tool does not exist teaches it to stop asking, so bring back whatever
      // is owed a connection and look once more. A last-known tool names its server, so that one
      // alone is dialled — and only after the refusals above, since spawning a child first
      // refuses nothing. A name nothing knows wakes whatever could own it, inside the scope.
      if (found?.entry) await this.ensure(found.entry);
      else await this.wake(qualifiedName, allowed);
      found = resolve();
    }
    // Still nothing connected: the name is nobody's, or the server that had it would not start.
    const client = found?.client;
    if (!found || !client) throw refusal("unknown-tool", found?.serverId);
    const { entry } = found;

    trace.serverId = found.serverId;
    trace.toolName = found.tool.name;
    if (entry) {
      this.touch(entry);
      this.refreshIfDue(entry);
    }

    // After the refusals above, so a call to a tool this run may not reach is answered as unknown
    // rather than as one whose arguments are wrong. The same precedence as the timeout below.
    let args = (input ?? {}) as Record<string, unknown>;
    if (ownCoerce ?? entry?.config.coerceArguments ?? this.coerceArguments) {
      const coerced = coerceArguments(input, found.tool.parameters);
      if (coerced.problems.length > 0) {
        throw new McpPoolError(
          "invalid-arguments",
          `invalid arguments for "${qualifiedName}": ${coerced.problems.join("; ")}`,
          { toolName: qualifiedName, serverId: found.serverId },
        );
      }
      args = coerced.args;
    }

    const cap = ownMaxResultChars ?? entry?.config.maxResultChars ?? this.maxResultChars;
    /** What a successful call answers with, from the server or from memory. */
    const answer = ({ text, links }: Required<ToolAnswer>): string | ToolAnswer => {
      trace.chars = text.length;
      const shown = text || NO_OUTPUT;
      const out = truncateText(shown, cap);
      trace.truncated = out.length < shown.length;
      return withLinks ? { text: out, links } : out;
    };

    // Only a tool that says repeating it is safe, on a row that says to believe it: annotations
    // are the server's claims, and a cache acting on a false one swallows a real side effect.
    const safety = safetyOf(entry?.config, found.tool.annotations);
    const results = this.results;
    // Not a `raw` call: what is kept is the text and the links, and the blocks are what that
    // caller wants.
    // A server told the session may answer each session differently, so the session is part of the key.
    const told = sessionParams(found.client?.getServerCapabilities()?.extensions, session)._meta;
    const sessionKey = told === undefined ? "" : `\n${session}`;
    const key =
      results && !raw && safety.idempotent
        ? `${found.serverId}\n${found.tool.name}\n${canonicalJson(args)}${sessionKey}`
        : undefined;
    // After the refusals and the coercion, so a hit is never an answer to a run that may not
    // reach the tool, and two spellings of the same arguments are one entry.
    if (results && key !== undefined && useCache) {
      const held = results.get(key);
      if (held !== undefined) {
        trace.cached = true;
        return answer(held);
      }
    }
    // Anything else that reaches the server may have changed what its reads would say. Cleared
    // before and after: a read that lands while a write is in flight has cached one or the other.
    const writes = results !== undefined && !safety.readsOnly;
    if (writes) results.clear(found.serverId);

    // This call's own first — a hook's 3s on the path of a turn — then the row, then the pool's
    // default, then the SDK's own 60s behind that: the same order `connectTimeoutMs` is read in,
    // and read here rather than held on the entry for the same reason: an edited number applies to
    // the next call without bouncing the child. One request, so a plain timeout rather than a
    // `requestBudget`; budgets are for sequences.
    const timeoutMs = ownTimeoutMs ?? entry?.config.callTimeoutMs ?? this.callTimeoutMs;
    // One for the call rather than one per attempt, so a redial carries the count and the cap
    // across the second request instead of granting the server a fresh allowance.
    const sink: LogSink | undefined = onLog ? { onLog, heard: 0, dropped: 0, worst: 0 } : undefined;
    // A clock the SDK's own timer cannot be: one that stops while a question waits. Started with
    // the first request rather than here, so the connect before it is not spent from it, and
    // shared by a redial's, so a second attempt is not a fresh allowance.
    let deadline: PausableDeadline | undefined;
    const startDeadline = () =>
      pausableDeadline(
        timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
        () => new Error(`"${qualifiedName}" ran out of time`),
      );
    const result = await this.attempt(
      found.serverId,
      client,
      // Read back from the index rather than through `client()`: the redial indexed the server
      // again, and a tool it no longer offers is one this call can no longer make.
      async () => {
        const redialled = this.index.get(qualifiedName)?.client;
        if (redialled) return redialled;
        throw refusal("unknown-tool", found.serverId);
      },
      (client) => {
        // On a 2026-07-28 connection a question is asked between two requests rather than during
        // one, so the SDK's per-request timer is not running while a person reads it, and only a
        // clock of the pool's own bounds the call. It pauses only where the call asked for that.
        if (pauseTimeoutOnElicit || client.getProtocolEra() === "modern") {
          deadline ??= startDeadline();
        }
        const signals = [signal, deadline?.signal].filter((one) => one !== undefined);
        const requestSignal = signals.length > 1 ? AbortSignal.any(signals) : signals[0];
        // The pausable clock is the call's limit, so the SDK's own, which cannot stop for a
        // question, is pushed past it.
        const requestTimeout = deadline ? LONGEST_TIMER_MS : timeoutMs;
        const request = client.callTool(
          {
            name: found.tool.name,
            arguments: args,
            // Read per attempt: a redial may reach a server that now declares the extension, or no longer does.
            ...sessionParams(client.getServerCapabilities()?.extensions, session),
          },
          // Each field only when there is something to say: a `timeout: undefined` handed to the SDK is
          // not the same as none, depending on how it reads the field. Deliberately without
          // `resetTimeoutOnProgress`: a long call that reports progress is still cut off at this
          // number. The alternative is a bound a server can hold open indefinitely by talking, which
          // is not a bound. A consumer that wants the other reading has `client()`.
          //
          // The definition goes with it: the pool lists page by page rather than through the
          // SDK's cached walk, so the client validates `structuredContent` against, and mirrors
          // request headers from, the schemas the pool indexed.
          {
            toolDefinition: {
              name: found.tool.name,
              inputSchema: found.tool.parameters as Tool["inputSchema"],
              ...(found.tool.outputSchema
                ? { outputSchema: found.tool.outputSchema as Tool["outputSchema"] }
                : {}),
            },
            ...(requestSignal ? { signal: requestSignal } : {}),
            ...(requestTimeout != null ? { timeout: requestTimeout } : {}),
          },
        );
        // Keyed by the very promise `track` holds as in flight, so `relayLog` can go from "the one
        // request running here" to the call that made it.
        if (sink) this.logSinks.set(request, sink);
        // Per attempt, so a redial's request answers its own elicitations, and a wait on the first
        // ends with the first.
        if (onElicit || pauseTimeoutOnElicit) {
          const settled = new AbortController();
          const end = () => settled.abort();
          request.then(end, end);
          this.elicitSinks.set(request, {
            ...defined({
              onElicit,
              deadline: pauseTimeoutOnElicit ? deadline : undefined,
              timeoutMs: elicitTimeoutMs,
            }),
            settled: settled.signal,
            asked: new Map(),
          });
        }
        return request;
      },
    )
      .catch((error: unknown) => {
        // Before the timeout, since an abort arrives wearing the timeout's code: a run a person
        // stopped must not report its tool as slow, and a caller sorting failures must be able to
        // tell the two apart.
        if (abortedBy(signal, error)) {
          throw new McpPoolError("aborted", `"${qualifiedName}" was aborted`, {
            toolName: qualifiedName,
            serverId: found.serverId,
            cause: signal.reason,
          });
        }
        // The SDK's own timeout, or the pausable clock standing in for it, coded: a caller
        // deciding whether to retry should not have to recognise "MCP error -32001" to find out
        // the tool was merely slow.
        const timedOut = (deadline && abortedBy(deadline.signal, error)) || timedOutInSdk(error);
        if (timedOut) {
          throw new McpPoolError(
            "timeout",
            `"${qualifiedName}" timed out after ${timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS}ms`,
            {
              toolName: qualifiedName,
              serverId: found.serverId,
              timeoutMs: timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
              cause: error,
            },
          );
        }
        throw error;
      })
      .finally(() => {
        deadline?.stop();
        if (writes) results.clear(found.serverId);
        if (sink) this.summarise(sink);
      });

    // The compatibility arm of the SDK's union is a pre-2024 server answering `toolResult`; it has
    // no blocks either way, and `resultText` already reads it as empty.
    if (raw) return result as CallToolResult;

    const text = resultText(result);
    trace.chars = text.length;
    // The server ran the tool and the tool failed — not one of the pool's refusals, which is why
    // this was a plain `Error`. It carries a code anyway because a caller sorting failures cares
    // most about this line: nothing about retrying a rejected argument resembles retrying a
    // backoff. The message is what it always was.
    if (result.isError) {
      throw new McpPoolError("tool-error", truncateText(text || "tool call failed", cap), {
        toolName: qualifiedName,
        serverId: found.serverId,
      });
    }
    // Whole, before the cap: the next caller may have another one. Never a failure — the throw
    // above is every `isError`, and a refusal never got this far. The links are read whether this
    // call wants them or not, so a hit answers a later `links` call the way the server would have.
    const held = { text, links: resultLinks(result) };
    if (key !== undefined) results?.set(found.serverId, key, held);
    return answer(held);
  }

  /**
   * Runs every hook bound to `event`, and hands back what each one did.
   *
   * Hooks come from the rows: each enabled server inside the scope contributes its enabled hooks
   * for this event, in configuration order. They run at once rather than in turn — they are
   * independent by construction, and on `beforeExchange` the user is waiting on the slowest of them.
   *
   * **Never rejects.** A hook is an addition to a session, never a condition of it: a memory
   * server that is down must cost a turn its recall, not the turn. A failed call, a timeout, an
   * abort and a placeholder with no value each come back as an outcome with `ok: false` and are
   * told to `onNotice`. A string as the scope is logged as an error, and no hook runs.
   *
   * Hooks may call tools the row hides from the model — that is most of what hiding is for.
   *
   * A `beforeCompact` hook whose row says `veto` can ask that the compaction not happen, and its
   * outcome carries `veto: true`; see `readVeto`. Whether that is acted on is the host's — in
   * agent-core, `consult` and `compactTranscript`'s `honourVeto`.
   *
   * @param event Which point in the session this is.
   * @param context What the event carries, for the hooks' templates. `now` is filled in if absent.
   * @param options Scope, signal and the failure listener — see `RunHooksOptions`.
   * @returns One outcome per hook that was considered, in configuration order. Pair it with
   *   `contextBlocks` to get what the injecting ones returned into a request.
   */
  runHooks(
    event: HookEvent,
    context: HookContext,
    options: RunHooksOptions = {},
  ): Promise<HookOutcome[]> {
    return runHooks(
      {
        rows: Array.from(this.entries.values(), (entry) => entry.config),
        log: this.log,
        call: async (qualifiedName, args, how) => {
          const trace: CallTrace = {};
          // Not `raw`, so what comes back is the text.
          const text = (await this.traced(qualifiedName, args, how, trace)) as string;
          // Asked of the trace rather than of the text: a tool is free to answer with the words
          // `call()` puts where there were none.
          return { text, empty: trace.chars === 0 };
        },
      },
      event,
      context,
      options,
    );
  }

  /**
   * `runHooks` with the run's scope and listener bound, as agent-core's `HookRunner` — what
   * `gather`, `notify`, `consult` and `runAgentLoop`'s hooks are handed.
   *
   * Every host wrote this adapter, and it is where scope got forgotten: a runner built without
   * `servers` fires every server's hooks for a run scoped to a few, and nothing downstream can
   * tell. Binding it once at creation leaves each call only the signal, which is the turn's.
   *
   * The scope is copied as it stands now. An `Iterable` may be a generator, spent by the first
   * event, or a set the host goes on editing; either would move the scope partway through a run.
   * The rows are not copied — each event runs the pool's current ones, as `runHooks` does.
   *
   * @param options The run's scope — absent is every server, empty is none — and `onNotice`.
   * @returns A runner that, like `runHooks`, never rejects.
   * @throws A `TypeError` for a string as the scope: this is wiring, not a turn.
   */
  hookRunner({ servers, onNotice }: HookRunnerOptions = {}): HookRunner {
    const scoped = scope(servers);
    return (event, context, { signal } = {}) =>
      this.runHooks(event, context, { servers: scoped, signal, onNotice });
  }

  /**
   * Tests a config that may not be saved yet, introducing itself the way this pool does.
   *
   * The free `probe` takes the client name and environment policy as arguments, so every "Test
   * connection" button wrote the same wrapper to bind them — and one that bound them differently
   * showed up only in a remote server's logs. `probe` stays exported for a caller with no pool.
   *
   * The patience is bound the same way: the row's own `connectTimeoutMs` if it has one, then
   * `probeTimeoutMs`, then the pool's `connectTimeoutMs`. A pool told to give up on a wedged
   * server in five seconds should not sit on the SDK's sixty for the same server behind a button,
   * and a row that says it needs two minutes to start should not be failed at five. So is the
   * version, for the same reason the name is: the two halves of `clientInfo` travel together.
   *
   * @param config The server to test. Nothing is stored and no entry is touched, so this is safe
   *   against a row that does not exist yet.
   */
  probe(config: McpConnection): Promise<McpProbe> {
    return probeConfig(
      config,
      { name: this.clientName, version: this.clientVersion },
      {
        childEnv: this.childEnv,
        fetch: this.fetch,
        createTransport: this.createTransport,
        protocol: this.protocol,
        // The row outranks both pool-wide numbers, `probeTimeoutMs` included: a server whose own
        // row says it needs two minutes to start needs them behind the button too, and a probe
        // that gives it five seconds reports a failure for a server that works.
        timeoutMs: config.connectTimeoutMs ?? this.probeTimeoutMs ?? this.connectTimeoutMs,
      },
    );
  }

  /**
   * Every configured server, in the order it was configured, with the row it came from.
   *
   * The row is handed back rather than projected away: a consumer drawing an edit form beside a
   * connection status would otherwise keep its own copy, and that copy is the one that goes stale.
   * Its credentials are not: `env` and `headers` are left out unless `secrets` asks for them,
   * because the shortest way to draw that line is to send this straight to a browser.
   *
   * @param options `secrets: true` puts each row's `env` and `headers` back — see `StateOptions`.
   * @returns One row per configured server, in configuration order — not in the order they
   *   happened to connect. Each `config` is a copy, so editing one cannot reach the pool.
   */
  state({ secrets = false }: StateOptions = {}): McpServerState[] {
    return [...this.entries.values()].map((entry) => ({
      id: entry.config.id,
      slug: slugOf(entry.config),
      label: labelOf(entry.config),
      config: reportedConfig(entry.config, secrets),
      status: entry.status,
      error: entry.error ?? "",
      tools: entry.tools.map(({ name, qualified, description, title, annotations, tokens }) => ({
        name,
        qualified,
        description,
        ...defined({ title, annotations }),
        hidden: isHidden(entry.config, name),
        tokens,
      })),
      ...(entry.stale ? { stale: true } : {}),
      toolsFingerprint: entry.fingerprint,
      pid: entry.pid,
      startedAt:
        entry.startedAt === undefined ? undefined : new Date(entry.startedAt).toISOString(),
      // Held on the entry rather than read off the client, which a reap clears: a prompt built off
      // `state()` would lose a server's section every time it went idle, and a capability filter
      // would skip it. Not gated on `indexTools`: these cost no round trip, and the consumer that
      // turned indexing off is the one proxying the protocol.
      instructions: entry.handshake?.instructions,
      capabilities: entry.handshake?.capabilities,
      era: entry.handshake?.era,
    }));
  }

  /**
   * Closes every server and forgets them, after whatever is already queued.
   *
   * @returns Resolves once every child is closed. The pool stays usable: a later `sync()` builds
   *   it again from nothing.
   */
  async shutdown() {
    clearTimeout(this.pending);
    this.owed = false;
    // Queued like a sync, so a reconnect already under way finishes before its children are
    // closed — otherwise shutdown closes entries the sync is in the middle of replacing.
    await this.queue(async () => {
      const entries = [...this.entries.values()];
      this.entries.clear();
      this.index.clear();
      await Promise.all(entries.map((entry) => this.close(entry, "shutdown")));
    });
  }
}
