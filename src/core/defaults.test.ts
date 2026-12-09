import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { RESULT_DEFAULTS, SEARCH_DEFAULTS, TOOL_DEFAULTS } from '../index.ts';

describe('defaults', () => {
  const GROUPS = [
    { name: 'TOOL_DEFAULTS', group: TOOL_DEFAULTS },
    { name: 'RESULT_DEFAULTS', group: RESULT_DEFAULTS },
    { name: 'SEARCH_DEFAULTS', group: SEARCH_DEFAULTS },
  ];

  for (const { name, group } of GROUPS) {
    test(`freezes ${name}`, () => {
      const frozen = Object.isFrozen(group);

      assert.equal(frozen, true);
    });
  }

  test('a write to a default is refused', () => {
    const { maxChars } = RESULT_DEFAULTS;

    assert.throws(() => {
      (RESULT_DEFAULTS as { maxChars: number }).maxChars = 1;
    }, TypeError);
    assert.equal(RESULT_DEFAULTS.maxChars, maxChars);
  });
});
