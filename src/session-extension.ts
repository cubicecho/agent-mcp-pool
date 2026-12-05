/**
 * The `com.cubicecho/session` extension's id, and the `_meta` key a call names its session under:
 * `_meta["com.cubicecho/session"] = { id }`.
 *
 * The same value as `@cubicecho/mcp-host`'s `SESSION_EXTENSION_ID`, written out here so the pool
 * needs that package only for its tests. A test checks the two agree.
 */
export const SESSION_EXTENSION_ID = "com.cubicecho/session";

/** A usable session id: 1 to 255 printable ASCII characters, none of them a space. */
const SESSION_ID = /^[\x21-\x7e]{1,255}$/;

/**
 * Checks a call's `session` before anything is sent.
 *
 * @param session The id the caller passed, if any.
 * @returns The id, trimmed, or `undefined` when none was passed.
 * @throws {TypeError} When the id is not 1 to 255 printable characters without spaces.
 */
export function checkedSession(session: string | undefined): string | undefined {
  if (session === undefined) return undefined;
  const trimmed = session.trim();
  const isUsable = SESSION_ID.test(trimmed);
  if (isUsable === false) {
    throw new TypeError("a call's session must be 1 to 255 printable characters without spaces");
  }
  return trimmed;
}

/**
 * The `_meta` that names a call's session, for a server that declared the extension, and nothing
 * for any other: a server that did not ask is never told which conversation a call belongs to.
 *
 * @param extensions The server's `capabilities.extensions`, as its handshake reported them.
 * @param session The call's session, already checked.
 * @returns `{ _meta }` to spread into the call's params, or `{}`.
 */
export function sessionParams(
  extensions: Record<string, unknown> | undefined,
  session: string | undefined,
): { _meta?: Record<string, unknown> } {
  const isDeclared = extensions !== undefined && SESSION_EXTENSION_ID in extensions;
  if (session === undefined || isDeclared === false) return {};
  return { _meta: { [SESSION_EXTENSION_ID]: { id: session } } };
}
