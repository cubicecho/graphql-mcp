/**
 * The search benchmark: asks `graphql_search` each fixture's questions the ways an agent could, and reports how often
 * an expected schema member appears in what the agent is shown, how often an example document that validates reads or
 * passes one, how large the answers are, and how many calls it took.
 *
 * `npm run bench:search` runs the committed fixtures; `-- --remote` adds public APIs, `-- --verbose` lists every case.
 */

import {
  type GraphQLSchema,
  getNamedType,
  isEnumType,
  isInputObjectType,
  isInterfaceType,
  isObjectType,
  parse,
  TypeInfo,
  typeFromAST,
  validate,
  visit,
  visitWithTypeInfo,
} from 'graphql';
import type { GraphqlExecutor } from '../../src/core/types.ts';
import { buildMetaTools } from '../../src/runtime/meta.ts';
import type { CustomTool } from '../../src/runtime/server.ts';
import { FIXTURES, type Fixture, type SearchCase } from './cases.ts';
import { REMOTE_FIXTURES } from './remote.ts';

/** Width of the fixture column in the verbose listing. */
const FIXTURE_COLUMN = 12;

/** Width of the answer-size column in the verbose listing. */
const CHARS_COLUMN = 6;

/** How a question is put to the search tool. */
interface Mode {
  name: string;
  /** Whether the tool can be asked this way. */
  applies: (search: CustomTool) => boolean;
  /** The argument objects sent, one per call. */
  calls: (testCase: SearchCase) => Record<string, unknown>[];
}

const MODES: Mode[] = [
  { name: 'phrase', applies: () => true, calls: (c) => [{ query: c.terms.join(' ') }] },
  { name: 'one call per term', applies: () => true, calls: (c) => c.terms.map((term) => ({ query: term })) },
  { name: 'terms', applies: (search) => 'terms' in (search.inputSchema ?? {}), calls: (c) => [{ terms: c.terms }] },
  {
    name: 'terms, limit 50',
    applies: (search) => 'terms' in (search.inputSchema ?? {}),
    calls: (c) => [{ terms: c.terms, limit: 50 }],
  },
];

/** One case's outcome in one mode. */
interface Outcome {
  fixture: string;
  question: string;
  found: boolean;
  /** Whether an example document in the answer validates and reads or passes an expected member. */
  oneShot: boolean;
  chars: number;
  calls: number;
}

/** Search never runs anything; an executor that refuses keeps the benchmark offline. */
const refuse: GraphqlExecutor = async () => ({ errors: [{ message: 'The search benchmark does not execute.' }] });

/** A schema member as the answer may name it: `Type.member`, optionally followed by an argument list. */
const MEMBER_RE = /\b([A-Z_][A-Za-z0-9_]*)\.([A-Za-z_][A-Za-z0-9_]*)(\(([^)]*)\))?/g;

/** An argument name inside an argument list, as in `(id: ID!, sort: Sort)` or `(id, sort)`. */
const ARG_NAME_RE = /(?:^|,)\s*(\w+)/g;

/**
 * Lists the schema members an answer shows.
 *
 * @param text - The search tool's answer.
 * @returns Every `Type.member` it mentions, and `Type.member(arg)` for each argument it lists.
 */
function membersIn(text: string): Set<string> {
  const shown = new Set<string>();
  for (const [, type, member, , args] of text.matchAll(MEMBER_RE)) {
    shown.add(`${type}.${member}`);
    for (const [, arg] of (args ?? '').matchAll(ARG_NAME_RE)) {
      shown.add(`${type}.${member}(${arg})`);
    }
  }
  return shown;
}

/** An example document under an answer line, and the variables the search filled for it. */
const EXAMPLE_RE = /^ {2}((?:query|mutation)\b.*?)(?: variables (\{.*\}))?$/gm;

/**
 * Lists the schema members the answer's example documents would read or pass when run as given: each selected field,
 * each argument passed, the fields of an input object passed as a variable, and the enum values the search filled.
 *
 * @param schema - The fixture's schema.
 * @param text - The search tool's answer.
 * @returns The ids, in the forms the cases expect; documents that do not validate add nothing.
 */
function membersRun(schema: GraphQLSchema, text: string): Set<string> {
  const run = new Set<string>();
  for (const [, document, variables] of text.matchAll(EXAMPLE_RE)) {
    const ast = parse(document);
    if (validate(schema, ast).length) {
      continue;
    }
    const values: Record<string, unknown> = variables ? JSON.parse(variables) : {};
    const typeInfo = new TypeInfo(schema);
    visit(
      ast,
      visitWithTypeInfo(typeInfo, {
        Field(node) {
          const parent = typeInfo.getParentType()?.name;
          run.add(`${parent}.${node.name.value}`);
          for (const arg of node.arguments ?? []) {
            run.add(`${parent}.${node.name.value}(${arg.name.value})`);
          }
        },
        VariableDefinition(node) {
          const type = getNamedType(typeFromAST(schema, node.type));
          if (isInputObjectType(type)) {
            for (const field of Object.keys(type.getFields())) {
              run.add(`${type.name}.${field}`);
            }
          }
          for (const value of [values[node.variable.name.value]].flat()) {
            if (isEnumType(type) && typeof value === 'string') {
              run.add(`${type.name}.${value}`);
            }
          }
        },
      }),
    );
  }
  return run;
}

/**
 * Tells whether a schema has the member an expected id names.
 *
 * @param schema - The fixture's schema.
 * @param id - `Type.field`, `Type.field(arg)` or `Enum.VALUE`.
 * @returns True when the type, its member and the argument all exist.
 */
function exists(schema: GraphQLSchema, id: string): boolean {
  const [, typeName, member, arg] = id.match(/^(\w+)\.(\w+)(?:\((\w+)\))?$/) ?? [];
  const type = typeName ? schema.getType(typeName) : undefined;
  if (isEnumType(type)) {
    return type.getValue(member) !== undefined;
  }
  const hasFields = isObjectType(type) || isInterfaceType(type) || isInputObjectType(type);
  if (!hasFields) {
    return false;
  }
  const field = type.getFields()[member];
  if (!arg) {
    return field !== undefined;
  }
  return field !== undefined && 'args' in field && field.args.some((a) => a.name === arg);
}

/**
 * Reads the text of a tool result.
 *
 * @param search - The search tool.
 * @param args - The arguments of one call.
 * @returns The text of every content block, joined by newlines.
 */
async function answer(search: CustomTool, args: Record<string, unknown>): Promise<string> {
  const result = await search.handler(args, {});
  return result.content.map((block) => (block.type === 'text' ? block.text : '')).join('\n');
}

/**
 * Runs every case of one fixture in every mode its search tool accepts.
 *
 * @param fixture - The fixture to run.
 * @returns One outcome per case per mode, keyed by mode name.
 */
async function runFixture(fixture: Fixture): Promise<Map<string, Outcome[]>> {
  const schema = await fixture.load();
  const unknown = fixture.cases.flatMap((c) => c.expect).filter((id) => !exists(schema, id));
  if (unknown.length) {
    throw new Error(`${fixture.name}: expected ids missing from the schema: ${unknown.join(', ')}`);
  }
  const [search] = buildMetaTools(
    { schema, executor: refuse },
    { tools: ['search'], allowMutations: fixture.allowMutations },
  );
  const byMode = new Map<string, Outcome[]>();
  for (const mode of MODES.filter((m) => m.applies(search))) {
    const outcomes: Outcome[] = [];
    for (const testCase of fixture.cases) {
      const argsList = mode.calls(testCase);
      const texts = await Promise.all(argsList.map((args) => answer(search, args)));
      const shown = membersIn(texts.join('\n'));
      const runnable = membersRun(schema, texts.join('\n'));
      outcomes.push({
        fixture: fixture.name,
        question: testCase.question,
        found: testCase.expect.some((id) => shown.has(id)),
        oneShot: testCase.expect.some((id) => runnable.has(id)),
        chars: texts.reduce((total, t) => total + t.length, 0),
        calls: argsList.length,
      });
    }
    byMode.set(mode.name, outcomes);
  }
  return byMode;
}

/**
 * The middle value of a list of numbers.
 *
 * @param values - The numbers; at least one.
 * @returns The median, the lower middle for an even count.
 */
function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) / 2)];
}

/**
 * Renders the report: one row per mode, then how each fixture fared, then each case when asked.
 *
 * @param byMode - Every outcome, keyed by mode name.
 * @param verbose - Whether to list each case.
 * @returns The report as Markdown.
 */
function report(byMode: Map<string, Outcome[]>, verbose: boolean): string {
  const lines = [
    '| Mode | Found | Runnable | Median chars | Max chars | Calls |',
    '| --- | --- | --- | --- | --- | --- |',
  ];
  for (const [mode, outcomes] of byMode) {
    const found = outcomes.filter((o) => o.found).length;
    const chars = outcomes.map((o) => o.chars);
    const calls = outcomes.reduce((total, o) => total + o.calls, 0);
    const oneShot = outcomes.filter((o) => o.oneShot).length;
    lines.push(
      `| ${mode} | ${found}/${outcomes.length} | ${oneShot}/${outcomes.length} | ${median(chars)} | ${Math.max(...chars)} | ${calls} |`,
    );
  }
  lines.push('');
  for (const [mode, outcomes] of byMode) {
    const fixtures = [...new Set(outcomes.map((o) => o.fixture))];
    const perFixture = fixtures.map((name) => {
      const own = outcomes.filter((o) => o.fixture === name);
      return `${name} ${own.filter((o) => o.found).length}/${own.length} (${own.filter((o) => o.oneShot).length})`;
    });
    lines.push(`${mode}: ${perFixture.join(', ')}`);
  }
  if (verbose) {
    for (const [mode, outcomes] of byMode) {
      lines.push('', `## ${mode}`);
      for (const o of outcomes) {
        lines.push(
          `${o.found ? '✓' : '·'}${o.oneShot ? '▶' : ' '} ${o.fixture.padEnd(FIXTURE_COLUMN)} ${String(o.chars).padStart(CHARS_COLUMN)}  ${o.question}`,
        );
      }
    }
  }
  return lines.join('\n');
}

const flags = new Set(process.argv.slice(2));
const fixtures = flags.has('--remote') ? [...FIXTURES, ...REMOTE_FIXTURES] : FIXTURES;
const all = new Map<string, Outcome[]>();
for (const fixture of fixtures) {
  const remote = REMOTE_FIXTURES.includes(fixture);
  // A public API that is down skips its fixture; a committed fixture that fails is a bug in the benchmark.
  const results = await runFixture(fixture).catch((error: unknown) => {
    if (!remote) {
      throw error;
    }
    console.warn(`Skipped ${fixture.name}: ${error instanceof Error ? error.message : String(error)}`);
    return new Map<string, Outcome[]>();
  });
  for (const [mode, outcomes] of results) {
    all.set(mode, [...(all.get(mode) ?? []), ...outcomes]);
  }
}
console.log(report(all, flags.has('--verbose')));
