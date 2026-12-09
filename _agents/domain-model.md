# Domain model

What `@cubicecho/graphql-mcp` is made of: its concepts, who may change them, and what always holds. This file
lives at `_agents/domain-model.md` and describes the code **as it is on this branch**. Proposed changes are `M`
items in [coding-standards-todos.md](coding-standards-todos.md) and in the pull request that makes them; they are
written in here by the commit that makes them true. Use these terms, and only these, in code, tests, docs and
reviews.

## Purpose

Turn a GraphQL schema into MCP tools an agent can call. Goals, users and non-goals are in
[vision.md](vision.md); where the code is, in [map.md](map.md).

## Flow

```
schema → (extend) → rules → tool descriptors ┐
operations → operation tools ────────────────┼→ server factory → per-request server → handler → agent
meta tools, custom tools ────────────────────┘
agent's call → argument check → executor → result envelope
```

- **Generated tools:** each allowed root field becomes a descriptor: name, description, input schema, selection
  set and output schema, all from the SDL.
- **Operation tools:** a hand-written document becomes a descriptor of the same shape, and overrides a generated
  one of the same name.
- **Exploring a large schema:** the meta tools search the schema, print types, validate a document and run it,
  under the same rules as the generated tools.
- **Serving:** the server factory prepares everything once; each request gets a fresh server that only
  registers.

Dependencies point from specific to general: `cli` → `transport` → `runtime` → `catalog` → `output` → `input`
→ `core` ([map.md](map.md)).

## Actors

| Actor | Is | Reaches the system through | May change |
| --- | --- | --- | --- |
| Server author | the developer embedding the package | `createHttpHandler`, `createFetchHandler`, `createMcpServerFactory` options, or CLI flags | which fields are tools (rules), names, descriptions, operations, meta and custom tools, the executor and context |
| Agent | an MCP client | `tools/list` and `tools/call` | nothing in the configuration; it reads and, through allowed mutations, writes the upstream data |
| Upstream | the GraphQL server or endpoint | the executor | everything the agent's calls ask, under its own auth |

## Lifecycles

### A tool call

```
listed --tools/call--> arguments checked --ok--> executed --> result envelope
                              \--bad input--> error envelope (BAD_INPUT)
```

The SDK never rejects arguments itself: a gated input passes every value to the callback, which checks them
(`checkArguments` in `runtime/handlers.ts`), so every outcome is the same envelope.

### A server

```
factory prepared (schema, descriptors, executor, search index) --request--> server built, tools registered --> answered, discarded
```

`prepareServer` (`runtime/server.ts`) does the expensive part once; nothing is kept between requests, as the
2026-07-28 protocol has no sessions.

## Invariants

The reasons behind each are in [conventions.md](conventions.md).

| Invariant | Enforced by |
| --- | --- |
| A field the rules deny is neither a tool nor reachable through `execute`, fragments included | `exposureOf` (`catalog/tools.ts`), used by `buildTools` and the `execute` meta tool |
| An `include` list that is present but empty allows nothing | `compileRules` (`catalog/rules.ts`) |
| Mutations run through `execute` only when `allowMutations` is on, and search doesn't show them otherwise | `buildMetaTools` (`runtime/meta.ts`) |
| Every tool result, failures included, is the one JSON envelope | `toCallToolResult` and `runExecutor` (`output/result.ts`), the only formatter |
| The selection a tool sends and the output schema it advertises name the same fields | `returnedFields` (`output/selection.ts`), the one walk both render |
| Each input type becomes one Zod instance, so the listing uses `$ref` instead of copies | the `done` memo in `input/zod-schema.ts` |
| A search index serves only the schema it was built from | `buildMetaTools` throws on a mismatch |
| A search example is shown only if it validates | `exampleFor` (`catalog/search-example.ts`) |
| Tool names are unique after renaming | the duplicate-name check at the end of `buildTools` |

## Glossary

### Serving

- **Schema:** the GraphQL schema the tools are made from; the source of truth for every name and description.
  Owner: `GraphQLSchema`, passed as `schema`.
- **Root field:** a field of `Query` or `Mutation`; each one the rules allow becomes a tool. Owner:
  `RootField` (`catalog/tools.ts`).
- **Tool:** something an agent can call, with a name, a description and the arguments it takes. Owner:
  `ToolDescriptor` (`catalog/tools.ts`) before registration, the SDK's tool after.
- **Operation tool:** a tool made from a hand-written GraphQL operation instead of a root field. Owner:
  `buildOperationTools` (`catalog/operations.ts`).
- **Custom tool:** a tool the server author writes in code, with its own handler. Owner: `CustomTool`
  (`runtime/server.ts`).
- **Rules (include, exclude, filter, hidden):** which root fields become tools, matched on GraphQL field
  names. Owner: `compileRules` (`catalog/rules.ts`), `exposureOf` (`catalog/tools.ts`).
- **Extension (`extend`):** SDL and resolvers only agents see, merged into the schema before tools are made.
  Owner: `extendSchemaForMcp` (`catalog/extend.ts`).
- **Tool selection (`toolsFor`):** the tools one caller may see, chosen per request by name. Owner:
  `ToolSelection` (`runtime/server.ts`).
- **Server factory:** what builds a server per request from work done once. Owner: `createMcpServerFactory`,
  `prepareServer` (`runtime/server.ts`).
- **Handler:** what answers MCP over HTTP on Node or a fetch runtime. Owner: `createHttpHandler`
  (`transport/http.ts`), `createFetchHandler` (`transport/fetch.ts`).
- **Command (`graphql-mcp`):** serves any GraphQL endpoint over stdio or HTTP with no code. Owner: `src/cli/`.

### Calls

- **Executor:** where GraphQL runs: in process against the schema, or over HTTP to an endpoint. Owner:
  `GraphqlExecutor` (`core/types.ts`), `createLocalExecutor`, `createHttpExecutor` (`runtime/executor.ts`).
- **Context:** per-request values handed to the executor, such as the caller's auth. Owner:
  `contextFromRequest` option over HTTP; `ContextSource` (`contextValue` or `contextFactory`, `runtime/server.ts`)
  elsewhere.
- **Selection set:** the fields a generated tool asks for, chosen automatically to a depth. Owner:
  `buildSelectionSet` (`output/selection.ts`).
- **Input schema:** the JSON Schema of a tool's arguments, built from the GraphQL argument types. Owner:
  `argsToZodShape` (`input/zod-schema.ts`).
- **Null branches:** whether a nullable input position also accepts an explicit `null`, and where. Owner:
  `NullBranches` (`core/types.ts`).
- **Shape example:** a short JSON example of an argument's input object, in the tool description. Owner:
  `input/arg-example.ts`.
- **Output schema:** the JSON Schema of what a tool returns. Owner: `buildOutputSchema`
  (`output/output-schema.ts`) for a generated tool, `buildSelectionOutputSchema`
  (`output/selection-output-schema.ts`) for an operation tool.
- **Result envelope:** the one JSON text a tool answers with: data, errors, truncation and paging hints. Owner:
  `output/result.ts`.

### Exploring a schema

- **Meta tools:** `graphql_introspect`, `graphql_search`, `graphql_validate` and `graphql_execute`, for a
  schema too large to list as tools. Owner: `buildMetaTools` (`runtime/meta.ts`).
- **Search index:** every type, field, argument, input field and enum value, ranked by how well it matches the
  agent's words. Owner: `buildSearchIndex` (`catalog/search-index.ts`).
- **Search answer (group):** the hits on one field gathered into one line, with the path from a root field.
  Owner: `SearchGroup`, `groupHits` (`catalog/search-groups.ts`).
- **Example document:** a document that validates, shown under the best search answers. Owner: `exampleFor`
  (`catalog/search-example.ts`).
- **Types involved:** the SDL of the types a rejected document's errors are about, attached to the errors.
  Owner: `runtime/involved-types.ts`.

### Internals

- **Gated input:** the Standard Schema handed to the SDK, which lists a tool's Zod schema but lets every value
  through to the callback. Owner: `input/gated-input.ts`.
- **Prepared server:** the schema projection, descriptors, executor and search index a factory builds once.
  Owner: `PreparedServer` (`runtime/server.ts`).

## Explain test

A server author hands the package a schema and rules. The server factory turns each allowed root field into a
tool, with an input schema, a selection set and an output schema from the SDL, and adds operation tools, meta
tools and custom tools. Each request gets a fresh server from the factory, served by a handler or the command.
An agent lists the tools, or searches the schema with the meta tools; its call is checked against the input
schema, run by the executor with the request's context, and answered with the result envelope.
