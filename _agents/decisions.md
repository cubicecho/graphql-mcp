# Settled decisions

Choices that were reconsidered and kept, so nobody has to argue them again without new evidence.

Deferred work is tracked as [GitHub issues](https://github.com/cubicecho/graphql-mcp/issues), not
in a file — a checklist in the repo goes stale silently, and an issue can be
argued with. `TODO.md` was retired once its contents were filed.

Three entries were *decisions*, not deferred work, so they live here instead.
All have been reconsidered and settled; reopen them only against new evidence.

- **No stdio convenience (`createStdioServer()`).** This package is built to run
  *side-by-side* with a GraphQL server — mounted on a route in the same app, or
  as a process forwarding to a remote endpoint — and both are HTTP shapes.
  Owning a stdio entry point would mean owning a lifecycle (process signals,
  stream teardown) the HTTP path never touches, and a caller who genuinely wants
  stdio passes `createMcpServerFactory` to `@cubicecho/mcp-host`'s `serveStdio` in one
  line; `_agents/docs/transports.md` shows how. Revisit only if the side-by-side model stops being
  the primary one.
- **The meta tools are not memoized, and measurement says they shouldn't be.**
  `graphql_introspect` and `graphql_search` recompute from the schema on every
  call, which looks like an obvious cache. It isn't worth one. On a 2,000-type
  schema the no-argument overview costs 2.6 ms and a full-miss search 3.2 ms; at
  an implausible 5,000 types they are 5.7 ms and 8.6 ms. Both are linear and
  small next to the round trip and the model reading the output. The comparison
  that settles it: in stateless mode `createServerFactory` already hoists the
  schema walk out of the request path, and what remains — minting a server and
  registering its tools — costs **32.7 ms** per request at 2,000 root fields. A
  cache would shave ~3 ms off a 33 ms path, and would have to key on the rule
  matcher as well as the schema (a closure, so identity-keyed) or serve one
  caller's filtered view to another. Complexity and a stale-result bug surface
  for no measurable gain. If this is ever revisited, the per-request server
  minting is the number to attack, not the meta tools — issue #16 did exactly
  that and found the real cost was the SDK's per-request `tools/list` rendering,
  now shared by `handlers.ts`.
  The search index is the exception that fits this: building it costs 50–100 ms,
  twenty times a search, so `prepareServer` builds it once beside the descriptors.
  It is built eagerly from the schema alone and filtered by the rules at search
  time, so it has neither a cache key nor one caller's view to leak.
- **Subscriptions are ignored.** MCP has no streaming-subscription tool shape, so
  there is nothing to project a `Subscription` field *onto* — a tool that can
  only ever return one event misrepresents what the field does. They are dropped
  from tool generation and the `execute` meta tool refuses them explicitly, which
  is the honest failure. Revisit if MCP grows a streaming result shape.
- **No `connectServer` in 4.0.** It existed to fill in a missing `arguments` on
  `tools/call` and `prompts/get`, which SDK 1 rejected. SDK 2 accepts the call, so
  a server you connect yourself uses `server.connect(transport)`, and stdio and
  HTTP go through `@cubicecho/mcp-host`. Revisit only if a client again needs a
  rewrite the SDK will not do.
- **Arguments are checked in the tool's callback, not by the SDK.** The SDK
  answers a bad call with bare text before the callback runs, and every other
  outcome here is the JSON envelope. So the SDK is handed a Standard Schema that
  lists the Zod schema and passes every value through (`input/gated-input.ts`),
  and `checkArguments` applies the Zod schema. The same gate renders each
  tool's JSON Schema once for every server: stateless HTTP builds a server per
  request, and on a 150-tool schema an in-process `tools/list` (server build
  included) measured 8.7 ms against 36 ms with plain Zod schemas, which is what
  the 3.x listing cache bought without touching the SDK's private handler table.
- **No task support of its own.** Nearly every GraphQL field answers in one
  round trip, and a mutation that starts a long job already returns a handle the
  schema defines, so a generated tool has nothing a task id would add. A host
  that does want tasks (`io.modelcontextprotocol/tasks`) installs the extension
  through `extensions`: `wrapTool` sees every generated tool's call, so the host
  owns the task's lifecycle and graphql-mcp does not grow a per-field
  `taskSupport` option. Revisit if a schema's own fields need to run as tasks
  and an extension cannot tell which ones from the tool descriptor.
- **No "write your own GraphQL" surface (#31).** Two modes are supported:
  generated tools, or hand-written operation tools beside a chosen set of
  generated ones (`include`/`exclude`/`filter`). Both give each tool a fixed,
  reviewed operation and its own annotations. The opt-in `graphql_execute` meta
  tool stays as an escape hatch, but it does not grow into a surface of its
  own: no schema in its description, no read/write split, no document limits
  and no one-line preset. Revisit only if a consumer cannot be served by
  generated or hand-written tools.
