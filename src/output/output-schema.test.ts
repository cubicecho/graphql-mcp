import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { buildSchema, Kind, parse, type SelectionSetNode } from 'graphql';
import { z } from 'zod';
import { buildTools } from '../catalog/tools.ts';
import { fieldType, makeTodoSchema, named, rootField } from '../core/fixtures.test.ts';
import type { AnyZodType, ZodShape } from '../core/zod-compat.ts';
import { createLocalExecutor } from '../runtime/executor.ts';
import { buildOutputSchema } from './output-schema.ts';
import { buildSelectionSet } from './selection.ts';

/**
 * The object schema behind whatever list/nullable wrappers a field carries.
 *
 * Typed against `ZodShape` rather than `z.ZodObject<...>`: the object class
 * takes different type parameters under the two majors this package peers
 * against, and `shape` is all these tests read.
 */
function unwrap(schema: AnyZodType): { shape: ZodShape } {
  let current: AnyZodType = schema;
  for (;;) {
    if (current instanceof z.ZodNullable || current instanceof z.ZodOptional) {
      current = current.unwrap() as AnyZodType;
    } else if (current instanceof z.ZodArray) {
      current = current.element as AnyZodType;
    } else {
      return current as unknown as { shape: ZodShape };
    }
  }
}

describe('buildOutputSchema leaf types', () => {
  test('maps a scalar return type to that scalar, not an object', () => {
    const schema = buildOutputSchema(fieldType('type Query { name: String }', 'name'));

    assert.equal(schema.parse('hi'), 'hi');
    assert.equal(schema.parse(null), null);
    assert.throws(() => schema.parse(42));
  });

  test('rejects null for a non-null scalar', () => {
    const schema = buildOutputSchema(fieldType('type Query { name: String! }', 'name'));

    assert.equal(schema.parse('hi'), 'hi');
    assert.throws(() => schema.parse(null));
  });

  test('maps an enum return type to the enum values', () => {
    const schema = buildOutputSchema(fieldType('enum S { A B } type Query { s: S! }', 's'));

    assert.equal(schema.parse('A'), 'A');
    assert.throws(() => schema.parse('C'));
  });

  test('falls back to a described any for an unmapped custom scalar', () => {
    const schema = buildOutputSchema(fieldType('scalar JSON type Query { j: JSON! }', 'j'));

    assert.deepEqual(schema.parse({ any: 'thing' }), { any: 'thing' });
  });

  test('retypes custom scalars on the output side through the scalars option', () => {
    const schema = buildOutputSchema(fieldType('scalar DateTime type Query { at: DateTime! }', 'at'), {
      maxDepth: 2,
      scalars: { DateTime: z.string() },
    });

    assert.equal(schema.parse('2026-08-30'), '2026-08-30');
    assert.throws(() => schema.parse(123));
  });
});

describe('buildOutputSchema object types', () => {
  test('types scalar leaves', () => {
    const schema = buildOutputSchema(fieldType('type T { a: String b: Int! } type Query { t: T! }', 't'));

    const shape = unwrap(schema).shape;

    assert.equal(shape.a.parse('hello'), 'hello');
    assert.equal(shape.b.parse(42), 42);
    assert.throws(() => shape.b.parse('nope'));
  });

  test('types __typename as the literal type name', () => {
    const schema = buildOutputSchema(fieldType('type T { a: String b: Int! } type Query { t: T! }', 't'));

    const shape = unwrap(schema).shape;

    assert.equal(shape.__typename.parse('T'), 'T');
    assert.throws(() => shape.__typename.parse('Other'));
  });

  test('produces an array schema for list return types, not an object', () => {
    const sdl = 'type T { a: String! } type Query { ts: [T!]! }';

    const schema = buildOutputSchema(fieldType(sdl, 'ts'));

    assert.deepEqual(schema.parse([{ a: 'x', __typename: 'T' }]), [{ a: 'x', __typename: 'T' }]);
    assert.throws(() => schema.parse({ a: 'x', __typename: 'T' }));
  });

  test('accepts null in nullable fields but not in non-null fields', () => {
    const sdl = 'type T { maybe: String required: String! } type Query { t: T! }';

    const shape = unwrap(buildOutputSchema(fieldType(sdl, 't'))).shape;

    assert.equal(shape.maybe.parse(null), null);
    assert.throws(() => shape.required.parse(null));
  });

  test('carries field descriptions onto the schema', () => {
    const sdl = 'type T { "The id." id: String! } type Query { t: T! }';

    const shape = unwrap(buildOutputSchema(fieldType(sdl, 't'))).shape;

    assert.equal(shape.id.description, 'The id.');
  });

  test('expands nested objects up to maxDepth', () => {
    const sdl = 'type B { x: String! } type A { id: String! b: B! } type Query { a: A! }';

    const shape = unwrap(buildOutputSchema(fieldType(sdl, 'a'))).shape;

    assert.ok(shape.id);
    assert.ok(shape.b);
    assert.ok(unwrap(shape.b).shape.x);
  });

  test('omits nested objects entirely at depth 1, matching the selection set', () => {
    const sdl = 'type B { x: String! } type A { id: String! b: B! } type Query { a: A! }';

    const shape = unwrap(buildOutputSchema(fieldType(sdl, 'a'), { maxDepth: 1 })).shape;

    assert.ok(shape.id);
    assert.ok(shape.__typename);
    assert.equal(shape.b, undefined);
  });

  test('skips fields that require non-null arguments without defaults', () => {
    const sdl = 'type A { id: String! child(n: Int!): String } type Query { a: A! }';

    const shape = unwrap(buildOutputSchema(fieldType(sdl, 'a'))).shape;

    assert.ok(shape.id);
    assert.equal(shape.child, undefined);
  });

  test('stops cyclic types at the repeated type', () => {
    const sdl = 'type User { id: String! friends: [User!]! } type Query { user: User! }';

    const shape = unwrap(buildOutputSchema(fieldType(sdl, 'user'), { maxDepth: 10 })).shape;

    // `friends` expands once, and the User inside it drops its own `friends`.
    const friend = unwrap(shape.friends).shape;
    assert.ok(shape.id);
    assert.ok(friend.id);
    assert.equal(friend.friends, undefined);
  });
});

describe('buildOutputSchema abstract types', () => {
  test('gives an interface only its own fields', () => {
    const sdl = `
      interface Node { id: String! }
      type T implements Node { id: String! name: String! }
      type Query { n: Node! }
    `;

    const shape = unwrap(buildOutputSchema(fieldType(sdl, 'n'))).shape;

    assert.ok(shape.id);
    assert.equal(shape.name, undefined);
    // The concrete implementation's name comes back, so only a string is known.
    assert.equal(shape.__typename.parse('T'), 'T');
  });

  describe('a union', () => {
    const sdl = `
      type A { x: String! }
      type B { y: Int! }
      union R = A | B
      type Query { r: R! }
    `;

    test('accepts any member shape', () => {
      const schema = buildOutputSchema(fieldType(sdl, 'r'));

      assert.deepEqual(schema.parse({ x: 'hi', __typename: 'A' }), { x: 'hi', __typename: 'A' });
      assert.deepEqual(schema.parse({ y: 1, __typename: 'B' }), { y: 1, __typename: 'B' });
    });

    test("refuses one member's shape under another member's __typename", () => {
      // `x` belongs to A, so claiming to be B with A's shape fails.
      const schema = buildOutputSchema(fieldType(sdl, 'r'));

      const parse = () => schema.parse({ x: 'hi', __typename: 'B' });

      assert.throws(parse);
    });
  });
});

describe('buildOutputSchema on real results', () => {
  // The strongest guarantee: what a generated tool's operation actually returns
  // must validate against the descriptor's outputSchema.
  const cases = [
    { tool: 'todos', variables: {} },
    { tool: 'todo', variables: { id: 'todo-1' } },
    { tool: 'create_todo', variables: { input: { userId: 'user-1', description: 'new' } } },
  ];

  for (const { tool, variables } of cases) {
    test(`accepts ${tool} results in its outputSchema`, async () => {
      const { schema, root } = makeTodoSchema();
      const executor = createLocalExecutor(schema, { rootValue: root });
      const descriptor = named(buildTools(schema), tool);
      assert.ok(descriptor);

      const result = await executor({
        query: descriptor.query,
        variables,
        operationName: descriptor.operationName,
      });

      assert.equal(result.errors, undefined);

      // Keyed by the GraphQL field name (`operationName`), not the tool name —
      // the two differ whenever `nameCase` rewrites the field name.
      const data = result.data as Record<string, unknown>;
      descriptor.outputSchema.parse(data[descriptor.operationName]);
    });
  }

  test('accepts a null result for a nullable return type', async () => {
    const { schema, root } = makeTodoSchema();
    const executor = createLocalExecutor(schema, { rootValue: root });
    // `todo(id): Todo` is nullable, and the fixture returns null for a miss.
    const descriptor = named(buildTools(schema), 'todo');
    assert.ok(descriptor);

    const result = await executor({
      query: descriptor.query,
      variables: { id: 'does-not-exist' },
      operationName: descriptor.operationName,
    });

    const data = result.data as Record<string, unknown>;
    assert.equal(data.todo, null);
    assert.equal(descriptor.outputSchema.parse(data.todo), null);
  });
});

describe('buildOutputSchema scalar descriptions', () => {
  // Input and output sides share `builtinScalar`, so a scalar reads the same
  // whichever direction it appears in.
  test('carries the SDL description of an unmapped scalar on the output side too', () => {
    const sdl = '"An ISO-8601 timestamp." scalar DateTime type Query { at: DateTime! }';

    const schema = buildOutputSchema(fieldType(sdl, 'at'));

    assert.equal(schema.description, 'Custom scalar DateTime — An ISO-8601 timestamp.');
  });

  test('falls back to the name alone for an undocumented scalar', () => {
    const schema = buildOutputSchema(fieldType('scalar Blob type Query { b: Blob! }', 'b'));

    assert.equal(schema.description, 'Custom scalar Blob');
  });
});

/** Dotted paths of every field a selection set asks for, fragments flattened into their parent. */
function selectedPaths(selectionSet: SelectionSetNode, prefix = ''): string[] {
  return selectionSet.selections.flatMap((selection) => {
    if (selection.kind === Kind.INLINE_FRAGMENT) {
      return selectedPaths(selection.selectionSet, prefix);
    }
    if (selection.kind !== Kind.FIELD) {
      return [];
    }
    const path = `${prefix}${selection.name.value}`;
    const nested = selection.selectionSet ? selectedPaths(selection.selectionSet, `${path}.`) : [];
    return [path, ...nested];
  });
}

/** Dotted paths of every key an output schema describes, union members flattened into their parent. */
function describedPaths(schema: AnyZodType, prefix = ''): string[] {
  let current: AnyZodType = schema;
  while (current instanceof z.ZodNullable || current instanceof z.ZodOptional || current instanceof z.ZodArray) {
    current = (current instanceof z.ZodArray ? current.element : current.unwrap()) as AnyZodType;
  }
  if (current instanceof z.ZodUnion) {
    return (current.options as AnyZodType[]).flatMap((member) => describedPaths(member, prefix));
  }
  if (current instanceof z.ZodObject) {
    return Object.entries(current.shape as ZodShape).flatMap(([name, field]) => [
      `${prefix}${name}`,
      ...describedPaths(field, `${prefix}${name}.`),
    ]);
  }
  return [];
}

describe('buildOutputSchema and buildSelectionSet', () => {
  const sdl = /* GraphQL */ `
    interface Node { id: ID! }
    enum Status { DRAFT LIVE }
    type Tag implements Node { id: ID! label: String owner: User }
    type Post implements Node { id: ID! author: User! status: Status }
    type User implements Node {
      id: ID!
      name: String
      tags: [Tag!]!
      friend: User
      avatar(size: Int!): String
      posts(first: Int = 2): [Post]
    }
    union Hit = User | Post | Tag
    type Query { user: User node: Node hits: [Hit!]! }
  `;
  const schema = buildSchema(sdl);
  const MODES = [
    { label: 'with interfaces as declared', given: undefined },
    { label: 'with interfaces expanded', given: schema },
  ];

  for (const field of ['user', 'node', 'hits']) {
    for (const depth of [1, 2, 3, 4]) {
      for (const { label, given } of MODES) {
        test(`cover exactly the same fields of ${field} at depth ${depth}, ${label}`, () => {
          const type = rootField(schema, field).type;

          const selection = parse(buildSelectionSet(type, { maxDepth: depth, schema: given })).definitions[0];
          const described = new Set(describedPaths(buildOutputSchema(type, { maxDepth: depth, schema: given })));

          assert.equal(selection.kind, Kind.OPERATION_DEFINITION);
          const selected = new Set(selectedPaths(selection.selectionSet));
          assert.deepEqual([...described].sort(), [...selected].sort());
          assert.ok(selected.size > 0);
        });
      }
    }
  }

  describe('an expanded interface', () => {
    const output = buildOutputSchema(rootField(schema, 'node').type, { maxDepth: 2, schema });

    test('is one object per implementation', () => {
      const post = { id: '1', status: null, author: { id: '2', name: null, __typename: 'User' }, __typename: 'Post' };

      const parsed = output.parse(post);

      assert.deepEqual(parsed, post);
    });

    test('tells the implementations apart by __typename, refusing an unknown one', () => {
      const result = output.safeParse({ id: '1', __typename: 'Nope' });

      assert.equal(result.success, false);
    });
  });
});
