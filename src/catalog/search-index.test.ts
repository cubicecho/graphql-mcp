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
    const order = index.search(['due']).map((hit) => `${hit.type}.${hit.field}`);
    assert.ok(order.indexOf('Query.due') < order.indexOf('Query.notice'), order.join(', '));
    assert.ok(order.indexOf('Loan.dueAt') < order.indexOf('Query.notice'), order.join(', '));
  });

  test('finds a type by its description', () => {
    assert.ok(index.search(['lent']).some((hit) => hit.type === 'Loan' && hit.field === undefined));
  });

  test('leaves out introspection types', () => {
    assert.equal(index.search(['schema', 'directive']).length, 0);
  });

  test('keeps the schema it was built from', () => {
    assert.equal(index.schema, schema);
  });
});
