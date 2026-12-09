/**
 * Runs the command against a real GraphQL endpoint on an ephemeral port: the schema comes from introspection, every
 * operation goes over HTTP, and the MCP side is served over HTTP to the SDK's client on both protocol eras.
 */

import assert from 'node:assert/strict';
import type http from 'node:http';
import { describe, type TestContext, test } from 'node:test';
import { BOTH_ERAS } from '@cubicecho/mcp-host/testing';
import {
  bodyOf,
  graphqlUpstream,
  isErrorOf,
  listenOn,
  makeTodoSchema,
  named,
  overHttp,
  payloadOf,
} from '../core/fixtures.test.ts';
import { HEADERS_ENV, parseCliArgs } from './args.ts';
import { ExitCode, type RunningServer, runCli, serverOptions, stopWithin } from './serve.ts';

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
  const graphqlServer = await graphqlUpstream();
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
      test('introspects the endpoint with the configured headers', async (t) => {
        const { headers } = await startFor(t);

        assert.equal(headers[0]?.['x-api-key'], 'configured');
      });

      test('lists only the meta tools', async (t) => {
        const { mcpUrl } = await startFor(t);
        const client = await connect(overHttp(mcpUrl));
        t.after(() => client.close());

        const { tools } = await client.listTools();

        assert.deepEqual(tools.map((tool) => tool.name).sort(), [
          'graphql_execute',
          'graphql_introspect',
          'graphql_search',
          'graphql_validate',
        ]);
      });

      test('runs a query at the endpoint', async (t) => {
        const { mcpUrl } = await startFor(t);
        const client = await connect(overHttp(mcpUrl));
        t.after(() => client.close());

        const result = await client.callTool({
          name: 'graphql_execute',
          arguments: { query: '{ todo(id: "todo-1") { description } }' },
        });

        assert.match(bodyOf(result), /write the wrapper/);
      });

      test("forwards the caller's Authorization beside the configured headers", async (t) => {
        const { headers, mcpUrl } = await startFor(t);
        const client = await connect(overHttp(mcpUrl), { headers: { authorization: 'Bearer caller' } });
        t.after(() => client.close());

        await client.callTool({
          name: 'graphql_execute',
          arguments: { query: '{ todo(id: "todo-1") { description } }' },
        });

        const last = headers.at(-1);
        assert.equal(last?.authorization, 'Bearer caller');
        assert.equal(last?.['x-api-key'], 'configured');
      });

      test('refuses a mutation', async (t) => {
        const { mcpUrl } = await startFor(t);
        const client = await connect(overHttp(mcpUrl));

        const result = await client.callTool({
          name: 'graphql_execute',
          arguments: { query: 'mutation { setCompleted(id: "todo-1", completed: true) { id } }' },
        });

        assert.equal(isErrorOf(result), true);
        assert.match(bodyOf(result), /mutation/i);
        await client.close();
      });
    });

    describe('graphql-mcp over http with --structured-content', () => {
      const structured = ['--surface', 'generated', '--structured-content'];

      test("lists the result envelope as a generated tool's output schema", async (t) => {
        const { mcpUrl } = await startFor(t, structured);
        const client = await connect(overHttp(mcpUrl));
        t.after(() => client.close());

        const { tools } = await client.listTools();

        assert.deepEqual(Object.keys(named(tools, 'todos').outputSchema?.properties ?? {}), [
          'data',
          'errors',
          'note',
          'truncated',
        ]);
      });

      test('answers a generated tool with structuredContent equal to the text body', async (t) => {
        const { mcpUrl } = await startFor(t, structured);
        const client = await connect(overHttp(mcpUrl));
        t.after(() => client.close());

        const result = await client.callTool({ name: 'todos', arguments: {} });

        assert.equal(isErrorOf(result), false);
        assert.deepEqual(result.structuredContent, payloadOf(result));
      });
    });

    describe('graphql-mcp over http, both surfaces with mutations allowed', () => {
      const bothWithMutations = ['--surface', 'both', '--allow-mutations'];

      test('lists generated tools beside the meta tools', async (t) => {
        const { mcpUrl } = await startFor(t, bothWithMutations);
        const client = await connect(overHttp(mcpUrl));
        t.after(() => client.close());

        const names = (await client.listTools()).tools.map((tool) => tool.name);

        assert.ok(names.includes('create_todo'));
        assert.ok(names.includes('graphql_execute'));
      });

      test('runs a mutation', async (t) => {
        const { mcpUrl } = await startFor(t, bothWithMutations);
        const client = await connect(overHttp(mcpUrl));
        t.after(() => client.close());

        const result = await client.callTool({
          name: 'set_completed',
          arguments: { id: 'todo-1', completed: true },
        });

        assert.match(bodyOf(result), /todo-1/);
      });

      test('attaches no structuredContent without --structured-content', async (t) => {
        const { mcpUrl } = await startFor(t, bothWithMutations);
        const client = await connect(overHttp(mcpUrl));
        t.after(() => client.close());

        const result = await client.callTool({ name: 'todos', arguments: {} });

        assert.equal(result.structuredContent, undefined);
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
  test('serves nothing for --help', async () => {
    const running = await runCli(['--help'], {}, quiet);

    assert.equal(running, undefined);
  });

  test('prints the usage for --help', async () => {
    const logged: string[] = [];

    await runCli(['--help'], {}, { log: (text) => logged.push(text) });

    assert.match(logged.join(''), /Usage: graphql-mcp/);
  });

  test('rejects when the endpoint cannot be introspected', async (t) => {
    const failing = await listenOn((_req, res) => res.writeHead(500).end());
    t.after(() => failing.close());

    await assert.rejects(runCli(['--endpoint', `${failing.origin}/graphql`], {}, quiet), /responded 500/);
  });
});

describe('runCli with --structured-content', () => {
  const SURFACE_ROWS = [
    { surface: 'meta', warns: true },
    { surface: 'generated', warns: false },
    { surface: 'both', warns: false },
  ];

  for (const row of SURFACE_ROWS) {
    test(`${row.warns ? 'warns' : 'does not warn'} that it has no effect on the ${row.surface} surface`, async (t) => {
      const upstream = await graphqlUpstream();
      const logs: string[] = [];
      const argv = ['--endpoint', upstream.url, '--transport', 'http', '--port', '0'];

      const running = await runCli(
        [...argv, '--surface', row.surface, '--structured-content'],
        {},
        {
          log: (text) => logs.push(text),
        },
      );
      t.after(async () => {
        await running?.close();
        upstream.close();
      });

      assert.equal(
        logs.some((text) => text.includes('--structured-content has no effect')),
        row.warns,
      );
    });
  }
});

describe('serverOptions', () => {
  const { schema } = makeTodoSchema();

  const GENERATED_SURFACE = [
    { label: 'turns the meta tools off', option: 'metaTools', expected: false },
    { label: 'keeps queries on', option: 'includeQueries', expected: true },
    { label: 'keeps mutations off unless allowed', option: 'includeMutations', expected: false },
  ] as const;

  for (const { label, option, expected } of GENERATED_SURFACE) {
    test(`${label} on the generated surface: ${option} is ${expected}`, () => {
      const command = parseCliArgs(['--endpoint', 'http://x/graphql', '--surface', 'generated'], {});
      assert.equal(command.kind, 'serve');

      const options = serverOptions(command.config, schema);

      assert.equal(options[option], expected);
    });
  }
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
