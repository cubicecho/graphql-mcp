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
      structuredContent: false,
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
      '--structured-content',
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
    assert.equal(config.structuredContent, true);
    assert.equal(config.transport, 'http');
    assert.equal(config.port, 0);
    assert.equal(config.host, '0.0.0.0');
  });

  for (const flag of ['--help', '-h']) {
    test(`asks for the usage with ${flag}`, () => {
      const command = parseCliArgs([flag], {});

      assert.deepEqual(command, { kind: 'help' });
    });
  }

  test('requires --endpoint', () => {
    assert.throws(() => parseCliArgs([], {}), /--endpoint is required/);
  });

  const REFUSED = [
    { label: 'an unknown option', argv: ['--nope'], error: /nope/ },
    { label: 'an unknown surface', argv: ['--surface', 'all'], error: /--surface must be one of/ },
    { label: 'an unknown transport', argv: ['--transport', 'sse'], error: /--transport must be one of/ },
    { label: 'a port that is not a number', argv: ['--port', 'x'], error: /--port must be/ },
    { label: 'a port out of range', argv: ['--port', '70000'], error: /--port must be/ },
  ];

  for (const { label, argv, error } of REFUSED) {
    test(`refuses ${label}: ${argv.join(' ')}`, () => {
      const parse = () => parseCliArgs(['--endpoint', ENDPOINT, ...argv], {});

      assert.throws(parse, error);
    });
  }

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

  const REFUSED_LINES = [
    { label: 'no separator', text: 'nothing', error: /here: "nothing" is not a header/ },
    { label: 'no name', text: '=value', error: /is not a header/ },
  ];

  for (const { label, text, error } of REFUSED_LINES) {
    test(`refuses a line with ${label}: ${text}`, () => {
      const parse = () => parseHeaderLines(text, 'here');

      assert.throws(parse, error);
    });
  }
});
