import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { buildSchema, type GraphQLObjectType } from 'graphql';
import { TOOL_DEFAULTS } from '../core/defaults.ts';
import { fieldType } from '../core/fixtures.test.ts';
import { buildSelectionSet, selectionGaps } from './selection.ts';

describe('buildSelectionSet', () => {
  test('scalar return types have no selection set', () => {
    const type = fieldType(`type Query { name: String }`, 'name');
    assert.equal(buildSelectionSet(type), '');
  });

  test('selects scalar leaves and always includes __typename', () => {
    const type = fieldType(`type T { a: String b: Int } type Query { t: T }`, 't');
    assert.equal(buildSelectionSet(type), '{ a b __typename }');
  });

  test('descends into nested objects up to maxDepth', () => {
    const sdl = `type B { x: String } type A { id: String b: B } type Query { a: A }`;
    const type = fieldType(sdl, 'a');
    assert.equal(buildSelectionSet(type, 2), '{ id b { x __typename } __typename }');
  });

  test('depth 1 omits nested objects entirely', () => {
    const sdl = `type B { x: String } type A { id: String b: B } type Query { a: A }`;
    const type = fieldType(sdl, 'a');
    assert.equal(buildSelectionSet(type, 1), '{ id __typename }');
  });

  test('skips fields that require arguments', () => {
    const sdl = `type A { id: String child(n: Int!): String } type Query { a: A }`;
    const type = fieldType(sdl, 'a');
    assert.equal(buildSelectionSet(type), '{ id __typename }');
  });

  test('selects a field whose non-null argument has a default', () => {
    const sdl = `type A { id: String thumb(crop: Boolean! = false): String } type Query { a: A }`;
    assert.equal(buildSelectionSet(fieldType(sdl, 'a')), '{ id thumb __typename }');
  });

  test('guards against recursive types via the path', () => {
    // User -> todos: [Todo] -> createdBy: User would recurse forever.
    const sdl = `
      type User { id: String todos: [Todo!] }
      type Todo { id: String createdBy: User }
      type Query { user: User }
    `;
    const type = fieldType(sdl, 'user');
    // Under todos, `createdBy: User` would re-enter User; the cycle guard prunes
    // that whole field rather than recursing, so it never appears.
    const result = buildSelectionSet(type, 5);
    assert.equal(result, '{ id todos { id __typename } __typename }');
    assert.notEqual(result.includes('createdBy'), true);
  });

  test('unwraps NonNull and List wrappers', () => {
    const sdl = `type T { a: String } type Query { ts: [T!]! }`;
    const type = fieldType(sdl, 'ts');
    assert.equal(buildSelectionSet(type), '{ a __typename }');
  });
});

describe('selectionGaps needArguments', () => {
  test('lists a field the selection skips for a required argument, with that argument', () => {
    const sdl = `type A { id: String image(size: Int!, crop: Boolean = false): String } type Query { a: A }`;
    assert.deepEqual(selectionGaps(fieldType(sdl, 'a')).needArguments, ['A.image(size: Int!)']);
  });

  test('does not list a field whose arguments are optional or defaulted', () => {
    const sdl = `type A { id: String image(size: Int, crop: Boolean! = false): String } type Query { a: A }`;
    assert.deepEqual(selectionGaps(fieldType(sdl, 'a')).needArguments, []);
  });

  test('is empty for a leaf return type', () => {
    assert.deepEqual(selectionGaps(fieldType(`type Query { name(id: ID!): String }`, 'name')).needArguments, []);
  });

  test('reaches nested types only as deep as the selection does', () => {
    const sdl = `
      type B { x: String rate(currency: String!): Float }
      type A { id: String b: B }
      type Query { a: A }
    `;
    assert.deepEqual(selectionGaps(fieldType(sdl, 'a'), 2).needArguments, ['B.rate(currency: String!)']);
    assert.deepEqual(selectionGaps(fieldType(sdl, 'a'), 1).needArguments, []);
  });

  test('lists the fields of union members and names each type once however often it recurs', () => {
    const sdl = `
      type User { id: String avatar(size: Int!): String friend: User }
      type Bot { id: String owner: User }
      union Actor = User | Bot
      type Query { actors: [Actor!]! }
    `;
    assert.deepEqual(selectionGaps(fieldType(sdl, 'actors'), 3).needArguments, ['User.avatar(size: Int!)']);
  });
});

/**
 * A schema with a `node: Node` query and `count` implementations of `Node`, each adding a field named after itself.
 *
 * @param count - How many implementations to declare.
 * @returns The schema and the `node` field's return type.
 */
function nodeSchema(count: number) {
  const implementations = Array.from(
    { length: count },
    (_, index) => `type T${index} implements Node { id: ID! f${index}: String }`,
  );
  const schema = buildSchema(`interface Node { id: ID! } ${implementations.join(' ')} type Query { node: Node }`);
  return { schema, type: (schema.getQueryType() as GraphQLObjectType).getFields().node.type };
}

describe('interface expansion', () => {
  const sdl = `
    interface Node { id: ID! }
    type User implements Node { id: ID! name: String avatar(size: Int!): String }
    type Post implements Node { id: ID! title: String author: User }
    type Tag implements Node { id: ID! }
    type Query { node: Node }
  `;
  const schema = buildSchema(sdl);
  const node = (schema.getQueryType() as GraphQLObjectType).getFields().node.type;

  test('without a schema an interface selects only its own fields', () => {
    assert.equal(buildSelectionSet(node), '{ id __typename }');
  });

  test('with a schema each implementation adds a fragment of the fields it adds', () => {
    assert.equal(
      buildSelectionSet(node, 2, schema),
      '{ id __typename ... on User { name } ... on Post { title author { id name __typename } } }',
    );
  });

  test('an implementation adds no nested object past the depth limit', () => {
    assert.equal(buildSelectionSet(node, 1, schema), '{ id __typename ... on User { name } ... on Post { title } }');
  });

  test('an implementation field that needs an argument is named once, under the implementation', () => {
    assert.deepEqual(selectionGaps(node, 2, schema), { needArguments: ['User.avatar(size: Int!)'], unexpanded: [] });
  });

  test(`expands up to ${TOOL_DEFAULTS.maxImplementations} implementations and names a wider interface instead`, () => {
    const atCap = nodeSchema(TOOL_DEFAULTS.maxImplementations);
    assert.match(buildSelectionSet(atCap.type, 2, atCap.schema), /\.\.\. on T0 \{ f0 \}/);
    assert.deepEqual(selectionGaps(atCap.type, 2, atCap.schema).unexpanded, []);

    const over = nodeSchema(TOOL_DEFAULTS.maxImplementations + 1);
    assert.equal(buildSelectionSet(over.type, 2, over.schema), '{ id __typename }');
    assert.deepEqual(selectionGaps(over.type, 2, over.schema).unexpanded, [
      `Node (${TOOL_DEFAULTS.maxImplementations + 1})`,
    ]);
  });
});
