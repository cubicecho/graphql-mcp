# Shrink the input schemas

Two options for a schema whose filter and input types make the tool listing too large: `nullBranches` drops the null branch of nullable positions, and `inputField` drops input fields altogether.

- [Null branches](#null-branches)
- [Per field](#per-field)
- [Per input type](#per-input-type)
- [Per enclosing input type](#per-enclosing-input-type)
- [Prune input fields](#prune-input-fields)

Measure first. A listing that is a few percent prose is mostly schema that a model skims past:

```ts
import type { Client } from '@modelcontextprotocol/client';

export async function proseShare(client: Client): Promise<string> {
  const { tools } = await client.listTools();
  const all = JSON.stringify(tools).length;
  const prose = tools.reduce((sum, tool) => sum + (tool.description?.length ?? 0), 0);
  return `${((prose / all) * 100).toFixed(1)}% prose across ${tools.length} tools`;
}
```

## Null branches

A nullable argument is left out of `required` and also accepts an explicit `null`, as `type: [X, "null"]` for a scalar or `anyOf: [{ "$ref": … }, { "type": "null" }]` for an input object. On a schema with a filter type per column, those branches are a large share of the listing, and the second form has no valid draft-07 equivalent without its `anyOf`.

`nullBranches: 'never'` drops them. An explicit `null` is then a `BAD_INPUT` error, so a mutation that clears a column with `null` stops working. The default is `'always'` for that reason. List elements keep their null branch either way, because an element can be null but not absent.

```ts
import { createMcpServer } from '@cubicecho/graphql-mcp';
import { schema } from './schema.js';

export const server = createMcpServer({ schema, nullBranches: 'never' });
```

## Per field

Reads rarely need an explicit `null` and writes often do, so decide by kind:

```ts
import { createMcpServer } from '@cubicecho/graphql-mcp';
import { schema } from './schema.js';

export const server = createMcpServer({
  schema,
  nullBranches: (_field, kind) => (kind === 'query' ? 'never' : 'always'),
});
```

`extensions.mcp.nullBranches` and a `decorate` patch set it on one field. A patch rebuilds the input schema and the description together. `descriptor.nullBranches` says what a tool was built at.

One input type can then render two ways in two tools. MCP serves each tool's schema on its own, so that is fine until something downstream merges every tool's `$defs` into one namespace. Merge by `(tool, type)`, or use the per-type form.

## Per input type

`{ byType }` asks for a mode per named input type:

```ts
import { createMcpServer } from '@cubicecho/graphql-mcp';
import { schema } from './schema.js';

export const server = createMcpServer({
  schema,
  nullBranches: { byType: (type) => (type.name.endsWith('Filters') ? 'never' : 'always') },
});
```

The type is the one **in the position**, after `!` and list wrappers, and not the object around it. For `updateTask(where: TaskFilters, set: TaskUpdate)` the callback above drops the null branch of `where` and keeps the one of `set`. It does not touch the fields inside `TaskFilters`: those positions are asked about by their own types, `StringFilter` or `String`. Scalars and enums are passed too, so a rule on `String` reaches every `String` position in every input type. To decide a filter's leaves by the filter, use [`{ byParent }`](#per-enclosing-input-type).

One named type always renders the same way, so this form is safe under a merged `$defs`, and it carries over to [`operations`](operations.md). A per-field callback may return a `{ byType }`:

```ts
import { createMcpServer, type NullBranchesByType } from '@cubicecho/graphql-mcp';
import { schema } from './schema.js';

const filtersOnly: NullBranchesByType = {
  byType: (type) => (type.name.endsWith('Filters') ? 'never' : 'always'),
};

export const server = createMcpServer({
  schema,
  nullBranches: (_field, kind) => (kind === 'query' ? 'never' : filtersOnly),
});
```

There is no per-argument setting. A named type has one definition per tool, and two modes would ask for two under one id.

## Per enclosing input type

A filter's null branches sit on its leaves: `StringFilter.eq` is a `String` position, which a rule on `StringFilter` in `byType` never sees. `{ byParent }` asks about the input object a field sits in, so one rule on the filter types reaches every field inside them, whatever their own types:

```ts
import { createMcpServer } from '@cubicecho/graphql-mcp';
import { schema } from './schema.js';

export const server = createMcpServer({
  schema,
  nullBranches: { byParent: (inputType) => (inputType.name.endsWith('Filter') ? 'never' : 'always') },
});
```

- Scalar, enum, list and input-object fields are all decided by their parent. A nullable list element keeps its branch.
- A root argument sits in no input object, so it gets the default. A `byType` given beside `byParent` decides root arguments, and only those: `{ byParent, byType: () => 'never' }` drops the branch of `where` too.
- A per-field callback may return a `{ byParent }`, so its answer decides root arguments per field or kind.
- A field's rendering depends only on its parent type, so one named type still renders as one `$defs` body, and the form carries over to [`operations`](operations.md).

## Prune input fields

`include` and `exclude` choose root fields. `inputField` chooses fields of input objects. Generated CRUD schemas need it, because their relation filters reach one another's types and one `where` can carry every table.

```ts
import { createMcpServer } from '@cubicecho/graphql-mcp';
import { schema } from './schema.js';

export const server = createMcpServer({
  schema,
  inputField: (field, parent) => {
    if (/ListRelationFilter/.test(String(field.type))) return false;
    return parent.name === 'StringFilter' ? ['eq', 'in', 'contains'].includes(field.name) : true;
  },
});
```

- A type reached only through a pruned field is never visited, so it leaves the listing too.
- Pruning a non-null field throws at build time, since every call would be rejected by the server.
- Pruning every field of a type leaves an object that accepts `{}`.
- The callback must depend on `(field, parent)` alone. Input types are built once per name.
- It applies to [operations](operations.md) as well.
