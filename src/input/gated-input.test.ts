import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { z } from 'zod';
import { gatedInput, LISTED_TARGET, listedInputSchema } from './gated-input.ts';

describe('gatedInput', () => {
  const schema = z.object({ limit: z.number().int() }).strict();

  test('lists the Zod schema it gates', () => {
    const listed = listedInputSchema(schema) as { properties: Record<string, unknown>; additionalProperties?: unknown };

    assert.deepEqual(Object.keys(listed.properties), ['limit']);
    assert.equal(listed.additionalProperties, false);
  });

  const SENT = [
    { label: 'a value of the wrong type', value: { limit: 'ten' } },
    { label: 'undefined', value: undefined },
    { label: 'a string', value: 'not an object' },
    { label: 'an unknown key', value: { order: 'asc' } },
  ];

  for (const { label, value } of SENT) {
    test(`passes ${label} through, as sent, for the callback to check`, async () => {
      const gate = gatedInput(schema)['~standard'];

      const result = await gate.validate(value);

      assert.deepEqual(result, { value });
    });
  }

  test('is built once per schema, so every server shares it', () => {
    const first = gatedInput(schema);

    const second = gatedInput(schema);

    assert.equal(first, second);
  });

  test('builds a different gate for a different schema', () => {
    const first = gatedInput(schema);

    const other = gatedInput(z.object({}));

    assert.notEqual(first, other);
  });

  // The SDK renders tools/list afresh on every request; a stateless server builds one per request.
  test('hands every input listing the same object', () => {
    const converter = gatedInput(schema)['~standard'].jsonSchema;

    const first = converter.input({ target: LISTED_TARGET });

    assert.equal(first, converter.input({ target: LISTED_TARGET }));
  });

  test('hands every output listing the same object', () => {
    const converter = gatedInput(schema)['~standard'].jsonSchema;

    const first = converter.output({ target: LISTED_TARGET });

    assert.equal(first, converter.output({ target: LISTED_TARGET }));
  });

  test('renders a different object for a different target', () => {
    const converter = gatedInput(schema)['~standard'].jsonSchema;

    const draft = converter.input({ target: 'draft-07' });

    assert.notEqual(draft, converter.input({ target: LISTED_TARGET }));
  });
});
