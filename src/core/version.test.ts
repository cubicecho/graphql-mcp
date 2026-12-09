import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, test } from 'node:test';
import { createMcpHttpHandler, type McpServer } from '@cubicecho/mcp-host';
import { BOTH_ERAS } from '@cubicecho/mcp-host/testing';
import { buildSchema } from 'graphql';
import { createMcpServer } from '../runtime/server.ts';
import { VERSION } from './version.ts';

const require = createRequire(import.meta.url);

describe('VERSION', () => {
  test('matches the version in package.json', () => {
    const pkg = JSON.parse(readFileSync(require.resolve('../../package.json'), 'utf8'));

    assert.equal(VERSION, pkg.version);
  });

  test('is a semver string, not the read-failure fallback', () => {
    assert.match(VERSION, /^\d+\.\d+\.\d+/);
    assert.notEqual(VERSION, '0.0.0');
  });
});

for (const [era, connect] of BOTH_ERAS) {
  /**
   * Connects a client and returns what the server announced about itself.
   *
   * @param server - The server to connect to.
   * @returns The server's name and version, as the client saw them.
   */
  async function announced(server: McpServer) {
    const client = await connect(createMcpHttpHandler(() => server));
    const info = client.getServerVersion();
    await client.close();
    return info;
  }

  describe(`createMcpServer version (${era})`, () => {
    const schema = buildSchema('type Query { a: String }');

    // A hardcoded default kept advertising the shipped version forever once
    // semantic-release started bumping package.json.
    test('advertises the package version to a connected client', async () => {
      const info = await announced(createMcpServer({ schema }));

      assert.equal(info?.version, VERSION);
    });

    test('an explicit version overrides it', async () => {
      const info = await announced(createMcpServer({ schema, version: '9.9.9' }));

      assert.equal(info?.version, '9.9.9');
    });
  });
}
