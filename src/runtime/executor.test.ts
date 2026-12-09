import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { fakeFetch, makeTodoSchema } from '../core/fixtures.test.ts';
import { createHttpExecutor, createLocalExecutor } from './executor.ts';

describe('createLocalExecutor', () => {
  test('runs an operation in-process and returns data', async () => {
    const { schema, root } = makeTodoSchema();
    const exec = createLocalExecutor(schema, { rootValue: root });

    const result = await exec({
      query: 'query todo($id: String!) {\n  todo(id: $id) { id description __typename }\n}',
      variables: { id: 'todo-1' },
      operationName: 'todo',
    });

    assert.equal(result.errors, undefined);
    // graphql-js returns null-prototype objects; spread to a plain object to compare.
    assert.deepEqual(
      { ...(result.data?.todo as object) },
      { id: 'todo-1', description: 'write the wrapper', __typename: 'Todo' },
    );
  });

  test('surfaces GraphQL errors in the result', async () => {
    const { schema, root } = makeTodoSchema();
    const exec = createLocalExecutor(schema, { rootValue: root });

    // A missing required variable is a coercion error that `execute` reports.
    const result = await exec({
      query: 'query todo($id: String!) {\n  todo(id: $id) { id __typename }\n}',
      variables: {},
      operationName: 'todo',
    });

    assert.ok(result.errors?.length);
  });

  test('forwards per-call context as the GraphQL contextValue', async () => {
    const { schema } = makeTodoSchema();
    let seen: unknown;
    // A root that reads from context proves the value is threaded through.
    const exec = createLocalExecutor(schema, {
      rootValue: {
        todos: (_args: unknown, ctx: unknown) => {
          seen = ctx;
          return [];
        },
      },
    });

    await exec({
      query: 'query todos {\n  todos { id __typename }\n}',
      variables: {},
      operationName: 'todos',
      context: { userId: 'u1' },
    });

    assert.deepEqual(seen, { userId: 'u1' });
  });
});

describe('createHttpExecutor', () => {
  /**
   * Runs the `ping` operation through an HTTP executor on a fake fetch, with a token in the call context.
   *
   * @returns The executor's result and the requests the fake fetch saw.
   */
  async function postPing() {
    const { fetch, seen } = fakeFetch(JSON.stringify({ data: { ping: 'pong' } }));
    const exec = createHttpExecutor('http://localhost/graphql', {
      fetch,
      headers: (ctx) => ({ authorization: `Bearer ${(ctx as { token: string }).token}` }),
    });
    const result = await exec({
      query: 'query ping { ping }',
      variables: { a: 1 },
      operationName: 'ping',
      context: { token: 'abc' },
    });
    return { result, seen };
  }

  test('returns the parsed JSON of the response', async () => {
    const { result } = await postPing();

    assert.deepEqual(result.data, { ping: 'pong' });
  });

  test('POSTs the operation to the endpoint', async () => {
    const { seen } = await postPing();

    assert.equal(seen[0]?.url, 'http://localhost/graphql');
    assert.deepEqual(await seen[0]?.json(), {
      query: 'query ping { ping }',
      variables: { a: 1 },
      operationName: 'ping',
    });
  });

  test('sends the headers built from the call context', async () => {
    const { seen } = await postPing();

    assert.equal(seen[0]?.headers.get('authorization'), 'Bearer abc');
  });

  test('maps a non-OK HTTP response to a GraphQL error', async () => {
    const { fetch } = fakeFetch('', 502);
    const exec = createHttpExecutor('http://localhost/graphql', { fetch });

    const result = await exec({ query: '', variables: {}, operationName: 'x' });

    assert.match(result.errors?.[0]?.message ?? '', /502 Bad Gateway/);
  });

  for (const body of ['null', '"oops"', '[1]', '{"message":"Unauthorized"}']) {
    test(`reports a 200 body that is not a GraphQL response: ${body}`, async () => {
      const { fetch } = fakeFetch(body);
      const exec = createHttpExecutor('http://localhost/graphql', { fetch });

      const result = await exec({ query: '{ ping }', variables: {} });

      assert.match(result.errors?.[0]?.message ?? '', /neither `data` nor `errors`/);
    });
  }

  test('reports a 200 body that is not JSON', async () => {
    const { fetch } = fakeFetch('<html>');
    const exec = createHttpExecutor('http://localhost/graphql', { fetch });

    const result = await exec({ query: '{ ping }', variables: {} });

    assert.match(result.errors?.[0]?.message ?? '', /not JSON/);
  });

  test('passes through a body with only `errors`', async () => {
    const body = JSON.stringify({ errors: [{ message: 'nope' }] });
    const { fetch } = fakeFetch(body);
    const exec = createHttpExecutor('http://localhost/graphql', { fetch });

    const result = await exec({ query: '{ ping }', variables: {} });

    assert.deepEqual(result, { errors: [{ message: 'nope' }] });
  });
});

describe('createHttpExecutor time limits', () => {
  /** A `fetch` that never answers, and rejects when its signal aborts, as the real one does. */
  const hangingFetch = ((_url: string, init: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
    })) as typeof fetch;

  test('reports an endpoint that does not answer within timeoutSeconds', async () => {
    const exec = createHttpExecutor('http://localhost/graphql', { fetch: hangingFetch, timeoutSeconds: 0.01 });

    const result = await exec({ query: '{ ping }', variables: {} });

    assert.match(result.errors?.[0]?.message ?? '', /did not answer within 0\.01 seconds/);
  });

  test('stops the request when the call is cancelled', async () => {
    const exec = createHttpExecutor('http://localhost/graphql', { fetch: hangingFetch });
    const cancel = new AbortController();

    const pending = exec({ query: '{ ping }', variables: {}, signal: cancel.signal });
    cancel.abort();

    await assert.rejects(pending, { name: 'AbortError' });
  });
});
