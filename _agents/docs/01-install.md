# Install and serve a first schema

What to install, the smallest HTTP server that turns a GraphQL schema into MCP tools, and what those tools look like to a client.

```sh
npm install @cubicecho/graphql-mcp @cubicecho/mcp-host @modelcontextprotocol/server graphql zod
```

Node 22 or later, ESM only. `@cubicecho/mcp-host` (1), `@modelcontextprotocol/server` (2.4 or later), `graphql` (16 or 17) and `zod` (4.2 or later) are peer dependencies; `@cubicecho/mcp-host` brings its own peers, `@modelcontextprotocol/node` and `@modelcontextprotocol/client`. Install one copy of each: the SDK reads the app's `zod` schemas, and graphql-js refuses a schema built by another copy of itself. Upgrading from 3.x: see `MIGRATING-4.md`.

## Beside a GraphQL server

`createHttpHandler` returns a Node `(req, res)` handler. Mount it on a route next to `/graphql`.

```ts
import { createHttpHandler } from '@cubicecho/graphql-mcp';
import express from 'express';
import { schema } from './schema.js'; // an executable GraphQLSchema

const app = express();
app.use(express.json());
app.all('/mcp', createHttpHandler({ schema }));
app.listen(4000);
```

Each request gets its own server, on either protocol era, and nothing has to be closed. Mount with `app.all`, so a 2026-07-28 client's `GET` for `subscriptions/listen` arrives too. Without Express, see [transports](transports.md).

Operations run in-process against `schema`, through its own resolvers. A schema made with `buildSchema` has none, so pass a `rootValue` through an [executor](executors-and-context.md), and a separate GraphQL server is reached with `createHttpExecutor`.

## What a client sees

Every `Query` and `Mutation` root field becomes one tool. For this schema:

```graphql
type User { id: String! }

type Todo {
  id: String!
  completed: Boolean!
  description: String!
  createdBy: User!
}

input CreateTodoInput { userId: String!, description: String! }

type Query {
  todo(id: String!): Todo
  todos: [Todo!]!
}

type Mutation {
  "Create a new todo for a user."
  createTodo(input: CreateTodoInput!): Todo!
}
```

the tools are `todo`, `todos` and `create_todo`. `create_todo` takes the same `input`, sent as a GraphQL variable, and runs:

```graphql
mutation createTodo($input: CreateTodoInput!) {
  createTodo(input: $input) { id completed description createdBy { id __typename } __typename }
}
```

Its description is built from the SDL:

```text
Create a new todo for a user.

GraphQL mutation: `createTodo` → `Todo!`

Arguments (`shape:` shows a minimal JSON example — required fields only):
- `input`: `CreateTodoInput!`
  shape: {"userId":"string","description":"string"}

Returns this fixed selection (chosen automatically — not requestable):
{ id completed description createdBy { id __typename } __typename }
```

Subscriptions never become tools, because MCP has no streaming tool result.

## Which function to call

| Call | For |
| --- | --- |
| `createHttpHandler` | Node HTTP servers and Express |
| `createFetchHandler` | `Request`/`Response` runtimes: Workers, Deno, Bun, Hono |
| `createMcpServerFactory` | stdio through `serveStdio`, or any `@cubicecho/mcp-host` door |
| `createMcpServer` | One server, for a transport you connect yourself |
| `createServerFactory` | Minting servers yourself, one schema projection shared by all of them |
| `registerGraphqlTools` | Adding generated tools to an `McpServer` you own |
| `buildTools`, `buildOperationTools` | The tool descriptors alone, with no SDK and no executor |

The first five take the same tool options. The rest of the pages describe them.
