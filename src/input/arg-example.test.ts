import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { buildSchema, type GraphQLArgument, GraphQLList } from 'graphql';
import { TOOL_DEFAULTS } from '../core/defaults.ts';
import { rootField } from '../core/fixtures.test.ts';
import { buildArgExample, exampleForType } from './arg-example.ts';

const schema = buildSchema(/* GraphQL */ `
  enum Direction {
    ASC
    DESC
  }
  scalar DateTime
  input StringFilter {
    eq: String
    contains: String
  }
  input OrderByField {
    direction: Direction!
    priority: Int!
  }
  input TaskOrderBy {
    startedAt: OrderByField
    name: OrderByField
  }
  input TaskFilters {
    name: StringFilter
    OR: [TaskFilters!]
    NOT: TaskFilters
  }
  input TaskInput {
    name: String!
    done: Boolean!
    ratio: Float!
    id: ID!
    due: DateTime!
    tags: [String!]!
  }
  input Defaults {
    limit: Int! = 25
    dir: Direction! = DESC
  }
  input SelfNonNull {
    self: SelfNonNull!
    name: String!
  }
  input Empty {
    _unused: String
  }
  # All-optional with a scalar first field, the shape every generated update
  # input has: no nesting to reveal, and the first column is the primary key.
  input UpdateTaskInput {
    id: String
    name: String
    enabled: Boolean
  }
  # All-optional, but the first field is a list of objects — nesting the
  # fallback exists to show, arriving wrapped rather than bare.
  input ListFirst {
    tags: [StringFilter!]
    name: String
  }
  input Narrow {
    a: StringFilter!
  }
  input Wide {
    a: StringFilter!
    b: StringFilter!
    c: StringFilter!
    d: StringFilter!
    e: StringFilter!
    f: StringFilter!
    g: StringFilter!
    h: StringFilter!
    i: StringFilter!
    j: StringFilter!
    k: StringFilter!
    l: StringFilter!
    m: StringFilter!
    n: StringFilter!
    o: StringFilter!
    p: StringFilter!
    q: StringFilter!
    r: StringFilter!
    s: StringFilter!
    t: StringFilter!
  }
  type Task {
    id: ID!
  }
  type Query {
    filtered(where: TaskFilters, orderBy: [TaskOrderBy!], limit: Int, when: DateTime): [Task!]!
    created(input: TaskInput!, defaults: Defaults, cyclic: SelfNonNull, wide: Wide, narrow: Narrow): Task
    prefilled(where: TaskFilters = { name: { eq: "x" } }, tags: [String!] = ["a"]): Task
    updated(set: UpdateTaskInput, where: TaskFilters, listFirst: ListFirst): Task
  }
`);

const args = (fieldName: string): Map<string, GraphQLArgument> =>
  new Map(rootField(schema, fieldName).args.map((arg) => [arg.name, arg]));

const inputType = (name: string) => schema.getType(name) as never;

describe('buildArgExample', () => {
  test('shows every required field of an input object', () => {
    assert.equal(
      buildArgExample(args('created').get('input') as GraphQLArgument),
      '{"name":"string","done":true,"ratio":0,"id":"string","due":"<DateTime>","tags":["string"]}',
    );
  });

  test('still shows the first field of an all-optional object', () => {
    // A required-only rule renders `{}` here, which teaches nothing — and this
    // is exactly the shape that caused the measured failures: an optional outer
    // object wrapping a required inner one.
    assert.equal(buildArgExample(args('filtered').get('where') as GraphQLArgument), '{"name":{"eq":"string"}}');
  });

  test('gives no example for an all-optional object whose first field is a scalar', () => {
    // The fallback is for `orderBy` — an optional outer object wrapping a
    // required inner one. A flat bag of scalars has no nesting to reveal, so
    // showing one arbitrary optional key under a "required fields only" banner
    // states something false about the one field it names. Worse, on an update
    // input that key is the primary key, and `set: {"id":"string"}` above a
    // `where` keyed on `id` reads as "this is how you address the row".
    assert.equal(buildArgExample(args('updated').get('set') as GraphQLArgument), undefined);
  });

  test('keeps the fallback when the first field is a list of objects', () => {
    // Structural is the test, not "is an object" — a list wrapping an object
    // shows the same nesting one field deeper.
    assert.equal(buildArgExample(args('updated').get('listFirst') as GraphQLArgument), '{"tags":[{"eq":"string"}]}');
  });

  test('leaves alone the filter the narrowed fallback was built for', () => {
    // The `where` on the same field still renders: its first field is an
    // object, so there is nesting to show.
    assert.equal(buildArgExample(args('updated').get('where') as GraphQLArgument), '{"name":{"eq":"string"}}');
  });

  test('renders one element for a list and a member name for an enum', () => {
    // `"desc"` is what a model writes when it pattern-matches the field name.
    // The member's spelling is the whole point of showing one.
    assert.equal(
      buildArgExample(args('filtered').get('orderBy') as GraphQLArgument),
      '[{"startedAt":{"direction":"ASC","priority":0}}]',
    );
  });

  test("prefers a field's own default over a placeholder", () => {
    // Accurate, and the enum default arrives as its SDL name rather than
    // whatever internal value the schema happens to bind to it.
    assert.equal(buildArgExample(args('created').get('defaults') as GraphQLArgument), '{"limit":25,"dir":"DESC"}');
  });

  test('drops the field rather than the example on an optional cycle', () => {
    // TaskFilters.OR/NOT refer back to TaskFilters. The `name` branch is still
    // worth printing.
    const example = buildArgExample(args('filtered').get('where') as GraphQLArgument);
    assert.equal(example, '{"name":{"eq":"string"}}');
  });

  test('abandons the whole example on a required cycle', () => {
    // `SelfNonNull.self` has no finite literal, so any example omits a required
    // field — valid-looking JSON the server rejects, which is the failure this
    // module exists to remove rather than relocate.
    assert.equal(buildArgExample(args('created').get('cyclic') as GraphQLArgument), undefined);
  });

  test('reaches an optional field within the depth budget', () => {
    const where = args('filtered').get('where') as GraphQLArgument;

    const example = buildArgExample(where, 2);

    assert.equal(example, '{"name":{"eq":"string"}}');
  });

  test('drops an optional example the depth budget cannot see inside', () => {
    // `where` is optional all the way down, so one level of budget reaches
    // `name` but cannot look inside it — and `{"name":{}}` names a key while
    // showing nothing, so the example is dropped rather than half-built.
    const where = args('filtered').get('where') as GraphQLArgument;

    const example = buildArgExample(where, 1);

    assert.equal(example, undefined);
  });

  test('expands required fields past the depth budget', () => {
    // Required fields are unaffected by the budget: this one is three deep.
    const input = args('created').get('input') as GraphQLArgument;

    const example = buildArgExample(input, 1);

    assert.equal(example, '{"name":"string","done":true,"ratio":0,"id":"string","due":"<DateTime>","tags":["string"]}');
  });

  test('turns the example off at depth 0', () => {
    assert.equal(buildArgExample(args('filtered').get('where') as GraphQLArgument, 0), undefined);
  });

  // The argument line already carries `\`limit\`: \`Int\``; a bare `0` under it
  // is noise.
  for (const name of ['limit', 'when']) {
    test(`gives the scalar argument ${name} no example`, () => {
      const arg = args('filtered').get(name) as GraphQLArgument;

      const example = buildArgExample(arg);

      assert.equal(example, undefined);
    });
  }

  // The description prints that default as a GraphQL literal one line up, and
  // two literals in two syntaxes read as one.
  for (const { label, name } of [
    { label: 'an object', name: 'where' },
    { label: 'a list', name: 'tags' },
  ]) {
    test(`gives an argument with ${label} default no example: ${name}`, () => {
      const arg = args('prefilled').get(name) as GraphQLArgument;

      const example = buildArgExample(arg);

      assert.equal(example, undefined);
    });
  }

  test('drops an example that outgrows the budget rather than truncating it', () => {
    const wide = args('created').get('wide') as GraphQLArgument;

    const example = buildArgExample(wide);

    assert.equal(example, undefined);
  });

  test('renders the same shape when it is narrow enough', () => {
    // The same shape renders fine narrower, so it is the length that
    // disqualified the wide one and not a rendering failure.
    const narrow = args('created').get('narrow') as GraphQLArgument;

    const example = buildArgExample(narrow);

    assert.equal(example, '{"a":{"eq":"string"}}');
    assert.ok((example as string).length < TOOL_DEFAULTS.maxExampleChars);
  });
});

describe('exampleForType', () => {
  test('renders a named input type directly', () => {
    assert.equal(exampleForType(inputType('OrderByField')), '{"direction":"ASC","priority":0}');
  });

  test('renders nothing for an object with nothing worth showing', () => {
    // `{}` is not an example; it is the absence of one.
    assert.equal(exampleForType(inputType('Empty'), 0), undefined);
  });

  test('gives no example for a non-input type', () => {
    assert.equal(exampleForType(inputType('Direction')), undefined);
  });

  for (const { label, type } of [
    { label: 'a list', type: () => new GraphQLList(inputType('StringFilter')) },
    { label: 'a list of lists', type: () => new GraphQLList(new GraphQLList(inputType('StringFilter'))) },
  ]) {
    test(`gives no example for ${label} of an object with nothing worth showing`, () => {
      const example = exampleForType(type());

      assert.equal(example, undefined);
    });
  }
});
