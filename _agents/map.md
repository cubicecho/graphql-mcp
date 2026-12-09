# Map

Where things are in `@cubicecho/graphql-mcp`. This file lives at `_agents/map.md` and describes the code as it
is on this branch. What the concepts are is in [domain-model.md](domain-model.md); why it is shaped this way, in
[decisions/](decisions/).

## Running pieces

```mermaid
flowchart LR
  agent[MCP client / agent] -->|MCP over HTTP or stdio| handler[Handler: http.ts, fetch.ts or the CLI]
  handler -->|per request| server[McpServer with the tools]
  server -->|ExecutorRequest| executor[Executor]
  executor -->|in process| schema[(GraphQL schema + resolvers)]
  executor -->|HTTP POST| upstream[Remote GraphQL endpoint]
```

## Packages

One package. `@cubicecho/mcp-host` (serving, protocol eras, extensions), `graphql` and `zod` are peer
dependencies; `@graphql-tools/schema` and `minisearch` are the runtime ones.

## Folders

Folders import downward only: `cli` → `transport` → `runtime` → `catalog` → `output` → `input` → `core`. No
folder has an index file; a module imports the file it needs.

| Path | Holds |
| --- | --- |
| `src/index.ts` | the public API; the only file that re-exports |
| `src/core/` | what every other folder shares and no one concept owns: types, defaults, errors, the zod aliases, test fixtures |
| `src/input/` | the arguments a tool takes: GraphQL args to Zod, the `shape:` examples |
| `src/output/` | what a tool returns: selections, output schemas, paging hints, the result envelope |
| `src/catalog/` | which tools exist and what each one says: fields, operations, rules, `extend`, the search index and its answers |
| `src/runtime/` | registering tools on a server and running their calls: server, argument checks, executors, meta tools, `loadSchema` |
| `src/transport/` | serving over HTTP through `@cubicecho/mcp-host`: Node, fetch, the per-request factory |
| `src/cli/` | the `graphql-mcp` command: flags and environment, then stdio or HTTP through the public API. Nothing else imports it |
| `src/**/*.test.ts` | each test sits beside the module it tests |
| `bench/search/` | the search benchmark: questions, a runner, schema fixtures; not in CI |
| `_agents/docs/` | pages for agents using the package; they ship with it |

## Entry points

| Entry | Starts or exposes |
| --- | --- |
| `src/index.ts` | the package's public exports |
| `src/cli/main.ts` | the `graphql-mcp` bin (`dist/cli/main.js`) |
| `bench/search/run.ts` | `npm run bench:search` |

## Outside systems

| System | Direction | Through |
| --- | --- | --- |
| A remote GraphQL endpoint | calls it, and introspects it for `loadSchema` | `runtime/executor.ts` (`createHttpExecutor`), `runtime/load-schema.ts` |
| MCP clients | answers them | `transport/`, `cli/serve.ts`, through `@cubicecho/mcp-host` |
| AniList and countries public APIs | read, only with `bench:search -- --remote` | `bench/search/remote.ts` |

## Generated and vendored

Not edited by hand.

| Path | Made by | In git |
| --- | --- | --- |
| `dist/` | `npm run build` | no |
| `llms.txt`, `_agents/docs/exports/` | `npm run llms` | no |
| `CHANGELOG.md`, the `version` in `package.json` | semantic-release on `main` | yes, committed by the release |
| `bench/search/fixtures/*.graphql` (but `library.graphql`) | copied from the cubicecho services named in `bench/search/fixtures/README.md` | yes |
