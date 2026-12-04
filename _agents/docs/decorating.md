# Change what a tool says and takes

Add guidance to a tool's description, change its hints or title, or give it a simpler argument shape than its field, through `extensions.mcp` or the `decorate` callback.

## In the schema

`extensions.mcp` on a field is read when tools are built:

```ts
import { createHttpHandler, type McpFieldExtensions } from '@cubicecho/graphql-mcp';
import { GraphQLList, GraphQLObjectType, GraphQLSchema, GraphQLString } from 'graphql';

const mcp: McpFieldExtensions = {
  appendDescription: 'Prefer this over `todo` when listing.',
  title: 'List Todos',
  annotations: { openWorldHint: false },
};

const schema = new GraphQLSchema({
  query: new GraphQLObjectType({
    name: 'Query',
    fields: {
      todos: {
        type: new GraphQLList(GraphQLString),
        resolve: () => ['Write the docs'],
        extensions: { mcp },
      },
    },
  }),
});

export const handler = createHttpHandler({ schema });
```

The keys are `hidden`, `name`, `title`, `description`, `appendDescription`, `annotations`, `selectionDepth`, `nullBranches` and `exampleDepth`. `name` wins over `toolName`.

## In code

`decorate` is the last word on each generated tool. Return a partial descriptor, or `undefined` to keep it.

```ts
import { createHttpHandler } from '@cubicecho/graphql-mcp';
import { schema } from './schema.js';

export const handler = createHttpHandler({
  schema,
  decorate: (tool, _field, kind) =>
    kind === 'mutation' ? { description: `${tool.description}\n\nConfirm with the user first.` } : undefined,
});
```

- `tool.name` is the final tool name (`create_todo`), and `field.name` is the GraphQL one.
- A key set to `undefined` is ignored, and `annotations` merge.
- A new `title` also sets `annotations.title`.
- A new `selectionDepth` or `nullBranches` rebuilds the query, the schemas and the description first, and the rest of the patch goes over that.
- `query`, `operationName` and `argNames` must agree with each other.
- `decorate` runs on generated tools only, not on operations, meta tools or custom tools.

## Rewrite the arguments

`mapArgs` lets a tool take one shape and send another. Set it with a new `inputSchema` and `description`:

```ts
import { createHttpHandler } from '@cubicecho/graphql-mcp';
import { z } from 'zod';
import { schema } from './schema.js';

export const handler = createHttpHandler({
  schema,
  decorate: (tool) =>
    tool.name === 'tasks'
      ? {
          inputSchema: { id: z.string() },
          description: 'Fetch one task by id.',
          mapArgs: (args) => ({ where: { id: { eq: args.id } } }),
        }
      : undefined,
});
```

- The arguments were already checked against the advertised `inputSchema`. Unknown keys are still rejected.
- The mapper may be async. Its second argument is the SDK's per-call context (`ServerContext`).
- Every key it returns must be a variable the operation declares, or the call is a `BAD_TOOL_CONFIG` error.
- A mapper that throws is a `BAD_INPUT` error with its message, so argument rules can live there.
- `mapArgs` with `inputSchema` and no `description` throws when the server is built, because the generated text describes arguments the tool no longer takes. A mapper that keeps the shape, such as one that adds a tenant id, sets neither.

`graphql_introspect` still prints the field as the schema has it. Only this tool's arguments changed.
