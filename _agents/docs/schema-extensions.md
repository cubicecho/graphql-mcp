# Fields only agents see

Add root fields to the MCP server that the public GraphQL API does not have with `extend`, or replace its whole operation surface with `typesOnly`.

## Add fields

```ts
import { createHttpHandler } from '@cubicecho/graphql-mcp';
import { schema } from './schema.js';

export const handler = createHttpHandler({
  schema,
  extend: {
    typeDefs: /* GraphQL */ `
      extend type Query {
        "How an agent should use this API."
        usageGuide: String!
      }
    `,
    resolvers: { Query: { usageGuide: () => 'List todos before creating one.' } },
  },
});
```

The schemas are merged with `@graphql-tools/schema` before tools are built. The result feeds the tools, the meta tools, the [operations](operations.md) and the default in-process executor. A custom executor must know the fields itself, and a remote endpoint behind `createHttpExecutor` does not.

An `include` list covers the added fields too, so name them in it.

## A surface of your own

`typesOnly: true` drops the base `Query`, `Mutation` and `Subscription` types and keeps every other type, custom scalars and their serializers included. Your operations can use the real types:

```ts
import { createHttpHandler } from '@cubicecho/graphql-mcp';
import { schema } from './schema.js';

interface Todo {
  id: string;
  completed: boolean;
  description: string;
}
const todos: Todo[] = [{ id: '1', completed: false, description: 'Write the docs' }];

export const handler = createHttpHandler({
  schema,
  extend: {
    typesOnly: true,
    typeDefs: /* GraphQL */ `
      type Query {
        "The one search an agent should use. Returns at most 20 todos."
        findTodos(text: String!, status: TodoStatus): [Todo!]!
      }
    `,
    resolvers: {
      Query: {
        findTodos: (_root: unknown, args: { text: string }) =>
          todos.filter((todo) => todo.description.includes(args.text)).slice(0, 20),
      },
    },
  },
});
```

- Declare `type Query`, not `extend type Query`. Either way of leaving it out throws when the handler is built.
- Every field needs a resolver, since the base root resolvers went with their types.

`operations` is the other route to the same goal: it keeps the real resolvers and changes only what is asked of them. `extendSchemaForMcp` and `stripRootTypes` do each step on their own.
