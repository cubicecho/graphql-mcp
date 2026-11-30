# Executors and per-request context

Where a tool's GraphQL operation runs, in-process, over HTTP or in code of your own, and how the caller's identity reaches the resolvers.

- [In-process](#in-process)
- [Over HTTP](#over-http)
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

- `headers` is a record, or a function of the call's context. That context is `undefined` unless `context` or `contextFromRequest` is set.
- A non-2xx response becomes `GraphQL endpoint responded 400 Bad Request`, and its body is not read. An endpoint that answers GraphQL errors with a 400 hides them.
- A body that is not JSON, or has neither `data` nor `errors`, is reported as an error too.
- `fetch` replaces the global `fetch`.
- Fields added by [`extend`](schema-extensions.md) are unknown to the remote endpoint.

## Your own executor

An executor is one function. It may throw: the error is returned in the [envelope](results.md).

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

Anywhere else, pass `context`, as a value or as a factory of the SDK's per-call `extra`:

```ts
import { createMcpServer } from '@cubicecho/graphql-mcp';
import { schema } from './schema.js';

export const server = createMcpServer({
  schema,
  context: (extra: unknown) => ({ sessionId: (extra as { sessionId?: string }).sessionId }),
});
```

- `contextFromRequest` wins over `context`.
- A function is always called as a factory. To pass a function as the context, return it from one.
- Both run once per tool call, not per request. With [`toolsFor` or `serverFor`](per-request-tools.md), `contextFromRequest` runs once per request instead, before the choice.
- With [`sessions`](sessions.md), `contextFromRequest` is given the request that **started the session** for every later call. Use the `context` factory, whose `extra.requestInfo.headers` is the current request's, to check each call.
- A [custom tool](custom-tools.md) receives the SDK's `extra`, not this context.
