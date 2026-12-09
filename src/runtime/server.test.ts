/**
 * End-to-end: drive a generated server through a real MCP Client, in process over `@cubicecho/mcp-host`'s HTTP door,
 * on both protocol eras — list the tools, call them, and exercise custom-tool overrides — so the SDK registration path
 * is covered, not just the descriptors.
 */

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { createMcpHttpHandler, type McpExtension, type McpServer } from '@cubicecho/mcp-host';
import { BOTH_ERAS } from '@cubicecho/mcp-host/testing';
import type { Client } from '@modelcontextprotocol/client';
import { buildSchema } from 'graphql';
import { z } from 'zod';
import { RESULT_DEFAULTS } from '../core/defaults.ts';
import {
  bodyOf,
  isErrorOf,
  makeTodoSchema,
  named,
  payloadOf,
  setMcpExtensions,
  TODO_FRAGMENTS,
  TODO_OPERATIONS,
  TODO_TOOL_NAMES,
} from '../core/fixtures.test.ts';
import { NullBranches, runExecutor, toCallToolResult } from '../index.ts';
import { createLocalExecutor } from './executor.ts';
import { ErrorCode } from './handlers.ts';
import {
  type CreateMcpServerOptions,
  createMcpServer,
  createMcpServerFactory,
  createServerFactory,
  registerGraphqlTools,
  type ToolSelection,
} from './server.ts';

for (const [era, connectEra] of BOTH_ERAS) {
  describe(era, () => {
    /**
     * Connects a client to one server, which answers every request of the connection.
     *
     * @param server - The server, not yet connected.
     * @returns The connected client.
     */
    function connect(server: McpServer): Promise<Client> {
      return connectEra(createMcpHttpHandler(() => server));
    }

    describe('createMcpServer', () => {
      /**
       * Connects a client to the todos fixture on the local executor.
       *
       * @param options - Server options on top of the fixture's schema and executor.
       * @returns The connected client and the fixture's store.
       */
      async function connectTodos(options: Partial<CreateMcpServerOptions> = {}) {
        const { schema, root, store } = makeTodoSchema();
        const client = await connect(
          createMcpServer({ schema, executor: createLocalExecutor(schema, { rootValue: root }), ...options }),
        );
        return { client, store };
      }

      test('lists every root field as a tool', async (t) => {
        const { client } = await connectTodos();
        t.after(() => client.close());

        const { tools } = await client.listTools();

        assert.deepEqual(tools.map((tool) => tool.name).sort(), TODO_TOOL_NAMES);
      });

      test("advertises a tool's arguments as JSON Schema", async (t) => {
        const { client } = await connectTodos();
        t.after(() => client.close());

        const { tools } = await client.listTools();

        const createTodo = named(tools, 'create_todo');
        // The input schema reached the client as JSON Schema derived from the args.
        assert.equal(createTodo.inputSchema.type, 'object');
        assert.ok((createTodo.inputSchema.properties as Record<string, unknown>).input);
      });

      /**
       * Connects a client to the todos fixture whose executor records the variables of every call it runs.
       *
       * @returns The connected client, the recorded variables and the fixture's store.
       */
      async function connectRecorded() {
        const { schema, root, store } = makeTodoSchema();
        const seen: Array<Record<string, unknown> | undefined> = [];
        const local = createLocalExecutor(schema, { rootValue: root });
        const server = createMcpServer({
          schema,
          executor: (request) => {
            seen.push(request.variables);
            return local(request);
          },
        });
        const client = await connect(server);
        return { client, seen, store };
      }

      // The tool listing advertises `additionalProperties: false`; a call has to be
      // held to that. An agent that misspells an argument needs an error it can
      // correct, not a success payload with its typo quietly dropped.
      const UNKNOWN_KEY_ROWS = [
        {
          where: 'inside an input object',
          name: 'create_todo',
          arguments: { input: { userId: 'u1', description: 'real', descriptoin: 'typo' } },
          key: /descriptoin/,
        },
        { where: 'at the top level', name: 'todo', arguments: { id: 'todo-1', nope: 'typo' }, key: /nope/ },
      ];

      for (const row of UNKNOWN_KEY_ROWS) {
        test(`refuses an unknown key ${row.where}, naming it`, async (t) => {
          const { client } = await connectRecorded();
          t.after(() => client.close());

          const result = await client.callTool({ name: row.name, arguments: row.arguments });

          assert.equal(isErrorOf(result), true);
          assert.match(bodyOf(result), row.key);
          // ...and says so in the envelope every other outcome uses.
          assert.equal((payloadOf(result).errors as Array<unknown>).length, 1);
        });

        test(`does not run a call with an unknown key ${row.where}`, async (t) => {
          const { client, seen, store } = await connectRecorded();
          t.after(() => client.close());

          await client.callTool({ name: row.name, arguments: row.arguments });

          // The call did not reach GraphQL, and wrote nothing.
          assert.deepEqual(seen, []);
          assert.equal(store.length, 2);
        });
      }

      test('runs the call once the stray key is left out', async (t) => {
        const { client } = await connectRecorded();
        t.after(() => client.close());

        const ok = await client.callTool({ name: 'todo', arguments: { id: 'todo-1' } });

        assert.equal(isErrorOf(ok), false);
      });

      test('passes the MCP request signal to the executor', async () => {
        const { schema, root } = makeTodoSchema();
        const local = createLocalExecutor(schema, { rootValue: root });
        const signals: Array<AbortSignal | undefined> = [];
        const server = createMcpServer({
          schema,
          executor: (request) => {
            signals.push(request.signal);
            return local(request);
          },
        });
        const client = await connect(server);

        await client.callTool({ name: 'todo', arguments: { id: 'todo-1' } });
        await client.close();

        assert.ok(signals[0] instanceof AbortSignal);
      });

      test('runs the operation and returns data when a query tool is called', async () => {
        const { schema, root } = makeTodoSchema();
        const server = createMcpServer({
          schema,
          executor: createLocalExecutor(schema, { rootValue: root }),
        });
        const client = await connect(server);

        const result = await client.callTool({ name: 'todo', arguments: { id: 'todo-1' } });
        const { data } = payloadOf(result);
        assert.equal(isErrorOf(result), false);
        assert.deepEqual((data as { todo: { description: string } }).todo.description, 'write the wrapper');
        await client.close();
      });

      test('mutates through the schema when a mutation tool is called', async () => {
        const { schema, root, store } = makeTodoSchema();
        const server = createMcpServer({
          schema,
          executor: createLocalExecutor(schema, { rootValue: root }),
        });
        const client = await connect(server);

        const result = await client.callTool({
          name: 'create_todo',
          arguments: { input: { userId: 'user-2', description: 'new task' } },
        });
        const { data } = payloadOf(result);
        assert.equal((data as { createTodo: { description: string } }).createTodo.description, 'new task');
        // The fixture seeds two todos.
        assert.equal(store.length, 3);
        await client.close();
      });

      test('returns a missing record as data: null, not an error', async () => {
        const { schema, root } = makeTodoSchema();
        const server = createMcpServer({
          schema,
          executor: createLocalExecutor(schema, { rootValue: root }),
        });
        const client = await connect(server);

        const result = await client.callTool({ name: 'todo', arguments: { id: 'nope' } });
        const { data } = payloadOf(result);

        assert.equal(isErrorOf(result), false);
        assert.equal((data as { todo: unknown }).todo, null);
        await client.close();
      });

      test('reports a failed root field as an error', async () => {
        const schema = buildSchema('type Query { boom: String }');
        const server = createMcpServer({
          schema,
          executor: createLocalExecutor(schema, {
            rootValue: {
              boom: () => {
                throw new Error('resolver exploded');
              },
            },
          }),
        });
        const client = await connect(server);

        const result = await client.callTool({ name: 'boom', arguments: {} });
        const { errors } = payloadOf(result);

        assert.equal(isErrorOf(result), true);
        assert.equal((errors as Array<{ message: string }>)[0].message, 'resolver exploded');
        await client.close();
      });

      test('keeps a partial result usable instead of flagging it an error', async () => {
        // One row resolves, the next throws — GraphQL returns data *and* errors.
        const schema = buildSchema('type Item { id: String! boom: String } type Query { items: [Item!]! }');
        const server = createMcpServer({
          schema,
          executor: createLocalExecutor(schema, {
            rootValue: {
              items: () => [
                { id: 'a', boom: () => 'fine' },
                {
                  id: 'b',
                  boom: () => {
                    throw new Error('resolver exploded');
                  },
                },
              ],
            },
          }),
        });
        const client = await connect(server);

        const result = await client.callTool({ name: 'items', arguments: {} });
        const { data, errors } = payloadOf(result);

        // The good row survived, so the agent must not be told the call failed.
        assert.equal(isErrorOf(result), false);
        const items = (data as { items: Array<{ id: string; boom: string | null }> }).items;
        assert.equal(items.length, 2);
        assert.equal(items[0].boom, 'fine');
        assert.equal(items[1].boom, null);
        assert.equal((errors as unknown[]).length, 1);
        await client.close();
      });

      test('drops locations from error payloads but keeps path and extensions', async () => {
        const schema = buildSchema('type Query { boom: String }');
        const server = createMcpServer({
          schema,
          executor: async () => ({
            data: null,
            errors: [
              {
                message: 'Unauthorized',
                locations: [{ line: 2, column: 14 }],
                path: ['boom'],
                extensions: { code: 'UNAUTHENTICATED' },
              },
            ],
          }),
        });
        const client = await connect(server);

        const result = await client.callTool({ name: 'boom', arguments: {} });
        const error = (payloadOf(result).errors as Array<Record<string, unknown>>)[0];

        // Line/column point into a query the agent never wrote.
        assert.equal('locations' in error, false);
        assert.deepEqual(error.path, ['boom']);
        assert.deepEqual(error.extensions, { code: 'UNAUTHENTICATED' });
        await client.close();
      });

      test('clamps a generated tool result at maxChars', async () => {
        const { schema, root } = makeTodoSchema();
        const server = createMcpServer({
          schema,
          executor: createLocalExecutor(schema, { rootValue: root }),
          maxChars: 120,
        });
        const client = await connect(server);

        const result = await client.callTool({ name: 'todos', arguments: {} });
        const body = bodyOf(result);
        // The clamp works down to the budget by dropping whole rows, and the floor is
        // the record explaining what went missing, so the body always parses.
        const payload = JSON.parse(body) as { truncated?: { totalItems: number } };

        assert.ok(payload.truncated, 'expected the body to report that it was cut');
        assert.ok(body.length < 200, `expected a clamped body, got ${body.length} chars`);
        await client.close();
      });

      test('states in a tool description the selection the agent will get back', async () => {
        const { schema, root } = makeTodoSchema();
        const server = createMcpServer({
          schema,
          executor: createLocalExecutor(schema, { rootValue: root }),
        });
        const client = await connect(server);

        const { tools } = await client.listTools();
        const todos = named(tools, 'todos');

        assert.ok(todos?.description);
        // The return type alone wouldn't tell the agent which fields arrive, nor
        // that `createdBy` is truncated to `id` by the depth limit.
        assert.match(todos.description, /Returns this fixed selection/);
        assert.match(todos.description, /createdBy \{ id __typename \}/);
        await client.close();
      });

      test('still returns a parseable JSON body when the executor throws', async () => {
        // A network failure reaches the SDK as a bare string unless we catch it,
        // breaking `JSON.parse` on exactly the error a client needs to read.
        const { schema } = makeTodoSchema();
        const server = createMcpServer({
          schema,
          executor: async () => {
            throw new Error('ECONNREFUSED 127.0.0.1:4000');
          },
        });
        const client = await connect(server);

        const result = await client.callTool({ name: 'todos', arguments: {} });
        const body = bodyOf(result);
        const payload = JSON.parse(body) as { errors: Array<{ message: string }> };

        assert.equal(isErrorOf(result), true);
        assert.equal(payload.errors[0].message, 'ECONNREFUSED 127.0.0.1:4000');
        await client.close();
      });

      describe('a context factory that fails is answered with the envelope', () => {
        const failures = {
          throws: () => {
            throw new Error('no token');
          },
          rejects: async () => {
            throw new Error('no token');
          },
        };
        for (const [how, context] of Object.entries(failures)) {
          for (const [tool, args] of [
            ['todos', {}],
            ['graphql_execute', { query: '{ todos { id } }' }],
          ] as const) {
            test(`answers ${tool} with the envelope when the factory ${how}`, async () => {
              const { schema } = makeTodoSchema();
              let ran = false;
              const server = createMcpServer({
                schema,
                metaTools: true,
                contextFactory: context,
                executor: async () => {
                  ran = true;
                  return { data: { todos: [] } };
                },
              });
              const client = await connect(server);

              const result = await client.callTool({ name: tool, arguments: args });

              assert.equal(isErrorOf(result), true);
              assert.deepEqual(payloadOf(result), { errors: [{ message: 'no token' }] });
              assert.equal(ran, false);
              await client.close();
            });
          }
        }
      });

      test('lets a custom tool reuse the exported result helpers', async () => {
        // Without these on the public API a custom tool has to hand-roll `isError` for a partial result.
        const { schema, root } = makeTodoSchema();
        const executor = createLocalExecutor(schema, { rootValue: root });
        const server = createMcpServer({
          schema,
          executor,
          tools: [
            {
              name: 'firstTodo',
              description: 'The first todo, via the exported helpers.',
              handler: async () => {
                const result = await runExecutor(executor, { query: '{ todos { id } }' });
                return toCallToolResult(result, { maxChars: RESULT_DEFAULTS.maxChars });
              },
            },
          ],
        });
        const client = await connect(server);

        const result = await client.callTool({ name: 'firstTodo', arguments: {} });
        const { data } = payloadOf(result);

        assert.equal(isErrorOf(result), false);
        assert.ok((data as { todos: unknown[] }).todos.length > 0);
        await client.close();
      });

      /** The todos fixture with its generated `todo` tool overridden by a custom one. */
      const OVERRIDES_TODO: Partial<CreateMcpServerOptions> = {
        tools: [
          {
            name: 'todo',
            description: 'Overridden todo tool',
            handler: async () => ({ content: [{ type: 'text', text: 'custom!' }] }),
          },
        ],
      };

      test('lists a custom tool in place of the generated one of the same name', async (t) => {
        const { client } = await connectTodos(OVERRIDES_TODO);
        t.after(() => client.close());

        const { tools } = await client.listTools();

        assert.equal(named(tools, 'todo').description, 'Overridden todo tool');
        // still only four tools — the custom one replaced, not added
        assert.equal(tools.length, TODO_TOOL_NAMES.length);
      });

      test('runs a custom tool in place of the generated one of the same name', async (t) => {
        const { client } = await connectTodos(OVERRIDES_TODO);
        t.after(() => client.close());

        const result = await client.callTool({ name: 'todo', arguments: {} });

        assert.equal(bodyOf(result), 'custom!');
      });

      /**
       * Connects a client to the todos fixture with two recording custom tools: `none` has no inputSchema and
       * `empty` has an empty one.
       *
       * @returns The connected client and, by tool name, the arguments and `extra` each was called with.
       */
      async function connectRecorders() {
        const calls: Record<string, { args: unknown; extra: unknown }> = {};
        const recorder =
          (name: string) =>
          (args: Record<string, unknown>, extra: unknown): { content: { type: 'text'; text: string }[] } => {
            calls[name] = { args, extra };
            return { content: [{ type: 'text', text: 'ok' }] };
          };
        const { client } = await connectTodos({
          tools: [
            { name: 'none', description: 'no inputSchema', handler: recorder('none') },
            { name: 'empty', description: 'an empty inputSchema', inputSchema: {}, handler: recorder('empty') },
          ],
        });
        return { client, calls };
      }

      // A tool without an input schema still gets its arguments, not the request context.
      const INPUT_SCHEMA_ROWS = [
        { name: 'none', inputSchema: 'no inputSchema' },
        { name: 'empty', inputSchema: 'an empty inputSchema' },
      ];

      for (const row of INPUT_SCHEMA_ROWS) {
        test(`calls a custom tool with ${row.inputSchema} as ({}, extra)`, async (t) => {
          const { client, calls } = await connectRecorders();
          t.after(() => client.close());

          const result = await client.callTool({ name: row.name });

          assert.equal(bodyOf(result), 'ok');
          assert.deepEqual(calls[row.name].args, {});
          const extra = calls[row.name].extra as { mcpReq?: { signal?: unknown } };
          assert.ok(extra.mcpReq?.signal instanceof AbortSignal, `${row.name}: extra carries the request's signal`);
        });
      }

      test('still executes the operation of a renamed tool', async () => {
        const { schema, root } = makeTodoSchema();
        const server = createMcpServer({
          schema,
          executor: createLocalExecutor(schema, { rootValue: root }),
          toolName: (field, kind) => `${kind}_${field.name}`,
        });
        const client = await connect(server);

        const result = await client.callTool({ name: 'query_todo', arguments: { id: 'todo-1' } });
        const { data } = payloadOf(result);
        assert.equal(isErrorOf(result), false);
        assert.equal((data as { todo: { description: string } }).todo.description, 'write the wrapper');
        await client.close();
      });

      /**
       * Connects a client to the todos fixture extended with an MCP-only `usageGuide` field, on the default executor.
       *
       * @returns The connected client.
       */
      function connectExtended(): Promise<Client> {
        const { schema } = makeTodoSchema();
        const server = createMcpServer({
          schema,
          extend: {
            typeDefs: /* GraphQL */ `
          extend type Query {
            "How an agent should use this API."
            usageGuide: String!
          }
        `,
            resolvers: {
              Query: { usageGuide: () => 'call todos first' },
            },
          },
        });
        return connect(server);
      }

      test('lists a field extend adds as a tool', async (t) => {
        const client = await connectExtended();
        t.after(() => client.close());

        const { tools } = await client.listTools();

        assert.ok(tools.some((tool) => tool.name === 'usage_guide'));
      });

      test('serves a field extend adds from the default local executor', async (t) => {
        const client = await connectExtended();
        t.after(() => client.close());

        const result = await client.callTool({ name: 'usage_guide', arguments: {} });

        const { data } = payloadOf(result);
        assert.equal(isErrorOf(result), false);
        assert.equal((data as { usageGuide: string }).usageGuide, 'call todos first');
      });

      test('adds the four schema-exploration tools alongside generated ones with metaTools: true', async () => {
        const { schema, root } = makeTodoSchema();
        const server = createMcpServer({
          schema,
          executor: createLocalExecutor(schema, { rootValue: root }),
          metaTools: true,
        });
        const client = await connect(server);

        const { tools } = await client.listTools();
        const names = tools.map((t) => t.name).sort();
        assert.deepEqual(names, [
          'create_todo',
          'graphql_execute',
          'graphql_introspect',
          'graphql_search',
          'graphql_validate',
          'set_completed',
          'todo',
          'todos',
        ]);
        await client.close();
      });

      test('runs a document end to end through the execute meta tool', async () => {
        const { schema, root } = makeTodoSchema();
        const server = createMcpServer({
          schema,
          executor: createLocalExecutor(schema, { rootValue: root }),
          metaTools: true,
        });
        const client = await connect(server);

        const result = await client.callTool({
          name: 'graphql_execute',
          arguments: { query: 'query All { todos { id description } }' },
        });
        const { data } = payloadOf(result);
        assert.equal(isErrorOf(result), false);
        assert.equal((data as { todos: unknown[] }).todos.length, 2);
        await client.close();
      });

      const EXCLUDES_MUTATIONS: Partial<CreateMcpServerOptions> = { exclude: ['Mutation.*'], metaTools: true };

      test('leaves mutations the server excludes out of the listing', async (t) => {
        const { client } = await connectTodos(EXCLUDES_MUTATIONS);
        t.after(() => client.close());

        const { tools } = await client.listTools();

        assert.ok(!tools.some((tool) => tool.name === 'create_todo'));
      });

      test('refuses a mutation the server excludes through the execute meta tool', async (t) => {
        const { client } = await connectTodos(EXCLUDES_MUTATIONS);
        t.after(() => client.close());

        // The generated tool is gone, and the raw-document path can't reach it either.
        const result = await client.callTool({
          name: 'graphql_execute',
          arguments: {
            query: 'mutation { createTodo(input: { userId: "u", description: "d" }) { id } }',
          },
        });

        assert.equal(isErrorOf(result), true);
        assert.match(bodyOf(result), /Not permitted: `createTodo`/);
      });

      const DROPS_TODO: Partial<CreateMcpServerOptions> = {
        filter: (field) => field.name !== 'todo',
        metaTools: true,
      };

      test('refuses a field the server filter drops through the execute meta tool', async (t) => {
        const { client } = await connectTodos(DROPS_TODO);
        t.after(() => client.close());

        const denied = await client.callTool({
          name: 'graphql_execute',
          arguments: { query: '{ todo(id: "todo-1") { id } }' },
        });

        assert.equal(isErrorOf(denied), true);
        assert.match(bodyOf(denied), /Not permitted: `todo`/);
      });

      test('runs a field the server filter keeps through the execute meta tool', async (t) => {
        const { client } = await connectTodos(DROPS_TODO);
        t.after(() => client.close());

        const ok = await client.callTool({ name: 'graphql_execute', arguments: { query: '{ todos { id } }' } });

        assert.equal(isErrorOf(ok), false);
      });

      test('leaves a field the server filter drops out of the introspect overview', async (t) => {
        const { client } = await connectTodos(DROPS_TODO);
        t.after(() => client.close());

        const overview = await client.callTool({ name: 'graphql_introspect', arguments: {} });

        assert.doesNotMatch(bodyOf(overview), /^ {2}todo\(/m);
      });

      /**
       * Connects a client to the todos fixture, with meta tools, where `createTodo` is marked `extensions.mcp.hidden`.
       *
       * @returns The connected client.
       */
      function connectHidden(): Promise<Client> {
        const { schema, root } = makeTodoSchema();
        setMcpExtensions(schema, 'Mutation', 'createTodo', { hidden: true });
        const server = createMcpServer({
          schema,
          executor: createLocalExecutor(schema, { rootValue: root }),
          metaTools: true,
        });
        return connect(server);
      }

      test('refuses a field marked extensions.mcp.hidden through the execute meta tool', async (t) => {
        const client = await connectHidden();
        t.after(() => client.close());

        const denied = await client.callTool({
          name: 'graphql_execute',
          arguments: { query: 'mutation { createTodo(input: { userId: "u", description: "d" }) { id } }' },
        });

        assert.equal(isErrorOf(denied), true);
        assert.match(bodyOf(denied), /Not permitted: `createTodo`/);
      });

      test('leaves a field marked extensions.mcp.hidden out of search results', async (t) => {
        const client = await connectHidden();
        t.after(() => client.close());

        const search = await client.callTool({
          name: 'graphql_search',
          arguments: { query: 'createTodo' },
        });

        assert.doesNotMatch(bodyOf(search), /Mutation\.createTodo/);
      });

      const META_FILTER_OVERRIDES: Partial<CreateMcpServerOptions> = {
        filter: (field) => field.name !== 'todo',
        metaTools: { filter: (field) => field.name !== 'todos' },
      };

      test('runs a field the server filter drops when metaTools.filter keeps it', async (t) => {
        const { client } = await connectTodos(META_FILTER_OVERRIDES);
        t.after(() => client.close());

        const ok = await client.callTool({
          name: 'graphql_execute',
          arguments: { query: '{ todo(id: "todo-1") { id } }' },
        });

        assert.equal(isErrorOf(ok), false);
      });

      test('refuses a field metaTools.filter drops when the server filter keeps it', async (t) => {
        const { client } = await connectTodos(META_FILTER_OVERRIDES);
        t.after(() => client.close());

        const denied = await client.callTool({
          name: 'graphql_execute',
          arguments: { query: '{ todos { id } }' },
        });

        assert.match(bodyOf(denied), /Not permitted: `todos`/);
      });

      /**
       * Connects a client to a server with a deprecated `old` field, `includeDeprecated: false` and meta tools.
       *
       * @returns The connected client.
       */
      function connectWithoutDeprecated(): Promise<Client> {
        const schema = buildSchema(`
          type Query {
            ok: String
            old: String @deprecated(reason: "use ok")
          }
        `);
        const server = createMcpServer({
          schema,
          executor: createLocalExecutor(schema, { rootValue: { ok: 'yes', old: 'still' } }),
          includeDeprecated: false,
          metaTools: true,
        });
        return connect(server);
      }

      test('leaves a deprecated field out of the listing with includeDeprecated: false', async (t) => {
        const client = await connectWithoutDeprecated();
        t.after(() => client.close());

        const { tools } = await client.listTools();

        assert.ok(!tools.some((tool) => tool.name === 'old'));
      });

      test('still runs a deprecated field through the execute meta tool with includeDeprecated: false', async (t) => {
        const client = await connectWithoutDeprecated();
        t.after(() => client.close());

        const result = await client.callTool({ name: 'graphql_execute', arguments: { query: '{ old }' } });

        const { data } = payloadOf(result);
        assert.equal(isErrorOf(result), false);
        assert.deepEqual(data, { old: 'still' });
      });

      const META_RULES_OVERRIDE: Partial<CreateMcpServerOptions> = {
        // No generated tools at all — the meta tools are the whole surface.
        includeQueries: false,
        includeMutations: false,
        metaTools: { tools: ['execute'], prefix: 'gql_', include: ['todos'] },
      };

      test('lists only the meta tools metaTools.tools names, under its prefix', async (t) => {
        const { client } = await connectTodos(META_RULES_OVERRIDE);
        t.after(() => client.close());

        const { tools } = await client.listTools();

        assert.deepEqual(
          tools.map((tool) => tool.name),
          ['gql_execute'],
        );
      });

      test('runs a field metaTools.include allows through execute', async (t) => {
        const { client } = await connectTodos(META_RULES_OVERRIDE);
        t.after(() => client.close());

        const ok = await client.callTool({
          name: 'gql_execute',
          arguments: { query: '{ todos { id } }' },
        });

        assert.equal(isErrorOf(ok), false);
      });

      test('refuses a field outside metaTools.include through execute', async (t) => {
        const { client } = await connectTodos(META_RULES_OVERRIDE);
        t.after(() => client.close());

        const denied = await client.callTool({
          name: 'gql_execute',
          arguments: { query: '{ todo(id: "todo-1") { id } }' },
        });

        assert.equal(isErrorOf(denied), true);
        assert.match(bodyOf(denied), /Not permitted: `todo`/);
      });

      test('lets a custom tool override a meta tool by name', async () => {
        const { schema } = makeTodoSchema();
        const server = createMcpServer({
          schema,
          metaTools: true,
          tools: [
            {
              name: 'graphql_search',
              description: 'Overridden search',
              handler: async () => ({ content: [{ type: 'text', text: 'mine' }] }),
            },
          ],
        });
        const client = await connect(server);

        const { tools } = await client.listTools();
        assert.equal(tools.filter((t) => t.name === 'graphql_search').length, 1);
        assert.equal(named(tools, 'graphql_search').description, 'Overridden search');
        await client.close();
      });

      test('shows metaTools the extended schema', async () => {
        const { schema, root } = makeTodoSchema();
        const server = createMcpServer({
          schema,
          executor: createLocalExecutor(schema, { rootValue: root }),
          includeQueries: false,
          includeMutations: false,
          extend: {
            typeDefs: 'extend type Query { usageGuide: String! }',
            resolvers: { Query: { usageGuide: () => 'start with todos' } },
          },
          metaTools: { tools: ['introspect'] },
        });
        const client = await connect(server);

        const result = await client.callTool({
          name: 'graphql_introspect',
          arguments: {},
        });
        assert.match(bodyOf(result), /usageGuide: String!/);
        await client.close();
      });

      test('threads per-call context into the executor', async () => {
        const { schema } = makeTodoSchema();
        let seenContext: unknown;
        const server = createMcpServer({
          schema,
          contextValue: { userId: 'ctx-user' },
          executor: async ({ context }) => {
            seenContext = context;
            return { data: { todos: [] } };
          },
        });
        const client = await connect(server);

        await client.callTool({ name: 'todos', arguments: {} });

        assert.deepEqual(seenContext, { userId: 'ctx-user' });
        await client.close();
      });

      test('hands the executor a function given as contextValue, without calling it', async (t) => {
        const { schema } = makeTodoSchema();
        const lookup = () => 'called';
        let seenContext: unknown;
        const server = createMcpServer({
          schema,
          contextValue: lookup,
          executor: async ({ context }) => {
            seenContext = context;
            return { data: { todos: [] } };
          },
        });
        const client = await connect(server);
        t.after(() => client.close());

        await client.callTool({ name: 'todos', arguments: {} });

        assert.equal(seenContext, lookup);
      });

      test('hands the executor what contextFactory derives for the call', async (t) => {
        const { schema } = makeTodoSchema();
        let seenContext: unknown;
        const server = createMcpServer({
          schema,
          contextFactory: () => ({ userId: 'derived' }),
          executor: async ({ context }) => {
            seenContext = context;
            return { data: { todos: [] } };
          },
        });
        const client = await connect(server);
        t.after(() => client.close());

        await client.callTool({ name: 'todos', arguments: {} });

        assert.deepEqual(seenContext, { userId: 'derived' });
      });

      describe('both contextValue and contextFactory', () => {
        const both = { contextValue: { userId: 'fixed' }, contextFactory: () => ({ userId: 'derived' }) };
        const executor = async () => ({ data: {} });
        const BOTH_ROWS = [
          { label: 'createMcpServer', build: () => createMcpServer({ schema: makeTodoSchema().schema, ...both }) },
          {
            label: 'createServerFactory',
            build: () => createServerFactory({ schema: makeTodoSchema().schema, ...both }),
          },
          {
            label: 'createMcpServerFactory',
            build: () => createMcpServerFactory({ schema: makeTodoSchema().schema, ...both }),
          },
          {
            label: 'registerGraphqlTools',
            build: () =>
              registerGraphqlTools(createMcpServer({ schema: makeTodoSchema().schema }), {
                descriptors: [],
                executor,
                ...both,
              }),
          },
          {
            label: 'a server factory scope',
            build: () => createServerFactory({ schema: makeTodoSchema().schema })(both),
          },
        ];

        for (const row of BOTH_ROWS) {
          test(`are refused by ${row.label}`, () => {
            assert.throws(row.build, /contextValue and contextFactory cannot be combined/);
          });
        }
      });

      test('refuses the context option 5.0 replaced rather than ignoring it', () => {
        const options = { schema: makeTodoSchema().schema, context: { userId: 'u' } };

        assert.throws(() => createMcpServer(options), /context option was replaced in 5\.0/);
      });
    });

    describe('truncated results point at the paging argument', () => {
      const schema = buildSchema('type Query { feed(first: Int, after: String): [String!]! }');
      const root = { feed: () => Array.from({ length: 200 }, (_, i) => `item-${i}`) };

      test('names the argument to page with in the truncation note', async () => {
        const server = createMcpServer({
          schema,
          executor: createLocalExecutor(schema, { rootValue: root }),
          maxChars: 200,
        });
        const client = await connect(server);

        const body = bodyOf(await client.callTool({ name: 'feed', arguments: {} }));
        // Without this, an agent told only "truncated" can do nothing but re-run
        // the identical call and get the identical oversized page.
        const { truncated } = JSON.parse(body) as { truncated: { totalItems: number; advice: string } };

        assert.equal(truncated.totalItems, 200);
        assert.match(truncated.advice, /pass `first` to cap the page size, then `after`/);
        await client.close();
      });

      test('adds no note at all to a result that fits', async () => {
        const server = createMcpServer({
          schema,
          executor: createLocalExecutor(schema, { rootValue: root }),
        });
        const client = await connect(server);

        const body = bodyOf(await client.callTool({ name: 'feed', arguments: {} }));

        assert.doesNotMatch(body, /truncated|paginates/);
        await client.close();
      });

      test('keeps the plain advice for a field with no paging arguments', async () => {
        const { schema: todoSchema, root: todoRoot } = makeTodoSchema();
        const server = createMcpServer({
          schema: todoSchema,
          executor: createLocalExecutor(todoSchema, { rootValue: todoRoot }),
          maxChars: 120,
        });
        const client = await connect(server);

        const body = bodyOf(await client.callTool({ name: 'todos', arguments: {} }));
        const { truncated } = JSON.parse(body) as { truncated: { advice: string } };

        assert.equal(truncated.advice, 'narrow the query or request fewer fields');
        await client.close();
      });
    });

    describe('a call that omits its arguments', () => {
      const schema = buildSchema(/* GraphQL */ `
    type Query {
      schedule: String
      tasks(limit: Int): String
    }
  `);

      const server = () => createMcpServer({ schema, executor: createLocalExecutor(schema), name: 't', version: '0' });

      // `params.arguments` is optional in the MCP schema, and a field taking no
      // arguments gives a client nothing to put there — so this is the natural call,
      // not a malformed one. SDK 1 rejected it; SDK 2 hands the schema `{}`.
      test('accepts a call with no arguments at all to a no-argument tool', async (t) => {
        const client = await connect(server());
        t.after(() => client.close());

        const result = await client.callTool({ name: 'schedule' });

        assert.ok(!isErrorOf(result), JSON.stringify(result));
        assert.deepEqual(payloadOf(result).data, { schedule: null });
      });

      test('accepts a call with no arguments at all to a tool whose arguments are all optional', async (t) => {
        const client = await connect(server());
        t.after(() => client.close());

        const result = await client.callTool({ name: 'tasks' });

        assert.ok(!isErrorOf(result), JSON.stringify(result));
        assert.deepEqual(payloadOf(result).data, { tasks: null });
      });

      test('still passes arguments that are sent to the operation', async (t) => {
        const client = await connect(server());
        t.after(() => client.close());

        const result = await client.callTool({ name: 'tasks', arguments: { limit: 3 } });

        assert.ok(!isErrorOf(result), JSON.stringify(result));
      });

      test('passes a request that is not a tool call through untouched', async (t) => {
        const client = await connect(server());
        t.after(() => client.close());

        const { tools } = await client.listTools();

        assert.deepEqual(tools.map((tool) => tool.name).sort(), ['schedule', 'tasks']);
      });

      // A prompt with an empty argument schema is callable by a client that sends nothing.
      test('gets a prompt with an empty argument schema with no arguments at all', async (t) => {
        const mcp = server();
        mcp.registerPrompt('triage', { title: 'Triage', description: 'How to triage a task.', argsSchema: {} }, () => ({
          messages: [{ role: 'user', content: { type: 'text', text: 'Triage it.' } }],
        }));
        const client = await connect(mcp);
        t.after(() => client.close());

        const result = await client.getPrompt({ name: 'triage' });

        assert.equal(result.messages.length, 1);
      });
    });

    describe('mapArgs', () => {
      // The point is to flatten a generated argument surface without hand-writing
      // the operation behind it — the ~180-line custom tool this replaces.
      const sdl = `
    input IdFilter { eq: String }
    input TaskFilters { id: IdFilter }
    type Task { id: ID! name: String! }
    type Query { tasks(where: TaskFilters, limit: Int): [Task!]! }
  `;

      /** A server whose executor records what it was asked to run. */
      function spied(options: Partial<CreateMcpServerOptions> = {}) {
        const seen: Array<{ variables?: Record<string, unknown> }> = [];
        const schema = buildSchema(sdl);
        const server = createMcpServer({
          schema,
          executor: async (request) => {
            seen.push({ variables: request.variables });
            return { data: { tasks: [] } };
          },
          ...options,
        });
        return { server, seen };
      }

      /** `decorate` flattening `tasks` down to a single `id` argument. */
      const flatten = {
        decorate: () => ({
          inputSchema: { id: z.string() },
          description: 'Fetch one task by id.',
          mapArgs: (args: Record<string, unknown>) => ({ where: { id: { eq: args.id } } }),
        }),
      };

      test('advertises the flat inputSchema decorate gives', async (t) => {
        const { server } = spied(flatten);
        const client = await connect(server);
        t.after(() => client.close());

        const tools = await client.listTools();

        // The advertised schema is the flat one, and it is also what the pre-call
        // guard checks — the two are the same object by construction.
        assert.deepEqual(Object.keys(tools.tools[0].inputSchema.properties ?? {}), ['id']);
      });

      test("maps a flat argument to the operation's shape before the executor sees it", async (t) => {
        const { server, seen } = spied(flatten);
        const client = await connect(server);
        t.after(() => client.close());

        await client.callTool({ name: 'tasks', arguments: { id: 't1' } });

        assert.deepEqual(seen[0].variables, { where: { id: { eq: 't1' } } });
      });

      test('leaves the pluck unchanged without a mapper', async () => {
        const { server, seen } = spied();
        const client = await connect(server);

        await client.callTool({ name: 'tasks', arguments: { limit: 5 } });

        assert.deepEqual(seen[0].variables, { limit: 5 });
        await client.close();
      });

      /**
       * A server whose `tasks` tool has an async mapper that records the `extra` it is handed.
       *
       * @returns The server, the variables its executor saw and the `extra` of each mapper call.
       */
      function asyncMapped() {
        const extras: unknown[] = [];
        const spy = spied({
          decorate: () => ({
            inputSchema: { id: z.string() },
            description: 'Fetch one task by id.',
            mapArgs: async (args: Record<string, unknown>, extra: unknown) => {
              extras.push(extra);
              return { where: { id: { eq: args.id } }, limit: 1 };
            },
          }),
        });
        return { ...spy, extras };
      }

      test('awaits an async mapper', async (t) => {
        const { server, seen } = asyncMapped();
        const client = await connect(server);
        t.after(() => client.close());

        await client.callTool({ name: 'tasks', arguments: { id: 't2' } });

        assert.deepEqual(seen[0].variables, { where: { id: { eq: 't2' } }, limit: 1 });
      });

      test('hands the mapper the call’s `extra`', async (t) => {
        const { server, extras } = asyncMapped();
        const client = await connect(server);
        t.after(() => client.close());

        await client.callTool({ name: 'tasks', arguments: { id: 't2' } });

        assert.ok(extras[0], 'the mapper got no `extra`');
        assert.equal(typeof extras[0], 'object');
      });

      test('still drops an undefined value rather than sending it', async () => {
        const { server, seen } = spied({
          decorate: () => ({
            inputSchema: { id: z.string().optional() },
            description: 'Fetch tasks.',
            mapArgs: () => ({ where: undefined, limit: 2 }),
          }),
        });
        const client = await connect(server);

        await client.callTool({ name: 'tasks', arguments: {} });

        assert.deepEqual(seen[0].variables, { limit: 2 });
        await client.close();
      });

      test('answers a throwing mapper in the JSON envelope as BAD_INPUT', async () => {
        const { server } = spied({
          decorate: () => ({
            inputSchema: { id: z.string() },
            description: 'Fetch one task by id.',
            mapArgs: () => {
              throw new Error('id must be a task id, not a slug');
            },
          }),
        });
        const client = await connect(server);

        const result = await client.callTool({ name: 'tasks', arguments: { id: 'x' } });

        assert.equal(isErrorOf(result), true);
        const [error] = payloadOf(result).errors as Array<{ message: string; extensions: { code: string } }>;
        assert.equal(error.extensions.code, ErrorCode.BadInput);
        assert.match(error.message, /not a slug/);
        await client.close();
      });

      test('names the tool when a throwing mapper gives no message', async () => {
        const { server } = spied({
          decorate: () => ({
            inputSchema: { id: z.string() },
            description: 'Fetch one task by id.',
            mapArgs: () => {
              throw new Error('');
            },
          }),
        });
        const client = await connect(server);

        const result = await client.callTool({ name: 'tasks', arguments: { id: 'x' } });

        const [error] = payloadOf(result).errors as Array<{ message: string }>;
        assert.equal(error.message, "Tool 'tasks' refused its arguments.");
        await client.close();
      });

      test('reports a key the operation does not declare as a BAD_TOOL_CONFIG, not a silent drop', async () => {
        // graphql-js discards an undeclared variable without a word, so left alone
        // this call succeeds with the mapped intent thrown away.
        const { server } = spied({
          decorate: () => ({
            inputSchema: { id: z.string() },
            description: 'Fetch one task by id.',
            mapArgs: (args: Record<string, unknown>) => ({ filter: args.id }),
          }),
        });
        const client = await connect(server);

        const result = await client.callTool({ name: 'tasks', arguments: { id: 'x' } });

        assert.equal(isErrorOf(result), true);
        const [error] = payloadOf(result).errors as Array<{ message: string; extensions: { code: string } }>;
        assert.equal(error.extensions.code, ErrorCode.BadToolConfig);
        assert.match(error.message, /'tasks'/);
        assert.match(error.message, /'filter'/);
        // It has to say retrying won't help, or an agent loops on its own arguments.
        assert.match(error.message, /will not help/);
        await client.close();
      });

      test('still rejects, in the guard, a key the replaced schema does not advertise', async () => {
        const { server } = spied(flatten);
        const client = await connect(server);

        const result = await client.callTool({ name: 'tasks', arguments: { id: 'x', where: {} } });

        assert.equal(isErrorOf(result), true);
        const [error] = payloadOf(result).errors as Array<{ extensions: { code: string } }>;
        assert.equal(error.extensions.code, ErrorCode.BadInput);
        await client.close();
      });

      test('refuses a mapper without a description to go with the new schema', () => {
        // The generated prose still lists the field's own arguments, down to the
        // `shape:` examples — a confident literal for an argument the tool now
        // rejects. Boot-time, so it is never a traffic failure.
        assert.throws(
          () =>
            createMcpServer({
              schema: buildSchema(sdl),
              executor: async () => ({ data: {} }),
              decorate: () => ({ inputSchema: { id: z.string() }, mapArgs: (a) => a }),
            }),
          /tool 'tasks' sets `mapArgs` and `inputSchema` without a `description`/,
        );
      });

      test('carries a mapper on a hand-built descriptor through registerGraphqlTools', async () => {
        // The descriptor field is optional so this path exists at all; a caller
        // assembling descriptors itself gets the same handling as `decorate` does.
        const seen: Array<Record<string, unknown> | undefined> = [];
        const schema = buildSchema(sdl);
        const server = createMcpServer({ schema, executor: async () => ({ data: {} }), include: [] });
        registerGraphqlTools(server, {
          descriptors: [
            {
              name: 'task_by_id',
              kind: 'query',
              title: 'Task By Id',
              description: 'Fetch one task by id.',
              inputSchema: { id: z.string() },
              outputSchema: z.unknown(),
              annotations: { readOnlyHint: true },
              query: 'query tasks($where: TaskFilters) { tasks(where: $where) { id } }',
              operationName: 'tasks',
              argNames: ['where'],
              mapArgs: (args) => ({ where: { id: { eq: args.id } } }),
            },
          ],
          executor: async (request) => {
            seen.push(request.variables);
            return { data: { tasks: [] } };
          },
        });
        const client = await connect(server);

        await client.callTool({ name: 'task_by_id', arguments: { id: 't9' } });

        assert.deepEqual(seen[0], { where: { id: { eq: 't9' } } });
        await client.close();
      });

      test('needs no description for a mapper that keeps the advertised shape', () => {
        // Injecting a tenant id or reordering sets no `inputSchema` and is fine.
        assert.doesNotThrow(() =>
          createMcpServer({
            schema: buildSchema(sdl),
            executor: async () => ({ data: {} }),
            decorate: () => ({ mapArgs: (args: Record<string, unknown>) => ({ ...args, limit: 10 }) }),
          }),
        );
      });
    });

    describe('decorateServer', () => {
      const schema = buildSchema(/* GraphQL */ `
    type Query {
      tasks: String
    }
  `);

      const factory = (decorateServer: (server: McpServer) => void) =>
        createServerFactory({
          schema,
          executor: createLocalExecutor(schema),
          name: 't',
          version: '0',
          decorateServer,
        });

      const addPrompt = (server: McpServer) =>
        server.registerPrompt(
          'triage',
          { title: 'Triage', description: 'How to triage a task.', argsSchema: {} },
          () => ({
            messages: [{ role: 'user', content: { type: 'text', text: 'Triage it.' } }],
          }),
        );

      // The SDK refuses to register a capability once a transport is attached, so a
      // prompt added after `connect` is missing from the capabilities, and a client
      // that reads them never asks.
      test('advertises a prompt registered in the hook in the capabilities', async (t) => {
        const client = await connect(factory(addPrompt)());

        t.after(() => client.close());

        assert.ok(client.getServerCapabilities()?.prompts, 'prompts capability was not advertised');
      });

      test('lets the client fetch a prompt registered in the hook', async (t) => {
        const client = await connect(factory(addPrompt)());
        t.after(() => client.close());

        const { prompts } = await client.listPrompts();

        assert.deepEqual(
          prompts.map((prompt) => prompt.name),
          ['triage'],
        );
      });

      /**
       * Connects clients to two servers minted by one factory whose hook adds the prompt and counts its runs.
       *
       * @returns The two clients and the hook's run count.
       */
      async function mintTwo() {
        const hook = { calls: 0 };
        const build = factory((server) => {
          hook.calls += 1;
          addPrompt(server);
        });
        const first = await connect(build());
        const second = await connect(build());
        return { first, second, hook };
      }

      test('runs the hook once per server the factory mints', async (t) => {
        const { first, second, hook } = await mintTwo();
        t.after(() => first.close());
        t.after(() => second.close());

        assert.equal(hook.calls, 2);
      });

      test('keeps the prompt on the first server after the factory mints a second', async (t) => {
        const { first, second } = await mintTwo();
        t.after(() => first.close());
        t.after(() => second.close());

        const { prompts } = await first.listPrompts();

        assert.equal(prompts.length, 1);
      });

      test('registers the prompt on the second server the factory mints', async (t) => {
        const { first, second } = await mintTwo();
        t.after(() => first.close());
        t.after(() => second.close());

        const { prompts } = await second.listPrompts();

        assert.equal(prompts.length, 1);
      });

      const registerTool = (server: McpServer, name: string) =>
        server.registerTool(name, { description: 'A hand-registered tool.' }, () => ({
          content: [{ type: 'text' as const, text: 'ok' }],
        }));

      const names = async (client: Client) => (await client.listTools()).tools.map((tool) => tool.name).sort();

      test('lists a tool registered in the hook alongside the generated ones', async (t) => {
        const client = await connect(factory((server) => registerTool(server, 'ping'))());

        t.after(() => client.close());

        assert.deepEqual(await names(client), ['ping', 'tasks']);
      });

      test('names a hook that throws in its error', () => {
        assert.throws(
          () =>
            factory(() => {
              throw new Error('no such prompt file');
            })(),
          /decorateServer/,
        );
      });

      test('keeps the original error of a hook that throws as its cause', () => {
        assert.throws(
          () =>
            factory(() => {
              throw new Error('no such prompt file');
            })(),
          (error: Error) => (error.cause as Error).message === 'no such prompt file',
        );
      });

      // `(server) => void` structurally accepts an async function, so without this
      // the failure is a capability race that only shows up under load.
      test('refuses a hook that returns a promise', () => {
        assert.throws(() => factory((() => Promise.resolve()) as () => void)(), /synchronous/);
      });
    });

    describe('tool definitions stay small for a schema that filters through relations', () => {
      // The shape a generated CRUD API has: each table filters by its relations, and
      // those filter back. Written out at every route, one such `where` runs to megabytes.
      const schema = buildSchema(/* GraphQL */ `
    input StringFilter {
      eq: String
      ne: String
      contains: String
      OR: [StringFilter!]
    }
    input TaskFilters {
      id: StringFilter
      name: StringFilter
      prompt: StringFilter
      runs: RunFilters
      steps: StepFilters
      triggers: TriggerFilters
      OR: [TaskFilters!]
      NOT: TaskFilters
    }
    input RunFilters {
      id: StringFilter
      status: StringFilter
      task: TaskFilters
      steps: StepFilters
      triggers: TriggerFilters
      OR: [RunFilters!]
    }
    input StepFilters {
      id: StringFilter
      kind: StringFilter
      run: RunFilters
      task: TaskFilters
      triggers: TriggerFilters
      OR: [StepFilters!]
    }
    input TriggerFilters {
      id: StringFilter
      kind: StringFilter
      task: TaskFilters
      run: RunFilters
      steps: StepFilters
      OR: [TriggerFilters!]
    }
    type Task {
      id: String!
      name: String!
    }
    type Query {
      tasks(where: TaskFilters): [Task!]!
      runs(where: RunFilters): [Task!]!
    }
  `);

      test('keeps the whole listing something a client can actually read', async (t) => {
        const client = await connect(
          createMcpServer({ schema, executor: createLocalExecutor(schema), name: 't', version: '0' }),
        );
        t.after(() => client.close());

        const { tools } = await client.listTools();
        const size = JSON.stringify(tools).length;

        // The bound is the order of magnitude, not the byte: four tables render at
        // ~7.8 kB shared and ~45 kB written out, and the gap widens with every table
        // a real schema adds.
        assert.ok(size < 20_000, `tools/list rendered ${size} bytes`);
      });

      test('still offers the relation filters to be used', async (t) => {
        const client = await connect(
          createMcpServer({ schema, executor: createLocalExecutor(schema), name: 't', version: '0' }),
        );
        t.after(() => client.close());

        const { tools } = await client.listTools();
        // The whole document, not just `properties`: a shared type is hoisted into `definitions`.
        const advertised = JSON.stringify(named(tools, 'tasks').inputSchema);

        assert.ok(advertised.includes('runs'));
        assert.ok(advertised.includes('triggers'));
      });

      test('names a shared filter after its GraphQL type, not by position', async (t) => {
        const client = await connect(
          createMcpServer({ schema, executor: createLocalExecutor(schema), name: 't', version: '0' }),
        );
        t.after(() => client.close());

        const { tools } = await client.listTools();
        const advertised = named(tools, 'tasks').inputSchema as Record<string, unknown>;

        assert.doesNotMatch(JSON.stringify(advertised), /__schema\d/);
        assert.deepEqual(Object.keys(advertised.$defs as Record<string, unknown>).sort(), [
          'RunFilters',
          'StepFilters',
          'StringFilter',
          'TaskFilters',
          'TriggerFilters',
        ]);
      });
    });

    describe('a filter type reused across columns is rendered once', () => {
      // `StringFilter` has no self-reference, so only its name (`withName`) makes Zod hoist it.
      const columns = ['id', 'name', 'slug', 'status', 'kind', 'owner', 'title', 'body', 'tag', 'note'];
      const schema = buildSchema(/* GraphQL */ `
    input StringFilter {
      eq: String
      ne: String
      contains: String
      startsWith: String
      in: [String!]
    }
    input StepFilters {
${columns.map((column) => `      ${column}: StringFilter`).join('\n')}
    }
    type Step {
      id: String!
    }
    type Query {
      steps(where: StepFilters): [Step!]!
    }
  `);

      test('writes the shared type out once however many columns reference it', async () => {
        const client = await connect(
          createMcpServer({ schema, executor: createLocalExecutor(schema), name: 't', version: '0' }),
        );

        const { tools } = await client.listTools();
        const advertised = JSON.stringify(tools[0]?.inputSchema);
        // `startsWith` belongs to `StringFilter` alone, so counting it counts how many times the type was written out.
        const expansions = advertised.split('"startsWith"').length - 1;

        assert.equal(expansions, 1, `StringFilter was written out ${expansions} times`);
        assert.ok(advertised.length < 2_000, `one filter argument rendered ${advertised.length} bytes`);
        await client.close();
      });

      // On a filter-per-column schema the null branches are most of the listing, and
      // `anyOf: [{$ref}, {type: null}]` has no legal draft-07 rendering at all.
      const listing = async (options: Partial<Parameters<typeof createMcpServer>[0]>) => {
        const client = await connect(
          createMcpServer({
            schema,
            executor: createLocalExecutor(schema),
            name: 't',
            version: '0',
            ...options,
          }),
        );
        const { tools } = await client.listTools();
        const advertised = JSON.stringify(tools[0]?.inputSchema);
        await client.close();
        return advertised;
      };

      test('keeps the null branches by default', async () => {
        const withBranches = await listing({});

        assert.match(withBranches, /"null"/);
      });

      test("drops the null branches with nullBranches: 'never'", async () => {
        const without = await listing({ nullBranches: 'never' });

        assert.doesNotMatch(without, /"null"/);
      });

      test("cuts the listing by more than 15% with nullBranches: 'never', end to end", async () => {
        const withBranches = await listing({});
        const without = await listing({ nullBranches: 'never' });

        assert.ok(
          without.length < withBranches.length * 0.85,
          `expected a real cut, got ${withBranches.length} → ${without.length}`,
        );
      });

      const filtersNever = (type: { name: string }) =>
        type.name.endsWith('Filter') || type.name.endsWith('Filters') ? NullBranches.Never : NullBranches.Always;

      test('cuts the listing by more than 15% with a byParent filter rule, end to end', async () => {
        const withBranches = await listing({});

        const byParent = await listing({ nullBranches: { byParent: filtersNever } });

        assert.ok(
          byParent.length < withBranches.length * 0.85,
          `expected a real cut, got ${withBranches.length} → ${byParent.length}`,
        );
      });

      test('cuts the listing further with a byParent filter rule than with the same rule as byType', async () => {
        const byType = await listing({ nullBranches: { byType: filtersNever } });

        const byParent = await listing({ nullBranches: { byParent: filtersNever } });

        assert.ok(byParent.length < byType.length, `byParent ${byParent.length} vs byType ${byType.length}`);
      });
    });

    describe('servers from one factory share nothing mutable', () => {
      test('lists identically on two servers from one factory', async () => {
        const { schema, root } = makeTodoSchema();
        const factory = createServerFactory({
          schema,
          executor: createLocalExecutor(schema, { rootValue: root }),
          metaTools: true,
        });
        const first = await connect(factory());
        const second = await connect(factory());

        assert.deepEqual((await first.listTools()).tools, (await second.listTools()).tools);
        await first.close();
        await second.close();
      });

      const todoFactory = () => {
        const { schema, root } = makeTodoSchema();
        return createServerFactory({ schema, executor: createLocalExecutor(schema, { rootValue: root }) });
      };

      const registerLate = (server: McpServer) =>
        server.registerTool('late', { description: 'registered after the first listing' }, () => ({
          content: [{ type: 'text' as const, text: 'ok' }],
        }));

      test('lists a tool registered on a server after its first listing', async (t) => {
        const mutated = todoFactory()();
        const client = await connect(mutated);
        t.after(() => client.close());

        const before = await client.listTools();

        assert.ok(!before.tools.some((tool) => tool.name === 'late'));

        registerLate(mutated);
        const after = await client.listTools();

        // The server that changed reports the new tool.
        assert.ok(after.tools.some((tool) => tool.name === 'late'));
      });

      test('does not hand a sibling server a tool registered on another', async (t) => {
        const factory = todoFactory();
        const mutated = factory();
        const client = await connect(mutated);
        t.after(() => client.close());
        await client.listTools();
        registerLate(mutated);
        const sibling = await connect(factory());
        t.after(() => sibling.close());

        const { tools } = await sibling.listTools();

        // A sibling that never had it does not inherit a stale listing.
        assert.ok(!tools.some((tool) => tool.name === 'late'));
      });
    });

    describe('a factory narrows its tools per server', () => {
      // The HTTP handlers' `toolsFor` mints every caller's server from one factory
      // with a selection, so these hold the factory to what that relies on.
      async function names(server: McpServer): Promise<string[]> {
        const client = await connect(server);
        const listed = (await client.listTools()).tools.map((tool) => tool.name).sort();
        await client.close();
        return listed;
      }

      const SELECTION_ROWS: Array<{ label: string; selection: ToolSelection; expected: string[] }> = [
        {
          label: 'include',
          selection: { include: ['todo', 'todos', 'create_todo'] },
          expected: ['create_todo', 'todo', 'todos'],
        },
        {
          label: 'exclude',
          selection: { exclude: new Set(['create_todo', 'set_completed']) },
          expected: ['todo', 'todos'],
        },
        {
          label: 'include and exclude',
          selection: { include: ['todos', 'todo'], exclude: ['todo'] },
          expected: ['todos'],
        },
      ];

      for (const row of SELECTION_ROWS) {
        test(`chooses tools by their final name with ${row.label}`, async () => {
          const { schema } = makeTodoSchema();
          const factory = createServerFactory({ schema });

          const listed = await names(factory({ selection: row.selection }));

          assert.deepEqual(listed, row.expected);
        });
      }

      test('offers no tools at all for an empty include', async () => {
        const { schema } = makeTodoSchema();

        const client = await connect(createServerFactory({ schema })({ selection: { include: [] } }));

        // The SDK declares the tools capability on the first registered tool, so a server with none says it has none.
        assert.equal(client.getServerCapabilities()?.tools, undefined);
        await client.close();
      });

      /** A factory with a custom tool, a meta tool and curated operations on top of the generated tools. */
      const mixedFactory = () => {
        const { schema } = makeTodoSchema();
        return createServerFactory({
          schema,
          metaTools: { tools: ['search'] },
          operations: [TODO_OPERATIONS, TODO_FRAGMENTS],
          tools: [{ name: 'ping', description: 'Answers pong.', handler: () => ({ content: [] }) }],
        });
      };

      test('offers custom, meta and operation tools when nothing is selected', async () => {
        const listed = await names(mixedFactory()());

        assert.deepEqual(listed, [
          'add_todo',
          'create_todo',
          'graphql_search',
          'list_todos',
          'one_todo',
          'ping',
          'set_completed',
          'todo',
          'todos',
        ]);
      });

      test('excludes custom, meta and operation tools by name, which field rules cannot', async () => {
        const listed = await names(
          mixedFactory()({ selection: { exclude: ['ping', 'graphql_search', 'list_todos'] } }),
        );

        assert.deepEqual(listed, ['add_todo', 'create_todo', 'one_todo', 'set_completed', 'todo', 'todos']);
      });

      test('answers a call to a tool left out as one to a tool that does not exist', async () => {
        const { schema, root } = makeTodoSchema();
        const factory = createServerFactory({ schema, executor: createLocalExecutor(schema, { rootValue: root }) });

        const client = await connect(factory({ selection: { exclude: ['todos'] } }));

        await assert.rejects(client.callTool({ name: 'todos', arguments: {} }), /not found/);
        await client.close();
      });

      test('never hands servers offering different tools each other’s listing', async () => {
        const { schema } = makeTodoSchema();

        const factory = createServerFactory({ schema });

        // Narrowed first, so a listing shared across the factory would leak it into the full one.
        assert.deepEqual(await names(factory({ selection: { include: ['todos'] } })), ['todos']);
        assert.deepEqual(await names(factory()), TODO_TOOL_NAMES);
        assert.deepEqual(await names(factory({ selection: { include: ['todos'] } })), ['todos']);
      });
    });

    describe('a rejected argument reads like every other failure', () => {
      // The SDK validates `arguments` before the handler runs and reports a failure
      // as bare text, which is the one tool body that would not parse. So the SDK is
      // given a schema that only describes, and the handler checks. See
      // `input/gated-input.ts` and `checkArguments`.
      const schema = buildSchema(`
    enum Priority { LOW HIGH }
    input Step { name: String! order: Int! }
    input TaskInput { title: String! priority: Priority steps: [Step!] }
    type Task { id: ID! title: String! }
    type Query { tasks(limit: Int, filter: TaskInput): [Task!]! }
  `);

      interface InputError {
        message: string;
        extensions?: { code?: string };
      }

      async function callTasks(args: Record<string, unknown>): Promise<{
        isError?: boolean;
        text: string;
        errors: InputError[];
      }> {
        const server = createMcpServer({ schema, executor: async () => ({ data: { tasks: [] } }) });
        const client = await connect(server);
        const result = await client.callTool({ name: 'tasks', arguments: args });
        await client.close();
        const text = bodyOf(result);
        return {
          isError: isErrorOf(result),
          text,
          errors: (JSON.parse(text).errors ?? []) as InputError[],
        };
      }

      const MALFORMED_ROWS: Array<{ label: string; args: Record<string, unknown> }> = [
        { label: 'a wrong scalar type', args: { limit: 'ten' } },
        { label: 'an unknown key', args: { limit: 1, order: 'asc' } },
        { label: 'a bad enum member', args: { filter: { title: 't', priority: 'URGENT' } } },
        { label: 'a missing required subfield', args: { filter: { title: 't', steps: [{ name: 'a' }] } } },
      ];

      for (const row of MALFORMED_ROWS) {
        test(`answers ${row.label} with parseable JSON`, async () => {
          const { isError, errors } = await callTasks(row.args);

          assert.equal(isError, true);
          assert.deepEqual(
            errors.map((error) => error.extensions?.code),
            [ErrorCode.BadInput],
          );
          assert.deepEqual(
            errors.map((error) => typeof error.message),
            ['string'],
          );
        });
      }

      test('names the argument in the error, however deep it is', async () => {
        const { errors } = await callTasks({ filter: { title: 't', steps: [{ name: 'a' }] } });
        assert.match(errors[0].message, /filter\.steps\[0\]\.order/);
      });

      test('reports every problem, not just the first', async () => {
        // The SDK's message carries one issue; an agent correcting one argument at a
        // time needs a round trip per mistake.
        const { errors } = await callTasks({ limit: 'ten', filter: { priority: 'URGENT' } });

        assert.ok(errors.length >= 2, `expected several errors, got ${errors.length}`);
        assert.ok(errors.some((error) => /limit/.test(error.message)));
        assert.ok(errors.some((error) => /priority/.test(error.message)));
      });

      test('leaves a well-formed call untouched', async () => {
        const seen: unknown[] = [];
        const server = createMcpServer({
          schema,
          executor: async (request) => {
            seen.push(request.variables);
            return { data: { tasks: [{ id: '1', title: 'ok' }] } };
          },
        });
        const client = await connect(server);

        const result = await client.callTool({
          name: 'tasks',
          arguments: {
            limit: 2,
            filter: { title: 't', priority: 'LOW', steps: [{ name: 'a', order: 1 }] },
          },
        });
        assert.equal(isErrorOf(result), false);
        assert.deepEqual(seen, [
          { limit: 2, filter: { title: 't', priority: 'LOW', steps: [{ name: 'a', order: 1 }] } },
        ]);
        await client.close();
      });

      /**
       * Connects a client to a server with two custom tools: `ping` takes no arguments, `echo` takes a count.
       *
       * @returns The connected client.
       */
      function connectCustom(): Promise<Client> {
        const server = createMcpServer({
          schema,
          executor: async () => ({ data: { tasks: [] } }),
          tools: [
            {
              name: 'ping',
              description: 'no arguments at all',
              handler: () => ({ content: [{ type: 'text' as const, text: 'pong' }] }),
            },
            {
              name: 'echo',
              description: 'takes a count',
              inputSchema: { count: z.number() },
              handler: (args) => ({ content: [{ type: 'text' as const, text: String(args.count) }] }),
            },
          ],
        });
        return connect(server);
      }

      test('refuses a malformed argument to a custom tool the same way', async (t) => {
        const client = await connectCustom();
        t.after(() => client.close());

        const bad = await client.callTool({
          name: 'echo',
          arguments: { count: 'two' },
        });

        assert.equal(isErrorOf(bad), true);
        assert.equal((JSON.parse(bodyOf(bad)).errors as InputError[])[0].extensions?.code, ErrorCode.BadInput);
      });

      test('still runs a custom tool that takes no arguments', async (t) => {
        const client = await connectCustom();
        t.after(() => client.close());

        const pong = await client.callTool({ name: 'ping', arguments: {} });

        assert.equal(bodyOf(pong), 'pong');
      });

      test('still leaves the SDK to answer an unknown tool', async () => {
        // Nothing to validate against: SDK 2 answers with a protocol error naming the tool.
        const server = createMcpServer({ schema, executor: async () => ({ data: { tasks: [] } }) });
        const client = await connect(server);

        await assert.rejects(client.callTool({ name: 'no_such_tool', arguments: {} }), /no_such_tool/);
        await client.close();
      });
    });

    describe('operations', () => {
      /** The todos fixture, its hand-written documents, and whatever else is asked for. */
      function curated(options: Partial<CreateMcpServerOptions> = {}): McpServer {
        const { schema, root } = makeTodoSchema();
        return createMcpServer({
          schema,
          executor: createLocalExecutor(schema, { rootValue: root }),
          operations: [TODO_OPERATIONS, TODO_FRAGMENTS],
          ...options,
        });
      }

      test('lists curated tools alongside the generated ones', async () => {
        const client = await connect(curated());

        const { tools } = await client.listTools();

        assert.deepEqual(tools.map((t) => t.name).sort(), [
          'add_todo',
          'create_todo',
          'list_todos',
          'one_todo',
          'set_completed',
          'todo',
          'todos',
        ]);
        await client.close();
      });

      test('leaves only the curated surface with include: []', async () => {
        // Nothing generated, only the documents someone wrote.
        const client = await connect(curated({ include: [], includeMutations: false }));

        const { tools } = await client.listTools();

        assert.deepEqual(tools.map((t) => t.name).sort(), ['add_todo', 'list_todos', 'one_todo']);
        await client.close();
      });

      test('runs an operation end to end, sending its variables', async () => {
        const client = await connect(curated());

        const result = await client.callTool({ name: 'one_todo', arguments: { id: 'todo-1' } });
        const data = payloadOf(result).data as { todo: { id: string; description: string } };

        assert.equal(data.todo.id, 'todo-1');
        // The hand-written selection, and only it: `completed` is spread in, and
        // `createdBy` — which the generated tool would have descended into — is not.
        assert.deepEqual(Object.keys(data.todo).sort(), ['completed', 'description', 'id']);
        await client.close();
      });

      test('replaces the generated tool of the same name with a curated one, keeping its slot', async () => {
        const client = await connect(
          curated({
            operations: [
              `# Only the open ones, and only their ids.
           query todos { todos(status: OPEN) { id } }`,
            ],
          }),
        );
        const { tools } = await client.listTools();

        // One entry, not two, carrying the curated description — and in the place
        // the generated tool held, because swapping an implementation should not
        // reshuffle a listing an agent may already have read.
        assert.equal(tools.filter((t) => t.name === 'todos').length, 1);
        // The generated tools' own order.
        assert.deepEqual(
          tools.map((t) => t.name),
          ['todo', 'todos', 'create_todo', 'set_completed'],
        );
        assert.match(named(tools, 'todos').description ?? '', /Only the open ones/);
        await client.close();
      });

      test('returns a malformed argument in the JSON envelope, not as -32602', async () => {
        // Proves an operation descriptor lands in `validators` like a generated one:
        // the guard answers above the handler, so one server shows one error shape.
        const client = await connect(curated());

        const result = await client.callTool({ name: 'one_todo', arguments: { id: 42 } });

        assert.equal(isErrorOf(result), true);
        const [error] = payloadOf(result).errors as Array<{ extensions: { code: string } }>;
        assert.equal(error.extensions.code, ErrorCode.BadInput);
        await client.close();
      });

      test('returns both fields of a two-root-field operation under data, unwrapped by nothing', async () => {
        // A bulk read is a natural multi-root-field operation.
        const client = await connect(
          curated({
            operations: [`query board { open: todos(status: OPEN) { id } all: todos { id } }`],
          }),
        );

        const result = await client.callTool({ name: 'board', arguments: {} });
        const data = payloadOf(result).data as { open: unknown[]; all: unknown[] };

        assert.equal(data.open.length, 1);
        assert.equal(data.all.length, 2);
        await client.close();
      });

      const CURATED_WITH_META: Partial<CreateMcpServerOptions> = {
        include: ['todos'],
        includeMutations: false,
        metaTools: true,
      };

      test('lists curated and meta tools side by side', async (t) => {
        const client = await connect(curated(CURATED_WITH_META));
        t.after(() => client.close());

        const { tools } = await client.listTools();

        const names = tools.map((tool) => tool.name);
        assert.ok(names.includes('list_todos'), 'the curated tool is missing');
        assert.ok(names.includes('graphql_execute'), 'the meta tools are missing');
      });

      test('still refuses a field outside include through execute when operations are given', async (t) => {
        const client = await connect(curated(CURATED_WITH_META));
        t.after(() => client.close());

        const denied = await client.callTool({
          name: 'graphql_execute',
          arguments: { query: '{ todo(id: "todo-1") { id } }' },
        });

        assert.equal(isErrorOf(denied), true);
        assert.match(bodyOf(denied), /todo/);
      });

      test('fails at boot, not at call time, on a document that does not validate', async () => {
        assert.throws(
          () => curated({ operations: ['query listTodos { todos { titel } }'] }),
          /failed to validate against the schema/,
        );
      });

      test('lets an operation select a field only `extend` added', async () => {
        // Operations validate against the *post-extend* schema, so an MCP-only
        // field is fair game.
        const { schema } = makeTodoSchema();
        const server = createMcpServer({
          schema,
          // No custom executor: the default one runs against the *extended* schema,
          // which is the only schema that knows this field.
          extend: {
            typeDefs: 'extend type Query { todoCount: Int! }',
            resolvers: { Query: { todoCount: () => 2 } },
          },
          include: [],
          includeMutations: false,
          operations: ['query howMany { todoCount }'],
        });
        const client = await connect(server);

        const result = await client.callTool({ name: 'how_many', arguments: {} });

        assert.deepEqual(payloadOf(result).data, { todoCount: 2 });
        await client.close();
      });
    });

    describe('createMcpServerFactory', () => {
      const audit = (calls: string[]): McpExtension => ({
        id: 'com.example/audit',
        setup(ctx) {
          ctx.capability({});
          ctx.wrapTool(async (call, next) => {
            calls.push(call.name);
            return next();
          });
        },
      });

      /**
       * Connects a client through a factory that installs the audit extension on the todos fixture.
       *
       * @returns The connected client and the tool names the extension saw called.
       */
      async function connectAudited() {
        const { schema, root } = makeTodoSchema();
        const calls: string[] = [];
        const factory = createMcpServerFactory({
          schema,
          executor: createLocalExecutor(schema, { rootValue: root }),
          extensions: [audit(calls)],
        });
        const client = await connectEra(createMcpHttpHandler(factory));
        return { client, calls };
      }

      test('advertises the extensions it installs on the servers it mints', async (t) => {
        const { client } = await connectAudited();
        t.after(() => client.close());

        const extensions = (client.getServerCapabilities() as { extensions?: Record<string, unknown> }).extensions;

        assert.ok(extensions?.['com.example/audit']);
      });

      test('runs generated tools through the extensions it installs', async (t) => {
        const { client, calls } = await connectAudited();
        t.after(() => client.close());

        const result = await client.callTool({ name: 'todos', arguments: {} });

        assert.equal(isErrorOf(result), false);
        assert.deepEqual(calls, ['todos']);
      });

      /**
       * Connects a client, as user `u3`, through a factory that scopes each server's context and selection from the
       * request.
       *
       * @returns The connected client and the contexts the executor was handed.
       */
      async function connectScoped() {
        const { schema, root } = makeTodoSchema();
        const seen: unknown[] = [];
        const local = createLocalExecutor(schema, { rootValue: root });
        const factory = createMcpServerFactory(
          {
            schema,
            executor: async (request) => {
              seen.push(request.context);
              return local(request);
            },
          },
          (request) => ({
            contextValue: { user: request.requestInfo?.headers.get('x-user') },
            selection: { include: ['todos'] },
          }),
        );
        const client = await connectEra(createMcpHttpHandler(factory), { headers: { 'x-user': 'u3' } });
        return { client, seen };
      }

      test('narrows each server to the selection scoped from its request', async (t) => {
        const { client } = await connectScoped();
        t.after(() => client.close());

        const { tools } = await client.listTools();

        assert.deepEqual(
          tools.map((tool) => tool.name),
          ['todos'],
        );
      });

      test('hands the executor the context scoped from the request', async (t) => {
        const { client, seen } = await connectScoped();
        t.after(() => client.close());

        await client.callTool({ name: 'todos', arguments: {} });

        assert.deepEqual(seen, [{ user: 'u3' }]);
      });

      test('refuses extensions on a plain server factory rather than dropping them', () => {
        const { schema } = makeTodoSchema();
        assert.throws(() => createServerFactory({ schema, extensions: [audit([])] }), /cannot install extensions/);
      });
    });
  });
}
