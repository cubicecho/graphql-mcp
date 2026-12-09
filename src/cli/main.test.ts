/**
 * Runs the `graphql-mcp` command as a child process over stdio, the way an MCP client launches it, against a real
 * GraphQL endpoint on an ephemeral port.
 */

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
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
    test(`serves the endpoint to a client that launched it (${era})`, async () => {
      const upstream = await graphqlUpstream();
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: ['--experimental-strip-types', '--no-warnings', MAIN, '--endpoint', upstream.url],
        stderr: 'ignore',
      });
      const client = new Client({ name: 'test', version: '1.0.0' }, { versionNegotiation: { mode } });
      try {
        await client.connect(transport);
        const { tools } = await client.listTools();
        assert.ok(tools.some((tool) => tool.name === 'graphql_search'));
        const result = await client.callTool({
          name: 'graphql_execute',
          arguments: { query: '{ todo(id: "todo-1") { description } }' },
        });
        assert.match(bodyOf(result), /write the wrapper/);
      } finally {
        await client.close();
        upstream.close();
      }
    });
  }
});
