# Choose the tools per request

How to offer different callers different tools over HTTP with `toolsFor`, or build the whole server per request with `serverFor`.

## toolsFor

It receives the request and the context `contextFromRequest` derived for it, and returns a selection by **tool name**: the final name in `tools/list`, so it reaches generated, operation, meta and custom tools.

```ts
import { createHttpHandler } from '@cubicecho/graphql-mcp';
import { schema } from './schema.js';

interface Caller {
  canWrite: boolean;
}

export const handler = createHttpHandler({
  schema,
  contextFromRequest: (req): Caller => ({ canWrite: req.headers['x-scope'] === 'write' }),
  toolsFor: (_req, context) => {
    const { canWrite } = context as Caller;
    return canWrite ? undefined : { exclude: ['create_todo', 'set_completed'] };
  },
});
```

- `undefined` offers everything. `include` offers only its names, and an empty one offers none. `exclude` is applied after it. Both take any iterable.
- A tool left out is not registered. It is not listed, and a call to it is answered as a call to an unknown tool.
- An unknown name is ignored, so a GraphQL field name here does nothing.
- The schema is projected once, and the rendered listing is kept for up to `LISTING_DEFAULTS.maxToolSets` distinct sets.
- `contextFromRequest` runs once per request, and its value is the context of every call on it.
- With [`sessions`](sessions.md), the selection is made when the session starts and holds for its lifetime.
- A selection that leaves no tool at all answers `tools/list` with `Method not found`.

It decides what is listed, not what is allowed. `graphql_execute` still runs a mutation whose own tool was left out, so leave that tool out too, and keep permissions on the schema.

## serverFor

For a server that differs in more than its tools, such as prompts per caller, build it yourself. The handler keeps the body, the transport and the teardown.

```ts
import { createHttpHandler, createServerFactory } from '@cubicecho/graphql-mcp';
import { schema } from './schema.js';

interface Caller {
  name: string;
  canWrite: boolean;
}

// Built once, outside the hook.
const readOnly = createServerFactory({ schema, includeMutations: false });
const writer = createServerFactory({ schema });

export const handler = createHttpHandler({
  schema,
  maxBodyBytes: 1_000_000,
  contextFromRequest: (req): Caller => ({
    name: String(req.headers['x-user'] ?? 'guest'),
    canWrite: req.headers['x-scope'] === 'write',
  }),
  serverFor: (_req, context) => {
    const caller = context as Caller;
    const server = (caller.canWrite ? writer : readOnly)(() => caller);
    server.registerPrompt('greet', { description: 'Greet the caller.' }, () => ({
      messages: [{ role: 'user', content: { type: 'text', text: `Say hello to ${caller.name}.` } }],
    }));
    return server; // not connected
  },
});
```

The other server options are not read, so put them on your factories. `serverFor` and `toolsFor` together throw: pass a selection as the second argument of your own factory instead.

Both hooks are on `createFetchHandler` too. A hook that throws rejects the handler's promise, so see [handling a rejection](transports.md#handle-a-rejection).
