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

  test('passes every value through, as sent, for the callback to check', async () => {
    const gate = gatedInput(schema)['~standard'];
    for (const value of [{ limit: 'ten' }, undefined, 'not an object', { order: 'asc' }]) {
      assert.deepEqual(await gate.validate(value), { value });
    }
  });

  test('is built once per schema, so every server shares it', () => {
    assert.equal(gatedInput(schema), gatedInput(schema));
    assert.notEqual(gatedInput(schema), gatedInput(z.object({})));
  });

  // The SDK renders tools/list afresh on every request; a stateless server builds one per request.
  test('renders once per target and hands every listing the same object', () => {
    const converter = gatedInput(schema)['~standard'].jsonSchema;

    assert.equal(converter.input({ target: LISTED_TARGET }), converter.input({ target: LISTED_TARGET }));
    assert.equal(converter.output({ target: LISTED_TARGET }), converter.output({ target: LISTED_TARGET }));
    assert.notEqual(converter.input({ target: 'draft-07' }), converter.input({ target: LISTED_TARGET }));
  });
});
