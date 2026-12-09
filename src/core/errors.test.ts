import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { messageOf, packageError } from './errors.ts';

describe('packageError', () => {
  test('prefixes the message', () => {
    const error = packageError('something broke');

    assert.equal(error.message, 'graphql-mcp: something broke');
  });

  test('keeps the cause', () => {
    const cause = new Error('inner');

    const error = packageError('something broke', { cause });

    assert.equal(error.cause, cause);
  });
});

describe('messageOf', () => {
  const ROWS: { label: string; thrown: unknown; expected: string }[] = [
    { label: 'reads an Error', thrown: new Error('boom'), expected: 'boom' },
    { label: 'reads a string', thrown: 'plain text', expected: 'plain text' },
    { label: 'stringifies a number', thrown: 42, expected: '42' },
    { label: 'falls back for an Error with no message', thrown: new Error(''), expected: 'fallback' },
    { label: 'falls back for an object', thrown: { code: 500 }, expected: 'fallback' },
    { label: 'falls back for an empty string', thrown: '', expected: 'fallback' },
  ];

  for (const { label, thrown, expected } of ROWS) {
    test(`${label}: ${expected}`, () => {
      const message = messageOf(thrown, 'fallback');

      assert.equal(message, expected);
    });
  }
});
