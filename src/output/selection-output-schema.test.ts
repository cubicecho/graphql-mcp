import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { buildSchema, type OperationDefinitionNode, parse } from 'graphql';
import { z } from 'zod';
import { buildOperationTools } from '../catalog/operations.ts';
import { makeTodoSchema, named, TODO_FRAGMENTS, TODO_OPERATIONS } from '../core/fixtures.test.ts';
import type { AnyZodType } from '../core/zod-compat.ts';
import type { ScalarMapping } from '../input/zod-schema.ts';
import { createLocalExecutor } from '../runtime/executor.ts';
import { buildSelectionOutputSchema, unwrappedRootKey } from './selection-output-schema.ts';

/** Books and films, behind both a union and an interface. */
const MEDIA_SDL = /* GraphQL */ `
  interface Node {
    id: ID!
  }
  type Book implements Node {
    id: ID!
    "The book's title."
    title: String!
    pages: Int
  }
  type Film implements Node {
    id: ID!
    title: String!
    minutes: Int!
  }
  "Implemented by nothing."
  interface Orphan {
    id: ID!
  }
  union Media = Book | Film
  enum Kind {
    BOOK
    FILM
  }
  type Query {
    media: [Media!]!
    node(id: ID!): Node
    book: Book
    books: [Book!]!
    "How many items there are."
    count: Int!
    kind: Kind
    orphan: Orphan
  }
`;

/**
 * The output schema of the first operation in `document`, over {@link MEDIA_SDL}. The document is not validated,
 * so a test can hand it a selection the schema does not have.
 */
function outputOf(document: string, scalars?: ScalarMapping): AnyZodType {
  const parsed = parse(document);
  const operation = parsed.definitions.find(
    (definition): definition is OperationDefinitionNode => definition.kind === 'OperationDefinition',
  );
  assert.ok(operation);
  return buildSelectionOutputSchema(buildSchema(MEDIA_SDL), operation, parsed, scalars);
}

/** {@link unwrappedRootKey} for the first operation in `document`, over {@link MEDIA_SDL}. */
function rootKeyOf(document: string): string | undefined {
  const parsed = parse(document);
  const operation = parsed.definitions.find(
    (definition): definition is OperationDefinitionNode => definition.kind === 'OperationDefinition',
  );
  assert.ok(operation);
  return unwrappedRootKey(buildSchema(MEDIA_SDL), operation, parsed);
}

/** Whether `schema` accepts `value`. */
function accepts(schema: AnyZodType, value: unknown): boolean {
  return schema.safeParse(value).success;
}

describe('buildSelectionOutputSchema', () => {
  const ROWS: Array<{ does: string; document: string; value: unknown; accepted: boolean }> = [
    {
      does: 'accepts the fields of a named fragment spread',
      document: 'query q { book { ...F } } fragment F on Book { id title }',
      value: { id: '1', title: 'Dune' },
      accepted: true,
    },
    {
      does: 'requires every field a named fragment selects',
      document: 'query q { book { ...F } } fragment F on Book { id title }',
      value: { id: '1' },
      accepted: false,
    },
    {
      does: 'requires a field from a fragment spread inside a fragment',
      document: 'query q { book { ...F } } fragment F on Book { id ...G } fragment G on Book { title }',
      value: { id: '1' },
      accepted: false,
    },
    {
      does: 'accepts a union member with its own branch',
      document: 'query q { media { __typename ... on Book { title } ... on Film { minutes } } }',
      value: [
        { __typename: 'Book', title: 'Dune' },
        { __typename: 'Film', minutes: 155 },
      ],
      accepted: true,
    },
    {
      does: "rejects a union member that has another member's fields",
      document: 'query q { media { __typename ... on Book { title } ... on Film { minutes } } }',
      value: [{ __typename: 'Book', minutes: 155 }],
      accepted: false,
    },
    {
      does: 'accepts a union member no fragment selected, with only its __typename',
      document: 'query q { media { __typename ... on Book { title } } }',
      value: [{ __typename: 'Film' }],
      accepted: true,
    },
    {
      does: 'rejects a __typename the union does not have',
      document: 'query q { media { __typename ... on Book { title } } }',
      value: [{ __typename: 'Song' }],
      accepted: false,
    },
    {
      does: 'applies a fragment on an interface to the union members that implement it',
      document: 'query q { media { ... on Node { id } } }',
      value: [{}],
      accepted: false,
    },
    {
      does: 'accepts an interface implementation with only the shared fields',
      document: 'query q { node(id: "1") { id __typename ... on Film { minutes } } }',
      value: { id: '1', __typename: 'Book' },
      accepted: true,
    },
    {
      does: "requires an interface implementation's fragment fields",
      document: 'query q { node(id: "1") { id __typename ... on Film { minutes } } }',
      value: { id: '1', __typename: 'Film' },
      accepted: false,
    },
    {
      does: 'accepts null for a nullable interface field',
      document: 'query q { node(id: "1") { id } }',
      value: null,
      accepted: true,
    },
    {
      does: 'accepts the aliased key',
      document: 'query q { book { name: title } }',
      value: { name: 'Dune' },
      accepted: true,
    },
    {
      does: 'rejects the field name in place of its alias',
      document: 'query q { book { name: title } }',
      value: { title: 'Dune' },
      accepted: false,
    },
    {
      does: 'rejects one object for a list field',
      document: 'query q { books { id } }',
      value: { id: '1' },
      accepted: false,
    },
    {
      does: 'accepts an empty list',
      document: 'query q { books { id } }',
      value: [],
      accepted: true,
    },
    {
      does: 'accepts null for a nullable field',
      document: 'query q { book { pages } }',
      value: { pages: null },
      accepted: true,
    },
    {
      does: 'rejects null for a non-null field',
      document: 'query q { book { title } }',
      value: { title: null },
      accepted: false,
    },
    {
      does: 'accepts a field under @include left out',
      document: 'query q($on: Boolean!) { book { id title @include(if: $on) } }',
      value: { id: '1' },
      accepted: true,
    },
    {
      does: 'accepts a field under @skip left out',
      document: 'query q($on: Boolean!) { book { id title @skip(if: $on) } }',
      value: { id: '1' },
      accepted: true,
    },
    {
      does: 'accepts the fields of a fragment under @include left out',
      document: 'query q($on: Boolean!) { book { id ... @include(if: $on) { title } } }',
      value: { id: '1' },
      accepted: true,
    },
    {
      does: 'keeps a field under a literal @include(if: true) required',
      document: 'query q { book { id title @include(if: true) } }',
      value: { id: '1' },
      accepted: false,
    },
    {
      does: 'keeps a field required when another selection of it is unconditional',
      document: 'query q($on: Boolean!) { book { title title @include(if: $on) } }',
      value: {},
      accepted: false,
    },
    {
      does: "types an object's __typename as its name",
      document: 'query q { book { __typename } }',
      value: { __typename: 'Film' },
      accepted: false,
    },
    {
      does: 'unwraps a single root field',
      document: 'query q { count }',
      value: 3,
      accepted: true,
    },
    {
      does: 'keys a multi-root operation by response name',
      document: 'query q { total: count kind }',
      value: { total: 3, kind: 'BOOK' },
      accepted: true,
    },
    {
      does: 'requires every root field of a multi-root operation',
      document: 'query q { total: count kind }',
      value: { total: 3 },
      accepted: false,
    },
    {
      does: 'keeps a single conditional root field keyed',
      document: 'query q($on: Boolean!) { count @include(if: $on) }',
      value: {},
      accepted: true,
    },
    {
      does: 'rejects a value outside an enum',
      document: 'query q { kind }',
      value: 'SONG',
      accepted: false,
    },
    {
      does: 'accepts anything for a field the schema does not have',
      document: 'query q { book { nope } }',
      value: { nope: [1, 2] },
      accepted: true,
    },
    {
      does: 'ignores a directive other than @include and @skip',
      document: 'query q { book { id title @tag } }',
      value: { id: '1' },
      accepted: false,
    },
    {
      does: 'accepts any __typename on an interface nothing implements',
      document: 'query q { orphan { id __typename } }',
      value: { id: '1', __typename: 'Stray' },
      accepted: true,
    },
    {
      does: 'accepts anything for an operation on a root type the schema does not have',
      document: 'mutation m { count }',
      value: 'anything',
      accepted: true,
    },
    {
      does: 'ends a fragment cycle instead of recursing forever',
      document: 'query q { book { ...F } } fragment F on Book { id ...F }',
      value: { id: '1' },
      accepted: true,
    },
  ];

  for (const { does, document, value, accepted } of ROWS) {
    test(does, () => {
      const schema = outputOf(document);

      const result = accepts(schema, value);

      assert.equal(result, accepted);
    });
  }

  test('keeps the fields of the widest branch when __typename is not selected', () => {
    const schema = outputOf('query q { node(id: "1") { id ... on Film { minutes } } }');

    const parsed = schema.parse({ id: '1', minutes: 155 });

    assert.deepEqual(parsed, { id: '1', minutes: 155 });
  });

  test('maps scalars through the scalar mapping', () => {
    const schema = outputOf('query q { book { id } }', { ID: z.number() });

    const result = accepts(schema, { id: '1' });

    assert.equal(result, false);
  });

  test("describes a field with the schema's description", () => {
    const schema = outputOf('query q { count }');

    const description = schema.description;

    assert.equal(description, 'How many items there are.');
  });
});

describe('buildSelectionOutputSchema on real results', () => {
  // The strongest guarantee: what an operation tool actually returns must validate against its outputSchema.
  const CASES: Array<{ tool: string; variables: Record<string, unknown>; root: string }> = [
    { tool: 'list_todos', variables: {}, root: 'todos' },
    { tool: 'one_todo', variables: { id: 'todo-1' }, root: 'todo' },
    { tool: 'add_todo', variables: { input: { userId: 'user-1', description: 'new' } }, root: 'createTodo' },
  ];

  for (const { tool, variables, root } of CASES) {
    test(`accepts what ${tool} returns`, async () => {
      const { schema, root: rootValue } = makeTodoSchema();
      const executor = createLocalExecutor(schema, { rootValue });
      const descriptor = named(buildOperationTools(schema, [TODO_OPERATIONS, TODO_FRAGMENTS]), tool);
      const result = await executor({ query: descriptor.query, variables, operationName: descriptor.operationName });

      const parsed = descriptor.outputSchema.safeParse(result.data?.[root]);

      assert.equal(parsed.success, true);
    });
  }

  test('accepts what a multi-root operation returns, keyed by root field', async () => {
    const { schema, root: rootValue } = makeTodoSchema();
    const executor = createLocalExecutor(schema, { rootValue });
    const [descriptor] = buildOperationTools(schema, [
      `query board($deep: Boolean!) {
        open: todos(status: OPEN) { ...TodoFields __typename }
        first: todo(id: "todo-1") { completed createdBy @include(if: $deep) { id todos { id } } }
      }`,
      TODO_FRAGMENTS,
    ]);
    const result = await executor({
      query: descriptor.query,
      variables: { deep: true },
      operationName: descriptor.operationName,
    });

    const parsed = descriptor.outputSchema.safeParse(result.data);

    assert.equal(parsed.success, true);
  });
});

describe('unwrappedRootKey', () => {
  const ROWS = [
    { label: 'the field name of one root field', document: '{ count }', expected: 'count' },
    { label: 'the alias of one aliased root field', document: '{ total: count }', expected: 'total' },
    { label: 'nothing for two root fields', document: '{ count book { title } }', expected: undefined },
    {
      label: 'nothing for one conditional root field',
      document: 'query ($on: Boolean!) { count @include(if: $on) }',
      expected: undefined,
    },
    {
      label: 'the key of a root field only a literal @include keeps',
      document: '{ count @include(if: true) }',
      expected: 'count',
    },
    { label: 'nothing when the schema has no such root type', document: 'mutation { count }', expected: undefined },
  ];

  for (const row of ROWS) {
    test(`gives ${row.label}`, () => {
      const key = rootKeyOf(row.document);

      assert.equal(key, row.expected);
    });
  }
});
