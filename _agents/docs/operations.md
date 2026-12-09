# Hand-written operations as tools

Expose GraphQL documents you wrote as tools with `operations`, choosing the name, the selection and the prose, and how they combine with the generated tools.

```ts
import { globSync, readFileSync } from 'node:fs';
import { createHttpHandler } from '@cubicecho/graphql-mcp';
import { Source } from 'graphql';
import { schema } from './schema.js';

export const handler = createHttpHandler({
  schema,
  operations: globSync('mcp/*.graphql').map((path) => new Source(readFileSync(path, 'utf8'), path)),
});
```

The option takes documents, never paths: source text, a `Source`, a parsed `DocumentNode`, or a list of them. Use a `Source` for a file, since its name appears in every error.

```graphql
# Every task on the board, newest first.
# Use this instead of filtering the raw table.
query openTasks(
  # How many to return.
  $limit: Int! = 20
) {
  tasks(where: { status: { eq: OPEN } }, limit: $limit) {
    id
    title
    assignee { name }
  }
}
```

- **The operation name is the tool name**, through `nameCase`: `open_tasks`. Two operations that become the same name (`openTasks` and `open_tasks`) throw at startup.
- **Comments are the prose.** The `#` lines directly above the operation and above each variable become their descriptions. A blank line ends the block. A document parsed with `noLocation` has none.
- **Variables are the arguments.** `$limit: Int! = 20` is optional, with a default of 20.
- **Write hints** follow the operation name under `mutationHints: 'byName'`.
- **Fragments** may be in another document. Each tool carries only those it uses, and unused ones are allowed.
- **The output schema follows the selection.** `descriptor.outputSchema` is built from what the document selects: fragments, aliases as keys, `__typename`, and one branch per type a union or interface selection can return. A field under `@include` or `@skip` is optional. With one root field it describes that field's value, as a generated tool's does; with several it is an object keyed by their response names.
- A `$limit`/`$offset` pair earns the same [truncation advice](results.md#truncation) as a paging field.

## Checked at startup

A syntax error, an unknown field, a wrong variable type, a duplicate or anonymous operation, a subscription, or sources with no operation in them throw when the handler is built, with the file and position:

```text
graphql-mcp: `operations` failed to validate against the schema:
  - Cannot query field "titel" on type "Task". Did you mean "title"? (tasks.graphql:7:5)
```

An empty list is not an error and adds no tools, so check that a glob matched something.

## With the generated tools

An operation replaces a generated tool of the same name and keeps its place in the listing. A meta tool or a `tools` entry of that name replaces the operation. `include: []` leaves only what you wrote:

```ts
import { createHttpHandler } from '@cubicecho/graphql-mcp';
import { schema } from './schema.js';

export const handler = createHttpHandler({
  schema,
  include: [],
  operations: 'query todo_titles { todos { id description } }',
});
```

| Option | On operation tools |
| --- | --- |
| `nameCase`, `scalars`, `inputField`, `mutationHints`, `maxChars`, `contextValue`, `contextFactory`, `executor`, `extend` | Applies |
| `nullBranches` | As a string, `{ byType }` or `{ byParent }`. A per-field callback is ignored |
| `exampleDepth` | As a number. A callback is ignored |
| `include`, `exclude`, `filter`, `includeQueries`, `includeMutations` | Does not apply |
| `selectionDepth`, `toolName`, `extensions.mcp`, `decorate` | Does not apply. Edit the document |
| `toolsFor` | Applies, by tool name |

So an operation may select a root field that `exclude` denies: it is your own code, trusted like a custom tool's handler. Documents are validated against the extended schema, so an operation may select a field added by [`extend`](schema-extensions.md).

`buildOperationTools(schema, documents, options)` returns the descriptors alone.
