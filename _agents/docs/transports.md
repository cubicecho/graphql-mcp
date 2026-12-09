# Serve it: Node, fetch runtimes, stdio

How to serve the tools over plain Node HTTP, over `Request`/`Response` runtimes, over stdio, or with extensions. Every door is `@cubicecho/mcp-host`'s, so each serves 2026-07-28 clients and, statelessly, 2025-era clients from the same server.

- [Node](#node)
- [Handle a rejection](#handle-a-rejection)
- [Fetch runtimes](#fetch-runtimes)
- [stdio](#stdio)
- [Extensions](#extensions)
- [Minting servers yourself](#minting-servers-yourself)

## Node

`createHttpHandler` takes a Node `IncomingMessage` and `ServerResponse`, and uses `req.body` when a parser such as `express.json()` set it. Mount it on every method of one path. With no framework:

```ts
import http from 'node:http';
import { createHttpHandler } from '@cubicecho/graphql-mcp';
import { schema } from './schema.js';

const mcp = createHttpHandler({ schema, maxBodyBytes: 1_000_000 });

http
  .createServer((req, res) => {
    mcp(req, res).catch((error: unknown) => {
      console.error(error);
      if (res.headersSent === false) res.writeHead(500);
      res.end();
    });
  })
  .listen(4000);
```

`maxBodyBytes` caps a body the handler reads itself, 4 MiB by default: a larger one is answered `413`, and one that is not JSON `400`, as JSON-RPC errors. A body already on `req.body` is used as it is, so cap that one in its parser.

`contextFromRequest`, `toolsFor` and `serverFor` get the request the framework passed, with `req.ip`, `req.socket` and whatever middleware attached. The SDK rebuilds a web `Request` from headers alone, so the handler carries the Node request to them itself.

The handler also carries `fetch`, the same door for a web `Request` (without those three hooks), `notify`, which tells open `subscriptions/listen` streams that a list changed, and `close()`, for shutdown.

`http` passes the door's other settings through: `legacy: 'reject'` refuses 2025-era clients, and `responseMode`, `keepAliveMs` and `maxSubscriptions` tune 2026-era responses. `onerror` hears about failures a client only sees as a `500`.

## Handle a rejection

The handler's promise rejects when `toolsFor`, `serverFor` or `decorateServer` throws, or `contextFromRequest` does beside one of the first two. On a bare `http` server that is an unhandled rejection, which ends the process, and on Express 4 the request hangs. Catch it as above, or in a wrapper. Express 5 passes it to the error handler. A tool that fails does not reject: it is answered as a result.

## Fetch runtimes

`createFetchHandler` takes the same options and is `(request: Request) => Promise<Response>`, for Cloudflare Workers, Deno, Bun and Hono. It imports nothing from `node:`.

```ts
import { createFetchHandler } from '@cubicecho/graphql-mcp';
import { schema } from './schema.js';

const mcp = createFetchHandler({
  schema,
  contextFromRequest: (request) => ({ authorization: request.headers.get('authorization') }),
});

export default { fetch: (request: Request) => mcp(request) };
```

In Hono, `app.all('/mcp', (c) => mcp(c.req.raw))`.

## stdio

`createMcpServerFactory` gives `@cubicecho/mcp-host` a factory, which `serveStdio` serves on both eras:

```ts
import { createMcpServerFactory } from '@cubicecho/graphql-mcp';
import { serveStdio } from '@cubicecho/mcp-host/stdio';
import { schema } from './schema.js';

serveStdio(createMcpServerFactory({ schema }));
```

On stdio, write logs to stderr. `console.log` would break the protocol.

## Extensions

`extensions` installs `@cubicecho/mcp-host` extensions, such as `io.modelcontextprotocol/tasks` or one of your own, on every server a handler or `createMcpServerFactory` builds. Each is advertised under `capabilities.extensions`, and its tool middleware runs around generated, meta and custom tools alike.

```ts
import type { McpExtension } from '@cubicecho/mcp-host';

const audit: McpExtension = {
  id: 'com.example/audit',
  setup(ctx) {
    ctx.wrapTool(async (call, next) => {
      log.info({ tool: call.name });
      return next();
    });
  },
};

app.all('/mcp', createHttpHandler({ schema, extensions: [audit] }));
```

`serverFor` builds its own server, so it cannot be combined with `extensions`; build that server with `@cubicecho/mcp-host`'s `createMcpServer` instead. `createServerFactory` mints plain servers and refuses them too.

## Minting servers yourself

`createServerFactory` projects the schema once and mints a plain `McpServer` per call. Its one argument overrides the context with `contextValue` or `contextFactory` and narrows the tools with a [`selection`](per-request-tools.md). Connect one with the SDK's `server.connect(transport)`, which in SDK 2 accepts a `tools/call` with no `arguments`:

```ts
import { createServerFactory } from '@cubicecho/graphql-mcp';
import type { Transport } from '@modelcontextprotocol/server';
import { schema } from './schema.js';

const mint = createServerFactory({ schema, name: 'todo-api', version: '1.0.0' });

export async function accept(transport: Transport, user: string): Promise<void> {
  await mint({ contextValue: { user }, selection: { exclude: ['create_todo'] } }).connect(transport);
}
```

A transport you connect yourself speaks the 2025-era protocol. Prefer a factory served by `@cubicecho/mcp-host` where one fits.

`name` and `version` are what the server advertises, `graphql-mcp-server` and this package's version by default.

On an `McpServer` you own, `registerGraphqlTools(server, { descriptors: buildTools(schema), executor })` adds the tools, with the same argument check as the generated ones.
