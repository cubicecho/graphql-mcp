# Common mistakes

Mistakes that type-check or start without an error and then go wrong, each with what happens and the fix.

- [Connecting with server.connect](#connecting-with-serverconnect)
- [Writing include or exclude with tool names](#writing-include-or-exclude-with-tool-names)
- [Passing a computed include that is empty](#passing-a-computed-include-that-is-empty)
- [Hiding a field with filter and turning on metaTools](#hiding-a-field-with-filter-and-turning-on-metatools)
- [Dropping generated mutations and expecting graphql_execute to write](#dropping-generated-mutations-and-expecting-graphql_execute-to-write)
- [Expecting the whole return type](#expecting-the-whole-return-type)
- [Reading destructiveHint as a fact](#reading-destructivehint-as-a-fact)
- [Replacing inputSchema without mapArgs](#replacing-inputschema-without-mapargs)
- [Sending null for the default](#sending-null-for-the-default)
- [Dropping null branches on mutations](#dropping-null-branches-on-mutations)
- [Keying byType on the enclosing filter type](#keying-bytype-on-the-enclosing-filter-type)
- [Mapping a scalar to z.date](#mapping-a-scalar-to-zdate)
- [Mixing zod majors](#mixing-zod-majors)
- [Using a buildSchema schema with no rootValue](#using-a-buildschema-schema-with-no-rootvalue)
- [Expecting the GraphQL server's plugins to run](#expecting-the-graphql-servers-plugins-to-run)
- [Reading a context that was never set](#reading-a-context-that-was-never-set)
- [Writing a custom tool without inputSchema](#writing-a-custom-tool-without-inputschema)
- [Registering prompts on a server you hold](#registering-prompts-on-a-server-you-hold)
- [Registering different tools per server in decorateServer](#registering-different-tools-per-server-in-decorateserver)
- [Trusting contextFromRequest in a session](#trusting-contextfromrequest-in-a-session)
- [Mounting only POST with sessions](#mounting-only-post-with-sessions)
- [Running sessions on several instances with no routing](#running-sessions-on-several-instances-with-no-routing)
- [Serving bare node:http without maxBodyBytes or a catch](#serving-bare-nodehttp-without-maxbodybytes-or-a-catch)
- [Parsing every result as JSON](#parsing-every-result-as-json)

## Connecting with server.connect

The SDK rejects a `tools/call` with no `arguments`, which is how clients call a tool that needs none, so the tool answers `Invalid input: expected object, received undefined`. Connect with `connectServer`. The HTTP and fetch handlers already do.

```ts
import { connectServer, createMcpServer } from '@cubicecho/graphql-mcp';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { schema } from './schema.js';

await connectServer(createMcpServer({ schema }), new StdioServerTransport());
```

## Writing include or exclude with tool names

Patterns match GraphQL field names. `include: ['create_todo']` exposes nothing, and `exclude: ['create_todo']` hides nothing. `toolsFor` is the opposite: it takes tool names.

```ts
import { createHttpHandler } from '@cubicecho/graphql-mcp';
import { schema } from './schema.js';

export const handler = createHttpHandler({
  schema,
  exclude: ['createTodo'], // a field name
  toolsFor: () => ({ exclude: ['set_completed'] }), // a tool name
});
```

## Passing a computed include that is empty

An empty `include` exposes no tools, and a server with no tools at all answers `tools/list` with `Method not found`. Pass `undefined` to mean every field. A non-empty `include` drops fields added by `extend` unless it names them.

```ts
import { createHttpHandler } from '@cubicecho/graphql-mcp';
import { schema } from './schema.js';

const allowed = (process.env.MCP_FIELDS ?? '').split(',').filter(Boolean);

export const handler = createHttpHandler({ schema, include: allowed.length > 0 ? allowed : undefined });
```

## Hiding a field with filter and turning on metaTools

`graphql_execute` checks `include`, `exclude` and `allowMutations` only. A field dropped with `filter`, `extensions.mcp.hidden` or `includeDeprecated: false`, or a tool left out with `toolsFor`, can still be run through it. Use `exclude`, and permissions on the schema.

```ts
import { createHttpHandler } from '@cubicecho/graphql-mcp';
import { schema } from './schema.js';

export const handler = createHttpHandler({ schema, metaTools: true, exclude: ['resetDb'] });
```

## Dropping generated mutations and expecting graphql_execute to write

`includeMutations: false` is also the default for `metaTools.allowMutations`, so every mutation is refused. Say so explicitly.

```ts
import { createHttpHandler } from '@cubicecho/graphql-mcp';
import { schema } from './schema.js';

export const handler = createHttpHandler({
  schema,
  includeQueries: false,
  includeMutations: false,
  metaTools: { allowMutations: true },
});
```

## Expecting the whole return type

The selection stops at `selectionDepth` (default 2) and skips fields with required arguments and fields that only an interface's implementations have. The data is missing, with no error. Raise the depth for that field, or write an [operation](operations.md).

```ts
import { createMcpServer } from '@cubicecho/graphql-mcp';
import { schema } from './schema.js';

export const server = createMcpServer({ schema, selectionDepth: (field) => (field.name === 'tasks' ? 3 : 2) });
```

## Reading destructiveHint as a fact

Every mutation is marked destructive by default, `createTodo` included. Use `mutationHints: 'byName'`, or set `annotations` where the naming convention does not hold.

```ts
import { createMcpServer } from '@cubicecho/graphql-mcp';
import { schema } from './schema.js';

export const server = createMcpServer({ schema, mutationHints: 'byName' });
```

## Replacing inputSchema without mapArgs

The arguments a tool validates are then not the variables its operation declares, so they are dropped, and the operation runs without them. Set `mapArgs` and `description` in the same patch.

```ts
import { createMcpServer } from '@cubicecho/graphql-mcp';
import { z } from 'zod';
import { schema } from './schema.js';

export const server = createMcpServer({
  schema,
  decorate: (tool) =>
    tool.name === 'todo'
      ? {
          inputSchema: { todoId: z.string() },
          description: 'Fetch one todo.',
          mapArgs: (args) => ({ id: args.todoId }),
        }
      : undefined,
});
```

## Sending null for the default

GraphQL applies a default to an omitted argument. An explicit `null` is sent as `null`, so `limit: null` is not `limit: 10`. Leave the argument out.

## Dropping null branches on mutations

Under `nullBranches: 'never'`, `updateUser(bio: null)` is a `BAD_INPUT` error, so nothing can be cleared. Keep them on writes.

```ts
import { createMcpServer } from '@cubicecho/graphql-mcp';
import { schema } from './schema.js';

export const server = createMcpServer({ schema, nullBranches: (_field, kind) => (kind === 'query' ? 'never' : 'always') });
```

## Keying byType on the enclosing filter type

`{ byType }` is asked about the type in the position. A rule on `StringFilter` drops the branch of a field **of type** `StringFilter`, and leaves those of `StringFilter.eq`, whose type is `String`. For the leaves, use a per-field callback, or a rule on `String`.

```ts
import { createMcpServer } from '@cubicecho/graphql-mcp';
import { schema } from './schema.js';

export const server = createMcpServer({
  schema,
  nullBranches: { byType: (type) => (type.name.endsWith('Filter') || type.name === 'String' ? 'never' : 'always') },
});
```

## Mapping a scalar to z.date

Arguments arrive as JSON, so no call validates, and `tools/list` fails for the whole server with `Date cannot be represented in JSON Schema`. Map to a string schema.

```ts
import { createMcpServer } from '@cubicecho/graphql-mcp';
import { z } from 'zod';
import { schema } from './schema.js';

export const server = createMcpServer({ schema, scalars: { DateTime: z.string().datetime() } });
```

## Mixing zod majors

A `zod/v3` schema in `scalars` or a custom tool, on a server running zod 4, makes every call to that tool fail with `expected a Zod schema`. Import `z` from the `zod` the app installs, and keep one copy of `zod`, `graphql` and the SDK (`npm ls zod graphql @modelcontextprotocol/sdk`).

## Using a buildSchema schema with no rootValue

It has no resolvers, so every field is null. Nullable fields succeed with `null`, which looks like missing data.

```ts
import { createLocalExecutor, createMcpServer } from '@cubicecho/graphql-mcp';
import { buildSchema } from 'graphql';

const schema = buildSchema('type Query { version: String }');

export const server = createMcpServer({
  schema,
  executor: createLocalExecutor(schema, { rootValue: { version: () => '1' } }),
});
```

## Expecting the GraphQL server's plugins to run

The default executor calls graphql-js directly. Depth limits, auth plugins and rate limits on `/graphql` are skipped. Put rules in the schema, or forward with `createHttpExecutor`.

```ts
import { createHttpExecutor, createHttpHandler } from '@cubicecho/graphql-mcp';
import { schema } from './schema.js';

export const handler = createHttpHandler({
  schema,
  executor: createHttpExecutor('http://localhost:4000/graphql'),
});
```

## Reading a context that was never set

`headers` in `createHttpExecutor` gets `undefined` unless `context` or `contextFromRequest` is set, and reading a property of it fails every call. Fields added with `extend` also fail there, since the remote schema lacks them.

```ts
import { createHttpExecutor, createHttpHandler } from '@cubicecho/graphql-mcp';
import { schema } from './schema.js';

export const handler = createHttpHandler({
  schema,
  contextFromRequest: (req) => ({ token: req.headers.authorization ?? '' }),
  executor: createHttpExecutor('http://localhost:4000/graphql', {
    headers: (context) => ({ authorization: (context as { token: string }).token }),
  }),
});
```

## Writing a custom tool without inputSchema

The SDK then calls `handler(extra)`, so `args` is the SDK's `extra` object and the second argument is `undefined`. Pass an empty shape.

```ts
import { createMcpServer } from '@cubicecho/graphql-mcp';
import { schema } from './schema.js';

export const server = createMcpServer({
  schema,
  tools: [
    {
      name: 'ping',
      description: 'Answer pong.',
      inputSchema: {},
      handler: (_args, extra) => ({
        content: [{ type: 'text', text: `pong ${(extra as { sessionId?: string }).sessionId ?? ''}` }],
      }),
    },
  ],
});
```

## Registering prompts on a server you hold

The HTTP handlers mint their own servers, so a prompt added to another one is never served, and adding one after connecting throws. Use [`decorateServer`](custom-tools.md#prompts-and-resources), and keep it synchronous.

## Registering different tools per server in decorateServer

The rendered `tools/list` is shared, so the second caller is shown the first caller's tools. Declare every tool in `tools`, and narrow with `toolsFor`.

## Trusting contextFromRequest in a session

With `sessions`, every call runs with the context of the request that started the session, whatever its own token says. Derive the context from the `context` factory's `extra.requestInfo`, as in [sessions](sessions.md#context-in-a-session).

## Mounting only POST with sessions

`GET`, the stream, and `DELETE`, the end of a session, are answered `404` by the router, so sessions live until they time out. Mount every method.

```ts
import { createHttpHandler } from '@cubicecho/graphql-mcp';
import express from 'express';
import { schema } from './schema.js';

const app = express();
app.use(express.json());
app.all('/mcp', createHttpHandler({ schema, sessions: true }));
```

## Running sessions on several instances with no routing

The session table is the memory of one process. A request on another instance is a `404`, and the client initializes again and loses its stream. Stay stateless, or [route on the session id](sessions.md#more-than-one-instance).

## Serving bare node:http without maxBodyBytes or a catch

The body has no size limit under some SDK releases, and a hook that throws is an unhandled rejection, which ends the process. See [transports](transports.md#node).

## Parsing every result as JSON

The meta tools' prose, custom tools, an unknown tool, and a context factory that throws are not the envelope. Check `isError` and catch the parse, as in [results](results.md#results-that-are-not-the-envelope).
