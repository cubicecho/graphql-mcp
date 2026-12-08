# AGENTS.md

`@cubicecho/graphql-mcp`: middleware that turns a GraphQL schema into a
[Model Context Protocol](https://modelcontextprotocol.io/) server. Each `Query`/`Mutation` root field is
projected into an MCP **tool**, described from the SDL (field and argument descriptions, types) so an AI can
discover and call your API. It is designed to run **side-by-side** with a GraphQL server: mounted on a route
in the same app, or as its own process forwarding to a remote GraphQL endpoint.

## Commands

| | |
| --- | --- |
| `npm ci` | installs what the lockfile says |
| `npm run check` | `check:biome` (lint and format), then `check:types` (`typecheck` and `typecheck:tests`) |
| `npm run format` | `biome format --write` |
| `npm run typecheck` | `tsc --noEmit` over `src` |
| `npm run typecheck:tests` | the same with `*.test.ts`; `node --test` strips types, so this is the only gate on them |
| `npm test` | `node --test` over `src/**/*.test.ts`, stripping types |
| `npm run coverage` | the same with coverage thresholds |
| `npm run build` | `tsc` into `dist/` |
| `npm run llms` | writes `llms.txt` from `_agents/docs/` and the exports; gitignored |
| `npm run bench:search` | how often `graphql_search` shows the answer to a fixed set of questions, how often its example document runs it, and how large its answers are (`bench/search/`); `-- --remote` adds two public APIs, `-- --verbose` lists each case. Not in CI |
| `npm run docs:check` | page sizes, links, the README pointer, and what ships; run `llms` first |

`prepack` runs `build` and `llms`, so the published `llms.txt` always matches.

**Run the gate before you commit or push**, in the workflow's own order. A push that fails CI blocks the
release job behind it:

```bash
npx biome check .        # `npm run format` first if this reports formatting
npm run typecheck && npm run typecheck:tests
npm test && npm run coverage && npm run build
npm run llms && npm run docs:check
```

**And run the suite against the other graphql major.** The lockfile pins graphql 16, so CI's graphql 17 leg is
never exercised locally:

```bash
npm install --no-save graphql@^17 && npm test   # `npm ci` to restore
```

Every MCP test runs on both protocol eras through `BOTH_ERAS` from `@cubicecho/mcp-host/testing`; write new ones
the same way, and never spell a protocol date in a test.

How a change passes locally and fails there is in [`_agents/conventions.md`](_agents/conventions.md#ci).

## Stack

- TypeScript 5.7+, strict, ESM only, "erasable syntax only" (no enums, namespaces or parameter properties) so
  the source runs unbuilt under Node's type stripping.
- Source uses `.ts` import specifiers. Run it with `node --experimental-strip-types`; `tsc` (with
  `rewriteRelativeImportExtensions`) rewrites them to `.js` and emits `dist/`. Node >= 22.
- Tests use Node's built-in runner, with **no test framework dependency**.
- [Biome](https://biomejs.dev/). Every `if`/loop body is a braced block (`useBlockStatements`).
- `@graphql-tools/schema` and `minisearch` (search ranking) are the only runtime dependencies. `@cubicecho/mcp-host` (`^1`), `graphql` (`>=16 <18`)
  and `zod` (`^4.2`) are **peer deps**. Reach the SDK through `@cubicecho/mcp-host`, and never through a private
  field. Express is not a dependency.

## Layout

Folders import downward only: `cli` → `transport` → `runtime` → `catalog` → `output` → `input` → `core`. No folder has
an index file; a module imports the file it needs.

| Path | Holds |
| --- | --- |
| `src/index.ts` | the public API; the only file that re-exports |
| `src/core/` | what every other folder shares and no one concept owns: types, defaults, errors, the zod aliases, test fixtures |
| `src/input/` | the arguments a tool takes: GraphQL args to Zod, the `shape:` examples |
| `src/output/` | what a tool returns: selections, output schemas, paging hints, the result envelope |
| `src/catalog/` | which tools exist and what each one says: fields, operations, rules, `extend` |
| `src/runtime/` | registering tools on a server and running their calls: server, argument checks, executors, meta tools |
| `src/transport/` | serving over HTTP through `@cubicecho/mcp-host`: Node, fetch, the per-request factory |
| `src/cli/` | the `graphql-mcp` command: arguments, then serving an endpoint over stdio or HTTP. Nothing else imports it |
| `src/**/*.test.ts` | each test sits beside the module it tests |
| `_agents/docs/` | pages for agents using the package; they ship with it |

## Always

- Run the gate above before a commit, and `npm run llms` and `npm run docs:check` after a docs change.
- Update `_agents/docs/` with an API change. The README keeps the pitch, the install and one quick start, with
  absolute links.
- Read the entries of [`_agents/conventions.md`](_agents/conventions.md) that touch your change, and keep them
  true.
- Give every function and method a TSDoc block: a description of at most four sentences, a blank line, then
  `@param name - …` for each parameter (`@param [name] - …` when optional) and `@returns …` unless it returns
  nothing. No `{type}` annotations. The first sentence must stand alone: `agent-docs llms` takes it as the
  index entry of that export.
- Keep a comment in a function body to two lines. Keep the one fact that stops a reader undoing a decision;
  the longer history goes in `_agents/conventions.md` or the commit message.
- Name files in kebab-case (`zod-schema.ts`, `gated-input.ts`). A new module goes in the folder whose phrase
  above covers it.
- Use [Conventional Commits](https://www.conventionalcommits.org/), imperative, under ~72 characters, one
  logical change per commit. They **drive releases**: `feat:` minor, `fix:` patch, a `BREAKING CHANGE:` footer
  major; `chore:`/`docs:`/`test:`/`ci:` don't publish.
- Bring `main` in with `git merge` (or `git pull --no-rebase`).

## Ask first

- A new dependency. Avoid adding libraries unless writing it ourselves isn't worth the effort (the GraphQL→Zod
  mapping is hand-written).
- A public API change: anything exported from `src/index.ts`.
- Reopening a [settled decision](_agents/decisions.md). Only against new evidence.

## Never

- `git rebase` or `git pull --rebase`. It rewrites commits already published on `main` that release tags
  point at.
- A `utils` or `helpers` folder.
- A hardcoded domain type. The schema is the source of truth.
- Importing `ZodTypeAny` or `ZodRawShape` from `zod`; use `AnyZodType` and `ZodShape` from `src/core/zod-compat.ts`.
- Formatting a result anywhere but `src/output/result.ts`.
- Sharing one `McpServer` across concurrent stateless requests.
- Hand-editing or committing `llms.txt` or `_agents/docs/exports/`, writing the version in prose, or editing
  the version or `CHANGELOG.md`; releases write those.

## Releases

`.github/workflows/test.yml` runs the gate on every push, once per graphql major (`^16`, `^17`).
`.github/workflows/release.yml` runs after it succeeds on `main`, with semantic-release. Details are in
[`_agents/conventions.md`](_agents/conventions.md#ci).

## Pointers

- [`_agents/conventions.md`](_agents/conventions.md): the architecture, its invariants and why each holds.
- [`_agents/decisions.md`](_agents/decisions.md): what was decided against.
- [`_agents/coding-standards-todos.md`](_agents/coding-standards-todos.md): findings of the coding-standards
  audit.
- Deferred work is tracked as [GitHub issues](https://github.com/cubicecho/graphql-mcp/issues), not in a file.

The docs rules are in the `agent-docs-standards` skill.
