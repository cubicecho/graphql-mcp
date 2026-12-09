import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { buildSchema, type GraphQLScalarType } from 'graphql';
import { makeTodoSchema, setMcpExtensions } from '../core/fixtures.test.ts';
import { createLocalExecutor } from '../runtime/executor.ts';
import { extendSchemaForMcp, stripRootTypes } from './extend.ts';
import { buildTools } from './tools.ts';

const USAGE_EXTENSION = {
  typeDefs: /* GraphQL */ `
    "Input for the MCP-only summary field."
    input SummaryInput {
      "Cap the number of todos summarized."
      limit: Int
    }

    extend type Query {
      "An MCP-only summary of the todo list."
      todoSummary(input: SummaryInput): String!
    }
  `,
  resolvers: {
    Query: {
      todoSummary: () => 'all todos look great',
    },
  },
};

describe('extendSchemaForMcp', () => {
  test('turns an extended field into a tool', () => {
    const { schema } = makeTodoSchema();
    const extended = extendSchemaForMcp(schema, USAGE_EXTENSION);

    const summary = buildTools(extended).find((t) => t.name === 'todo_summary');

    assert.ok(summary);
    assert.match(summary.description, /An MCP-only summary of the todo list\./);
  });

  test("executes an extended field's tool through the local executor", async () => {
    const { schema } = makeTodoSchema();
    const extended = extendSchemaForMcp(schema, USAGE_EXTENSION);
    const summary = buildTools(extended).find((t) => t.name === 'todo_summary');
    assert.ok(summary);
    const executor = createLocalExecutor(extended);

    const result = await executor({
      query: summary.query,
      variables: {},
      operationName: summary.operationName,
    });

    assert.equal(result.errors, undefined);
    assert.equal(result.data?.todoSummary, 'all todos look great');
  });

  test('still resolves original fields after the merge', async () => {
    const { schema, root } = makeTodoSchema();
    const extended = extendSchemaForMcp(schema, USAGE_EXTENSION);

    const executor = createLocalExecutor(extended, { rootValue: root });
    const result = await executor({
      query: 'query todos { todos { id } }',
      variables: {},
      operationName: 'todos',
    });
    assert.equal(result.errors, undefined);
    assert.equal((result.data?.todos as unknown[]).length, 2);
  });

  test('flows extension-added input types through the tool input schema', () => {
    const { schema } = makeTodoSchema();
    const extended = extendSchemaForMcp(schema, USAGE_EXTENSION);

    const summary = buildTools(extended).find((t) => t.name === 'todo_summary');

    assert.ok(summary?.inputSchema.input);
    assert.match(summary.description, /- `input`: `SummaryInput`/);
  });

  test('keeps field.extensions.mcp metadata on the base schema through the merge', () => {
    const { schema } = makeTodoSchema();
    setMcpExtensions(schema, 'Query', 'todo', { appendDescription: 'Agent note.' });
    const extended = extendSchemaForMcp(schema, USAGE_EXTENSION);

    const todo = buildTools(extended).find((t) => t.name === 'todo');
    assert.match(todo?.description ?? '', /Agent note\./);
  });
});

describe('stripRootTypes', () => {
  test('drops the root operation types', () => {
    const { schema } = makeTodoSchema();

    const stripped = stripRootTypes(schema);

    assert.equal(stripped.getQueryType(), undefined);
    assert.equal(stripped.getMutationType(), undefined);
    const names = Object.keys(stripped.getTypeMap());
    assert.ok(!names.includes('Query'));
    assert.ok(!names.includes('Mutation'));
  });

  for (const kept of ['Todo', 'User', 'CreateTodoInput', 'TodoStatus']) {
    test(`keeps the ${kept} type`, () => {
      const { schema } = makeTodoSchema();

      const stripped = stripRootTypes(schema);

      assert.ok(Object.keys(stripped.getTypeMap()).includes(kept), `expected ${kept} to survive`);
    });
  }

  test('preserves custom scalar behaviour', () => {
    const schema = buildSchema('scalar Stamp\ntype Query { at: Stamp }');
    const stamp = schema.getType('Stamp') as GraphQLScalarType;
    stamp.serialize = (value) => `stamped:${value}`;

    const kept = stripRootTypes(schema).getType('Stamp') as GraphQLScalarType;
    assert.equal(kept.serialize?.('x'), 'stamped:x');
  });
});

describe('extend.typesOnly', () => {
  const TOOL_SURFACE = {
    typesOnly: true,
    typeDefs: /* GraphQL */ `
      type Query {
        "Find todos an agent should look at."
        agentTodos(status: TodoStatus): [Todo!]!
      }
    `,
    resolvers: {
      Query: {
        agentTodos: () => [
          {
            id: 't1',
            completed: false,
            description: 'from the tool schema',
            createdBy: { id: 'user-1', todos: [] },
          },
        ],
      },
    },
  };

  test('turns only the tool-specific root fields into tools', () => {
    const { schema } = makeTodoSchema();

    const merged = extendSchemaForMcp(schema, TOOL_SURFACE);

    assert.deepEqual(
      buildTools(merged).map((t) => t.name),
      ['agent_todos'],
    );
  });

  test('leaves base types reusable from the tool-specific SDL', () => {
    const { schema } = makeTodoSchema();
    const merged = extendSchemaForMcp(schema, TOOL_SURFACE);

    const tool = buildTools(merged)[0];

    assert.ok(tool);
    // `Todo`'s fields and the `TodoStatus` enum came from the base schema.
    assert.match(tool.query, /description/);
    assert.ok(tool.inputSchema.status);
    assert.equal(tool.inputSchema.status?.parse('DONE'), 'DONE');
  });

  test('executes the tool-specific field through the local executor', async () => {
    const { schema } = makeTodoSchema();
    const merged = extendSchemaForMcp(schema, TOOL_SURFACE);
    const tool = buildTools(merged)[0];
    assert.ok(tool);

    const result = await createLocalExecutor(merged)({
      query: tool.query,
      variables: {},
      operationName: tool.operationName,
    });
    assert.equal(result.errors, undefined);
    const todos = result.data?.agentTodos as Array<{ description: string }>;
    assert.equal(todos[0]?.description, 'from the tool schema');
  });

  test('still keeps the base root fields without typesOnly', () => {
    const { schema } = makeTodoSchema();
    const merged = extendSchemaForMcp(schema, {
      ...TOOL_SURFACE,
      typesOnly: false,
      typeDefs: 'extend type Query { agentTodos(status: TodoStatus): [Todo!]! }',
    });

    const names = buildTools(merged).map((t) => t.name);

    assert.ok(names.includes('agent_todos'));
    assert.ok(names.includes('todos'));
  });

  test('throws when the extension declares no Query type', () => {
    const { schema } = makeTodoSchema();
    assert.throws(
      () =>
        extendSchemaForMcp(schema, {
          typesOnly: true,
          typeDefs: 'input Unused { a: String }',
        }),
      /must declare its own `type Query/,
    );
  });
});
