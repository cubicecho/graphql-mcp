import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { buildSchema } from 'graphql';
import { z } from 'zod';
import { fieldType, payloadOf, TODO_SDL } from '../core/fixtures.test.ts';
import { buildOutputSchema } from './output-schema.ts';
import { toCallToolResult } from './result.ts';
import { deepNullable, resultEnvelopeSchema } from './result-schema.ts';

/** An object with a non-null leaf, a non-null list of non-null objects, and a union, none of them nullable. */
const STRICT = z.object({
  id: z.string(),
  tags: z.array(z.object({ name: z.string() })),
  owner: z.union([z.object({ kind: z.literal('user') }), z.object({ kind: z.literal('team') })]),
});

describe('deepNullable', () => {
  const NULLED_ROWS = [
    { where: 'the value itself', value: null },
    { where: 'an object field', value: { id: null, tags: [], owner: { kind: 'user' } } },
    { where: 'an array element', value: { id: '1', tags: [null], owner: { kind: 'user' } } },
    { where: "an array element's field", value: { id: '1', tags: [{ name: null }], owner: { kind: 'user' } } },
    { where: 'a union member', value: { id: '1', tags: [], owner: null } },
    { where: "a union member's field", value: { id: '1', tags: [], owner: { kind: null } } },
  ];

  for (const row of NULLED_ROWS) {
    test(`accepts null in ${row.where}`, () => {
      const schema = deepNullable(STRICT);

      assert.equal(schema.safeParse(row.value).success, true);
    });
  }

  test('still refuses a value of the wrong type', () => {
    const schema = deepNullable(STRICT);

    assert.equal(schema.safeParse({ id: 1, tags: [], owner: null }).success, false);
  });

  test('still requires an object field to be present', () => {
    const schema = deepNullable(STRICT);

    assert.equal(schema.safeParse({ tags: [], owner: null }).success, false);
  });

  test('lets a key the schema does not name through', () => {
    const schema = deepNullable(z.object({ id: z.string() }));

    assert.deepEqual(schema.parse({ id: '1', extra: true }), { id: '1', extra: true });
  });

  test('keeps an optional field optional', () => {
    const schema = deepNullable(z.object({ id: z.string().optional() }));

    assert.equal(schema.safeParse({}).success, true);
  });

  test("carries a field's description over", () => {
    const schema = deepNullable(z.object({ id: z.string() }).describe('A thing'));

    assert.equal(z.toJSONSchema(schema).anyOf?.[0]?.description, 'A thing');
  });

  test('leaves an unknown schema accepting anything', () => {
    const schema = deepNullable(z.unknown());

    assert.equal(schema.safeParse({ any: ['thing'] }).success, true);
  });

  /** An event whose `at` is mapped with a transform, as a `scalars` entry might be. */
  const TRANSFORMED = z.object({ at: z.string().transform((text) => new Date(text)) });

  test('renders a transforming scalar to JSON Schema as the wire value it reads', () => {
    const schema = deepNullable(TRANSFORMED);

    const rendered = JSON.stringify(z.toJSONSchema(schema, { io: 'output' }));

    assert.ok(rendered.includes('"at":{"type":["string","null"]}'), rendered);
  });

  test('accepts the wire value of a transforming scalar unchanged', () => {
    const schema = deepNullable(TRANSFORMED);

    const parsed = schema.parse({ at: '2026-01-01T00:00:00Z' });

    assert.deepEqual(parsed, { at: '2026-01-01T00:00:00Z' });
  });

  test('accepts anything in place of a bare transform', () => {
    const schema = deepNullable(z.object({ at: z.transform((value) => String(value)) }));

    const result = schema.safeParse({ at: 42 });

    assert.equal(result.success, true);
  });

  test('accepts a generated output schema with a non-null field nulled', () => {
    const generated = buildOutputSchema(fieldType(TODO_SDL, 'todos'), { maxDepth: 2, schema: buildSchema(TODO_SDL) });
    const todo = { id: null, completed: false, description: 'x', createdBy: null, __typename: 'Todo' };

    assert.equal(generated.safeParse([todo]).success, false);
    assert.equal(deepNullable(generated).safeParse([todo]).success, true);
  });
});

describe('resultEnvelopeSchema', () => {
  const DATA = z.object({ ids: z.array(z.number()) });

  const ENVELOPE_ROWS = [
    { kind: 'a clean result', result: { data: { ids: [1, 2] } }, maxChars: 1_000 },
    {
      kind: 'a partial result',
      result: { data: { ids: null }, errors: [{ message: 'x', path: ['ids'] }] },
      maxChars: 1_000,
    },
    {
      kind: 'a result with items dropped',
      result: { data: { ids: Array.from({ length: 50 }, (_, i) => i) } },
      maxChars: 150,
    },
    { kind: 'a result with data left out', result: { data: { ids: [1, 2] } }, maxChars: 10 },
    { kind: 'an error result', result: { errors: [{ message: 'down', extensions: { code: 'X' } }] }, maxChars: 1_000 },
  ];

  for (const row of ENVELOPE_ROWS) {
    test(`accepts the envelope of ${row.kind}`, () => {
      const body = payloadOf(toCallToolResult(row.result, { maxChars: row.maxChars }));

      assert.equal(resultEnvelopeSchema(DATA).safeParse(body).success, true);
    });
  }

  test('refuses data of the wrong shape', () => {
    const schema = resultEnvelopeSchema(DATA);

    assert.equal(schema.safeParse({ data: { ids: 'none' } }).success, false);
  });

  test('renders to a JSON Schema object root', () => {
    const rendered = z.toJSONSchema(resultEnvelopeSchema(DATA), { io: 'output' });

    assert.equal(rendered.type, 'object');
  });
});
