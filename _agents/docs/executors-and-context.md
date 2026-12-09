# Executors and per-request context

Where a tool's GraphQL operation runs, in-process, over HTTP or in code of your own, and how the caller's identity reaches the resolvers.

- [In-process](#in-process)
- [Over HTTP](#over-http)
- [A schema from the endpoint](#a-schema-from-the-endpoint)
- [Your own executor](#your-own-executor)
- [Context](#context)

## In-process

The default is `createLocalExecutor(schema)`, which calls graphql-js `execute` with the schema's own resolvers. Build it yourself for a `rootValue`, or for a context when a call has none:

```ts
import { createLocalExecutor, createMcpServer } from '@cubicecho/graphql-mcp';
import { buildSchema } from 'graphql';

const schema = buildSchema('type Query { hello(name: String!): String! }');
const rootValue = { hello: ({ name }: { name: string }) => `Hello, ${name}` };

export const server = createMcpServer({
  schema,
  executor: createLocalExecutor(schema, { rootValue, contextValue: { db: 'default' } }),
});
```

It runs the operation and nothing else. Plugins, depth limits and middleware on your `/graphql` endpoint (Yoga, Apollo) are not on this path. Put rules in the schema, or forward over HTTP.

## Over HTTP

```ts
import { createHttpExecutor, createHttpHandler } from '@cubicecho/graphql-mcp';
import { schema } from './schema.js'; // only read to derive the tools

export const handler = createHttpHandler({
  schema,
  contextFromRequest: (req) => ({ authorization: req.headers.authorization ?? '' }),
  executor: createHttpExecutor('http://localhost:4000/graphql', {
    headers: (context) => ({ authorization: (context as { authorization: string }).authorization }),
  }),
});
```

- `headers` is a record, or a function of the call's context. That context is `undefined` unless `contextValue`, `contextFactory` or `contextFromRequest` is set.
- A non-2xx response becomes `GraphQL endpoint responded 400 Bad Request`, and its body is not read. An endpoint that answers GraphQL errors with a 400 hides them.
- A body that is not JSON, or has neither `data` nor `errors`, is reported as an error too.
- `fetch` replaces the global `fetch`.
- A call that gets no answer within `timeoutSeconds` (default `UPSTREAM_DEFAULTS.timeoutSeconds`, 30) becomes `GraphQL endpoint did not answer within 30 seconds.`
- When the agent cancels a tool call, the request is aborted: tools pass the MCP request's `signal` in `GraphqlRequest.signal`.
- Fields added by [`extend`](schema-extensions.md) are unknown to the remote endpoint.

## A schema from the endpoint

With no schema in code, `loadSchema` introspects the endpoint, or reads a file of SDL or introspection JSON:

```ts
import { createHttpExecutor, createHttpHandler, loadSchema } from '@cubicecho/graphql-mcp';

const endpoint = 'https://api.example.com/graphql';
const headers = { authorization: `Bearer ${process.env.API_TOKEN}` };

export const handler = createHttpHandler({
  schema: await loadSchema(endpoint, { headers }), // or loadSchema('schema.graphql')
  executor: createHttpExecutor(endpoint, { headers }),
});
```

- A URL starting `http://` or `https://` is introspected; a path ending `.json` is an introspection result, with or without `data`; any other path is SDL.
- Introspection takes `timeoutSeconds` and `signal` like the executor, and throws when the endpoint does not answer in time.
- The schema has no resolvers, so pair it with `createHttpExecutor`. An endpoint that refuses introspection needs a file.
- The [`graphql-mcp` command](cli.md) does this from the command line.

## Your own executor

An executor is one function. It may throw: the error is returned in the [envelope](results.md). A call the agent cancels carries an aborted `request.signal`; pass it to whatever the executor waits on.

```ts
import { createMcpServer, type GraphqlExecutor } from '@cubicecho/graphql-mcp';
import { graphql } from 'graphql';
import { schema } from './schema.js';

const executor: GraphqlExecutor = async ({ query, variables, operationName, context }) => {
  const started = Date.now();
  const result = await graphql({
    schema,
    source: query,
    variableValues: variables,
    operationName,
    contextValue: context,
  });
  console.error(`${operationName} took ${Date.now() - started} ms`);
  return { data: result.data, errors: result.errors?.map((error) => error.toJSON()) };
};

export const server = createMcpServer({ schema, executor });
```

## Context

Over HTTP, derive it from the request:

```ts
import { createHttpHandler } from '@cubicecho/graphql-mcp';
import { schema } from './schema.js';

export const handler = createHttpHandler({
  schema,
  contextFromRequest: async (req) => ({ token: req.headers.authorization }),
});
```

Anywhere else, pass a fixed `contextValue`, or a `contextFactory` of the SDK's per-call context (`ServerContext`):

```ts
import { createMcpServer } from '@cubicecho/graphql-mcp';
import { schema } from './schema.js';

export const server = createMcpServer({
  schema,
  contextFactory: (extra: unknown) => ({ auth: (extra as { http?: { authInfo?: unknown } }).http?.authInfo }),
});
```

- `contextFromRequest` wins over both.
- Give `contextValue` or `contextFactory`, not both: both throws when the server is built. A function given as
  `contextValue` is the context itself and is never called.
- A factory runs once per tool call, not per request. With [`toolsFor` or `serverFor`](per-request-tools.md), `contextFromRequest` runs once per request instead, before the choice.
- A [custom tool](custom-tools.md) receives the SDK's per-call context, not this one.
- SDK 2's per-call context carries `http.authInfo` but not the request's headers. Read headers in `contextFromRequest`.
