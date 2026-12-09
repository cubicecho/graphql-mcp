/**
 * Runs the `graphql-mcp` command as a child process over stdio, the way an MCP client launches it, against a real
 * GraphQL endpoint on an ephemeral port.
 */

import assert from 'node:assert/strict';
import { describe, type TestContext, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { MODERN_PROTOCOL_VERSION, ProtocolEra } from '@cubicecho/mcp-host';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { bodyOf, graphqlUpstream } from '../core/fixtures.test.ts';

const MAIN = fileURLToPath(new URL('./main.ts', import.meta.url));

/** How a client negotiates each protocol era, as `@cubicecho/mcp-host/testing` does over HTTP. */
const ERA_NEGOTIATION = [
  [ProtocolEra.Modern, { pin: MODERN_PROTOCOL_VERSION }],
  [ProtocolEra.Legacy, 'legacy'],
] as const;

describe('graphql-mcp over stdio', () => {
  for (const [era, mode] of ERA_NEGOTIATION) {
    /**
     * Launches the command against a fresh upstream and connects a client to it, closing both when the test ends.
     *
     * @param t - The running test, which closes the client and the upstream after it.
     * @returns The connected client.
     */
    async function launched(t: TestContext): Promise<Client> {
      const upstream = await graphqlUpstream();
      t.after(() => upstream.close());
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: ['--experimental-strip-types', '--no-warnings', MAIN, '--endpoint', upstream.url],
        stderr: 'ignore',
      });
      const client = new Client({ name: 'test', version: '1.0.0' }, { versionNegotiation: { mode } });
      t.after(() => client.close());
      await client.connect(transport);
      return client;
    }

    test(`lists the search tool to a client that launched it (${era})`, async (t) => {
      const client = await launched(t);

      const { tools } = await client.listTools();

      assert.ok(tools.some((tool) => tool.name === 'graphql_search'));
    });

    test(`executes a query against the endpoint for a client that launched it (${era})`, async (t) => {
      const client = await launched(t);

      const result = await client.callTool({
        name: 'graphql_execute',
        arguments: { query: '{ todo(id: "todo-1") { description } }' },
      });

      assert.match(bodyOf(result), /write the wrapper/);
    });
  }
});
