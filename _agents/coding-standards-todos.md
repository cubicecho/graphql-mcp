# Coding standards ledger

Findings from the `coding-standards` skill's refactor workflow. This file lives at
`_agents/coding-standards-todos.md`. IDs are stable — don't renumber when items are removed.
`(unverified)` marks items inferred from reading rather than confirmed by a run.
Nothing here is implemented until approved.

Baseline (2026-10-07, v2.10.0): `biome check .` clean, both typechecks clean, 491 tests pass,
coverage 99.35% lines / 96.41% branches, build clean.

## Model

The domain model is in [domain-model.md](domain-model.md). M1–M3 below are done: one session lifecycle (since
moved to `@cubicecho/mcp-host`), one returnable-field walk, one argument listing.

## Summary

| Prefix | Kind |
|---|---|
| `R` | Refactor: same behavior, better shape |
| `F` | Feature: new behavior |
| `T` | Test work |
| `D` | Comment or doc that no longer matches the code |
| `B` | Bug, or near copies that behave differently |
| `A` | Public API change; needs a decision |

| ID | Kind | What it does | Buys | Needs | Status |
|---|---|---|---|---|---|
| B1 | Bug | A session directory whose `claim` fails no longer escapes as an unhandled rejection (or aborts `add` when it throws synchronously). | A Redis blip stops being able to crash the Node process | — | done |
| T1 | Test [pin] | Adds a test that the generated selection and the output schema name exactly the same fields at depths 1–3 on the fixture schema. | Protects R1; guards a hand-synced pair today | — | done |
| R1 | Refactor [reuse] | Selection set and output schema are produced from one walk over returnable fields instead of two copies of the rules. | M2 | T1 | done |
| R2 | Refactor [reuse] | The HTTP and fetch handlers share one session lifecycle; each keeps only its request/response translation. | M1 | — | done |
| R3 | Refactor [reuse] | Generated tools and operation tools build the "Arguments" part of a description with one function. | M3 | — | done |
| R4 | Refactor [sweep] | Merges 12 small helper pairs that exist twice (describe, enum-to-zod, scalar lookup, error text, kind-from-operation, and others). | P6 sweep | — | done |
| R5 | Refactor [readability] | Splits the 60-line closure inside `buildTools` into named steps and renames single-letter parameters. | The hottest file (24 commits/yr) reads as its pipeline | — | done |
| R6 | Refactor [pattern] | Internal functions taking 5–7 positional arguments take one named-field object instead. | Call sites stop depending on argument order | — | done |
| R7 | Refactor [pattern] | The meta-tool `switch` and the example-leaf `switch` become lookup tables, and the meta-tool name list and its type are derived from one source. | P24, P14: a new meta tool is one entry | — | done |
| R8 | Refactor [sweep] | Braces every single-line `if`/`for` body (128 in source, 17 in tests) and turns the lint rule on. | P15 sweep | — | done |
| R9 | Refactor [sweep] | Rewrites 36 logic negations (`!x`) as named positive conditions and turns the lint plugin on. | P20 sweep | R8 | done |
| R10 | Refactor [sweep] | Names the magic values: 10 numbers plus repeated strings (error prefix, session header, JSON-RPC codes, the search limit that is also typed into its description). | P16 sweep | — | done |
| R11 | Refactor [sweep] | Removes the type assertions that a narrower type makes unnecessary (about 12 of 28) and gives each remaining one a stated reason. | P17 sweep | — | done |
| R12 | Refactor [sweep] | Adds the missing doc blocks (30 functions) and missing `@param`/`@returns` tags (78 and 85 functions). | P4 sweep | — | done |
| R13 | Refactor [sweep] | Shortens 54 doc blocks over four sentences and 25 body comments over two lines; the rationale already lives in AGENTS.md. | P19 sweep; source is 45% comment lines | decision | done |
| R14 | Refactor [consistency] | Adds the house tsconfig flags and the `check:biome` / `check:types` script names. | Same commands and checks as other cubicecho repos | — | done |
| T2 | Test [reuse] | Moves test helpers that exist in two or three test files (`connect`, `fieldType`, `unwrap`, result-body readers) into the shared fixtures file. | One place to change when the SDK client API moves | — | done |
| T3 | Test [reliability] | Replaces the wall-clock comparison in the listing-cache test with a count of renders; it fails about one run in three on zod 3. | The peer-version CI leg stops failing at random | — | done |
| A1 | API change | `registerGraphqlTools` takes an options object instead of five positional arguments; breaks every caller. | Same reason as R6 | decision | done |
| A2 | API change | `GraphqlError`'s extra keys become `unknown` instead of `any`; consumers reading extra keys need a narrowing. | P18 | decision | done in 5.0: the result formatter narrows `extensions` with `isRecord` and drops one that is not an object |
| B2 | Bug · low value | Three `messageOf` copies differ: only one turns an empty message or a thrown plain object into readable text. Is that intended? | Consistent error text | — | done |
| B3 | Bug · low value | `createHttpExecutor` trusts the response body's shape; a JSON body that is not an object gives a confusing error (unverified). | Clearer failure message | — | done |
| B4 | Bug · low value | The stateless HTTP path closes transport and server in a `close` listener without handling a rejection (unverified). | No stray rejection | — | done |
| R15 | Refactor [consistency] · low value | Groups the eight scattered `DEFAULT_*` tunables in one `defaults.ts`, keeping every exported name. | P22 | — | done |
| R16 | Refactor [consistency] · low value | Renames nine camelCase files to kebab-case and updates AGENTS.md's module list. | House file naming | — | done |
| R17 | Refactor [consistency] · low value | Reformats to line width 120. | House formatter setting; touches every file | — | done |
| R18 | Refactor [structure] · low value | Groups the flat 23-module `src/` into folders by concept. | P21; AGENTS.md documents the flat layout today | decision | done |
| A3 | API change · low value | Exports named objects for the closed sets (`NameCase`, `NullBranches`, `MutationHints`, operation kind). | P16 for consumers | decision | done |
| R19 | Refactor [structure] | Moves the `NullBranches` type into `core/types.ts`, removing the only upward import. | P21 layering | — | done |
| A4 | API change | Groups the defaults into frozen objects (`RESULT_DEFAULTS`, `REPLAY_DEFAULTS`, `SESSION_DEFAULTS`, …); renames six exported constants. | P22 full form | decision | done |
| B5 | Bug | Search no longer shows `Subscription` fields, which `execute` always refuses. | Agents aren't shown what they can't run | — | done |
| B6 | Bug | The introspect overview leaves out `Mutation` when mutations are off. | Same rule as search and type printing | — | done |
| B7 | Bug | Calls to a GraphQL endpoint have a time limit (`UPSTREAM_DEFAULTS.timeoutSeconds`), and an agent's cancel aborts them. | A silent endpoint can't hang a call or startup | A6 | done |
| B8 | Bug | `loadSchema` names the endpoint or file it could not parse. | No bare `SyntaxError` | — | done |
| B9 | Bug | The CLI reports HTTP server errors after startup. | Errors stop being swallowed | — | done |
| B10 | Bug | CLI shutdown has a time limit, exits 1 on failure, and a second signal exits at once. | Correct exit codes | — | done |
| B11 | Bug | Two operations that case to the same tool name throw. | No silent replacement | — | done |
| B12 | Bug | The mismatched search index error has the `graphql-mcp: ` prefix and says how to fix it. | House error rule | — | done |
| B13 | Bug · low value | A rule like `constructor.x` is accepted and matches nothing (`PREFIX_KINDS` is a plain object). | An exclude rule can't fail open | — | done |
| B14 | Bug · low value | `META_TOOL_BUILDERS` has the same prototype lookup for untyped callers. | — | — | done |
| B15 | Bug · low value | A `[[Filter]]` argument can still show `[[{}]]` (confirmed). | Near copies | — | done |
| B16 | Bug · low value | `server.ts` builds one error message by hand instead of with `messageOf`. | Reuse | — | done |
| R20 | Refactor [consistency] | Adopts the shared Biome config and `negation.grit`, fixing their hits. | Lint enforces the rules | — | done |
| R21 | Refactor [reuse] | One "may this root field be shown" check for the overview, search and error SDL. | B5, B6 at the root | — | done (root kinds are still derived elsewhere: see R23) |
| R22 | Refactor [reuse] | One `AnyGraphQLField` alias instead of 15 `any` suppressions. | linting.md | — | done |
| R23 | Refactor [reuse] | Shares field lookup, the hidden-type check (×3), member ids, the JSON POST, `isRecord` (×4), the JSON walks (×3), root-kind derivation and the near-copy Node and fetch handlers. | P6 | — | done |
| R24 | Refactor [sweep] | Moves about 20 tunables into `defaults.ts` with a named type per group, including two different `OMITTED_NOTE_ROOM` constants, `DEFAULT_PORT`/`DEFAULT_HOST` and `STOP_TIMEOUT_SECONDS`. | P22 | — | done |
| R25 | Refactor [sweep] | Names closed sets and protocol words: `'__typename'` ×7, `'subscription'`, error codes, the package name ×3. | P16, P38 | — | done (the `ErrorCode` set shipped with A8) |
| R26 | Refactor [sweep] | Names about 100 conditions before testing them. | P1, P20 | decision | done: about 100 in 21 source files; test helpers and `instanceof`/kind dispatch left as they read |
| R27 | Refactor [pattern] | Removes about 10 avoidable type assertions (field extensions typed once, `ZodIssue`, http settings, `load-schema`'s `as unknown as`). | P17 | — | done |
| R28 | Refactor · low value | `capArrays` and one more function change their arguments; two `if` chains become lookup tables. | P8, P24 | — | done: `capArrays` and `uniqueName` return new values; the root type per operation kind and the tools per CLI surface are tables |
| T4 | Test [consistency] | The fetch-hook and stdio tests run on both protocol eras. | AGENTS.md | — | done |
| T5 | Test [reliability] | Each HTTP and CLI test hosts its own servers; the temp dir is removed; 13 clients are closed. | Order-independent tests | — | done |
| T6 | Test [reuse] | Moves result readers, root-field lookup, input rendering, the HTTP test servers and a typed fake `fetch` into `fixtures.test.ts`; removes about 60 casts. | tests.md | — | done |
| T7 | Test [consistency] | Imports the constants tests spell by hand (`BAD_INPUT`, `BAD_TOOL_CONFIG`, `maxImplementations`, `50_000`, the todo tool names). | P16 | — | done |
| T8 | Test [sweep] | Blank lines between arrange, act and assert in 319 tests (the rest already had them). | tests.md | decision | done |
| T9 | Test [sweep] | Splits about 94 tests that check several behaviours, and turns 15 loops into one test per row. | tests.md | decision | done: 744 tests became 996, same coverage |
| T10 | Test [sweep] · low value | Rewords 231 titles verb-first and fixes 11 `notEqual(…, true)`. | tests.md, P20 | decision | done: 332 titles; the notEqual fixes landed with T9 |
| D3 | Doc | Removes the zod 3 wording and branches, and the dead `HAS_META` checks. | zod is ^4.2 only | — | done |
| D4 | Doc | conventions.md no longer says `runWithContext` is exported. | Docs match the code | — | done |
| D5 | Doc [sweep] | Trims about 60 comments that argue or tell history, and 2 section dividers. | P39, P19, P5 | decision | done: 58 comments (32 in source, 26 in tests) and both dividers; arguments in public JSDoc left |
| D6 | Doc [sweep] | About 35 doc-tag fixes: defaults in prose instead of `@defaultValue`, optional params without brackets, undocumented `CustomTool` members. | P4 | — | done |
| A5 | API change | `SearchHitKind` and `PaginationStyle` become named-member sets; additive. | P16, P18 | — | done, in 4.7 with A8's first step |
| A6 | API change | `GraphqlRequest.signal` and `UPSTREAM_DEFAULTS`; additive. | B7 | — | done |
| A7 | API change | `buildOutputSchema` takes an options object; breaks callers. | Same as A1 | decision | done in 5.0: `buildOutputSchema(type, { maxDepth, scalars, schema })`, typed by `BuildOutputSchemaOptions` |
| A8 | API change | Closed-set members become PascalCase (`NameCase.Snake`, `NullBranches.Never`, `OperationKind.Query`), with A5's two new sets and an `ErrorCode` set; the old members are deprecated for one minor first. Breaks callers in the next major. | P12, P38 | — | done: PascalCase members and the deprecations in 4.7, the lowercase members and `BAD_INPUT`/`BAD_TOOL_CONFIG` removed in 5.0 (`MIGRATING-5.md`) |
| A9 | API change | `buildSelectionSet` takes an options object, the same depth and schema as `buildOutputSchema`; breaks callers. | Same as A7 | decision | done in 5.0: `buildSelectionSet(type, { maxDepth, schema })`, typed by `BuildSelectionSetOptions`, which `BuildOutputSchemaOptions` extends |
| A10 | API change | `buildOperation`'s optional trailing arguments become an options object; breaks callers. | Same as A7 | decision | done in 5.0: `buildOperation(kind, field, { selectionDepth, schema })`, typed by `BuildOperationOptions` |
| A11 | API change | `toCallToolResult` and `toStructuredResult` take `{ maxChars, hint }` instead of two optional positional arguments, so a hint no longer needs a budget before it; breaks callers. | Same as A7 | decision | done in 5.0: typed by `ToolResultOptions` |
| A12 | API change | The `context` option (`unknown \| ContextFactory`, which collapses to `unknown`) becomes `contextValue` and `contextFactory`, so a function can be the context; breaks callers. | A type that says what it takes | decision | done in 5.0: `ContextSource`, extended by `CreateMcpServerOptions`, `RegisterGraphqlToolsOptions` and `ServerRequestScope`; `ServerFactory` takes one `ServerRequestScope`; both options, or a leftover `context`, throw at construction |

Status is `open`, `approved`, `declined` or `done`.

B5 onward come from the review of 2026-12-08 (v4.5.0). Decided: do all three test sweeps T8–T10; rename closed-set members
to PascalCase in a major (A8). Open: whether tool names and titles should split acronyms the same way (`get_http_response`,
`Get HTTPResponse`); the default is to share the split.

## Conventions

Moved to [conventions.md](conventions.md).

## Refactoring

### R1 [reuse] — one returnable-field walk

**File:** `src/selection.ts:76-104`, `src/output-schema.ts:96-127`. Both `compositeFields`
apply the same three rules in the same order. A rule changed in one file makes the advertised
output schema disagree with what the query returns. Target: a walk that yields
(field, leaf | nested) decisions, owned by `selection.ts`; each module renders from it.
Implements M2. Needs T1.

### R2 [reuse] — one session lifecycle for both transports

**File:** `src/http.ts:97-173`, `src/fetch.ts:135-198`. Option resolution, lookup, the 404
answer, session minting and `close` are the same; only the stateless teardown and the
response type differ. Target: a helper in `sessions.ts` that the adapters call with a
transport constructor. Implements M1. Covered by `http.test.ts` and `fetch.test.ts`.

### R3 [reuse] — one argument listing

**File:** `src/tools.ts:660-677`, `src/operations.ts:361-376`. Identical block; owner
`tools.ts`, next to `describeArgument`. Implements M3.

### R4 [sweep] — apply P6 (merge copies at two)

**Hits:** 12 pairs. `describe` (zodSchema, outputSchema); enum-to-zod (same two); scalar
lookup `mapped ?? builtinScalar` (same two); "Invalid document" error (meta ×2); operation
kind from AST (meta, operations); visible-type filter (meta ×2); truncation advice (result
×2); bad-input error envelope (server `toVariables` ×2); `_requestHandlers` cast (handlers
×2, a helper already exists); camel-split regex (tools ×2); LRU re-insert and evict-oldest
(sessions, eventStore); JSON-RPC error body (http, fetch — folds into R2 if approved).

Done for ten pairs. Left alone: the LRU re-insert and evict-oldest loops in `sessions.ts` and
`event-store.ts` — two lines each over different maps, and sharing them needs a new module.
The JSON-RPC body went with R2.

### R5 [readability] — name the steps of the per-field pipeline

**File:** `src/tools.ts` (`buildTools` → `collect`, `applyPatch(d, …)`, `applyExtensions(d, …)`).
Five filter one-liners, descriptor build, extensions, decorate-with-rebuild and the duplicate
check sit in one closure. Target: `isExposed(field)`, `describeField`, `decorated`, each named.

### R6 [pattern] — parameter objects for long positional lists

**File:** `src/server.ts` (`registerGeneratedTool`, 6), `src/operations.ts`
(`buildDescription`, 7), `src/tools.ts` (`buildDescription`, 5), `src/meta.ts`
(`executeTool`, 5). Internal only; the public one is A1.

### R7 [pattern] — lookup tables for closed-set picks

**File:** `src/meta.ts:41-43,96-111`, `src/arg-example.ts:197-213`. `MetaToolName` and
`ALL_META_TOOLS` are typed twice by hand.

### R8 [sweep] — apply P15 (braced bodies)

**Hits:** 128 source, 17 test. meta 25, tools 16, argExample 14, server 14, operations 9,
eventStore 8, result 8, sessions 8, zodSchema 8, handlers 7, pagination 5, outputSchema 3,
fetch 1, http 1, rules 1. Enables Biome `useBlockStatements`. AGENTS.md does not ask for the
current style. Mostly an auto-fix.

### R9 [sweep] — apply P20 (no logic negation)

**Hits:** 21 source, 15 test. meta 6, argExample 4, tools 4, extend 3, server 2, operations 1,
result 1. Adds the `no-negation.grit` plugin.

### R10 [sweep] — apply P16 (no magic values)

**Hits:** 10 numbers (meta 3, sessions 3, fetch 2, http 2) and the repeated strings
`'graphql-mcp: '`, `'graphql-mcp-server'`, `'mcp-session-id'`, `404`/`-32001`, `'graphql_'`,
and the search limit `50` that also appears in its description text. Internal constants only.

### R11 [sweep] — apply P17 (type assertions)

**Hits:** 28 in source: operations 7, server 4, meta 3, handlers 3, fetch 3, zodSchema 2,
tools 2, executor 2, http 1, argExample 1. Removable by narrowing: `definition.name?.value as
string` (operations ×2, after `assertUsable`), `applyPatch`'s `as unknown as Record`,
`args.x as …` in meta handlers, the duplicated handlers cast. The SDK-boundary ones
(`fetch.ts:103,209`, `server.ts:583`, `handlers.ts`) stay, with one comment each.

### R12 [sweep] — apply P4 (doc blocks and tags)

**Hits:** 30 of 147 functions have no doc block (meta 11, server 5, eventStore 4,
sessions 4); 78 lack `@param`, 85 lack `@returns`. Existing tag syntax is already correct.

### R13 [sweep] — apply P19 (short comments)

**Hits:** 54 doc blocks over four sentences (tools 14, zodSchema 8, server 6, sessions 5),
25 body-comment runs over two lines (longest 19, in argExample). Decision needed: the long
blocks carry design rationale; most of it is also in AGENTS.md, but not all. Cutting means
moving what is unique into AGENTS.md first.

### R14 [consistency] — house tsconfig flags and script names

**File:** `tsconfig.json`, `package.json`. Adds `noUnusedLocals`, `noUnusedParameters`,
`noFallthroughCasesInSwitch`, `isolatedModules`; adds `check:biome` and `check:types`, with
`check` running both. Existing script names stay.

---

## Tests

### T1 [pin] — selection and output schema agree

**File:** `src/output-schema.test.ts`. Only one case (depth 1) compares them today. Pin before R1.

### T2 [reuse] — shared test helpers

**File:** `connect` in `server.test.ts`, `http.test.ts`, `fetch.test.ts`; `fieldType` in
`selection.test.ts`, `output-schema.test.ts`; `unwrap` in `zod-schema.test.ts`,
`output-schema.test.ts`; `parseResult`/`bodyOf`/`body` in `server.test.ts`, `result.test.ts`,
`meta.test.ts`. Owner: `src/fixtures.test.ts`.

### T3 [reliability] — the listing-cache timing test is flaky on zod 3

**File:** `src/server.test.ts` ("the second listing costs a fraction of the first"). Asserts
`withCache * 2 < withoutCache` on wall-clock time. On `zod@^3.25` + `graphql@^17` it failed 2 of
4 runs on 2026-10-07 while every other test passed. Found during R9; not caused by it.

---

## Docs

Not audited: comment-versus-code drift was not checked line by line in this pass.

---

## Bugs

### B1 — a failing directory claim is unhandled

**File:** `src/sessions.ts:231,275`. `void this.directory?.claim(...)` discards the promise.
A probe with `claim: async () => { throw … }` fails the test run with the raw error, so in
production it is an `unhandledRejection`, which ends a Node process by default. A synchronous
throw aborts `add` before the session is usable. `release` is already guarded by
`releaseQuietly`; claim needs the same. Ships as `fix:` (patch release).

---

## API changes (need a decision)

### A1 — `registerGraphqlTools` options object

Breaking for callers; major release, or add an overload and deprecate the positional form.

### A2 — `GraphqlError` index signature `unknown`

**File:** `src/types.ts`. Type-level break only.

---

## Low value

### B2 — `messageOf` copies differ

**File:** `src/result.ts:278`, `src/handlers.ts:198`, `src/operations.ts:430`.

### B3 — HTTP executor trusts the body shape (unverified)

**File:** `src/executor.ts:87`.

### B4 — floating close promises on the stateless HTTP path (unverified)

**File:** `src/http.ts:119-122`.

### R15 [consistency] — `defaults.ts`

Eight `DEFAULT_*` constants across result, selection, argExample, eventStore, sessions. All
are exported, so the names must stay.

### R16 [consistency] — kebab-case file names

argExample, eventStore, outputSchema, zodCompat, zodSchema and four test files.

### R17 [consistency] — line width 120

### R18 [structure] — folders by concept

### A3 — exported vocabulary objects
