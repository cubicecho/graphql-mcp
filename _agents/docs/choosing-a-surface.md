# Choose and check a tool surface

Which of the three kinds of surface to build, generated, curated or exploratory, and how to check that an agent can call it right the first time.

## The three kinds

| Surface | An agent sees | Good for |
| --- | --- | --- |
| Generated, the default ([fields](tools-from-fields.md)) | One tool per root field | Open-ended reads, questions nobody anticipated |
| Curated ([`operations`](operations.md), [`typesOnly`](schema-extensions.md#a-surface-of-your-own)) | The few operations you wrote | Known workflows and multi-step writes |
| Exploratory ([`metaTools`](meta-tools.md)) | Four tools that navigate the schema | A schema too large to list |

A curated surface is a bet that you know the questions. It has smaller listings and fewer wrong argument shapes. It does worse on a question no operation anticipated, where raw field access lets the agent join data itself.

They combine. An operation replaces a generated tool of the same name, meta tools sit beside both, and a `tools` entry beats everything: `generated < operations < meta < tools`. The usual shape is to generate, then write by hand the two or three tools whose arguments agents get wrong.

```ts
import { createHttpHandler } from '@cubicecho/graphql-mcp';
import { schema } from './schema.js';

export const handler = createHttpHandler({
  schema,
  exclude: ['internal*'],
  mutationHints: 'byName',
  operations: /* GraphQL */ `
    # Every open todo. Use this instead of filtering \`todos\`.
    query openTodos {
      todos(status: OPEN) { id description }
    }
  `,
});
```

## Get the arguments right

Guessed argument shapes cause most failed calls. A type such as `orderBy: { <column>: { direction, priority } }` is guessed as `{ startedAt: "desc" }`, although the right shape is in the input schema. A model reads the description. In order of effort:

1. Keep the [shape examples](arguments.md#shape-examples), which are on by default.
2. Add guidance with [`extensions.mcp.appendDescription` or `decorate`](decorating.md).
3. Flatten the argument with [`mapArgs`](decorating.md#rewrite-the-arguments).
4. Write the tool as an [operation](operations.md).

Then read one tool's description with the schema covered, and ask whether you could write the call.

## Get the size down

Measure [the share of prose](input-size.md) in the listing. A few percent means [`nullBranches`](input-size.md#null-branches), [`inputField`](input-size.md#prune-input-fields), [`selectionDepth`](tools-from-fields.md#selection) and `include`/`exclude` still have work to do. At about a third, spend the effort elsewhere.
