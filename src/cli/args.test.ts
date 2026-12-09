import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { CLI_DEFAULTS } from '../core/defaults.ts';
import { type CliConfig, HEADERS_ENV, HEADERS_FILE_ENV, parseCliArgs, parseHeaderLines } from './args.ts';

const ENDPOINT = 'https://api.example.com/graphql';

/**
 * Parses arguments that must ask for a server.
 *
 * @param argv - The arguments.
 * @param env - The environment.
 * @param files - Files the reader may return, by path.
 * @returns The config.
 */
function configOf(argv: string[], env: Record<string, string> = {}, files: Record<string, string> = {}): CliConfig {
  const command = parseCliArgs(argv, env, (path) => {
    const text = files[path];
    if (text === undefined) {
      throw new Error(`no file ${path}`);
    }
    return text;
  });
  assert.equal(command.kind, 'serve');
  return command.config;
}

describe('parseCliArgs', () => {
  test('defaults to the meta surface over stdio, with mutations refused', () => {
    assert.deepEqual(configOf(['--endpoint', ENDPOINT]), {
      endpoint: ENDPOINT,
      schema: undefined,
      headers: {},
      allowMutations: false,
      surface: 'meta',
      transport: 'stdio',
      host: CLI_DEFAULTS.host,
      port: CLI_DEFAULTS.port,
    });
  });

  test('reads every option', () => {
    const config = configOf([
      '--endpoint',
      ENDPOINT,
      '--schema',
      'schema.graphql',
      '--allow-mutations',
      '--surface',
      'both',
      '--transport',
      'http',
      '--port',
      '0',
      '--host',
      '0.0.0.0',
    ]);

    assert.equal(config.schema, 'schema.graphql');
    assert.equal(config.allowMutations, true);
    assert.equal(config.surface, 'both');
    assert.equal(config.transport, 'http');
    assert.equal(config.port, 0);
    assert.equal(config.host, '0.0.0.0');
  });

  test('asks for the usage with --help or -h', () => {
    assert.deepEqual(parseCliArgs(['--help'], {}), { kind: 'help' });
    assert.deepEqual(parseCliArgs(['-h'], {}), { kind: 'help' });
  });

  test('requires --endpoint', () => {
    assert.throws(() => parseCliArgs([], {}), /--endpoint is required/);
  });

  test('refuses an unknown option, surface, transport or port', () => {
    assert.throws(() => parseCliArgs(['--endpoint', ENDPOINT, '--nope'], {}), /nope/);
    assert.throws(() => configOf(['--endpoint', ENDPOINT, '--surface', 'all']), /--surface must be one of/);
    assert.throws(() => configOf(['--endpoint', ENDPOINT, '--transport', 'sse']), /--transport must be one of/);
    assert.throws(() => configOf(['--endpoint', ENDPOINT, '--port', 'x']), /--port must be/);
    assert.throws(() => configOf(['--endpoint', ENDPOINT, '--port', '70000']), /--port must be/);
  });

  test('merges headers from the file, the environment and the flags, later winning', () => {
    const config = configOf(
      ['--endpoint', ENDPOINT, '--header', 'X-Flag=1', '--header', 'Authorization: Bearer flag'],
      { [HEADERS_FILE_ENV]: '/secrets/headers', [HEADERS_ENV]: 'x-env=2\nx-file=from-env' },
      { '/secrets/headers': 'authorization=Bearer file\nx-file=1\n' },
    );
    assert.deepEqual(config.headers, {
      authorization: 'Bearer flag',
      'x-file': 'from-env',
      'x-env': '2',
      'x-flag': '1',
    });
  });
});

describe('parseHeaderLines', () => {
  test('splits at the first = or :, keeping the rest of the value', () => {
    assert.deepEqual(parseHeaderLines('a=b=c\nB: x:y\n\n  \nc=', 'test'), { a: 'b=c', b: 'x:y', c: '' });
  });

  test('refuses a line with no separator or no name', () => {
    assert.throws(() => parseHeaderLines('nothing', 'here'), /here: "nothing" is not a header/);
    assert.throws(() => parseHeaderLines('=value', 'here'), /is not a header/);
  });
});
