<!-- AI agents: read llms.txt and _agents/docs/ for the full, version-matched API. -->

# @cubicecho/graphql-mcp

Turn a GraphQL schema into a [Model Context Protocol](https://modelcontextprotocol.io/) server. Every
`Query` and `Mutation` root field becomes an MCP tool, described from the SDL, so an AI can discover and
call your API. The server runs beside your GraphQL server: mount one HTTP handler on a route in the same
app, or run it as its own process that forwards to a GraphQL endpoint.

The schema stays the source of truth. Names, descriptions, argument types, defaults and deprecations come
from it, calls go through its resolvers, and results come back as JSON an agent can act on. From there you
can choose which fields are exposed and to whom, reshape a tool whose arguments agents get wrong, write
the operations yourself, or offer tools that explore a schema too large to list.

## Install

```sh
npm install @cubicecho/graphql-mcp @cubicecho/mcp-host graphql zod
```

Node 22 or later, ESM only. All but the first are peer dependencies: `@cubicecho/mcp-host` 1, which brings the MCP SDK,
`graphql` 16 or 17, and `zod` 4.2 or later. It serves 2026-07-28
clients and 2025-era clients from the same handler. Upgrading from 4.x: see [MIGRATING-5.md](https://github.com/cubicecho/graphql-mcp/blob/main/MIGRATING-5.md); from 3.x, [MIGRATING-4.md](https://github.com/cubicecho/graphql-mcp/blob/main/MIGRATING-4.md) first.

## Quick start

Save this as `quick-start.mjs` and run `node quick-start.mjs`.

```js
import http from 'node:http';
import { createHttpHandler, createLocalExecutor } from '@cubicecho/graphql-mcp';
import { buildSchema } from 'graphql';

const schema = buildSchema(`
  "A todo, able to be marked as completed"
  type Todo {
    id: ID!
    completed: Boolean!
    description: String!
  }

  type Query {
    "List every todo."
    todos: [Todo!]!
  }

  type Mutation {
    "Mark a todo completed, or not."
    setCompleted(id: ID!, completed: Boolean!): Todo
  }
`);

const todos = [{ id: '1', completed: false, description: 'Write the docs' }];
const rootValue = {
  todos: () => todos,
  setCompleted: ({ id, completed }) => {
    const todo = todos.find((item) => item.id === id);
    return todo ? Object.assign(todo, { completed }) : null;
  },
};

const mcp = createHttpHandler({
  schema,
  // Leave this out for a schema with its own resolvers.
  executor: createLocalExecutor(schema, { rootValue }),
  maxBodyBytes: 1_000_000,
});

http
  .createServer((req, res) => {
    mcp(req, res).catch((error) => {
      console.error(error);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  })
  .listen(4000, () => console.log('MCP server on http://localhost:4000'));
```

Point an MCP client at `http://localhost:4000` over Streamable HTTP, and it lists two tools, `todos` and
`set_completed`. In an Express app, mount the handler instead: `app.all('/mcp', createHttpHandler({ schema }))`.

## Documentation

- [Install and serve a first schema](https://github.com/cubicecho/graphql-mcp/blob/main/_agents/docs/01-install.md)
- [Choose a tool surface](https://github.com/cubicecho/graphql-mcp/blob/main/_agents/docs/choosing-a-surface.md): generated, curated or exploratory
- [Which fields become tools](https://github.com/cubicecho/graphql-mcp/blob/main/_agents/docs/tools-from-fields.md): names, filters, write hints, selection depth
- [Arguments](https://github.com/cubicecho/graphql-mcp/blob/main/_agents/docs/arguments.md): custom scalars, defaults, shape examples
- [Shrink the input schemas](https://github.com/cubicecho/graphql-mcp/blob/main/_agents/docs/input-size.md): null branches, pruning input fields
- [What a tool returns](https://github.com/cubicecho/graphql-mcp/blob/main/_agents/docs/results.md): errors, truncation
- [Executors and context](https://github.com/cubicecho/graphql-mcp/blob/main/_agents/docs/executors-and-context.md): where GraphQL runs, and auth
- [Choose the tools per request](https://github.com/cubicecho/graphql-mcp/blob/main/_agents/docs/per-request-tools.md)
- [Change what a tool says and takes](https://github.com/cubicecho/graphql-mcp/blob/main/_agents/docs/decorating.md)
- [Hand-written operations](https://github.com/cubicecho/graphql-mcp/blob/main/_agents/docs/operations.md)
- [Fields only agents see](https://github.com/cubicecho/graphql-mcp/blob/main/_agents/docs/schema-extensions.md)
- [Schema-exploration tools](https://github.com/cubicecho/graphql-mcp/blob/main/_agents/docs/meta-tools.md)
- [Custom tools, prompts and resources](https://github.com/cubicecho/graphql-mcp/blob/main/_agents/docs/custom-tools.md)
- [Serve it](https://github.com/cubicecho/graphql-mcp/blob/main/_agents/docs/transports.md): Node, fetch runtimes, stdio, extensions
- [Serve any endpoint from the command line](https://github.com/cubicecho/graphql-mcp/blob/main/_agents/docs/cli.md): `npx @cubicecho/graphql-mcp --endpoint <url>`
- [Common mistakes](https://github.com/cubicecho/graphql-mcp/blob/main/_agents/docs/common-mistakes.md)
- [Every export](https://cdn.jsdelivr.net/npm/@cubicecho/graphql-mcp/llms.txt), as `llms.txt`
- [Changelog](https://github.com/cubicecho/graphql-mcp/blob/main/CHANGELOG.md)

## License

[MIT](https://github.com/cubicecho/graphql-mcp/blob/main/LICENSE)
