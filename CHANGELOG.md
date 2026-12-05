# [5.1.0](https://github.com/cubicecho/agent-mcp-pool/compare/v5.0.0...v5.1.0) (2026-12-05)


### Features

* name a call's session to servers that ask for it ([1676690](https://github.com/cubicecho/agent-mcp-pool/commit/167669065db0b0d91b28c6f4c5eb90f95dab5feb)), closes [cubicecho/mcp#3](https://github.com/cubicecho/mcp/issues/3)

# [5.0.0](https://github.com/cubicecho/agent-mcp-pool/compare/v4.2.0...v5.0.0) (2026-12-04)


* feat!: move to the v2 MCP client SDK, negotiating the protocol era ([bc91da5](https://github.com/cubicecho/agent-mcp-pool/commit/bc91da5558cce007d088b7b464ea923b6d728c85))


### BREAKING CHANGES

* the peer dependency is @modelcontextprotocol/client ^2.4.0
instead of @modelcontextprotocol/sdk, so client() and use() hand back a v2
Client (ProtocolError/SdkError, SdkHttpError.status, string request methods).
echoServer() returns an EchoServer rather than an SDK Server. sessionLost()
takes the era. See _agents/docs/migrating-to-5.md.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>

# [4.2.0](https://github.com/cubicecho/agent-mcp-pool/compare/v4.1.1...v4.2.0) (2026-12-04)


### Features

* add ChildTransport, a stdio transport with an exact environment and a graceful stop ([d9152f0](https://github.com/cubicecho/agent-mcp-pool/commit/d9152f07ee82bf2c5c862cbfd559946dde33ff39)), closes [#141](https://github.com/cubicecho/agent-mcp-pool/issues/141)
* add isToolError and a fallback for resultText ([bb9eed0](https://github.com/cubicecho/agent-mcp-pool/commit/bb9eed0b4615d571d4fb10a5eea935d10e1be41b)), closes [#142](https://github.com/cubicecho/agent-mcp-pool/issues/142)
* add splitQualified and isJoinableSlug, and export qualify and SEPARATOR ([baffc9c](https://github.com/cubicecho/agent-mcp-pool/commit/baffc9cd3ba7d7b4f86e11f8dd876bf3e7aa7405)), closes [#143](https://github.com/cubicecho/agent-mcp-pool/issues/143)
* pause a call's clock for its questions, bound their wait, and reuse a repeated question's answer ([2595853](https://github.com/cubicecho/agent-mcp-pool/commit/25958535fe7b4231bb8c866cfc41a23aac4109e0)), closes [#140](https://github.com/cubicecho/agent-mcp-pool/issues/140)

## [4.1.1](https://github.com/cubicecho/agent-mcp-pool/compare/v4.1.0...v4.1.1) (2026-12-01)


### Bug Fixes

* refuse a string as a scope ([3d8cf77](https://github.com/cubicecho/agent-mcp-pool/commit/3d8cf77c3d95a3c3e3ac7ed2d3aa6b0cc7e7413b)), closes [#138](https://github.com/cubicecho/agent-mcp-pool/issues/138)

# [4.1.0](https://github.com/cubicecho/agent-mcp-pool/compare/v4.0.1...v4.1.0) (2026-11-30)


### Features

* ship agent docs in the package ([0a12144](https://github.com/cubicecho/agent-mcp-pool/commit/0a1214429c8ac8c45dab330acebd0bc7a089c765))

## [4.0.1](https://github.com/cubicecho/agent-mcp-pool/compare/v4.0.0...v4.0.1) (2026-11-20)


### Bug Fixes

* **hooks:** write hook context as fenced hook_context blocks ([e230caf](https://github.com/cubicecho/agent-mcp-pool/commit/e230cafb1d8711ca6ceb5060a756cbdee5b39102))

# [4.0.0](https://github.com/cubicecho/agent-mcp-pool/compare/v3.16.2...v4.0.0) (2026-11-19)


* feat!: name the hook events beforeExchange and afterExchange ([5a18d8d](https://github.com/cubicecho/agent-mcp-pool/commit/5a18d8df0f62b8e76187f790b5e4c54463e939e5))


### BREAKING CHANGES

* HookEvent's `beforeTurn` and `afterTurn` are now
`beforeExchange` and `afterExchange`, with no aliases. A hook row whose `on`
names either old event no longer validates, and `runHooks` called with one
finds no hooks. Rename them in stored rows and calls.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>

## [3.16.2](https://github.com/cubicecho/agent-mcp-pool/compare/v3.16.1...v3.16.2) (2026-11-11)


### Bug Fixes

* report a request stopped by its signal as aborted, not timeout ([301f6cd](https://github.com/cubicecho/agent-mcp-pool/commit/301f6cdb38720e281dc09b48a4f5d7f88b330309)), closes [#122](https://github.com/cubicecho/agent-mcp-pool/issues/122)

## [3.16.1](https://github.com/cubicecho/agent-mcp-pool/compare/v3.16.0...v3.16.1) (2026-11-11)


### Bug Fixes

* list tools only from a server whose handshake declared them ([61605eb](https://github.com/cubicecho/agent-mcp-pool/commit/61605eb81c028ce8208f9d7e5ce18a0c83b43cce)), closes [#121](https://github.com/cubicecho/agent-mcp-pool/issues/121)

# [3.16.0](https://github.com/cubicecho/agent-mcp-pool/compare/v3.15.0...v3.16.0) (2026-11-11)


### Features

* add pool.hookRunner(), a scoped HookRunner for agent-core ([2394f78](https://github.com/cubicecho/agent-mcp-pool/commit/2394f786eda21297cb0968ba3c696efb585c4fb7)), closes [#112](https://github.com/cubicecho/agent-mcp-pool/issues/112)

# [3.15.0](https://github.com/cubicecho/agent-mcp-pool/compare/v3.14.0...v3.15.0) (2026-11-11)


### Features

* renew stale state with refreshMs, a liveness ping and maxConnectionAgeMs ([dfd368b](https://github.com/cubicecho/agent-mcp-pool/commit/dfd368bbe79f29343819f19aa690cc7b8215e791)), closes [#111](https://github.com/cubicecho/agent-mcp-pool/issues/111)

# [3.14.0](https://github.com/cubicecho/agent-mcp-pool/compare/v3.13.0...v3.14.0) (2026-11-11)


### Features

* route an elicitation to the call that caused it ([24fc4c6](https://github.com/cubicecho/agent-mcp-pool/commit/24fc4c66e0112f975fc2bd14f5b3ef50ad1ede27)), closes [#110](https://github.com/cubicecho/agent-mcp-pool/issues/110)

# [3.13.0](https://github.com/cubicecho/agent-mcp-pool/compare/v3.12.0...v3.13.0) (2026-11-10)


### Features

* relay a server's log to the call it belongs to, and set a level per row ([f309189](https://github.com/cubicecho/agent-mcp-pool/commit/f30918904a18f9fdbe8a0c09c3445a274cd42abd)), closes [#109](https://github.com/cubicecho/agent-mcp-pool/issues/109)

# [3.12.0](https://github.com/cubicecho/agent-mcp-pool/compare/v3.11.0...v3.12.0) (2026-11-10)


### Features

* list, expand and read prompts and resources through the pool ([c6f8b71](https://github.com/cubicecho/agent-mcp-pool/commit/c6f8b715e49d1d8b9c89467eee316117cc17cf09)), closes [#108](https://github.com/cubicecho/agent-mcp-pool/issues/108)

# [3.11.0](https://github.com/cubicecho/agent-mcp-pool/compare/v3.10.0...v3.11.0) (2026-11-10)


### Features

* carry each server's instructions on its catalog() entry ([103584a](https://github.com/cubicecho/agent-mcp-pool/commit/103584ac1e011eeac29e8a4bf38d430d6da9ecec)), closes [#107](https://github.com/cubicecho/agent-mcp-pool/issues/107)

# [3.10.0](https://github.com/cubicecho/agent-mcp-pool/compare/v3.9.0...v3.10.0) (2026-11-10)


### Features

* toolSafety() and readsOnly() read trusted annotations for a host ([1697fce](https://github.com/cubicecho/agent-mcp-pool/commit/1697fceda2f443724f6e7351ebacf8acc31258cd)), closes [#106](https://github.com/cubicecho/agent-mcp-pool/issues/106)

# [3.9.0](https://github.com/cubicecho/agent-mcp-pool/compare/v3.8.0...v3.9.0) (2026-11-10)


### Features

* links: true answers call() with { text, links } ([3a2158a](https://github.com/cubicecho/agent-mcp-pool/commit/3a2158a5c8f3dc71e425c625927d390d85730bf8)), closes [#105](https://github.com/cubicecho/agent-mcp-pool/issues/105)

# [3.8.0](https://github.com/cubicecho/agent-mcp-pool/compare/v3.7.0...v3.8.0) (2026-10-20)


### Features

* authProvider on http servers, for MCP servers that want an OAuth login ([b42d3fb](https://github.com/cubicecho/agent-mcp-pool/commit/b42d3fb43b8d6c18fbcf01fc5cc5b35812077abe))

# [3.7.0](https://github.com/cubicecho/agent-mcp-pool/compare/v3.6.1...v3.7.0) (2026-10-06)


### Features

* answer a repeated read-only call from memory ([3436832](https://github.com/cubicecho/agent-mcp-pool/commit/34368329f0e17a9b35539507cf0ed0dddc6a7787)), closes [#91](https://github.com/cubicecho/agent-mcp-pool/issues/91)
* keep a cold server's last-known tools on offer ([640061b](https://github.com/cubicecho/agent-mcp-pool/commit/640061b1066a3b960aaa9953cb9b7b71a7e2c12b)), closes [#87](https://github.com/cubicecho/agent-mcp-pool/issues/87)
* list a server's tools again when it says they changed ([84c18e2](https://github.com/cubicecho/agent-mcp-pool/commit/84c18e2bba8681aa1910d79e91c74bc6afb86305)), closes [#78](https://github.com/cubicecho/agent-mcp-pool/issues/78)
* search the catalogue, name what loads first, and weigh a tool set ([696cc51](https://github.com/cubicecho/agent-mcp-pool/commit/696cc514f8015fe1077fb5ff3a85b8ba7206c756)), closes [#87](https://github.com/cubicecho/agent-mcp-pool/issues/87)

## [3.6.1](https://github.com/cubicecho/agent-mcp-pool/compare/v3.6.0...v3.6.1) (2026-10-06)


### Bug Fixes

* drop a stopped server's tools before its close, not after ([04a8a71](https://github.com/cubicecho/agent-mcp-pool/commit/04a8a713383e2d629ca3cff5e910d1fbf2985749))
* hear a hook tool that answers with the pool's placeholder text ([e1dd335](https://github.com/cubicecho/agent-mcp-pool/commit/e1dd335823cc13ef7588ade9c05ed43f1e70265e))

# [3.6.0](https://github.com/cubicecho/agent-mcp-pool/compare/v3.5.0...v3.6.0) (2026-10-06)


### Features

* redial an http server that has dropped its session ([115d8b8](https://github.com/cubicecho/agent-mcp-pool/commit/115d8b8bcbb32f675127dcabb93813859a82a7b0))

# [3.5.0](https://github.com/cubicecho/agent-mcp-pool/compare/v3.4.1...v3.5.0) (2026-10-02)


### Features

* keep idle connections to http servers open between tool calls ([5bc27de](https://github.com/cubicecho/agent-mcp-pool/commit/5bc27de2234826166075412fe4bf6ed8629aa5a1))

## [3.4.1](https://github.com/cubicecho/agent-mcp-pool/compare/v3.4.0...v3.4.1) (2026-09-18)


### Bug Fixes

* stop slug collisions shadowing silently and tool names OpenAI refuses ([e2656ac](https://github.com/cubicecho/agent-mcp-pool/commit/e2656acea867da44d232edcdc5d4549257ba7fb4)), closes [#84](https://github.com/cubicecho/agent-mcp-pool/issues/84)

# [3.4.0](https://github.com/cubicecho/agent-mcp-pool/compare/v3.3.0...v3.4.0) (2026-09-17)


### Features

* let a beforeCompact hook veto a compaction ([2318f5c](https://github.com/cubicecho/agent-mcp-pool/commit/2318f5ce29a1dfc788f3f81251f752c67ef88a44))

# [3.3.0](https://github.com/cubicecho/agent-mcp-pool/compare/v3.2.0...v3.3.0) (2026-09-15)


### Features

* browser-safe hooks and servers entries ([bfb00e2](https://github.com/cubicecho/agent-mcp-pool/commit/bfb00e21ff1219a1a038af24f7eafecd2dc6bf44)), closes [#85](https://github.com/cubicecho/agent-mcp-pool/issues/85)

# [3.2.0](https://github.com/cubicecho/agent-mcp-pool/compare/v3.1.0...v3.2.0) (2026-09-15)


### Features

* a transport seam and a published testing entry ([9fa9f93](https://github.com/cubicecho/agent-mcp-pool/commit/9fa9f93cb0f93b2266dc19a28d939dc40884cd73)), closes [#88](https://github.com/cubicecho/agent-mcp-pool/issues/88)
* answer server elicitation through onElicit ([2b63c97](https://github.com/cubicecho/agent-mcp-pool/commit/2b63c973c22a04c35b4cc869b7e6451edba954a8)), closes [#89](https://github.com/cubicecho/agent-mcp-pool/issues/89)
* cap tool results, describe binary blocks, and add a raw call ([94641bb](https://github.com/cubicecho/agent-mcp-pool/commit/94641bb7a68d7d8bd664dd5e3a854fdbecece3ee)), closes [#83](https://github.com/cubicecho/agent-mcp-pool/issues/83)
* carry tool annotations, title and outputSchema through ([9a84f2a](https://github.com/cubicecho/agent-mcp-pool/commit/9a84f2ae7aaab330f16352dc10c830369307ec91)), closes [#81](https://github.com/cubicecho/agent-mcp-pool/issues/81)
* coerce and validate call arguments, and code timeouts ([e6e7a8d](https://github.com/cubicecho/agent-mcp-pool/commit/e6e7a8d9cd95b572d4ce2b34cd614e9a6a5d0bad)), closes [#82](https://github.com/cubicecho/agent-mcp-pool/issues/82)
* report connects, closes and calls through onEvent ([13c9d49](https://github.com/cubicecho/agent-mcp-pool/commit/13c9d49821b07e053d69a9aea6a80144ef46a424)), closes [#86](https://github.com/cubicecho/agent-mcp-pool/issues/86)

# [3.1.0](https://github.com/cubicecho/agent-mcp-pool/compare/v3.0.0...v3.1.0) (2026-09-11)


### Features

* report each hook's injected text in contextBlocks ([4422998](https://github.com/cubicecho/agent-mcp-pool/commit/442299858497b1820a87659333ee0e44233e5879)), closes [#75](https://github.com/cubicecho/agent-mcp-pool/issues/75)

# [3.0.0](https://github.com/cubicecho/agent-mcp-pool/compare/v2.6.0...v3.0.0) (2026-09-11)


* feat!: split McpServerConfig into its stdio and http arms ([39ae1d4](https://github.com/cubicecho/agent-mcp-pool/commit/39ae1d4df95240d2e24cad017c40f92cf1f4b575))


### Bug Fixes

* bound the tools/list walk at a page count ([e34d116](https://github.com/cubicecho/agent-mcp-pool/commit/e34d1163367a2e3f254ccf2de0b0a2c4a4bc8486))
* honour the run's scope, and the name, when waking a server ([6b4b9a3](https://github.com/cubicecho/agent-mcp-pool/commit/6b4b9a388effcd31477b040dc23ee13a55826765))
* keep a server a call reached after its idle timer fired ([9fe6380](https://github.com/cubicecho/agent-mcp-pool/commit/9fe6380d7bd06f901f5fe86724de13757613ce33))
* let a pending reconcile stop holding the process open ([295fff9](https://github.com/cubicecho/agent-mcp-pool/commit/295fff95575ca6e2cdbf9682fb229f1bb3e699e6))


### Features

* bound a tool call ([0892f48](https://github.com/cubicecho/agent-mcp-pool/commit/0892f48cba24c0631d0a12a5061fd01eeea4b84e))
* classify a tool's own error as an McpPoolError ([459041b](https://github.com/cubicecho/agent-mcp-pool/commit/459041bf8086fda1cf48472d8645676d299c6832))
* say which name is which, and stop handing out mutable definitions ([4101732](https://github.com/cubicecho/agent-mcp-pool/commit/41017325bea9915f13aff4908a0ec804ca765b6c))


### BREAKING CHANGES

* a row written as an object *literal* that supplies the other arm's fields
now fails excess-property checking. A row that arrives from a typed variable — a Drizzle
select, a parsed config — is unaffected. The fix is deleting the fields that row's transport
never used.

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_018HWy4K98UGPvsGxvWdbTRs

# [2.6.0](https://github.com/cubicecho/agent-mcp-pool/compare/v2.5.0...v2.6.0) (2026-09-11)


### Features

* run a row's tools as session hooks, and hide tools from the model ([eca2555](https://github.com/cubicecho/agent-mcp-pool/commit/eca25558ba4ca1b3cdc162c4d8e6c01b4a396dc7))

# [2.5.0](https://github.com/cubicecho/agent-mcp-pool/compare/v2.4.4...v2.5.0) (2026-09-08)


### Features

* report a server's instructions and capabilities from state() ([6f7b5f9](https://github.com/cubicecho/agent-mcp-pool/commit/6f7b5f9471727b469405f069c63d94c734f48a18)), closes [#70](https://github.com/cubicecho/agent-mcp-pool/issues/70)

## [2.4.4](https://github.com/cubicecho/agent-mcp-pool/compare/v2.4.3...v2.4.4) (2026-09-08)


### Bug Fixes

* keep the text and uris a tool result carries ([46fea9f](https://github.com/cubicecho/agent-mcp-pool/commit/46fea9fd4bab5be1c506181b572d19314537303c)), closes [#71](https://github.com/cubicecho/agent-mcp-pool/issues/71)

## [2.4.3](https://github.com/cubicecho/agent-mcp-pool/compare/v2.4.2...v2.4.3) (2026-09-07)


### Bug Fixes

* spend one connect timeout across the whole connect ([b79f546](https://github.com/cubicecho/agent-mcp-pool/commit/b79f54602bc9d0c97e8f9bf96bcce53fc5bc6000)), closes [#67](https://github.com/cubicecho/agent-mcp-pool/issues/67)

## [2.4.2](https://github.com/cubicecho/agent-mcp-pool/compare/v2.4.1...v2.4.2) (2026-09-07)


### Bug Fixes

* honour a row's connectTimeoutMs in the free probe ([4f6d8e7](https://github.com/cubicecho/agent-mcp-pool/commit/4f6d8e707d59f758467530ab4fd8a3a4931f9985)), closes [#66](https://github.com/cubicecho/agent-mcp-pool/issues/66)

## [2.4.1](https://github.com/cubicecho/agent-mcp-pool/compare/v2.4.0...v2.4.1) (2026-09-07)


### Bug Fixes

* refuse a reconcile with no configs and no load() ([3288fed](https://github.com/cubicecho/agent-mcp-pool/commit/3288fedb80032db3b97028eae0392df6c9513dbd)), closes [#63](https://github.com/cubicecho/agent-mcp-pool/issues/63)

# [2.4.0](https://github.com/cubicecho/agent-mcp-pool/compare/v2.3.0...v2.4.0) (2026-09-07)


### Features

* resolve connectTimeoutMs per server row ([b831cc3](https://github.com/cubicecho/agent-mcp-pool/commit/b831cc3f2eed1fe252d1c9c3b1c8228d3e00238d)), closes [#62](https://github.com/cubicecho/agent-mcp-pool/issues/62)

# [2.3.0](https://github.com/cubicecho/agent-mcp-pool/compare/v2.2.0...v2.3.0) (2026-09-07)


### Features

* report a real client version in the MCP handshake ([241fa1c](https://github.com/cubicecho/agent-mcp-pool/commit/241fa1cb8272b4c29aac9b11bdd9c6a98bbe97ce)), closes [#60](https://github.com/cubicecho/agent-mcp-pool/issues/60)

# [2.2.0](https://github.com/cubicecho/agent-mcp-pool/compare/v2.1.0...v2.2.0) (2026-09-07)


### Bug Fixes

* dial the server reconnect() names, even under lazy ([c47aa78](https://github.com/cubicecho/agent-mcp-pool/commit/c47aa784b85261e5eb88583730d9e77ef324db5c))


### Features

* add stop(), closing one server and keeping its row ([fe0ac93](https://github.com/cubicecho/agent-mcp-pool/commit/fe0ac93357b1476f9075c9efd38df080264cbd30)), closes [#58](https://github.com/cubicecho/agent-mcp-pool/issues/58)

# [2.1.0](https://github.com/cubicecho/agent-mcp-pool/compare/v2.0.0...v2.1.0) (2026-09-07)


### Features

* let a pool skip the tool listing on connect ([dc9d8ec](https://github.com/cubicecho/agent-mcp-pool/commit/dc9d8ec9fb0601317148882a4c740ebe330fc242)), closes [#56](https://github.com/cubicecho/agent-mcp-pool/issues/56)

# [2.0.0](https://github.com/cubicecho/agent-mcp-pool/compare/v1.0.0...v2.0.0) (2026-09-07)


* feat!: take tools()'s names and scope as one named object ([4ef8103](https://github.com/cubicecho/agent-mcp-pool/commit/4ef8103808082686143472afbb295a4cd721a8f6)), closes [#53](https://github.com/cubicecho/agent-mcp-pool/issues/53)


### BREAKING CHANGES

* `tools()` takes one options object. `tools(names, servers)`
becomes `tools({ names, servers })`; `tools()` with no arguments is unchanged.

# [1.0.0](https://github.com/cubicecho/agent-mcp-pool/compare/v0.10.0...v1.0.0) (2026-09-07)


* feat!: drop openai as a peer dependency ([8139e0a](https://github.com/cubicecho/agent-mcp-pool/commit/8139e0a564340468afe58bcb1f85df7090f618e2)), closes [#48](https://github.com/cubicecho/agent-mcp-pool/issues/48)
* feat!: leave env and headers out of state() ([5bc6385](https://github.com/cubicecho/agent-mcp-pool/commit/5bc63854db4a95e1e29fab503db726783cf636a9)), closes [#52](https://github.com/cubicecho/agent-mcp-pool/issues/52)


### Bug Fixes

* hold the pool's own copy of every configured row ([435c299](https://github.com/cubicecho/agent-mcp-pool/commit/435c299a66ec339aaa80667ba488373c94f16414)), closes [#51](https://github.com/cubicecho/agent-mcp-pool/issues/51)
* read every page of tools/list ([961d073](https://github.com/cubicecho/agent-mcp-pool/commit/961d073f59fa85d438cc76d21522154566ac4a25)), closes [#47](https://github.com/cubicecho/agent-mcp-pool/issues/47)


### Features

* give every refusal from the pool a code ([5335d51](https://github.com/cubicecho/agent-mcp-pool/commit/5335d5102cc209f4dbf68ccd70ad422f905005b7)), closes [#50](https://github.com/cubicecho/agent-mcp-pool/issues/50)
* report the running child's pid and when it started ([a1c6bd9](https://github.com/cubicecho/agent-mcp-pool/commit/a1c6bd9a3455f08e2a85435082daf002c4bd5b1c)), closes [#49](https://github.com/cubicecho/agent-mcp-pool/issues/49)


### BREAKING CHANGES

* `McpServerState.config` is now `McpServerPublicConfig`, whose
`env` and `headers` are absent unless `state({ secrets: true })` is passed.
* `openai` is no longer a peer dependency, so it is no longer
installed alongside this package. A consumer that relied on that must depend on
it directly. The definitions `tools()` returns are unchanged and still
assignable to `OpenAI.ChatCompletionTool`.

# [0.10.0](https://github.com/cubicecho/agent-mcp-pool/compare/v0.9.0...v0.10.0) (2026-09-07)


### Features

* generate llms.txt from the index ([ee6d322](https://github.com/cubicecho/agent-mcp-pool/commit/ee6d32293aad2adadfd67f738156ef2f5f1fea6a)), closes [#45](https://github.com/cubicecho/agent-mcp-pool/issues/45)

# [0.9.0](https://github.com/cubicecho/agent-mcp-pool/compare/v0.8.0...v0.9.0) (2026-09-07)


### Features

* say when a name nothing offers is skipped ([7dd1421](https://github.com/cubicecho/agent-mcp-pool/commit/7dd14211b548b7ed648c3ecb66bedccac0f23758)), closes [#36](https://github.com/cubicecho/agent-mcp-pool/issues/36)

# [0.8.0](https://github.com/cubicecho/agent-mcp-pool/compare/v0.7.2...v0.8.0) (2026-09-07)


### Features

* give a probe a timeout, defaulting to the pool's ([46a449a](https://github.com/cubicecho/agent-mcp-pool/commit/46a449ab1db81720ec5af8a91914f6e87456ff2d)), closes [#34](https://github.com/cubicecho/agent-mcp-pool/issues/34)

## [0.7.2](https://github.com/cubicecho/agent-mcp-pool/compare/v0.7.1...v0.7.2) (2026-09-07)


### Performance Improvements

* wake only the servers that could own the name ([b75d706](https://github.com/cubicecho/agent-mcp-pool/commit/b75d7069b523994c078a8516bb3124987be1e4b7))

## [0.7.1](https://github.com/cubicecho/agent-mcp-pool/compare/v0.7.0...v0.7.1) (2026-09-07)


### Bug Fixes

* close the client when a connect fails after the handshake ([73d0183](https://github.com/cubicecho/agent-mcp-pool/commit/73d018345285534f2b63b595d014b5ff7aa6fd6a)), closes [#22](https://github.com/cubicecho/agent-mcp-pool/issues/22)
* flush waits for the reconcile, not for the flag that one is owed ([12d8a19](https://github.com/cubicecho/agent-mcp-pool/commit/12d8a19f892463a12a16731fdfced026e8cc7061)), closes [#23](https://github.com/cubicecho/agent-mcp-pool/issues/23)

# [0.7.0](https://github.com/cubicecho/agent-mcp-pool/compare/v0.6.0...v0.7.0) (2026-09-07)


### Features

* state() reports the configured row, in the configured order ([47fb97e](https://github.com/cubicecho/agent-mcp-pool/commit/47fb97ec2dc404a8e583e9f9e773cc1e7b82e48c)), closes [#17](https://github.com/cubicecho/agent-mcp-pool/issues/17)

# [0.6.0](https://github.com/cubicecho/agent-mcp-pool/compare/v0.5.0...v0.6.0) (2026-09-07)


### Features

* default a server's slug to its id ([4ec04b7](https://github.com/cubicecho/agent-mcp-pool/commit/4ec04b7159dfd3992844050f457ec2b090203215)), closes [#18](https://github.com/cubicecho/agent-mcp-pool/issues/18)

# [0.5.0](https://github.com/cubicecho/agent-mcp-pool/compare/v0.4.0...v0.5.0) (2026-09-07)


### Features

* make the connection lifecycle a policy — lazy connect, idle reap ([058a23d](https://github.com/cubicecho/agent-mcp-pool/commit/058a23dfd8b5aba0e6454c6c2a1baa9d41137181))

# [0.4.0](https://github.com/cubicecho/agent-mcp-pool/compare/v0.3.0...v0.4.0) (2026-09-07)


### Features

* expose the connected client, past the agent-loop surface ([6dd8bf4](https://github.com/cubicecho/agent-mcp-pool/commit/6dd8bf43caef9dc532c10b733e823b78bce48ab8))

# [0.3.0](https://github.com/cubicecho/agent-mcp-pool/compare/v0.2.1...v0.3.0) (2026-09-07)


### Features

* stdio cwd, and a relay for server notifications ([bf8a5b3](https://github.com/cubicecho/agent-mcp-pool/commit/bf8a5b3252f1341af996aafa23e752dec9156cb9))

## [0.2.1](https://github.com/cubicecho/agent-mcp-pool/compare/v0.2.0...v0.2.1) (2026-09-07)


### Bug Fixes

* keep a ready server with no tools out of the catalogue ([98282ff](https://github.com/cubicecho/agent-mcp-pool/commit/98282ffe6aa16b616a65d0d516bc60ff407a9064))

# [0.2.0](https://github.com/cubicecho/agent-mcp-pool/compare/v0.1.0...v0.2.0) (2026-09-07)


### Bug Fixes

* keep over-long tool names distinct instead of colliding ([d0869ba](https://github.com/cubicecho/agent-mcp-pool/commit/d0869ba4a3a7d5961eeeb7ab669da3c543bef60f)), closes [#5](https://github.com/cubicecho/agent-mcp-pool/issues/5)
* skip the prepare build in trees that cannot build ([ab35618](https://github.com/cubicecho/agent-mcp-pool/commit/ab356188cce35dba55d84e3137a805def4b1d775))


### Features

* let the pool probe, so a consumer names itself once ([9550b4c](https://github.com/cubicecho/agent-mcp-pool/commit/9550b4c0af3b507290b55bc7e962dcfa7545f9d0)), closes [#3](https://github.com/cubicecho/agent-mcp-pool/issues/3)
