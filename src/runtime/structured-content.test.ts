/**
 * The `structuredContent` option end to end, through a real MCP client on both protocol eras: the result envelope is
 * listed as each tool's output schema, and every result that is not an error carries it as `structuredContent` that
 * the SDK accepts, a partial or clamped one included.
 */

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { createMcpHttpHandler, McpServer } from '@cubicecho/mcp-host';
import { BOTH_ERAS } from '@cubicecho/mcp-host/testing';
import type { Client } from '@modelcontextprotocol/client';
import { buildSchema, Source } from 'graphql';
import { z } from 'zod';
import { buildTools } from '../catalog/tools.ts';
import { isErrorOf, makeTodoSchema, named, payloadOf, TODO_FRAGMENTS, TODO_OPERATIONS } from '../core/fixtures.test.ts';
import type { GraphqlExecutor } from '../core/types.ts';
import { toCallToolResult, toStructuredResult } from '../output/result.ts';
import { createLocalExecutor } from './executor.ts';
import { type CreateMcpServerOptions, createMcpServer, registerGraphqlTools } from './server.ts';

/** A todo as the generated `todos` tool selects it, with one non-null field nulled as a server that does not propagate a failure would send it. */
const NULLED_TODO = {
  id: null,
  completed: false,
  description: 'Write the tests',
  createdBy: { id: 'u1', todos: [], __typename: 'User' },
  __typename: 'Todo',
};

/** Answers every call with a partial result: `todos` back, one non-null field of it null, and the error that nulled it. */
const partialExecutor: GraphqlExecutor = async () => ({
  data: { todos: [NULLED_TODO] },
  errors: [{ message: 'id failed', path: ['todos', 0, 'id'] }],
});

/** Answers every call as an executor whose endpoint is down. */
const failingExecutor: GraphqlExecutor = async () => {
  throw new Error('connection refused');
};

/** Enough todos that a small budget has to drop some. */
const MANY_TODOS = Array.from({ length: 40 }, (_, index) => ({
  id: `todo-${index}`,
  completed: false,
  description: `Todo number ${index}`,
  userId: 'u1',
}));

/** A custom tool that answers with the envelope and declares what its `data` holds. */
const COUNT_TOOL = {
  name: 'count_todos',
  description: 'How many todos there are.',
  outputSchema: z.object({ count: z.number() }),
  handler: () => toStructuredResult({ data: { count: 3 } }),
};

/** A custom tool that declares no output schema. */
const PLAIN_TOOL = {
  name: 'plain',
  description: 'Answers in plain text.',
  handler: () => ({ content: [{ type: 'text' as const, text: 'hello' }] }),
};

/** Operations whose derived schema is keyed by an alias: one root field, and two. */
const ALIASED_OPERATIONS = new Source(
  `query openTodos {
  open: todos(status: OPEN) { id }
}

query splitTodos {
  open: todos(status: OPEN) { id }
  done: todos(status: DONE) { id description }
}
`,
  'aliased.graphql',
);

for (const [era, connectEra] of BOTH_ERAS) {
  describe(`${era}: the structuredContent option`, () => {
    /**
     * Connects a client to the todos fixture.
     *
     * @param options - Server options on top of the fixture's schema and local executor.
     * @param [seed] - The todos in the store, the fixture's own when left out.
     * @returns The connected client.
     */
    function connectTodos(options: Partial<CreateMcpServerOptions> = {}, seed?: typeof MANY_TODOS): Promise<Client> {
      const { schema, root } = makeTodoSchema(seed);
      const server = createMcpServer({
        schema,
        executor: createLocalExecutor(schema, { rootValue: root }),
        operations: [TODO_OPERATIONS, TODO_FRAGMENTS, ALIASED_OPERATIONS],
        tools: [COUNT_TOOL, PLAIN_TOOL],
        metaTools: true,
        ...options,
      });
      return connectEra(createMcpHttpHandler(() => server));
    }

    describe('when on', () => {
      const LISTED_ROWS = [
        { kind: 'a generated tool', name: 'todos' },
        { kind: 'an operation tool', name: 'list_todos' },
        { kind: 'a custom tool that declares an output schema', name: 'count_todos' },
      ];

      for (const row of LISTED_ROWS) {
        test(`lists the result envelope as the output schema of ${row.kind}`, async (t) => {
          const client = await connectTodos({ structuredContent: true });
          t.after(() => client.close());

          const { tools } = await client.listTools();

          const properties = named(tools, row.name).outputSchema?.properties ?? {};
          assert.deepEqual(Object.keys(properties), ['data', 'errors', 'note', 'truncated']);
        });
      }

      test("lists a generated tool's output schema under its root field in data", async (t) => {
        const client = await connectTodos({ structuredContent: true });
        t.after(() => client.close());

        const { tools } = await client.listTools();

        const listed = JSON.stringify(named(tools, 'todos').outputSchema);
        assert.match(listed, /"required":\["todos"\]/);
      });

      const KEYED_ROWS = [
        { kind: 'its one aliased root field', name: 'open_todos', required: '["open"]' },
        { kind: 'each of its root fields', name: 'split_todos', required: '["open","done"]' },
      ];

      for (const row of KEYED_ROWS) {
        test(`lists an operation tool's output schema under ${row.kind} in data`, async (t) => {
          const client = await connectTodos({ structuredContent: true });
          t.after(() => client.close());

          const { tools } = await client.listTools();

          const listed = JSON.stringify(named(tools, row.name).outputSchema);
          assert.ok(listed.includes(`"required":${row.required}`), listed);
        });
      }

      const UNLISTED_ROWS = [
        { kind: 'a custom tool that declares none', name: 'plain' },
        { kind: 'a meta tool', name: 'graphql_search' },
        { kind: 'the execute meta tool', name: 'graphql_execute' },
      ];

      for (const row of UNLISTED_ROWS) {
        test(`lists no output schema for ${row.kind}`, async (t) => {
          const client = await connectTodos({ structuredContent: true });
          t.after(() => client.close());

          const { tools } = await client.listTools();

          assert.equal(named(tools, row.name).outputSchema, undefined);
        });
      }

      const CALL_ROWS = [
        { kind: 'a generated tool', name: 'todos', arguments: {} },
        { kind: 'an operation tool', name: 'list_todos', arguments: {} },
        { kind: 'an operation tool whose one root field is aliased', name: 'open_todos', arguments: {} },
        { kind: 'an operation tool with two root fields', name: 'split_todos', arguments: {} },
        { kind: 'a custom tool', name: 'count_todos', arguments: {} },
      ];

      for (const row of CALL_ROWS) {
        test(`answers ${row.kind} with structuredContent equal to the text body`, async (t) => {
          const client = await connectTodos({ structuredContent: true });
          t.after(() => client.close());

          const result = await client.callTool({ name: row.name, arguments: row.arguments });

          assert.equal(isErrorOf(result), false);
          assert.deepEqual(result.structuredContent, payloadOf(result));
        });
      }

      test('passes a partial result with a non-null field nulled through the output schema', async (t) => {
        const client = await connectTodos({ structuredContent: true, executor: partialExecutor });
        t.after(() => client.close());

        const result = await client.callTool({ name: 'todos', arguments: {} });

        assert.equal(isErrorOf(result), false);
        assert.deepEqual(result.structuredContent, payloadOf(result));
      });

      const CLAMP_ROWS = [
        { kind: 'with items dropped', maxChars: 1_500, key: 'droppedItems' },
        { kind: 'with data left out', maxChars: 50, key: 'dataOmitted' },
      ];

      for (const row of CLAMP_ROWS) {
        test(`passes a clamped result ${row.kind} through the output schema`, async (t) => {
          const client = await connectTodos({ structuredContent: true, maxChars: row.maxChars }, MANY_TODOS);
          t.after(() => client.close());

          const result = await client.callTool({ name: 'todos', arguments: {} });

          assert.ok(row.key in payloadOf(result).truncated);
          assert.deepEqual(result.structuredContent, payloadOf(result));
        });
      }

      test('attaches no structuredContent to an error result', async (t) => {
        const client = await connectTodos({ structuredContent: true, executor: failingExecutor });
        t.after(() => client.close());

        const result = await client.callTool({ name: 'todos', arguments: {} });

        assert.equal(isErrorOf(result), true);
        assert.equal(result.structuredContent, undefined);
      });

      test('attaches no structuredContent to a rejected argument', async (t) => {
        const client = await connectTodos({ structuredContent: true });
        t.after(() => client.close());

        const result = await client.callTool({ name: 'todo', arguments: { id: 7 } });

        assert.equal(isErrorOf(result), true);
        assert.equal(result.structuredContent, undefined);
      });

      test('reports a custom tool that declares a schema but answers without structuredContent', async (t) => {
        const client = await connectTodos({
          structuredContent: true,
          tools: [{ ...COUNT_TOOL, handler: () => toCallToolResult({ data: { count: 3 } }) }],
        });
        t.after(() => client.close());

        const result = await client.callTool({ name: 'count_todos', arguments: {} });

        assert.equal(isErrorOf(result), true);
      });

      test('registers the envelope through registerGraphqlTools', async (t) => {
        const { schema, root } = makeTodoSchema();
        const server = new McpServer({ name: 'bare', version: '1.0.0' });
        registerGraphqlTools(server, {
          descriptors: buildTools(schema),
          executor: createLocalExecutor(schema, { rootValue: root }),
          structuredContent: true,
        });
        const client = await connectEra(createMcpHttpHandler(() => server));
        t.after(() => client.close());

        const result = await client.callTool({ name: 'todos', arguments: {} });

        assert.deepEqual(result.structuredContent, payloadOf(result));
      });
    });

    describe('with a scalars mapping that transforms', () => {
      const eventSchema = buildSchema(/* GraphQL */ `
        scalar DateTime
        type Event {
          at: DateTime!
        }
        type Query {
          events: [Event!]!
        }
      `);

      /**
       * Connects a client to a server whose `DateTime` mapping parses into a `Date`.
       *
       * @returns The connected client.
       */
      function connectEvents(): Promise<Client> {
        const server = createMcpServer({
          schema: eventSchema,
          executor: createLocalExecutor(eventSchema, { rootValue: { events: () => [{ at: '2026-01-01T00:00:00Z' }] } }),
          scalars: { DateTime: z.string().transform((text) => new Date(text)) },
          structuredContent: true,
        });
        return connectEra(createMcpHttpHandler(() => server));
      }

      test('still lists the tools', async (t) => {
        const client = await connectEvents();
        t.after(() => client.close());

        const { tools } = await client.listTools();

        assert.ok(named(tools, 'events').outputSchema);
      });

      test('answers with the wire value in structuredContent', async (t) => {
        const client = await connectEvents();
        t.after(() => client.close());

        const result = await client.callTool({ name: 'events', arguments: {} });

        assert.equal(isErrorOf(result), false);
        assert.deepEqual(result.structuredContent, payloadOf(result));
      });
    });

    describe('when off', () => {
      test('lists no output schema', async (t) => {
        const client = await connectTodos();
        t.after(() => client.close());

        const { tools } = await client.listTools();

        assert.deepEqual(
          tools.filter((tool) => tool.outputSchema !== undefined).map((tool) => tool.name),
          [],
        );
      });

      test('attaches no structuredContent', async (t) => {
        const client = await connectTodos();
        t.after(() => client.close());

        const result = await client.callTool({ name: 'todos', arguments: {} });

        assert.equal(result.structuredContent, undefined);
      });
    });
  });
}
