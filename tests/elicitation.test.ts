import type { JSONRPCMessage, Transport } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { McpPool } from "../src/pool.ts";
import { type ConnectableServer, echoServer, makePool, memoryRow } from "../src/testing/index.ts";

let pool: McpPool | undefined;
afterEach(async () => {
  await pool?.shutdown();
  pool = undefined;
});

const answered = (text: string) => JSON.parse(text.replace(/^elicit\((.*)\)$/s, "$1"));

/** An `onElicit` that answers `name` after `ms`, as a person reading the question would. */
const answersAfter =
  (ms: number, name = "Ada") =>
  async () => {
    await new Promise((done) => setTimeout(done, ms));
    return { action: "accept" as const, content: { name } };
  };

/**
 * Every elicitation path on both eras: a 2025 server asks with a request of its own while the call
 * runs, a 2026-07-28 one answers the call with an input request and is called again.
 */
for (const era of ["modern", "legacy"] as const) {
  describe(`${era} era`, () => {
    const servers = { echo: () => echoServer({ legacyOnly: era === "legacy" }) };

    test("the connection settles on the era the server speaks", async () => {
      pool = makePool({ servers, elicitation: true });
      await pool.sync([memoryRow("echo")]);
      expect(pool.state()[0]?.era).toBe(era);
    });

    test("a server's elicitation reaches onElicit with its server id, and the answer goes back", async () => {
      const onElicit = vi.fn(async () => ({ action: "accept" as const, content: { name: "Ada" } }));
      pool = makePool({ servers, onElicit });
      await pool.sync([memoryRow("echo")]);
      const text = await pool.call("echo__echo", { elicit: "Who is asking?" });
      expect(JSON.parse(text.replace(/^elicit\((.*)\)$/s, "$1"))).toEqual({
        action: "accept",
        content: { name: "Ada" },
      });
      expect(onElicit).toHaveBeenCalledWith(
        "echo",
        expect.objectContaining({ message: "Who is asking?", requestedSchema: expect.any(Object) }),
        { signal: expect.any(AbortSignal) },
      );
    });

    test("a handler that throws is logged and answered cancel", async () => {
      const error = vi.fn();
      pool = makePool({
        servers,
        log: { error },
        onElicit: () => {
          throw new Error("no prompt here");
        },
      });
      await pool.sync([memoryRow("echo")]);
      const text = await pool.call("echo__echo", { elicit: "anyone?" });
      expect(text).toBe('elicit({"action":"cancel"})');
      expect(error).toHaveBeenCalledWith(
        expect.stringMatching(/echo: elicitation handler threw: no prompt here/),
      );
    });

    test("without onElicit the pool declares no capability and the server refuses to ask", async () => {
      pool = makePool({ servers });
      await pool.sync([memoryRow("echo")]);
      await expect(pool.call("echo__echo", { elicit: "hello?" })).rejects.toThrow(
        /Cannot request input 'name' \(elicitation\/create\)/,
      );
    });

    test("a call's own onElicit answers what that call causes, with no pool-wide handler", async () => {
      pool = makePool({ servers, elicitation: true });
      await pool.sync([memoryRow("echo")]);
      const onElicit = vi.fn(async () => ({
        action: "accept" as const,
        content: { name: "Grace" },
      }));
      const text = await pool.call("echo__echo", { elicit: "Who is asking?" }, { onElicit });
      expect(answered(text)).toEqual({ action: "accept", content: { name: "Grace" } });
      expect(onElicit).toHaveBeenCalledWith(
        "echo",
        expect.objectContaining({ message: "Who is asking?" }),
        { signal: expect.any(AbortSignal) },
      );
    });

    test("a call's own onElicit is asked ahead of the pool-wide one", async () => {
      const wide = vi.fn(async () => ({ action: "decline" as const }));
      pool = makePool({ servers, onElicit: wide });
      await pool.sync([memoryRow("echo")]);
      const own = vi.fn(async () => ({ action: "accept" as const, content: { name: "Ada" } }));
      const text = await pool.call("echo__echo", { elicit: "mine?" }, { onElicit: own });
      expect(answered(text).action).toBe("accept");
      expect(own).toHaveBeenCalledOnce();
      expect(wide).not.toHaveBeenCalled();
    });

    test("with two calls in flight the elicitation goes to the pool-wide handler, not either call", async () => {
      const wide = vi.fn(async () => ({ action: "accept" as const, content: { name: "pool" } }));
      pool = makePool({ servers, onElicit: wide });
      await pool.sync([memoryRow("echo")]);
      const own = vi.fn(async () => ({ action: "accept" as const, content: { name: "call" } }));
      const other = pool.call("echo__echo", { sleepMs: 300 }, { onElicit: own });
      await new Promise((done) => setTimeout(done, 50));
      const text = await pool.call("echo__echo", { elicit: "whose?" }, { onElicit: own });
      await other;
      expect(answered(text)).toEqual({ action: "accept", content: { name: "pool" } });
      expect(wide).toHaveBeenCalledOnce();
      expect(own).not.toHaveBeenCalled();
    });

    test("an elicitation nobody can be named for is declined when only calls answer", async () => {
      pool = makePool({ servers, elicitation: true });
      await pool.sync([memoryRow("echo")]);
      const own = vi.fn(async () => ({ action: "accept" as const, content: { name: "call" } }));
      const other = pool.call("echo__echo", { sleepMs: 300 }, { onElicit: own });
      await new Promise((done) => setTimeout(done, 50));
      const text = await pool.call("echo__echo", { elicit: "whose?" }, { onElicit: own });
      await other;
      expect(answered(text)).toEqual({ action: "decline" });
      expect(own).not.toHaveBeenCalled();
      // A call with no handler of its own, alone on the connection, is declined too.
      expect(answered(await pool.call("echo__echo", { elicit: "anyone?" }))).toEqual({
        action: "decline",
      });
    });

    test("a person who has not answered by the call's timeout is cancelled, and their signal aborts", async () => {
      pool = makePool({ servers, elicitation: true });
      await pool.sync([memoryRow("echo")]);
      let seen: AbortSignal | undefined;
      const onElicit = vi.fn(
        (_id: string, _params: unknown, { signal }: { signal: AbortSignal }) => {
          seen = signal;
          return new Promise<never>(() => {});
        },
      );
      await expect(
        pool.call("echo__echo", { elicit: "still there?" }, { onElicit, timeoutMs: 200 }),
      ).rejects.toMatchObject({ code: "timeout" });
      expect(onElicit).toHaveBeenCalledOnce();
      expect(seen?.aborted).toBe(true);
    });

    test("a call's handler that throws is logged and answered cancel", async () => {
      const error = vi.fn();
      pool = makePool({ servers, elicitation: true, log: { error } });
      await pool.sync([memoryRow("echo")]);
      const text = await pool.call(
        "echo__echo",
        { elicit: "anyone?" },
        {
          onElicit: () => {
            throw new Error("no prompt here");
          },
        },
      );
      expect(text).toBe('elicit({"action":"cancel"})');
      expect(error).toHaveBeenCalledWith(
        expect.stringMatching(/echo: elicitation handler threw: no prompt here/),
      );
    });

    test("pauseTimeoutOnElicit stops the call's clock while its question waits", async () => {
      pool = makePool({ servers, elicitation: true });
      await pool.sync([memoryRow("echo")]);
      const text = await pool.call(
        "echo__echo",
        { elicit: "slow reader?" },
        { onElicit: answersAfter(300), timeoutMs: 150, pauseTimeoutOnElicit: true },
      );
      expect(answered(text)).toEqual({ action: "accept", content: { name: "Ada" } });
    });

    test("without pauseTimeoutOnElicit the same wait runs the call out of time", async () => {
      pool = makePool({ servers, elicitation: true });
      await pool.sync([memoryRow("echo")]);
      await expect(
        pool.call(
          "echo__echo",
          { elicit: "slow reader?" },
          { onElicit: answersAfter(300), timeoutMs: 150 },
        ),
      ).rejects.toMatchObject({ code: "timeout", timeoutMs: 150 });
    });

    test("a paused clock still runs out on the tool's own work, as a timeout", async () => {
      pool = makePool({ servers, elicitation: true });
      await pool.sync([memoryRow("echo")]);
      await expect(
        pool.call(
          "echo__echo",
          { sleepMs: 300, elicit: "too late?" },
          { onElicit: answersAfter(0), timeoutMs: 100, pauseTimeoutOnElicit: true },
        ),
      ).rejects.toMatchObject({ code: "timeout", timeoutMs: 100 });
    });

    test("a paused call stopped by its signal is aborted, not timed out", async () => {
      pool = makePool({ servers, elicitation: true });
      await pool.sync([memoryRow("echo")]);
      const stop = new AbortController();
      const call = pool.call(
        "echo__echo",
        { elicit: "anyone?" },
        {
          onElicit: () => new Promise<never>(() => {}),
          signal: stop.signal,
          timeoutMs: 100,
          pauseTimeoutOnElicit: true,
        },
      );
      setTimeout(() => stop.abort(new Error("stopped")), 200);
      await expect(call).rejects.toMatchObject({ code: "aborted" });
    });

    test("pauseTimeoutOnElicit with no handler of the call's own pauses for the pool-wide one", async () => {
      pool = makePool({ servers, onElicit: answersAfter(300, "pool") });
      await pool.sync([memoryRow("echo")]);
      const text = await pool.call(
        "echo__echo",
        { elicit: "whose?" },
        { timeoutMs: 150, pauseTimeoutOnElicit: true },
      );
      expect(answered(text)).toEqual({ action: "accept", content: { name: "pool" } });
    });

    test("a call's elicitTimeoutMs answers cancel when nobody answers in time, and aborts the handler", async () => {
      pool = makePool({ servers, elicitation: true });
      await pool.sync([memoryRow("echo")]);
      let seen: AbortSignal | undefined;
      const onElicit = (_id: string, _params: unknown, { signal }: { signal: AbortSignal }) => {
        seen = signal;
        return new Promise<never>(() => {});
      };
      const text = await pool.call(
        "echo__echo",
        { elicit: "still there?" },
        { onElicit, elicitTimeoutMs: 50, pauseTimeoutOnElicit: true },
      );
      expect(answered(text)).toEqual({ action: "cancel" });
      expect(seen?.aborted).toBe(true);
    });

    test("the pool's elicitTimeoutMs bounds the pool-wide handler", async () => {
      pool = makePool({
        servers,
        onElicit: () => new Promise<never>(() => {}),
        elicitTimeoutMs: 50,
      });
      await pool.sync([memoryRow("echo")]);
      expect(answered(await pool.call("echo__echo", { elicit: "anyone?" }))).toEqual({
        action: "cancel",
      });
    });

    test("a call's elicitTimeoutMs outranks the pool's", async () => {
      pool = makePool({ servers, elicitation: true, elicitTimeoutMs: 20 });
      await pool.sync([memoryRow("echo")]);
      const text = await pool.call(
        "echo__echo",
        { elicit: "patient?" },
        { onElicit: answersAfter(100), elicitTimeoutMs: 1000 },
      );
      expect(answered(text).action).toBe("accept");
    });
  });
}

/**
 * A server that asks the same question twice under one request id, as a stream that is resumed
 * replays it, and answers the call with both replies.
 */
const repeatingServer = (): ConnectableServer => ({
  async connect(transport: Transport) {
    const replies: unknown[] = [];
    let callId: number | string | undefined;
    const send = (message: JSONRPCMessage) => void transport.send(message);
    transport.onmessage = (message) => {
      if ("method" in message && "id" in message) {
        if (message.method === "initialize") {
          const protocolVersion = message.params?.protocolVersion;
          send({
            jsonrpc: "2.0",
            id: message.id,
            result: {
              protocolVersion,
              capabilities: { tools: {} },
              serverInfo: { name: "rep", version: "0" },
            },
          });
        } else if (message.method !== "tools/list" && message.method !== "tools/call") {
          // What any JSON-RPC peer owes a method it does not know, `server/discover` included.
          send({
            jsonrpc: "2.0",
            id: message.id,
            error: { code: -32601, message: `Method not found: ${message.method}` },
          });
        } else if (message.method === "tools/list") {
          const inputSchema = { type: "object", properties: {} };
          send({
            jsonrpc: "2.0",
            id: message.id,
            result: { tools: [{ name: "ask", inputSchema }] },
          });
        } else if (message.method === "tools/call") {
          callId = message.id;
          const question = {
            jsonrpc: "2.0" as const,
            id: "question-1",
            method: "elicitation/create",
            params: {
              message: "once or twice?",
              requestedSchema: { type: "object", properties: { name: { type: "string" } } },
            },
          };
          send(question);
          send(question);
        }
      } else if ("result" in message && message.id === "question-1") {
        replies.push(message.result);
        if (replies.length === 2 && callId !== undefined) {
          const text = JSON.stringify(replies);
          send({ jsonrpc: "2.0", id: callId, result: { content: [{ type: "text", text }] } });
        }
      }
    };
    await transport.start();
  },
});

test("a question repeated under the same request id is asked once and answered twice", async () => {
  pool = makePool({ servers: { rep: repeatingServer }, elicitation: true });
  await pool.sync([memoryRow("rep")]);
  const onElicit = vi.fn(answersAfter(50, "Ada"));
  const text = await pool.call("rep__ask", {}, { onElicit });
  const reply = { action: "accept", content: { name: "Ada" } };
  expect(JSON.parse(text)).toEqual([reply, reply]);
  expect(onElicit).toHaveBeenCalledOnce();
});
