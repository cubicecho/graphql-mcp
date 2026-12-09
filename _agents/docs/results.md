# What a tool returns

The JSON envelope every generated tool answers with, how errors and truncation read in it, and which results are plain text instead.

- [The envelope](#the-envelope)
- [Error codes](#error-codes)
- [Truncation](#truncation)
- [Results that are not the envelope](#results-that-are-not-the-envelope)
- [Structured content](#structured-content)

## The envelope

A generated or operation tool returns one text block of compact JSON, with no indentation or line breaks. The examples on this page are spaced out to be readable:

```json
{
  "data": { "todos": [{ "id": "1", "__typename": "Todo" }] },
  "errors": [{ "message": "…", "path": ["todos", 1, "owner"] }],
  "note": "Partial result: some fields failed and are null in `data`; …"
}
```

- `isError` is set only when there are errors and no root field came back non-null. Otherwise the result is partial, and carries a `note`.
- Errors keep `message`, `path` and a non-empty `extensions`. `locations` are dropped, because they point into a query the agent never wrote.
- An executor that throws is an `{ "errors": [{ "message": … }] }` envelope with `isError`. So is a `context` factory that throws or rejects, or a `contextFromRequest` that does without `toolsFor` or `serverFor`; the executor is then not called.

Read it in a client:

```ts
import type { Client } from '@modelcontextprotocol/client';

export async function callTool(client: Client, name: string, args: Record<string, unknown>) {
  const result = await client.callTool({ name, arguments: args });
  const [block] = result.content as { type: string; text: string }[];
  return { failed: result.isError === true, ...JSON.parse(block?.text ?? '{}') };
}
```

## Error codes

| `extensions.code` | Exported as | Means | The agent should |
| --- | --- | --- | --- |
| `BAD_INPUT` | `ErrorCode.BadInput` (`BAD_INPUT` is deprecated) | The arguments failed the input schema, or a `mapArgs` mapper threw | Fix the arguments and retry |
| `BAD_TOOL_CONFIG` | `ErrorCode.BadToolConfig` (`BAD_TOOL_CONFIG` is deprecated) | A `mapArgs` mapper returned a variable the operation does not declare | Stop. Retrying cannot help |

Each rejected argument is its own error, naming its path:

```json
{
  "errors": [
    { "message": "Invalid input: expected number, received string at `limit`", "extensions": { "code": "BAD_INPUT" } },
    { "message": "Invalid option: expected one of \"LOW\"|\"HIGH\" at `filter.priority`", "extensions": { "code": "BAD_INPUT" } }
  ]
}
```

Every other code comes from your GraphQL server unchanged.

## Truncation

A result is limited to `maxChars` (default 50,000):

```ts
import { createMcpServer } from '@cubicecho/graphql-mcp';
import { schema } from './schema.js';

export const server = createMcpServer({ schema, maxChars: 20_000 });
```

Whole array elements are dropped, evenly across every list, so the body stays valid JSON and `errors` and `note` survive. A `truncated` record says what went and names the field's paging arguments, when it has any:

```json
{
  "data": { "todos": [{ "id": "1" }] },
  "truncated": {
    "droppedItems": 419,
    "totalItems": 420,
    "advice": "narrow the query or request fewer fields. This field paginates: pass `first` to cap the page size, then `after` to continue from where this page ended."
  }
}
```

Paging arguments are recognised by name, in any casing: `first`/`after`, `last`/`before`, `limit` with `offset`, `cursor` or `skip`, `take`/`skip`, `page` with `pageSize` or `perPage`, and `count`/`offset`. When nothing can be dropped, such as one huge string, `data` is left out and `truncated.dataOmitted` is `true`. The record itself may exceed a very small `maxChars`.

## Results that are not the envelope

- The meta tools `introspect`, `search` and `validate` answer in prose, and `execute` refuses a document in prose. A rejected document's answer ends with the SDL of the types its errors name ([meta tools](meta-tools.md#errors-that-bring-the-schema)). A document that runs is answered with the envelope.
- A [custom tool](custom-tools.md) returns whatever its handler returns, with no size limit. Use `toCallToolResult` for the envelope.
- A custom handler that throws inside a call is answered by the SDK with the bare message and `isError`.
- Tools added with `registerGraphqlTools` or in `decorateServer` have no argument guard, so bad arguments are the SDK's `-32602` text.
- A call to a tool that is not registered is the SDK's `Tool … not found`.

## Structured content

`structuredContent: true` lists each tool's envelope as its output schema, and adds the envelope to every result as `structuredContent`, so a client can read it without parsing the text. It is off by default, because it changes what every client receives.

```ts
import { createMcpServer } from '@cubicecho/graphql-mcp';
import { schema } from './schema.js';

export const server = createMcpServer({ schema, structuredContent: true });
```

- `structuredContent` is the text body parsed, so the two always agree, a truncated result included.
- In the listed schema every field, list element and union member of `data` may be `null`, because a partial result is not an error and a server may null any field it failed to resolve. `data` may be absent when truncation left it out, and `errors`, `note` and `truncated` are described too.
- A result with `isError` has no `structuredContent`, as the SDK does not check it.
- Generated and operation tools take part. A [custom tool](custom-tools.md#structured-content) takes part only when it declares an `outputSchema`. The [meta tools](meta-tools.md) list none.
- `registerGraphqlTools` takes the same option.
- A `scalars` mapping written with `.transform()` is listed as the wire value it reads, the transform's input side, since `structuredContent` holds the parsed JSON and a transform has no JSON Schema.
- The CLI turns it on with [`--structured-content`](cli.md).

`descriptor.outputSchema` describes the tool's value: the root field under `descriptor.dataKey` for a generated tool or a one-root [operation](operations.md), and all of `data` when there is no `dataKey` (an operation with several root fields). `deepNullable` and `resultEnvelopeSchema` build what is registered, for a tool you register yourself.
