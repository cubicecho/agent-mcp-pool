import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, expect, test } from "vitest";
import { ChildTransport, childEnvironment, type StopSignal } from "../src/child-transport.ts";
import { McpPool } from "../src/pool.ts";
import { createTransport, readStderrTail } from "../src/transport.ts";
import { echoRow } from "./helpers.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-pool-child-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

let pool: McpPool | undefined;
afterEach(async () => {
  await pool?.shutdown();
  pool = undefined;
});

/** A pool that spawns its stdio children through `ChildTransport`, with only these variables. */
const exactPool = (childEnv: readonly string[]) =>
  new McpPool({
    clientName: "child-transport-test",
    log: {},
    childEnv,
    createTransport: (config, options) => createTransport(config, { ...options, exactEnv: true }),
  });

/** Whether a process is still running. */
const running = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test("an exactEnv child gets the allowed variables and its row's env, and nothing else", async () => {
  const dump = path.join(dir, "exact-env.json");
  pool = exactPool(["PATH"]);
  await pool.sync([echoRow({ env: { MCP_ECHO_ENV_DUMP: dump } })]);
  expect(pool.state()).toMatchObject([{ status: "ready" }]);
  const env = JSON.parse(fs.readFileSync(dump, "utf8"));
  expect(Object.keys(env).sort()).toEqual(["MCP_ECHO_ENV_DUMP", "PATH"]);
  expect(env.PATH).toBe(process.env.PATH);
  expect(pool.tools().length).toBeGreaterThan(0);
});

test("without exactEnv the SDK still adds its own variables under an empty allowlist", async () => {
  const dump = path.join(dir, "sdk-env.json");
  pool = new McpPool({ clientName: "child-transport-test", log: {}, childEnv: [] });
  await pool.sync([echoRow({ env: { MCP_ECHO_ENV_DUMP: dump } })]);
  const env = JSON.parse(fs.readFileSync(dump, "utf8"));
  // What exactEnv exists to leave out.
  expect(env.PATH).toBe(process.env.PATH);
});

test("closing stops a child that exits when its input ends, with no signal sent", async () => {
  const sent: StopSignal[] = [];
  const transport = new ChildTransport({
    command: process.execPath,
    args: ["-e", "process.stdin.resume(); process.stdin.on('end', () => process.exit(0))"],
    env: childEnvironment(["PATH"]),
    signal: (child, signal) => {
      sent.push(signal);
      child.kill(signal);
    },
  });
  await transport.start();
  const pid = transport.pid;
  expect(pid).toEqual(expect.any(Number));
  await transport.close();
  expect(sent).toEqual([]);
  expect(transport.pid).toBeNull();
  expect(running(pid as number)).toBe(false);
});

test("closing a child that ignores its input and SIGTERM ends in SIGKILL, through the signal hook", async () => {
  const sent: StopSignal[] = [];
  const transport = new ChildTransport({
    command: process.execPath,
    args: ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"],
    env: childEnvironment(["PATH"]),
    closeGraceMs: 100,
    signal: (child, signal) => {
      sent.push(signal);
      child.kill(signal);
    },
  });
  let closed = false;
  transport.onclose = () => {
    closed = true;
  };
  await transport.start();
  const pid = transport.pid as number;
  // Long enough for node to have installed the SIGTERM handler.
  await new Promise((done) => setTimeout(done, 300));
  await transport.close();
  expect(sent).toEqual(["SIGTERM", "SIGKILL"]);
  await expect.poll(() => running(pid)).toBe(false);
  await expect.poll(() => closed).toBe(true);
});

test("what a child writes to stderr reaches readStderrTail, early output included", async () => {
  const transport = new ChildTransport({
    command: process.execPath,
    args: ["-e", "process.stderr.write('cannot start: no token'); process.exit(1)"],
    env: childEnvironment(["PATH"]),
  });
  const tail = readStderrTail(transport);
  const closed = new Promise<void>((done) => {
    transport.onclose = done;
  });
  await transport.start();
  await closed;
  expect(tail()).toBe("cannot start: no token");
});

test("a child that cannot be spawned rejects start, and nothing is sent", async () => {
  const transport = new ChildTransport({
    command: path.join(dir, "no-such-program"),
    env: {},
  });
  await expect(transport.start()).rejects.toThrow(/ENOENT/);
  await expect(transport.send({ jsonrpc: "2.0", method: "ping", id: 1 })).rejects.toThrow(
    /Not connected/,
  );
});

test("createTransport builds a ChildTransport only under exactEnv, and only over stdio", () => {
  const row = echoRow();
  expect(createTransport(row, { exactEnv: true })).toBeInstanceOf(ChildTransport);
  expect(createTransport(row)).not.toBeInstanceOf(ChildTransport);
  const http = { transport: "http" as const, url: "http://127.0.0.1:1/mcp" };
  expect(createTransport(http, { exactEnv: true })).not.toBeInstanceOf(ChildTransport);
});

test("childEnvironment takes the allowed variables, then the server's own over them", () => {
  const base = { PATH: "/bin", HOME: "/home/a", SECRET: "x", EMPTY: undefined };
  expect(childEnvironment(["PATH", "HOME", "EMPTY", "MISSING"], { HOME: "/srv" }, base)).toEqual({
    PATH: "/bin",
    HOME: "/srv",
  });
  expect(childEnvironment([], null, base)).toEqual({});
  // No list is the whole of base, as the pool's default has always been.
  expect(childEnvironment(undefined, { OWN: "1" }, base)).toEqual({
    PATH: "/bin",
    HOME: "/home/a",
    SECRET: "x",
    OWN: "1",
  });
});
