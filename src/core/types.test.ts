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
  test('hold the string an option accepts under each PascalCase member', () => {
    assert.equal(OperationKind.Query, 'query');
    assert.equal(OperationKind.Mutation, 'mutation');
    assert.equal(NullBranches.Always, 'always');
    assert.equal(NullBranches.Never, 'never');
    assert.equal(NameCase.Snake, 'snake');
    assert.equal(NameCase.Preserve, 'preserve');
    assert.equal(MutationHints.Uniform, 'uniform');
    assert.equal(MutationHints.ByName, 'byName');
  });

  test('keep the deprecated lowercase members with the same values', () => {
    assert.equal(OperationKind.query, OperationKind.Query);
    assert.equal(OperationKind.mutation, OperationKind.Mutation);
    assert.equal(NullBranches.always, NullBranches.Always);
    assert.equal(NullBranches.never, NullBranches.Never);
    assert.equal(NameCase.snake, NameCase.Snake);
    assert.equal(NameCase.preserve, NameCase.Preserve);
    assert.equal(MutationHints.uniform, MutationHints.Uniform);
    assert.equal(MutationHints.byName, MutationHints.ByName);
  });

  test('name the search hit kinds, pagination styles and error codes', () => {
    assert.deepEqual(Object.values(SearchHitKind), ['type', 'field', 'argument', 'inputField', 'enumValue']);
    assert.deepEqual(Object.values(PaginationStyle), ['cursor', 'offset', 'page']);
    assert.deepEqual(ErrorCode, { BadInput: 'BAD_INPUT', BadToolConfig: 'BAD_TOOL_CONFIG' });
  });

  test('accept a member where the literal is', () => {
    const kind: OperationKind = OperationKind.Mutation;

    const branches: NullBranches = 'never';

    assert.equal(kind, 'mutation');
    assert.equal(branches, NullBranches.Never);
  });
});
