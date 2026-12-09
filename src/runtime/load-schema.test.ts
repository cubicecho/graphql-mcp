import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { introspectionFromSchema, printSchema } from 'graphql';
import { fakeFetch, makeTodoSchema, TODO_SDL } from '../core/fixtures.test.ts';
import { loadSchema } from './load-schema.ts';

let dir = '';

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'graphql-mcp-load-'));
});

after(() => rmSync(dir, { recursive: true, force: true }));

/**
 * Writes a file into the suite's temporary folder.
 *
 * @param name - The file name.
 * @param text - Its contents.
 * @returns The file's path.
 */
function file(name: string, text: string): string {
  const path = join(dir, name);
  writeFileSync(path, text);
  return path;
}

describe('loadSchema', () => {
  const { schema } = makeTodoSchema();
  const sdl = printSchema(schema);

  test('reads SDL from a file', async () => {
    const loaded = await loadSchema(file('todo.graphql', TODO_SDL));
    assert.equal(printSchema(loaded), sdl);
  });

  test('reads bare introspection JSON from a file', async () => {
    const path = file('bare.json', JSON.stringify(introspectionFromSchema(schema)));

    const loaded = await loadSchema(path);

    assert.equal(printSchema(loaded), sdl);
  });

  test('reads introspection JSON wrapped in `data` from a file', async () => {
    const path = file('wrapped.JSON', JSON.stringify({ data: introspectionFromSchema(schema) }));

    const loaded = await loadSchema(path);

    assert.equal(printSchema(loaded), sdl);
  });

  test('refuses a JSON file with no __schema', async () => {
    await assert.rejects(loadSchema(file('empty.json', '{}')), /gave no introspection result/);
  });

  test("builds the schema from an endpoint's introspection result", async () => {
    const { fetch } = fakeFetch(JSON.stringify({ data: introspectionFromSchema(schema) }));

    const loaded = await loadSchema('https://api.example.com/graphql', { fetch, headers: { authorization: 'x' } });

    assert.equal(printSchema(loaded), sdl);
  });

  test('sends the given headers to the endpoint', async () => {
    const { fetch, seen } = fakeFetch(JSON.stringify({ data: introspectionFromSchema(schema) }));

    await loadSchema('https://api.example.com/graphql', { fetch, headers: { authorization: 'x' } });

    assert.equal(seen[0]?.headers.get('authorization'), 'x');
  });

  test('sends an introspection query to the endpoint', async () => {
    const { fetch, seen } = fakeFetch(JSON.stringify({ data: introspectionFromSchema(schema) }));

    await loadSchema('https://api.example.com/graphql', { fetch, headers: { authorization: 'x' } });

    assert.match((await seen[0]?.text()) ?? '', /__schema/);
  });

  test('accepts a URL object', async () => {
    const { fetch } = fakeFetch(JSON.stringify({ data: introspectionFromSchema(schema) }));

    const loaded = await loadSchema(new URL('http://localhost/graphql'), { fetch });

    assert.equal(printSchema(loaded), sdl);
  });

  test('quotes the endpoint error when introspection is refused', async () => {
    const { fetch } = fakeFetch(JSON.stringify({ errors: [{ message: 'introspection is disabled' }] }));
    await assert.rejects(loadSchema('https://api.example.com/graphql', { fetch }), /introspection is disabled/);
  });

  test('reports a failing status', async () => {
    const { fetch } = fakeFetch('{}', 401);
    await assert.rejects(loadSchema('https://api.example.com/graphql', { fetch }), /responded 401/);
  });

  test('names the endpoint that does not answer within timeoutSeconds', async () => {
    const hanging = ((_url: string, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      })) as typeof fetch;

    const loading = loadSchema('http://localhost/graphql', { fetch: hanging, timeoutSeconds: 0.01 });

    await assert.rejects(
      loading,
      /^Error: graphql-mcp: introspecting http:\/\/localhost\/graphql failed: it did not answer/,
    );
  });

  test('names the endpoint whose answer is not JSON', async () => {
    const { fetch } = fakeFetch('<html>Sign in</html>');

    const loading = loadSchema('http://localhost/graphql', { fetch });

    await assert.rejects(loading, /graphql-mcp: http:\/\/localhost\/graphql did not give JSON/);
  });

  test('names the file that is not JSON', async () => {
    const path = join(dir, 'broken.json');
    writeFileSync(path, '{ not json');

    await assert.rejects(loadSchema(path), new RegExp(`graphql-mcp: ${path} did not give JSON`));
  });

  test('names the file that is not SDL', async () => {
    const path = join(dir, 'broken.graphql');
    writeFileSync(path, 'type {');

    await assert.rejects(loadSchema(path), new RegExp(`graphql-mcp: ${path} is not a schema in SDL`));
  });
});
