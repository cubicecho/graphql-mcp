import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  ErrorCode,
  MutationHints,
  NameCase,
  NullBranches,
  OperationKind,
  PaginationStyle,
  SearchHitKind,
} from '../index.ts';

describe('closed-set objects', () => {
  const SETS = [
    {
      name: 'OperationKind',
      set: OperationKind,
      expected: { Query: 'query', Mutation: 'mutation', query: 'query', mutation: 'mutation' },
    },
    {
      name: 'NullBranches',
      set: NullBranches,
      expected: { Always: 'always', Never: 'never', always: 'always', never: 'never' },
    },
    {
      name: 'NameCase',
      set: NameCase,
      expected: { Snake: 'snake', Preserve: 'preserve', snake: 'snake', preserve: 'preserve' },
    },
    {
      name: 'MutationHints',
      set: MutationHints,
      expected: { Uniform: 'uniform', ByName: 'byName', uniform: 'uniform', byName: 'byName' },
    },
    {
      name: 'SearchHitKind',
      set: SearchHitKind,
      expected: {
        Type: 'type',
        Field: 'field',
        Argument: 'argument',
        InputField: 'inputField',
        EnumValue: 'enumValue',
      },
    },
    { name: 'PaginationStyle', set: PaginationStyle, expected: { Cursor: 'cursor', Offset: 'offset', Page: 'page' } },
    { name: 'ErrorCode', set: ErrorCode, expected: { BadInput: 'BAD_INPUT', BadToolConfig: 'BAD_TOOL_CONFIG' } },
  ];

  for (const { name, set, expected } of SETS) {
    test(`hold, in each key of ${name}, the string an option accepts`, () => {
      assert.deepEqual(set, expected);
    });
  }

  test('accept a member where the literal is expected', () => {
    const kind: OperationKind = OperationKind.Mutation;

    assert.equal(kind, 'mutation');
  });

  test('accept the literal where the member is expected', () => {
    const branches: NullBranches = 'never';

    assert.equal(branches, NullBranches.Never);
  });
});
