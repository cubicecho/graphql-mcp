import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { compileRules } from './rules.ts';

type MatchRow = { field: string; kind: 'query' | 'mutation'; expected: boolean };

/**
 * Generates one test per row, each asking the compiled patterns about one field.
 *
 * @param patterns - The rule patterns to compile.
 * @param rows - The field, its kind and whether the patterns should match it.
 */
function matchTable(patterns: string[], rows: MatchRow[]): void {
  for (const { field, kind, expected } of rows) {
    test(`returns ${expected} for ${field} on ${kind}`, () => {
      const matches = compileRules(patterns);

      const matched = matches(field, kind);

      assert.equal(matched, expected);
    });
  }
}

describe('compileRules', () => {
  describe('a bare name matches the field on either root', () => {
    matchTable(
      ['todos'],
      [
        { field: 'todos', kind: 'query', expected: true },
        { field: 'todos', kind: 'mutation', expected: true },
        { field: 'todo', kind: 'query', expected: false },
      ],
    );
  });

  describe('a Query./Mutation. prefix constrains the kind', () => {
    matchTable(
      ['Query.todos'],
      [
        { field: 'todos', kind: 'query', expected: true },
        { field: 'todos', kind: 'mutation', expected: false },
      ],
    );
  });

  describe('a wildcard after a prefix matches every field of that kind', () => {
    matchTable(
      ['Mutation.*'],
      [
        { field: 'createTodo', kind: 'mutation', expected: true },
        { field: 'anything', kind: 'mutation', expected: true },
        { field: 'createTodo', kind: 'query', expected: false },
      ],
    );
  });

  describe('wildcards match within the field name', () => {
    matchTable(
      ['delete*', 'Query.user*'],
      [
        { field: 'deleteTodo', kind: 'mutation', expected: true },
        { field: 'deleteAll', kind: 'query', expected: true },
        { field: 'userById', kind: 'query', expected: true },
        { field: 'userById', kind: 'mutation', expected: false },
        { field: 'createTodo', kind: 'mutation', expected: false },
      ],
    );
  });

  test('does not over-match with a pattern without wildcards', () => {
    const matches = compileRules(['todo']);
    assert.equal(matches('todos', 'query'), false);
  });

  describe('regex metacharacters in patterns are inert', () => {
    matchTable(
      ['to+dos'],
      [
        { field: 'toodos', kind: 'query', expected: false },
        { field: 'to+dos', kind: 'query', expected: true },
      ],
    );
  });

  test('throws on an unknown prefix', () => {
    assert.throws(() => compileRules(['Foo.bar']), /invalid rule pattern 'Foo\.bar'/);
  });

  test('never matches with an empty pattern list', () => {
    const matches = compileRules([]);
    assert.equal(matches('todos', 'query'), false);
  });
});

test('refuses a prefix that is only an Object property, such as constructor', () => {
  assert.throws(() => compileRules(['constructor.x']), /prefix must be 'Query' or 'Mutation'/);
});
