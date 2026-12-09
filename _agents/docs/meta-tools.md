# Schema-exploration tools

Let an agent navigate a schema too large to list with `metaTools`: look up types, search, validate a document and run one, and what limits the documents it may run.

```ts
import { createHttpHandler } from '@cubicecho/graphql-mcp';
import { schema } from './schema.js';

export const handler = createHttpHandler({
  schema,
  includeQueries: false, // no generated tools
  includeMutations: false,
  metaTools: { allowMutations: true }, // without this, mutations are refused
});
```

| Tool | Does |
| --- | --- |
| `graphql_introspect` | With no argument, the callable root fields and every type name. With `type`, that type's SDL, and a JSON shape example for an input type. With `depth` above 1, also the types it uses, a level at a time, until `maxChars`; the types that did not fit are named |
| `graphql_search` | Ranks the types and fields that match `terms` or a `query`, best first, the best with a document that validates. See [Search](#search). `limit` defaults to 10 |
| `graphql_validate` | Checks a document without running it. Errors come with the SDL of the types they name |
| `graphql_execute` | Runs a document with `variables` and `operationName`. A document that fails validation is answered like `validate` |

`metaTools: true` adds all four beside the generated tools. A `tools` entry of the same name replaces a meta tool, and a meta tool replaces an operation or a generated tool.

```ts
import { createHttpHandler } from '@cubicecho/graphql-mcp';
import { schema } from './schema.js';

export const handler = createHttpHandler({
  schema,
  metaTools: {
    tools: ['introspect', 'search', 'execute'],
    prefix: 'todo_api_', // default 'graphql_'
    include: ['Query.*'], // default: the server's include
    exclude: ['Query.auditLog'], // default: the server's exclude
    filter: (field) => field.name.startsWith('internal') === false, // default: the server's filter
    allowMutations: false, // default: includeMutations
    maxChars: 20_000, // default: the server's maxChars
  },
});
```

Keep `introspect` with `execute`: the description of `execute` points to it, and nothing else shows the schema.

## Search

`graphql_search` takes `terms`, a list of words and short phrases, and a `query` phrase, either or both. Its description asks agents to include synonyms, since the agent's words and the schema's often differ. Every type, field, argument, input field and enum value is ranked with BM25 by how well it matches any of the words, so `["overdue", "due date", "deadline", "todo"]` finds `Todo.dueAt` though no name holds all of it.

Each line of the answer is one place to start a document, best first:

```text
Query.Page → Page.media(sort, type): [Media] — Media.averageScore, MediaSort.SCORE_DESC
  query($sort: [MediaSort], $type: MediaType) { Page { media(sort: $sort, type: $type) { averageScore id } } } variables {"sort":["SCORE_DESC"]}
```

- The path runs from the root field down to the field the matches belong to, each step shown.
- The arguments in parentheses are the ones that matched, a sort first. Comparison variants such as `score_greater` and `score_lesser` are shown once.
- After the dash come up to four members that matched: fields to select first, then input fields and enum values to pass.
- An input field or enum value counts toward every field whose arguments take it, directly or one input level down. One that many fields take counts less toward each.
- A scalar counts toward the field that returns its object, and a deeper field scores a little lower than a shallow one.
- The best five answers are each followed by a document to run, indented. It passes the arguments the path requires and up to two matched ones as variables, and fills an enum argument with the value that matched. It selects the matched fields, one level down too, and an identifying field such as `id`. A document is shown only if it validates, so an agent can go from search straight to `execute`.
- Plain substring matches follow the ranked lines, so a fragment such as `urned` still finds `returnedAt`.
- Root fields the rules refuse are left out, and so are subscription fields, and mutations when `allowMutations` is off, as `execute` would refuse them.

Names split at case changes and underscores, so `availableCopies` matches "copies". A match counts most in a name, then in a type, then in a parent type or argument name, then in a description.

The index is built once per server factory, not per request: 50–100 ms on the benchmark's generated schemas of about 170 types, against 2–3 ms a search. A caller of `buildMetaTools` can build it with `buildSearchIndex(schema)` and pass it as `searchIndex`. Without one, the tools build their own on the first search. `npm run bench:search` measures the ranking against a fixed set of questions, and how often an example document runs the answer.

## Errors that bring the schema

When `validate` or `execute` rejects a document, the answer lists the errors, then the SDL of the types they are about, under `Types involved:`. For `Cannot query field "nme" on type "Country"` that is `type Country { … }`, so the agent can fix the document without calling `introspect`. The types come from where each error points in the document (the type a field was selected on, an argument's or input field's type, a variable's type) and from type names quoted in the message.

- An input type comes with its JSON shape example, as `introspect` prints it.
- `Query` and `Mutation` list only the fields `execute` may call. `Mutation` is left out when mutations are off, and `Subscription` always.
- Built-in scalars and introspection types are left out.
- Types are added in order while the answer fits `maxChars`. One that doesn't fit is named at the end, never cut.

## What execute may call

Every root field of the document is checked, through fragments and aliases, against the `include` and `exclude` patterns, `filter`, `extensions.mcp.hidden` and `allowMutations`. Subscriptions are refused.

| Server option | `graphql_execute` |
| --- | --- |
| `include`, `exclude`, `filter` | Obeys them |
| `extensions.mcp.hidden` | Refuses the field |
| `includeMutations: false` | Refuses mutations, unless `allowMutations: true` |
| `includeQueries: false` | Still runs queries |
| `includeDeprecated: false` | Does not read it, so deprecated fields stay callable |
| `toolsFor` | Can leave out `graphql_execute` itself, and does not limit what it runs |

Use `exclude` or `filter` for a field no agent may call, and permissions on the schema for anything that matters. `introspect` with a type name, and `validate`, see the whole schema, denied fields included. Documents are validated with graphql-js's standard rules only, so there is no depth or cost limit.

`graphql_execute` is one tool, so with mutations allowed it is annotated destructive for reads too.

A document that runs is answered with the [usual envelope](results.md). The other three tools, and a refused document, answer in prose. None of them lists an output schema, even under [`structuredContent`](results.md#structured-content).
