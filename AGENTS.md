# AGENTS.md

`@cubicecho/agent-mcp-pool`: a pool of long-lived Model Context Protocol clients for an agent loop. It
reconciles configured servers against the clients running, offers their tools to a model as
`<slug>__<tool name>`, and holds each run to its scope. It is a library: nothing listens on a port, and
the consumer owns the process and the rows.

## Commands

| | |
| --- | --- |
| `npm ci` | installs what the lockfile says, then builds through `prepare` |
| `npm run lint` | Biome, writing nothing; CI runs `npx biome ci .` |
| `npm run format` | Biome, writing its fixes |
| `npm run typecheck` | src and tests, then the browser entries with no Node types |
| `npm test` | Vitest, one pass |
| `npm run coverage` | the same with coverage; what CI runs, with no threshold |
| `npm run build` | emits `dist/` |
| `npm run llms` | writes `llms.txt` from `_agents/docs/` and the exports; gitignored |
| `npm run docs:check` | page sizes, links, the README pointer, and what ships; run `llms` first |

`prepack` runs `build` and `llms`, so the published `llms.txt` always matches.

## Stack

Node >= 22, ESM only, strict TypeScript, Biome, Vitest. `@modelcontextprotocol/client` (v2) is a peer dependency,
`@cubicecho/mcp-host` an optional one for `/testing`, and `undici` the only runtime one. Every connection
negotiates its protocol era (`modern`, 2026-07-28, or `legacy`, 2025); run MCP tests on both. `openai` is a dev dependency, for a type test.

## Layout

Single package, no workspaces.

| Path | Holds |
| --- | --- |
| `src/pool.ts`, `src/deadline.ts` | the pool: entries, the queue, the index, calls, and a call's pausable clock |
| `src/options.ts`, `src/types.ts` | what the pool is told, and what it reports |
| `src/hooks.ts`, `src/servers.ts` | the browser entries: hook rules and row rules |
| `src/hook-runner.ts` | running hooks |
| `src/transport.ts`, `src/child-transport.ts`, `src/dial.ts`, `src/listing.ts`, `src/probe.ts` | reaching a server |
| `src/naming.ts`, `src/namespace.ts`, `src/search.ts` | tool names and ranking |
| `src/arguments.ts`, `src/results.ts`, `src/result-cache.ts` | what goes into a call and what comes out |
| `src/index.ts`, `src/testing/` | the root entry and the test entry |
| `tests/` | Vitest, booting a real stdio MCP server out of `tests/fixtures/` |
| `scripts/prepare.mjs` | the `prepare` guard; it ships, and npm runs it in consumers' trees |
| `_agents/docs/` | pages for agents using the package; they ship with it |

## Always

- Run `npm run lint`, `npm run typecheck` and `npm test` before a commit, and `npm run llms` and
  `npm run docs:check` after a docs change.
- Update `_agents/docs/` with an API change. The README keeps the pitch, the install and one quick start,
  with absolute links.
- Make the first sentence of a doc comment stand alone, because `agent-docs llms` takes it verbatim as the
  index entry for that export. Say *why* in the rest, tersely, with `@param` and `@returns` where the
  signature does not already say it.
- Read [`_agents/conventions.md`](_agents/conventions.md) before changing behaviour, and keep it true.
- Keep "absent scope" and "empty scope" apart wherever a scope is read.
- Dial a server only from inside the queue.
- Prefer an LSP (definitions, references) over grep when navigating.

## Ask first

- A new dependency, or a public API change.
- Anything that moves what a tool is called, or the order of `tools()`: both reach a model's prompt cache.

## Never

- Let a hook be a command. A hook is a tool call, never a command: rows are edited from UIs, and a command
  would make editing the server list the same permission as running anything on the host.
- Split a qualified name on `__`.
- Import `node:` or the SDK at runtime from anything reachable from `src/hooks.ts` or `src/servers.ts`.
- Call `agent-docs`, or anything else a consumer's install lacks, from `prepare` or `build`.
- Hand-edit or commit `llms.txt` or `_agents/docs/exports/`, write the version in prose, or edit the
  version or `CHANGELOG.md`; releases write those.

## Git

Conventional Commits; semantic-release publishes from `main`. Two divergences from the git standard, both
by direction rather than drift: this repo **rebases** feature branches onto `main` before merge, and commits
carry AI attribution trailers.

## Pointers

- [`_agents/domain-model.md`](_agents/domain-model.md): the terms and the entry states.
- [`_agents/conventions.md`](_agents/conventions.md): the invariants and why each holds.
- [`_agents/merged-behaviour.md`](_agents/merged-behaviour.md): where the pool's behaviour came from.

The generic rules (TypeScript, Biome, doc comments, testing, commits and releases) are in the
`cubicecho_typescript` skill, the code rules are in the `coding-standards` skill, and the docs rules are in
the `agent-docs-standards` skill. This file holds only what is true of this repo.
