# Which fields become tools, and how

How a root field is projected into a tool: its name, its description, its write hints and the selection it returns, and the options that choose and change each.

- [Name](#name)
- [Choose fields](#choose-fields)
- [Description](#description)
- [Write hints](#write-hints)
- [Selection](#selection)
- [Order of the stages](#order-of-the-stages)

## Name

Names are `snake_case`: `createTodo` becomes `create_todo`, and `parseURLFilter` becomes `parse_url_filter`. The title (`Create Todo`), the description, the operation and every pattern keep the real field name.

```ts
import { applyNameCase, createHttpHandler } from '@cubicecho/graphql-mcp';
import { schema } from './schema.js';

export const handler = createHttpHandler({
  schema,
  // Return undefined to keep the default. A returned name is used as it is.
  toolName: (field, kind) => {
    if (field.name === 'listTodosSingle') return 'get_todo';
    return kind === 'mutation' ? `write_${applyNameCase(field.name)}` : undefined;
  },
});
```

- `nameCase: 'preserve'` keeps field names as they are.
- `toolName` is never re-cased. Case a name with `applyNameCase`, since a hand-written snake_case differs on an acronym run.
- Two fields with one final name throw `duplicate tool name` at build time. A query and a mutation that share a name are the usual cause.

## Choose fields

```ts
import { createHttpHandler } from '@cubicecho/graphql-mcp';
import { schema } from './schema.js';

export const handler = createHttpHandler({
  schema,
  include: ['Query.*', 'createTodo'],
  exclude: ['delete*', 'Mutation.resetDb'],
  filter: (field) => field.name.startsWith('internal') === false,
});
```

- A pattern is a **GraphQL field name**, never a tool name. `*` is a wildcard. A `Query.` or `Mutation.` prefix limits it to that root, and any other prefix throws.
- `exclude` wins over `include`, and `filter` runs after both.
- Omitting `include` keeps every field. An empty `include` exposes nothing, so a computed allow-list fails closed.
- The rules also cover fields added by [`extend`](schema-extensions.md), so an `include` must name those.
- `includeQueries: false`, `includeMutations: false` and `includeDeprecated: false` drop a whole group.
- To choose per caller, use [`toolsFor`](per-request-tools.md), which goes by tool name.

None of this is authorization. Keep permissions on the schema, and see [meta tools](meta-tools.md#what-execute-may-call) for which options `graphql_execute` obeys.

## Description

Built from the SDL, in this order: the field's docstring, its deprecation as `DEPRECATED — <reason>`, its signature, one line per argument (default, deprecation, docstring, and a [shape example](arguments.md#shape-examples)), and the exact selection the tool returns. A deprecated field keeps its tool by default, because it is often the only way to do something. Change the text with [`extensions.mcp` or `decorate`](decorating.md).

## Write hints

Queries are `readOnlyHint: true, idempotentHint: true`. Every mutation is `destructiveHint: true, idempotentHint: false` by default, creates included: the schema says a field writes, not what it writes. All tools set `openWorldHint: true`.

A client uses the hint to decide when to ask the operator, so a hint on every mutation means little. `mutationHints: 'byName'` reads the conventional prefixes:

| Field name | `destructiveHint` | `idempotentHint` |
| --- | --- | --- |
| `create*`, `add*`, `insert*` | `false` | `false` |
| `delete*`, `remove*`, `destroy*` | `true` | `true` |
| anything else | `true` | `false` |

```ts
import { createMcpServer } from '@cubicecho/graphql-mcp';
import { schema } from './schema.js';

export const server = createMcpServer({
  schema,
  mutationHints: 'byName',
  decorate: (tool) => (tool.name === 'run_task' ? { annotations: { destructiveHint: false } } : undefined),
});
```

A prefix matches on a word boundary (`createTask`, `create_task`, `create`, not `creationFor`) and is read from the GraphQL field name, so renaming a tool does not change it. Annotations merge, so overriding one hint keeps the rest.

## Selection

A tool call cannot choose fields, so the selection is generated: every scalar and enum, plus nested objects down to `selectionDepth` (default 2), and `__typename` at each level.

- A field with a required argument is skipped, and so is a type already on the path. The description names each field skipped for an argument, after the selection: `Not selected, because they require arguments: User.avatar(size: Int!)`.
- A union selects each member's fields. An interface selects its own fields, plus an inline fragment per implementation for the fields that implementation adds (`... on User { name }`). An interface with more than 8 implementations (`TOOL_DEFAULTS.maxImplementations`) keeps its own fields only, and the description says so.
- Depth 1 is the return type's own leaves. Each further level multiplies what the server resolves and the agent reads.

```ts
import { createMcpServer } from '@cubicecho/graphql-mcp';
import { schema } from './schema.js';

export const server = createMcpServer({
  schema,
  selectionDepth: (field, kind) => {
    if (kind === 'mutation') return 1;
    return field.name === 'tasks' ? 3 : 2;
  },
});
```

`extensions.mcp.selectionDepth` on a field beats the option, and a `decorate` patch beats both: a patched depth rebuilds the operation, the description and the `outputSchema` together. `descriptor.selectionDepth` says what a tool was built at. When no depth fits, write the selection yourself as an [operation](operations.md).

## Order of the stages

For each field, later stages win: `includeDeprecated`, `exclude`, `include`, `filter`, `extensions.mcp.hidden`, the SDL defaults with the options above, `extensions.mcp` metadata, `decorate`, and last the duplicate-name check on the final name.
