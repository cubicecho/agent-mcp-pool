import { createHash } from "node:crypto";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { labelOf, NAME_CHARS, slugOf } from "./namespace.ts";
import { truncateText } from "./results.ts";
import { defined, estimateTokens } from "./shape.ts";
import type { McpServerConfig, ToolDefinition } from "./types.ts";

/** Between a server's namespace and its tool's own name, in every name the model sees. */
export const SEPARATOR = "__";

/** OpenAI rejects a function name longer than this, so every qualified name has to fit. */
const NAME_LIMIT = 64;

/**
 * Hex characters of the disambiguating hash on a truncated name.
 *
 * Six is 24 bits — a collision needs thousands of over-long names on one pool — while leaving
 * most of the readable prefix intact.
 */
const HASH_LENGTH = 6;

/**
 * One tool of one connected server, in every shape anything asks for it.
 *
 * The OpenAI definition is built once rather than per request: the agent loop rebuilds its tool
 * array on every iteration, and the schema behind it cannot change without the connection being
 * torn down and remade.
 */
export interface PooledTool {
  /** As the server named it — what `state()` reports and what a call is sent back under. */
  name: string;
  description: string;
  /** The server's own JSON Schema, kept so a rename can rebuild the definition without asking
   * for the schemas again. */
  parameters: Record<string, unknown>;
  /** The server's display name for the tool, where it sent one. Never what the model calls. */
  title?: string;
  /** The server's hints about the tool: read-only, destructive, idempotent, open-world. */
  annotations?: ToolAnnotations;
  /** The JSON Schema the server promises its `structuredContent` matches. */
  outputSchema?: Record<string, unknown>;
  /** The tool's `_meta`, passed through for a consumer that knows what a server puts there. */
  meta?: Record<string, unknown>;
  /** `<slug>__<name>`: what the model sees, and what it calls. */
  qualified: string;
  definition: ToolDefinition;
  /** Roughly what `definition` costs a request — see `estimateTokens`. */
  tokens: number;
}

/**
 * Every character OpenAI's `^[a-zA-Z0-9_-]{1,64}$` rejects, which is a wider set than MCP's own
 * rule for a tool name: a server is free to call a tool `fs.read`, and the dot reaches
 * `function.name` unaltered.
 */
const DISALLOWED = new RegExp(`[^${NAME_CHARS}]`, "g");

/**
 * The one place a tool's wire name is built, so `call` and `tools` agree.
 *
 * Two rules, in this order. Anything outside OpenAI's character set becomes `_`, since a name the
 * API refuses is not a name — the whole tool array is rejected, so one server naming a tool
 * `fs.read` takes down every other server's tools with it. Then the 64-character limit: plain
 * truncation made two tools sharing a 64-character prefix collapse onto one key, and the second
 * silently replaced the first in the index, so the model was offered a name that dispatched to the
 * wrong tool. An over-long name gives up its tail to a hash instead.
 *
 * The hash is of the name as the server gave it, before the substitution, so `a.b` and `a_b` stay
 * distinct when they are truncated. Under the limit they do not, which is what `reindex` reports;
 * there is no shorter name that is both legal and unique, and a mangled name the model can call is
 * worth more than a legal one nobody can read.
 */
export function qualify(slug: string, tool: string) {
  const built = `${slug}${SEPARATOR}${tool}`;
  const full = built.replace(DISALLOWED, "_");
  if (full.length <= NAME_LIMIT) return full;
  const digest = createHash("sha256").update(built).digest("hex").slice(0, HASH_LENGTH);
  return `${full.slice(0, NAME_LIMIT - HASH_LENGTH - 1)}_${digest}`;
}

/** The shape `qualify` leaves behind when it truncates: the hash it ends every long name with. */
const TRUNCATED_TAIL = new RegExp(`_[0-9a-f]{${HASH_LENGTH}}$`);

/**
 * Whether `qualified` could be a name this slug produced.
 *
 * For a name the pool does not recognise — a tool on a server that is not connected yet, or one
 * the model invented — this is the only sound way to ask which server it would belong to.
 * Splitting the name back into slug and tool is not: `qualify` truncates a long name, and the
 * split of a truncated one names a tool that never existed.
 *
 * A name that was not truncated still carries its whole slug, so the prefix settles it. A
 * truncated name is `NAME_LIMIT` characters ending in its hash, and a slug long enough to be cut
 * into lost its own tail as well — so only its head is there to compare.
 *
 * The prefix is substituted the same way `qualify` builds it. A slug is meant to have passed
 * `validateServerConfig`, which allows no character this touches, but the pool does not enforce
 * that — and a `wake` comparing a raw prefix against a substituted name would never match, so a
 * cold server with an unusual slug could never be woken by one of its own tool names.
 */
export function couldQualify(slug: string, qualified: string) {
  const prefix = `${slug}${SEPARATOR}`.replace(DISALLOWED, "_");
  if (qualified.startsWith(prefix)) return true;
  if (qualified.length !== NAME_LIMIT || !TRUNCATED_TAIL.test(qualified)) return false;
  return prefix.startsWith(qualified.slice(0, NAME_LIMIT - HASH_LENGTH - 1));
}

/** A qualified name taken apart by `splitQualified`. */
export interface QualifiedParts {
  /** The namespace before the first `__`: a row's effective slug. */
  slug: string;
  /** Everything after it, as the model sees it. May itself hold `__`. */
  tool: string;
}

/**
 * Takes a qualified name apart at its first `__`, where that gives back what `qualify` joined.
 *
 * For a name that has to be read without a pool to resolve it against: a worker naming a tool it
 * runs, a log line, a host routing a call to a server it holds. A pool's own call resolves the
 * name whole instead, which is exact for every name — see `McpPool.describe`.
 *
 * The split is exact when the slug passes `isJoinableSlug` and the tool's own name used only
 * `A-Z a-z 0-9 _ -`. A slug holding `__`, or ending in `_`, moves the boundary; a substituted
 * character cannot be put back, so `fs.read` comes back as `fs_read`.
 *
 * @param qualified A name `qualify` built, or one a model sent.
 * @returns The slug and the tool; `undefined` when there is no `__` with something on both sides,
 *   or when the name may have been shortened — 64 characters ending in `_` and six hex digits —
 *   since the split of a shortened name is a tool its server never had.
 */
export function splitQualified(qualified: string): QualifiedParts | undefined {
  const separatorAt = qualified.indexOf(SEPARATOR);
  const tool = qualified.slice(separatorAt + SEPARATOR.length);
  if (separatorAt <= 0 || tool === "" || mayBeShortened(qualified)) return undefined;
  return { slug: qualified.slice(0, separatorAt), tool };
}

/**
 * Whether `qualify` may have cut this name to fit. A name exactly at the limit that happens to
 * end like a hash is counted too: refusing a split costs a lookup, and a wrong one a wrong call.
 */
const mayBeShortened = (qualified: string) =>
  qualified.length === NAME_LIMIT && TRUNCATED_TAIL.test(qualified);

/**
 * Everything about a tool that its server's name decides.
 *
 * One place, because `connect` builds these and `relabel` rebuilds them; when the two drift, the
 * model calls a name the pool no longer indexes.
 *
 * @param maxDescriptionChars A cap on the description in `definition`, prefix included — see
 *   `McpPoolOptions.maxDescriptionChars`. `PooledTool.description` keeps the server's own text
 *   either way, the way `name` keeps the server's own name.
 */
export function pooledTool(
  config: McpServerConfig,
  tool: Omit<PooledTool, "qualified" | "definition" | "tokens">,
  maxDescriptionChars?: number,
): PooledTool {
  const slug = slugOf(config);
  const qualified = qualify(slug, tool.name);
  // Picked rather than spread: `relabel` hands back a whole `PooledTool`, and its old `definition`
  // must not outlive the name it was built under.
  const { name, description, parameters, title, annotations, outputSchema, meta } = tool;
  // Frozen because `tools()` hands this very object out rather than a copy — the agent loop
  // rebuilds its tool array every iteration, and copying every schema each time to guard
  // against an edit nobody makes is the wrong trade. Frozen, an edit that would have silently
  // rewritten what every later run is offered fails at the edit instead. Shallow on purpose:
  // `parameters` is the server's own schema, passed through untouched, and deep-freezing an
  // arbitrary object costs a walk per tool for a case nobody has hit.
  const definition: ToolDefinition = Object.freeze({
    type: "function",
    function: Object.freeze({
      name: qualified,
      description: truncateText(
        `[${labelOf(config)}] ${tool.description}`.trim(),
        maxDescriptionChars,
      ),
      parameters: tool.parameters,
    }),
  });
  return {
    name,
    description,
    parameters,
    ...defined({ title, annotations, outputSchema, meta }),
    qualified,
    definition,
    // Of the definition as it is sent — label prefix, truncation and schema included — since that
    // is what a request is charged for.
    tokens: estimateTokens(JSON.stringify(definition)),
  };
}
