# Arguments

How a field's arguments become a tool's input schema: strictness, custom scalars, defaults, and the shape examples in the description.

## Mapping

| GraphQL | Input schema |
| --- | --- |
| Non-null argument or field | Required |
| Nullable | Optional, and accepts `null` unless [`nullBranches`](input-size.md#null-branches) says otherwise |
| `Int`, `Float`, `String`, `ID`, `Boolean` | The matching Zod type. `ID` is a string |
| Enum | Its value **names** |
| List | An array |
| Input object | A strict object, named by its GraphQL type |
| Custom scalar | `scalars`, or an opaque value carrying the scalar's SDL description |

Every object is strict. A misspelled argument is answered with a `BAD_INPUT` error naming the key, at any depth, instead of being dropped. Arguments are sent as GraphQL variables and never written into the document.

## Custom scalars

A custom scalar has no shape to infer. Its SDL description is advertised, and the value is not checked unless `scalars` maps it.

```ts
import { createHttpHandler } from '@cubicecho/graphql-mcp';
import { z } from 'zod';
import { schema } from './schema.js';

export const handler = createHttpHandler({
  schema,
  scalars: {
    DateTime: z.string().datetime().describe('ISO 8601 timestamp'),
    URL: z.string().url(),
  },
});
```

- Keys are scalar names, and they win over the built-ins, so `ID` and `String` can be retyped.
- Map the base type. Nullability and lists are added around it.
- Keep it representable in JSON: `z.string().datetime()`, not `z.date()`.
- The map is a plain record, so a generated one such as `defaultScalarMap` from `@vantreeseba/graphql-zod` can be spread in.

A function receives the `GraphQLScalarType`. Return `undefined` to fall through.

```ts
import { createHttpHandler } from '@cubicecho/graphql-mcp';
import { z } from 'zod';
import { schema } from './schema.js';

export const handler = createHttpHandler({
  schema,
  scalars: (scalar) => (scalar.name.endsWith('Date') ? z.string().date() : undefined),
});
```

## Defaults

An SDL default is stated in the description, and advertised as the JSON Schema `default` keyword under zod 4. It is never applied here: an omitted argument stays omitted and the GraphQL server fills it in.

```text
- `limit`: `Int` (omit for the default `10`; an explicit `null` is sent as null)
```

GraphQL does not read `null` as "use the default", which is what the second half warns about. Under zod 3 the keyword is absent and the description carries the default alone.

## Shape examples

An argument whose type is an input object gets a `shape:` line with the smallest JSON that is worth sending. It is on by default because models guess a shape from the argument's name when the answer is only in the input schema.

```text
- `orderBy`: `[TaskOrderBy!]`
  shape: [{"startedAt":{"direction":"ASC","priority":0}}]
```

- Every required field is shown, however deep. If one cannot be rendered, because its type contains itself, there is no example.
- An object with no required fields shows its first field. At the top level that happens only when the field is itself an object or a list.
- Enums show a member as the schema spells it, lists show one element, and a field with a default shows the default.
- There is none for a scalar argument, for an argument whose own default is an object or a list, or past 300 characters.

`exampleDepth` (default 3) bounds optional expansion, and `0` turns examples off.

```ts
import { createMcpServer } from '@cubicecho/graphql-mcp';
import { schema } from './schema.js';

export const server = createMcpServer({
  schema,
  exampleDepth: (_field, kind) => (kind === 'query' ? 3 : 0),
});
```

`extensions.mcp.exampleDepth` sets it on one field. `decorate` has no such key, since it can replace `description` outright. To advertise a different shape altogether, see [`mapArgs`](decorating.md#rewrite-the-arguments).
