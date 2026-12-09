# [4.8.0](https://github.com/cubicecho/graphql-mcp/compare/v4.7.0...v4.8.0) (2026-12-09)


### Bug Fixes

* give no example for an empty object nested in more than one list ([cf30b28](https://github.com/cubicecho/graphql-mcp/commit/cf30b285865d6f210cc72f617c6b32937825f5cb))
* list a transforming scalar by the wire value it reads ([550dbf4](https://github.com/cubicecho/graphql-mcp/commit/550dbf4f1391dc91fe9aa016c2ef3d98ad0c7793))
* name the tool when an argument mapper throws without a message ([9a90572](https://github.com/cubicecho/graphql-mcp/commit/9a90572699e74b87dfb0242119d09b5fbd11cb56))


### Features

* add a --structured-content flag to the CLI ([a24b450](https://github.com/cubicecho/graphql-mcp/commit/a24b450a040b493a1736ba9cb9815f5bf338d5ae))
* decide null branches by the enclosing input type with byParent ([5227657](https://github.com/cubicecho/graphql-mcp/commit/5227657ac7308d31db8875519014f85ca62518bc)), closes [#29](https://github.com/cubicecho/graphql-mcp/issues/29)
* derive operation tools' outputSchema from their selection set ([e5d7518](https://github.com/cubicecho/graphql-mcp/commit/e5d75189d77a5fe298fe521adf58b7cc66f6e59a)), closes [#24](https://github.com/cubicecho/graphql-mcp/issues/24)
* key an operation tool's registered data by its root field ([6976873](https://github.com/cubicecho/graphql-mcp/commit/6976873d2bbb246b10689782c1a1a71302de3b86))
* register a deep-nullable result envelope with structuredContent ([a3055ee](https://github.com/cubicecho/graphql-mcp/commit/a3055eeac07f82aeac8b98ba0510784bd8462bfd)), closes [#15](https://github.com/cubicecho/graphql-mcp/issues/15)
* warn when --structured-content is given on the meta surface ([4b5334c](https://github.com/cubicecho/graphql-mcp/commit/4b5334cc21168ecc9d9aa3da652e8168c30f9098))

# [4.7.0](https://github.com/cubicecho/graphql-mcp/compare/v4.6.0...v4.7.0) (2026-12-09)


### Bug Fixes

* read argument defaults the same way on graphql 16 and 17 ([9487086](https://github.com/cubicecho/graphql-mcp/commit/948708681e5fe7cd0b0ac81fa9f4c38e24a06d5d)), closes [#58](https://github.com/cubicecho/graphql-mcp/issues/58)


### Features

* export every tunable in named settings groups ([c357df2](https://github.com/cubicecho/graphql-mcp/commit/c357df2e9e7fa834a0b959da2281f2f1b8edfb04))
* PascalCase members for the closed sets, and SearchHitKind, PaginationStyle and ErrorCode sets ([75f97fd](https://github.com/cubicecho/graphql-mcp/commit/75f97fd2b7f190f89c951d91782a6dbcd1cfcd83))

# [4.6.0](https://github.com/cubicecho/graphql-mcp/compare/v4.5.0...v4.6.0) (2026-12-09)


### Bug Fixes

* hide root fields execute refuses from introspect and search ([8d13b30](https://github.com/cubicecho/graphql-mcp/commit/8d13b30a6496f433484226cbc8bacf8e1bac1699))
* name the endpoint or file loadSchema could not parse ([1cf4510](https://github.com/cubicecho/graphql-mcp/commit/1cf4510d32e338ce51588af04afcf2a055472a13))
* prefix the mismatched search index error and say how to fix it ([4420b53](https://github.com/cubicecho/graphql-mcp/commit/4420b534d9eeae479196d539384b277136c1eb57))
* refuse two operations that case to the same tool name ([0afebf7](https://github.com/cubicecho/graphql-mcp/commit/0afebf71a3991c9f6d68ee68daeb1183f4c77fe8))
* report CLI shutdown failures and later server errors ([0eaa2e8](https://github.com/cubicecho/graphql-mcp/commit/0eaa2e87d075503073ee4cf3d210cb74c872e6e4))


### Features

* time limits and cancellation for calls to a GraphQL endpoint ([1c82da2](https://github.com/cubicecho/graphql-mcp/commit/1c82da2310e6bca72a5ba9c6421329ab93572d80))

# [4.5.0](https://github.com/cubicecho/graphql-mcp/compare/v4.4.0...v4.5.0) (2026-12-08)


### Features

* add a graphql-mcp command that serves any GraphQL endpoint ([000d365](https://github.com/cubicecho/graphql-mcp/commit/000d3655f9c1b03dd6f7f6b72a10c95c36a627e8)), closes [#50](https://github.com/cubicecho/graphql-mcp/issues/50)
* export loadSchema, which reads a schema from an endpoint or a file ([2b2055f](https://github.com/cubicecho/graphql-mcp/commit/2b2055ffab75c13cd2df6ba389b4bfbc00537be8))

# [4.4.0](https://github.com/cubicecho/graphql-mcp/compare/v4.3.0...v4.4.0) (2026-12-08)


### Features

* attach the involved types' SDL to validation errors ([4931192](https://github.com/cubicecho/graphql-mcp/commit/4931192d0bd0f495af67e2c02e9ce8fb56fc6c69)), closes [#52](https://github.com/cubicecho/graphql-mcp/issues/52)

# [4.3.0](https://github.com/cubicecho/graphql-mcp/compare/v4.2.0...v4.3.0) (2026-12-08)


### Bug Fixes

* read argument defaults the way graphql 17 stores them ([02e3667](https://github.com/cubicecho/graphql-mcp/commit/02e36672dbb1d297b93463431902e77cb41aa0d3))
* show argument defaults in the introspect overview ([e2a4033](https://github.com/cubicecho/graphql-mcp/commit/e2a40336e5b07d07a57ddef73ac8ad4ff58d11f2))
* write introspected argument defaults as GraphQL literals ([4d65ac7](https://github.com/cubicecho/graphql-mcp/commit/4d65ac7cd4a6b4b269a23287d7fd95e45379c783))


### Features

* answer graphql_search with validated example documents ([ea7ad6c](https://github.com/cubicecho/graphql-mcp/commit/ea7ad6c049d1771daedfdfa816472f832909cdbf)), closes [#51](https://github.com/cubicecho/graphql-mcp/issues/51)
* export the types a search hit refers to ([a82434f](https://github.com/cubicecho/graphql-mcp/commit/a82434f27b84740534d37e285cac7b9678722e7b))
* index arguments, input fields and enum values in search ([3b4f8b1](https://github.com/cubicecho/graphql-mcp/commit/3b4f8b194006aa7b79d768f65be8564596fb9ae1))
* introspect depth ([f86ee66](https://github.com/cubicecho/graphql-mcp/commit/f86ee6602c2cb3022c47a6c60ceb52cccc19d14f))
* print tool results as compact JSON ([74bbfa3](https://github.com/cubicecho/graphql-mcp/commit/74bbfa3cd56e9d102f3b2dbd2ef6c720157e48fb))
* ranked multi-term graphql_search ([2e1f665](https://github.com/cubicecho/graphql-mcp/commit/2e1f665c313a17ea6dd79d0af4d0be88c464e790))
* return 10 search lines by default ([fb50b78](https://github.com/cubicecho/graphql-mcp/commit/fb50b78fc923051f8f787b61bf695c5564fe1ecd))

# [4.2.0](https://github.com/cubicecho/graphql-mcp/compare/v4.1.0...v4.2.0) (2026-12-06)


### Features

* select each implementation's fields for an interface ([127ce37](https://github.com/cubicecho/graphql-mcp/commit/127ce37205ca4e30a49f5af379fe10652a68c3d4)), closes [#11](https://github.com/cubicecho/graphql-mcp/issues/11)

# [4.1.0](https://github.com/cubicecho/graphql-mcp/compare/v4.0.2...v4.1.0) (2026-12-06)


### Bug Fixes

* select fields whose required argument has a default on graphql 17 ([1beec93](https://github.com/cubicecho/graphql-mcp/commit/1beec93828fddaa8772c2f7c15c51a903b042a48))


### Features

* name fields skipped for required arguments in tool descriptions ([0146f24](https://github.com/cubicecho/graphql-mcp/commit/0146f24732b1641f5ab9749c32ef19d8e0a8b1e0)), closes [#12](https://github.com/cubicecho/graphql-mcp/issues/12)

## [4.0.2](https://github.com/cubicecho/graphql-mcp/compare/v4.0.1...v4.0.2) (2026-12-06)


### Bug Fixes

* answer a throwing context factory with the result envelope ([518e7bd](https://github.com/cubicecho/graphql-mcp/commit/518e7bd73eb3b2d40e7e80a1f18cb765876e806b)), closes [#39](https://github.com/cubicecho/graphql-mcp/issues/39)
* refuse filtered and hidden fields in graphql_execute ([209a330](https://github.com/cubicecho/graphql-mcp/commit/209a3301ccc14064a892e1827e67be9515997e2c)), closes [#37](https://github.com/cubicecho/graphql-mcp/issues/37)

## [4.0.1](https://github.com/cubicecho/graphql-mcp/compare/v4.0.0...v4.0.1) (2026-12-06)


### Bug Fixes

* ship MIGRATING-4.md in the package ([de4c645](https://github.com/cubicecho/graphql-mcp/commit/de4c645b9a78b785e230846d5bc3d1e84a312c73))

# [4.0.0](https://github.com/cubicecho/graphql-mcp/compare/v3.2.0...v4.0.0) (2026-12-04)


* feat!: serve through @cubicecho/mcp-host on MCP SDK 2 ([a12187c](https://github.com/cubicecho/graphql-mcp/commit/a12187c84957163e5e03fd68b10e4d05038cb8ab))


### BREAKING CHANGES

* peers are now @cubicecho/mcp-host ^1,
@modelcontextprotocol/server ^2.4 and zod ^4.2; @modelcontextprotocol/sdk
is dropped. The sessions option, SessionStore, MemorySessionDirectory,
MemoryEventStore and the other session and replay exports, SESSION_DEFAULTS,
REPLAY_DEFAULTS, LISTING_DEFAULTS and connectServer are removed. The SDK's
per-call context is SDK 2's ServerContext, a no-input custom tool is called
as (args, extra), and a call to an unknown tool is a protocol error. See
MIGRATING-4.md.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>

# [3.2.0](https://github.com/cubicecho/graphql-mcp/compare/v3.1.0...v3.2.0) (2026-11-30)


### Features

* ship agent docs in the package ([83b9e72](https://github.com/cubicecho/graphql-mcp/commit/83b9e7208db3cfee05552307e2f0ada876106187))

# [3.1.0](https://github.com/cubicecho/graphql-mcp/compare/v3.0.0...v3.1.0) (2026-11-11)


### Features

* choose the tool set per request in the HTTP handlers ([0d6b110](https://github.com/cubicecho/graphql-mcp/commit/0d6b110f0a7e8067979f1ed64100b80e5c65de15)), closes [#32](https://github.com/cubicecho/graphql-mcp/issues/32)

# [3.0.0](https://github.com/cubicecho/graphql-mcp/compare/v2.11.0...v3.0.0) (2026-10-08)


* feat!: group the defaults into frozen objects ([054db67](https://github.com/cubicecho/graphql-mcp/commit/054db67d8a4b61e81918e85e4753923f5e40555a))
* feat!: registerGraphqlTools takes an options object ([cff1eed](https://github.com/cubicecho/graphql-mcp/commit/cff1eed0ef77a36de9419336e7cc51b553d722ee))


### BREAKING CHANGES

* six exported constants are renamed.
`DEFAULT_MAX_CHARS` is `RESULT_DEFAULTS.maxChars`.
`DEFAULT_MAX_EVENTS_PER_STREAM` is `REPLAY_DEFAULTS.maxEventsPerStream`.
`DEFAULT_MAX_STREAMS` is `REPLAY_DEFAULTS.maxStreams`.
`DEFAULT_CLAIM_TTL_MS` is `SESSION_DEFAULTS.claimTtlMs`.
`DEFAULT_IDLE_TIMEOUT_MS` is `SESSION_DEFAULTS.idleTimeoutMs`.
`DEFAULT_MAX_SESSIONS` is `SESSION_DEFAULTS.maxSessions`.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
* `registerGraphqlTools` takes the server and one options
object. Change `registerGraphqlTools(server, descriptors, executor, context,
maxChars)` to `registerGraphqlTools(server, { descriptors, executor, context,
maxChars })`.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>

# [2.11.0](https://github.com/cubicecho/graphql-mcp/compare/v2.10.4...v2.11.0) (2026-10-08)


### Features

* export the closed option sets as named objects ([dc36a9a](https://github.com/cubicecho/graphql-mcp/commit/dc36a9a4ede65163e6542d74bb6ca0e9cd9ff8e8))

## [2.10.4](https://github.com/cubicecho/graphql-mcp/compare/v2.10.3...v2.10.4) (2026-10-07)


### Bug Fixes

* a close hook that throws no longer breaks stateless teardown ([0ad18fc](https://github.com/cubicecho/graphql-mcp/commit/0ad18fc14c4fef6dbdef81046c0c0c0ef301d592))

## [2.10.3](https://github.com/cubicecho/graphql-mcp/compare/v2.10.2...v2.10.3) (2026-10-07)


### Bug Fixes

* **executor:** report a 200 body that is not a GraphQL response ([5f4059b](https://github.com/cubicecho/graphql-mcp/commit/5f4059baa7b04fbcb041fc6c163d5db31db96a05))

## [2.10.2](https://github.com/cubicecho/graphql-mcp/compare/v2.10.1...v2.10.2) (2026-10-07)


### Bug Fixes

* give every caught error a readable message ([f901a94](https://github.com/cubicecho/graphql-mcp/commit/f901a94bd2fd83dd0c7412b2f6cf4f6058713752))

## [2.10.1](https://github.com/cubicecho/graphql-mcp/compare/v2.10.0...v2.10.1) (2026-10-07)


### Bug Fixes

* **sessions:** swallow a failing directory claim ([7748f55](https://github.com/cubicecho/graphql-mcp/commit/7748f5528e89f9e996836ee63ce03b7729c34c54))

# [2.10.0](https://github.com/cubicecho/graphql-mcp/compare/v2.9.0...v2.10.0) (2026-09-03)


### Features

* **schema:** allow nullBranches to be keyed per input type ([04dc8f8](https://github.com/cubicecho/graphql-mcp/commit/04dc8f81e8530644ed95c8d8d3034f7ff906217b)), closes [#22](https://github.com/cubicecho/graphql-mcp/issues/22) [#23](https://github.com/cubicecho/graphql-mcp/issues/23)

# [2.9.0](https://github.com/cubicecho/graphql-mcp/compare/v2.8.0...v2.9.0) (2026-09-03)


### Features

* **schema:** add inputField to prune input object fields ([1b4480c](https://github.com/cubicecho/graphql-mcp/commit/1b4480cfe3d045e4f43504e886a3c6eeffa2ad66)), closes [#28](https://github.com/cubicecho/graphql-mcp/issues/28)

# [2.8.0](https://github.com/cubicecho/graphql-mcp/compare/v2.7.0...v2.8.0) (2026-09-03)


### Bug Fixes

* **argExample:** drop the all-optional fallback when it renders a scalar ([5715f61](https://github.com/cubicecho/graphql-mcp/commit/5715f61e001ff50d78c8942e571fd61bdc146635)), closes [#26](https://github.com/cubicecho/graphql-mcp/issues/26)


### Features

* **tools:** let toolName decline, and export applyNameCase ([d3b6338](https://github.com/cubicecho/graphql-mcp/commit/d3b63380e2249040c6ecc100c6afa49f1b09621a)), closes [#27](https://github.com/cubicecho/graphql-mcp/issues/27)

# [2.7.0](https://github.com/cubicecho/graphql-mcp/compare/v2.6.0...v2.7.0) (2026-09-02)


### Features

* **operations:** build tools from hand-written GraphQL documents ([555b8f4](https://github.com/cubicecho/graphql-mcp/commit/555b8f4939ff21c0587880180be2db779707f4f1)), closes [#15](https://github.com/cubicecho/graphql-mcp/issues/15) [#21](https://github.com/cubicecho/graphql-mcp/issues/21)
* **server:** add the operations option ([cf6da4b](https://github.com/cubicecho/graphql-mcp/commit/cf6da4b8eb6148a45aa56f29ccb72d7a445cdaa7)), closes [#21](https://github.com/cubicecho/graphql-mcp/issues/21) [#21](https://github.com/cubicecho/graphql-mcp/issues/21)

# [2.6.0](https://github.com/cubicecho/graphql-mcp/compare/v2.5.1...v2.6.0) (2026-09-02)


### Features

* add mapArgs, rewriting a generated tool's argument shape ([d038aef](https://github.com/cubicecho/graphql-mcp/commit/d038aefd1701559e074df56d87c272e4ca0b482b)), closes [#21](https://github.com/cubicecho/graphql-mcp/issues/21)
* **meta:** show an input type's shape example under introspect ([4c64895](https://github.com/cubicecho/graphql-mcp/commit/4c6489504da88e868de2619b6a590b0c9fb66e67))
* **server:** add decorateServer for prompts, resources, and the rest of the SDK ([552a947](https://github.com/cubicecho/graphql-mcp/commit/552a947786b21384ce8065220c9e4bbe6b1c44a6)), closes [#20](https://github.com/cubicecho/graphql-mcp/issues/20)
* **tools:** make nullBranches a per-field decision ([df30d5f](https://github.com/cubicecho/graphql-mcp/commit/df30d5ff6b1c23b1cd42cbfa9c28d65daaf7e617)), closes [#22](https://github.com/cubicecho/graphql-mcp/issues/22)
* **tools:** show a literal argument-shape example in descriptions ([1b09f17](https://github.com/cubicecho/graphql-mcp/commit/1b09f17f8133b5d2b5762f79543a9f551920f835)), closes [#21](https://github.com/cubicecho/graphql-mcp/issues/21) [#21](https://github.com/cubicecho/graphql-mcp/issues/21)

## [2.5.1](https://github.com/cubicecho/graphql-mcp/compare/v2.5.0...v2.5.1) (2026-09-02)


### Bug Fixes

* **server:** default a prompts/get with no arguments to {} ([ca5b2fd](https://github.com/cubicecho/graphql-mcp/commit/ca5b2fdcbe6c1eaad1805dfada264e52723e2d62))

# [2.5.0](https://github.com/cubicecho/graphql-mcp/compare/v2.4.0...v2.5.0) (2026-09-01)


### Features

* **sessions:** report session ownership across instances ([40bf31b](https://github.com/cubicecho/graphql-mcp/commit/40bf31b784aa6a20c70cc51480b2a0d68836ab85)), closes [#10](https://github.com/cubicecho/graphql-mcp/issues/10)

# [2.4.0](https://github.com/cubicecho/graphql-mcp/compare/v2.3.0...v2.4.0) (2026-09-01)


### Features

* **sessions:** buffer SSE events so a dropped stream can resume ([7f5f9b2](https://github.com/cubicecho/graphql-mcp/commit/7f5f9b26d387ab86d57f907bb1ce6a6c96d66e7a)), closes [#9](https://github.com/cubicecho/graphql-mcp/issues/9)

# [2.3.0](https://github.com/cubicecho/graphql-mcp/compare/v2.2.1...v2.3.0) (2026-09-01)


### Features

* **tools:** make selectionDepth a per-field decision ([76b8a0b](https://github.com/cubicecho/graphql-mcp/commit/76b8a0bd7b2cf4e8eace735e2ee7d4c6dc0635d8)), closes [#18](https://github.com/cubicecho/graphql-mcp/issues/18)
* **tools:** opt into deriving mutation write hints from field names ([326acbe](https://github.com/cubicecho/graphql-mcp/commit/326acbefa55240a0e35c28d5b5d0c2615d719930)), closes [#19](https://github.com/cubicecho/graphql-mcp/issues/19)

## [2.2.1](https://github.com/cubicecho/graphql-mcp/compare/v2.2.0...v2.2.1) (2026-09-01)


### Bug Fixes

* **server:** answer a malformed call in the JSON envelope ([3e4706e](https://github.com/cubicecho/graphql-mcp/commit/3e4706e57b120f8a623563365b32539322795bdf)), closes [#17](https://github.com/cubicecho/graphql-mcp/issues/17)


### Performance Improvements

* **server:** render the tool listing once per server factory ([535c006](https://github.com/cubicecho/graphql-mcp/commit/535c00644794bf4bf7f5810343ae44b0341b0d2e)), closes [#16](https://github.com/cubicecho/graphql-mcp/issues/16)

# [2.2.0](https://github.com/cubicecho/graphql-mcp/compare/v2.1.0...v2.2.0) (2026-09-01)


### Features

* advertise argument defaults in the JSON Schema without applying them ([5b7f87c](https://github.com/cubicecho/graphql-mcp/commit/5b7f87c74c9a86bee22644ee4a8db8ded3bafe34)), closes [#13](https://github.com/cubicecho/graphql-mcp/issues/13)

# [2.1.0](https://github.com/cubicecho/graphql-mcp/compare/v2.0.2...v2.1.0) (2026-09-01)


### Features

* add nullBranches to drop redundant null branches from input schemas ([4daab91](https://github.com/cubicecho/graphql-mcp/commit/4daab91a4c0eda20ac47f1a54e3ef308d00519e8)), closes [#8](https://github.com/cubicecho/graphql-mcp/issues/8)

## [2.0.2](https://github.com/cubicecho/graphql-mcp/compare/v2.0.1...v2.0.2) (2026-09-01)


### Bug Fixes

* clamp oversized results structurally so the body stays parseable JSON ([5c9ec27](https://github.com/cubicecho/graphql-mcp/commit/5c9ec279b0afa8e9b4db4d6c1da2801bbd0f21ad)), closes [#6](https://github.com/cubicecho/graphql-mcp/issues/6) [#7](https://github.com/cubicecho/graphql-mcp/issues/7)

## [2.0.1](https://github.com/cubicecho/graphql-mcp/compare/v2.0.0...v2.0.1) (2026-09-01)


### Bug Fixes

* name hoisted input types after their GraphQL type ([bd30626](https://github.com/cubicecho/graphql-mcp/commit/bd3062634f2dafb40c6bf407dffe6618b1efbfe2)), closes [#4](https://github.com/cubicecho/graphql-mcp/issues/4)

# [2.0.0](https://github.com/cubicecho/graphql-mcp/compare/v1.0.2...v2.0.0) (2026-09-01)


* feat!: make zod a peer dependency spanning v3 and v4 ([3a440c7](https://github.com/cubicecho/graphql-mcp/commit/3a440c7a0629ce97fa5d992403804ba3d3d0d129)), closes [#3](https://github.com/cubicecho/graphql-mcp/issues/3)


### BREAKING CHANGES

* zod is now a peer dependency instead of a bundled one.
Install it alongside this package: `npm install zod`. Any version in
`^3.25 || ^4.0` works. Consumers who already depend on zod directly — which
is most, since the `scalars` option takes zod schemas — need no change beyond
having it in their own package.json.

## [1.0.2](https://github.com/cubicecho/graphql-mcp/compare/v1.0.1...v1.0.2) (2026-09-01)


### Bug Fixes

* reject unknown input fields instead of silently dropping them ([015bb2b](https://github.com/cubicecho/graphql-mcp/commit/015bb2bc91146097d503c1d115bf50946c926af9)), closes [#2](https://github.com/cubicecho/graphql-mcp/issues/2)

## [1.0.1](https://github.com/cubicecho/graphql-mcp/compare/v1.0.0...v1.0.1) (2026-09-01)


### Bug Fixes

* answer a tools/call that omits its arguments ([8b70d8a](https://github.com/cubicecho/graphql-mcp/commit/8b70d8a5f90db039726b4ac9ea816866ca4f8528))
* build each input type once so tool schemas stay readable ([1f03252](https://github.com/cubicecho/graphql-mcp/commit/1f0325207a5a3e3bc88c0cc0a3383958e1321ee4))

# [1.0.0](https://github.com/cubicecho/graphql-mcp/compare/v0.2.1...v1.0.0) (2026-09-01)


* feat(tools)!: name generated tools in snake_case ([bb7ff8c](https://github.com/cubicecho/graphql-mcp/commit/bb7ff8c17fc3a9e87bcd15161584b30a004760ad))


### BREAKING CHANGES

* generated tool names are now snake_case. A client or prompt
pinned to `createTodo` must call `create_todo`, or pass
`nameCase: 'preserve'` to keep field names verbatim.

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_018oYxVnQ6d7DuVwajtmuGqT

## [0.2.1](https://github.com/cubicecho/graphql-mcp/compare/v0.2.0...v0.2.1) (2026-08-31)


### Bug Fixes

* attach the noExplicitAny suppression to the line it covers ([356a293](https://github.com/cubicecho/graphql-mcp/commit/356a293618548cade915c10b41037e881283978f))

# [0.2.0](https://github.com/cubicecho/graphql-mcp/compare/v0.1.1...v0.2.0) (2026-08-31)


### Bug Fixes

* advertise the real package version, not a hardcoded 0.1.0 ([92a4d04](https://github.com/cubicecho/graphql-mcp/commit/92a4d0440846ff6603560c7ef2b592d3d932f08d))
* drop empty error containers from the result envelope ([9090db7](https://github.com/cubicecho/graphql-mcp/commit/9090db7dca260fc903f75c8dd5768e6c4a7674c3))
* harden decorate merge and make empty include fail closed ([986cf88](https://github.com/cubicecho/graphql-mcp/commit/986cf88d11dc625dea6b73a263c07cc661df80dd))
* keep the JSON result contract when the executor throws ([6fe5285](https://github.com/cubicecho/graphql-mcp/commit/6fe52856dfbec367c26f2583e5bb271781585dc3))
* mark deprecated fields in the graphql_introspect overview ([46168dc](https://github.com/cubicecho/graphql-mcp/commit/46168dcf6ec2f8c99312a5fe451e5f209afb4d73))
* model recursive GraphQL inputs with z.lazy instead of overflowing ([72b76e6](https://github.com/cubicecho/graphql-mcp/commit/72b76e680080bcccf24548c3735e1838eda23566))
* stop flagging partial GraphQL results as failed tool calls ([baf0349](https://github.com/cubicecho/graphql-mcp/commit/baf0349667d07e6462b315b0f3bb271edc7acc27))


### Features

* add createFetchHandler for Request/Response runtimes ([92a360b](https://github.com/cubicecho/graphql-mcp/commit/92a360b57f402c8f49da53a3265d2fa19de6a67c))
* add opt-in stateful sessions to createHttpHandler ([1c0fdab](https://github.com/cubicecho/graphql-mcp/commit/1c0fdab2fe0298e970e2a173679b2245e1bf5186))
* add rule filtering, schema extensions, and tool decoration ([1e7dece](https://github.com/cubicecho/graphql-mcp/commit/1e7dece4e569a5e0ff3ea8d5c82ad470f1e3c4ee))
* add scalar mapping, meta tools, and types-only schemas ([b832733](https://github.com/cubicecho/graphql-mcp/commit/b832733f816a3f4131d44ac3430c2101397c604b))
* derive a result schema for each tool from its return type ([8757469](https://github.com/cubicecho/graphql-mcp/commit/87574699e220cac74e99d03fde5675e15c9d0a25))
* export the result helpers so custom tools share the envelope ([e5ff75a](https://github.com/cubicecho/graphql-mcp/commit/e5ff75adaabe485ada183a57a2343a86742a25fa))
* name the paging argument when a result is truncated ([d51f22f](https://github.com/cubicecho/graphql-mcp/commit/d51f22facd23f76bb216f39a7a21d5e68bddc1ec))
* state each tool's returned selection in its description ([b131500](https://github.com/cubicecho/graphql-mcp/commit/b13150023ff757c3ba3a030b7618366be19fa33c))
* surface deprecations, argument defaults, and scalar docs to agents ([3d8b527](https://github.com/cubicecho/graphql-mcp/commit/3d8b5275c11ebeee05ec03eff4ffafd194ca0a43))

## [0.1.1](https://github.com/cubicecho/graphql-mcp/compare/v0.1.0...v0.1.1) (2026-06-26)


### Bug Fixes

* align node floor with docs and bump CI to newest node ([c4c502f](https://github.com/cubicecho/graphql-mcp/commit/c4c502f0e36a2ac13b61367d9f71d70a6344b9bb))
* repair package publish metadata and release pipeline ([d1b1ea8](https://github.com/cubicecho/graphql-mcp/commit/d1b1ea8d1fbb444be3c23da3fedfa6e0613d211e))
