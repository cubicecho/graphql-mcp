/**
 * Exercises createFetchHandler with no network at all: `@cubicecho/mcp-host/testing` connects the SDK client straight
 * to the handler, on both protocol eras, the way a Worker or Deno host would drive it.
 */

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { BOTH_ERAS } from '@cubicecho/mcp-host/testing';
import type { Client } from '@modelcontextprotocol/client';
import { isErrorOf, makeTodoSchema, payloadOf, TODO_TOOL_NAMES } from '../core/fixtures.test.ts';
import { createLocalExecutor } from '../runtime/executor.ts';
import { createServerFactory } from '../runtime/server.ts';
import { createFetchHandler, type McpFetchHandler } from './fetch.ts';

const BASE = new URL('https://worker.test/mcp');

/** A handler over the todos fixture, with the executor already wired up. */
function todoHandler(options: Partial<Parameters<typeof createFetchHandler>[0]> = {}): McpFetchHandler {
  const { schema, root } = makeTodoSchema();
  return createFetchHandler({
    schema,
    executor: createLocalExecutor(schema, { rootValue: root }),
    ...options,
  });
}

for (const [era, connectEra] of BOTH_ERAS) {
  describe(era, () => {
    /**
     * Connects a client that calls `handler` directly instead of going over a socket.
     *
     * @param handler - The handler under test.
     * @param headers - Headers sent on every request.
     * @returns The connected client.
     */
    function connect(handler: McpFetchHandler, headers?: Record<string, string>): Promise<Client> {
      return connectEra({ fetch: handler }, { headers, url: BASE.href });
    }

    describe('createFetchHandler', () => {
      // Two handlers, one behaviour: the same assertion http.test.ts makes. The hook
      // has to run before the server is connected or the capability is never
      // advertised, and nothing about that is transport-specific.
      /** A handler whose decorateServer hook registers a `triage` prompt. */
      function promptHandler(): McpFetchHandler {
        return todoHandler({
          decorateServer: (server) =>
            server.registerPrompt(
              'triage',
              { title: 'Triage', description: 'How to triage a todo.', argsSchema: {} },
              () => ({ messages: [{ role: 'user', content: { type: 'text', text: 'Triage it.' } }] }),
            ),
        });
      }

      test('advertises a decorateServer prompt', async () => {
        const handler = promptHandler();

        const client = await connect(handler);

        assert.ok(client.getServerCapabilities()?.prompts, 'prompts capability was not advertised');
        await client.close();
        await handler.close();
      });

      test('round-trips a decorateServer prompt', async () => {
        const handler = promptHandler();
        const client = await connect(handler);

        const prompt = await client.getPrompt({ name: 'triage' });

        assert.equal(prompt.messages.length, 1);
        await client.close();
        await handler.close();
      });

      test('lists the schema tools', async () => {
        const handler = todoHandler();
        const client = await connect(handler);

        const { tools } = await client.listTools();

        assert.deepEqual(tools.map((t) => t.name).sort(), TODO_TOOL_NAMES);
        await client.close();
        await handler.close();
      });

      test('runs a tool and returns the JSON envelope', async () => {
        const handler = todoHandler();
        const client = await connect(handler);

        const result = await client.callTool({ name: 'todos', arguments: {} });
        const payload = payloadOf(result);

        assert.ok(payload.data.todos.length > 0);
        await client.close();
        await handler.close();
      });

      test('derives context from the Request', async () => {
        const seen: unknown[] = [];
        const { schema, root } = makeTodoSchema();
        const local = createLocalExecutor(schema, { rootValue: root });
        const handler = createFetchHandler({
          schema,
          executor: async (request) => {
            seen.push(request.context);
            return local(request);
          },
          contextFromRequest: (request) => ({ auth: request.headers.get('x-test-user') }),
        });
        const client = await connect(handler, { 'x-test-user': 'u7' });

        await client.callTool({ name: 'todos', arguments: {} });

        assert.ok(seen.some((ctx) => (ctx as { auth: unknown }).auth === 'u7'));
        await client.close();
        await handler.close();
      });
    });

    describe('createFetchHandler per request', () => {
      // Two handlers, one behaviour: the same hooks http.test.ts drives, minus the socket.
      /**
       * Connects a client sending `role` in `x-role`, straight to `handler`.
       *
       * @param handler - The handler under test.
       * @param role - The caller's role.
       * @returns The connected client.
       */
      function connectAs(handler: McpFetchHandler, role: string): Promise<Client> {
        return connect(handler, { 'x-role': role });
      }

      /** A handler that gives a writer every tool and anyone else only `todos`. */
      function roleHandler(): McpFetchHandler {
        return todoHandler({
          contextFromRequest: (request) => ({ role: request.headers.get('x-role') }),
          toolsFor: (_request, context) =>
            (context as { role: string | null }).role === 'writer' ? undefined : { include: ['todos'] },
        });
      }

      test('lists each caller the tools toolsFor chooses for it', async () => {
        const handler = roleHandler();
        const reader = await connectAs(handler, 'reader');

        const { tools } = await reader.listTools();

        assert.deepEqual(
          tools.map((t) => t.name),
          ['todos'],
        );
        await reader.close();
        await handler.close();
      });

      test('lists every tool to a caller toolsFor leaves unrestricted', async () => {
        const handler = roleHandler();
        const writer = await connectAs(handler, 'writer');

        const { tools } = await writer.listTools();

        assert.equal(tools.length, TODO_TOOL_NAMES.length);
        await writer.close();
        await handler.close();
      });

      test('answers with the server the host built in serverFor', async () => {
        const { schema } = makeTodoSchema();
        const handler = createFetchHandler({
          schema,
          serverFor: () => createServerFactory({ schema, include: ['Query.todos'] })(),
        });

        const client = await connect(handler);

        const { tools } = await client.listTools();

        assert.deepEqual(
          tools.map((t) => t.name),
          ['todos'],
        );
        await client.close();
        await handler.close();
      });

      test('refuses a body larger than maxBodyBytes with 413', async () => {
        const handler = todoHandler({ maxBodyBytes: 1024 });
        const big = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', params: { pad: 'x'.repeat(2048) } });

        const response = await handler(
          new Request(BASE, {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
            body: big,
          }),
        );

        assert.equal(response.status, 413);
        assert.match(((await response.json()) as { error: { message: string } }).error.message, /exceed 1024 bytes/);
        await handler.close();
      });

      test('passes a body under maxBodyBytes on', async () => {
        const handler = todoHandler({ maxBodyBytes: 1024 });
        const client = await connect(handler);

        const result = await client.callTool({ name: 'todos', arguments: {} });

        assert.equal(isErrorOf(result), false);
        await client.close();
        await handler.close();
      });
    });
  });
}

describe('createFetchHandler options', () => {
  test('refuses the removed sessions option rather than ignoring it', () => {
    const make = () => todoHandler({ ...({ sessions: true } as object) });

    assert.throws(make, /sessions option was removed in 4\.0/);
  });
});
