/**
 * Exercises createHttpHandler against a real Node HTTP server (no Express), with the SDK's client on both protocol
 * eras — the same "side-by-side" path a host app uses, minus the framework. A tiny handler parses the JSON body onto
 * `req.body` exactly as `express.json()` would, and the SDK reads the request stream itself when `req.body` is absent,
 * which a suite here pins down.
 */

import assert from 'node:assert/strict';
import { after, before, describe, type TestContext, test } from 'node:test';
import type { McpExtension } from '@cubicecho/mcp-host';
import { BOTH_ERAS } from '@cubicecho/mcp-host/testing';
import type { Client } from '@modelcontextprotocol/client';
import { isErrorOf, listenOn, makeTodoSchema, overHttp, payloadOf, TODO_TOOL_NAMES } from '../core/fixtures.test.ts';
import { createLocalExecutor } from '../runtime/executor.ts';
import { createMcpServer, createServerFactory } from '../runtime/server.ts';
import { createHttpHandler, type McpHttpHandler, type McpHttpRequest } from './http.ts';

/** Hosts an MCP HTTP handler on an ephemeral port; returns the base URL + closer. */
async function host(handler: McpHttpHandler): Promise<{ url: URL; close: () => void }> {
  const { origin, close } = await listenOn((req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      (req as McpHttpRequest).body = raw ? JSON.parse(raw) : undefined;
      void handler(req as McpHttpRequest, res);
    });
  });
  return { url: new URL(`${origin}/mcp`), close };
}

/** The same host, with no body parser at all — `req.body` is never set. */
async function hostRaw(handler: McpHttpHandler): Promise<{ url: URL; close: () => void }> {
  const { origin, close } = await listenOn((req, res) => {
    void handler(req as McpHttpRequest, res);
  });
  return { url: new URL(`${origin}/mcp`), close };
}

for (const [era, connectEra] of BOTH_ERAS) {
  describe(era, () => {
    /**
     * Connects a client to a hosted handler.
     *
     * @param url - Where the handler is hosted.
     * @param headers - Headers sent on every request.
     * @returns The connected client.
     */
    function connect(url: URL, headers?: Record<string, string>): Promise<Client> {
      return connectEra(overHttp(url), { headers });
    }

    /**
     * Connects as a caller with a role.
     *
     * @param url - Where the handler is hosted.
     * @param role - Sent as `x-role`.
     * @returns The connected client.
     */
    function connectAs(url: URL, role: string): Promise<Client> {
      return connect(url, { 'x-role': role });
    }

    describe('createHttpHandler', () => {
      /**
       * Hosts a todo handler for one test, recording the context of each call.
       *
       * @param t - The test, which closes the server when it ends.
       * @returns Where it is hosted and the contexts its executor saw.
       */
      async function hostRecording(t: TestContext): Promise<{ url: URL; seenContexts: unknown[] }> {
        const seenContexts: unknown[] = [];
        const { schema, root } = makeTodoSchema();
        const localExecutor = createLocalExecutor(schema, { rootValue: root });
        const handler = createHttpHandler({
          schema,
          executor: async (request) => {
            seenContexts.push(request.context);
            return localExecutor(request);
          },
          contextFromRequest: (req) => ({
            auth: req.headers['x-test-user'] ?? null,
            address: req.socket.remoteAddress,
          }),
        });
        const server = await host(handler);
        t.after(() => server.close());
        return { url: server.url, seenContexts };
      }

      test('lists the schema tools over HTTP', async (t) => {
        const { url } = await hostRecording(t);
        const client = await connect(url);

        const { tools } = await client.listTools();

        assert.deepEqual(tools.map((t) => t.name).sort(), TODO_TOOL_NAMES);
        await client.close();
      });

      test('calls a mutation then reads it back over HTTP', async (t) => {
        const { url } = await hostRecording(t);
        const client = await connect(url);

        const created = await client.callTool({
          name: 'create_todo',
          arguments: { input: { userId: 'u9', description: 'via http' } },
        });

        assert.equal(isErrorOf(created), false);

        const readBack = await client.callTool({ name: 'todo', arguments: { id: 'todo-3' } });

        const data = payloadOf(readBack).data;
        assert.equal(data.todo.description, 'via http');
        await client.close();
      });

      // Every argument of `todos` is optional, so a client has nothing to put in
      // `params.arguments` and the MCP schema lets it leave the key out entirely.
      test('answers a call that omits its arguments rather than rejecting it', async (t) => {
        const { url } = await hostRecording(t);
        const client = await connect(url);

        const result = await client.callTool({ name: 'todos' });

        assert.equal(isErrorOf(result), false);
        assert.ok(payloadOf(result).data.todos.length > 0);
        await client.close();
      });

      test('hands contextFromRequest the Node request itself, socket and all', async (t) => {
        const { url, seenContexts } = await hostRecording(t);
        const client = await connect(url);

        await client.callTool({ name: 'todos', arguments: {} });

        // The SDK rebuilds a web Request without the socket; the handler carries the Node one through.
        assert.ok(
          seenContexts.some((ctx) => /127\.0\.0\.1/.test(String((ctx as { address?: string }).address))),
          JSON.stringify(seenContexts),
        );
        await client.close();
      });

      test('derives per-request context from the HTTP request', async (t) => {
        const { url, seenContexts } = await hostRecording(t);
        const client = await connect(url);

        await client.callTool({ name: 'todos', arguments: {} });

        // The executor saw a context built from contextFromRequest (auth header absent ⇒ null).
        assert.ok(seenContexts.some((ctx) => ctx !== undefined && (ctx as { auth: unknown }).auth === null));
        await client.close();
      });
    });

    describe('createHttpHandler with a contextFromRequest that throws', () => {
      let server: { url: URL; close: () => void };

      before(async () => {
        const { schema, root } = makeTodoSchema();
        const handler = createHttpHandler({
          schema,
          metaTools: true,
          executor: createLocalExecutor(schema, { rootValue: root }),
          contextFromRequest: () => {
            throw new Error('missing bearer token');
          },
        });
        server = await host(handler);
      });

      after(() => server.close());

      for (const [tool, args] of [
        ['todos', {}],
        ['graphql_execute', { query: '{ todos { id } }' }],
      ] as const) {
        test(`answers ${tool} with the JSON envelope`, async () => {
          const client = await connect(server.url);

          const result = await client.callTool({ name: tool, arguments: args });

          assert.equal(isErrorOf(result), true);
          assert.deepEqual(payloadOf(result), { errors: [{ message: 'missing bearer token' }] });
          await client.close();
        });
      }
    });

    describe('createHttpHandler with decorateServer', () => {
      // The hook is the only window in which a prompt can declare its capability:
      // the SDK refuses to register one once a transport is attached, and the
      // handler connects each server the moment it is minted. Asserted over real
      // HTTP because that is the path a host app takes.
      let hosted: { url: URL; close: () => void };

      before(async () => {
        const { schema, root } = makeTodoSchema();
        hosted = await host(
          createHttpHandler({
            schema,
            executor: createLocalExecutor(schema, { rootValue: root }),
            decorateServer: (server) =>
              server.registerPrompt(
                'triage',
                { title: 'Triage', description: 'How to triage a todo.', argsSchema: {} },
                () => ({ messages: [{ role: 'user', content: { type: 'text', text: 'Triage it.' } }] }),
              ),
          }),
        );
      });

      after(() => hosted.close());

      test('advertises the prompt capability', async () => {
        const client = await connect(hosted.url);

        assert.ok(client.getServerCapabilities()?.prompts, 'prompts capability was not advertised');
        await client.close();
      });

      test('round-trips the prompt', async () => {
        const client = await connect(hosted.url);

        const { messages } = await client.getPrompt({ name: 'triage' });

        assert.equal(messages.length, 1);
        await client.close();
      });

      test('leaves the generated tools untouched', async () => {
        const client = await connect(hosted.url);

        const { tools } = await client.listTools();

        assert.deepEqual(tools.map((t) => t.name).sort(), TODO_TOOL_NAMES);
        await client.close();
      });
    });

    describe('createHttpHandler without a body parser', () => {
      // The SDK reads the request stream when `req.body` is undefined, so a bare
      // `node:http` server works with no body parser.
      let hosted: { url: URL; close: () => void };

      before(async () => {
        const { schema, root } = makeTodoSchema();
        hosted = await hostRaw(
          createHttpHandler({ schema, executor: createLocalExecutor(schema, { rootValue: root }) }),
        );
      });

      after(() => hosted.close());

      test('answers tools/list with req.body unset', async () => {
        const client = await connect(hosted.url);

        const { tools } = await client.listTools();

        assert.ok(tools.some((tool) => tool.name === 'todos'));
        await client.close();
      });

      test('round-trips a tool call too', async () => {
        const client = await connect(hosted.url);

        const result = await client.callTool({ name: 'todos', arguments: {} });
        const payload = payloadOf(result);

        assert.ok(payload.data.todos.length > 0);
        await client.close();
      });
    });

    describe('createHttpHandler with toolsFor', () => {
      // The case two hosts wrote their own handler for: the tools offered depend on
      // who is calling, and who is calling is only known from the request.
      /**
       * Hosts a handler whose tools depend on the caller's `x-role`, for one test.
       *
       * @param t - The test, which closes the server when it ends.
       * @returns Where it is hosted, the contexts resolved for each POST, and the contexts calls ran with.
       */
      async function hostByRole(t: TestContext): Promise<{ url: URL; resolved: unknown[]; seenByCalls: unknown[] }> {
        const resolved: unknown[] = [];
        const seenByCalls: unknown[] = [];
        const { schema, root } = makeTodoSchema();
        const localExecutor = createLocalExecutor(schema, { rootValue: root });
        const hosted = await host(
          createHttpHandler({
            schema,
            executor: async (request) => {
              seenByCalls.push(request.context);
              return localExecutor(request);
            },
            contextFromRequest: (req) => {
              const context = { role: req.headers['x-role'] };
              if (req.method === 'POST') {
                resolved.push(context);
              }
              return context;
            },
            toolsFor: (_req, context) =>
              (context as { role?: string }).role === 'writer'
                ? undefined
                : { exclude: ['create_todo', 'set_completed'] },
          }),
        );
        t.after(() => hosted.close());
        return { url: hosted.url, resolved, seenByCalls };
      }

      test('lists each caller the tools chosen for it, whoever asked first', async (t) => {
        const { url } = await hostByRole(t);
        const reader = await connectAs(url, 'reader');
        const writer = await connectAs(url, 'writer');

        const readerFirst = await reader.listTools();

        assert.deepEqual(readerFirst.tools.map((t) => t.name).sort(), ['todo', 'todos']);

        const writerAfter = await writer.listTools();

        assert.deepEqual(writerAfter.tools.map((t) => t.name).sort(), TODO_TOOL_NAMES);

        const readerAgain = await reader.listTools();

        assert.deepEqual(readerAgain.tools.map((t) => t.name).sort(), ['todo', 'todos']);
        await reader.close();
        await writer.close();
      });

      test('does not offer a tool left out for a caller to call', async (t) => {
        const { url } = await hostByRole(t);

        const reader = await connectAs(url, 'reader');

        await assert.rejects(
          reader.callTool({ name: 'create_todo', arguments: { input: { description: 'x' } } }),
          /not found/,
        );
        await reader.close();
      });

      test('resolves the context once per request', async (t) => {
        const { url, resolved } = await hostByRole(t);
        const writer = await connectAs(url, 'writer');
        resolved.length = 0;

        await writer.callTool({ name: 'todos', arguments: {} });

        assert.equal(resolved.length, 1);
        await writer.close();
      });

      test('runs the call with the context it resolved for the request', async (t) => {
        const { url, resolved, seenByCalls } = await hostByRole(t);
        const writer = await connectAs(url, 'writer');
        resolved.length = 0;

        await writer.callTool({ name: 'todos', arguments: {} });

        assert.deepEqual(seenByCalls, resolved);
        assert.equal(seenByCalls[0], resolved[0]);
        await writer.close();
      });

      test('runs calls with the contextValue option when there is no contextFromRequest', async (t) => {
        const seenByCalls: unknown[] = [];
        const { schema, root } = makeTodoSchema();
        const localExecutor = createLocalExecutor(schema, { rootValue: root });
        const hosted = await host(
          createHttpHandler({
            schema,
            contextValue: { role: 'fixed' },
            executor: async (request) => {
              seenByCalls.push(request.context);
              return localExecutor(request);
            },
            toolsFor: () => ({ include: ['todos'] }),
          }),
        );
        t.after(() => hosted.close());
        const client = await connectAs(hosted.url, 'reader');
        t.after(() => client.close());

        await client.callTool({ name: 'todos', arguments: {} });

        assert.deepEqual(seenByCalls, [{ role: 'fixed' }]);
      });
    });

    describe('createHttpHandler with serverFor', () => {
      // The other host: a server that differs per caller in more than its tools,
      // here a prompt naming the caller, built by the host and plumbed by the handler.
      let hosted: { url: URL; close: () => void };

      before(async () => {
        const { schema, root } = makeTodoSchema();
        const makeServer = createServerFactory({ schema, executor: createLocalExecutor(schema, { rootValue: root }) });
        hosted = await hostRaw(
          createHttpHandler({
            schema,
            contextFromRequest: (req) => ({ role: req.headers['x-role'] }),
            serverFor: (_req, context) => {
              const { role } = context as { role: string };
              const server = makeServer({
                contextValue: context,
                selection: role === 'writer' ? undefined : { include: ['todos'] },
              });
              server.registerPrompt('whoami', { description: 'Names the caller.' }, () => ({
                messages: [{ role: 'user', content: { type: 'text', text: `You are ${role}.` } }],
              }));
              return server;
            },
            maxBodyBytes: 64 * 1024,
          }),
        );
      });

      after(() => hosted.close());

      test('lists the tools the host’s server was built with', async () => {
        const reader = await connectAs(hosted.url, 'reader');

        const { tools } = await reader.listTools();

        assert.deepEqual(
          tools.map((t) => t.name),
          ['todos'],
        );
        await reader.close();
      });

      test('answers a prompt the host’s server registered', async () => {
        const reader = await connectAs(hosted.url, 'reader');

        const { messages } = await reader.getPrompt({ name: 'whoami' });

        assert.deepEqual(messages[0].content, { type: 'text', text: 'You are reader.' });
        await reader.close();
      });

      test('runs a tool on the host’s server', async () => {
        const reader = await connectAs(hosted.url, 'reader');

        const result = await reader.callTool({ name: 'todos', arguments: {} });

        assert.equal(isErrorOf(result), false);
        await reader.close();
      });

      test('refuses serverFor and extensions together when the handler is made', () => {
        const { schema } = makeTodoSchema();

        assert.throws(
          () => createHttpHandler({ schema, extensions: [audit([])], serverFor: () => createMcpServer({ schema }) }),
          /extensions cannot be combined with serverFor/,
        );
      });

      test('refuses toolsFor and serverFor together when the handler is made', () => {
        const { schema } = makeTodoSchema();

        assert.throws(
          () => createHttpHandler({ schema, toolsFor: () => undefined, serverFor: () => createMcpServer({ schema }) }),
          /toolsFor and serverFor cannot be combined/,
        );
      });
    });

    describe('createHttpHandler with maxBodyBytes', () => {
      let hosted: { url: URL; close: () => void };

      before(async () => {
        const { schema, root } = makeTodoSchema();
        hosted = await hostRaw(
          createHttpHandler({ schema, executor: createLocalExecutor(schema, { rootValue: root }), maxBodyBytes: 1024 }),
        );
      });

      after(() => hosted.close());

      /** POSTs `body` as it is, with the headers a real client sends. */
      function post(body: string, headers: Record<string, string> = {}): Promise<Response> {
        return fetch(hosted.url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
          body,
        });
      }

      test('reads and answers a body under the cap', async () => {
        const client = await connect(hosted.url);

        const result = await client.callTool({ name: 'todos', arguments: {} });

        assert.equal(isErrorOf(result), false);
        await client.close();
      });

      /** A ping padded past the 1,024-byte cap. */
      const overCap = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', params: { pad: 'x'.repeat(2048) } });

      test('refuses a body over the cap with 413', async () => {
        const response = await post(overCap);

        assert.equal(response.status, 413);
      });

      test('answers a body over the cap with a JSON-RPC error', async () => {
        const response = await post(overCap);

        const body = (await response.json()) as { jsonrpc: string; id: null; error: { code: number; message: string } };
        assert.equal(body.jsonrpc, '2.0');
        assert.equal(body.id, null);
        assert.match(body.error.message, /exceed 1024 bytes/);
      });

      test('refuses a body over the cap without a Content-Length too', async () => {
        const chunk = new TextEncoder().encode('x'.repeat(512));
        const stream = new ReadableStream<Uint8Array>({
          // Four chunks of 512 bytes: the cap is crossed partway through the stream.
          start(controller) {
            controller.enqueue(chunk);
            controller.enqueue(chunk);
            controller.enqueue(chunk);
            controller.enqueue(chunk);
            controller.close();
          },
        });

        // `duplex` is required by undici for a streamed body and missing from the DOM types.
        const response = await fetch(hosted.url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
          body: stream,
          duplex: 'half',
        } as RequestInit);

        assert.equal(response.status, 413);
      });

      test('answers a body that is not JSON with a 400 parse error', async () => {
        const response = await post('{not json');

        assert.equal(response.status, 400);
        const body = (await response.json()) as { error: { code: number } };
        assert.equal(body.error.code, -32700);
      });
    });

    describe('createHttpHandler with extensions', () => {
      /**
       * Hosts a todo handler with the audit extension, for one test.
       *
       * @param t - The test, which closes the server when it ends.
       * @returns Where it is hosted and the tools the extension saw called.
       */
      async function hostAudited(t: TestContext): Promise<{ url: URL; calls: string[] }> {
        const calls: string[] = [];
        const { schema, root } = makeTodoSchema();
        const hosted = await host(
          createHttpHandler({
            schema,
            executor: createLocalExecutor(schema, { rootValue: root }),
            extensions: [audit(calls)],
          }),
        );
        t.after(() => hosted.close());
        return { url: hosted.url, calls };
      }

      test('advertises an extension under its id', async (t) => {
        const { url } = await hostAudited(t);
        const client = await connect(url);

        const extensions = (client.getServerCapabilities() as { extensions?: Record<string, unknown> }).extensions;

        assert.deepEqual(extensions?.['com.example/audit'], { kept: 'forever' });
        await client.close();
      });

      test('runs the extension’s tool middleware around a generated tool', async (t) => {
        const { url, calls } = await hostAudited(t);
        const client = await connect(url);

        const result = await client.callTool({ name: 'todos', arguments: {} });

        assert.equal(isErrorOf(result), false);
        assert.deepEqual(calls, ['todos']);
        await client.close();
      });
    });
  });
}

describe('createHttpHandler options', () => {
  test('refuses the removed sessions option rather than ignoring it', () => {
    const { schema } = makeTodoSchema();

    assert.throws(
      () => createHttpHandler({ schema, ...({ sessions: true } as object) }),
      /sessions option was removed in 4\.0/,
    );
  });

  test('carries fetch', async (t) => {
    const { schema } = makeTodoSchema();

    const handler = createHttpHandler({ schema });
    t.after(() => handler.close());

    assert.equal(typeof handler.fetch, 'function');
  });

  test('carries notify', async (t) => {
    const { schema } = makeTodoSchema();

    const handler = createHttpHandler({ schema });
    t.after(() => handler.close());

    assert.ok(handler.notify);
  });

  test('closes cleanly', async () => {
    const { schema } = makeTodoSchema();
    const handler = createHttpHandler({ schema });

    const closing = handler.close();

    await assert.doesNotReject(closing);
  });

  for (const [era, connectEra] of BOTH_ERAS) {
    test(`says which handler to use when a hook that needs the Node request is reached through fetch (${era})`, async () => {
      const { schema } = makeTodoSchema();
      const errors: Error[] = [];
      const handler = createHttpHandler({
        schema,
        contextFromRequest: () => ({}),
        onerror: (error) => errors.push(error),
      });

      await assert.rejects(async () => {
        const client = await connectEra(handler);
        await client.listTools();
      });

      assert.ok(errors.some((error) => /use createFetchHandler/.test(error.message)));
    });
  }
});

/**
 * An extension that advertises a setting and records each tool it wraps.
 *
 * @param calls - Receives the name of every tool called.
 * @returns The extension.
 */
function audit(calls: string[]): McpExtension {
  return {
    id: 'com.example/audit',
    setup(ctx) {
      ctx.capability({ kept: 'forever' });
      ctx.wrapTool(async (call, next) => {
        calls.push(call.name);
        return next();
      });
    },
  };
}
