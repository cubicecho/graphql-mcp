# Migrating to 5.0

5.0 removes the names 4.7 deprecated, types the extra keys of `GraphqlError` as `unknown`, gives
`buildOutputSchema`, `buildSelectionSet`, `buildOperation`, `toCallToolResult` and `toStructuredResult` an options
object for their optional arguments, and splits the `context` option into `contextValue` and `contextFactory`.
Peers, tool generation, results and the other options are unchanged. Every break is a compile error under
TypeScript, so `tsc` lists what to change, and a leftover `context` key also throws when the server is built.

## Removed

The lowercase closed-set members are gone. The string values are unchanged, so a plain `'snake'` or `'never'`
still type-checks and works, and errors still carry `"BAD_INPUT"` and `"BAD_TOOL_CONFIG"` on the wire.

| 4.x | 5.0 |
| --- | --- |
| `OperationKind.query`, `OperationKind.mutation` | `OperationKind.Query`, `OperationKind.Mutation` |
| `NullBranches.always`, `NullBranches.never` | `NullBranches.Always`, `NullBranches.Never` |
| `NameCase.snake`, `NameCase.preserve` | `NameCase.Snake`, `NameCase.Preserve` |
| `MutationHints.uniform`, `MutationHints.byName` | `MutationHints.Uniform`, `MutationHints.ByName` |
| `BAD_INPUT` | `ErrorCode.BadInput` |
| `BAD_TOOL_CONFIG` | `ErrorCode.BadToolConfig` |

```ts
// 4.x
import { BAD_INPUT, NameCase, buildTools } from '@cubicecho/graphql-mcp';
buildTools(schema, { nameCase: NameCase.preserve });
const isBadInput = error.extensions.code === BAD_INPUT;

// 5.0
import { ErrorCode, NameCase, buildTools } from '@cubicecho/graphql-mcp';
buildTools(schema, { nameCase: NameCase.Preserve });
const isBadInput = error.extensions.code === ErrorCode.BadInput;
```

## Changed

- **`GraphqlError`'s keys other than `message` and `path` are `unknown`,** not `any`. Writing them, as an executor
  does, is unchanged. Reading one, such as `extensions`, needs a check that it is what you expect:

  ```ts
  // 4.x
  const code = result.errors?.[0]?.extensions.code;

  // 5.0
  const extensions = result.errors?.[0]?.extensions;
  const code = typeof extensions === 'object' && extensions !== null && 'code' in extensions ? extensions.code : undefined;
  ```

  The result envelope now leaves out an `extensions` that is not an object. The GraphQL spec says it is always a
  map, so a spec-following server sees no difference.

- **`buildOutputSchema` takes the return type and one options object,** typed by the new `BuildOutputSchemaOptions`.
  Every key is optional, and the defaults are as before.

  ```ts
  // 4.x
  buildOutputSchema(field.type, 2, scalars, schema);
  buildOutputSchema(field.type, 2, undefined, schema);

  // 5.0
  buildOutputSchema(field.type, { maxDepth: 2, scalars, schema });
  buildOutputSchema(field.type, { maxDepth: 2, schema });
  ```

- **`buildSelectionSet` takes the return type and one options object,** typed by the new `BuildSelectionSetOptions`.
  Its keys are `maxDepth` and `schema`, the same as `buildOutputSchema`'s, whose options extend it; pass both the same
  values. Every key is optional, and the defaults are as before.

  ```ts
  // 4.x
  buildSelectionSet(field.type, 2, schema);

  // 5.0
  buildSelectionSet(field.type, { maxDepth: 2, schema });
  ```

- **`buildOperation` takes the kind, the field and one options object,** typed by the new `BuildOperationOptions`.
  `kind` and `field` stay positional; the optional depth and schema move into `{ selectionDepth, schema }`, so the
  schema no longer needs a depth before it.

  ```ts
  // 4.x
  buildOperation(OperationKind.Query, field, 2, schema);
  buildOperation(OperationKind.Query, field, undefined, schema);

  // 5.0
  buildOperation(OperationKind.Query, field, { selectionDepth: 2, schema });
  buildOperation(OperationKind.Query, field, { schema });
  ```

- **`toCallToolResult` and `toStructuredResult` take the result and one options object,** typed by the new
  `ToolResultOptions`: `{ maxChars, hint }`. Both keys are optional, so a hint no longer needs a budget spelled out
  before it, and the defaults are as before.

  ```ts
  // 4.x
  toCallToolResult(result, 20_000);
  toStructuredResult(result, RESULT_DEFAULTS.maxChars, 'Pass a smaller first.');

  // 5.0
  toCallToolResult(result, { maxChars: 20_000 });
  toStructuredResult(result, { hint: 'Pass a smaller first.' });
  ```

- **The `context` option is now `contextValue` or `contextFactory`.** `context` took a value or a factory, so a
  function was always called, and its type, `unknown | ContextFactory`, said nothing. Give a fixed context as
  `contextValue`, which is never called, even when it is a function, or a per-call factory as `contextFactory`.
  Giving both, or the old `context` key, throws when the server is built. This applies to `createMcpServer`,
  `createServerFactory`, `createMcpServerFactory`, `createHttpHandler`, `createFetchHandler` and
  `registerGraphqlTools`, and to the `ServerRequestScope` a `ScopeForRequest` returns. `contextFromRequest` is
  unchanged and still wins over both.

  ```ts
  // 4.x
  createMcpServer({ schema, context: { tenant: 'acme' } });
  createMcpServer({ schema, context: (extra) => authFrom(extra) });
  createMcpServerFactory(options, (request) => ({ context: { user: userOf(request) } }));

  // 5.0
  createMcpServer({ schema, contextValue: { tenant: 'acme' } });
  createMcpServer({ schema, contextFactory: (extra) => authFrom(extra) });
  createMcpServerFactory(options, (request) => ({ contextValue: { user: userOf(request) } }));
  ```

- **A `ServerFactory` from `createServerFactory` takes one `ServerRequestScope`** instead of a context override and a
  selection, the same shape a `ScopeForRequest` returns.

  ```ts
  // 4.x
  const server = mint(() => caller, { exclude: ['create_todo'] });
  const narrowed = mint(undefined, { include: ['todos'] });

  // 5.0
  const server = mint({ contextValue: caller, selection: { exclude: ['create_todo'] } });
  const narrowed = mint({ selection: { include: ['todos'] } });
  ```

## Unchanged

`runExecutor`, `text`, the CLI, the tool options and the result envelope keep their names and signatures. Upgrading from 3.x: read [MIGRATING-4.md](MIGRATING-4.md) first.
