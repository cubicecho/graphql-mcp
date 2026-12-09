# Custom tools, prompts and resources

Add a tool of your own or replace a generated one with `tools`, and register prompts and resources on every server with `decorateServer`.

- [Custom tools](#custom-tools)
- [Structured content](#structured-content)
- [Prompts and resources](#prompts-and-resources)

## Custom tools

A `tools` entry with the name of a generated tool, an operation or a meta tool replaces it.

```ts
import { createMcpServer } from '@cubicecho/graphql-mcp';
import { z } from 'zod';
import { schema } from './schema.js';

export const server = createMcpServer({
  schema,
  tools: [
    {
      name: 'create_todo',
      description: 'Create a todo, with extra validation.',
      inputSchema: { description: z.string().min(1) },
      handler: async (args) => ({
        content: [{ type: 'text', text: `created: ${String(args.description)}` }],
      }),
    },
  ],
});
```

- The name is the final tool name, in whatever case generated tools use.
- `inputSchema` is a record of Zod schemas. Unknown keys are dropped, unlike on a generated tool.
- The handler is always called as `(args, extra)`, `args` being `{}` for a tool without `inputSchema`. `extra` is the SDK's per-request context (`ServerContext`): `extra.http?.authInfo`, `extra.mcpReq.signal`, `extra.mcpReq._meta`.
- A handler gets no GraphQL context. Close over what it needs, or read `extra.http?.authInfo`.
- Bad arguments are answered with the `BAD_INPUT` envelope before the handler runs. The handler's own result is sent as it is, with no size limit.

To run GraphQL and answer like the generated tools, use their helpers:

```ts
import { createLocalExecutor, createMcpServer, ErrorCode, runExecutor, toCallToolResult } from '@cubicecho/graphql-mcp';
import { z } from 'zod';
import { schema } from './schema.js';

const executor = createLocalExecutor(schema);

export const server = createMcpServer({
  schema,
  executor,
  tools: [
    {
      name: 'urgent_todos',
      description: 'Open todos due within the given number of days.',
      inputSchema: { days: z.number().int() },
      handler: async (args) => {
        if (Number(args.days) > 30) {
          return toCallToolResult({
            errors: [{ message: 'days must be 30 or less', extensions: { code: ErrorCode.BadInput } }],
          });
        }
        return toCallToolResult(await runExecutor(executor, { query: '{ todos(status: OPEN) { id description } }' }));
      },
    },
  ],
});
```

`runExecutor` turns a thrown error into an `{ errors }` result, and `toCallToolResult` makes the [envelope](results.md), truncated to 50,000 characters. Its second argument, `{ maxChars, hint }`, sets another budget and the advice the `truncated` record gives, such as `{ hint: 'Pass a smaller first.' }`; both are optional. `text` makes a plain text result.

## Structured content

Under the server's [`structuredContent`](results.md#structured-content) option, a custom tool that declares an `outputSchema`, the Zod schema of its `data`, lists the envelope around it. Its handler must then answer with `structuredContent`, which `toStructuredResult` adds; a result without it is turned into an error by the SDK. A tool without `outputSchema` is unchanged.

```ts
import { createMcpServer, toStructuredResult } from '@cubicecho/graphql-mcp';
import { z } from 'zod';
import { schema } from './schema.js';

export const server = createMcpServer({
  schema,
  structuredContent: true,
  tools: [
    {
      name: 'count_todos',
      description: 'How many todos there are.',
      outputSchema: z.object({ count: z.number() }),
      handler: async () => toStructuredResult({ data: { count: 3 } }),
    },
  ],
});
```

## Prompts and resources

`decorateServer` runs on each server before it is connected, which is the only time the SDK lets a server declare its capabilities. Under `createHttpHandler` that is once per request.

```ts
import { createHttpHandler } from '@cubicecho/graphql-mcp';
import { schema } from './schema.js';

export const handler = createHttpHandler({
  schema,
  decorateServer: (server) => {
    server.registerPrompt('triage', { title: 'Triage', description: 'How to triage a todo.', argsSchema: {} }, () => ({
      messages: [{ role: 'user', content: { type: 'text', text: 'Triage it.' } }],
    }));
    server.registerResource('guide', 'docs://guide', { mimeType: 'text/plain' }, async (uri) => ({
      contents: [{ uri: uri.href, text: 'List todos before creating one.' }],
    }));
  },
});
```

- `server` is the SDK's `McpServer`, with its whole API.
- It must be synchronous, and one that returns a promise throws. Load data first and close over it.
- One that throws fails every request: see [handling a rejection](transports.md#handle-a-rejection).
- Prompts and resources may differ per server. Tools may not: the rendered `tools/list` is shared by every server with the same tools, so a tool registered for one caller is listed to another. Use the `tools` option with [`toolsFor`](per-request-tools.md).
- A tool registered here is outside the argument guard and the `toolsFor` selection.
