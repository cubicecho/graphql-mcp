/**
 * Runs the command against a real GraphQL endpoint on an ephemeral port: the schema comes from introspection, every
 * operation goes over HTTP, and the MCP side is served over HTTP to the SDK's client on both protocol eras.
 */

import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, type TestContext, test } from 'node:test';
import { BOTH_ERAS } from '@cubicecho/mcp-host/testing';
import { graphql } from 'graphql';
import { bodyOf, makeTodoSchema } from '../core/fixtures.test.ts';
import { HEADERS_ENV, parseCliArgs } from './args.ts';
import { ExitCode, type RunningServer, runCli, serverOptions, stopWithin } from './serve.ts';

/** A GraphQL endpoint over the todo fixture that records the headers of each request. */
async function upstream(): Promise<{ url: string; headers: http.IncomingHttpHeaders[]; close: () => void }> {
  const { schema, root } = makeTodoSchema();
  const headers: http.IncomingHttpHeaders[] = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', async () => {
      headers.push(req.headers);
      const { query, variables } = JSON.parse(raw) as { query: string; variables?: Record<string, unknown> };
      const result = await graphql({ schema, source: query, variableValues: variables, rootValue: root });
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(result));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  return { url: `http://127.0.0.1:${port}/graphql`, headers, close: () => server.close() };
}

/**
 * A fetch target that sends each of the client's requests to a real HTTP server.
 *
 * @param url - Where MCP is served.
 * @returns The target for `@cubicecho/mcp-host/testing`'s connectors.
 */
function overHttp(url: URL): { fetch(request: Request): Promise<Response> } {
  return {
    fetch: async (request) =>
      fetch(url, {
        method: request.method,
        headers: request.headers,
        body: request.method === 'GET' ? undefined : await request.arrayBuffer(),
        signal: request.signal,
      }),
  };
}

const quiet = { log: () => {} };

/**
 * Starts the command over HTTP on a free port.
 *
 * @param endpoint - The GraphQL endpoint.
 * @param extra - More arguments.
 * @returns The running server.
 */
async function start(endpoint: string, extra: string[] = []): Promise<RunningServer> {
  const argv = ['--endpoint', endpoint, '--transport', 'http', '--port', '0', ...extra];
  const running = await runCli(argv, { [HEADERS_ENV]: 'x-api-key=configured' }, quiet);
  assert.ok(running?.url);
  return running;
}

/**
 * Starts an upstream and the command in front of it, for one test.
 *
 * @param t - The test, which stops both when it ends.
 * @param extra - More arguments for the command.
 * @returns The upstream, with the headers it received, and the command's MCP URL.
 */
async function startFor(
  t: TestContext,
  extra: string[] = [],
): Promise<{ headers: http.IncomingHttpHeaders[]; mcpUrl: URL }> {
  const graphqlServer = await upstream();
  const running = await start(graphqlServer.url, extra);
  t.after(async () => {
    await running.close();
    graphqlServer.close();
  });
  return { headers: graphqlServer.headers, mcpUrl: running.url as URL };
}

for (const [era, connect] of BOTH_ERAS) {
  describe(era, () => {
    describe('graphql-mcp over http, meta surface', () => {
      test('introspects the endpoint with the configured headers and lists only the meta tools', async (t) => {
        const { headers, mcpUrl } = await startFor(t);
        assert.equal(headers[0]?.['x-api-key'], 'configured');
        const client = await connect(overHttp(mcpUrl));
        const { tools } = await client.listTools();
        assert.deepEqual(tools.map((tool) => tool.name).sort(), [
          'graphql_execute',
          'graphql_introspect',
          'graphql_search',
          'graphql_validate',
        ]);
        await client.close();
      });

      test("runs a query at the endpoint, forwarding the caller's Authorization", async (t) => {
        const { headers, mcpUrl } = await startFor(t);
        const client = await connect(overHttp(mcpUrl), { headers: { authorization: 'Bearer caller' } });
        const result = await client.callTool({
          name: 'graphql_execute',
          arguments: { query: '{ todo(id: "todo-1") { description } }' },
        });
        assert.match(bodyOf(result), /write the wrapper/);
        const last = headers.at(-1);
        assert.equal(last?.authorization, 'Bearer caller');
        assert.equal(last?.['x-api-key'], 'configured');
        await client.close();
      });

      test('refuses a mutation', async (t) => {
        const { mcpUrl } = await startFor(t);
        const client = await connect(overHttp(mcpUrl));
        const result = await client.callTool({
          name: 'graphql_execute',
          arguments: { query: 'mutation { setCompleted(id: "todo-1", completed: true) { id } }' },
        });
        assert.equal((result as { isError?: boolean }).isError, true);
        assert.match(bodyOf(result), /mutation/i);
        await client.close();
      });
    });

    describe('graphql-mcp over http, both surfaces with mutations allowed', () => {
      const bothWithMutations = ['--surface', 'both', '--allow-mutations'];

      test('lists generated tools beside the meta tools and runs a mutation', async (t) => {
        const { mcpUrl } = await startFor(t, bothWithMutations);
        const client = await connect(overHttp(mcpUrl));
        const names = (await client.listTools()).tools.map((tool) => tool.name);
        assert.ok(names.includes('create_todo') && names.includes('graphql_execute'));
        const result = await client.callTool({
          name: 'set_completed',
          arguments: { id: 'todo-1', completed: true },
        });
        assert.match(bodyOf(result), /todo-1/);
        await client.close();
      });

      test('answers 404 off the MCP path', async (t) => {
        const { mcpUrl } = await startFor(t, bothWithMutations);
        const response = await fetch(new URL('/other', mcpUrl));
        assert.equal(response.status, 404);
      });
    });
  });
}

describe('runCli', () => {
  test('prints the usage for --help and serves nothing', async () => {
    const logged: string[] = [];
    assert.equal(await runCli(['--help'], {}, { log: (text) => logged.push(text) }), undefined);
    assert.match(logged.join(''), /Usage: graphql-mcp/);
  });

  test('rejects when the endpoint cannot be introspected', async (t) => {
    const failing = http.createServer((_req, res) => res.writeHead(500).end());
    await new Promise<void>((resolve) => failing.listen(0, '127.0.0.1', resolve));
    t.after(() => failing.close());
    const { port } = failing.address() as { port: number };

    await assert.rejects(runCli(['--endpoint', `http://127.0.0.1:${port}/graphql`], {}, quiet), /responded 500/);
  });
});

describe('serverOptions', () => {
  const { schema } = makeTodoSchema();

  test('the generated surface turns the meta tools off and keeps mutations off unless allowed', () => {
    const command = parseCliArgs(['--endpoint', 'http://x/graphql', '--surface', 'generated'], {});
    assert.equal(command.kind, 'serve');
    const options = serverOptions(command.config, schema);
    assert.equal(options.metaTools, false);
    assert.equal(options.includeQueries, true);
    assert.equal(options.includeMutations, false);
  });
});

describe('stopWithin', () => {
  test('reports a clean stop as ok', async () => {
    const code = await stopWithin({ close: async () => {} }, () => {});

    assert.equal(code, ExitCode.Ok);
  });

  test('reports a stop that throws as failed, with the reason', async () => {
    const logged: string[] = [];

    const code = await stopWithin(
      {
        close: async () => {
          throw new Error('socket stuck');
        },
      },
      (text) => logged.push(text),
    );

    assert.equal(code, ExitCode.Failed);
    assert.match(logged.join('\n'), /stopping failed: socket stuck/);
  });

  test('gives up on a stop that hangs', async () => {
    const logged: string[] = [];

    const code = await stopWithin({ close: () => new Promise(() => {}) }, (text) => logged.push(text), 0.01);

    assert.equal(code, ExitCode.Failed);
    assert.match(logged.join('\n'), /did not stop within 0\.01 seconds/);
  });
});
