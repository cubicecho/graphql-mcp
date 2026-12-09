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
  makeTodoSchema,
  setMcpExtensions,
  type TextResult,
  TODO_FRAGMENTS,
  TODO_OPERATIONS,
} from '../core/fixtures.test.ts';
import { runExecutor, toCallToolResult } from '../index.ts';
import { createLocalExecutor } from './executor.ts';
import {
  type CreateMcpServerOptions,
  createMcpServer,
  createMcpServerFactory,
  createServerFactory,
  registerGraphqlTools,
} from './server.ts';

function parseResult(result: unknown): { isError?: boolean; data?: unknown; errors?: unknown } {
  return { isError: (result as TextResult).isError, ...JSON.parse(bodyOf(result)) };
}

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
      test('exposes every root field as a listable tool', async () => {
        const { schema, root } = makeTodoSchema();
        const server = createMcpServer({
          schema,
          executor: createLocalExecutor(schema, { rootValue: root }),
        });
        const client = await connect(server);

        const { tools } = await client.listTools();
        assert.deepEqual(tools.map((t) => t.name).sort(), ['create_todo', 'set_completed', 'todo', 'todos']);
        const createTodo = tools.find((t) => t.name === 'create_todo');
        // The input schema reached the client as JSON Schema derived from the args.
        assert.equal(createTodo?.inputSchema.type, 'object');
        assert.ok((createTodo?.inputSchema.properties as Record<string, unknown>).input);
        await client.close();
      });

      test('an unknown key is rejected at both levels, naming the field', async () => {
        // The tool listing advertises `additionalProperties: false`; a call has to be
        // held to that. An agent that misspells an argument needs an error it can
        // correct, not a success payload with its typo quietly dropped.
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

        const nested = (await client.callTool({
          name: 'create_todo',
          arguments: { input: { userId: 'u1', description: 'real', descriptoin: 'typo' } },
        })) as TextResult;
        assert.equal(nested.isError, true);
        assert.match(nested.content[0].text, /descriptoin/);
        // ...and says so in the envelope every other outcome uses.
        assert.equal((parseResult(nested).errors as Array<unknown>).length, 1);

        const topLevel = (await client.callTool({
          name: 'todo',
          arguments: { id: 'todo-1', nope: 'typo' },
        })) as TextResult;
        assert.equal(topLevel.isError, true);
        assert.match(topLevel.content[0].text, /nope/);
        assert.equal((parseResult(topLevel).errors as Array<unknown>).length, 1);

        // Neither call reached GraphQL, and neither wrote anything.
        assert.deepEqual(seen, []);
        assert.equal(store.length, 2);

        // The same calls without the stray key still work.
        const ok = await client.callTool({ name: 'todo', arguments: { id: 'todo-1' } });
        assert.equal(parseResult(ok).isError, false);
        await client.close();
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

      test('calling a query tool runs the operation and returns data', async () => {
        const { schema, root } = makeTodoSchema();
        const server = createMcpServer({
          schema,
          executor: createLocalExecutor(schema, { rootValue: root }),
        });
        const client = await connect(server);

        const result = await client.callTool({ name: 'todo', arguments: { id: 'todo-1' } });
        const { isError, data } = parseResult(result);
        assert.equal(isError, false);
        assert.deepEqual((data as { todo: { description: string } }).todo.description, 'write the wrapper');
        await client.close();
      });

      test('calling a mutation tool mutates through the schema', async () => {
        const { schema, root, store } = makeTodoSchema();
        const server = createMcpServer({
          schema,
          executor: createLocalExecutor(schema, { rootValue: root }),
        });
        const client = await connect(server);

        const before = store.length;
        const result = await client.callTool({
          name: 'create_todo',
          arguments: { input: { userId: 'user-2', description: 'new task' } },
        });
        const { data } = parseResult(result);
        assert.equal((data as { createTodo: { description: string } }).createTodo.description, 'new task');
        assert.equal(store.length, before + 1);
        await client.close();
      });

      test('a missing record is data: null, not an error', async () => {
        const { schema, root } = makeTodoSchema();
        const server = createMcpServer({
          schema,
          executor: createLocalExecutor(schema, { rootValue: root }),
        });
        const client = await connect(server);
        const result = await client.callTool({ name: 'todo', arguments: { id: 'nope' } });
        const { isError, data } = parseResult(result);
        assert.equal(isError, false);
        assert.equal((data as { todo: unknown }).todo, null);
        await client.close();
      });

      test('a failed root field is reported as an error', async () => {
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
        const { isError, errors } = parseResult(result);
        assert.equal(isError, true);
        assert.equal((errors as Array<{ message: string }>)[0].message, 'resolver exploded');
        await client.close();
      });

      test('a partial result stays usable instead of being flagged an error', async () => {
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
        const { isError, data, errors } = parseResult(result);
        // The good row survived, so the agent must not be told the call failed.
        assert.equal(isError, false);
        const items = (data as { items: Array<{ id: string; boom: string | null }> }).items;
        assert.equal(items.length, 2);
        assert.equal(items[0].boom, 'fine');
        assert.equal(items[1].boom, null);
        assert.equal((errors as unknown[]).length, 1);
        await client.close();
      });

      test('error payloads drop locations but keep path and extensions', async () => {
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
        const error = (parseResult(result).errors as Array<Record<string, unknown>>)[0];
        // Line/column point into a query the agent never wrote.
        assert.equal('locations' in error, false);
        assert.deepEqual(error.path, ['boom']);
        assert.deepEqual(error.extensions, { code: 'UNAUTHENTICATED' });
        await client.close();
      });

      test('maxChars clamps a generated tool result', async () => {
        const { schema, root } = makeTodoSchema();
        const server = createMcpServer({
          schema,
          executor: createLocalExecutor(schema, { rootValue: root }),
          maxChars: 120,
        });
        const client = await connect(server);
        const result = await client.callTool({ name: 'todos', arguments: {} });
        const body = bodyOf(result);
        // Parseable first, small second: the budget is a target the clamp works
        // down to by dropping whole rows, and the floor is the record explaining
        // what went missing — a body no client can parse is worth nothing, however
        // small it is.
        const payload = JSON.parse(body) as { truncated?: { totalItems: number } };
        assert.ok(payload.truncated, 'expected the body to report that it was cut');
        assert.ok(body.length < 200, `expected a clamped body, got ${body.length} chars`);
        await client.close();
      });

      test('a tool description states the selection the agent will get back', async () => {
        const { schema, root } = makeTodoSchema();
        const server = createMcpServer({
          schema,
          executor: createLocalExecutor(schema, { rootValue: root }),
        });
        const client = await connect(server);
        const { tools } = await client.listTools();
        const todos = tools.find((t) => t.name === 'todos');
        assert.ok(todos?.description);
        // The return type alone wouldn't tell the agent which fields arrive, nor
        // that `createdBy` is truncated to `id` by the depth limit.
        assert.match(todos.description, /Returns this fixed selection/);
        assert.match(todos.description, /createdBy \{ id __typename \}/);
        await client.close();
      });

      test('an executor that throws still returns a parseable JSON body', async () => {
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
        assert.equal(result.isError, true);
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
            test(`${tool}, when the factory ${how}`, async () => {
              const { schema } = makeTodoSchema();
              let ran = false;
              const server = createMcpServer({
                schema,
                metaTools: true,
                context,
                executor: async () => {
                  ran = true;
                  return { data: { todos: [] } };
                },
              });
              const client = await connect(server);
              const result = parseResult(await client.callTool({ name: tool, arguments: args }));
              assert.deepEqual(result, { isError: true, errors: [{ message: 'no token' }] });
              assert.equal(ran, false);
              await client.close();
            });
          }
        }
      });

      test('a custom tool can reuse the exported result helpers', async () => {
        // Without these on the public API a custom tool has to hand-roll `isError`,
        // and would reintroduce the partial-result bug the generated tools fixed.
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
                return toCallToolResult(result, RESULT_DEFAULTS.maxChars);
              },
            },
          ],
        });
        const client = await connect(server);
        const result = await client.callTool({ name: 'firstTodo', arguments: {} });
        const { isError, data } = parseResult(result);
        assert.equal(isError, false);
        assert.ok((data as { todos: unknown[] }).todos.length > 0);
        await client.close();
      });

      test('a custom tool overrides a generated one by name', async () => {
        const { schema, root } = makeTodoSchema();
        const server = createMcpServer({
          schema,
          executor: createLocalExecutor(schema, { rootValue: root }),
          tools: [
            {
              name: 'todo',
              description: 'Overridden todo tool',
              handler: async () => ({ content: [{ type: 'text', text: 'custom!' }] }),
            },
          ],
        });
        const client = await connect(server);

        const { tools } = await client.listTools();
        const todo = tools.find((t) => t.name === 'todo');
        assert.equal(todo?.description, 'Overridden todo tool');
        // still only four tools — the custom one replaced, not added
        assert.equal(tools.length, 4);

        const result = await client.callTool({ name: 'todo', arguments: {} });
        assert.equal(bodyOf(result), 'custom!');
        await client.close();
      });

      test('a custom tool without inputSchema is called with ({}, extra), like one with an empty shape', async () => {
        // SDK 1 called a tool without an input schema as (extra), so args held the request context (#38).
        const { schema, root } = makeTodoSchema();
        const calls: Record<string, { args: unknown; extra: unknown }> = {};
        const recorder =
          (name: string) =>
          (args: Record<string, unknown>, extra: unknown): { content: { type: 'text'; text: string }[] } => {
            calls[name] = { args, extra };
            return { content: [{ type: 'text', text: 'ok' }] };
          };
        const server = createMcpServer({
          schema,
          executor: createLocalExecutor(schema, { rootValue: root }),
          tools: [
            { name: 'none', description: 'no inputSchema', handler: recorder('none') },
            { name: 'empty', description: 'an empty inputSchema', inputSchema: {}, handler: recorder('empty') },
          ],
        });
        const client = await connect(server);

        for (const name of ['none', 'empty']) {
          assert.equal(bodyOf(await client.callTool({ name })), 'ok');
          assert.deepEqual(calls[name].args, {});
          const extra = calls[name].extra as { mcpReq?: { signal?: unknown } };
          assert.ok(extra.mcpReq?.signal instanceof AbortSignal, `${name}: extra carries the request's signal`);
        }
        await client.close();
      });

      test('a renamed tool still executes its operation', async () => {
        const { schema, root } = makeTodoSchema();
        const server = createMcpServer({
          schema,
          executor: createLocalExecutor(schema, { rootValue: root }),
          toolName: (field, kind) => `${kind}_${field.name}`,
        });
        const client = await connect(server);

        const result = await client.callTool({ name: 'query_todo', arguments: { id: 'todo-1' } });
        const { isError, data } = parseResult(result);
        assert.equal(isError, false);
        assert.equal((data as { todo: { description: string } }).todo.description, 'write the wrapper');
        await client.close();
      });

      test('extend adds MCP-only fields served by the default local executor', async () => {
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
        const client = await connect(server);

        const { tools } = await client.listTools();
        assert.ok(tools.some((t) => t.name === 'usage_guide'));

        const result = await client.callTool({ name: 'usage_guide', arguments: {} });
        const { isError, data } = parseResult(result);
        assert.equal(isError, false);
        assert.equal((data as { usageGuide: string }).usageGuide, 'call todos first');
        await client.close();
      });

      test('metaTools: true adds the four schema-exploration tools alongside generated ones', async () => {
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

      test('the execute meta tool runs a document end to end', async () => {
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
        const { isError, data } = parseResult(result);
        assert.equal(isError, false);
        assert.equal((data as { todos: unknown[] }).todos.length, 2);
        await client.close();
      });

      test('the execute meta tool inherits the server exclude rules', async () => {
        const { schema, root } = makeTodoSchema();
        const server = createMcpServer({
          schema,
          executor: createLocalExecutor(schema, { rootValue: root }),
          exclude: ['Mutation.*'],
          metaTools: true,
        });
        const client = await connect(server);

        // The generated mutation tools are gone…
        const { tools } = await client.listTools();
        assert.notEqual(
          tools.some((t) => t.name === 'create_todo'),
          true,
        );

        // …and the raw-document path can't reach them either.
        const result = (await client.callTool({
          name: 'graphql_execute',
          arguments: {
            query: 'mutation { createTodo(input: { userId: "u", description: "d" }) { id } }',
          },
        })) as TextResult;
        assert.equal(result.isError, true);
        assert.match(result.content[0].text, /Not permitted: `createTodo`/);
        await client.close();
      });

      test('the execute meta tool refuses a field the server filter drops', async () => {
        const { schema, root } = makeTodoSchema();
        const server = createMcpServer({
          schema,
          executor: createLocalExecutor(schema, { rootValue: root }),
          filter: (field) => field.name !== 'todo',
          metaTools: true,
        });
        const client = await connect(server);

        const denied = (await client.callTool({
          name: 'graphql_execute',
          arguments: { query: '{ todo(id: "todo-1") { id } }' },
        })) as TextResult;
        assert.equal(denied.isError, true);
        assert.match(denied.content[0].text, /Not permitted: `todo`/);

        const ok = await client.callTool({ name: 'graphql_execute', arguments: { query: '{ todos { id } }' } });
        assert.equal(parseResult(ok).isError, false);

        const overview = (await client.callTool({ name: 'graphql_introspect', arguments: {} })) as TextResult;
        assert.doesNotMatch(overview.content[0].text, /^ {2}todo\(/m);
        await client.close();
      });

      test('the execute meta tool refuses a field marked extensions.mcp.hidden', async () => {
        const { schema, root } = makeTodoSchema();
        setMcpExtensions(schema, 'Mutation', 'createTodo', { hidden: true });
        const server = createMcpServer({
          schema,
          executor: createLocalExecutor(schema, { rootValue: root }),
          metaTools: true,
        });
        const client = await connect(server);

        const denied = (await client.callTool({
          name: 'graphql_execute',
          arguments: { query: 'mutation { createTodo(input: { userId: "u", description: "d" }) { id } }' },
        })) as TextResult;
        assert.equal(denied.isError, true);
        assert.match(denied.content[0].text, /Not permitted: `createTodo`/);

        const search = (await client.callTool({
          name: 'graphql_search',
          arguments: { query: 'createTodo' },
        })) as TextResult;
        assert.doesNotMatch(search.content[0].text, /Mutation\.createTodo/);
        await client.close();
      });

      test('metaTools.filter overrides the server filter for execute', async () => {
        const { schema, root } = makeTodoSchema();
        const server = createMcpServer({
          schema,
          executor: createLocalExecutor(schema, { rootValue: root }),
          filter: (field) => field.name !== 'todo',
          metaTools: { filter: (field) => field.name !== 'todos' },
        });
        const client = await connect(server);

        const ok = await client.callTool({
          name: 'graphql_execute',
          arguments: { query: '{ todo(id: "todo-1") { id } }' },
        });
        assert.equal(parseResult(ok).isError, false);

        const denied = (await client.callTool({
          name: 'graphql_execute',
          arguments: { query: '{ todos { id } }' },
        })) as TextResult;
        assert.match(denied.content[0].text, /Not permitted: `todos`/);
        await client.close();
      });

      test('includeDeprecated: false limits the listing, not the execute meta tool', async () => {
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
        const client = await connect(server);

        const { tools } = await client.listTools();
        assert.notEqual(
          tools.some((t) => t.name === 'old'),
          true,
        );
        const result = await client.callTool({ name: 'graphql_execute', arguments: { query: '{ old }' } });
        const { isError, data } = parseResult(result);
        assert.equal(isError, false);
        assert.deepEqual(data, { old: 'still' });
        await client.close();
      });

      test('metaTools rules override the server rules when given explicitly', async () => {
        const { schema, root } = makeTodoSchema();
        const server = createMcpServer({
          schema,
          executor: createLocalExecutor(schema, { rootValue: root }),
          // No generated tools at all — the meta tools are the whole surface.
          includeQueries: false,
          includeMutations: false,
          metaTools: { tools: ['execute'], prefix: 'gql_', include: ['todos'] },
        });
        const client = await connect(server);

        const { tools } = await client.listTools();
        assert.deepEqual(
          tools.map((t) => t.name),
          ['gql_execute'],
        );

        const ok = await client.callTool({
          name: 'gql_execute',
          arguments: { query: '{ todos { id } }' },
        });
        assert.equal(parseResult(ok).isError, false);

        const denied = (await client.callTool({
          name: 'gql_execute',
          arguments: { query: '{ todo(id: "todo-1") { id } }' },
        })) as TextResult;
        assert.equal(denied.isError, true);
        assert.match(denied.content[0].text, /Not permitted: `todo`/);
        await client.close();
      });

      test('a custom tool overrides a meta tool by name', async () => {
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
        assert.equal(tools.find((t) => t.name === 'graphql_search')?.description, 'Overridden search');
        await client.close();
      });

      test('metaTools sees the extended schema', async () => {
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

        const result = (await client.callTool({
          name: 'graphql_introspect',
          arguments: {},
        })) as TextResult;
        assert.match(result.content[0].text, /usageGuide: String!/);
        await client.close();
      });

      test('per-call context is threaded into the executor', async () => {
        const { schema } = makeTodoSchema();
        let seenContext: unknown;
        const server = createMcpServer({
          schema,
          context: { userId: 'ctx-user' },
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
    });

    describe('truncated results point at the paging argument', () => {
      const schema = buildSchema('type Query { feed(first: Int, after: String): [String!]! }');
      const root = { feed: () => Array.from({ length: 200 }, (_, i) => `item-${i}`) };

      test('the truncation note names the argument to page with', async () => {
        const server = createMcpServer({
          schema,
          executor: createLocalExecutor(schema, { rootValue: root }),
          maxChars: 200,
        });
        const client = await connect(server);
        const body = ((await client.callTool({ name: 'feed', arguments: {} })) as TextResult).content[0].text;
        // Without this, an agent told only "truncated" can do nothing but re-run
        // the identical call and get the identical oversized page.
        const { truncated } = JSON.parse(body) as { truncated: { totalItems: number; advice: string } };
        assert.equal(truncated.totalItems, 200);
        assert.match(truncated.advice, /pass `first` to cap the page size, then `after`/);
        await client.close();
      });

      test('a result that fits carries no note at all', async () => {
        const server = createMcpServer({
          schema,
          executor: createLocalExecutor(schema, { rootValue: root }),
        });
        const client = await connect(server);
        const body = ((await client.callTool({ name: 'feed', arguments: {} })) as TextResult).content[0].text;
        assert.doesNotMatch(body, /truncated|paginates/);
        await client.close();
      });

      test('a field with no paging arguments keeps the plain advice', async () => {
        const { schema: todoSchema, root: todoRoot } = makeTodoSchema();
        const server = createMcpServer({
          schema: todoSchema,
          executor: createLocalExecutor(todoSchema, { rootValue: todoRoot }),
          maxChars: 120,
        });
        const client = await connect(server);
        const body = ((await client.callTool({ name: 'todos', arguments: {} })) as TextResult).content[0].text;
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
      test('a no-argument tool is callable with no arguments at all', async () => {
        const client = await connect(server());
        const result = parseResult(await client.callTool({ name: 'schedule' }));
        assert.notEqual(result.isError, true, JSON.stringify(result));
        assert.deepEqual(result.data, { schedule: null });
      });

      test('so is a tool whose arguments are all optional', async () => {
        const client = await connect(server());
        const result = parseResult(await client.callTool({ name: 'tasks' }));
        assert.notEqual(result.isError, true, JSON.stringify(result));
        assert.deepEqual(result.data, { tasks: null });
      });

      test('arguments that are sent still reach the operation', async () => {
        const client = await connect(server());
        const result = parseResult(await client.callTool({ name: 'tasks', arguments: { limit: 3 } }));
        assert.notEqual(result.isError, true, JSON.stringify(result));
      });

      test('a request that is not a tool call passes through untouched', async () => {
        const client = await connect(server());
        const { tools } = await client.listTools();
        assert.deepEqual(tools.map((tool) => tool.name).sort(), ['schedule', 'tasks']);
      });

      // `prompts/get` had the same shape of bug under SDK 1: a prompt registered
      // with an empty argument schema was uncallable by a client that sent nothing.
      test('a prompt with an empty argument schema is gettable with no arguments at all', async () => {
        const mcp = server();
        mcp.registerPrompt('triage', { title: 'Triage', description: 'How to triage a task.', argsSchema: {} }, () => ({
          messages: [{ role: 'user', content: { type: 'text', text: 'Triage it.' } }],
        }));
        const client = await connect(mcp);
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

      test("a flat argument reaches the executor in the operation's shape", async () => {
        const { server, seen } = spied(flatten);
        const client = await connect(server);
        const tools = await client.listTools();
        // The advertised schema is the flat one, and it is also what the pre-call
        // guard checks — the two are the same object by construction.
        assert.deepEqual(Object.keys(tools.tools[0].inputSchema.properties ?? {}), ['id']);

        await client.callTool({ name: 'tasks', arguments: { id: 't1' } });
        assert.deepEqual(seen[0].variables, { where: { id: { eq: 't1' } } });
        await client.close();
      });

      test('without a mapper the pluck is unchanged', async () => {
        const { server, seen } = spied();
        const client = await connect(server);
        await client.callTool({ name: 'tasks', arguments: { limit: 5 } });
        assert.deepEqual(seen[0].variables, { limit: 5 });
        await client.close();
      });

      test('an async mapper is awaited and sees `extra`', async () => {
        const { server, seen } = spied({
          decorate: () => ({
            inputSchema: { id: z.string() },
            description: 'Fetch one task by id.',
            mapArgs: async (args: Record<string, unknown>, extra: unknown) => {
              assert.ok(extra && typeof extra === 'object', 'the mapper got no `extra`');
              return { where: { id: { eq: args.id } }, limit: 1 };
            },
          }),
        });
        const client = await connect(server);
        await client.callTool({ name: 'tasks', arguments: { id: 't2' } });
        assert.deepEqual(seen[0].variables, { where: { id: { eq: 't2' } }, limit: 1 });
        await client.close();
      });

      test('an undefined value is still dropped rather than sent', async () => {
        const { server, seen } = spied({
          decorate: () => ({
            inputSchema: { id: z.string().optional() },
            description: 'Fetch tasks.',
            mapArgs: (args: Record<string, unknown>) => ({ where: undefined, limit: args.id ? 1 : 2 }),
          }),
        });
        const client = await connect(server);
        await client.callTool({ name: 'tasks', arguments: {} });
        assert.deepEqual(seen[0].variables, { limit: 2 });
        await client.close();
      });

      test('a throwing mapper answers in the JSON envelope as BAD_INPUT', async () => {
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
        const result = parseResult(await client.callTool({ name: 'tasks', arguments: { id: 'x' } }));
        assert.equal(result.isError, true);
        const [error] = result.errors as Array<{ message: string; extensions: { code: string } }>;
        assert.equal(error.extensions.code, 'BAD_INPUT');
        assert.match(error.message, /not a slug/);
        await client.close();
      });

      test('a key the operation does not declare is a BAD_TOOL_CONFIG, not a silent drop', async () => {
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
        const result = parseResult(await client.callTool({ name: 'tasks', arguments: { id: 'x' } }));
        assert.equal(result.isError, true);
        const [error] = result.errors as Array<{ message: string; extensions: { code: string } }>;
        assert.equal(error.extensions.code, 'BAD_TOOL_CONFIG');
        assert.match(error.message, /'tasks'/);
        assert.match(error.message, /'filter'/);
        // It has to say retrying won't help, or an agent loops on its own arguments.
        assert.match(error.message, /will not help/);
        await client.close();
      });

      test('the guard still rejects a key the replaced schema does not advertise', async () => {
        const { server } = spied(flatten);
        const client = await connect(server);
        const result = parseResult(await client.callTool({ name: 'tasks', arguments: { id: 'x', where: {} } }));
        assert.equal(result.isError, true);
        const [error] = result.errors as Array<{ extensions: { code: string } }>;
        assert.equal(error.extensions.code, 'BAD_INPUT');
        await client.close();
      });

      test('a mapper is refused without a description to go with the new schema', () => {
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

      test('a hand-built descriptor carries a mapper through registerGraphqlTools', async () => {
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

      test('a mapper that keeps the advertised shape needs no description', () => {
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

      // The whole reason the hook runs where it does. The SDK refuses to register a
      // capability once a transport is attached, so a prompt added after `connect`
      // answers `prompts/get` while the capabilities told the client there were none —
      // and a client that reads capabilities never asks.
      test('a prompt registered in the hook is advertised in the capabilities', async () => {
        const client = await connect(factory(addPrompt)());
        assert.ok(client.getServerCapabilities()?.prompts, 'prompts capability was not advertised');
      });

      test('and the client can fetch it', async () => {
        const client = await connect(factory(addPrompt)());
        const { prompts } = await client.listPrompts();
        assert.deepEqual(
          prompts.map((prompt) => prompt.name),
          ['triage'],
        );
      });

      test('the hook runs once per server the factory mints', async () => {
        let calls = 0;
        const build = factory((server) => {
          calls += 1;
          addPrompt(server);
        });
        const first = await connect(build());
        const second = await connect(build());
        assert.equal(calls, 2);
        assert.equal((await first.listPrompts()).prompts.length, 1);
        assert.equal((await second.listPrompts()).prompts.length, 1);
      });

      const registerTool = (server: McpServer, name: string) =>
        server.registerTool(name, { description: 'A hand-registered tool.' }, () => ({
          content: [{ type: 'text' as const, text: 'ok' }],
        }));

      const names = async (client: Client) => (await client.listTools()).tools.map((tool) => tool.name).sort();

      test('a tool registered in the hook is listed alongside the generated ones', async () => {
        const client = await connect(factory((server) => registerTool(server, 'ping'))());
        assert.deepEqual(await names(client), ['ping', 'tasks']);
      });

      test('a hook that throws names itself', () => {
        assert.throws(
          () =>
            factory(() => {
              throw new Error('no such prompt file');
            })(),
          /decorateServer/,
        );
      });

      test('and keeps the original as its cause', () => {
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
      test('a hook that returns a promise is refused', () => {
        assert.throws(() => factory((() => Promise.resolve()) as () => void)(), /synchronous/);
      });
    });

    describe('tool definitions stay small for a schema that filters through relations', () => {
      // The shape a generated CRUD API has: each table filters by its relations, and
      // those filter back. Written out at every route rather than shared, one such
      // `where` rendered at 2.8 MB and a seventeen-tool listing at 18 MB — past what
      // any model will read, and it arrives before a single call can be made.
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

      test('the whole listing is something a client can actually read', async () => {
        const client = await connect(
          createMcpServer({ schema, executor: createLocalExecutor(schema), name: 't', version: '0' }),
        );
        const { tools } = await client.listTools();
        const size = JSON.stringify(tools).length;
        // The bound is the order of magnitude, not the byte: four tables render at
        // ~7.8 kB shared and ~45 kB written out, and the gap widens with every table
        // a real schema adds.
        assert.ok(size < 20_000, `tools/list rendered ${size} bytes`);
      });

      test('and the relation filters are still there to be used', async () => {
        const client = await connect(
          createMcpServer({ schema, executor: createLocalExecutor(schema), name: 't', version: '0' }),
        );
        const { tools } = await client.listTools();
        // The whole document, not just `properties`: sharing an input type is the
        // point of the fix, and where the shared copy lands is a zod-version
        // detail — v3 inlines the first occurrence under `properties`, v4 hoists it
        // into `definitions` and leaves a `$ref` behind. Either way the relation
        // filters have to be reachable from the schema a client is handed.
        const advertised = JSON.stringify(tools.find((tool) => tool.name === 'tasks')?.inputSchema);
        assert.ok(advertised.includes('runs'));
        assert.ok(advertised.includes('triggers'));
      });

      test('a shared filter is named after its GraphQL type, not by position', async () => {
        const client = await connect(
          createMcpServer({ schema, executor: createLocalExecutor(schema), name: 't', version: '0' }),
        );
        const { tools } = await client.listTools();
        const advertised = tools.find((tool) => tool.name === 'tasks')?.inputSchema as Record<string, unknown>;
        // The fallback name for a hoisted anonymous schema is its position, which
        // carries nothing: an agent reading a `where` argument has to resolve
        // `#/definitions/__schema7` by hand, fifteen times, with nothing to anchor
        // any of it to. The GraphQL type name is the meaning, and we have it.
        assert.doesNotMatch(JSON.stringify(advertised), /__schema\d/);
        // Where a shared type lands is a zod-version detail — v3 inlines it, v4
        // hoists it — so assert on the entries that exist rather than on there
        // being any. Every one has to be a type the SDL declares.
        const declared = ['StringFilter', 'TaskFilters', 'RunFilters', 'StepFilters', 'TriggerFilters'];
        const hoisted = (advertised.definitions ?? advertised.$defs ?? {}) as Record<string, unknown>;
        for (const name of Object.keys(hoisted)) {
          assert.ok(declared.includes(name), `definitions.${name} is not a GraphQL type name`);
        }
      });
    });

    describe('a filter type reused across columns is rendered once', () => {
      // The other half of the size story, and the half the cyclic schema above
      // cannot catch. `StringFilter` has no self-reference, so nothing about it
      // *forces* a render to share it — the v3 converter did anyway, by pointing
      // every repeat at the first occurrence, while v4 hoists only what it must and
      // wrote the type out at all ten columns. Ten columns across six tables is an
      // ordinary generated CRUD API, and that path rendered its listing at 275 kB
      // against v3's 149 kB. Naming each input type (see `withName`) is what makes
      // v4 hoist it too; this test is the guard on that not drifting back.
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

      test('the shared type appears once however many columns reference it', async () => {
        const client = await connect(
          createMcpServer({ schema, executor: createLocalExecutor(schema), name: 't', version: '0' }),
        );
        const { tools } = await client.listTools();
        const advertised = JSON.stringify(tools[0]?.inputSchema);
        // `startsWith` belongs to `StringFilter` alone, so counting it counts how
        // many times the type was written out. Where the single copy lives is a
        // zod-version detail — inline plus back-references on v3, a named
        // `definitions` entry on v4 — but there has to be exactly one.
        const expansions = advertised.split('"startsWith"').length - 1;
        assert.equal(expansions, 1, `StringFilter was written out ${expansions} times`);
        // The size that follows from it. Both majors land near 1.3 kB; the path
        // that expanded per column took the same document to 3.4 kB, and the gap
        // multiplies with every column and table a real schema adds.
        assert.ok(advertised.length < 2_000, `one filter argument rendered ${advertised.length} bytes`);
        await client.close();
      });

      test("nullBranches: 'never' cuts the listing further, end to end", async () => {
        // Sharing the type was the first half; not stating optionality twice is the
        // second. On a filter-per-column schema the null branches are most of what
        // is left, and one of them — `anyOf: [{$ref}, {type: null}]` — has no legal
        // draft-07 rendering at all, so a downstream consumer can neither keep it
        // nor collapse it.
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

        const withBranches = await listing({});
        const without = await listing({ nullBranches: 'never' });
        assert.match(withBranches, /"null"/);
        assert.doesNotMatch(without, /"null"/);
        assert.ok(
          without.length < withBranches.length * 0.85,
          `expected a real cut, got ${withBranches.length} → ${without.length}`,
        );
      });
    });

    describe('servers from one factory share nothing mutable', () => {
      test('two servers from one factory list identically', async () => {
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

      test('a tool added to one server does not reach its siblings', async () => {
        const { schema, root } = makeTodoSchema();
        const factory = createServerFactory({
          schema,
          executor: createLocalExecutor(schema, { rootValue: root }),
        });
        const mutated = factory();
        const client = await connect(mutated);
        assert.notEqual(
          (await client.listTools()).tools.some((t) => t.name === 'late'),
          true,
        );

        mutated.registerTool('late', { description: 'registered after the first listing' }, () => ({
          content: [{ type: 'text' as const, text: 'ok' }],
        }));

        // The server that changed reports the new tool...
        assert.ok((await client.listTools()).tools.some((t) => t.name === 'late'));
        // ...and a sibling that never had it does not inherit a stale listing.
        const sibling = await connect(factory());
        assert.notEqual(
          (await sibling.listTools()).tools.some((t) => t.name === 'late'),
          true,
        );
        await client.close();
        await sibling.close();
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

      test('include and exclude choose tools by their final name', async () => {
        const { schema } = makeTodoSchema();
        const factory = createServerFactory({ schema });
        assert.deepEqual(await names(factory(undefined, { include: ['todo', 'todos', 'create_todo'] })), [
          'create_todo',
          'todo',
          'todos',
        ]);
        assert.deepEqual(await names(factory(undefined, { exclude: new Set(['create_todo', 'set_completed']) })), [
          'todo',
          'todos',
        ]);
        assert.deepEqual(await names(factory(undefined, { include: ['todos', 'todo'], exclude: ['todo'] })), ['todos']);
      });

      test('an empty include offers no tools at all', async () => {
        const { schema } = makeTodoSchema();
        const client = await connect(createServerFactory({ schema })(undefined, { include: [] }));
        // The SDK declares the tools capability on the first registered tool, so a server with none says it has none.
        assert.equal(client.getServerCapabilities()?.tools, undefined);
        await client.close();
      });

      test('a selection reaches custom, meta and operation tools, which field rules cannot', async () => {
        const { schema } = makeTodoSchema();
        const factory = createServerFactory({
          schema,
          metaTools: { tools: ['search'] },
          operations: [TODO_OPERATIONS, TODO_FRAGMENTS],
          tools: [{ name: 'ping', description: 'Answers pong.', handler: () => ({ content: [] }) }],
        });
        const left = ['ping', 'graphql_search', 'list_todos'];
        const every = await names(factory());
        assert.deepEqual(
          left.filter((name) => every.includes(name)),
          left,
        );
        assert.deepEqual(
          await names(factory(undefined, { exclude: left })),
          every.filter((name) => !left.includes(name)),
        );
      });

      test('a call to a tool left out is answered as one to a tool that does not exist', async () => {
        const { schema, root } = makeTodoSchema();
        const factory = createServerFactory({ schema, executor: createLocalExecutor(schema, { rootValue: root }) });
        const client = await connect(factory(undefined, { exclude: ['todos'] }));
        await assert.rejects(client.callTool({ name: 'todos', arguments: {} }), /not found/);
        await client.close();
      });

      test('servers offering different tools are never handed each other’s listing', async () => {
        const { schema } = makeTodoSchema();
        const factory = createServerFactory({ schema });
        // Narrowed first, so a listing shared across the factory would leak it into the full one.
        assert.deepEqual(await names(factory(undefined, { include: ['todos'] })), ['todos']);
        assert.deepEqual(await names(factory()), ['create_todo', 'set_completed', 'todo', 'todos']);
        assert.deepEqual(await names(factory(undefined, { include: ['todos'] })), ['todos']);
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
        const result = (await client.callTool({ name: 'tasks', arguments: args })) as TextResult;
        await client.close();
        const text = result.content[0].text;
        return {
          isError: result.isError,
          text,
          errors: (JSON.parse(text).errors ?? []) as InputError[],
        };
      }

      const malformed: Array<[string, Record<string, unknown>]> = [
        ['a wrong scalar type', { limit: 'ten' }],
        ['an unknown key', { limit: 1, order: 'asc' }],
        ['a bad enum member', { filter: { title: 't', priority: 'URGENT' } }],
        ['a missing required subfield', { filter: { title: 't', steps: [{ name: 'a' }] } }],
      ];

      for (const [label, args] of malformed) {
        test(`${label} comes back as parseable JSON`, async () => {
          const { isError, errors } = await callTasks(args);
          assert.equal(isError, true);
          assert.ok(errors.length >= 1);
          for (const error of errors) {
            assert.equal(error.extensions?.code, 'BAD_INPUT');
            assert.equal(typeof error.message, 'string');
          }
        });
      }

      test('the error names the argument, however deep it is', async () => {
        const { errors } = await callTasks({ filter: { title: 't', steps: [{ name: 'a' }] } });
        assert.match(errors[0].message, /filter\.steps\[0\]\.order/);
      });

      test('every problem is reported, not just the first', async () => {
        // The SDK's message carries one issue; an agent correcting one argument at a
        // time needs a round trip per mistake.
        const { errors } = await callTasks({ limit: 'ten', filter: { priority: 'URGENT' } });
        assert.ok(errors.length >= 2, `expected several errors, got ${errors.length}`);
        assert.ok(errors.some((error) => /limit/.test(error.message)));
        assert.ok(errors.some((error) => /priority/.test(error.message)));
      });

      test('a well-formed call is untouched', async () => {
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
        assert.equal(parseResult(result).isError, false);
        assert.deepEqual(seen, [
          { limit: 2, filter: { title: 't', priority: 'LOW', steps: [{ name: 'a', order: 1 }] } },
        ]);
        await client.close();
      });

      test('a custom tool is checked the same way, and a no-argument one still runs', async () => {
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
        const client = await connect(server);

        const pong = (await client.callTool({ name: 'ping', arguments: {} })) as TextResult;
        assert.equal(pong.content[0].text, 'pong');

        const bad = (await client.callTool({
          name: 'echo',
          arguments: { count: 'two' },
        })) as TextResult;
        assert.equal(bad.isError, true);
        assert.equal((JSON.parse(bad.content[0].text).errors as InputError[])[0].extensions?.code, 'BAD_INPUT');
        await client.close();
      });

      test('an unknown tool is still the SDK’s answer to give', async () => {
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

      test('curated tools stand alongside the generated ones', async () => {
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

      test('include: [] leaves only the curated surface', async () => {
        // The headline shape of #21's zero-failure arm: nothing generated, only
        // documents someone wrote on purpose.
        const client = await connect(curated({ include: [], includeMutations: false }));
        const { tools } = await client.listTools();
        assert.deepEqual(tools.map((t) => t.name).sort(), ['add_todo', 'list_todos', 'one_todo']);
        await client.close();
      });

      test('an operation runs end to end, sending its variables', async () => {
        const client = await connect(curated());
        const result = parseResult(await client.callTool({ name: 'one_todo', arguments: { id: 'todo-1' } }));
        const data = result.data as { todo: { id: string; description: string } };
        assert.equal(data.todo.id, 'todo-1');
        // The hand-written selection, and only it: `completed` is spread in, and
        // `createdBy` — which the generated tool would have descended into — is not.
        assert.deepEqual(Object.keys(data.todo).sort(), ['completed', 'description', 'id']);
        await client.close();
      });

      test('a curated tool replaces the generated one of the same name, keeping its slot', async () => {
        const { schema, root } = makeTodoSchema();
        const generatedOrder = (await (async () => {
          const client = await connect(
            createMcpServer({ schema, executor: createLocalExecutor(schema, { rootValue: root }) }),
          );
          const names = (await client.listTools()).tools.map((t) => t.name);
          await client.close();
          return names;
        })()) as string[];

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
        assert.deepEqual(
          tools.map((t) => t.name),
          generatedOrder,
        );
        assert.match(tools.find((t) => t.name === 'todos')?.description ?? '', /Only the open ones/);
        await client.close();
      });

      test('a malformed argument comes back in the JSON envelope, not as -32602', async () => {
        // Proves an operation descriptor lands in `validators` like a generated one:
        // the guard answers above the handler, so one server shows one error shape.
        const client = await connect(curated());
        const result = parseResult(await client.callTool({ name: 'one_todo', arguments: { id: 42 } }));
        assert.equal(result.isError, true);
        const [error] = result.errors as Array<{ extensions: { code: string } }>;
        assert.equal(error.extensions.code, 'BAD_INPUT');
        await client.close();
      });

      test('a two-root-field operation returns both under data, unwrapped by nothing', async () => {
        // The counter-result from #21: a bulk read is a natural multi-root-field
        // operation. One result shape everywhere means the agent pays one hop.
        const client = await connect(
          curated({
            operations: [`query board { open: todos(status: OPEN) { id } all: todos { id } }`],
          }),
        );
        const result = parseResult(await client.callTool({ name: 'board', arguments: {} }));
        const data = result.data as { open: unknown[]; all: unknown[] };
        assert.equal(data.open.length, 1);
        assert.equal(data.all.length, 2);
        await client.close();
      });

      test('operations and metaTools coexist, and execute still enforces include', async () => {
        const client = await connect(curated({ include: ['todos'], includeMutations: false, metaTools: true }));
        const { tools } = await client.listTools();
        const names = tools.map((t) => t.name);
        assert.ok(names.includes('list_todos'), 'the curated tool is missing');
        assert.ok(names.includes('graphql_execute'), 'the meta tools are missing');
        const denied = (await client.callTool({
          name: 'graphql_execute',
          arguments: { query: '{ todo(id: "todo-1") { id } }' },
        })) as TextResult;
        assert.equal(denied.isError, true);
        assert.match(denied.content[0].text, /todo/);
        await client.close();
      });

      test('a document that does not validate is a boot failure, not a call failure', async () => {
        assert.throws(
          () => curated({ operations: ['query listTodos { todos { titel } }'] }),
          /failed to validate against the schema/,
        );
      });

      test('an operation may select a field only `extend` added', async () => {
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
        const result = parseResult(await client.callTool({ name: 'how_many', arguments: {} }));
        assert.deepEqual(result.data, { todoCount: 2 });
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

      test('installs extensions on every server it mints, around generated tools', async () => {
        const { schema, root } = makeTodoSchema();
        const calls: string[] = [];
        const factory = createMcpServerFactory({
          schema,
          executor: createLocalExecutor(schema, { rootValue: root }),
          extensions: [audit(calls)],
        });
        const client = await connectEra(createMcpHttpHandler(factory));
        const extensions = (client.getServerCapabilities() as { extensions?: Record<string, unknown> }).extensions;
        assert.ok(extensions?.['com.example/audit']);
        const result = parseResult(await client.callTool({ name: 'todos', arguments: {} }));
        assert.equal(result.isError, false);
        assert.deepEqual(calls, ['todos']);
        await client.close();
      });

      test('scopes each server from the request it answers', async () => {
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
            context: { user: request.requestInfo?.headers.get('x-user') },
            selection: { include: ['todos'] },
          }),
        );
        const client = await connectEra(createMcpHttpHandler(factory), { headers: { 'x-user': 'u3' } });
        assert.deepEqual(
          (await client.listTools()).tools.map((tool) => tool.name),
          ['todos'],
        );
        await client.callTool({ name: 'todos', arguments: {} });
        assert.deepEqual(seen, [{ user: 'u3' }]);
        await client.close();
      });

      test('a plain server factory refuses extensions rather than dropping them', () => {
        const { schema } = makeTodoSchema();
        assert.throws(() => createServerFactory({ schema, extensions: [audit([])] }), /cannot install extensions/);
      });
    });
  });
}
