import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { buildSchema } from 'graphql';
import { rootField } from '../core/fixtures.test.ts';
import { buildOperation } from './operation.ts';

function field(sdl: string, root: 'Query' | 'Mutation', name: string) {
  return rootField(buildSchema(sdl), name, root);
}

describe('buildOperation', () => {
  test('wraps a mutation with variable definitions and a selection set', () => {
    const f = field(
      `input In { a: String! } type T { id: String } type Mutation { make(input: In!): T }
       type Query { _: String }`,
      'Mutation',
      'make',
    );

    const op = buildOperation('mutation', f);

    assert.equal(op.operationName, 'make');
    assert.deepEqual(op.argNames, ['input']);
    assert.equal(op.query, 'mutation make($input: In!) {\n  make(input: $input) { id __typename }\n}');
  });

  test('gives an argument-less scalar query no var block and no selection set', () => {
    const f = field(`type Query { ping: String }`, 'Query', 'ping');

    const op = buildOperation('query', f);

    assert.deepEqual(op.argNames, []);
    assert.equal(op.query, 'query ping {\n  ping\n}');
  });

  test('preserves the full GraphQL type SDL in variable definitions', () => {
    const f = field(`type Query { search(tags: [String!]): String }`, 'Query', 'search');

    const op = buildOperation('query', f);

    assert.match(op.query, /\$tags: \[String!\]/);
    assert.match(op.query, /search\(tags: \$tags\)/);
  });

  test('selects only as deep as the selectionDepth option', () => {
    const f = field(`type B { x: String } type A { id: ID b: B } type Query { a: A }`, 'Query', 'a');

    const op = buildOperation('query', f, { selectionDepth: 1 });

    assert.equal(op.selection, '{ id __typename }');
  });

  test('expands an interface return type per implementation given the schema option', () => {
    const schema = buildSchema(
      `interface Node { id: ID! } type User implements Node { id: ID! name: String } type Query { node: Node }`,
    );

    const op = buildOperation('query', rootField(schema, 'node'), { schema });

    assert.equal(op.selection, '{ id __typename ... on User { name } }');
  });
});
