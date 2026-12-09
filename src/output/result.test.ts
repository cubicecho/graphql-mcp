import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { RESULT_DEFAULTS } from '../core/defaults.ts';
import { bodyOf, payloadOf } from '../core/fixtures.test.ts';
import {
  clamp,
  invalidDocumentResult,
  runExecutor,
  type TruncationRecord,
  text,
  toCallToolResult,
  toStructuredResult,
} from './result.ts';

describe('toCallToolResult failure signalling', () => {
  test('does not mark a clean result as an error', () => {
    const result = toCallToolResult({ data: { todo: { id: '1' } } });

    assert.equal(result.isError, false);
  });

  test("passes a clean result's data through", () => {
    const result = toCallToolResult({ data: { todo: { id: '1' } } });

    assert.deepEqual(payloadOf(result).data, { todo: { id: '1' } });
  });

  test('gives a clean result no errors key', () => {
    const result = toCallToolResult({ data: { todo: { id: '1' } } });

    assert.equal('errors' in payloadOf(result), false);
  });

  test('gives a clean result no note', () => {
    const result = toCallToolResult({ data: { todo: { id: '1' } } });

    assert.equal('note' in payloadOf(result), false);
  });

  test('treats errors with no data as a real failure', () => {
    const result = toCallToolResult({ data: null, errors: [{ message: 'boom' }] });

    assert.equal(result.isError, true);
    assert.equal(payloadOf(result).errors[0].message, 'boom');
  });

  test('treats an absent data key (transport error) as a real failure', () => {
    const result = toCallToolResult({ errors: [{ message: 'endpoint responded 500' }] });

    assert.equal(result.isError, true);
    assert.equal('data' in payloadOf(result), false);
  });

  test('does NOT flag partial data as an error, so an agent keeps using it', () => {
    const result = toCallToolResult({
      data: { items: [{ id: 'a' }, { id: 'b', boom: null }] },
      errors: [{ message: 'resolver exploded', path: ['items', 1, 'boom'] }],
    });

    assert.equal(result.isError, false);
    const payload = payloadOf(result);
    // The usable rows survive alongside the error.
    assert.deepEqual(payload.data.items, [{ id: 'a' }, { id: 'b', boom: null }]);
    assert.equal(payload.errors.length, 1);
    assert.match(payload.note, /Partial result/);
  });

  test('treats a nullable root field that threw as a failure, despite data being present', () => {
    // GraphQL yields `data: { boom: null }` here — an object, but nothing usable.
    const result = toCallToolResult({ data: { boom: null }, errors: [{ message: 'exploded' }] });

    assert.equal(result.isError, true);
    assert.equal('note' in payloadOf(result), false);
  });

  test('still counts one usable root field among nulls as partial', () => {
    const result = toCallToolResult({
      data: { a: null, b: { id: '1' } },
      errors: [{ message: 'a failed' }],
    });

    assert.equal(result.isError, false);
    assert.match(payloadOf(result).note, /Partial result/);
  });

  test('adds no partial note to data present with no errors', () => {
    const result = toCallToolResult({ data: { a: 1 } });

    assert.equal('note' in payloadOf(result), false);
  });
});

describe('toCallToolResult error condensing', () => {
  const raw = {
    data: null,
    errors: [
      {
        message: 'Unauthorized',
        // Line/column into a query string the agent never wrote.
        locations: [{ line: 2, column: 14 }],
        path: ['viewer'],
        extensions: { code: 'UNAUTHENTICATED' },
      },
    ],
  };

  test('drops locations, which point into a query the agent cannot see', () => {
    const error = payloadOf(toCallToolResult(raw)).errors[0];

    assert.equal('locations' in error, false);
  });

  const KEPT = [
    { key: 'message', expected: 'Unauthorized' },
    { key: 'path', expected: ['viewer'] },
    { key: 'extensions', expected: { code: 'UNAUTHENTICATED' } },
  ];

  for (const { key, expected } of KEPT) {
    test(`keeps the ${key}`, () => {
      const error = payloadOf(toCallToolResult(raw)).errors[0];

      assert.deepEqual(error[key], expected);
    });
  }

  test('drops an empty extensions object, which graphql-js sets on every error', () => {
    // A real `GraphQLError` from the local executor always carries `extensions`,
    // so a truthiness check would put `"extensions": {}` on every failure.
    const error = payloadOf(
      toCallToolResult({
        data: null,
        errors: [{ message: 'kaboom', path: ['boom'], extensions: {} }],
      }),
    ).errors[0];

    assert.deepEqual(error, { message: 'kaboom', path: ['boom'] });
  });

  test('drops extensions that are not an object, which the spec does not allow', () => {
    const result = toCallToolResult({ data: null, errors: [{ message: 'kaboom', extensions: 'UNAUTHENTICATED' }] });

    const error = payloadOf(result).errors[0];

    assert.deepEqual(error, { message: 'kaboom' });
  });

  test('drops an empty path array too', () => {
    const error = payloadOf(toCallToolResult({ data: null, errors: [{ message: 'kaboom', path: [] }] })).errors[0];

    assert.deepEqual(error, { message: 'kaboom' });
  });

  test('omits path and extensions when absent rather than emitting nulls', () => {
    const error = payloadOf(toCallToolResult({ data: null, errors: [{ message: 'plain' }] })).errors[0];

    assert.deepEqual(error, { message: 'plain' });
  });
});

describe('toCallToolResult size clamping', () => {
  describe('a large result', () => {
    /** Five hundred rows of about a hundred characters each, clamped to 2,000 characters. */
    const clampedRows = () => {
      const rows = Array.from({ length: 500 }, (_, i) => ({ id: `row-${i}`, blob: 'x'.repeat(100) }));
      return toCallToolResult({ data: { rows } }, { maxChars: 2_000 });
    };
    const payloadOfRows = (result: ReturnType<typeof clampedRows>) =>
      payloadOf(result) as { data: { rows: unknown[] }; truncated: TruncationRecord };

    test('fits the body inside the budget', () => {
      const result = clampedRows();

      const body = bodyOf(result);

      assert.ok(body.length <= 2_000, `expected a body inside the budget, got ${body.length}`);
    });

    test('drops rows but keeps some, in a body that still parses', () => {
      // A client can still parse it: slicing the serialization would cut mid-token.
      const result = clampedRows();

      const payload = payloadOfRows(result);

      assert.ok(payload.data.rows.length > 0, 'kept no rows at all');
      assert.ok(payload.data.rows.length < 500, 'dropped nothing');
    });

    test('counts the rows it dropped against the total', () => {
      // Counted, not just flagged: an agent needs the scale to judge whether to
      // page or to narrow.
      const result = clampedRows();

      const payload = payloadOfRows(result);

      assert.equal(payload.truncated.droppedItems, 500 - payload.data.rows.length);
      assert.equal(payload.truncated.totalItems, 500);
    });

    test('keeps every row it returns whole', () => {
      const result = clampedRows();

      const payload = payloadOfRows(result);

      assert.deepEqual(payload.data.rows[0], { id: 'row-0', blob: 'x'.repeat(100) });
    });

    test('does not flag a clamped result as an error', () => {
      const result = clampedRows();

      assert.equal(result.isError, false);
    });
  });

  test('drops rows evenly, so the result keeps its shape', () => {
    // Draining the biggest collection first would leave one field full and the
    // other empty, which reads as though the second returned nothing.
    const some = (prefix: string) => Array.from({ length: 200 }, (_, i) => ({ id: `${prefix}-${i}` }));
    const result = toCallToolResult({ data: { tasks: some('task'), runs: some('run') } }, { maxChars: 2_000 });

    const data = (payloadOf(result) as { data: { tasks: unknown[]; runs: unknown[] } }).data;

    assert.ok(data.tasks.length > 0);
    assert.ok(data.runs.length > 0);
    assert.equal(data.tasks.length, data.runs.length);
  });

  test('omits data from a payload with nothing to drop rather than cutting the JSON', () => {
    // One enormous scalar: no rows to shed, so the honest answer is to say so.
    const result = toCallToolResult({ data: { blob: 'x'.repeat(5_000) } }, { maxChars: 500 });

    const payload = payloadOf(result) as { data?: unknown; truncated: TruncationRecord };

    assert.equal(payload.data, undefined);
    assert.equal(payload.truncated.dataOmitted, true);
    assert.match(payload.truncated.advice, /narrow the query/);
  });

  test('leaves a result within budget untouched', () => {
    const result = toCallToolResult({ data: { a: 1 } }, { maxChars: RESULT_DEFAULTS.maxChars });

    assert.deepEqual(payloadOf(result).data, { a: 1 });
  });

  test('adds no truncation record to a result within budget', () => {
    const result = toCallToolResult({ data: { a: 1 } }, { maxChars: RESULT_DEFAULTS.maxChars });

    assert.equal((payloadOf(result) as { truncated?: unknown }).truncated, undefined);
  });
});

describe('a clamped result', () => {
  const rows = () => Array.from({ length: 400 }, (_, i) => ({ id: `row-${i}`, blob: 'y'.repeat(80) }));

  describe('a failure clamped to 2,000 characters', () => {
    // `errors` serializes after `data`, so slicing the string would cut away the
    // reason the call failed.
    const clampedFailure = () =>
      toCallToolResult(
        { data: null, errors: [{ message: 'permission denied', extensions: { code: 'FORBIDDEN' } }] },
        { maxChars: 2_000 },
      );

    test('keeps its errors', () => {
      const result = clampedFailure();

      const payload = payloadOf(result) as { errors: Array<Record<string, unknown>> };

      assert.equal(payload.errors[0].message, 'permission denied');
      assert.deepEqual(payload.errors[0].extensions, { code: 'FORBIDDEN' });
    });

    test('keeps the failure flag', () => {
      const result = clampedFailure();

      assert.equal(result.isError, true);
    });
  });

  describe('a partial result clamped to 2,000 characters', () => {
    const clampedPartial = () =>
      toCallToolResult(
        { data: { rows: rows() }, errors: [{ message: 'owner resolver failed', path: ['rows', 3] }] },
        { maxChars: 2_000 },
      );
    const partialPayloadOf = (result: ReturnType<typeof clampedPartial>) =>
      payloadOf(result) as {
        data: { rows: unknown[] };
        errors: unknown[];
        note: string;
        truncated: TruncationRecord;
      };

    test('is still not a failure', () => {
      // Partial success: rows came back, so this is not a failure — but the agent
      // has to be told the nulls it sees are failures and not absent data.
      const result = clampedPartial();

      assert.equal(result.isError, false);
    });

    test('keeps its note', () => {
      const result = clampedPartial();

      assert.match(partialPayloadOf(result).note, /Partial result/);
    });

    test('keeps its errors', () => {
      const result = clampedPartial();

      assert.equal(partialPayloadOf(result).errors.length, 1);
    });

    test('keeps some of its rows and counts them all', () => {
      const result = clampedPartial();

      const payload = partialPayloadOf(result);

      assert.ok(payload.data.rows.length > 0);
      assert.equal(payload.truncated.totalItems, 400);
    });
  });

  // The bisection lands on a different row count at each budget; none of them
  // may produce a body a client cannot read.
  for (const budget of [80, 200, 500, 1_000, 5_000, 20_000]) {
    test(`parses, across a range of budgets: ${budget}`, () => {
      const result = toCallToolResult({ data: { rows: rows() } }, { maxChars: budget });

      assert.doesNotThrow(() => payloadOf(result), `budget ${budget} produced unparseable JSON`);
    });
  }

  test('leaves non-plain values alone, though the clamp rewrites objects', () => {
    // A `Date` (or any class instance) walked field-by-field would come back as
    // `{}` instead of its serialized form.
    const when = new Date('2020-01-01T00:00:00.000Z');

    const result = toCallToolResult({ data: { when, rows: rows() } }, { maxChars: 2_000 });

    assert.equal((payloadOf(result) as { data: { when: string } }).data.when, when.toISOString());
  });
});

describe('clamp and text', () => {
  test('return short input unchanged from clamp', () => {
    assert.equal(clamp('short', 100), 'short');
  });

  test('report the exact overflow from clamp', () => {
    const clamped = clamp('a'.repeat(30), 10);

    assert.match(clamped, /truncated 20 of 30 characters/);
    assert.ok(clamped.startsWith('a'.repeat(10)));
  });

  test('wrap a body as a non-error tool result in text', () => {
    assert.deepEqual(text('hello'), { content: [{ type: 'text', text: 'hello' }] });
  });
});

describe('runExecutor', () => {
  const request = { query: '{ a }', variables: {} };

  test('passes a successful result straight through', async () => {
    const result = await runExecutor(async () => ({ data: { a: 1 } }), request);

    assert.deepEqual(result, { data: { a: 1 } });
  });

  test('turns a thrown Error into a GraphQL result, so the body stays parseable JSON', async () => {
    const result = await runExecutor(async () => {
      throw new Error('ECONNREFUSED 127.0.0.1:4000');
    }, request);

    assert.deepEqual(result, { errors: [{ message: 'ECONNREFUSED 127.0.0.1:4000' }] });

    // The whole point: this still round-trips through the normal formatter.
    const body = bodyOf(toCallToolResult(result));

    assert.equal(JSON.parse(body).errors[0].message, 'ECONNREFUSED 127.0.0.1:4000');
  });

  test('reports a thrown non-Error by its string form', async () => {
    const result = await runExecutor(async () => {
      throw 'gateway timeout';
    }, request);

    assert.deepEqual(result, { errors: [{ message: 'gateway timeout' }] });
  });

  test('still says something for a thrown value with no usable message', async () => {
    const result = await runExecutor(async () => {
      throw {};
    }, request);

    assert.match((result.errors ?? [])[0].message, /executor failed/);
  });
});

describe('runExecutor request shaping', () => {
  test('fills in empty variables, so a caller can pass just a query', async () => {
    let seen: unknown;

    await runExecutor(
      async (request) => {
        seen = request.variables;
        return { data: {} };
      },
      { query: '{ a }' },
    );

    assert.deepEqual(seen, {});
  });

  test('passes given variables and the rest of the request through untouched', async () => {
    let seen: unknown;

    await runExecutor(
      async (request) => {
        seen = request;
        return { data: {} };
      },
      { query: '{ a }', variables: { id: '1' }, operationName: 'A', context: { token: 't' } },
    );

    assert.deepEqual(seen, {
      query: '{ a }',
      variables: { id: '1' },
      operationName: 'A',
      context: { token: 't' },
    });
  });
});

describe('truncation hints', () => {
  test('are appended to the note by clamp', () => {
    const clamped = clamp('a'.repeat(30), 10, 'This field paginates: pass `first`.');

    assert.match(clamped, /narrow the query or request fewer fields\. This field paginates/);
  });

  test('leave a short value unchanged', () => {
    assert.equal(clamp('short', 100, 'ignored'), 'short');
  });

  test('pass through toCallToolResult to the truncation record', () => {
    const rows = Array.from({ length: 200 }, (_, i) => ({ id: `row-${i}` }));

    const result = toCallToolResult({ data: { rows } }, { maxChars: 200, hint: 'This field paginates: pass `first`.' });

    assert.match(bodyOf(result), /This field paginates: pass `first`\./);
  });

  test('apply under the default budget when given without maxChars', () => {
    const rows = Array.from({ length: RESULT_DEFAULTS.maxChars }, (_, i) => i);

    const result = toCallToolResult({ data: { rows } }, { hint: 'This field paginates.' });

    assert.match(bodyOf(result), /This field paginates\./);
  });

  test('pass through toStructuredResult to the truncation record', () => {
    const rows = Array.from({ length: 200 }, (_, i) => ({ id: `row-${i}` }));

    const result = toStructuredResult({ data: { rows } }, { maxChars: 200, hint: 'This field paginates.' });

    assert.match(bodyOf(result), /This field paginates\./);
  });

  test('never appear in a result inside the budget, which carries no note', () => {
    const result = toCallToolResult({ data: { ok: true } }, { maxChars: 10_000, hint: 'This field paginates.' });

    assert.doesNotMatch(bodyOf(result), /paginates/);
  });
});

describe('invalidDocumentResult', () => {
  test('marks an invalid document as an error', () => {
    const result = invalidDocumentResult(['Bad.', 'Worse.'], [], 'Look it up.');

    assert.equal(result.isError, true);
  });

  test('lists the messages, and no heading when no type is involved', () => {
    const result = invalidDocumentResult(['Bad.', 'Worse.'], [], 'Look it up.');

    assert.equal(bodyOf(result), 'Invalid document:\n- Bad.\n- Worse.');
  });

  test('skips a type over the budget but still shows a smaller one after it', () => {
    const big = { name: 'Big', sdl: `type Big {\n${'  x: Int\n'.repeat(100)}}` };
    const small = { name: 'Small', sdl: 'enum Small {\n  A\n}' };

    const out = bodyOf(invalidDocumentResult(['Bad.'], [big, small], 'Look it up.', 500));

    assert.match(out, /Types involved:\nenum Small \{/);
    assert.doesNotMatch(out, /type Big/);
    assert.match(out, /Also involved, left out for size: Big\. Look it up\.$/);
  });
});

describe('toStructuredResult', () => {
  test('attaches the parsed text body as structuredContent', () => {
    const result = toStructuredResult({ data: { todo: { id: '1' } } });

    assert.deepEqual(result.structuredContent, payloadOf(result));
  });

  test('attaches the clamped body when the result is truncated', () => {
    const result = toStructuredResult(
      { data: { ids: Array.from({ length: 100 }, (_, index) => index) } },
      { maxChars: 120 },
    );

    assert.deepEqual(result.structuredContent, payloadOf(result));
  });

  test('carries a value JSON rewrites as the JSON the text holds', () => {
    const result = toStructuredResult({ data: { at: new Date(0) } });

    assert.deepEqual(result.structuredContent, { data: { at: '1970-01-01T00:00:00.000Z' } });
  });

  test('attaches nothing to an error result', () => {
    const result = toStructuredResult({ errors: [{ message: 'down' }] });

    assert.equal(result.structuredContent, undefined);
  });
});
