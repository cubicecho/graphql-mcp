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
import { rootField } from './fixtures.test.ts';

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

    const DEFAULTS = [
      { name: 'n', arg: n, json: 3, literal: '3' },
      { name: 'order', arg: order, json: 'DESC', literal: 'DESC' },
    ];

    for (const { name, arg, json } of DEFAULTS) {
      test(`reads the default of ${name} as the JSON a caller sends: ${json}`, () => {
        const value = defaultJsonOf(arg);

        assert.equal(value, json);
      });
    }

    for (const { name, arg, literal } of DEFAULTS) {
      test(`prints the default of ${name} as a GraphQL literal: ${literal}`, () => {
        const printed = defaultOf(arg);

        assert.equal(printed, literal);
      });
    }

    test('selects a field whose only non-null arguments have defaults', () => {
      const selection = buildSelectionSet(rootField(schema, 't').type);

      assert.match(selection, /\ba\b/);
    });
  });
}

test('finds no default where none is declared', () => {
  const [id] = rootField(buildSchema('type Query { f(id: ID!): Int }'), 'f').args;

  const found = declaredDefault(id);

  assert.equal(found, undefined);
});

test('treats an undefaulted non-null argument as required', () => {
  const [id] = rootField(buildSchema('type Query { f(id: ID!): Int }'), 'f').args;

  const required = isRequiredArgument(id);

  assert.equal(required, true);
});
