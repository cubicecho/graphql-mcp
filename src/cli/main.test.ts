/**
 * Runs the `graphql-mcp` command as a child process over stdio, the way an MCP client launches it, against a real
 * GraphQL endpoint on an ephemeral port.
 */

import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { MODERN_PROTOCOL_VERSION, ProtocolEra } from '@cubicecho/mcp-host';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { graphql } from 'graphql';
import { bodyOf, makeTodoSchema } from '../core/fixtures.test.ts';

const MAIN = fileURLToPath(new URL('./main.ts', import.meta.url));

/** How a client negotiates each protocol era, as `@cubicecho/mcp-host/testing` does over HTTP. */
const ERA_NEGOTIATION = [
  [ProtocolEra.Modern, { pin: MODERN_PROTOCOL_VERSION }],
  [ProtocolEra.Legacy, 'legacy'],
] as const;

describe('graphql-mcp over stdio', () => {
  for (const [era, mode] of ERA_NEGOTIATION) {
    test(`serves the endpoint to a client that launched it (${era})`, async () => {
      const { schema, root } = makeTodoSchema();
      const server = http.createServer((req, res) => {
        let raw = '';
        req.on('data', (chunk) => {
          raw += chunk;
        });
        req.on('end', async () => {
          const { query } = JSON.parse(raw) as { query: string };
          const result = await graphql({ schema, source: query, rootValue: root });
          res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(result));
        });
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const { port } = server.address() as { port: number };
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: ['--experimental-strip-types', '--no-warnings', MAIN, '--endpoint', `http://127.0.0.1:${port}/graphql`],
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
        server.close();
      }
    });
  }
});
