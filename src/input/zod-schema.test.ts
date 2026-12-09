import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { buildSchema } from 'graphql';
import { z } from 'zod';
import { renderedInput, rootField } from '../core/fixtures.test.ts';
import { argsToZodShape, type ZodShapeOptions } from './zod-schema.ts';

const schema = buildSchema(/* GraphQL */ `
  input Filter { tag: String, limit: Int }
  enum Color { RED GREEN }
  scalar JSON
  type Query {
    search(
      "the term"
      term: String!
      limit: Int
      tags: [String!]
      filter: Filter
      color: Color
      meta: JSON
    ): String
  }
`);

function searchArgs(options?: ZodShapeOptions) {
  const field = rootField(schema, 'search');
  return argsToZodShape(field.args, options);
}

describe('argsToZodShape', () => {
  test('requires a non-null arg', () => {
    const shape = searchArgs();

    // required: parsing an object without `term` fails
    assert.throws(() => shape.term.parse(undefined));
    assert.equal(shape.term.parse('hi'), 'hi');
  });

  test('lets a nullable arg be omitted', () => {
    const shape = searchArgs();

    // optional: undefined is accepted for a nullable arg
    assert.equal(shape.limit.parse(undefined), undefined);
    assert.equal(shape.limit.parse(3), 3);
  });

  test('maps String to a string', () => {
    const shape = searchArgs();

    const parsed = shape.term.parse('x');

    assert.equal(parsed, 'x');
  });

  test('maps Int to an integer, refusing a float', () => {
    const shape = searchArgs();

    const parse = () => shape.limit.parse(1.5);

    assert.throws(parse);
  });

  test('turns lists into arrays of the element type', () => {
    const shape = searchArgs();

    assert.deepEqual(shape.tags.parse(['a', 'b']), ['a', 'b']);
    assert.throws(() => shape.tags.parse([1]));
  });

  test('turns input objects into nested object schemas', () => {
    const shape = searchArgs();

    assert.deepEqual(shape.filter.parse({ tag: 't', limit: 2 }), { tag: 't', limit: 2 });
  });

  test('rejects an unknown field on an input object rather than dropping it', () => {
    const shape = searchArgs();

    // The advertised JSON Schema says `additionalProperties: false`; the parse
    // has to agree, and say which key was wrong.
    const result = shape.filter.safeParse({ tag: 't', taag: 'typo' });

    assert.equal(result.success, false);
    // Asserted on the issue's code and key, which an agent needs, not on Zod's wording.
    const issue = result.error?.issues[0] as { code?: string; keys?: string[] } | undefined;
    assert.equal(issue?.code, 'unrecognized_keys');
    assert.deepEqual(issue?.keys, ['taag']);
  });

  test('keeps the keys an input object declares intact', () => {
    const shape = searchArgs();

    const parsed = shape.filter.parse({ tag: 't' });

    assert.deepEqual(parsed, { tag: 't' });
  });

  test("accepts an enum's member names only", () => {
    const shape = searchArgs();

    assert.equal(shape.color.parse('RED'), 'RED');
    assert.throws(() => shape.color.parse('BLUE'));
  });

  test('falls back to any for custom scalars (server still validates)', () => {
    const shape = searchArgs();

    assert.deepEqual(shape.meta.parse({ anything: true }), { anything: true });
  });

  test('carries arg descriptions onto the schema', () => {
    const shape = searchArgs();

    assert.equal(shape.term.description, 'the term');
  });
});

describe('argsToZodShape scalar mapping', () => {
  test('maps a custom scalar through a record instead of falling back to any', () => {
    const shape = searchArgs({ scalars: { JSON: z.record(z.string(), z.number()) } });

    assert.deepEqual(shape.meta.parse({ a: 1 }), { a: 1 });
    assert.throws(() => shape.meta.parse({ a: 'not a number' }));
  });

  test('keeps a mapped custom scalar nullable', () => {
    // Still nullable — the mapping supplies the base type, we wrap it.
    const shape = searchArgs({ scalars: { JSON: z.record(z.string(), z.number()) } });

    const parsed = shape.meta.parse(undefined);

    assert.equal(parsed, undefined);
  });

  test('consults a resolver function for a custom scalar', () => {
    const shape = searchArgs({
      scalars: (scalar) => (scalar.name === 'JSON' ? z.string() : undefined),
    });

    assert.equal(shape.meta.parse('raw'), 'raw');
    assert.throws(() => shape.meta.parse({}));
  });

  test('falls through to the built-in mapping when the resolver returns undefined', () => {
    const shape = searchArgs({
      scalars: (scalar) => (scalar.name === 'JSON' ? z.string() : undefined),
    });

    // `String` fell through to the built-in mapping.
    const parsed = shape.term.parse('hi');

    assert.equal(parsed, 'hi');
  });

  test('prefers the mapping over the built-in scalars', () => {
    const shape = searchArgs({ scalars: { String: z.string().email() } });

    assert.equal(shape.term.parse('a@b.com'), 'a@b.com');
    assert.throws(() => shape.term.parse('not-an-email'));
  });

  test('applies a mapped scalar to a list element', () => {
    const shape = searchArgs({ scalars: { String: z.string().min(2) } });

    assert.deepEqual(shape.tags.parse(['ab']), ['ab']);
    assert.throws(() => shape.tags.parse(['a']));
  });

  test('applies a mapped scalar to a nested input-object field', () => {
    const shape = searchArgs({ scalars: { String: z.string().min(2) } });

    assert.deepEqual(shape.filter.parse({ tag: 'ab' }), { tag: 'ab' });
    assert.throws(() => shape.filter.parse({ tag: 'a' }));
  });

  test('still falls back to any for an unmapped custom scalar', () => {
    const shape = searchArgs({ scalars: { Other: z.string() } });

    assert.deepEqual(shape.meta.parse({ anything: true }), { anything: true });
  });
});

describe('argsToZodShape recursive inputs', () => {
  const recursiveSchema = buildSchema(/* GraphQL */ `
    input TreeNode {
      value: String!
      children: [TreeNode!]
    }
    input TreeFilter {
      node: TreeNode!
      depth: Int
    }
    type Query {
      find(filter: TreeFilter!): String
      mutual(a: A!): String
    }
    input A {
      b: B
      label: String!
    }
    input B {
      a: A
      count: Int!
    }
  `);

  function argsFor(fieldName: string) {
    const field = rootField(recursiveSchema, fieldName);
    return argsToZodShape(field.args);
  }

  test('validates arbitrarily deep data against a self-referential input', () => {
    const { filter } = argsFor('find');

    const value = {
      node: { value: 'a', children: [{ value: 'b', children: [{ value: 'c', children: [] }] }] },
      depth: 3,
    };

    assert.deepEqual(filter.parse(value), value);
  });

  // A child missing the required `value` must fail; `z.any()` would accept it.
  const MALFORMED_TREES = [
    { label: 'a child missing its value', value: { node: { value: 'a', children: [{}] } } },
    {
      label: 'a grandchild with a number for its value',
      value: { node: { value: 'a', children: [{ value: 'b', children: [{ value: 1 }] }] } },
    },
  ];

  for (const { label, value } of MALFORMED_TREES) {
    test(`refuses ${label}, since the recursion is modelled, not opaque`, () => {
      const { filter } = argsFor('find');

      const parse = () => filter.parse(value);

      assert.throws(parse);
    });
  }

  test('allows an omitted nullable recursive field', () => {
    const { filter } = argsFor('find');

    const parsed = filter.parse({ node: { value: 'x' } });

    assert.deepEqual(parsed, { node: { value: 'x' } });
  });

  test('accepts an explicit null for a nullable recursive field', () => {
    const { filter } = argsFor('find');
    const withNull = { node: { value: 'x', children: null } };

    const parsed = filter.parse(withNull);

    assert.deepEqual(parsed, withNull);
  });

  test('parses mutually recursive inputs in both directions', () => {
    const { a } = argsFor('mutual');
    const value = { label: 'root', b: { count: 1, a: { label: 'leaf' } } };

    const parsed = a.parse(value);

    assert.deepEqual(parsed, value);
  });

  test('catches a malformed input nested inside a mutual recursion', () => {
    // `count` is required on B, so a malformed nested B is still caught.
    const { a } = argsFor('mutual');

    const parse = () => a.parse({ label: 'root', b: { a: { label: 'leaf' } } });

    assert.throws(parse);
  });
});

describe('unmapped custom scalars', () => {
  const scalarSchema = buildSchema(/* GraphQL */ `
    "An ISO-8601 timestamp, e.g. 2026-08-30T12:00:00Z."
    scalar DateTime
    scalar Undocumented
    type Query {
      at(when: DateTime!, other: Undocumented!): String
    }
  `);

  function atArgs(options?: ZodShapeOptions) {
    const field = rootField(scalarSchema, 'at');
    return argsToZodShape(field.args, options);
  }

  // The SDL is where a custom scalar's wire format is documented; describing the
  // arg as nothing but the scalar's name leaves an agent guessing at it.
  test('carry the scalar description through, since it documents the format', () => {
    assert.equal(
      atArgs().when.description,
      'Custom scalar DateTime — An ISO-8601 timestamp, e.g. 2026-08-30T12:00:00Z.',
    );
  });

  test('fall back to the name alone when undocumented', () => {
    assert.equal(atArgs().other.description, 'Custom scalar Undocumented');
  });

  test('still give way to an explicit scalars mapping instead of the fallback', () => {
    const { when } = atArgs({ scalars: { DateTime: z.string().min(4) } });

    assert.equal(when.parse('2026-08-30'), '2026-08-30');
    assert.throws(() => when.parse('no'));
  });
});

describe('argsToZodShape repeated input types', () => {
  // Four tables filtering through one another, which is what a generated CRUD
  // schema looks like: a task filters by its runs, a run filters back by its
  // task. Every column filter is the same `StringFilter` type, over and over.
  const crud = buildSchema(/* GraphQL */ `
    input StringFilter {
      eq: String
      ne: String
      contains: String
      OR: [StringFilter!]
      AND: [StringFilter!]
    }
    input TaskFilters {
      id: StringFilter
      name: StringFilter
      runs: RunFilters
      triggers: TriggerFilters
      OR: [TaskFilters!]
      NOT: TaskFilters
    }
    input RunFilters {
      id: StringFilter
      status: StringFilter
      task: TaskFilters
      steps: StepFilters
      OR: [RunFilters!]
    }
    input StepFilters {
      id: StringFilter
      run: RunFilters
      task: TaskFilters
      OR: [StepFilters!]
    }
    input TriggerFilters {
      id: StringFilter
      task: TaskFilters
      OR: [TriggerFilters!]
    }
    type Query {
      tasks(where: TaskFilters): String
    }
  `);

  const whereShape = () => {
    const field = rootField(crud, 'tasks');
    return argsToZodShape(field.args);
  };

  test('shares a type met by several routes as one instance, not a copy per route', () => {
    const task = shapeOf(whereShape().where);

    // `TaskFilters.id` and `RunFilters.id` are both `StringFilter`. Reached by
    // different routes they used to be rebuilt into distinct-but-identical
    // schemas, which the JSON Schema render then had to write out twice.
    const run = shapeOf(task.runs);

    assert.equal(unwrap(task.id), unwrap(run.id));
  });

  test('shares one instance with a type reached back through a longer cycle', () => {
    const task = shapeOf(whereShape().where);

    const step = shapeOf(shapeOf(task.runs).steps);

    assert.equal(unwrap(step.id), unwrap(task.id));
    assert.equal(unwrap(step.run), unwrap(task.runs));
  });

  test('parses a value that crosses the shared types', () => {
    const { where } = whereShape();
    const value = {
      id: { eq: 'a' },
      runs: { status: { contains: 'ok' }, task: { name: { eq: 'b' } } },
    };

    const parsed = where.parse(value);

    assert.deepEqual(parsed, value);
  });

  // `RunFilters` has no `name`, and a shared-by-mistake schema would take it.
  const CROSSED_FIELDS = [
    { label: 'a number for a run id filter', value: { runs: { id: 1 } } },
    { label: 'a number for a string equality', value: { id: { eq: 5 } } },
  ];

  for (const { label, value } of CROSSED_FIELDS) {
    test(`still validates each type's own fields, since sharing does not flatten them: refuses ${label}`, () => {
      const { where } = whereShape();

      const parse = () => where.parse(value);

      assert.throws(parse);
    });
  }
});

describe('nullBranches', () => {
  const listSchema = buildSchema(/* GraphQL */ `
    input Where { eq: String }
    type Query {
      rows(where: Where, tags: [String], ids: [String!]): String
    }
  `);
  const rowsArgs = (options?: ZodShapeOptions) => argsToZodShape(rootField(listSchema, 'rows').args, options);

  test('still accepts an explicit null for a nullable argument by default', () => {
    // The default has to keep working: passing `null` to clear a field is a
    // real GraphQL idiom, and `'never'` trades it away deliberately.
    const args = searchArgs();

    assert.equal(z.object(args).safeParse({ term: 't', limit: null }).success, true);
  });

  test("still accepts an absent nullable argument under 'never'", () => {
    // Absent is still fine — `required` is what carries that, which is the
    // whole argument for the branch being redundant.
    const parsed = z.object(searchArgs({ nullBranches: 'never' }));

    const result = parsed.safeParse({ term: 't' });

    assert.equal(result.success, true);
  });

  test("rejects an explicit null under 'never'", () => {
    const parsed = z.object(searchArgs({ nullBranches: 'never' }));

    const result = parsed.safeParse({ term: 't', limit: null });

    assert.equal(result.success, false);
  });

  test('renders null branches by default', () => {
    const rendered = renderedInput(searchArgs());

    assert.match(rendered, /"null"/);
  });

  test("leaves no null branch under 'never' in a schema with no nullable elements", () => {
    // `search` has `[String!]`, so every nullable position here is a property
    // and every one of them should lose its branch.
    const rendered = renderedInput(searchArgs({ nullBranches: 'never' }));

    assert.doesNotMatch(rendered, /"null"/);
  });

  // `[String]` permits a null *element*, and an element cannot be absent —
  // there is no hole in a JSON array — so dropping the branch there would
  // change the type rather than compress it.
  for (const nullBranches of ['always', 'never'] as const) {
    test(`keeps the null branch of a nullable list element under '${nullBranches}'`, () => {
      const args = rowsArgs({ nullBranches });

      const result = z.object(args).safeParse({ tags: ['a', null] });

      assert.equal(result.success, true, `nullBranches: '${nullBranches}' rejected a null element`);
    });

    test(`refuses a null element of a non-null-element list under '${nullBranches}'`, () => {
      const args = rowsArgs({ nullBranches });

      const result = z.object(args).safeParse({ ids: ['a', null] });

      assert.equal(result.success, false);
    });
  }

  describe('a `$ref` sitting under a null wrapper', () => {
    // This is the shape with no legal draft-07 rendering: siblings of `$ref`
    // are ignored and strict validators reject them, so a consumer can neither
    // keep the combinator nor collapse it.
    const shared = buildSchema(/* GraphQL */ `
      input Filter { eq: String }
      type Query {
        rows(a: Filter, b: Filter, c: Filter): String
      }
    `);
    const argsOf = (options?: ZodShapeOptions) => argsToZodShape(rootField(shared, 'rows').args, options);

    const refUnderNull = (rendered: string) =>
      (rendered.match(/\{"anyOf":\[\{"\$ref":"[^"]+"\},\{"type":"null"\}\]\}/g) ?? []).length;

    test('renders one by default', () => {
      const rendered = renderedInput(argsOf());

      assert.ok(refUnderNull(rendered) > 0, 'expected the default to produce the shape');
    });

    test("is removed under 'never'", () => {
      const rendered = renderedInput(argsOf({ nullBranches: 'never' }));

      assert.equal(refUnderNull(rendered), 0);
    });
  });

  test("materially shrinks a filter-heavy schema under 'never'", () => {
    // Optionality is stated twice today and the second statement is the
    // expensive one — on a filter-per-column schema it is most of the nodes.
    const cols = ['id', 'name', 'email', 'status', 'createdAt', 'updatedAt'];
    const wide = buildSchema(/* GraphQL */ `
      input StringFilter { eq: String ne: String lt: String gt: String like: String }
      input Where { ${cols.map((c) => `${c}: StringFilter`).join(' ')} }
      type Query { rows(where: Where): String }
    `);
    const argsOf = (options?: ZodShapeOptions) => argsToZodShape(rootField(wide, 'rows').args, options);

    const before = renderedInput(argsOf()).length;

    const after = renderedInput(argsOf({ nullBranches: 'never' })).length;

    assert.ok(after < before * 0.85, `expected a real cut, got ${before} → ${after}`);
  });
});

/**
 * The schema behind a field's optional/lazy wrappers, so two references to one
 * input type can be compared by identity.
 *
 * Follows `unwrap()` on the nullability wrappers and `schema` on a lazy node.
 */
function unwrap(schema: unknown): unknown {
  let current = schema as { unwrap?: () => unknown; schema?: unknown };
  for (let i = 0; i < 8; i++) {
    if (typeof current?.unwrap === 'function') {
      current = current.unwrap() as typeof current;
    } else if (current?.schema) {
      current = current.schema as typeof current;
    } else {
      break;
    }
  }
  return current;
}

/** The unwrapped object's field shape. */
function shapeOf(schema: unknown): Record<string, unknown> {
  return (unwrap(schema) as { shape: Record<string, unknown> }).shape;
}

describe('inputField', () => {
  // Two tables whose filters reference each other through relation filters —
  // the shape that made a real listing 92% `definitions`.
  const schema = buildSchema(/* GraphQL */ `
    input StringFilter {
      eq: String
      contains: String
    }
    input TriggerListRelationFilter {
      every: TriggerFilters
      some: TriggerFilters
    }
    input TriggerFilters {
      id: StringFilter
      tasks: TaskListRelationFilter
    }
    input TaskListRelationFilter {
      every: TaskFilters
      some: TaskFilters
    }
    input TaskFilters {
      id: StringFilter
      triggers: TriggerListRelationFilter
    }
    input RequiredWhere {
      id: StringFilter!
      name: StringFilter
    }
    type Query {
      tasks(where: TaskFilters): String
      strict(where: RequiredWhere): String
    }
  `);
  const argsOf = (fieldName: string, options?: ZodShapeOptions) =>
    argsToZodShape(rootField(schema, fieldName).args, options);
  const noRelations: ZodShapeOptions = {
    inputField: (field) => !/ListRelationFilter/.test(String(field.type)),
  };

  test('removes a pruned field from the advertised schema', () => {
    const rendered = renderedInput(argsOf('tasks', noRelations));

    assert.doesNotMatch(rendered, /triggers/);
  });

  test('leaves the field that carries the actual capability untouched', () => {
    const rendered = renderedInput(argsOf('tasks', noRelations));

    assert.match(rendered, /"eq"/);
  });

  // The point of pruning at the walk rather than after it: the type is never
  // visited, so it cannot be left behind as an orphan `definitions` entry
  // that costs bytes while nothing references it.
  for (const orphan of ['TriggerListRelationFilter', 'TaskListRelationFilter', 'TriggerFilters']) {
    test(`drops from definitions anything reached only through a pruned field: ${orphan}`, () => {
      const rendered = renderedInput(argsOf('tasks', noRelations));

      assert.doesNotMatch(rendered, new RegExp(orphan), `${orphan} survived the prune`);
    });
  }

  test('cuts most of the schema on this shape by pruning the relation closure', () => {
    const before = renderedInput(argsOf('tasks')).length;

    const after = renderedInput(argsOf('tasks', noRelations)).length;

    assert.ok(after < before * 0.6, `expected a large cut, got ${before} → ${after}`);
  });

  test('throws on pruning a non-null field rather than shipping a broken tool', () => {
    // The server still requires it, so the tool would be advertised as callable
    // and rejected on every call — a failure an agent cannot diagnose from the
    // tool it was given.
    assert.throws(
      () => argsOf('strict', { inputField: (field) => field.name !== 'id' }),
      /pruned `RequiredWhere.id`, which is non-null/,
    );
  });

  test('still prunes a nullable sibling of a non-null field', () => {
    const rendered = renderedInput(argsOf('strict', { inputField: (field) => field.name !== 'name' }));

    assert.doesNotMatch(rendered, /"name"/);
  });

  test('keeps the non-null field beside a pruned sibling', () => {
    const rendered = renderedInput(argsOf('strict', { inputField: (field) => field.name !== 'name' }));

    assert.match(rendered, /"id"/);
  });

  describe('a callback given the parent type', () => {
    // `StringFilter.eq` goes; `StringFilter.contains`, asked about the same way, stays.
    const options: ZodShapeOptions = {
      inputField: (field, parent) => {
        const isStringEquals = parent.name === 'StringFilter' && field.name === 'eq';
        return !isStringEquals;
      },
    };

    test('prunes the field it names on that type', () => {
      const rendered = renderedInput(argsOf('tasks', options));

      assert.doesNotMatch(rendered, /"eq"/);
    });

    test('spares the other fields of that type', () => {
      const rendered = renderedInput(argsOf('tasks', options));

      assert.match(rendered, /"contains"/);
    });
  });

  test('renders byte-identically to no callback at all when keeping every field', () => {
    const kept = renderedInput(argsOf('tasks', { inputField: () => true }));

    assert.equal(kept, renderedInput(argsOf('tasks')));
  });

  test('leaves an empty object, not a crash, when pruning every field of a type', () => {
    // Degenerate but coherent: the argument survives and accepts `{}`. Better
    // than a throw, which would punish a broad predicate for a type the caller
    // may never have meant to reach.
    const rendered = renderedInput(argsOf('tasks', { inputField: (_field, parent) => parent.name !== 'StringFilter' }));

    assert.match(rendered, /"properties":\{\}/);
    assert.doesNotMatch(rendered, /"eq"/);
  });
});

describe('nullBranches byType', () => {
  // A mutation taking both a filter and a patch: the case a per-field mode
  // cannot express, because both arguments sit on the same field.
  const schema = buildSchema(/* GraphQL */ `
    input StringFilter {
      eq: String
      contains: String
    }
    input TaskFilters {
      id: StringFilter
      name: StringFilter
    }
    input TaskUpdate {
      name: String
      notes: String
    }
    type Task {
      id: ID!
    }
    type Mutation {
      updateTask(where: TaskFilters, set: TaskUpdate, dryRun: Boolean): Task
    }
  `);
  const args = rootField(schema, 'updateTask', 'Mutation').args;
  const render = (options?: ZodShapeOptions) => renderedInput(argsToZodShape(args, options));
  /** The null branches surviving anywhere in the rendered schema. */
  const branches = (rendered: string) => (rendered.match(/"null"/g) ?? []).length;

  describe('a filter family set to never, beside a patch', () => {
    const options: ZodShapeOptions = {
      nullBranches: { byType: (type) => (/Filter/.test(type.name) ? 'never' : 'always') },
    };

    test('drops its branches', () => {
      // `where` is a `TaskFilters`, so the argument itself loses its branch too —
      // "wherever it appears" includes the top-level position, which is the one
      // rendering the `anyOf: [{$ref}, {type: 'null'}]` that has no legal draft-07
      // form. Keying by the *containing* type could never have reached it.
      const rendered = render(options);

      assert.doesNotMatch(rendered, /"where":\{"anyOf"/);
    });

    test('leaves the patch its own branches', () => {
      // `TaskUpdate` is untouched, so clearing a column still type-checks.
      const rendered = render(options);

      assert.match(rendered, /"set":\{"anyOf"/);
    });
  });

  test('follows the type in the position, not the type containing it', () => {
    // `TaskFilters.name` is a `StringFilter`, so sparing `TaskFilters` and
    // pruning `StringFilter` still drops the branch on that field.
    const rendered = render({
      nullBranches: { byType: (type) => (type.name === 'StringFilter' ? 'never' : 'always') },
    });

    assert.match(rendered, /"where":\{"anyOf"/);
    assert.doesNotMatch(rendered, /"name":\{"anyOf"/);
  });

  test('renders a nullable scalar with a null branch by default', () => {
    const all = render();

    assert.match(all, /"dryRun":\{"type":\["boolean","null"\]/);
  });

  test('governs scalars and enums too', () => {
    const noScalars = render({
      nullBranches: { byType: (type) => (type.name === 'Boolean' ? 'never' : 'always') },
    });

    assert.match(noScalars, /"dryRun":\{"type":"boolean"\}/);
  });

  test("matches the plain string form exactly with 'never' everywhere", () => {
    // The object form is a widening, not a second implementation.
    const byType = render({ nullBranches: { byType: () => 'never' } });

    assert.equal(byType, render({ nullBranches: 'never' }));
  });

  test("matches the default with 'always' everywhere", () => {
    const byType = render({ nullBranches: { byType: () => 'always' } });

    assert.equal(byType, render());
  });

  test('makes the rendered body unambiguous by keying on the type', () => {
    // Every use of a named type resolves to the same mode, so a type cannot
    // render one way here and another way there — the property that keeps it
    // safe under a downstream `$defs` flatten, where the per-field callback is
    // not.
    const byType = render({
      nullBranches: { byType: (type) => (/Filter/.test(type.name) ? 'never' : 'always') },
    });

    assert.ok(branches(byType) < branches(render()), 'expected the filter branches to be gone');
    // The `$ref`-plus-null combinator — the shape with no legal draft-07 form —
    // is gone from every filter position. It survives on `set`, and that is the
    // trade being made rather than a leak: `TaskUpdate` was asked for `'always'`.
    assert.doesNotMatch(byType, /\{"\$ref":"[^"]*(?:TaskFilters|StringFilter)"\},\{"type":"null"\}/);
  });

  describe('a list of a governed type', () => {
    // The named type is what is asked about, so the wrapper does not change the
    // answer — but a nullable *element* is exempt either way, since an element
    // can be null and never absent.
    const listSchema = buildSchema(/* GraphQL */ `
      input F {
        eq: String
      }
      type Query {
        q(a: [F], b: [F]): String
      }
    `);
    const listArgs = rootField(listSchema, 'q').args;

    test('follows that type', () => {
      const rendered = renderedInput(argsToZodShape(listArgs, { nullBranches: { byType: () => 'never' } }));

      assert.doesNotMatch(rendered, /"a":\{"anyOf"/);
    });

    test('keeps the null branch of a nullable element', () => {
      // The element keeps its branch: `[F]` permits a null element.
      const rendered = renderedInput(argsToZodShape(listArgs, { nullBranches: { byType: () => 'never' } }));

      assert.match(rendered, /"items":\{"anyOf"/);
    });
  });
});

describe('nullBranches byParent', () => {
  // A filter's null branches sit on its scalar leaves, whose own types are
  // `String` and `Status`, so only a rule keyed on the enclosing filter reaches them.
  const schema = buildSchema(/* GraphQL */ `
    enum Status {
      OPEN
      DONE
    }
    input StringFilter {
      eq: String
      contains: String
      in: [String]
    }
    input StatusFilter {
      eq: Status
    }
    input TaskFilter {
      name: StringFilter
      notes: StringFilter
      status: StatusFilter
    }
    input TaskInput {
      name: String
      status: Status
      tags: [String]
    }
    type Task {
      id: ID!
    }
    type Mutation {
      updateTask(where: TaskFilter, set: TaskInput, dryRun: Boolean): Task
    }
  `);
  const args = rootField(schema, 'updateTask', 'Mutation').args;
  const render = (options?: ZodShapeOptions) => renderedInput(argsToZodShape(args, options));
  /** One property of one `$defs` entry, rendered back to JSON. */
  const propertyOf = (rendered: string, type: string, field: string) =>
    JSON.stringify(JSON.parse(rendered).$defs[type].properties[field]);
  const filtersNever: ZodShapeOptions = {
    nullBranches: { byParent: (inputType) => (inputType.name.endsWith('Filter') ? 'never' : 'always') },
  };

  const filterLeaves = [
    ['StringFilter', 'eq', 'a scalar'],
    ['StringFilter', 'in', 'a list'],
    ['StatusFilter', 'eq', 'an enum'],
    ['TaskFilter', 'name', 'an input object'],
  ] as const;
  for (const [type, field, kind] of filterLeaves) {
    test(`drops the null branch of ${kind} field in a filter (${type}.${field})`, () => {
      const rendered = render(filtersNever);

      assert.doesNotMatch(propertyOf(rendered, type, field), /^\{"anyOf"|"type":\["[a-z]+","null"\]\}$/);
    });
  }

  const inputLeaves = [
    ['name', 'a scalar', /"type":\["string","null"\]/],
    ['status', 'an enum', /^\{"anyOf":\[\{"type":"string","enum".*\{"type":"null"\}\]\}$/],
    ['tags', 'a list', /^\{"anyOf":\[\{"type":"array".*\{"type":"null"\}\]\}$/],
  ] as const;
  for (const [field, kind, pattern] of inputLeaves) {
    test(`keeps the null branch of ${kind} field in an input type (TaskInput.${field})`, () => {
      const rendered = render(filtersNever);

      assert.match(propertyOf(rendered, 'TaskInput', field), pattern);
    });
  }

  test('keeps the null branch of a nullable element of a filter list', () => {
    // An element can be null but never absent, so its branch is the type itself.
    const rendered = render(filtersNever);

    assert.equal(propertyOf(rendered, 'StringFilter', 'in'), '{"type":"array","items":{"type":["string","null"]}}');
  });

  test('leaves a root argument the default mode when no byType is given', () => {
    const rendered = render(filtersNever);

    assert.match(rendered, /"where":\{"anyOf"/);
    assert.match(rendered, /"dryRun":\{"type":\["boolean","null"\]\}/);
  });

  test('decides a root argument by a byType given beside it', () => {
    const rendered = render({ nullBranches: { byParent: () => 'always', byType: () => 'never' } });

    assert.doesNotMatch(rendered, /"where":\{"anyOf"/);
    assert.match(rendered, /"dryRun":\{"type":"boolean"\}/);
  });

  test('does not ask that byType about input fields', () => {
    const rendered = render({ nullBranches: { byParent: () => 'always', byType: () => 'never' } });

    assert.equal(propertyOf(rendered, 'StringFilter', 'eq'), '{"type":["string","null"]}');
  });

  test("matches the plain string form exactly with 'never' everywhere", () => {
    const byParent = render({ nullBranches: { byParent: () => 'never', byType: () => 'never' } });

    assert.equal(byParent, render({ nullBranches: 'never' }));
  });

  test("matches the default with 'always' everywhere", () => {
    const byParent = render({ nullBranches: { byParent: () => 'always' } });

    assert.equal(byParent, render());
  });

  test('renders a type reused across columns as one body', () => {
    // `StringFilter` is reached through both `name` and `notes`; `contains` belongs to it alone.
    const rendered = render(filtersNever);

    assert.equal(rendered.split('"contains"').length - 1, 1);
  });

  describe('on a filter-per-column schema', () => {
    // The issue's measure: a rule naming the filter types, written each way.
    const columns = ['title', 'notes', 'owner', 'project', 'label', 'priority'];
    const wide = buildSchema(/* GraphQL */ `
      input StringFilter { eq: String ne: String contains: String startsWith: String in: [String!] }
      input IntFilter { eq: Int lt: Int gt: Int in: [Int!] }
      input TaskFilter {
        ${columns.map((column) => `${column}: StringFilter`).join('\n')}
        size: IntFilter
        and: [TaskFilter!]
      }
      input TaskInput { ${columns.map((column) => `${column}: String`).join('\n')} }
      type Task { id: ID! }
      type Mutation { updateTasks(where: TaskFilter, set: TaskInput): [Task!]! }
    `);
    const wideArgs = rootField(wide, 'updateTasks', 'Mutation').args;
    const size = (options?: ZodShapeOptions) => renderedInput(argsToZodShape(wideArgs, options)).length;
    const isFilter = (name: string) => name.endsWith('Filter');

    const byType = () => size({ nullBranches: { byType: (type) => (isFilter(type.name) ? 'never' : 'always') } });
    const byParent = () => size({ nullBranches: { byParent: (type) => (isFilter(type.name) ? 'never' : 'always') } });

    test('cuts the rendering by more than 15%', () => {
      const all = size();

      const cut = byParent();

      assert.ok(cut < all * 0.85, `expected a real cut, got ${all} → ${cut}`);
    });

    test('renders smaller than byType on the same rule, which misses the leaves', () => {
      const perType = byType();

      const perParent = byParent();

      assert.ok(perParent < perType, `byType ${perType}, byParent ${perParent}`);
    });
  });
});
