/**
 * The opt-in schema-exploration tools. The priority here is the rule
 * enforcement on `execute`: it runs agent-written documents, so if the
 * include/exclude checks leak, a raw document becomes a way around the
 * generated tool surface.
 */

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { buildClientSchema, buildSchema, introspectionFromSchema, parse, validate } from 'graphql';
import { buildSearchIndex } from '../catalog/search-index.ts';
import { bodyOf, makeTodoSchema, payloadOf, type TextResult } from '../core/fixtures.test.ts';
import { createLocalExecutor } from './executor.ts';
import { buildMetaTools, type MetaToolDeps, type MetaToolsOptions } from './meta.ts';
import type { CustomTool } from './server.ts';

function makeTools(options: MetaToolsOptions = {}): Map<string, CustomTool> {
  const { schema, root } = makeTodoSchema();
  const tools = buildMetaTools({ schema, executor: createLocalExecutor(schema, { rootValue: root }) }, options);
  return new Map(tools.map((tool) => [tool.name, tool]));
}

async function call(
  tools: Map<string, CustomTool>,
  name: string,
  args: Record<string, unknown> = {},
): Promise<TextResult> {
  const tool = tools.get(name);
  assert.ok(tool, `no meta tool named ${name}`);
  return (await tool.handler(args, undefined)) as TextResult;
}

describe('buildMetaTools', () => {
  test('builds all four tools with the default prefix', () => {
    assert.deepEqual(
      [...makeTools().keys()],
      ['graphql_introspect', 'graphql_search', 'graphql_validate', 'graphql_execute'],
    );
  });

  test('builds nothing for a name that is only an Object property, such as toString', () => {
    const tools = makeTools({ tools: ['toString' as never] });

    assert.equal(tools.size, 0);
  });

  test('tools selects a subset and prefix renames them', () => {
    const tools = makeTools({ tools: ['introspect', 'execute'], prefix: 'api__' });
    assert.deepEqual([...tools.keys()], ['api__introspect', 'api__execute']);
  });

  test('annotates execute read-only when mutations are off', () => {
    const off = makeTools({ allowMutations: false }).get('graphql_execute');

    assert.equal(off?.annotations?.readOnlyHint, true);
    assert.equal(off?.annotations?.destructiveHint, false);
  });

  test('annotates execute destructive when mutations are on', () => {
    const on = makeTools().get('graphql_execute');

    assert.equal(on?.annotations?.readOnlyHint, false);
    assert.equal(on?.annotations?.destructiveHint, true);
  });
});

describe('graphql_introspect', () => {
  test('leaves Mutation out of the overview when execute may not run mutations', async () => {
    const out = bodyOf(await call(makeTools({ allowMutations: false }), 'graphql_introspect'));

    assert.match(out, /^type Query \{/m);
    assert.doesNotMatch(out, /^type Mutation \{/m);
  });

  test('prints the callable root fields when given no argument', async () => {
    const out = bodyOf(await call(makeTools(), 'graphql_introspect'));

    assert.match(out, /type Query \{/);
    assert.match(out, /todos\(status: TodoStatus\): \[Todo!\]!/);
    assert.match(out, /type Mutation \{/);
  });

  test('lists every type name when given no argument', async () => {
    const out = bodyOf(await call(makeTools(), 'graphql_introspect'));

    assert.match(out, /Types \(\d+\): .*Todo/);
  });

  test('the overview hides root fields the rules deny', async () => {
    const out = bodyOf(await call(makeTools({ exclude: ['Mutation.*'] }), 'graphql_introspect'));

    assert.doesNotMatch(out, /type Mutation \{/);
    assert.doesNotMatch(out, /createTodo/);
    // Non-root types are still listed — the rules gate calling, not reading.
    assert.match(out, /Types \(\d+\): /);
  });

  test('with a type name prints that type SDL', async () => {
    const out = bodyOf(await call(makeTools(), 'graphql_introspect', { type: 'Todo' }));

    assert.match(out, /type Todo \{/);
    assert.match(out, /completed: Boolean!/);
  });

  test('an input type carries a JSON shape example under its SDL', async () => {
    // The overview prints `createTodo(input: CreateTodoInput)` and stops there,
    // so this is the call an agent makes next — and the SDL alone still leaves
    // it to assemble the literal itself.
    const out = bodyOf(await call(makeTools(), 'graphql_introspect', { type: 'CreateTodoInput' }));

    assert.match(out, /input CreateTodoInput \{/);
    assert.match(out, /# Minimal JSON example \(required fields only\):/);
    assert.match(out, /# \{"userId":"string","description":"string"\}/);
  });

  test('an output type gets SDL and nothing else', async () => {
    // Only inputs have a shape a caller has to construct.
    const out = bodyOf(await call(makeTools(), 'graphql_introspect', { type: 'Todo' }));
    assert.doesNotMatch(out, /Minimal JSON example/);
  });

  test('the overview stays example-free', async () => {
    // A whole-schema listing is the one place the budget cannot afford them,
    // and it is exactly what the per-type call above answers better.
    const out = bodyOf(await call(makeTools(), 'graphql_introspect'));
    assert.doesNotMatch(out, /Minimal JSON example/);
  });

  test('an unknown type is an error with a suggestion', async () => {
    const result = await call(makeTools(), 'graphql_introspect', { type: 'Todoo' });

    assert.equal(result.isError, true);
    assert.match(bodyOf(result), /Unknown type 'Todoo'/);
    assert.match(bodyOf(result), /Did you mean 'Todo'/);
  });

  test('depth 2 adds the types the fields and arguments use, once each', async () => {
    const out = bodyOf(await call(makeTools(), 'graphql_introspect', { type: 'Query', depth: 2 }));

    assert.match(out, /^type Query \{/);
    assert.match(out, /^type Todo \{/m);
    assert.match(out, /^enum TodoStatus \{/m);
    assert.equal(out.match(/^type Todo \{/gm)?.length, 1);
    // `User` is reached only through `Todo`, a level further down.
    assert.doesNotMatch(out, /^type User \{/m);
    assert.doesNotMatch(out, /^scalar (String|ID|Boolean)/m);
  });

  test('depth 3 reaches a level further', async () => {
    const out = bodyOf(await call(makeTools(), 'graphql_introspect', { type: 'Query', depth: 3 }));
    assert.match(out, /^type User \{/m);
  });

  test('stops adding types at depth once maxChars is reached', async () => {
    const out = bodyOf(await call(makeTools({ maxChars: 700 }), 'graphql_introspect', { type: 'Query', depth: 5 }));

    assert.ok(out.length <= 700, `${out.length} characters`);
    assert.match(out, /^type Query \{/);
    assert.doesNotMatch(out, /\[truncated/);
  });

  test('names the types depth left out to stay within maxChars', async () => {
    const out = bodyOf(await call(makeTools({ maxChars: 700 }), 'graphql_introspect', { type: 'Query', depth: 5 }));

    assert.match(out, /# Left out to stay within the size limit: .*Introspect them by name\.$/);
  });

  test('introspection types are not reachable', async () => {
    const result = await call(makeTools(), 'graphql_introspect', { type: '__Schema' });
    assert.equal(result.isError, true);
  });
});

describe('graphql_search', () => {
  test('matches type and field names', async () => {
    const out = bodyOf(await call(makeTools(), 'graphql_search', { query: 'todo' }));

    assert.match(out, /^Query\.todos/m);
    assert.match(out, /^Mutation\.createTodo/m);
    assert.match(out, /Todo\.id/);
  });

  test('matches descriptions too', async () => {
    const out = bodyOf(await call(makeTools(), 'graphql_search', { query: 'UUID' }));
    assert.match(out, /Todo\.id/);
  });

  test('hides root fields the rules deny', async () => {
    const out = bodyOf(await call(makeTools({ exclude: ['createTodo'] }), 'graphql_search', { query: 'todo' }));

    assert.doesNotMatch(out, /Mutation\.createTodo/);
    assert.match(out, /Query\.todos\(/);
  });

  test('limit caps the number of hits', async () => {
    const out = bodyOf(await call(makeTools(), 'graphql_search', { query: 'todo', limit: 2 }));
    assert.equal(out.split('\n').filter((line) => !line.startsWith(' ')).length, 2);
  });

  test('reports a miss instead of erroring', async () => {
    const result = await call(makeTools(), 'graphql_search', { query: 'zzz' });

    assert.equal(result.isError, undefined);
    assert.match(bodyOf(result), /No type or field matches 'zzz'/);
  });

  test('asks for terms or a query when given neither', async () => {
    const result = await call(makeTools(), 'graphql_search', {});

    assert.equal(result.isError, true);
    assert.match(bodyOf(result), /Pass `terms`, `query` or both/);
  });
});

describe('graphql_search ranking', () => {
  const schema = buildSchema(/* GraphQL */ `
    type Loan {
      id: ID!
      "When the book must be back."
      dueAt: String!
      returnedAt: String
    }
    type Book {
      title: String!
      availableCopies: Int!
    }
    type Query {
      loans(overdue: Boolean): [Loan!]!
      books: [Book!]!
    }
  `);
  const library = buildSchema(/* GraphQL */ `
    enum BookSort {
      TITLE_ASC
      PUBLISHED_DESC
    }
    type Author {
      name: String!
      biography: String
    }
    type Book {
      title: String!
      author: Author!
    }
    type Query {
      books(sort: BookSort, score_greater: Int, score_lesser: Int): [Book!]!
    }
    type Mutation {
      borrowBook(bookId: ID!): Book!
    }
  `);
  const searchWith = async (args: Record<string, unknown>, deps: Partial<MetaToolDeps> = {}) => {
    const [tool] = buildMetaTools({ schema, executor: createLocalExecutor(schema), ...deps }, { tools: ['search'] });
    return bodyOf(await tool.handler(args, undefined));
  };

  // No one name holds "loan" and "due", so a substring search for the phrase found nothing.
  test('a phrase finds fields that match some of its words, best match first', async () => {
    const lines = (await searchWith({ query: 'when is the loan due' })).split('\n');
    assert.match(lines[0], /^Query\.loans(\(overdue\))?: \[Loan!\]! — Loan\.dueAt/);
  });

  test('terms are searched together, and an argument name finds its field', async () => {
    const lines = (await searchWith({ terms: ['overdue', 'late'] })).split('\n');
    assert.match(lines[0], /^Query\.loans\(overdue\): \[Loan!\]!/);
  });

  test('names split at case changes', async () => {
    assert.match(await searchWith({ terms: ['copies'] }), /^Query\.books: \[Book!\]! — Book\.availableCopies$/m);
  });

  const SUBSTRING_ROWS = [
    { query: 'urned', expected: /Loan\.returnedAt/ },
    { query: 'oan', expected: /^type Loan$/m },
  ];

  for (const row of SUBSTRING_ROWS) {
    test(`finds a substring no word matches: ${row.query}`, async () => {
      const out = await searchWith({ query: row.query });

      assert.match(out, row.expected);
    });
  }

  test('a prebuilt index is used instead of building one', async () => {
    const hit = {
      id: 'Book.title',
      kind: 'field' as const,
      type: 'Book',
      usedBy: [{ type: 'Book', field: 'title' }],
      score: 1,
    };

    const searchIndex = { schema, search: () => [hit] };

    assert.match(
      await searchWith({ query: 'nothing like it' }, { searchIndex }),
      /^Query\.books: \[Book!\]! — Book\.title$/m,
    );
  });

  test('an enum value and an input field answer through the field that takes them', async () => {
    const lines = (await searchWith({ terms: ['newest', 'published'] }, { schema: library })).split('\n');
    assert.match(lines[0], /^Query\.books\(sort\): \[Book!\]! — .*BookSort\.PUBLISHED_DESC/);
  });

  test('a scalar deeper in the graph is shown with each step from the root to its object', async () => {
    const out = await searchWith({ terms: ['biography'] }, { schema: library });
    assert.match(out, /^Query\.books → Book\.author: Author! — Author\.biography$/m);
  });

  test('leaves out subscription fields, which execute always refuses', async () => {
    const live = buildSchema(/* GraphQL */ `
      type Book {
        title: String!
      }
      type Query {
        books: [Book!]!
      }
      type Subscription {
        bookAdded: Book!
      }
    `);
    const [tool] = buildMetaTools({ schema: live, executor: createLocalExecutor(live) }, { tools: ['search'] });

    const out = bodyOf(await tool.handler({ terms: ['book', 'added'] }, undefined));

    assert.match(out, /Query\.books/);
    assert.doesNotMatch(out, /Subscription\./);
  });

  test('mutations are left out when execute may not run them', async () => {
    const [tool] = buildMetaTools(
      { schema: library, executor: createLocalExecutor(library) },
      { tools: ['search'], allowMutations: false },
    );

    const out = bodyOf(await tool.handler({ terms: ['borrow', 'book'] }, undefined));

    assert.doesNotMatch(out, /Mutation\./);
  });

  test('the best answers carry a document that validates, with the variables the search could fill', async () => {
    const [line, example] = (await searchWith({ terms: ['newest', 'published'] }, { schema: library })).split('\n');

    assert.match(line, /^Query\.books\(sort\)/);
    const [, document, variables] = example.match(/^ {2}(query.*) variables (\{.*\})$/) ?? [];
    assert.equal(document, 'query($sort: BookSort) { books(sort: $sort) { title } }');
    assert.deepEqual(JSON.parse(variables), { sort: 'PUBLISHED_DESC' });
    assert.deepEqual(validate(library, parse(document)), []);
  });

  test('comparison variants of one argument are shown once', async () => {
    const out = await searchWith({ terms: ['score'] }, { schema: library });

    assert.match(out, /^Query\.books\(score_greater\)/m);
    assert.doesNotMatch(out, /score_lesser/);
  });

  test('an index built from another schema is refused', () => {
    const other = buildSearchIndex(buildSchema('type Query { a: Int }'));
    assert.throws(
      () => buildMetaTools({ schema, executor: createLocalExecutor(schema), searchIndex: other }),
      /graphql-mcp: searchIndex was built from a different schema.*buildSearchIndex\(deps\.schema\)/,
    );
  });
});

describe('graphql_validate', () => {
  test('accepts a valid document', async () => {
    const result = await call(makeTools(), 'graphql_validate', {
      query: '{ todos { id } }',
    });

    assert.equal(result.isError, undefined);
    assert.equal(bodyOf(result), 'Valid.');
  });

  test('reports validation errors', async () => {
    const result = await call(makeTools(), 'graphql_validate', {
      query: '{ todos { nope } }',
    });

    assert.equal(result.isError, true);
    assert.match(bodyOf(result), /Invalid document:/);
    assert.match(bodyOf(result), /Cannot query field "nope"/);
  });

  test('reports a syntax error distinctly', async () => {
    const result = await call(makeTools(), 'graphql_validate', { query: '{ todos {' });

    assert.equal(result.isError, true);
    assert.match(bodyOf(result), /^Syntax error: /);
  });

  test('does not enforce the execute rules — validate only reads', async () => {
    const result = await call(makeTools({ exclude: ['createTodo'] }), 'graphql_validate', {
      query: 'mutation { createTodo(input: { userId: "u", description: "d" }) { id } }',
    });
    assert.equal(bodyOf(result), 'Valid.');
  });
});

describe('the SDL attached to a rejected document', () => {
  test('an unknown field brings the type it was selected on', async () => {
    const out = bodyOf(await call(makeTools(), 'graphql_validate', { query: '{ todos { nope } }' }));

    assert.match(out, /Cannot query field "nope" on type "Todo"/);
    assert.match(out, /Types involved:\n[\s\S]*type Todo \{/);
    assert.doesNotMatch(out, /scalar String/);
  });

  test('a bad enum value brings the enum', async () => {
    const out = bodyOf(await call(makeTools(), 'graphql_validate', { query: '{ todos(status: NOPE) { id } }' }));
    assert.match(out, /enum TodoStatus \{/);
  });

  test('a missing input field brings the input type and its example', async () => {
    const out = bodyOf(
      await call(makeTools(), 'graphql_execute', {
        query: 'mutation { createTodo(input: { userId: "u" }) { id } }',
      }),
    );

    assert.match(out, /input CreateTodoInput \{/);
    assert.match(out, /# Minimal JSON example/);
  });

  test('an unknown input field brings the input object', async () => {
    const out = bodyOf(
      await call(makeTools(), 'graphql_validate', {
        query: 'mutation { createTodo(input: { userId: "u", description: "d", bogus: 1 }) { id } }',
      }),
    );
    assert.match(out, /input CreateTodoInput \{/);
  });

  test('a fragment on the wrong type brings that type', async () => {
    const out = bodyOf(await call(makeTools(), 'graphql_validate', { query: '{ todos { ... on User { id } } }' }));
    assert.match(out, /type User \{/);
  });

  test('an unknown argument brings the root type, trimmed to the callable fields', async () => {
    const result = await call(makeTools({ exclude: ['todo'] }), 'graphql_execute', {
      query: '{ todos(bogus: 1) { id } }',
    });

    assert.equal(result.isError, true);
    const out = bodyOf(result);
    assert.match(out, /Unknown argument "bogus"/);
    assert.match(out, /type Query \{\n {2}todos\(status: TodoStatus\): \[Todo!\]!\n\}/);
    assert.doesNotMatch(out, /todo\(id/);
  });

  test('keeps Mutation out of the attached SDL when mutations are off', async () => {
    const off = bodyOf(
      await call(makeTools({ allowMutations: false }), 'graphql_validate', { query: 'mutation { nope }' }),
    );

    assert.match(off, /Cannot query field "nope" on type "Mutation"/);
    assert.doesNotMatch(off, /Types involved|createTodo/);
  });

  test('attaches the Mutation type when mutations are on', async () => {
    const on = bodyOf(await call(makeTools(), 'graphql_validate', { query: 'mutation { nope }' }));

    assert.match(on, /type Mutation \{\n {2}createTodo/);
  });

  test('a type that does not fit maxChars is named instead', async () => {
    const out = bodyOf(await call(makeTools({ maxChars: 400 }), 'graphql_validate', { query: '{ todos { nope } }' }));

    assert.doesNotMatch(out, /type Todo \{/);
    assert.match(out, /left out for size: Todo\. Call `graphql_introspect` with a type name/);
  });
});

describe('graphql_execute', () => {
  test('passes the MCP request signal to the executor', async () => {
    const { schema, root } = makeTodoSchema();
    const local = createLocalExecutor(schema, { rootValue: root });
    const signals: Array<AbortSignal | undefined> = [];
    const [tool] = buildMetaTools(
      {
        schema,
        executor: (request) => {
          signals.push(request.signal);
          return local(request);
        },
      },
      { tools: ['execute'] },
    );
    const cancel = new AbortController();

    await tool.handler({ query: '{ todos { id } }' }, { mcpReq: { signal: cancel.signal } });

    assert.equal(signals[0], cancel.signal);
  });

  test('runs a document and returns the data', async () => {
    const result = await call(makeTools(), 'graphql_execute', {
      query: '{ todos { id description } }',
    });

    assert.equal(result.isError, false);
    const { data } = payloadOf(result);
    assert.equal(data.todos.length, 2);
  });

  test('passes variables through', async () => {
    const result = await call(makeTools(), 'graphql_execute', {
      query: 'query One($id: String!) { todo(id: $id) { description } }',
      variables: { id: 'todo-2' },
    });
    const { data } = payloadOf(result);

    assert.equal(data.todo.description, 'read the brief');
  });

  test('runs a mutation when allowed', async () => {
    const result = await call(makeTools(), 'graphql_execute', {
      query: 'mutation { createTodo(input: { userId: "u1", description: "fresh" }) { description } }',
    });

    assert.equal(result.isError, false);
    const { data } = payloadOf(result);
    assert.equal(data.createTodo.description, 'fresh');
  });

  test('a GraphQL execution error comes back as isError', async () => {
    const { schema } = makeTodoSchema();
    const tools = new Map(
      buildMetaTools({
        schema,
        // No rootValue, so the non-null `[Todo!]!` resolves to null and errors.
        executor: createLocalExecutor(schema),
      }).map((t) => [t.name, t]),
    );

    const result = await call(tools, 'graphql_execute', { query: '{ todos { id } }' });

    assert.equal(result.isError, true);
    assert.ok(payloadOf(result).errors);
  });

  test('rejects a syntax error before touching the executor', async () => {
    const result = await call(makeTools(), 'graphql_execute', { query: '{ todos {' });

    assert.equal(result.isError, true);
    assert.match(bodyOf(result), /^Syntax error: /);
  });

  test('rejects a document that fails validation', async () => {
    const result = await call(makeTools(), 'graphql_execute', { query: '{ nope }' });

    assert.equal(result.isError, true);
    assert.match(bodyOf(result), /Invalid document:/);
  });

  test('requires operationName when the document defines several', async () => {
    const result = await call(makeTools(), 'graphql_execute', {
      query: 'query A { todos { id } } query B { todos { id } }',
    });

    assert.equal(result.isError, true);
    assert.match(bodyOf(result), /multiple operations \(A, B\) — pass operationName/);
  });

  test('picks the named operation', async () => {
    const result = await call(makeTools(), 'graphql_execute', {
      query: 'query A { todo(id: "todo-1") { id } } query B { todos { id } }',
      operationName: 'B',
    });
    const { data } = payloadOf(result);

    assert.ok(Array.isArray(data.todos));
  });

  test('reports an unknown operationName', async () => {
    const result = await call(makeTools(), 'graphql_execute', {
      query: 'query A { todos { id } }',
      operationName: 'C',
    });

    assert.equal(result.isError, true);
    assert.match(bodyOf(result), /No operation named 'C'/);
  });

  test('refuses subscriptions, without reaching the executor', async () => {
    // The todo fixture has no Subscription type (validate would reject first),
    // so use a schema that does, to reach the subscription branch.
    const schema = buildSchema('type Query { ping: String }\ntype Subscription { ticks: String }');
    let called = false;
    const tools = new Map(
      buildMetaTools({
        schema,
        executor: async () => {
          called = true;
          return { data: null };
        },
      }).map((t) => [t.name, t]),
    );

    const result = await call(tools, 'graphql_execute', { query: 'subscription { ticks }' });

    assert.equal(result.isError, true);
    assert.match(bodyOf(result), /Subscriptions are not supported over MCP\./);
    assert.equal(called, false);
  });
});

describe('graphql_execute rule enforcement', () => {
  test('refuses a root field denied by exclude', async () => {
    const result = await call(makeTools({ exclude: ['createTodo'] }), 'graphql_execute', {
      query: 'mutation { createTodo(input: { userId: "u", description: "d" }) { id } }',
    });

    assert.equal(result.isError, true);
    assert.match(bodyOf(result), /Not permitted: `createTodo`/);
    assert.match(bodyOf(result), /graphql_introspect/);
  });

  test('refuses a root field outside include', async () => {
    const result = await call(makeTools({ include: ['todos'] }), 'graphql_execute', {
      query: '{ todo(id: "todo-1") { id } }',
    });

    assert.equal(result.isError, true);
    assert.match(bodyOf(result), /Not permitted: `todo`/);
  });

  test('allows a root field inside include', async () => {
    const result = await call(makeTools({ include: ['todos'] }), 'graphql_execute', {
      query: '{ todos { id } }',
    });
    assert.equal(result.isError, false);
  });

  test('only root fields are gated — nested field names are not', async () => {
    // `Todo.createdBy` shares no name with a denied root field, but `todo` does
    // appear as `User.todos`; selecting it must not be treated as a root call.
    const result = await call(makeTools({ include: ['todo'] }), 'graphql_execute', {
      query: '{ todo(id: "todo-1") { createdBy { todos { id } } } }',
    });
    assert.equal(result.isError, false);
  });

  test('names every denied root field, not just the first', async () => {
    const result = await call(makeTools({ include: ['nothing'] }), 'graphql_execute', {
      query: '{ todos { id } todo(id: "todo-1") { id } }',
    });
    assert.match(bodyOf(result), /Not permitted: `todos`, `todo`/);
  });

  test('a root fragment spread cannot hide a denied field', async () => {
    const result = await call(makeTools({ exclude: ['todo'] }), 'graphql_execute', {
      query: '{ ...Roots } fragment Roots on Query { todo(id: "todo-1") { id } }',
    });

    assert.equal(result.isError, true);
    assert.match(bodyOf(result), /Not permitted: `todo`/);
  });

  test('a nested fragment spread cannot hide a denied field either', async () => {
    const result = await call(makeTools({ exclude: ['todo'] }), 'graphql_execute', {
      query: '{ ...Outer } fragment Outer on Query { ...Inner } fragment Inner on Query { todo(id: "x") { id } }',
    });

    assert.equal(result.isError, true);
    assert.match(bodyOf(result), /Not permitted: `todo`/);
  });

  test('a root inline fragment cannot hide a denied field', async () => {
    const result = await call(makeTools({ exclude: ['todo'] }), 'graphql_execute', {
      query: '{ ... on Query { todo(id: "todo-1") { id } } }',
    });

    assert.equal(result.isError, true);
    assert.match(bodyOf(result), /Not permitted: `todo`/);
  });

  test('__typename at the root is always permitted', async () => {
    const result = await call(makeTools({ include: ['todos'] }), 'graphql_execute', {
      query: '{ __typename todos { id } }',
    });
    assert.equal(result.isError, false);
  });

  test('refuses mutations when allowMutations is false', async () => {
    const result = await call(makeTools({ allowMutations: false }), 'graphql_execute', {
      query: 'mutation { createTodo(input: { userId: "u", description: "d" }) { id } }',
    });

    assert.equal(result.isError, true);
    assert.match(bodyOf(result), /does not allow mutations/);
  });

  test('a Query-scoped rule does not gate a same-named mutation field', async () => {
    // `Query.*` constrains the kind, so mutations fall outside the include list.
    const result = await call(makeTools({ include: ['Query.*'] }), 'graphql_execute', {
      query: 'mutation { createTodo(input: { userId: "u", description: "d" }) { id } }',
    });

    assert.equal(result.isError, true);
    assert.match(bodyOf(result), /Not permitted: `createTodo`/);
  });
});

describe('meta tool context and truncation', () => {
  test('execute resolves the per-call context and passes it to the executor', async () => {
    const { schema } = makeTodoSchema();
    let seen: unknown;
    const tools = new Map(
      buildMetaTools({
        schema,
        executor: async ({ context }) => {
          seen = context;
          return { data: { todos: [] } };
        },
        resolveContext: async (extra) => ({ from: extra }),
      }).map((t) => [t.name, t]),
    );

    const tool = tools.get('graphql_execute');
    assert.ok(tool);

    await tool.handler({ query: '{ todos { id } }' }, { token: 'abc' });

    assert.deepEqual(seen, { from: { token: 'abc' } });
  });

  test('maxChars truncates a long result with a note', async () => {
    const out = bodyOf(await call(makeTools({ maxChars: 40 }), 'graphql_introspect'));

    assert.match(out, /\[truncated \d+ of \d+ characters/);
    // The clamp keeps the budget plus the note.
    assert.ok(out.startsWith('type Query {'));
  });

  test('maxChars clamps an execute result too, without breaking the JSON', async () => {
    const result = await call(makeTools({ maxChars: 30 }), 'graphql_execute', {
      query: '{ todos { id description } }',
    });
    // An execute body is JSON, so it is clamped structurally rather than sliced:
    // a 30-char budget leaves no room for rows, and saying so costs more than
    // the budget. Validity wins over the budget — a body a client cannot parse
    // is worth nothing, however small.
    const payload = payloadOf(result) as {
      data?: unknown;
      truncated?: { advice: string };
    };

    assert.equal(payload.data, undefined);
    assert.match(payload.truncated?.advice ?? '', /narrow the query/);
  });
});

describe('graphql_introspect deprecation', () => {
  const schema = buildSchema(/* GraphQL */ `
    type T {
      id: ID!
      stale: String @deprecated(reason: "gone in v3")
    }
    type Query {
      t: T!
      old: T! @deprecated(reason: "use t")
    }
  `);

  async function introspect(args: Record<string, unknown>) {
    const tools = buildMetaTools({ schema, executor: createLocalExecutor(schema) }, {});
    const tool = tools.find((t) => t.name === 'graphql_introspect');
    assert.ok(tool);
    const result = await tool.handler(args, {});
    return bodyOf(result);
  }

  // On a schema large enough to need the meta tools, this listing can be the
  // agent's whole view of the root fields.
  test('the root-field overview marks a deprecated field', async () => {
    const text = await introspect({});
    assert.match(text, /old: T! @deprecated\(reason: "use t"\)/);
  });

  test('a live field is left unmarked', async () => {
    const text = await introspect({});
    assert.match(text, /^ {2}t: T!$/m);
  });

  test('the per-type view still prints SDL deprecations', async () => {
    const text = await introspect({ type: 'T' });
    assert.match(text, /stale: String @deprecated\(reason: "gone in v3"\)/);
  });
});

describe('graphql_introspect argument defaults', () => {
  const sdl = buildSchema(/* GraphQL */ `
    enum Status {
      OPEN
      DONE
    }
    input Filter {
      status: Status
    }
    type Query {
      todos(status: Status = OPEN, first: Int = 20, filter: Filter = {}): [String!]!
      todo(id: ID!): String
    }
  `);

  async function overviewOf(schema: typeof sdl): Promise<string> {
    const tools = buildMetaTools({ schema, executor: createLocalExecutor(schema) }, { tools: ['introspect'] });
    return bodyOf(await tools[0].handler({}, {}));
  }

  test('the overview shows each default an argument has', async () => {
    const text = await overviewOf(sdl);

    assert.match(text, /todos\(status: Status = OPEN, first: Int = 20, filter: Filter = \{ *\}\)/);
    assert.match(text, /todo\(id: ID!\): String/);
  });

  // A schema built from introspection, as a server for a remote endpoint has, carries no AST.
  test('defaults survive a schema built from introspection', async () => {
    const text = await overviewOf(buildClientSchema(introspectionFromSchema(sdl)));

    assert.match(text, /status: Status = OPEN/);
    assert.match(text, /first: Int = 20/);
    assert.match(text, /filter: Filter = \{ *\}/);
  });
});
