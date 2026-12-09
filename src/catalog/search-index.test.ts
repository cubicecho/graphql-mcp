import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { buildSchema } from 'graphql';
import { buildSearchIndex, searchWords } from './search-index.ts';

describe('searchWords', () => {
  const ROWS: Array<{ behaviour: string; text: string | undefined; expected: string[] }> = [
    { behaviour: 'splits camelCase', text: 'totalTokens', expected: ['total', 'token'] },
    { behaviour: 'splits PascalCase with an acronym', text: 'HTTPServer', expected: ['http', 'server'] },
    { behaviour: 'splits snake_case', text: 'run_steps_aggregate', expected: ['run', 'step', 'aggregate'] },
    {
      behaviour: 'drops noise words and one-letter words',
      text: 'How much is the AI spending on a run?',
      expected: ['much', 'ai', 'spending', 'run'],
    },
    { behaviour: 'folds a plural s', text: 'loans address', expected: ['loan', 'address'] },
    { behaviour: 'returns nothing for no input', text: undefined, expected: [] },
    { behaviour: 'returns nothing for input of only noise words', text: 'the of', expected: [] },
  ];

  for (const { behaviour, text, expected } of ROWS) {
    test(`${behaviour}: ${String(text)}`, () => {
      const words = searchWords(text);

      assert.deepEqual(words, expected);
    });
  }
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

  describe('crediting values to the fields that take them', () => {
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

    test('credits an enum value to the fields that take it', () => {
      const newest = taken.search(['newest']).find((hit) => hit.id === 'Sort.NEWEST');

      assert.deepEqual(newest?.usedBy, [
        { type: 'Query', field: 'items', argument: 'filter' },
        { type: 'Query', field: 'ordered', argument: 'sort' },
      ]);
    });

    test('credits a nested input field to the field that takes it', () => {
      const after = taken.search(['after']).find((hit) => hit.id === 'Range.after');

      assert.deepEqual(after?.usedBy, [{ type: 'Query', field: 'items', argument: 'filter' }]);
      assert.equal(after?.kind, 'inputField');
    });
  });

  test('indexes an argument under its own name', () => {
    assert.ok(index.search(['id']).some((hit) => hit.id === 'Query.loan(id)' && hit.kind === 'argument'));
  });

  test('keeps the schema it was built from', () => {
    assert.equal(index.schema, schema);
  });
});
