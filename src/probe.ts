import { Client } from "@modelcontextprotocol/client";
import { dial } from "./dial.ts";
import { errorMessage } from "./errors.ts";
import { toolsFingerprint } from "./fingerprint.ts";
import { defined } from "./shape.ts";
import type { TransportFactory, TransportOptions } from "./transport.ts";
import { createTransport, readStderrTail } from "./transport.ts";
import type { ClientIdentity, McpConnection, McpProbe, ProtocolNegotiation } from "./types.ts";
import { DEFAULT_CLIENT_NAME, POOL_VERSION } from "./version.ts";

/** What a probe takes from the caller: the child's environment, and its patience. */
export interface ProbeOptions extends TransportOptions {
  /**
   * How long the whole probe gets: `initialize` and every page of `tools/list` together, rather
   * than each of them.
   *
   * Outranks the probed row's own `connectTimeoutMs`, which is what an unset one falls back to: a
   * number passed at the call site is a decision about this probe, and the field is a property of
   * the server. Neither leaves the SDK's own 60s default, which is a ceiling rather than a budget:
   * a person is watching a spinner, and a minute of it tells them nothing the tenth second did
   * not.
   */
  timeoutMs?: number;
  /** Builds the transport instead of `createTransport` — see `TransportFactory`. */
  createTransport?: TransportFactory;
  /** How the probe picks its protocol revision, as `McpPoolOptions.protocol`. Defaults to `auto`. */
  protocol?: ProtocolNegotiation;
}

/**
 * Connects to a config that may not be saved yet, lists its tools, and hangs up.
 *
 * What a "Test connection" button calls: a config is easy to get subtly wrong, and finding out
 * at 3am when the task runs is too late. The client is disposable — the pool keeps the
 * long-lived ones.
 *
 * @param config The server to dial. Nothing is stored, so it need not be saved first.
 * @param client How this process introduces itself; `-probe` is appended to the name. A bare
 *   string is the name alone, and reports this package's own version beside it.
 * @param options `childEnv` narrows a stdio child's inheritance, `fetch` is what an http server
 *   is reached with, and `timeoutMs` bounds the wait — where it is unset, the row's own
 *   `connectTimeoutMs` does.
 * @returns Never throws — a failure is `{ ok: false }` carrying the child's stderr where there is
 *   any, since that is usually the only real explanation. A success carries the server's tools and
 *   its own `instructions`, both off the handshake it just made.
 */
export async function probe(
  config: McpConnection,
  client: string | ClientIdentity = DEFAULT_CLIENT_NAME,
  // The same environment policy as the pool: a probe that hands the child a different
  // environment answers a question nobody asked.
  {
    timeoutMs,
    createTransport: build = createTransport,
    protocol = "auto",
    ...transportOptions
  }: ProbeOptions = {},
): Promise<McpProbe> {
  // One argument rather than a name and a version side by side: two adjacent strings are two
  // arguments a caller can transpose, and a probe under `1.4.0-probe/my-gateway` is a mistake
  // only the dialled server ever sees.
  const identity = typeof client === "string" ? { name: client } : client;
  const mcpClient = new Client(
    { name: `${identity.name}-probe`, version: identity.version ?? POOL_VERSION },
    { versionNegotiation: { mode: protocol } },
  );
  let stderrTail = () => "";
  try {
    const transport = build(config, transportOptions);
    stderrTail = readStderrTail(transport);
    // The row's own patience where the caller named none. `connectTimeoutMs` is part of reaching a
    // server rather than of naming it, so a row that needs two minutes to start needs them behind
    // the "Test connection" button too — read past it, and the button reports a failure for a
    // server that works. The argument still wins: it was passed about this call.
    const patience = timeoutMs ?? config.connectTimeoutMs;
    // Both requests and not just the dial — a server that completes the handshake and then wedges
    // on `tools/list` is exactly the kind of misconfiguration a probe is asked about — but one
    // budget across them rather than one each: what a person waiting on a button is owed is a
    // bound on the wait, and a paginated server spends a per-request number once per page.
    const tools = await dial(mcpClient, transport, { timeoutMs: patience });
    return {
      ok: true,
      error: "",
      tools: tools.map(({ name, description = "", title, annotations }) => ({
        name,
        description,
        ...defined({ title, annotations }),
      })),
      toolsFingerprint: toolsFingerprint(tools),
      // A cached read of the handshake this probe already made. What a row offers is not only its
      // tool list: a server's instructions are what its tools are for.
      instructions: mcpClient.getInstructions() ?? "",
      era: mcpClient.getProtocolEra(),
    };
  } catch (error) {
    return {
      ok: false,
      error: stderrTail() || errorMessage(error),
      tools: [],
      toolsFingerprint: "",
      instructions: "",
    };
  } finally {
    await mcpClient.close().catch(() => {});
  }
}
