import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { PassThrough } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { ReadBuffer, serializeMessage } from "@modelcontextprotocol/sdk/shared/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";

/** The signals a stopping child gets, in order, once closing its stdin has not stopped it. */
export const STOP_SIGNALS = ["SIGTERM", "SIGKILL"] as const;

/** One of the signals a stopping child gets. */
export type StopSignal = (typeof STOP_SIGNALS)[number];

/** How long a stopping child gets after each step before the next, in ms: the SDK's own number. */
export const DEFAULT_CLOSE_GRACE_MS = 2000;

/** What starts one stdio child, for `ChildTransport`. */
export interface ChildSpec {
  /** The program. Spawned with no shell, so it is a path or a name on the env's `PATH`. */
  command: string;
  /** Its arguments, passed as they are. */
  args?: readonly string[];
  /** The whole environment: nothing is added to it. See `childEnvironment`. */
  env: Record<string, string>;
  /** The folder it starts in. Absent, this process's. */
  cwd?: string;
  /** How long `close` waits after each step before the next. Defaults to 2000. */
  closeGraceMs?: number;
  /**
   * Sends a stopping child a signal. Defaults to `child.kill(signal)`.
   *
   * The seam for a child that runs as another user, which this process may not signal itself and
   * has to reach through a helper.
   */
  signal?: (child: ChildProcessWithoutNullStreams, signal: StopSignal) => void | Promise<void>;
}

/**
 * Speaks MCP over a child's stdin and stdout, with exactly the environment it is given.
 *
 * The SDK's `StdioClientTransport` lays `HOME`, `LOGNAME`, `PATH`, `SHELL`, `TERM` and `USER` from
 * this process under the env it is handed, so a variable an allowlist leaves out still reaches
 * the child. This one spawns with the env as given, and an argument array with no shell. It stops
 * a child the same way, by closing its stdin and then signalling, with a grace and a way to send
 * the signals that are the caller's. `createTransport` builds one under `exactEnv`.
 *
 * Node's own `spawn`, not the SDK's `cross-spawn`: on Windows a `.cmd` command needs its
 * extension written out.
 */
export class ChildTransport implements Transport {
  onclose?: Transport["onclose"];
  onerror?: Transport["onerror"];
  onmessage?: Transport["onmessage"];
  /**
   * Everything the child writes to stderr. There from construction, so a reader attached before
   * `start` hears what a child that fails at once says — see `readStderrTail`.
   */
  readonly stderr = new PassThrough();
  private readonly spec: ChildSpec;
  private readonly buffer = new ReadBuffer();
  private child: ChildProcessWithoutNullStreams | undefined;

  /**
   * Builds the transport; nothing runs until `start`.
   *
   * @param spec The program, its arguments, environment and folder, and how it is stopped.
   */
  constructor(spec: ChildSpec) {
    this.spec = spec;
  }

  /** The child's process id, once started; `null` before and after. */
  get pid(): number | null {
    return this.child?.pid ?? null;
  }

  /**
   * Starts the child.
   *
   * @returns Resolves once it is running, and rejects when it cannot be spawned.
   */
  start(): Promise<void> {
    if (this.child) throw new Error("ChildTransport already started");
    return new Promise((resolve, reject) => {
      const { command, args = [], env, cwd } = this.spec;
      const child = spawn(command, [...args], {
        env,
        cwd,
        stdio: ["pipe", "pipe", "pipe"],
        shell: false,
        windowsHide: true,
      });
      this.child = child;
      let spawned = false;
      child.once("spawn", () => {
        spawned = true;
        resolve();
      });
      child.on("error", (error) => {
        // A child that never ran is no child: `start` rejecting says so, and a `send` must not
        // write into pipes nothing will ever read.
        if (!spawned && this.child === child) this.child = undefined;
        reject(error);
        this.onerror?.(error);
      });
      child.once("close", () => this.finish(child));
      child.stdin.on("error", (error) => this.onerror?.(error));
      child.stdout.on("data", (chunk: Buffer) => this.read(chunk));
      child.stdout.on("error", (error) => this.onerror?.(error));
      child.stderr.pipe(this.stderr, { end: false });
    });
  }

  /**
   * Writes one message to the child.
   *
   * @param message The message.
   * @returns Resolves once the write is flushed or buffered.
   */
  send(message: JSONRPCMessage): Promise<void> {
    const child = this.child;
    if (!child?.stdin.writable) return Promise.reject(new Error("Not connected"));
    return new Promise((resolve) => {
      if (child.stdin.write(serializeMessage(message))) resolve();
      else child.stdin.once("drain", () => resolve());
    });
  }

  /**
   * Stops the child: closes its stdin, then sends `SIGTERM`, then `SIGKILL`, waiting
   * `closeGraceMs` after each step.
   *
   * An MCP server exits when its input ends, so closing stdin is what usually stops it; the
   * signals are for one that does not.
   *
   * @returns Resolves once the child has exited, or the last signal is sent.
   */
  async close(): Promise<void> {
    const child = this.child;
    if (!child) return;
    const { closeGraceMs = DEFAULT_CLOSE_GRACE_MS, signal = killDirectly } = this.spec;
    const exited = new Promise<boolean>((resolve) => child.once("close", () => resolve(true)));
    child.stdin.end();
    for (const stop of STOP_SIGNALS) {
      const hasExited = await Promise.race([exited, delay(closeGraceMs, false, { ref: false })]);
      if (hasExited) return;
      await signal(child, stop);
    }
  }

  /** Hands on every whole message the child has written. */
  private read(chunk: Buffer): void {
    this.buffer.append(chunk);
    for (;;) {
      try {
        const message = this.buffer.readMessage();
        if (message === null) return;
        this.onmessage?.(message);
      } catch (error) {
        this.onerror?.(error instanceof Error ? error : new Error(String(error)));
      }
    }
  }

  /** Notes that the child has exited and its pipes are closed. Ignored for a child not this one's. */
  private finish(child: ChildProcessWithoutNullStreams): void {
    if (this.child !== child) return;
    this.child = undefined;
    this.buffer.clear();
    this.onclose?.();
  }
}

/** Signals a child this process may signal itself. */
function killDirectly(child: ChildProcessWithoutNullStreams, signal: StopSignal): void {
  child.kill(signal);
}

/**
 * The environment a stdio child starts with: the allowed variables of `base`, then its own.
 *
 * The one place that environment is built, for `createTransport` and for a host building a
 * `ChildTransport` itself.
 *
 * @param allowed The names to take from `base`. Absent, every variable `base` has: an MCP server
 *   is third-party code, so pass a list — `MINIMAL_CHILD_ENV` is a start.
 * @param own The server's own variables, laid over the allowed ones.
 * @param base The environment to take from. Defaults to `process.env`.
 * @returns The whole environment, with no variable whose value is undefined.
 */
export function childEnvironment(
  allowed?: readonly string[],
  own?: Record<string, string> | null,
  base: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const names = allowed ?? Object.keys(base);
  const picked: Record<string, string> = {};
  for (const name of names) {
    const value = base[name];
    if (value !== undefined) picked[name] = value;
  }
  return { ...picked, ...(own ?? {}) };
}
