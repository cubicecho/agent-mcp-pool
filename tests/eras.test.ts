import http from "node:http";
import type { AddressInfo } from "node:net";
import { createMcpHttpHandler, type McpHostHandler } from "@cubicecho/mcp-host";
import type { Tool } from "@modelcontextprotocol/client";
import { NodeStreamableHTTPServerTransport } from "@modelcontextprotocol/node";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { McpPoolOptions } from "../src/options.ts";
import { McpPool } from "../src/pool.ts";
import { ECHO_TOOLS, echoServerFactory } from "../src/testing/index.ts";
import type { HttpServerConfig, PoolEvent } from "../src/types.ts";

/**
 * The pool against real HTTP servers of each era: one that speaks both, as `@cubicecho/mcp-host`
 * serves them, and one that speaks only the 2025 handshake, as a server on SDK 1.x does.
 */
const closers: (() => Promise<void>)[] = [];

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

/** Listens on a free port with `handle`, and returns the row for it. */
async function listen(
  handle: (request: http.IncomingMessage, response: http.ServerResponse) => unknown,
): Promise<HttpServerConfig> {
  const server = http.createServer((request, response) => void handle(request, response));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const { port } = server.address() as AddressInfo;
  return {
    id: "echo",
    slug: "echo",
    label: "echo",
    enabled: true,
    transport: "http",
    url: `http://127.0.0.1:${port}/mcp`,
  };
}

/** The echo server behind `@cubicecho/mcp-host`'s door, which answers both eras. */
async function bothEras(tools: Tool[] = [...ECHO_TOOLS]) {
  const handler: McpHostHandler = createMcpHttpHandler(echoServerFactory({ tools }), {
    legacy: "stateless",
  });
  closers.push(() => handler.close());
  return { row: await listen(handler), handler, tools };
}

/**
 * The echo server behind the SDK's 2025 transport alone, stateful as most deployed ones are: it
 * answers `initialize` and nothing before it, so a probe is refused and the client falls back.
 */
async function legacyOnly() {
  const factory = echoServerFactory();
  const sessions = new Map<string, NodeStreamableHTTPServerTransport>();
  const row = await listen(async (request, response) => {
    const id = request.headers["mcp-session-id"];
    const known = typeof id === "string" ? sessions.get(id) : undefined;
    if (known) return known.handleRequest(request, response);
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
    if (body?.method !== "initialize") {
      response.writeHead(400, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: body?.id ?? null,
          error: { code: -32000, message: "Bad Request: no valid session ID provided" },
        }),
      );
      return;
    }
    const transport: NodeStreamableHTTPServerTransport = new NodeStreamableHTTPServerTransport({
      sessionIdGenerator: () => crypto.randomUUID(),
      onsessioninitialized: (created: string) => {
        sessions.set(created, transport);
      },
    });
    await (await factory({ era: "legacy" })).connect(transport);
    await transport.handleRequest(request, response, body);
  });
  closers.push(async () => {
    await Promise.all([...sessions.values()].map((transport) => transport.close()));
  });
  return { row };
}

/** A pool that answers every question `Ada`, kept for closing. */
function pool(options: McpPoolOptions = {}) {
  const onElicit = vi.fn(async () => ({ action: "accept" as const, content: { name: "Ada" } }));
  const made = new McpPool({ clientName: "eras-test", log: {}, onElicit, ...options });
  closers.unshift(() => made.shutdown());
  return { pool: made, onElicit };
}

const ADA = 'elicit({"action":"accept","content":{"name":"Ada"}})';

describe("a server that speaks both eras", () => {
  test("is spoken to on 2026-07-28, and a question inside a call round-trips", async () => {
    const { row } = await bothEras();
    const { pool: mcp, onElicit } = pool();
    await mcp.sync([row]);

    expect(mcp.state()[0]).toMatchObject({ status: "ready", era: "modern" });
    expect(await mcp.call("echo__echo", { elicit: "Who is asking?" })).toBe(ADA);
    expect(onElicit).toHaveBeenCalledWith(
      "echo",
      expect.objectContaining({ message: "Who is asking?" }),
      { signal: expect.any(AbortSignal) },
    );
    // Liveness on 2026-07-28 is `server/discover`, since `ping` is gone.
    expect(await mcp.call("echo__ping", {})).toBe("ping({})");
  });

  test("hears a tool list change on the stream it opened with subscriptions/listen", async () => {
    const { row, handler, tools } = await bothEras();
    const { pool: mcp } = pool();
    const events: PoolEvent[] = [];
    mcp.onEvent((event) => events.push(event));
    await mcp.sync([row]);

    tools.push({ name: "extra", inputSchema: { type: "object", properties: {} } });
    // The stream opens after the connect, unawaited; publish until it has been heard.
    await vi.waitFor(
      () => {
        handler.notify.toolsChanged();
        expect(events.some((event) => event.type === "tools-changed")).toBe(true);
      },
      { timeout: 3000, interval: 50 },
    );
    expect(mcp.describe("echo__extra")).toBeDefined();
  });

  test("is spoken to on 2025 when the pool is told to, where a question cannot reach it", async () => {
    const { row } = await bothEras();
    const { pool: mcp, onElicit } = pool({ protocol: "legacy" });
    await mcp.sync([row]);

    expect(mcp.state()[0]).toMatchObject({ status: "ready", era: "legacy" });
    expect(await mcp.call("echo__echo", { text: "hi" })).toBe('echo({"text":"hi"})');
    // Served statelessly, one request at a time, a 2025 connection has no channel for the
    // server's own request: the server refuses to ask rather than the pool failing to answer.
    await expect(mcp.call("echo__echo", { elicit: "Who is asking?" })).rejects.toMatchObject({
      code: "tool-error",
      message: expect.stringMatching(/cannot receive server-to-client requests/),
    });
    expect(onElicit).not.toHaveBeenCalled();
  });

  test("probe reports the era too", async () => {
    const { row } = await bothEras();
    const { pool: mcp } = pool();
    expect(await mcp.probe(row)).toMatchObject({ ok: true, era: "modern" });
  });
});

describe("a server that speaks only the 2025 handshake", () => {
  test("is fallen back to, and a question it asks mid-call round-trips", async () => {
    const { row } = await legacyOnly();
    const { pool: mcp, onElicit } = pool();
    await mcp.sync([row]);

    expect(mcp.state()[0]).toMatchObject({ status: "ready", era: "legacy" });
    expect(await mcp.call("echo__echo", { elicit: "Who is asking?" })).toBe(ADA);
    expect(onElicit).toHaveBeenCalledOnce();
    expect(await mcp.probe(row)).toMatchObject({ ok: true, era: "legacy" });
  });
});
