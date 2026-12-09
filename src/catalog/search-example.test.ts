import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { buildSchema, parse, validate } from 'graphql';
import { exampleFor } from './search-example.ts';
import type { SearchGroup } from './search-groups.ts';

const schema = buildSchema(/* GraphQL */ `
  enum MediaSort {
    SCORE_DESC
    TITLE_ASC
  }
  type MediaTitle {
    romaji: String
    english: String
  }
  type Media {
    id: ID!
    averageScore: Int
    popularity: Int
    title: MediaTitle
  }
  type Page {
    media(sort: [MediaSort], search: String, id: ID): [Media]
  }
  interface Node {
    id: ID!
  }
  type Staff implements Node {
    id: ID!
    birthday: String
  }
  type Studio implements Node {
    id: ID!
    founded: String
  }
  union Result = Staff | Studio
  type Query {
    Page(page: Int): Page
    node(id: ID!): Node
    find(term: String!): Result
    count: Int
  }
  type Mutation {
    rate(id: ID!, score: Int!): Media
  }
`);

/**
 * Makes a group with the given path and matches.
 *
 * @param path - The fields from the root, as `Type.field`.
 * @param rest - The arguments and evidence that matched.
 * @returns The group.
 */
function group(path: string[], rest: Partial<SearchGroup> = {}): SearchGroup {
  const uses = path.map((id) => {
    const [type, field] = id.split('.');
    return { type, field };
  });
  const last = uses.at(-1);
  return {
    path: uses,
    owner: last?.type ?? 'Query',
    field: last?.field,
    arguments: [],
    evidence: [],
    score: 1,
    ...rest,
  };
}

/**
 * Tells whether a document validates.
 *
 * @param document - The document's text.
 * @returns True when it does.
 */
function valid(document: string): boolean {
  return validate(schema, parse(document)).length === 0;
}

describe('exampleFor', () => {
  test('follows the path and passes the matched argument', () => {
    const matched = group(['Query.Page', 'Page.media'], {
      arguments: ['sort'],
      evidence: ['Media.averageScore', 'MediaSort.SCORE_DESC'],
    });

    const example = exampleFor(schema, matched);

    assert.equal(example?.document, 'query($sort: [MediaSort]) { Page { media(sort: $sort) { averageScore id } } }');
  });

  test('fills an enum value that matched into the variables', () => {
    const matched = group(['Query.Page', 'Page.media'], {
      arguments: ['sort'],
      evidence: ['Media.averageScore', 'MediaSort.SCORE_DESC'],
    });

    const example = exampleFor(schema, matched);

    assert.deepEqual(example?.variables, { sort: ['SCORE_DESC'] });
  });

  test('passes at most two matched arguments', () => {
    const example = exampleFor(schema, group(['Query.Page', 'Page.media'], { arguments: ['sort', 'search', 'id'] }));
    assert.match(example?.document ?? '', /media\(sort: \$sort, search: \$search\)/);
  });

  test('selects a matched field one level down through the field that returns its type', () => {
    const example = exampleFor(schema, group(['Query.Page', 'Page.media'], { evidence: ['MediaTitle.romaji'] }));
    assert.match(example?.document ?? '', /\{ title \{ romaji \} id \}/);
  });

  test('selects a couple of fields when nothing on the type matched', () => {
    const example = exampleFor(schema, group(['Query.Page', 'Page.media']));
    assert.match(example?.document ?? '', /media \{ id averageScore \}/);
  });

  test('passes required arguments on every step, numbering a name taken twice', () => {
    const doc = exampleFor(schema, group(['Mutation.rate'], { evidence: ['Media.popularity'] }))?.document ?? '';

    assert.equal(doc, 'mutation($id: ID!, $score: Int!) { rate(id: $id, score: $score) { popularity id } }');
    assert.ok(valid(doc));
  });

  test('reaches the next type through a fragment when a step returns a union or interface', () => {
    const doc = exampleFor(schema, group(['Query.find', 'Staff.birthday']))?.document ?? '';
    assert.equal(doc, 'query($term: String!) { find(term: $term) { ... on Staff { birthday } } }');
  });

  test('selects matched fields of each implementation of an abstract type', () => {
    const doc = exampleFor(schema, group(['Query.node'], { evidence: ['Studio.founded', 'Node.id'] }))?.document ?? '';
    assert.equal(doc, 'query($id: ID!) { node(id: $id) { __typename id ... on Studio { founded } } }');
  });

  test('ends at a leaf without a selection', () => {
    assert.equal(exampleFor(schema, group(['Query.count']))?.document, 'query { count }');
  });

  const UNREACHABLE: Array<{ behaviour: string; matched: SearchGroup }> = [
    { behaviour: 'a group no root field reaches', matched: group([], { owner: 'Media' }) },
    { behaviour: 'a root field the schema lacks', matched: group(['Query.missing']) },
    { behaviour: 'a path that does not start at a root', matched: group(['Media.averageScore']) },
  ];

  for (const { behaviour, matched } of UNREACHABLE) {
    test(`gives nothing for ${behaviour}`, () => {
      const example = exampleFor(schema, matched);

      assert.equal(example, undefined);
    });
  }

  test('numbers a variable whose name an outer step already took', () => {
    const nested = buildSchema(/* GraphQL */ `
      type Item {
        child(id: ID!): Item
        name: String
      }
      type Query {
        item(id: ID!): Item
      }
    `);

    const doc = exampleFor(nested, group(['Query.item', 'Item.child']))?.document ?? '';

    assert.equal(doc, 'query($id: ID!, $id2: ID!) { item(id: $id) { child(id: $id2) { name } } }');
  });
});
