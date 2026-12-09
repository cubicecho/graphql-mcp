import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { buildSchema } from 'graphql';
import { buildSearchIndex, searchWords } from './search-index.ts';

describe('searchWords', () => {
  test('splits camelCase, PascalCase, acronyms and snake_case', () => {
    assert.deepEqual(searchWords('totalTokens'), ['total', 'token']);
    assert.deepEqual(searchWords('HTTPServer'), ['http', 'server']);
    assert.deepEqual(searchWords('run_steps_aggregate'), ['run', 'step', 'aggregate']);
  });

  test('drops noise words and one-letter words, and folds a plural s', () => {
    assert.deepEqual(searchWords('How much is the AI spending on a run?'), ['much', 'ai', 'spending', 'run']);
    assert.deepEqual(searchWords('loans address'), ['loan', 'address']);
  });

  test('returns nothing for empty input', () => {
    assert.deepEqual(searchWords(undefined), []);
    assert.deepEqual(searchWords('the of'), []);
  });
});

describe('buildSearchIndex', () => {
  const schema = buildSchema(/* GraphQL */ `
    "A lent book."
    type Loan {
      dueAt: String!
    }
    type Query {
      loan(id: ID!): Loan
      "Shown when a loan is due."
      notice: String
      due: String
    }
  `);
  const index = buildSearchIndex(schema);

  test('ranks a name match over a description match', () => {
    const order = index.search(['due']).map((hit) => hit.id);

    assert.ok(order.indexOf('Query.due') < order.indexOf('Query.notice'), order.join(', '));
    assert.ok(order.indexOf('Loan.dueAt') < order.indexOf('Query.notice'), order.join(', '));
  });

  test('finds a type by its description', () => {
    assert.ok(index.search(['lent']).some((hit) => hit.id === 'Loan' && hit.kind === 'type'));
  });

  test('leaves out introspection types', () => {
    assert.equal(index.search(['schema', 'directive']).length, 0);
  });

  test('credits an enum value and a nested input field to the fields that take them', () => {
    const taken = buildSearchIndex(
      buildSchema(/* GraphQL */ `
        enum Sort {
          NEWEST
        }
        input Range {
          after: String
        }
        input Filter {
          range: Range
          sort: Sort
        }
        type Query {
          items(filter: Filter): [String]
          ordered(sort: Sort): [String]
        }
      `),
    );

    const newest = taken.search(['newest']).find((hit) => hit.id === 'Sort.NEWEST');

    assert.deepEqual(newest?.usedBy, [
      { type: 'Query', field: 'items', argument: 'filter' },
      { type: 'Query', field: 'ordered', argument: 'sort' },
    ]);
    const after = taken.search(['after']).find((hit) => hit.id === 'Range.after');
    assert.deepEqual(after?.usedBy, [{ type: 'Query', field: 'items', argument: 'filter' }]);
    assert.equal(after?.kind, 'inputField');
  });

  test('indexes an argument under its own name', () => {
    assert.ok(index.search(['id']).some((hit) => hit.id === 'Query.loan(id)' && hit.kind === 'argument'));
  });

  test('keeps the schema it was built from', () => {
    assert.equal(index.schema, schema);
  });
});
