import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  buildClientSchema,
  buildSchema,
  type GraphQLObjectType,
  type GraphQLSchema,
  introspectionFromSchema,
} from 'graphql';
import { defaultOf } from '../catalog/tools.ts';
import { defaultJsonOf } from '../input/zod-schema.ts';
import { buildSelectionSet } from '../output/selection.ts';
import { declaredDefault, isRequiredArgument } from './declared-default.ts';

const SDL = 'enum Order { ASC DESC } type T { a(n: Int! = 3, order: Order! = DESC): Int b: Int } type Query { t: T }';

/** The same schema as SDL, from introspection (no AST; graphql 17 keeps defaults in `default`). */
const SCHEMAS: ReadonlyArray<readonly [string, GraphQLSchema]> = [
  ['from SDL', buildSchema(SDL)],
  ['from introspection', buildClientSchema(introspectionFromSchema(buildSchema(SDL)))],
];

for (const [built, schema] of SCHEMAS) {
  describe(`declared defaults of a schema built ${built}`, () => {
    const field = (schema.getType('T') as GraphQLObjectType).getFields().a;
    const [n, order] = field.args;

    test('finds the default', () => {
      assert.ok(declaredDefault(n));
    });

    test('treats a defaulted non-null argument as optional', () => {
      assert.equal(isRequiredArgument(n), false);
    });

    test('reads the default as the JSON a caller sends', () => {
      assert.equal(defaultJsonOf(n), 3);
      assert.equal(defaultJsonOf(order), 'DESC');
    });

    test('prints the default as a GraphQL literal', () => {
      assert.equal(defaultOf(n), '3');
      assert.equal(defaultOf(order), 'DESC');
    });

    test('selects a field whose only non-null arguments have defaults', () => {
      const selection = buildSelectionSet((schema.getQueryType() as GraphQLObjectType).getFields().t.type);

      assert.match(selection, /\ba\b/);
    });
  });
}

test('finds no default where none is declared', () => {
  const schema = buildSchema('type Query { f(id: ID!): Int }');

  const [id] = (schema.getQueryType() as GraphQLObjectType).getFields().f.args;

  assert.equal(declaredDefault(id), undefined);
  assert.equal(isRequiredArgument(id), true);
});
