/**
 * Covers `buildOperationTools` — the curated surface. The descriptors it
 * produces are the same shape `buildTools` produces, so the assertions here are
 * about the parts only a hand-written document has: comment-derived prose,
 * variable defaults, cross-file fragments, and the five boot-time refusals.
 */

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { buildSchema, parse, Source } from 'graphql';
import { z } from 'zod';
import { makeTodoSchema, named, renderedInput, TODO_FRAGMENTS, TODO_OPERATIONS } from '../core/fixtures.test.ts';
import { buildOperationTools } from './operations.ts';
import type { ToolDescriptor } from './tools.ts';

/** The todos fixture with its hand-written documents. */
function todoOperations(options: Parameters<typeof buildOperationTools>[2] = {}): ToolDescriptor[] {
  const { schema } = makeTodoSchema();
  return buildOperationTools(schema, [TODO_OPERATIONS, TODO_FRAGMENTS], options);
}

/** A schema with a subscription root, a paging field, and an enum. */
const TASK_SDL = /* GraphQL */ `
  enum Status {
    OPEN
    DONE
  }
  type Task {
    id: ID!
    title: String!
  }
  type Query {
    tasks(limit: Int, offset: Int, status: Status): [Task!]!
    task(id: ID!): Task
  }
  type Mutation {
    deleteTask(id: ID!): Boolean!
  }
  type Subscription {
    taskAdded: Task!
  }
`;

/** Builds descriptors from one source over {@link TASK_SDL}. */
function tasks(document: string, options: Parameters<typeof buildOperationTools>[2] = {}): ToolDescriptor[] {
  return buildOperationTools(buildSchema(TASK_SDL), new Source(document, 'ops.graphql'), options);
}

describe('buildOperationTools', () => {
  const NAME_CASES: Array<{ label: string; options: Parameters<typeof buildOperationTools>[2]; expected: string[] }> = [
    { label: 'snake_case by default', options: {}, expected: ['add_todo', 'list_todos', 'one_todo'] },
    {
      label: "its own casing under nameCase 'preserve'",
      options: { nameCase: 'preserve' },
      expected: ['addTodo', 'listTodos', 'oneTodo'],
    },
  ];

  for (const { label, options, expected } of NAME_CASES) {
    test(`names a tool from the operation name, in ${label}`, () => {
      const built = todoOperations(options);

      assert.deepEqual(built.map((d) => d.name).sort(), expected);
    });
  }

  test('keeps the operation name separate from the tool name', () => {
    const tool = named(todoOperations(), 'list_todos');

    // The tool is `list_todos`; the document still says `listTodos`, and that is
    // the name the executor has to send as `operationName`.
    assert.equal(tool.operationName, 'listTodos');
    assert.equal(tool.title, 'List Todos');
    assert.match(tool.query, /^query listTodos\(/);
  });

  test('sets argNames to the declared variables, in declaration order', () => {
    const [tool] = tasks(`query listTasks($status: Status, $limit: Int) {
      tasks(status: $status, limit: $limit) { id }
    }`);
    assert.deepEqual(tool.argNames, ['status', 'limit']);
  });

  test('marks a query operation as a read-only query', () => {
    const list = named(todoOperations(), 'list_todos');

    assert.equal(list.kind, 'query');
    assert.equal(list.annotations.readOnlyHint, true);
  });

  test('marks a mutation operation as a destructive mutation', () => {
    const add = named(todoOperations(), 'add_todo');

    assert.equal(add.kind, 'mutation');
    assert.equal(add.annotations.readOnlyHint, false);
    assert.equal(add.annotations.destructiveHint, true);
  });

  test('does not mark a delete field idempotent behind a non-delete operation name under mutationHints byName', () => {
    // `deleteTask` is the field; the *author* named the operation `retireTask`,
    // and that choice is the better signal — so a `delete` field behind a
    // non-`delete` operation name is not claimed to be destructive-idempotent.
    const document = `mutation retireTask($id: ID!) { deleteTask(id: $id) }`;

    const [chosen] = tasks(document, { mutationHints: 'byName' });

    assert.equal(chosen.annotations.idempotentHint, false);
  });

  test('marks a delete operation idempotent under mutationHints byName', () => {
    const document = `mutation deleteTask($id: ID!) { deleteTask(id: $id) }`;

    const [conventional] = tasks(document, { mutationHints: 'byName' });

    assert.equal(conventional.annotations.idempotentHint, true);
  });

  test('carries a fragment the operation spreads', () => {
    const list = named(todoOperations(), 'list_todos');

    assert.match(list.query, /fragment TodoFields on Todo/);
  });

  test('leaves out a fragment the operation never spreads', () => {
    // `separateOperations` collects what this operation reaches, and only that:
    // the mutation never spreads `TodoFields`, so it must not carry it.
    const add = named(todoOperations(), 'add_todo');

    assert.doesNotMatch(add.query, /fragment TodoFields/);
  });

  test('accepts a fragment that lives in a source of its own', () => {
    // The two sources are merged before validation, so this resolves. Passing
    // the operations alone must not — that is what proves the merge is load
    // bearing rather than incidental.
    const { schema } = makeTodoSchema();
    assert.throws(() => buildOperationTools(schema, TODO_OPERATIONS), /Unknown fragment "TodoFields"/);
  });

  test('allows an unused fragment, because a shared fragment file has some', () => {
    const { schema } = makeTodoSchema();
    const spare = new Source('fragment Unused on Todo { completed }', 'spare.graphql');

    const built = buildOperationTools(schema, [TODO_OPERATIONS, TODO_FRAGMENTS, spare]);

    assert.equal(built.length, 3);
  });

  test('makes a non-null variable with a default optional', () => {
    // `$limit: Int! = 10` means "you may omit it; it is never null". Requiring
    // it would make an agent send a value the document already chose.
    const document = `query listTasks($limit: Int! = 10) { tasks(limit: $limit) { id } }`;

    const [tool] = tasks(document);

    assert.equal(z.object(tool.inputSchema).safeParse({}).success, true);
    assert.doesNotMatch(renderedInput(tool.inputSchema), /"required"/);
  });

  test('advertises the default of a non-null variable', () => {
    const document = `query listTasks($limit: Int! = 10) { tasks(limit: $limit) { id } }`;

    const [tool] = tasks(document);

    assert.match(tool.description, /omit for the default `10`/);
    assert.match(renderedInput(tool.inputSchema), /"default":10/);
  });

  test('keeps a non-null variable without a default required', () => {
    const [tool] = tasks(`query oneTask($id: ID!) { task(id: $id) { id } }`);
    assert.equal(z.object(tool.inputSchema).safeParse({}).success, false);
  });

  test('renders an enum default as its SDL name, not its internal value', () => {
    const [tool] = tasks(`query listTasks($status: Status = OPEN) {
      tasks(status: $status) { id }
    }`);

    assert.match(tool.description, /omit for the default `OPEN`/);
    assert.match(renderedInput(tool.inputSchema), /"default":"OPEN"/);
  });

  const NULLABLE_DOCUMENT = `query listTasks($status: Status = OPEN) {
      tasks(status: $status) { id }
    }`;

  test('keeps the explicit-null branch by default', () => {
    const [always] = tasks(NULLABLE_DOCUMENT);

    assert.match(renderedInput(always.inputSchema), /"null"/);
  });

  test('drops the explicit-null branch under nullBranches never', () => {
    const [never] = tasks(NULLABLE_DOCUMENT, { nullBranches: 'never' });

    assert.doesNotMatch(renderedInput(never.inputSchema), /"null"/);
  });

  test('describes the explicit-null call by default', () => {
    const [always] = tasks(NULLABLE_DOCUMENT);

    assert.match(always.description, /an explicit `null` is sent as null/);
  });

  test('drops the explicit-null prose under nullBranches never', () => {
    // The prose has to move with the schema: warning about an explicit `null`
    // that the schema now rejects describes a call nobody can make.
    const [never] = tasks(NULLABLE_DOCUMENT, { nullBranches: 'never' });

    assert.doesNotMatch(never.description, /explicit `null`/);
  });

  test('carries a per-type mode over, unlike a per-field callback', () => {
    // The whole reason `{ byType }` survives the trip into `buildOperationTools`
    // where `(field, kind) => ...` cannot: it is keyed on the input type, so it
    // has nothing to ask about the root field an operation lacks.
    const document = `query listTasks($status: Status = OPEN, $limit: Int) {
      tasks(status: $status, limit: $limit) { id }
    }`;
    const [tool] = tasks(document, {
      nullBranches: { byType: (type) => (type.name === 'Status' ? 'never' : 'always') },
    });

    const rendered = renderedInput(tool.inputSchema);

    assert.doesNotMatch(rendered, /"status":\{"anyOf"/);
    assert.match(rendered, /"limit":\{"anyOf"/);
    // The prose is resolved per argument from the same setting.
    assert.doesNotMatch(tool.description, /`OPEN`; an explicit `null`/);
  });

  test('carries a per-parent mode over, deciding variables by its byType', () => {
    // A variable sits in no input object, so only the `byType` beside `byParent` reaches it.
    const document = `query listTasks($status: Status, $limit: Int) {
      tasks(status: $status, limit: $limit) { id }
    }`;
    const [tool] = tasks(document, {
      nullBranches: { byParent: () => 'never', byType: (type) => (type.name === 'Status' ? 'never' : 'always') },
    });

    const rendered = renderedInput(tool.inputSchema);

    assert.doesNotMatch(rendered, /"status":\{"anyOf"/);
    assert.match(rendered, /"limit":\{"anyOf"/);
  });

  test('gives a paging operation the same truncation hint a field would get', () => {
    const document = `query listTasks($limit: Int, $offset: Int) {
      tasks(limit: $limit, offset: $offset) { id }
    }`;

    const [tool] = tasks(document);

    assert.match(tool.pageHint ?? '', /`limit` to cap the page size/);
  });

  test('gives no truncation hint to an operation that does not page', () => {
    const [none] = tasks(`query listTasks { tasks { id } }`);

    assert.equal(none.pageHint, undefined);
  });

  test('gives an input variable the same shape example a field argument gets', () => {
    const tool = named(todoOperations(), 'add_todo');

    const [, json] = /shape: (.+)/.exec(tool.description) ?? [];

    assert.ok(json, `no shape example in:\n${tool.description}`);
    // The strongest assertion available: the example the prose shows has to
    // satisfy the schema the tool advertises.
    assert.equal(tool.inputSchema.input.safeParse(JSON.parse(json)).success, true);
  });

  test('omits the examples under exampleDepth 0', () => {
    const { schema } = makeTodoSchema();

    const built = buildOperationTools(schema, [TODO_OPERATIONS, TODO_FRAGMENTS], {
      exampleDepth: 0,
    });

    assert.doesNotMatch(named(built, 'add_todo').description, /shape:/);
  });

  test('ends the description with the operation it will run', () => {
    const tool = named(todoOperations(), 'one_todo');

    assert.match(tool.description, /Runs this operation \(written by hand/);
    assert.ok(tool.description.includes(tool.query), 'the printed query is not in the description verbatim');
  });
});

describe('buildOperationTools comment attachment', () => {
  test("turns an operation's leading comment block into its summary", () => {
    const tool = named(todoOperations(), 'list_todos');
    assert.equal(
      tool.description.split('\n').slice(0, 2).join('\n'),
      'List every todo on the board.\nPass `status` to narrow it.',
    );
  });

  test("turns a variable's leading comment into its argument prose", () => {
    // The one thing GraphQL gives an operation no syntax for at all.
    assert.match(named(todoOperations(), 'list_todos').description, /— Only todos in this state\./);
  });

  test('falls back to a generic summary for an operation with no comment', () => {
    assert.equal(named(todoOperations(), 'one_todo').description.split('\n')[0], 'The `oneTodo` query.');
  });

  test('ends the block at a blank line, so a file header is not captured', () => {
    const [tool] = tasks(`# Everything this file is about.

# The real doc.
query listTasks { tasks { id } }`);
    assert.equal(tool.description.split('\n')[0], 'The real doc.');
    assert.doesNotMatch(tool.description, /Everything this file is about/);
  });

  test("does not let the next operation steal a comment on someone else's line", () => {
    const [, second] = tasks(`query listTasks { tasks { id } } # a note about listTasks
query oneTask($id: ID!) { task(id: $id) { id } }`);
    assert.equal(second.description.split('\n')[0], 'The `oneTask` query.');
  });

  test('still builds a document parsed with noLocation, without prose', () => {
    // The token chain is a lexer detail, not part of graphql-js's documented
    // surface. Losing it must degrade to a working tool, never to a crash.
    const schema = buildSchema(TASK_SDL);

    const [tool] = buildOperationTools(
      schema,
      parse('# The real doc.\nquery listTasks { tasks { id } }', { noLocation: true }),
    );

    assert.equal(tool.description.split('\n')[0], 'The `listTasks` query.');
  });
});

describe('buildOperationTools refusals', () => {
  test('names the file and position in a syntax error', () => {
    assert.throws(
      () => tasks('query listTasks { tasks { id '),
      (error: Error) => {
        assert.match(error.message, /^graphql-mcp: could not parse/);
        assert.match(error.message, /\(ops\.graphql:1:\d+\)/);
        return true;
      },
    );
  });

  test('names the file, the position, and the fix in a validation error', () => {
    assert.throws(
      () => tasks('query listTasks { tasks { titel } }'),
      (error: Error) => {
        assert.match(error.message, /failed to validate against the schema/);
        assert.match(error.message, /Did you mean "title"/);
        assert.match(error.message, /\(ops\.graphql:1:\d+\)/);
        return true;
      },
    );
  });

  test('reports a duplicate operation name as a validation error, not a silent overwrite', () => {
    assert.throws(
      () => tasks('query a { tasks { id } } query a { tasks { title } }'),
      /There can be only one operation named "a"/,
    );
  });

  test('refuses an anonymous operation, because a tool is addressed by name', () => {
    assert.throws(
      () => tasks('{ tasks { id } }'),
      (error: Error) => {
        assert.match(error.message, /anonymous operation \(ops\.graphql:1:1\)/);
        return true;
      },
    );
  });

  test('refuses a subscription on this surface too', () => {
    assert.throws(
      () => tasks('subscription watch { taskAdded { id } }'),
      /the subscription `watch` \(ops\.graphql:1:1\) cannot become a tool/,
    );
  });

  test('refuses sources that define no operation at all', () => {
    // The bad-glob case: it would otherwise boot a server with no tools and no
    // hint about why.
    assert.throws(() => tasks('fragment Spare on Task { id }'), /none of them defined an operation/);
  });

  test('does not treat configuring no operations at all as an error', () => {
    assert.deepEqual(buildOperationTools(buildSchema(TASK_SDL), []), []);
  });
});

describe('buildOperationTools names', () => {
  test('refuses two operations that case to the same tool name', () => {
    const { schema } = makeTodoSchema();
    const document = 'query listTodos { todos { id } } query list_todos { todos { id } }';

    assert.throws(
      () => buildOperationTools(schema, document),
      /graphql-mcp: operations 'listTodos' and 'list_todos' both become the tool 'list_todos'/,
    );
  });
});
