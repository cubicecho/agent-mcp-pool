/**
 * Test helpers: an MCP server that runs in-process, and a pool wired to reach it without a child.
 *
 * Every consumer's suite used to declare its own `makePool()` and its own stdio fixture, and every
 * test of the pool itself spawned a process it was not about. Imported from
 * `@cubicecho/agent-mcp-pool/testing`; nothing here is loaded by the main entry.
 */

import { fileURLToPath } from "node:url";
import {
  createMcpServer,
  inputRequired,
  type McpServer,
  type McpServerFactory,
} from "@cubicecho/mcp-host";
import { serveStdio } from "@cubicecho/mcp-host/stdio";
import {
  type CallToolResult,
  type ElicitResult,
  InMemoryTransport,
  type InputRequiredResult,
  type Tool,
  type Transport,
} from "@modelcontextprotocol/client";
import type { McpPoolOptions } from "../options.ts";
import { McpPool } from "../pool.ts";
import type { TransportFactory } from "../transport.ts";
import type { HttpServerConfig } from "../types.ts";

/**
 * The echo server's tools: `ping`, `echo`, `add`, and a `read` that carries annotations, a title
 * and an output schema, so a test can see metadata go through.
 */
export const ECHO_TOOLS: Tool[] = [
  { name: "ping", description: "replies pong", inputSchema: { type: "object", properties: {} } },
  {
    name: "echo",
    description: "echoes the text back",
    inputSchema: { type: "object", properties: { text: { type: ["string", "null"] } } },
  },
  {
    name: "add",
    description: "adds two numbers",
    inputSchema: {
      type: "object",
      properties: { a: { type: "number" }, b: { type: "number" } },
      required: ["a", "b"],
    },
  },
  {
    name: "read",
    title: "Read a note",
    description: "reads a note by path",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string" }, limit: { type: "integer" } },
      required: ["path"],
    },
    outputSchema: { type: "object", properties: { text: { type: "string" } } },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  },
];

/** What `echoServer` takes. */
export interface EchoServerOptions {
  /** The tools to list instead of `ECHO_TOOLS`. Every one answers the same way. */
  tools?: Tool[];
  /** Sent in the handshake, as a server's own guidance for a model. */
  instructions?: string;
  /**
   * Serve only the 2025 `initialize` handshake, as a server on an SDK from before 2026 does: a 2026-07-28
   * probe goes unanswered, and the client falls back. Absent, the server speaks both eras and a
   * client settles on 2026-07-28.
   */
  legacyOnly?: boolean;
  /**
   * Runs on every server instance after the echo handlers are set, so a test can replace one:
   * `(server) => server.server.setRequestHandler("tools/list", ...)`.
   */
  handlers?: (server: McpServer) => void;
}

/** An echo server: connectable once per connection, with its live instance in reach. */
export interface EchoServer extends ConnectableServer {
  /**
   * The instance serving the most recent connection, once one has connected: for a test that
   * changes a handler mid-run, or announces a change with `sendToolListChanged()`.
   */
  readonly live: McpServer | undefined;
}

/** The elicitation the `elicit` argument asks for, by the key its answer comes back under. */
const ELICIT_KEY = "name";

/**
 * Answers one echo call.
 *
 * @param name The tool called.
 * @param args Its arguments.
 * @param inputResponses Answers to an earlier round's input requests, on a call sent again.
 * @param toolCount How many tools the server lists, for `structured`.
 * @returns The result, or a request for the input `elicit` asks for.
 */
async function answerEcho(
  name: string,
  args: Record<string, unknown>,
  inputResponses: Record<string, unknown> | undefined,
  toolCount: number,
): Promise<CallToolResult | InputRequiredResult> {
  if (args.sleepMs) await new Promise((done) => setTimeout(done, Number(args.sleepMs)));
  if (args.fail) {
    const text = typeof args.fail === "string" ? args.fail : "the tool failed on purpose";
    return { content: [{ type: "text", text }], isError: true };
  }
  if (args.elicit) {
    // Asked as an input request, which the SDK turns into a server→client request for a 2025
    // client and leaves in the result for a 2026-07-28 one; either way the call comes back here
    // with the answer.
    const answer = inputResponses?.[ELICIT_KEY] as ElicitResult | undefined;
    if (answer?.action === undefined) {
      return inputRequired({
        inputRequests: {
          [ELICIT_KEY]: inputRequired.elicit({
            message: String(args.elicit),
            requestedSchema: {
              type: "object",
              properties: { name: { type: "string" } },
              required: ["name"],
            },
          }),
        },
      });
    }
    const reply = { action: answer.action, ...(answer.content ? { content: answer.content } : {}) };
    return { content: [{ type: "text", text: `elicit(${JSON.stringify(reply)})` }] };
  }
  if (args.empty) return { content: [] };
  if (args.image) return { content: [{ type: "image", data: "aGk=", mimeType: "image/png" }] };
  if (args.repeat) return { content: [{ type: "text", text: "x".repeat(Number(args.repeat)) }] };
  if (args.structured) {
    const structuredContent = { greeting: "hello", tools: toolCount };
    return {
      content: [{ type: "text", text: JSON.stringify(structuredContent, null, 2) }],
      structuredContent,
    };
  }
  return { content: [{ type: "text", text: `${name}(${JSON.stringify(args)})` }] };
}

/**
 * An MCP server whose tools answer with what they were asked, for a pool to connect to.
 *
 * A tool call answers `name({...arguments})` as text, unless an argument asks for something else:
 * `sleepMs` waits first, `fail` answers `isError` (a string is the message), `empty` answers no
 * content, `image` an image block, `repeat` that many characters of text, `structured` a
 * `structuredContent` with its JSON mirrored in a text block, and `elicit` asks the client for a
 * `name` with that message and answers `elicit(<the client's reply>)`.
 *
 * Built on `@cubicecho/mcp-host`, and listed and called by hand rather than through
 * `registerTool`, so any tool list is served as given, unvalidated.
 *
 * @param options Which tools to list, the instructions to send, and which eras to speak.
 * @returns An unconnected server. One per connection.
 */
export function echoServer({ legacyOnly = false, ...options }: EchoServerOptions = {}): EchoServer {
  let live: McpServer | undefined;
  const factory = echoServerFactory({
    ...options,
    handlers: (server) => {
      options.handlers?.(server);
      live = server;
    },
  });
  return {
    get live() {
      return live;
    },
    async connect(transport) {
      if (legacyOnly) {
        await (await factory({ era: "legacy" })).connect(transport);
        return;
      }
      serveStdio(factory, { transport });
    },
  };
}

/**
 * The echo server as an `@cubicecho/mcp-host` factory, for a test that serves it some other way:
 * over HTTP with `createMcpHttpHandler(echoServerFactory())`, say, which answers both eras.
 *
 * @param options As `echoServer`'s, less `legacyOnly`: which eras are served is the host's choice.
 * @returns A factory that builds one echo server per call.
 */
export function echoServerFactory({
  tools = ECHO_TOOLS,
  instructions,
  handlers,
}: Omit<EchoServerOptions, "legacyOnly"> = {}): McpServerFactory {
  return createMcpServer({
    name: "echo",
    version: "0.0.1",
    instructions,
    capabilities: { tools: { listChanged: true } },
    register(server) {
      server.server.setRequestHandler("tools/list", () => ({ tools }));
      server.server.setRequestHandler("tools/call", (request, ctx) =>
        answerEcho(
          request.params.name,
          request.params.arguments ?? {},
          ctx.mcpReq.inputResponses,
          tools.length,
        ),
      );
      handlers?.(server);
    },
  });
}

/** Anything that connects to a transport the way an SDK `Server` or `McpServer` does. */
export interface ConnectableServer {
  connect(transport: Transport): Promise<void>;
}

/**
 * A transport factory that reaches in-process servers by name, for `McpPoolOptions.createTransport`.
 *
 * The name is the host of a `memory://<name>` url, not the row id: `probe` dials a connection that
 * has no id, and a url is what both paths share. `memoryRow` writes that url.
 *
 * @param servers One builder per server name. Called on every connect, since a reconnect needs a fresh
 *   server: an SDK server connects once.
 * @returns A factory that links a new in-memory pair per connect. A row with no builder throws,
 *   which the pool reports as a connect that failed.
 */
export function memoryTransport(
  servers: Record<string, () => ConnectableServer>,
): TransportFactory {
  return (config) => {
    const url = config.transport === "http" ? config.url : "";
    const name = url.startsWith("memory://") ? url.slice("memory://".length) : "";
    const build = Object.hasOwn(servers, name) ? servers[name] : undefined;
    if (!build) throw new Error(`no in-memory server for "${url || config.transport}"`);
    const [client, server] = InMemoryTransport.createLinkedPair();
    // Not awaited: the server attaches its handler before its first await, and anything the client
    // sends before then is queued by the transport.
    build()
      .connect(server)
      .catch(() => {});
    return client;
  };
}

/**
 * A row for an in-memory server. The http arm, because a row needs a transport and a url is the
 * one field that need not point at anything real once `createTransport` is replaced.
 *
 * @param id The row's id, slug and label, and the name `memoryTransport` looks it up by.
 * @param over Fields to set on top.
 */
export function memoryRow(id: string, over: Partial<HttpServerConfig> = {}): HttpServerConfig {
  return {
    id,
    slug: id,
    label: id,
    enabled: true,
    transport: "http",
    url: `memory://${id}`,
    ...over,
  };
}

/**
 * A pool for a test: silent, named, and reaching in-process servers where `servers` is given.
 *
 * @param options `servers` maps server names to builders (see `memoryTransport`); the rest is
 *   passed to `McpPool` over the test defaults.
 * @returns A pool that has not synced. `await pool.sync([memoryRow("echo")])` to connect it.
 */
export function makePool({
  servers,
  ...options
}: McpPoolOptions & { servers?: Record<string, () => ConnectableServer> } = {}): McpPool {
  return new McpPool({
    clientName: "mcp-pool-test",
    log: {},
    ...(servers ? { createTransport: memoryTransport(servers) } : {}),
    ...options,
  });
}

/**
 * The path of a stdio script that serves `echoServer()`, for a test that wants a real child.
 *
 * `{ transport: "stdio", command: process.execPath, args: [echoServerPath] }` is a row for it.
 */
export const echoServerPath = fileURLToPath(
  new URL(`./echo-stdio.${import.meta.url.endsWith(".ts") ? "ts" : "js"}`, import.meta.url),
);
