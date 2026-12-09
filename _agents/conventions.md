# Conventions

How `@cubicecho/graphql-mcp` does things where the shared coding standards don't decide, or where it decides
differently. This file lives at `_agents/conventions.md`. `AGENTS.md` links to it, which makes these the
project's written rules: they override the `coding-standards` preferences for this project. Read the entries
that touch a change before making it, and keep them true. What always holds is listed in
[domain-model.md](domain-model.md#invariants); the decisions behind the larger choices are in
[decisions/](decisions/).

## Contents

- [Exceptions to the shared standards](#exceptions-to-the-shared-standards)
- [House rules](#house-rules)
  - [General](#general)
  - [Dependencies](#dependencies)
  - [Architecture](#architecture)
  - [Commits and releases](#commits-and-releases)
  - [CI](#ci)

## Exceptions to the shared standards

| Rule | This project instead | Why |
| --- | --- | --- |
| `tests.md`, P21 (tests in their own folders) | Tests sit beside the module they test as `src/**/*.test.ts`, run by `node --test` with no test framework | The source runs unbuilt under Node's type stripping, so the built-in runner needs no build step or dependency, and a test moves with its module |

## House rules

### General

- **Failures throw with a teaching message prefixed `graphql-mcp: `.** A tool call never throws: its failure
  is an error envelope through `toCallToolResult`.
- **`src/index.ts` is the only re-exporter.** Anything exported there is public API, so adding to it is an
  "ask first" change.
- **Shared test helpers live in `src/core/fixtures.test.ts`.**
- **Deferred work is a GitHub issue, not a file.** A checklist in the repo goes stale silently, and an issue
  can be argued with.

### Dependencies

- **Dependencies:** `@graphql-tools/schema` (schema merging for the `extend`
  option) and `minisearch` (`graphql_search` ranking) are the only runtime dependencies. `@cubicecho/mcp-host` (`^1`), `graphql` (`>=16 <18`)
  and `zod` (`^4.2`) are **peer deps** — zod because the SDK renders the
  caller's schemas through `~standard.jsonSchema`, which zod has from 4.2, and a
  second copy in our own tree makes `instanceof` checks fail across the
  boundary. The SDK itself comes through `@cubicecho/mcp-host`, which owns
  serving, both protocol eras and extensions; import from it rather than from
  `@modelcontextprotocol/*`, and ask it to re-export what is missing. Express
  is *not* a dependency — the HTTP handler is framework-agnostic.
- **Guiding constraint:** avoid adding libraries unless writing it ourselves
  isn't worth the effort (e.g. the GraphQL→Zod mapping is hand-written). The
  `scalars` option is a plain `Record<string, AnyZodType>` for the same reason —
  it's structurally identical to what generators emit (e.g. `defaultScalarMap`
  from `@vantreeseba/graphql-zod`), so interop needs no adapter or dependency.

### Architecture

- **The schema is the source of truth.** Tool name, description, and input
  schema mirror the GraphQL surface one-to-one. Don't hardcode domain types.
- **Tool names are `snake_case`** (`createTodo` → `create_todo`). The MCP spec
  only requires a unique `name`, but every example in it — and most of the
  ecosystem — is snake_case, so that's what an agent has seen most. Only the
  name changes: `title`, the description, the operation, and `include`/`exclude`
  patterns all keep the real field name. `nameCase: 'preserve'` opts out;
  `toolName` overrides entirely and is never re-cased — but it may return
  `undefined` to decline, which keeps the default for that field, and
  `applyNameCase` is exported so a callback that transforms a name can still
  case it the way the package does. Both exist because reimplementing the
  casing is the trap: a naive `/[A-Z]/` snake_case agrees with ours until an
  acronym run (`parseURLFilter`), and the divergence is silent.
- **Mutation write hints are a default, not a derivation** (`annotationsFor`).
  Queries get `readOnlyHint`/`idempotentHint`, which the schema genuinely knows.
  Mutations get `destructiveHint: true` uniformly, which it does not — the
  schema says a field writes, not what it writes. `mutationHints: 'byName'`
  opts into the conventional prefixes (`create`/`add`/`insert` → additive,
  `delete`/`remove`/`destroy` → idempotent; everything else keeps the
  conservative default). Opt-in, because it changes what a client confirms on,
  and it matches the **GraphQL field name** so a renamed tool can't misdescribe
  itself. Document the default as conservative wherever annotations come up: a
  hint spent on every mutation is spent on none.
- **`selectionDepth` is per field, through the same pipeline as everything else**:
  the option (a number *or* a `(field, kind) => number` callback) → `extensions.mcp.selectionDepth`
  → a `decorate` patch. A patch that changes the depth rebuilds the descriptor
  from that depth — query, description, and `outputSchema` together — and the
  rest of the patch is then applied over the rebuild, so an explicit `query`
  alongside it still wins. `ToolDescriptor.selectionDepth` records the depth the
  descriptor was actually built at; it is optional so hand-built descriptors and
  `registerGraphqlTools` callers stay valid.
- **Per-field pipeline in `buildTools`** (later stages win): `exclude` rules →
  `include` rules → `filter` callback → `extensions.mcp.hidden` → SDL-derived
  defaults → `extensions.mcp` metadata → `decorate` callback → duplicate-name
  check on the *final* name. Rules match GraphQL field names (never cased or
  remapped tool names) and only drop fields, never rename.
- **`extend` merges MCP-only SDL + resolvers** (via `extendSchemaForMcp` /
  `@graphql-tools/schema`'s `mergeSchemas`) before tool generation. The extended
  schema feeds both `buildTools` and the default local executor; a custom/HTTP
  executor must itself know the extended fields. Because the merge happens
  first, `include`/`exclude` rules also apply to extend-added fields.
- **`extend.typesOnly` drops the base root types** (`stripRootTypes`) before the
  merge, keeping every other type — objects, inputs, enums, interfaces, unions,
  and custom scalars *with their serializers*, since the `GraphQLScalarType`
  instances are carried over, not re-created. It lets a caller design a
  tool-specific operation surface on top of the real schema's types. The
  extension `typeDefs` must then declare `type Query` (not `extend type Query`);
  `extendSchemaForMcp` throws with that guidance if the merged schema has no
  query type.
- **A hand-written operation is a tool the same way a root field is**
  (`operations.ts`). `buildOperationTools` produces the identical
  `ToolDescriptor` shape, so an operation tool runs through the same
  registration, `validators` entry, executor seam, and `result.ts` formatting —
  and overrides a generated tool of the same name, exactly as a `tools` entry
  does. Everything is decided at build time: documents are merged into one
  `DocumentNode` (so a fragment file resolves from an operation file), validated
  minus `NoUnusedFragmentsRule` (a shared fragment file legitimately holds
  fragments not every run uses), then split with `separateOperations`, which
  already does the transitive fragment collection. Three things it does *not*
  share with the generated path, each for a stated reason: `include`/`exclude`/
  `filter` do not apply (they match GraphQL field names and govern schema
  projection — an operation is the server author's own code, at the same trust
  level as a `CustomTool` handler); a non-null variable **with a default** is
  advertised as optional (`$limit: Int! = 20` means "you may omit it", and
  `argsToZodShape`'s NonNull ⇒ required is still right for a field argument,
  which never carries a variable default); and `outputSchema` comes from the
  document's own selection set (`selection-output-schema.ts`, #24) rather than
  from `selectionDepth`, with `dataKey` set to the root's response key when the
  schema is unwrapped to one root field. Descriptions come from
  `#` comments via `loc.startToken.prev` — a lexer detail, not documented
  graphql-js surface, so a `noLocation` document degrades to a generic summary
  rather than crashing. Input types are **not** deduplicated across operations;
  a shared memo would have to key on `scalars` and `nullBranches` too, and one
  that doesn't is the 18 MB → 456 kB bug in a new place.
- **`include` fails closed.** An omitted `include` keeps everything; a present
  but empty array matches nothing (consistent with `compileRules([])`), so a
  dynamically built allow-list can't silently expose the whole schema.
- **Meta tools enforce the same rules as tool generation.** `metaTools` is
  opt-in because `graphql_execute` runs agent-written documents rather than a
  pre-built operation. `buildMetaTools` defaults its `include`/`exclude`/
  `filter`/`allowMutations` to the server's own, and `executeTool` checks *every*
  root field of the incoming document — expanding fragment spreads and inline
  fragments first, so a root-level spread can't hide a denied field. Without
  that check a raw document would be a way around the allow-list. The check is
  `exposureOf` from `catalog/tools.ts`, the predicate `buildTools` uses, so
  `filter` and `extensions.mcp.hidden` limit both surfaces by construction
  (issue #37). `includeDeprecated` is deliberately not passed: it trims the
  listing, and a deprecated field stays callable through `execute`. `toolsFor`
  goes by tool name per request and does not limit `execute` either.
- **Name zod types through `zod-compat.ts`.** The peer range is zod 4 alone now,
  but `ZodTypeAny` resolves to the core `$ZodType` (no `.parse`, no
  `.describe`) and `ZodRawShape` is `Readonly`, so shapes built by assignment
  are rejected. Import `AnyZodType` and `ZodShape` from `./zod-compat.ts`
  instead of either name from `zod`. In tests, assert on an issue's `code` and
  `keys` rather than its message text, and search the whole rendered JSON
  Schema rather than `properties` — v4 hoists shared object schemas into
  `$defs` and leaves a `$ref` behind. Render what a client sees with
  `listedInputSchema` (`input/gated-input.ts`), the SDK's own target.
- **`meta.ts` imports `CustomTool` type-only.** `server.ts` imports `meta.ts` at
  runtime, so the reverse import must stay erasable to avoid a cycle.
- **One seam for execution: `GraphqlExecutor`.** A tool builds a
  `{ query, variables, operationName, context }` request and hands it to the
  executor; it never knows whether GraphQL runs in-process or over HTTP. The
  default is `createLocalExecutor(schema)`.
- **Every input type is built once (`zod-schema.ts`'s `done` memo).** A generated
  CRUD schema filters through relations — a task by its runs, a run back by its
  task — and the same handful of filter types is reached by dozens of routes.
  GraphQL says that by *naming* a type; JSON Schema has to *write it out*, so a
  per-route copy expands combinatorially. Returning the identical Zod instance is
  what lets `toJSONSchema` emit a `$ref` instead: on a real seventeen-tool server
  it took the advertised listing from **18 MB to 456 kB**, with nothing pruned.
  `pending` is the cycle guard for a type still on the stack (`z.lazy`), `done`
  is the memo for one already finished — deleting from `pending` is not the same
  thing, and conflating them is what caused the blow-up.
- **A hoisted input type carries its GraphQL name (`withName` in
  `zod-compat.ts`).** Left anonymous, Zod's render keys `definitions` by
  position (`__schema0`, `__schema7`), and the reader is a model, for whom the
  type name (`TaskFilters`, `StringFilter`) is the meaning. `.meta({ id })`
  returns a *clone*, so the return value is what goes into `done` and
  `holder.schema`. Naming also makes Zod hoist a type it would otherwise write
  out at every use, so a filter shared by ten columns appears once.
  `server.test.ts` guards that a shared type appears exactly once.
- **An argument's default is *advertised*, never applied (`withDefault` in
  `zod-compat.ts`).** The JSON Schema `default` keyword is advisory — it takes no
  part in validation — so it rides on `.meta()` rather than on Zod's
  `.default()`. `.default()` would substitute the value at parse time, which
  puts it into the GraphQL `variables`; the server would then receive an
  explicitly-passed `10` and could never apply its own default, so the SDL and
  this package would be two sources of truth for one value and the wrong one
  would win the moment the SDL changed. Apply it *after* nullability wrapping,
  or the keyword lands inside one branch of an `anyOf` instead of on the
  property. Like `withName` it returns a clone. Tests check both the prose and
  the keyword.
  The value is read with `valueFromASTUntyped` off the AST literal, because an
  enum's internal value need not be its SDL name and the *name* is what crosses
  the wire. The description says "omit for the default" rather than "default:",
  and warns that an explicit `null` is sent as null — GraphQL does not read a
  passed null as a request for the default, and an agent sending null to mean
  "no preference" would silently get null. Under `nullBranches: 'never'` the
  warning is dropped, since null can no longer be sent at all.
- **The shape of an argument goes in the prose, not only in the schema
  (`arg-example.ts`).** A controlled A/B on one consumer's 17-field surface
  (issue #21, reported 2026-09-02): a generated arm against a hand-written-
  operations arm, same schema, same model, same transport. `tools/list` was
  423,373 bytes against 12,609; the largest single tool 49,651 against 2,688;
  the share of bytes that is prose 2.4% against 40%; 33 tool calls against 27 —
  and **3 failed calls against 0**. All three failures were one mistake: an
  argument's shape guessed from its name (`orderBy: { startedAt: "desc" }` for a
  type that is really `{ <column>: { direction, priority } }`, with an enum
  spelled `ASC`). The correct shape was in the JSON Schema the whole time. So a
  correct answer being *available* is not the same as it being read, which is
  why the examples are on by default and cost ~1% of the listing. The counter-
  result from the same report belongs beside it: on a bulk analytical read the
  *generated* arm won 3 calls to 5, because raw field access is a natural join
  for a question no hand-written operation anticipated. A curated surface is a
  bet that you know the questions.
  **The rule the renderer must not lose: a truncated example is worse than
  none.** An example missing a required field is valid-looking JSON the server
  rejects — the same failure, relocated. So `exampleDepth` bounds *optional*
  expansion only, every non-null field is expanded however deep it goes, and a
  non-null position that cannot be rendered abandons the whole example. The
  module walks `GraphQLInputType` alone — no zod, no SDK — so it is the rare
  thing that cannot render differently across the zod peer range.
  `graphql_introspect` gets the same example on its **per-type** path and
  deliberately not on the overview: the overview is a whole-schema listing on
  schemas large enough to need meta tools, clamped by `maxChars`, and one example
  per argument per field would spend that budget on what the per-type call
  answers better. A signature is not a contradiction of a signature-plus-example,
  so the two surfaces still agree.
- **A nullable input position states its optionality twice, and the default
  keeps it that way (`nullBranches` in `zod-schema.ts`).** A nullable argument is
  left out of `required` *and* given an explicit null branch (`anyOf: [T, {type:
  'null'}]`, or `type: [X, 'null']` for a scalar). The second statement is the
  expensive one: on a filter-per-column schema those branches are roughly 40% of
  the schema nodes and 20% of the listing, and one of them — `anyOf: [{$ref},
  {type: 'null'}]` — has *no* legal draft-07 rendering, since siblings of `$ref`
  are ignored there and strict validators reject them, so a consumer can neither
  keep the combinator (backends that compile tools into a grammar refuse it) nor
  collapse it (the result is an illegal node). Naming input types made `$ref` the
  common case, so that shape went from a corner to the default.
  `nullBranches: 'never'` drops the branch in *property* positions only. The
  default stays `'always'` because the trade is real and only the schema's author
  can make it: `'never'` turns an explicit `null` into a validation error, which
  breaks the mutation idiom of passing `null` to clear a field. **List elements
  are exempt under either setting** — an element can be null but never absent, so
  there `.nullable()` is the type, not a redundant restatement of it.
  The setting is **per field** (option value or callback → `extensions.mcp` →
  `decorate`, the `selectionDepth` pipeline exactly), because the trade splits by
  kind far more often than by schema: reads never legitimately take an explicit
  null, writes use one to clear a column. `toDescriptor` resolves it once and
  passes the same value to the description and to `argsToZodShape`, so prose and
  schema cannot be built at different modes; `buildTools`' rebuild branch fires
  when a patch changes *either* `selectionDepth` or `nullBranches` and resolves
  both before comparing, or a patch naming one silently resets the other.
  **Per-argument is not offered, and the reason is measured, not stylistic.**
  `withName` hoists each input type under a `.meta({ id })` keyed on its GraphQL
  name, so rendering one named type at two modes inside a single field throws
  from the conversion — verified on zod 4.5.4: `Duplicate schema id "F" detected
  during JSON Schema conversion`. Making it work would mean inventing a second
  `$defs` name in the one namespace `withName` exists to keep legible, with a
  thrown `tools/list` as the failure mode. A safe widening, if it is ever asked
  for, is a mode that is a pure function of the *containing input type*
  which is what `nullBranches: { byType }` now is — one type, one mode, one id.
- **`{ byType }` keys on the type *in the position*, not the one containing it
  (`branchesAt` in `zod-schema.ts`).** The container reading is the obvious one
  and it is wrong: a top-level argument has no containing input type, so keying
  by the container leaves `where: TaskFilters` — the exact position that renders
  `anyOf: [{$ref}, {type: 'null'}]`, the shape with no draft-07 form — beyond
  reach, which is the reporter's whole complaint. Keying by the position's named
  type (`getNamedType`, so a list follows its element type) governs arguments
  and input-object fields under one rule, with no fallback case. Both keyings
  are memo-safe, so that is not the tiebreak: the null branch is applied in
  `fieldToZod` *outside* `baseToZod`'s memo and outside the `withName` id, so
  the wrapper never varies a hoisted type's body. What per-type buys over the
  per-*field* callback is that every use of a named type now renders the same
  wrapper as well as the same body — which is what makes it safe under a
  downstream `$defs` flatten, and why it carries into `buildOperationTools`
  where the field callback cannot. Scalars and enums are passed too
  (`GraphQLNamedInputType`, not `GraphQLInputObjectType`), so a scalars-only
  policy is expressible; it is only on hoisted types that the keying also buys
  id safety. `NullBranchesOption`'s field callback may *return* a `{ byType }`,
  which is how per-kind and per-type compose; `branchesFor` therefore resolves
  only the *function* form and leaves the object for `branchesAt`, and
  `withOperations`' `typeof === 'function'` test drops the field callback while
  passing the object through on purpose.
- **`{ byParent }` keys on the input object a field sits in (`branchesAt`, issue
  #29).** `{ byType }` cannot reach a filter's leaves: `StringFilter.eq` is a
  `String` position, and a rule on `String` hits every input type alike. Keying
  by the parent is the "pure function of the containing input type" named
  above, so it is memo- and id-safe: `baseToZod` passes the type it is building
  as `parent`, the leaf wrapper is part of that type's one memoized body, and
  nothing else varies it. Root arguments have no parent, so they fall to a
  `byType` given beside `byParent` (it decides *only* root arguments there,
  never input fields), then to the default; a per-field callback returning
  different objects is how they vary by field or kind. The two forms are
  combined rather than exclusive because that `byType` is the only per-type
  answer a root argument can have; `'byParent' in setting` is the switch.
- **`inputField` prunes during the walk, not after it (`zod-schema.ts`).** The
  cost `nullBranches` compresses is sometimes a field that should not be
  advertised at all: a generated CRUD schema emits a relation filter per foreign
  key, and those point at each other, so one `where` argument drags in the filter
  type of every table reachable through a join. `include`/`exclude` cannot reach
  it — they choose root fields, and this is inside an argument of a field you are
  keeping. The predicate is called in `baseToZod`'s input-object field loop and a
  rejected field `continue`s **before** `fieldToZod` recurses, so a type reached
  only through it is never visited and never lands in `definitions` as an orphan
  nothing references. Pruning after the walk would have kept every one of those
  entries, which is the whole cost. **A pruned non-null field throws at build
  time**: the server still requires it, so the tool would be advertised as
  callable and rejected on every call for a reason the agent cannot see from the
  tool — the same bargain the operation refusals make, fail where a human is
  reading. Pruning every field of a type is deliberately *not* an error; it
  leaves an object accepting `{}`, which is coherent, where a throw would punish
  a broad predicate for a type the caller never meant to reach. The signature is
  `(field, parent) => boolean` and must be a pure function of those two: input
  types are hoisted once per GraphQL name and memoized on `Ctx`, so a predicate
  varying by tool asks for two definitions under one id — the same constraint
  that keeps `nullBranches` off per-argument. Being type-keyed rather than
  field-keyed is also why it carries into `buildOperationTools` whole, where the
  `nullBranches` callback cannot go.
- **No `connectServer`, and no private SDK fields.** 3.x rewrote
  `transport.onmessage` to fill in a missing `arguments`, wrapped the SDK's
  private handler table to share `tools/list` and to check arguments, and
  patched `sendToolListChanged`. SDK 2 accepts a call with no `arguments`
  (it hands the schema `{}`), and the other two moved onto public interfaces
  (see the gated input below). Keep it that way: reach the SDK through
  `@cubicecho/mcp-host` and its public methods only.
- **Tools pass arguments as GraphQL variables**, never inlined into the query
  string — the executor's variable layer handles coercion/escaping.
- **`mapArgs` turned `argNames` from a pluck list into a check list**
  (`toVariables` in `server.ts`). A descriptor's `argNames` is the operation's
  *declared* variables; without a mapper it is still the pluck list and the
  behaviour is byte-identical. With one, the mapper's output is checked against
  it first, because graphql-js discards a variable the document never declared
  **silently** — the call succeeds with the mapped intent thrown away, which is
  the expensive failure when the caller is a model. Both mapper failures are
  *reported*, never thrown: `result.ts` promises a parseable JSON body on every
  outcome, so a throw here would be the one code path that breaks that promise.
  They carry different codes on purpose — `BAD_INPUT` for a mapper that threw
  (the caller can fix its arguments and retry), `BAD_TOOL_CONFIG` for an
  undeclared key (the caller cannot; the message says so, or an agent loops).
  A patch setting both `mapArgs` and `inputSchema` without a `description` is
  refused in `applyPatch` at boot, because the generated prose — down to the
  `shape:` literal from `arg-example.ts` — would confidently describe arguments
  the tool now rejects.
- **Selection sets are auto-generated** (`buildSelectionSet`): all scalar/enum
  leaves at each level, descending into nested objects up to `selectionDepth`
  (default `TOOL_DEFAULTS.selectionDepth`, in `defaults.ts` so the depth a
  descriptor reports and the depth it was built at cannot drift), always
  including `__typename`. Fields requiring arguments and cyclic types are
  skipped. Because the agent can't choose the selection, each
  generated tool's description ends with the exact selection it will get back —
  otherwise the agent assumes the full return type and plans around fields that
  never arrive. For the same reason it then names each field skipped for a
  required argument (`skippedForArguments`, walking the types the selection
  reached): a missing field the agent can't see is one it can't work around.
  Supplying those arguments was decided against in #12.
- **`output-schema.ts` mirrors `selection.ts`.** A descriptor's `outputSchema` is
  a Zod schema for what the generated operation actually returns, so it obeys the
  same skip/depth/cycle rules and is driven by the *same* `selectionDepth` —
  there is no separate depth option, because a schema describing fields the query
  never selects would be wrong. The rules live once, in `returnedFields`,
  `implementationsOf` and `implementationFields` (`selection.ts`), which both
  modules walk; a test in `output-schema.test.ts` compares the two path by path,
  with and without interface expansion.
- **A registered output schema is the deep-nullable envelope, and only on request.**
  Registering a schema makes the SDK demand `structuredContent` on every result
  without `isError`, and refuse the call when it does not match. So it is opt-in
  (`structuredContent`), always attached once on, an object envelope (a list
  field's value is an array), and deep-nullable (a partial result is validated and
  a server may null any field it failed on). `structuredContent` is parsed back
  from the text body, so truncation cannot make the two disagree.
  `dataSchemaOf` (`runtime/server.ts`) is the one place that turns a descriptor's
  `outputSchema` into the schema of `data`: under `dataKey` when set. The meta
  tools register none: three answer in prose, and `execute`'s `data` depends on
  the document, so its schema would say nothing.
- **`selection-output-schema.ts` walks a document, not a type (#24).** An
  operation tool's `outputSchema` collects fields per concrete type the way
  graphql-js executes them, and types with the same collected fields share one
  branch, so a union or interface yields one object per distinct shape. It
  shares `wrapField`, `oneOf` and the scalar mapping with `output-schema.ts`. A
  single unconditional root field is unwrapped, as a generated tool's schema
  describes its one root field's value; several roots, or one under
  `@include`/`@skip`, stay an object keyed by response name.
- **An interface expands per implementation, up to a cap (#11).** Given the
  schema, its selection adds `... on Impl { … }` for the fields each
  implementation adds, and its output schema becomes a union keyed by the
  `__typename` literal, as a union's does. The selection is printed in the
  tool description, so each implementation costs description bytes at every
  level it appears; past `TOOL_DEFAULTS.maxImplementations` the interface keeps
  its own fields and the description names it. The schema is an optional
  `schema` option of `buildSelectionSet`, `buildOutputSchema` (one shape:
  `BuildOutputSchemaOptions` extends `BuildSelectionSetOptions`) and
  `buildOperation`, so without one they select as before.
- **One place formats results: `result.ts`.** Generated tools and the `execute`
  meta tool both hand their `GraphqlResult` to `toCallToolResult`, so success,
  failure, and size read the same everywhere. Three rules live there, all about
  the agent's experience: `isError` means *nothing usable came back* (at least
  one non-null root field ⇒ partial success, which carries a `note` rather than
  a failure flag, so an agent doesn't discard rows it could have used); errors
  are condensed to `message`/`path`/`extensions`, dropping `locations` because
  they index into a query string the agent never wrote and cannot see; and the
  JSON is clamped to `maxChars` (default 50k) **structurally** — whole array
  elements are dropped, evenly across every collection, and the envelope is
  re-serialized, so the body is always parseable JSON. Slicing the serialized
  string instead cut mid-token, so a client got a `SyntaxError` in place of its
  rows, and took `errors` and the partial-result `note` with it, because they
  serialize after `data` — the clamp destroyed exactly the diagnostics the
  failure existed to deliver. A `truncated` record carries the counts and the
  advice, naming the field's paging argument when it has one, because a bare
  "this was cut" leaves an agent with no move but to re-run the identical call.
  Validity outranks the budget: when nothing can be dropped, `data` is omitted
  with `dataOmitted: true` rather than returned half-written, and the record
  itself may exceed a very small `maxChars`.
  Don't format a result anywhere else. Every executor call goes through
  `runExecutor`, which turns a *thrown* executor error into an `{ errors }`
  result, and a generated tool or `execute` reaches it through
  `runWithContext`, which does the same for a context factory that throws — an uncaught throw reaches the SDK, which emits the bare message as
  text and breaks the parseable-JSON promise on exactly the failure a client
  most needs to read. `runExecutor`, `toCallToolResult` and `text` are exported from `index.ts` on purpose
  (`runWithContext` is internal): a custom tool that runs GraphQL must be able to produce the same envelope
  instead of hand-rolling `isError` and reintroducing the bugs they fix.
- **Pure vs. bound.** `buildTools` produces pure `ToolDescriptor`s (no SDK, no
  executor). `server.ts` binds them to an executor + `McpServer`. Keep that split.
- **A fresh server per request, and nothing expensive in it.** The SDK's
  `createMcpHandler` (behind `@cubicecho/mcp-host`) builds a server per HTTP
  request on both protocol eras; there are no sessions, as the 2026-07-28
  protocol has none. So `prepareServer` builds the schema projection, the
  descriptors and the executor once, and `populate` only registers.
- **Arguments are checked in the callback, behind a gated input**
  (`input/gated-input.ts`, `checkArguments` in `handlers.ts`). The SDK
  validates arguments before the callback and answers a failure as bare text,
  the one body that would not parse, and it renders every tool's JSON Schema
  afresh on each `tools/list`. So each tool is registered with a Standard
  Schema that lists its Zod schema (rendered once per schema and target, in a
  `WeakMap`, shared by every server) and passes every value through, and the
  callback parses with the Zod schema, answering `BAD_INPUT` per issue. On a
  150-tool schema an in-process `tools/list`, server build included, measured
  8.7 ms against 36 ms with plain Zod schemas. Generated tools are strict
  (`z.object(shape).strict()`); custom tools are not, as SDK 1 accepted unknown
  keys on a raw shape.
- **A per-caller tool set is a selection on one factory, not a factory per caller**
  (`toolsFor`, `ToolSelection`). Two hosts hand-rolled their HTTP handler for it.
  The selection is by final tool name, since field rules cannot reach
  operation, meta or custom tools; a left-out tool is simply not registered, so
  the SDK's own "not found" answers a call to it. Choosing needs the caller
  first, so with a hook `contextFromRequest` is resolved once per request and
  reused for its calls; without one it stays lazy. `serverFor` is the escape
  hatch for a server that differs in more than tools (per-caller prompts), and
  is refused beside `toolsFor`, which would have nothing of ours to narrow, and
  beside `extensions`, which would not be installed on it.
- **A fixed context and a context factory are two options** (`ContextSource`:
  `contextValue`, `contextFactory`). One `context?: unknown | ContextFactory`
  collapsed to `unknown`, and a function meant as the context was called. 5.0
  renamed rather than kept `context` for the value, so a 4.x factory under
  `context` fails to compile instead of silently becoming the context; a leftover
  `context` key, and both options together, throw when the server is built.
  Interfaces extend `ContextSource`, so callers can still extend them; a union
  type that refused both at compile time would have stopped that.
- **The Node request reaches the hooks through `currentNodeRequest()`** (`http.ts`).
  The SDK hands the server factory a web `Request` rebuilt from headers, without
  the socket or what a framework attached (`req.ip`), and hosts read both.
  `@cubicecho/mcp-host`'s Node handler keeps the request it was given for the
  factory, so `createHttpHandler` reads it there. `fetch.ts` takes
  `requestInfo` instead and imports nothing from `node:`, which is why the
  shared bits live in `http-settings.ts` rather than in `http.ts`.
- **Two handlers, one behaviour.** `http.ts` (Node) and `fetch.ts`
  (`Request`/`Response`) differ only in how a request reaches the factory;
  `request-server.ts` builds the factory for both, and both refuse the removed
  `sessions` option rather than ignore it.
- **`loadSchema` imports `node:fs` inside the call** (`load-schema.ts`). It is
  exported from the one entry the fetch runtimes load too, so a top-level
  `node:` import would break them; a URL never reaches the import.
- **The command is a thin caller of the public API** (`src/cli/`). It builds
  `HttpHandlerOptions` and hands them to `createHttpHandler` or
  `createMcpServerFactory`, so it gains nothing a library user can't write.
  Over HTTP a caller's `Authorization` replaces the configured one: a shared
  server would otherwise act as whoever configured it for everyone.
- **Custom tools** (the `tools` option) add to — or override by name — generated
  tools. `registerTool` throws on duplicate names, so overrides are resolved
  *before* registering. Full precedence, four surfaces deep:
  `generated < operations < meta < tools`. The `operations` fold (`withOperations`
  in `server.ts`) is a `Map` keyed by name, so an operation replacing a generated
  tool keeps that tool's **slot** in the listing — swapping an implementation
  should not reshuffle a listing an agent may already have read.
- **`decorateServer` runs in the only window that works.** Prompts and resources
  can declare their capabilities only while no transport is attached, so the
  hook is called between minting the server and connecting it. It is
  synchronous by construction (a thenable return throws): `ServerFactory` is
  sync, so an await there is registration racing the client's first request. A
  tool registered in the hook skips `checkArguments`, so a bad call gets the
  SDK's bare text instead of the `BAD_INPUT` envelope; `_agents/docs` says to
  use `tools` instead.
- **Anything the SDL says, the agent sees.** A description carries the field's
  deprecation reason (right under the summary, before the signature), each
  argument's default rendered as the GraphQL literal a caller would write, and
  argument-level deprecations; an unmapped custom scalar keeps its own SDL
  description, which is where the wire format is documented. Deprecated fields
  stay callable by default (`includeDeprecated: false` drops them) — the schema
  is the source of truth, and a deprecated field is often still the only way to
  do something. When adding a projection, ask what graphql-js already knows that
  we're discarding — and apply it to *both* surfaces: `graphql_introspect`'s
  root-field overview builds its own lines rather than printing SDL, so it needs
  the same treatment as a tool description or a large schema's only discovery
  path silently disagrees with its tools.
- **Annotations:** queries are `readOnlyHint`/`idempotentHint`; mutations are
  `destructiveHint`. All tools set `openWorldHint` (they reach a backend).
- **The advertised version comes from `package.json`** (`version.ts`), not a
  literal. semantic-release bumps the manifest, so a hardcoded default would
  have every published server announcing the version it shipped with.

### Commits and releases

Use [Conventional Commits](https://www.conventionalcommits.org/):
`type(scope): summary` (`feat:`, `fix:`, `docs:`, `test:`, `chore:`,
`refactor:`). Keep the summary imperative and under ~72 characters; one logical
change per commit. Commit messages **drive releases**: `feat:` → minor, `fix:` →
patch, a `BREAKING CHANGE:` footer → major; `chore:`/`docs:`/`test:`/`ci:` don't
publish.

**Integrate with `merge`, never `rebase`.** When `main` has moved ahead — most
often because semantic-release pushed a `chore(release):` commit while you were
working — bring it in with `git merge` (or `git pull --no-rebase`). Rebasing
rewrites commits that are already published on `main` and that release tags
point at, so never reach for `git rebase` or `git pull --rebase` here.

### CI

The gate to run locally is in [AGENTS.md](../AGENTS.md#commands).

The ways a change passes locally and fails CI are in [traps.md](traps.md).

Two GitHub Actions workflows:

- **`.github/workflows/test.yml`** — runs on every push: biome check, typecheck,
  typecheck:tests, test, coverage, build (and, on the lockfile's leg, the agent
  docs) — once per graphql major (`^16`, `^17`), installed over the lockfile
  with `npm install --no-save`. zod is `^4.2` only, so it has no leg. graphql 17 is what `npm i
  graphql` installs today, so it is the default a new consumer gets; the peer
  range is `>=16 <18`.
- **`.github/workflows/release.yml`** — runs after **Test** succeeds on `main`,
  then `npx semantic-release` ([`.releaserc.json`](../.releaserc.json)).
  `@semantic-release/npm` bumps `package.json`, updates `CHANGELOG.md`, and
  publishes; `@semantic-release/github` cuts the `v${version}` tag + release.

Requires repo secret **`NPM_ACCESS_TOKEN`** (OIDC trusted publishing via
`id-token: write` is preferred; the token is the fallback for the first publish).
`GITHUB_TOKEN` is provided by Actions. Validate locally with
`npx semantic-release --dry-run`.
