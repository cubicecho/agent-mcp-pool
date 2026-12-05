import http from "node:http";
import type { AddressInfo } from "node:net";
import * as host from "@cubicecho/mcp-host";
import { createMcpHttpHandler, createMcpServer } from "@cubicecho/mcp-host";
import { afterEach, describe, expect, test } from "vitest";
import { McpPool } from "../src/pool.ts";
import { SESSION_EXTENSION_ID } from "../src/session-extension.ts";
import type { HttpServerConfig } from "../src/types.ts";

/**
 * The `com.cubicecho/session` extension from the client side: the pool names a call's session only
 * to a server that declared the extension, on either era.
 */
const closers: (() => Promise<void>)[] = [];

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

/**
 * Serves a `whose` tool that answers the `_meta` its call carried under the extension's key, as JSON.
 *
 * @param declares Whether the server declares the extension.
 * @returns The row for it.
 */
async function serve(declares: boolean): Promise<HttpServerConfig> {
  const factory = createMcpServer({
    name: "whose",
    version: "0.0.1",
    ...(declares ? { capabilities: { extensions: { [SESSION_EXTENSION_ID]: {} } } } : {}),
    register(server) {
      server.registerTool(
        "whose",
        { description: "Says which session asked.", annotations: { readOnlyHint: true } },
        async (ctx) => ({
          content: [
            {
              type: "text",
              text: JSON.stringify(ctx.mcpReq._meta?.[SESSION_EXTENSION_ID] ?? null),
            },
          ],
        }),
      );
    },
  });
  const handler = createMcpHttpHandler(factory, { legacy: "stateless" });
  const server = http.createServer((request, response) => void handler(request, response));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(async () => {
    await handler.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const { port } = server.address() as AddressInfo;
  return {
    id: "whose",
    slug: "whose",
    label: "whose",
    enabled: true,
    transport: "http",
    url: `http://127.0.0.1:${port}/mcp`,
  };
}

/**
 * A pool on one era, connected to `row`, shut down after the test.
 *
 * @param row The server.
 * @param protocol `legacy` pins the 2025 handshake; otherwise the pool negotiates 2026-07-28.
 * @returns The pool.
 */
async function poolFor(row: HttpServerConfig, protocol?: "legacy"): Promise<McpPool> {
  const pool = new McpPool({
    clientName: "session-test",
    log: {},
    resultCache: {},
    ...(protocol ? { protocol } : {}),
  });
  closers.unshift(() => pool.shutdown());
  await pool.sync([{ ...row, trustAnnotations: true }]);
  return pool;
}

test("the pool's id matches @cubicecho/mcp-host's, when the installed version exports one", () => {
  const exported = (host as Record<string, unknown>).SESSION_EXTENSION_ID;
  expect(exported ?? SESSION_EXTENSION_ID).toBe(SESSION_EXTENSION_ID);
});

for (const era of ["modern", "legacy"] as const) {
  const protocol = era === "legacy" ? era : undefined;

  describe(`the session extension, ${era} era`, () => {
    test("names the session to a server that declared the extension, trimmed", async () => {
      const pool = await poolFor(await serve(true), protocol);
      expect(pool.state()[0]).toMatchObject({ status: "ready", era });
      expect(await pool.call("whose__whose", {}, { session: " chat-7 " })).toBe('{"id":"chat-7"}');
      expect(await pool.call("whose__whose", {})).toBe("null");
    });

    test("never names it to a server that did not declare the extension", async () => {
      const pool = await poolFor(await serve(false), protocol);
      expect(await pool.call("whose__whose", {}, { session: "chat-7" })).toBe("null");
    });

    test("keeps cached results apart per session", async () => {
      const pool = await poolFor(await serve(true), protocol);
      expect(await pool.call("whose__whose", {}, { session: "a" })).toBe('{"id":"a"}');
      expect(await pool.call("whose__whose", {}, { session: "b" })).toBe('{"id":"b"}');
      expect(await pool.call("whose__whose", {}, { session: "a" })).toBe('{"id":"a"}');
    });
  });
}

test("refuses an unusable session before sending anything", async () => {
  const pool = await poolFor(await serve(true));
  await expect(pool.call("whose__whose", {}, { session: "two words" })).rejects.toThrow(TypeError);
  await expect(pool.call("whose__whose", {}, { session: "x".repeat(256) })).rejects.toThrow(
    TypeError,
  );
});
