import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { MutationHints, NameCase, NullBranches, OperationKind } from '../index.ts';

describe('closed-set objects', () => {
  const SETS = [
    { name: 'OperationKind', set: OperationKind, expected: { query: 'query', mutation: 'mutation' } },
    { name: 'NullBranches', set: NullBranches, expected: { always: 'always', never: 'never' } },
    { name: 'NameCase', set: NameCase, expected: { snake: 'snake', preserve: 'preserve' } },
    { name: 'MutationHints', set: MutationHints, expected: { uniform: 'uniform', byName: 'byName' } },
  ];

  for (const { name, set, expected } of SETS) {
    test(`hold, in each key of ${name}, the string an option accepts`, () => {
      assert.deepEqual(set, expected);
    });
  }

  test('accept a member where the literal is expected', () => {
    const kind: OperationKind = OperationKind.mutation;

    assert.equal(kind, 'mutation');
  });

  test('accept the literal where the member is expected', () => {
    const branches: NullBranches = 'never';

    assert.equal(branches, NullBranches.never);
  });
});
