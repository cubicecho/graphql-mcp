import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  buildClientSchema,
  buildSchema,
  GraphQLInt,
  GraphQLObjectType,
  GraphQLSchema,
  GraphQLString,
  introspectionFromSchema,
} from 'graphql';
import { z } from 'zod';
import { TOOL_DEFAULTS } from '../core/defaults.ts';
import { makeTodoSchema, named, renderedInput, setMcpExtensions, TODO_TOOL_NAMES } from '../core/fixtures.test.ts';
import type { NullBranchesByParent, NullBranchesByType } from '../input/zod-schema.ts';
import { applyNameCase, buildTools } from './tools.ts';

/** A schema with one interface small enough to expand and one with too many implementations. */
function interfaceSchema(): GraphQLSchema {
  const wide = Array.from(
    { length: TOOL_DEFAULTS.maxImplementations + 1 },
    (_, index) => `type W${index} implements Wide { id: ID! }`,
  ).join(' ');
  return buildSchema(`
      interface Node { id: ID! }
      type User implements Node { id: ID! name: String }
      interface Wide { id: ID! }
      ${wide}
      type Query { node(id: ID!): Node wide: Wide }
    `);
}

describe('buildTools', () => {
  test('creates one tool per query and mutation field', () => {
    const { schema } = makeTodoSchema();

    const tools = buildTools(schema);

    assert.deepEqual(tools.map((t) => t.name).sort(), TODO_TOOL_NAMES);
  });

  test('names tools in snake_case by default', () => {
    const schema = buildSchema(`
      type Query {
        getHTTPResponse: String
        already_snake: String
        userID: String
        me: String
      }
    `);
    assert.deepEqual(
      buildTools(schema)
        .map((t) => t.name)
        .sort(),
      ['already_snake', 'get_http_response', 'me', 'user_id'],
    );
  });

  test("keeps the field name verbatim under nameCase: 'preserve'", () => {
    const { schema } = makeTodoSchema();

    const tools = buildTools(schema, { nameCase: 'preserve' });

    assert.deepEqual(tools.map((t) => t.name).sort(), ['createTodo', 'setCompleted', 'todo', 'todos']);
  });

  test('keeps the real field name in the title and description', () => {
    const { schema } = makeTodoSchema();

    const createTodo = named(buildTools(schema), 'create_todo');

    assert.equal(createTodo.title, 'Create Todo');
    assert.match(createTodo.description, /`createTodo`/);
    assert.match(createTodo.query, /createTodo\(/);
  });

  test('lets toolName win over nameCase without re-casing it', () => {
    const { schema } = makeTodoSchema();

    const tools = buildTools(schema, { toolName: (field) => `gqlDo_${field.name}` });

    assert.ok(tools.every((t) => t.name.startsWith('gqlDo_')));
  });

  test('falls back to the default name when toolName returns undefined', () => {
    // The point of the fallback: rename one field, leave the rest alone,
    // without the caller reimplementing `nameCase` for the pass-through.
    const { schema } = makeTodoSchema();
    const tools = buildTools(schema, {
      toolName: (field) => (field.name === 'todo' ? 'fetch_one_todo' : undefined),
    });

    const names = tools.map((t) => t.name);

    assert.ok(names.includes('fetch_one_todo'));
    assert.ok(names.includes('create_todo'), `expected the default casing, got ${names.join(', ')}`);
  });

  test('still respects nameCase when toolName declines, rather than the built-in default', () => {
    const { schema } = makeTodoSchema();

    const tools = buildTools(schema, { nameCase: 'preserve', toolName: () => undefined });

    assert.ok(tools.map((t) => t.name).includes('createTodo'));
  });

  const NAME_CASE_ROWS: Array<{ name: string; nameCase?: 'snake' | 'preserve'; expected: string }> = [
    // A hand-rolled snake_case agrees with this one until an acronym run:
    // the naive `/[A-Z]/` replacement gives `parse_u_r_l_filter`.
    { name: 'parseURLFilter', expected: 'parse_url_filter' },
    { name: 'createTodo', expected: 'create_todo' },
    { name: 'createTodo', nameCase: 'preserve', expected: 'createTodo' },
  ];

  describe('applyNameCase', () => {
    for (const { name, nameCase, expected } of NAME_CASE_ROWS) {
      test(`cases ${name} under ${nameCase ?? 'the default'} as ${expected}`, () => {
        const cased = applyNameCase(name, nameCase);

        assert.equal(cased, expected);
      });
    }
  });

  test('reproduces the default name, transform included, when toolName delegates to applyNameCase', () => {
    const { schema } = makeTodoSchema();

    const tools = buildTools(schema, {
      toolName: (field) => applyNameCase(field.name.replace(/Todo$/, 'TodoItem')),
    });

    assert.ok(tools.map((t) => t.name).includes('create_todo_item'));
  });

  test('throws when two fields collide under snake_case', () => {
    const schema = buildSchema(`
      type Query {
        myField: String
        my_field: String
      }
    `);
    assert.throws(() => buildTools(schema), /duplicate tool name 'my_field'/);
  });

  test('carries SDL descriptions, signature, and args into the description', () => {
    const { schema } = makeTodoSchema();

    const createTodo = named(buildTools(schema), 'create_todo');

    assert.ok(createTodo);
    assert.match(createTodo.description, /Create a new todo for a user\./);
    assert.match(createTodo.description, /GraphQL mutation: `createTodo` → `Todo!`/);
    assert.match(createTodo.description, /- `input`: `CreateTodoInput!`/);
  });

  const SKIPPED_SDL = `
      type Image { url: String }
      type User { id: ID! avatar(size: Int!): Image balance(currency: String!): Float }
      type Query { user(id: ID!): User me: Image }
    `;

  test('names the fields the selection skipped for required arguments', () => {
    const tools = buildTools(buildSchema(SKIPPED_SDL));

    const user = named(tools, 'user');

    assert.ok(user);
    assert.match(
      user.description,
      /\n\nNot selected, because they require arguments: User\.avatar\(size: Int!\), User\.balance\(currency: String!\)$/,
    );
    // A root field's own arguments are the tool's inputs, not a skipped field.
    assert.doesNotMatch(user.description, /User\.id|user\(id/);
  });

  test('adds no skipped-fields note when the selection skipped nothing', () => {
    const tools = buildTools(buildSchema(SKIPPED_SDL));

    const me = named(tools, 'me');

    assert.doesNotMatch(me.description, /Not selected/);
  });

  test("selects each implementation's fields for a tool returning an interface", () => {
    const tools = buildTools(interfaceSchema());

    const node = named(tools, 'node');

    assert.ok(node);
    assert.match(node.query, /node\(id: \$id\) \{ id __typename \.\.\. on User \{ name \} \}/);
    assert.deepEqual(node.outputSchema.parse({ id: '1', name: 'Ada', __typename: 'User' }), {
      id: '1',
      name: 'Ada',
      __typename: 'User',
    });
  });

  test('says why it could not select the implementations of an interface with too many', () => {
    const tools = buildTools(interfaceSchema());

    const description = named(tools, 'wide').description;

    const { maxImplementations } = TOOL_DEFAULTS;
    assert.match(
      description,
      new RegExp(
        `because it has more than ${maxImplementations} implementations: Wide \\(${maxImplementations + 1}\\)$`,
      ),
    );
  });

  test('marks a query read-only', () => {
    const { schema } = makeTodoSchema();

    const todo = named(buildTools(schema), 'todo');

    assert.equal(todo.annotations.readOnlyHint, true);
    assert.equal(todo.annotations.destructiveHint, false);
  });

  test('marks a mutation destructive', () => {
    const { schema } = makeTodoSchema();

    const createTodo = named(buildTools(schema), 'create_todo');

    assert.equal(createTodo.annotations.readOnlyHint, false);
    assert.equal(createTodo.annotations.destructiveHint, true);
  });

  test('humanizes the title', () => {
    const { schema } = makeTodoSchema();

    const createTodo = named(buildTools(schema), 'create_todo');

    assert.equal(createTodo.title, 'Create Todo');
  });

  test('respects includeQueries / includeMutations', () => {
    const { schema } = makeTodoSchema();

    const onlyMutations = buildTools(schema, { includeQueries: false });

    assert.deepEqual(onlyMutations.map((t) => t.kind).sort(), ['mutation', 'mutation']);
  });

  test('applies the filter and toolName options', () => {
    const { schema } = makeTodoSchema();

    const tools = buildTools(schema, {
      filter: (field) => field.name === 'todo',
      toolName: (field) => `q_${field.name}`,
    });

    assert.deepEqual(
      tools.map((t) => t.name),
      ['q_todo'],
    );
  });

  test('throws on a tool-name collision', () => {
    const schema = buildSchema(`
      type Query { ping: String }
      type Mutation { ping: String }
    `);
    assert.throws(() => buildTools(schema), /duplicate tool name 'ping'/);
  });

  test('keeps the document operation name in descriptors when the tool is renamed', () => {
    const { schema } = makeTodoSchema();
    const tools = buildTools(schema, { toolName: (field) => `q_${field.name}` });

    const todo = named(tools, 'q_todo');

    assert.equal(todo.operationName, 'todo');
    assert.match(todo.query, /^query todo/);
  });
});

describe('buildTools include/exclude rules', () => {
  test('keeps only matching fields under include', () => {
    const { schema } = makeTodoSchema();

    const tools = buildTools(schema, { include: ['Query.*'] });

    assert.deepEqual(tools.map((t) => t.name).sort(), ['todo', 'todos']);
  });

  test('drops matching fields under exclude, which wins over include', () => {
    const { schema } = makeTodoSchema();

    const tools = buildTools(schema, { include: ['*'], exclude: ['set*', 'Query.todo'] });

    assert.deepEqual(tools.map((t) => t.name).sort(), ['create_todo', 'todos']);
  });

  test('composes the rules with the filter callback (all must pass)', () => {
    const { schema } = makeTodoSchema();

    const tools = buildTools(schema, {
      include: ['todo*'],
      filter: (field) => field.name.endsWith('s'),
    });

    assert.deepEqual(
      tools.map((t) => t.name),
      ['todos'],
    );
  });

  test('throws at build time on an invalid rule prefix', () => {
    const { schema } = makeTodoSchema();
    assert.throws(() => buildTools(schema, { exclude: ['Subscription.x'] }), /invalid rule/);
  });
});

describe('buildTools extensions.mcp metadata', () => {
  test('skips the field under hidden', () => {
    const { schema } = makeTodoSchema();
    setMcpExtensions(schema, 'Mutation', 'setCompleted', { hidden: true });

    const names = buildTools(schema).map((t) => t.name);

    assert.ok(!names.includes('set_completed'));
    assert.equal(names.length, TODO_TOOL_NAMES.length - 1);
  });

  test('renames the tool by name, winning over the toolName option', () => {
    const { schema } = makeTodoSchema();
    setMcpExtensions(schema, 'Query', 'todo', { name: 'fetchTodo' });
    const tools = buildTools(schema, { toolName: (field) => `q_${field.name}` });

    const renamed = named(tools, 'fetchTodo');

    assert.ok(renamed);
    assert.equal(renamed.operationName, 'todo');
    assert.ok(named(tools, 'q_todos'));
  });

  test('reflects title in the descriptor and annotations', () => {
    const { schema } = makeTodoSchema();
    setMcpExtensions(schema, 'Query', 'todo', { title: 'Fetch One Todo' });

    const todo = named(buildTools(schema), 'todo');

    assert.equal(todo.title, 'Fetch One Todo');
    assert.equal(todo.annotations.title, 'Fetch One Todo');
  });

  test('replaces the description with extensions.mcp.description', () => {
    const { schema } = makeTodoSchema();
    setMcpExtensions(schema, 'Query', 'todo', { description: 'Replaced.' });

    const todo = named(buildTools(schema), 'todo');

    assert.equal(todo.description, 'Replaced.');
  });

  test('appends extensions.mcp.appendDescription after a blank line', () => {
    const { schema } = makeTodoSchema();
    setMcpExtensions(schema, 'Query', 'todos', { appendDescription: 'Prefer status filters.' });

    const todos = named(buildTools(schema), 'todos');

    assert.match(todos.description, /List every todo/);
    assert.match(todos.description, /\n\nPrefer status filters\.$/);
  });

  test('merges annotations over the kind-derived defaults', () => {
    const { schema } = makeTodoSchema();
    setMcpExtensions(schema, 'Mutation', 'setCompleted', {
      annotations: { destructiveHint: false, idempotentHint: true },
    });

    const tool = named(buildTools(schema), 'set_completed');

    assert.equal(tool.annotations.destructiveHint, false);
    assert.equal(tool.annotations.idempotentHint, true);
    // Untouched defaults survive the merge.
    assert.equal(tool.annotations.openWorldHint, true);
  });

  test('applies selectionDepth per field', () => {
    const { schema } = makeTodoSchema();
    setMcpExtensions(schema, 'Query', 'todo', { selectionDepth: 1 });
    const tools = buildTools(schema);
    const shallow = named(tools, 'todo');

    const deep = named(tools, 'todos');

    // Depth 1 stops before the nested `createdBy` user object.
    assert.ok(!shallow.query.includes('createdBy'));
    assert.ok(deep.query.includes('createdBy'));
  });
});

describe('buildTools decorate', () => {
  test('merges a partial patch onto the descriptor', () => {
    const { schema } = makeTodoSchema();

    const tools = buildTools(schema, {
      decorate: (descriptor, _field, kind) =>
        kind === 'mutation' ? { description: `${descriptor.description}\n\nAsk before writing.` } : undefined,
    });

    assert.match(named(tools, 'create_todo').description, /Ask before writing\.$/);
    assert.doesNotMatch(named(tools, 'todo').description, /Ask before/);
  });

  test('passes decorate the extensions-applied name', () => {
    const { schema } = makeTodoSchema();
    setMcpExtensions(schema, 'Query', 'todo', { name: 'fetchTodo', title: 'From Extensions' });
    const seenNames: string[] = [];

    buildTools(schema, {
      decorate: (descriptor) => {
        seenNames.push(descriptor.name);
        return undefined;
      },
    });

    assert.ok(seenNames.includes('fetchTodo'), `decorate saw ${seenNames.join(', ')}`);
  });

  test('lets a decorate patch win over an extensions-applied title', () => {
    const { schema } = makeTodoSchema();
    setMcpExtensions(schema, 'Query', 'todo', { name: 'fetchTodo', title: 'From Extensions' });

    const tools = buildTools(schema, { decorate: () => ({ title: 'From Decorate' }) });

    assert.equal(named(tools, 'fetchTodo').title, 'From Decorate');
  });

  test('throws on a rename collision introduced by decorate', () => {
    const { schema } = makeTodoSchema();
    assert.throws(() => buildTools(schema, { decorate: () => ({ name: 'same' }) }), /duplicate tool name 'same'/);
  });

  test('also updates annotations.title from a patched title', () => {
    const { schema } = makeTodoSchema();
    const tools = buildTools(schema, {
      decorate: (d) => (d.name === 'todo' ? { title: 'Patched Title' } : undefined),
    });

    const todo = named(tools, 'todo');

    assert.equal(todo.title, 'Patched Title');
    assert.equal(todo.annotations.title, 'Patched Title');
  });

  test('merges patched annotations over the defaults', () => {
    const { schema } = makeTodoSchema();
    const tools = buildTools(schema, {
      decorate: (d) => (d.kind === 'mutation' ? { annotations: { destructiveHint: false } } : undefined),
    });

    const createTodo = named(tools, 'create_todo');

    assert.equal(createTodo.annotations.destructiveHint, false);
    // Defaults the patch didn't mention survive.
    assert.equal(createTodo.annotations.openWorldHint, true);
    assert.equal(createTodo.annotations.title, 'Create Todo');
  });

  test('never blanks a field for explicitly undefined patch keys', () => {
    const { schema } = makeTodoSchema();
    const tools = buildTools(schema, {
      decorate: () => ({ description: undefined, name: undefined, query: undefined }),
    });

    const todo = named(tools, 'todo');

    assert.ok(todo);
    assert.match(todo.description, /Fetch a single todo by id\./);
    assert.match(todo.query, /^query todo/);
  });
});

describe('buildTools empty include', () => {
  test('keeps every field when include is omitted', () => {
    const { schema } = makeTodoSchema();
    assert.equal(buildTools(schema, {}).length, TODO_TOOL_NAMES.length);
  });

  test('exposes nothing when include is present but empty (fails closed)', () => {
    const { schema } = makeTodoSchema();
    assert.deepEqual(buildTools(schema, { include: [] }), []);
  });
});

describe('buildTools outputSchema', () => {
  test('produces an array schema for a list return type', () => {
    const { schema } = makeTodoSchema();

    const todos = named(buildTools(schema), 'todos');

    assert.ok(todos);
    const todo = {
      id: '1',
      completed: false,
      description: 'd',
      createdBy: { id: 'u1', __typename: 'User' },
      __typename: 'Todo',
    };
    // `todos: [Todo!]!` — an array, so a bare object must not validate.
    assert.throws(() => todos.outputSchema.parse(todo));
    assert.deepEqual(todos.outputSchema.parse([todo]), [todo]);
  });

  test('accepts null for a nullable object return type', () => {
    const { schema } = makeTodoSchema();

    const todo = named(buildTools(schema), 'todo');

    assert.ok(todo);
    assert.equal(todo.outputSchema.parse(null), null);
  });

  // `selectionDepth` drives the output schema too, so the two agree.
  test('leaves createdBy out of both the query and the output schema at selectionDepth 1', () => {
    const { schema } = makeTodoSchema();

    const shallow = named(buildTools(schema, { selectionDepth: 1 }), 'todo');

    assert.ok(shallow);
    // Depth 1 selects no nested objects, so `createdBy` is absent from both the
    // query and the schema.
    assert.ok(!shallow.query.includes('createdBy'));
    assert.throws(() => shallow.outputSchema.parse({ __typename: 'Todo', createdBy: {} }));
  });

  test('selects createdBy in both the query and the output schema at selectionDepth 2', () => {
    const { schema } = makeTodoSchema();

    const deep = named(buildTools(schema, { selectionDepth: 2 }), 'todo');

    assert.ok(deep);
    assert.ok(deep.query.includes('createdBy'));
    assert.deepEqual(
      deep.outputSchema.parse({
        id: '1',
        completed: false,
        description: 'd',
        createdBy: { id: 'u1', __typename: 'User' },
        __typename: 'Todo',
      }),
      {
        id: '1',
        completed: false,
        description: 'd',
        createdBy: { id: 'u1', __typename: 'User' },
        __typename: 'Todo',
      },
    );
  });

  test('applies a per-field selectionDepth extension to the output schema', () => {
    const { schema } = makeTodoSchema();
    setMcpExtensions(schema, 'Query', 'todo', { selectionDepth: 1 });

    const todo = named(buildTools(schema), 'todo');

    assert.ok(todo);
    assert.ok(!todo.query.includes('createdBy'));
    assert.throws(() => todo.outputSchema.parse({ __typename: 'Todo', createdBy: {} }));
  });
});

describe('buildTools deprecation', () => {
  const sdl = `
    type T { id: ID! }
    type Query {
      current: [T!]!
      old: [T!]! @deprecated(reason: "Use current instead.")
    }
    type Mutation {
      go(mode: String @deprecated(reason: "ignored since v2")): T!
    }
  `;

  test('says a field is deprecated, right under the summary', () => {
    const old = named(buildTools(buildSchema(sdl)), 'old');

    assert.ok(old);
    assert.match(old.description, /DEPRECATED — Use current instead\./);
    // Loud enough to be seen before the signature, not buried at the end.
    assert.ok(
      old.description.indexOf('DEPRECATED') < old.description.indexOf('GraphQL query'),
      'the deprecation notice must precede the signature',
    );
  });

  test('gives a live field no deprecation notice', () => {
    const current = named(buildTools(buildSchema(sdl)), 'current');

    assert.ok(current);
    assert.doesNotMatch(current.description, /DEPRECATED/);
  });

  test('keeps deprecated fields by default — they are still callable', () => {
    const names = buildTools(buildSchema(sdl)).map((t) => t.name);
    assert.ok(names.includes('old'));
  });

  test('drops deprecated fields entirely under includeDeprecated: false', () => {
    const names = buildTools(buildSchema(sdl), { includeDeprecated: false }).map((t) => t.name);
    assert.deepEqual(names.sort(), ['current', 'go']);
  });

  test('flags a deprecated argument on its own line', () => {
    const go = named(buildTools(buildSchema(sdl)), 'go');

    assert.ok(go);
    assert.match(go.description, /`mode`: `String` \(deprecated: ignored since v2\)/);
  });
});

/** The rendered JSON Schema properties for a single-field schema's only tool. */
function renderedArgs(sdl: string): Record<string, { default?: unknown }> {
  const tool = buildTools(buildSchema(sdl))[0];
  return JSON.parse(renderedInput(tool.inputSchema)).properties;
}

describe('buildTools argument defaults', () => {
  const sdl = `
    enum Status { OPEN DONE }
    input Filter { tag: String }
    type T { id: ID! }
    type Query {
      list(
        status: Status = OPEN
        limit: Int = 10
        tags: [String!] = []
        filter: Filter = { tag: "x" }
        "The cursor to resume from."
        after: String
      ): [T!]!
    }
  `;
  const description = () => {
    const list = named(buildTools(buildSchema(sdl)), 'list');
    assert.ok(list);
    return list.description;
  };

  // Scalar and enum defaults are shown as the literal a caller would write; list
  // and object defaults are printed as GraphQL literals.
  const DEFAULT_LITERALS: Array<{ arg: string; pattern: RegExp }> = [
    { arg: 'status', pattern: /`status`: `Status` \(omit for the default `OPEN`/ },
    { arg: 'limit', pattern: /`limit`: `Int` \(omit for the default `10`/ },
    { arg: 'tags', pattern: /`tags`: `\[String!\]` \(omit for the default `\[\]`/ },
    // `print` spaces an object literal differently across graphql majors —
    // `{tag: "x"}` on v16, `{ tag: "x" }` on v17. Both are the literal a caller
    // would write, which is all `defaultOf` promises, so the assertion tolerates
    // either rather than pinning prose to one major's printer.
    { arg: 'filter', pattern: /`filter`: `Filter` \(omit for the default `\{ ?tag: "x" ?\}`/ },
  ];

  for (const { arg, pattern } of DEFAULT_LITERALS) {
    test(`shows the ${arg} default as the GraphQL literal a caller would write`, () => {
      const text = description();

      assert.match(text, pattern);
    });
  }

  // A schema built from introspection, as a server for a remote endpoint has, carries no AST to print.
  test('renders the defaults of a schema built from introspection as GraphQL literals, not JSON', () => {
    const schema = buildClientSchema(introspectionFromSchema(buildSchema(sdl)));

    const text = named(buildTools(schema), 'list').description;

    assert.match(text, /`status`: `Status` \(omit for the default `OPEN`/);
    assert.match(text, /`filter`: `Filter` \(omit for the default `\{ ?tag: "x" ?\}`/);
  });

  test('says, for a nullable default, that an explicit null is not a request for it', () => {
    // GraphQL treats a passed `null` as null, not as "use the default". An agent
    // reading "default: 10" and sending null to mean "no preference" gets null.
    assert.match(description(), /`limit`: `Int` \(omit for the default `10`; an explicit `null` is sent as null\)/);
  });

  test("drops the null caveat under nullBranches: 'never', since null can no longer be sent", () => {
    const list = named(buildTools(buildSchema(sdl), { nullBranches: 'never' }), 'list');

    assert.match(list.description, /`limit`: `Int` \(omit for the default `10`\)/);
    assert.doesNotMatch(list.description, /explicit `null`/);
  });

  test('advertises the default in the rendered JSON Schema, not just the prose', () => {
    // Advisory metadata, not a Zod `.default()`: the keyword tells an agent what
    // it gets by omitting the argument, while the value stays absent on the wire
    // so GraphQL applies its own default rather than this package deciding it.
    const rendered = renderedArgs(sdl);

    assert.equal(rendered.limit?.default, 10);
    // An enum's default is its *name*, which is what crosses the wire as a
    // variable — not the internal value, which need not match it.
    assert.equal(rendered.status?.default, 'OPEN');
    assert.deepEqual(rendered.tags?.default, []);
    assert.deepEqual(rendered.filter?.default, { tag: 'x' });
    assert.equal('default' in (rendered.after ?? {}), false);
  });

  test('does not inject the advertised default into the parsed arguments', () => {
    // The failure this guards against is silent: a `.default()` would put the
    // value into `variables`, so the server would receive an explicitly-passed
    // 10 and could never apply its own default — two sources of truth, and the
    // wrong one winning the moment the SDL changes.
    const list = named(buildTools(buildSchema(sdl)), 'list');

    assert.ok(list);
    assert.deepEqual(z.object(list.inputSchema).parse({}), {});
  });

  test('adds no default note to an argument with no default', () => {
    assert.match(description(), /`after`: `String` — The cursor to resume from\./);
  });

  /** A schema built in code, so its argument default has no AST to print. */
  const programmaticSchema = () =>
    new GraphQLSchema({
      query: new GraphQLObjectType({
        name: 'Query',
        fields: {
          list: {
            type: GraphQLString,
            args: { limit: { type: GraphQLInt, defaultValue: 25 } },
          },
        },
      }),
    });

  test('falls back to the coerced default in the prose for a programmatic schema with no AST', () => {
    const [list] = buildTools(programmaticSchema());

    assert.match(list.description, /`limit`: `Int` \(omit for the default `25`/);
  });

  test('advertises the coerced default in the rendered JSON Schema for a programmatic schema with no AST', () => {
    const [list] = buildTools(programmaticSchema());

    const rendered = JSON.parse(renderedInput(list.inputSchema));

    assert.equal(rendered.properties.limit?.default, 25);
  });
});

describe('buildTools pagination hints', () => {
  test('gives a paginated field a hint naming its arguments', () => {
    const schema = buildSchema(`
      type Query {
        feed(first: Int, after: String): [String!]!
      }
    `);

    const feed = named(buildTools(schema), 'feed');

    assert.match(feed.pageHint ?? '', /pass `first` to cap the page size, then `after`/);
  });

  test('gives a field with no paging arguments no hint', () => {
    const { schema } = makeTodoSchema();

    const todo = named(buildTools(schema), 'todo');

    assert.equal(todo.pageHint, undefined);
  });

  test('keeps the hint through decoration like any other descriptor key', () => {
    const schema = buildSchema('type Query { feed(limit: Int, offset: Int): [String!]! }');

    const [feed] = buildTools(schema, {
      decorate: () => ({ description: 'replaced' }),
    });

    assert.equal(feed.description, 'replaced');
    assert.match(feed.pageHint ?? '', /`limit`/);
  });
});

describe('buildTools per-field selection depth', () => {
  // A generated schema has nowhere to hang `extensions.mcp.selectionDepth`, so
  // one expensive field would otherwise force every other tool shallow.
  const sdl = `
    type Run { id: ID! output: String! task: Task! }
    type Trigger { id: ID! cron: String! task: Task! }
    type Task { id: ID! name: String! runs: [Run!]! triggers: [Trigger!]! }
    type Query { tasks: [Task!]! triggers: [Trigger!]! }
  `;
  const schema = buildSchema(sdl);

  const RECORDED_DEPTHS: Array<{ label: string; options: { selectionDepth?: number }; expected: number }> = [
    { label: 'the default', options: {}, expected: 2 },
    { label: 'selectionDepth 1', options: { selectionDepth: 1 }, expected: 1 },
  ];

  for (const { label, options, expected } of RECORDED_DEPTHS) {
    test(`records depth ${expected} on a descriptor built at ${label}`, () => {
      const [tool] = buildTools(schema, options);

      assert.equal(tool.selectionDepth, expected);
    });
  }

  test('sets the depth per field from a callback', () => {
    const tools = buildTools(schema, { selectionDepth: (field) => (field.name === 'tasks' ? 1 : 2) });

    const tasks = named(tools, 'tasks');
    const triggers = named(tools, 'triggers');
    assert.equal(tasks.selectionDepth, 1);
    assert.equal(triggers.selectionDepth, 2);
    // The shallow one stops at its own leaves; the deep one expands a level.
    assert.doesNotMatch(tasks.query, /runs \{/);
    assert.match(triggers.query, /task \{/);
  });

  test('shows the callback the field and its kind', () => {
    const seen: Array<[string, string]> = [];

    buildTools(schema, {
      selectionDepth: (field, kind) => {
        seen.push([field.name, kind]);
        return 1;
      },
    });

    assert.deepEqual(seen.sort(), [
      ['tasks', 'query'],
      ['triggers', 'query'],
    ]);
  });

  // Everything derived from the selection moves with it: the description shows
  // the real selection, so an agent doesn't plan around fields it won't
  // receive, and the output schema describes the same rows the query asks for.
  const TASK_ROW = { id: '1', name: 'a', __typename: 'Task' };

  test('leaves runs out of the description at selectionDepth 1', () => {
    const shallow = named(buildTools(schema, { selectionDepth: 1 }), 'tasks');

    assert.doesNotMatch(shallow.description, /runs/);
  });

  test('shows runs in the description at selectionDepth 2', () => {
    const deep = named(buildTools(schema, { selectionDepth: 2 }), 'tasks');

    assert.match(deep.description, /runs/);
  });

  test('accepts a row without runs in the output schema at selectionDepth 1', () => {
    const shallow = named(buildTools(schema, { selectionDepth: 1 }), 'tasks');

    assert.equal(shallow.outputSchema.safeParse([TASK_ROW]).success, true);
  });

  test('rejects a row without runs in the output schema at selectionDepth 2', () => {
    const deep = named(buildTools(schema, { selectionDepth: 2 }), 'tasks');

    assert.equal(deep.outputSchema.safeParse([TASK_ROW]).success, false);
  });

  test('still lets extensions.mcp.selectionDepth beat the option', () => {
    // A fresh schema: setMcpExtensions annotates the field in place.
    const annotated = buildSchema(sdl);
    setMcpExtensions(annotated, 'Query', 'tasks', { selectionDepth: 2 });

    const tools = buildTools(annotated, { selectionDepth: 1 });

    assert.equal(named(tools, 'tasks').selectionDepth, 2);
    assert.equal(named(tools, 'triggers').selectionDepth, 1);
  });

  /** Tools at depth 1 with `triggers` decorated up to depth 2. */
  const decoratedDepthTools = () =>
    buildTools(schema, {
      selectionDepth: 1,
      decorate: (d) => (d.name === 'triggers' ? { selectionDepth: 2 } : undefined),
    });

  test('sets the depth a decorate patch asks for', () => {
    const triggers = named(decoratedDepthTools(), 'triggers');

    assert.equal(triggers.selectionDepth, 2);
  });

  test('rebuilds the query, description and output schema for a decorated depth', () => {
    const triggers = named(decoratedDepthTools(), 'triggers');

    assert.match(triggers.query, /task \{/);
    assert.match(triggers.description, /task \{/);
    assert.equal(triggers.outputSchema.safeParse([{ id: '1', cron: '*', __typename: 'Trigger' }]).success, false);
  });

  test('leaves the undecorated neighbour of a decorated depth untouched', () => {
    const tasks = named(decoratedDepthTools(), 'tasks');

    assert.equal(tasks.selectionDepth, 1);
    assert.doesNotMatch(tasks.query, /runs \{/);
  });

  test('still lets a query in the same patch win over the rebuild', () => {
    const [tool] = buildTools(schema, {
      include: ['tasks'],
      selectionDepth: 1,
      decorate: () => ({ selectionDepth: 2, query: 'query tasks { tasks { id } }' }),
    });

    assert.equal(tool.query, 'query tasks { tasks { id } }');
    assert.equal(tool.selectionDepth, 2);
  });

  test('rebuilds nothing for a decorate patch that repeats the current depth', () => {
    const plain = buildTools(schema, { selectionDepth: 1 })[0];

    const patched = buildTools(schema, {
      selectionDepth: 1,
      decorate: () => ({ selectionDepth: 1, title: 'Kept' }),
    })[0];

    assert.equal(patched.query, plain.query);
    assert.equal(patched.title, 'Kept');
  });
});

describe('buildTools argument shape examples', () => {
  // The shape an argument expects is already in `inputSchema`. That is the
  // problem being fixed: on a real surface the schema is hundreds of kilobytes
  // and a model reads the prose, so a non-obvious shape gets guessed from the
  // argument's name instead.
  const sdl = `
    enum Direction { ASC DESC }
    scalar DateTime
    input StringFilter { eq: String contains: String }
    input OrderByField { direction: Direction! priority: Int! }
    input TaskOrderBy { startedAt: OrderByField }
    input TaskFilters { name: StringFilter OR: [TaskFilters!] }
    input TaskInput { name: String! due: DateTime }
    type Task { id: ID! name: String! }
    type Query { tasks(where: TaskFilters, orderBy: [TaskOrderBy!], limit: Int = 50): [Task!]! }
    type Mutation { createTask(input: TaskInput!): Task }
  `;
  const schema = buildSchema(sdl);

  /** Every `shape:` line in a description, paired with the argument above it. */
  function examples(description: string): Array<[string, string]> {
    const lines = description.split('\n');
    const found: Array<[string, string]> = [];
    lines.forEach((line, index) => {
      const shape = /^ {2}shape: (.+)$/.exec(line);
      if (!shape) {
        return;
      }
      const arg = /^- `([^`]+)`/.exec(lines[index - 1] ?? '');
      assert.ok(arg, `a shape line with no argument above it: ${line}`);
      found.push([arg[1], shape[1]]);
    });
    return found;
  }

  test('gives an argument that takes an input object a JSON example', () => {
    const tasks = named(buildTools(schema), 'tasks');

    assert.match(tasks.description, /Arguments \(`shape:` shows a minimal JSON example — required fields only\):/);
    assert.deepEqual(examples(tasks.description), [
      ['where', '{"name":{"eq":"string"}}'],
      // The measured failure was `orderBy: { startedAt: "desc" }` against a type
      // that is really a nested object keyed by column — and `ASC`, not `"desc"`.
      ['orderBy', '[{"startedAt":{"direction":"ASC","priority":0}}]'],
    ]);
    // A scalar argument keeps its plain line; there is nothing to show.
    assert.match(tasks.description, /- `limit`: `Int` \(omit for the default `50`/);
  });

  // Every rendered example validates against the tool it appears on: the
  // assertion that turns "we print an example" into "we cannot print a wrong
  // one". An example is only useful if the server would accept it, and parsing
  // it against the tool's own advertised schema is the same check the server
  // makes — including the strictness that rejects an unknown key.
  const RENDERED_EXAMPLES: Array<{ tool: string; arg: string; json: string }> = [
    { tool: 'tasks', arg: 'where', json: '{"name":{"eq":"string"}}' },
    { tool: 'tasks', arg: 'orderBy', json: '[{"startedAt":{"direction":"ASC","priority":0}}]' },
    { tool: 'create_task', arg: 'input', json: '{"name":"string"}' },
  ];

  test('renders exactly the examples the validation table checks', () => {
    const tools = buildTools(schema);

    const rendered = tools.flatMap((tool) =>
      examples(tool.description).map(([arg, json]) => ({ tool: tool.name, arg, json })),
    );

    assert.deepEqual(rendered, RENDERED_EXAMPLES);
  });

  for (const { tool: name, arg, json } of RENDERED_EXAMPLES) {
    test(`accepts its own ${name}.${arg} example`, () => {
      const tool = named(buildTools(schema), name);

      const parsed = tool.inputSchema[arg].safeParse(JSON.parse(json));

      assert.ok(parsed.success, `${name}.${arg} rejects its own example: ${json}`);
    });
  }

  test('drops the examples and the caveat with them under exampleDepth 0', () => {
    const tasks = named(buildTools(schema, { exampleDepth: 0 }), 'tasks');

    assert.match(tasks.description, /^Arguments:$/m);
    assert.deepEqual(examples(tasks.description), []);
  });

  test('sets the depth per field from a callback', () => {
    const tools = buildTools(schema, { exampleDepth: (field) => (field.name === 'tasks' ? 0 : 3) });

    assert.deepEqual(examples(named(tools, 'tasks').description), []);
    assert.deepEqual(examples(named(tools, 'create_task').description), [['input', '{"name":"string"}']]);
  });

  test('lets extensions.mcp.exampleDepth beat the option', () => {
    const annotated = buildSchema(sdl);
    setMcpExtensions(annotated, 'Query', 'tasks', { exampleDepth: 0 });

    const tools = buildTools(annotated, { exampleDepth: 3 });

    assert.deepEqual(examples(named(tools, 'tasks').description), []);
    assert.equal(examples(named(tools, 'create_task').description).length, 1);
  });

  test('keeps nullBranches out of the examples', () => {
    // The renderer only ever emits fields it chose to include, so it never emits
    // a null — pinned here because a future change could couple them silently.
    const always = named(buildTools(schema), 'tasks');

    const never = named(buildTools(schema, { nullBranches: 'never' }), 'tasks');

    assert.deepEqual(examples(always.description), examples(never.description));
  });

  test('replaces the examples too when a decorate patch replaces the description', () => {
    // Deliberately unlike `selectionDepth`: an example affects the description
    // alone, so there is nothing to rebuild and no descriptor field to keep in
    // step — `decorate` already owns the whole string.
    const [tool] = buildTools(schema, {
      include: ['tasks'],
      decorate: () => ({ description: 'Mine.' }),
    });
    assert.equal(tool.description, 'Mine.');
  });
});

describe('buildTools per-field null branches', () => {
  // The trade splits by kind on a generated CRUD surface: a filter set to an
  // explicit null is a caller mistake, while a mutation uses one to clear a
  // column. A single mode makes that one decision for both.
  const sdl = `
    input TaskFilters { name: String status: String }
    input TaskInput { name: String status: String }
    type Owner { id: ID! name: String! }
    type Task { id: ID! name: String! owner: Owner! }
    type Query { tasks(where: TaskFilters, limit: Int = 10): [Task!]! }
    type Mutation { updateTask(where: TaskFilters!, values: TaskInput!): Task }
  `;
  const schema = buildSchema(sdl);

  const RECORDED_MODES: Array<{ label: string; options: { nullBranches?: 'never' }; expected: string }> = [
    { label: 'the default', options: {}, expected: 'always' },
    { label: "nullBranches 'never'", options: { nullBranches: 'never' }, expected: 'never' },
  ];

  for (const { label, options, expected } of RECORDED_MODES) {
    test(`records nullBranches '${expected}' on a descriptor built at ${label}`, () => {
      const [tool] = buildTools(schema, options);

      assert.equal(tool.nullBranches, expected);
    });
  }

  test('sets the mode per kind from a callback', () => {
    const tools = buildTools(schema, {
      nullBranches: (_field, kind) => (kind === 'query' ? 'never' : 'always'),
    });

    assert.equal(named(tools, 'tasks').nullBranches, 'never');
    assert.equal(named(tools, 'update_task').nullBranches, 'always');
    // Search the whole rendered schema: v4 hoists the input type into
    // `definitions` and leaves a `$ref`, so `properties` alone would miss it.
    assert.doesNotMatch(renderedInput(named(tools, 'tasks').inputSchema), /"null"/);
    assert.match(renderedInput(named(tools, 'update_task').inputSchema), /"null"/);
  });

  test('shows the callback the field and its kind', () => {
    const seen: Array<[string, string]> = [];

    buildTools(schema, {
      nullBranches: (field, kind) => {
        seen.push([field.name, kind]);
        return 'always';
      },
    });

    assert.deepEqual(seen.sort(), [
      ['tasks', 'query'],
      ['updateTask', 'mutation'],
    ]);
  });

  // The prose moves with the schema. `null` advice that describes an impossible
  // call is worse than none: under `'never'` an explicit null is rejected
  // outright. This is the guard that the description and the input schema
  // cannot be built at different modes.
  test('describes the explicit-null caveat at the default mode', () => {
    const always = named(buildTools(schema), 'tasks');

    assert.match(always.description, /an explicit `null` is sent as null/);
  });

  test("drops the explicit-null caveat but still advertises the default under nullBranches 'never'", () => {
    const never = named(buildTools(schema, { nullBranches: 'never' }), 'tasks');

    assert.doesNotMatch(never.description, /explicit `null`/);
    // The default itself is still advertised either way.
    assert.match(never.description, /omit for the default `10`/);
  });

  test('lets extensions.mcp.nullBranches beat the option', () => {
    const annotated = buildSchema(sdl);
    setMcpExtensions(annotated, 'Query', 'tasks', { nullBranches: 'never' });

    const tools = buildTools(annotated, { nullBranches: 'always' });

    assert.equal(named(tools, 'tasks').nullBranches, 'never');
    assert.doesNotMatch(renderedInput(named(tools, 'tasks').inputSchema), /"null"/);
    assert.equal(named(tools, 'update_task').nullBranches, 'always');
  });

  /** Tools with only `tasks` decorated to `'never'`. */
  const decoratedModeTools = () =>
    buildTools(schema, {
      decorate: (d) => (d.name === 'tasks' ? { nullBranches: 'never' } : undefined),
    });

  test('sets the mode a decorate patch asks for', () => {
    const tasks = named(decoratedModeTools(), 'tasks');

    assert.equal(tasks.nullBranches, 'never');
  });

  test('rebuilds the input schema and description for a decorated mode', () => {
    const tasks = named(decoratedModeTools(), 'tasks');

    assert.doesNotMatch(renderedInput(tasks.inputSchema), /"null"/);
    assert.doesNotMatch(tasks.description, /explicit `null`/);
  });

  test('leaves the undecorated neighbour of a decorated mode at the default', () => {
    const updateTask = named(decoratedModeTools(), 'update_task');

    assert.match(renderedInput(updateTask.inputSchema), /"null"/);
  });

  test('still lets a description in the same patch win over the rebuild', () => {
    const [tool] = buildTools(schema, {
      include: ['tasks'],
      decorate: () => ({ nullBranches: 'never', description: 'Mine.' }),
    });

    assert.equal(tool.description, 'Mine.');
    assert.equal(tool.nullBranches, 'never');
    assert.doesNotMatch(renderedInput(tool.inputSchema), /"null"/);
  });

  test('rebuilds nothing for a patch that repeats the current mode', () => {
    const plain = buildTools(schema, { include: ['tasks'], nullBranches: 'never' })[0];

    const patched = buildTools(schema, {
      include: ['tasks'],
      nullBranches: 'never',
      decorate: () => ({ nullBranches: 'never', title: 'Kept' }),
    })[0];

    assert.equal(patched.query, plain.query);
    assert.equal(patched.description, plain.description);
    assert.equal(patched.title, 'Kept');
  });

  // The two rebuild triggers share one branch, so a patch naming one setting
  // must forward the other rather than the value it was originally built from.
  // Get this wrong and a tool's description describes a schema it no longer has.
  test('keeps the null-branch mode when a patch changes only the depth', () => {
    const [tool] = buildTools(schema, {
      include: ['tasks'],
      nullBranches: 'never',
      decorate: () => ({ selectionDepth: 1 }),
    });

    assert.equal(tool.selectionDepth, 1);
    assert.doesNotMatch(tool.query, /owner \{/);
    assert.equal(tool.nullBranches, 'never');
    assert.doesNotMatch(renderedInput(tool.inputSchema), /"null"/);
    assert.doesNotMatch(tool.description, /explicit `null`/);
  });

  test('keeps the depth when a patch changes only the null-branch mode', () => {
    const [tool] = buildTools(schema, {
      include: ['tasks'],
      selectionDepth: 1,
      decorate: () => ({ nullBranches: 'never' }),
    });

    assert.equal(tool.nullBranches, 'never');
    assert.doesNotMatch(renderedInput(tool.inputSchema), /"null"/);
    assert.equal(tool.selectionDepth, 1);
    assert.doesNotMatch(tool.query, /owner \{/);
    assert.doesNotMatch(tool.description, /owner \{/);
  });
});

describe('mutationHints', () => {
  const schema = buildSchema(`
    type Task { id: ID! name: String! }
    type Query { tasks: [Task!]! }
    type Mutation {
      createTask(name: String!): Task!
      addTag(id: ID!, tag: String!): Task!
      insert_task(name: String!): Task!
      deleteTask(id: ID!): Boolean!
      removeTag(id: ID!, tag: String!): Task!
      updateTask(id: ID!, name: String!): Task!
      runTask(id: ID!): Boolean!
      creationFor(id: ID!): Task!
      create: Task!
    }
  `);

  const hintsOf = (mutationHints?: 'uniform' | 'byName') => {
    const tools = buildTools(schema, mutationHints ? { mutationHints } : {});
    return new Map(tools.map((t) => [t.name, [t.annotations.destructiveHint, t.annotations.idempotentHint]]));
  };

  const HINT_ROWS: Array<{
    behaviour: string;
    mutationHints?: 'byName';
    name: string;
    expected: [destructive: boolean, idempotent: boolean];
  }> = [
    { behaviour: 'marks a mutation destructive by default', name: 'create_task', expected: [true, false] },
    { behaviour: 'marks a mutation destructive by default', name: 'delete_task', expected: [true, false] },
    { behaviour: 'marks a mutation destructive by default', name: 'update_task', expected: [true, false] },
    { behaviour: 'marks a mutation destructive by default', name: 'run_task', expected: [true, false] },
    {
      behaviour: "clears destructiveHint on an additive prefix under 'byName'",
      mutationHints: 'byName',
      name: 'create_task',
      expected: [false, false],
    },
    {
      behaviour: "clears destructiveHint on an additive prefix under 'byName'",
      mutationHints: 'byName',
      name: 'add_tag',
      expected: [false, false],
    },
    {
      behaviour: "clears destructiveHint on an additive prefix under 'byName'",
      mutationHints: 'byName',
      name: 'insert_task',
      expected: [false, false],
    },
    {
      behaviour: "clears destructiveHint on an additive prefix under 'byName'",
      mutationHints: 'byName',
      name: 'create',
      expected: [false, false],
    },
    {
      behaviour: "marks a removing prefix idempotent under 'byName'",
      mutationHints: 'byName',
      name: 'delete_task',
      expected: [true, true],
    },
    {
      behaviour: "marks a removing prefix idempotent under 'byName'",
      mutationHints: 'byName',
      name: 'remove_tag',
      expected: [true, true],
    },
    // `update` is already right without the convention, and nothing in a name
    // like `runTask` says which side of destructive it falls on.
    {
      behaviour: "leaves an unconventional name at the conservative default under 'byName'",
      mutationHints: 'byName',
      name: 'update_task',
      expected: [true, false],
    },
    {
      behaviour: "leaves an unconventional name at the conservative default under 'byName'",
      mutationHints: 'byName',
      name: 'run_task',
      expected: [true, false],
    },
  ];

  for (const { behaviour, mutationHints, name, expected } of HINT_ROWS) {
    test(`${behaviour}: ${name}`, () => {
      const hints = hintsOf(mutationHints);

      const hint = hints.get(name);

      assert.deepEqual(hint, expected, name);
    });
  }

  test('matches a prefix only on a word boundary', () => {
    assert.deepEqual(hintsOf('byName').get('creation_for'), [true, false]);
  });

  test("does not touch queries under 'byName'", () => {
    const tasks = named(buildTools(schema, { mutationHints: 'byName' }), 'tasks');

    assert.equal(tasks.annotations.readOnlyHint, true);
    assert.equal(tasks.annotations.destructiveHint, false);
    assert.equal(tasks.annotations.idempotentHint, true);
  });

  test('reads the prefix from the GraphQL field name, not the tool name', () => {
    // A renamed tool still describes the operation the field performs.
    const tools = buildTools(schema, {
      mutationHints: 'byName',
      toolName: (field) => (field.name === 'createTask' ? 'task_write' : field.name),
    });

    const renamed = named(tools, 'task_write');

    assert.equal(renamed.annotations.destructiveHint, false);
  });

  // Extensions and decorate still have the last word over the name-derived hints.
  const lastWordTools = () => {
    const annotated = buildSchema(`
      type Task { id: ID! }
      type Query { tasks: [Task!]! }
      type Mutation { createTask: Task!, deleteTask: Boolean! }
    `);
    setMcpExtensions(annotated, 'Mutation', 'createTask', {
      annotations: { destructiveHint: true },
    });
    return buildTools(annotated, {
      mutationHints: 'byName',
      decorate: (d) => (d.name === 'delete_task' ? { annotations: { idempotentHint: false } } : undefined),
    });
  };

  test('lets an extensions annotation override a name-derived hint', () => {
    const createTask = named(lastWordTools(), 'create_task');

    assert.equal(createTask.annotations.destructiveHint, true);
    // The rest of the derived annotations survive the override.
    assert.equal(createTask.annotations.title, 'Create Task');
  });

  test('lets a decorate annotation override a name-derived hint', () => {
    const deleteTask = named(lastWordTools(), 'delete_task');

    assert.equal(deleteTask.annotations.idempotentHint, false);
    // The rest of the derived annotations survive the override.
    assert.equal(deleteTask.annotations.destructiveHint, true);
  });
});

describe('buildTools per-type null branches', () => {
  // The split a per-field mode cannot make: this mutation takes a filter *and*
  // a patch, so one decision has to serve both arguments.
  const sdl = `
    input TaskFilters { name: String status: String }
    input TaskInput { name: String notes: String }
    type Task { id: ID! name: String! }
    type Query { tasks(where: TaskFilters, limit: Int = 10): [Task!]! }
    type Mutation { updateTask(where: TaskFilters, set: TaskInput): Task }
  `;
  const schema = buildSchema(sdl);
  const filtersOnly: NullBranchesByType = {
    byType: (type) => (type.name === 'TaskFilters' ? 'never' : 'always'),
  };

  test('drops the filter branch and keeps the patch branch in one mutation', () => {
    const update = named(buildTools(schema, { nullBranches: filtersOnly }), 'update_task');

    const rendered = renderedInput(update.inputSchema);

    assert.doesNotMatch(rendered, /"where":\{"anyOf"/);
    // `set: TaskInput` still takes an explicit null, which is how a column is
    // cleared — the whole reason `'never'` is not simply the default.
    assert.match(rendered, /"set":\{"anyOf"/);
  });

  // The same type renders the same way in every tool it appears in: what the
  // per-field callback cannot promise, and what makes this form safe to
  // flatten into one downstream `$defs` namespace.
  for (const name of ['tasks', 'update_task']) {
    test(`renders TaskFilters without its null branch in ${name}`, () => {
      const tools = buildTools(schema, { nullBranches: filtersOnly });

      const rendered = renderedInput(named(tools, name).inputSchema);

      assert.doesNotMatch(rendered, /"where":\{"anyOf"/, `${name} disagreed`);
    });
  }

  test('writes the prose per argument, not per tool', () => {
    // `describeArgument` resolves the same setting the schema was built from,
    // so an argument whose branch is gone stops being advertised as taking one.
    const [tasks] = buildTools(schema, {
      include: ['tasks'],
      nullBranches: { byType: (type) => (type.name === 'Int' ? 'never' : 'always') },
    });

    // `limit: Int = 10` is the argument carrying the null caveat.
    assert.match(tasks.description, /omit for the default `10`/);
    assert.doesNotMatch(tasks.description, /explicit `null`/);
  });

  test('records on the descriptor the object it was built at', () => {
    const [tasks] = buildTools(schema, { include: ['tasks'], nullBranches: filtersOnly });
    assert.equal(tasks.nullBranches, filtersOnly);
  });

  test('accepts a per-type setting returned by a per-field callback', () => {
    // How the two compose: pick a policy by kind, then let the policy pick by
    // type.
    const tools = buildTools(schema, {
      nullBranches: (_field, kind) => (kind === 'query' ? 'never' : filtersOnly),
    });

    assert.doesNotMatch(renderedInput(named(tools, 'tasks').inputSchema), /"null"/);
    assert.doesNotMatch(renderedInput(named(tools, 'update_task').inputSchema), /"where":\{"anyOf"/);
    assert.match(renderedInput(named(tools, 'update_task').inputSchema), /"set":\{"anyOf"/);
  });

  /** Tools with only `tasks` decorated to the per-type setting. */
  const decoratedTypeTools = () =>
    buildTools(schema, {
      decorate: (d) => (d.name === 'tasks' ? { nullBranches: filtersOnly } : undefined),
    });

  test('drops the filter null branch on a tool decorated with a per-type setting', () => {
    const tasks = named(decoratedTypeTools(), 'tasks');

    assert.doesNotMatch(renderedInput(tasks.inputSchema), /"where":\{"anyOf"/);
  });

  test('leaves the undecorated neighbour of a per-type decoration at the default', () => {
    const updateTask = named(decoratedTypeTools(), 'update_task');

    assert.match(renderedInput(updateTask.inputSchema), /"where":\{"anyOf"/);
  });
});

describe('buildTools per-parent null branches', () => {
  // The filter's branches sit on its leaves, `TaskFilters.name: String`, which
  // only a rule keyed on the enclosing type reaches.
  const sdl = `
    input TaskFilters { name: String status: String }
    input TaskInput { name: String notes: String }
    type Task { id: ID! name: String! }
    type Query { tasks(where: TaskFilters, limit: Int = 10): [Task!]! }
    type Mutation { updateTask(where: TaskFilters, set: TaskInput): Task }
  `;
  const schema = buildSchema(sdl);
  const insideFilters: NullBranchesByParent = {
    byParent: (inputType) => (inputType.name === 'TaskFilters' ? 'never' : 'always'),
  };
  /** One `$defs` entry of a tool's rendered input schema, back as JSON. */
  const defOf = (tool: { inputSchema: Parameters<typeof renderedInput>[0] }, type: string) =>
    JSON.stringify(JSON.parse(renderedInput(tool.inputSchema)).$defs[type]);

  test('drops the null branches inside the filter', () => {
    const update = named(buildTools(schema, { nullBranches: insideFilters }), 'update_task');

    assert.match(defOf(update, 'TaskFilters'), /"name":\{"type":"string"\}/);
  });

  test('keeps the null branches inside the patch', () => {
    const update = named(buildTools(schema, { nullBranches: insideFilters }), 'update_task');

    assert.match(defOf(update, 'TaskInput'), /"name":\{"type":\["string","null"\]\}/);
  });

  test('renders the filter type the same in every tool it appears in', () => {
    const tools = buildTools(schema, { nullBranches: insideFilters });

    assert.equal(defOf(named(tools, 'tasks'), 'TaskFilters'), defOf(named(tools, 'update_task'), 'TaskFilters'));
  });

  test('leaves a root argument at the default mode', () => {
    const [tasks] = buildTools(schema, { include: ['tasks'], nullBranches: insideFilters });

    assert.match(renderedInput(tasks.inputSchema), /"where":\{"anyOf"/);
  });

  test('keeps the explicit-null prose of a root argument at the default mode', () => {
    // The prose resolves root arguments the way the schema does.
    const [tasks] = buildTools(schema, { include: ['tasks'], nullBranches: insideFilters });

    assert.match(tasks.description, /explicit `null`/);
  });

  test('decides root arguments by what the per-field callback returns', () => {
    // A query's answer carries a `byType` for its root arguments, a mutation's does not.
    const tools = buildTools(schema, {
      nullBranches: (_field, kind) => (kind === 'query' ? { ...insideFilters, byType: () => 'never' } : insideFilters),
    });

    assert.doesNotMatch(renderedInput(named(tools, 'tasks').inputSchema), /"where":\{"anyOf"/);
    assert.match(renderedInput(named(tools, 'update_task').inputSchema), /"where":\{"anyOf"/);
  });
});
