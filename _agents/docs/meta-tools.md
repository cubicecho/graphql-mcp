# Schema-exploration tools

Let an agent navigate a schema too large to list with `metaTools`: look up types, search, validate a document and run one, and what limits the documents it may run.

```ts
import { createHttpHandler } from '@cubicecho/graphql-mcp';
import { schema } from './schema.js';

export const handler = createHttpHandler({
  schema,
  includeQueries: false, // no generated tools
  includeMutations: false,
  metaTools: { allowMutations: true }, // without this, mutations are refused
});
```

| Tool | Does |
| --- | --- |
| `graphql_introspect` | With no argument, the callable root fields and every type name. With `type`, that type's SDL, and a JSON shape example for an input type |
| `graphql_search` | Finds types and fields by substring in names and descriptions. `limit` defaults to 50 |
| `graphql_validate` | Checks a document without running it. Errors come with the SDL of the types they name |
| `graphql_execute` | Runs a document with `variables` and `operationName`. A document that fails validation is answered like `validate` |

`metaTools: true` adds all four beside the generated tools. A `tools` entry of the same name replaces a meta tool, and a meta tool replaces an operation or a generated tool.

```ts
import { createHttpHandler } from '@cubicecho/graphql-mcp';
import { schema } from './schema.js';

export const handler = createHttpHandler({
  schema,
  metaTools: {
    tools: ['introspect', 'search', 'execute'],
    prefix: 'todo_api_', // default 'graphql_'
    include: ['Query.*'], // default: the server's include
    exclude: ['Query.auditLog'], // default: the server's exclude
    filter: (field) => field.name.startsWith('internal') === false, // default: the server's filter
    allowMutations: false, // default: includeMutations
    maxChars: 20_000, // default: the server's maxChars
  },
});
```

Keep `introspect` with `execute`: the description of `execute` points to it, and nothing else shows the schema.

## Errors that bring the schema

When `validate` or `execute` rejects a document, the answer lists the errors, then the SDL of the types they are about, under `Types involved:`. For `Cannot query field "nme" on type "Country"` that is `type Country { … }`, so the agent can fix the document without calling `introspect`. The types come from where each error points in the document (the type a field was selected on, an argument's or input field's type, a variable's type) and from type names quoted in the message.

- An input type comes with its JSON shape example, as `introspect` prints it.
- `Query` and `Mutation` list only the fields `execute` may call. `Mutation` is left out when mutations are off, and `Subscription` always.
- Built-in scalars and introspection types are left out.
- Types are added in order while the answer fits `maxChars`. One that doesn't fit is named at the end, never cut.

## What execute may call

Every root field of the document is checked, through fragments and aliases, against the `include` and `exclude` patterns, `filter`, `extensions.mcp.hidden` and `allowMutations`. Subscriptions are refused.

| Server option | `graphql_execute` |
| --- | --- |
| `include`, `exclude`, `filter` | Obeys them |
| `extensions.mcp.hidden` | Refuses the field |
| `includeMutations: false` | Refuses mutations, unless `allowMutations: true` |
| `includeQueries: false` | Still runs queries |
| `includeDeprecated: false` | Does not read it, so deprecated fields stay callable |
| `toolsFor` | Can leave out `graphql_execute` itself, and does not limit what it runs |

Use `exclude` or `filter` for a field no agent may call, and permissions on the schema for anything that matters. `introspect` with a type name, and `validate`, see the whole schema, denied fields included. Documents are validated with graphql-js's standard rules only, so there is no depth or cost limit.

`graphql_execute` is one tool, so with mutations allowed it is annotated destructive for reads too.

A document that runs is answered with the [usual envelope](results.md). The other three tools, and a refused document, answer in prose.
