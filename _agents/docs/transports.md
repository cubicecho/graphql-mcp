# Serve it: Node, fetch runtimes, stdio

How to serve the tools over plain Node HTTP, over `Request`/`Response` runtimes, or over a transport you connect yourself such as stdio.

## Node

`createHttpHandler` needs a Node `IncomingMessage` and `ServerResponse`, and uses `req.body` when a parser such as `express.json()` set it. With no framework:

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

Set `maxBodyBytes` wherever no body parser runs: unset, the SDK's transport reads the body, with a 4 MB limit or none, depending on its release. A larger body is answered `413`, and one that is not JSON `400`, as JSON-RPC errors. A body already on `req.body` is used as it is, so cap that one in its parser.

## Handle a rejection

The handler's promise rejects when `toolsFor`, `serverFor`, `decorateServer` or a session directory's `owner` throws, or `contextFromRequest` does beside one of the first two. On a bare `http` server that is an unhandled rejection, which ends the process, and on Express 4 the request hangs. Catch it as above, or in a wrapper. Express 5 passes it to the error handler. A tool that fails does not reject: it is answered as a result.

## Fetch runtimes

`createFetchHandler` takes the same options and is `(request: Request) => Promise<Response>`, for Cloudflare Workers, Deno, Bun and Hono.

```ts
import { createFetchHandler } from '@cubicecho/graphql-mcp';
import { schema } from './schema.js';

const mcp = createFetchHandler({
  schema,
  contextFromRequest: (request) => ({ authorization: request.headers.get('authorization') }),
});

export default { fetch: (request: Request) => mcp(request) };
```

In Hono, `app.all('/mcp', (c) => mcp(c.req.raw))`. It needs `@modelcontextprotocol/sdk` 1.25 or later, and says so on the first call rather than at import.

## Your own transport

Connect with `connectServer`, never `server.connect`:

```ts
import { connectServer, createMcpServer } from '@cubicecho/graphql-mcp';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { schema } from './schema.js';

const server = createMcpServer({ schema });
await connectServer(server, new StdioServerTransport());
```

`connectServer` lets a `tools/call` or `prompts/get` leave out `arguments`, which the spec allows and the SDK otherwise rejects. On stdio, write logs to stderr. `console.log` would break the protocol.

## Minting servers yourself

A server owns one connection. `createServerFactory` projects the schema once and mints a server per connection. Its arguments are a context override and a [tool selection](per-request-tools.md):

```ts
import { connectServer, createServerFactory } from '@cubicecho/graphql-mcp';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { schema } from './schema.js';

const mint = createServerFactory({ schema, name: 'todo-api', version: '1.0.0' });

export async function accept(transport: Transport, user: string): Promise<void> {
  await connectServer(mint({ user }, { exclude: ['create_todo'] }), transport);
}
```

`name` and `version` are what the server advertises, `graphql-mcp-server` and this package's version by default.

On an `McpServer` you own, `registerGraphqlTools(server, { descriptors: buildTools(schema), executor })` adds the tools, without the argument guard and the shared listing.
