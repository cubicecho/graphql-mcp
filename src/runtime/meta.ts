/**
 * Schema-exploration ("meta") tools — the alternative to one-tool-per-field for
 * schemas too large to enumerate. Instead of projecting every root field, expose
 * a handful of tools that let an agent navigate the schema itself: look up a
 * type, search for a field, check a document, run one.
 *
 * These are opt-in (`metaTools`) because they widen what an agent can reach: a
 * generated tool can only run its own pre-built operation, whereas `execute`
 * runs a document the agent wrote. To keep the two consistent, `execute` applies
 * the **same `include`/`exclude`/`filter` rules and `extensions.mcp.hidden`** as
 * tool generation to every root field of the incoming document, and rejects
 * anything that doesn't pass — otherwise a raw document would be a way around the
 * allow-list. `includeDeprecated` is left out: it trims the listing, not access.
 */

import type { CallToolResult } from '@cubicecho/mcp-host';
import {
  type DocumentNode,
  type GraphQLArgument,
  type GraphQLError,
  type GraphQLField,
  type GraphQLNamedType,
  type GraphQLObjectType,
  type GraphQLSchema,
  getNamedType,
  isInputObjectType,
  isInterfaceType,
  isIntrospectionType,
  isObjectType,
  isSpecifiedScalarType,
  isUnionType,
  Kind,
  type OperationDefinitionNode,
  parse,
  printType,
  type SelectionSetNode,
  validate,
} from 'graphql';
import { z } from 'zod';
import { kindOf } from '../catalog/operation.ts';
import type { RuleMatcher } from '../catalog/rules.ts';
import { exampleFor, type SearchExample } from '../catalog/search-example.ts';
import { groupHits, type RootFieldAllowed, type SearchGroup } from '../catalog/search-groups.ts';
import { buildSearchIndex, type SearchIndex } from '../catalog/search-index.ts';
import { defaultOf, exposureOf } from '../catalog/tools.ts';
import { RESULT_DEFAULTS, SEARCH_DEFAULTS } from '../core/defaults.ts';
import { messageOf, packageError } from '../core/errors.ts';
import { type GraphqlExecutor, OperationKind } from '../core/types.ts';
import { exampleForType } from '../input/arg-example.ts';
import { type InvolvedType, invalidDocumentResult, runWithContext, text, toCallToolResult } from '../output/result.ts';
import { involvedTypes } from './involved-types.ts';
import type { CustomTool } from './server.ts';

/** Prefix for a meta tool's name when the caller gives none. */
const META_TOOL_PREFIX = 'graphql_';

const META_TOOL_NAMES = ['introspect', 'search', 'validate', 'execute'] as const;

/** The available meta tools. */
export type MetaToolName = (typeof META_TOOL_NAMES)[number];

/** Options for {@link buildMetaTools}. */
export interface MetaToolsOptions {
  /** Which meta tools to expose. Default: all four. */
  tools?: MetaToolName[];
  /** Prefix for the tool names. Default `'graphql_'`. */
  prefix?: string;
  /**
   * Restrict which root fields `execute` may call, in `compileRules` syntax.
   * Defaults to the server's own `include`/`exclude` so the raw-document path
   * can't reach past the generated tool surface.
   */
  include?: string[];
  /** Root fields `execute` must refuse. Wins over `include` and `filter`. */
  exclude?: string[];
  /**
   * Let `execute` call a root field only when this returns `true`. Defaults to the
   * server's own `filter`. A field marked `extensions.mcp.hidden` is refused either way.
   */
  // biome-ignore lint/suspicious/noExplicitAny: a root field's source/context types are irrelevant to a filter
  filter?: (field: GraphQLField<any, any>, kind: OperationKind) => boolean;
  /** Let `execute` run mutations. Defaults to the server's `includeMutations`. */
  allowMutations?: boolean;
  /** Character budget for a meta-tool result before truncation. Default `50_000`. */
  maxChars?: number;
}

/** What {@link buildMetaTools} needs from the server layer. */
export interface MetaToolDeps {
  /** The schema to explore (post-`extend`, matching the generated tools). */
  schema: GraphQLSchema;
  /** Where `execute` runs its documents. */
  executor: GraphqlExecutor;
  /** Resolves the per-call GraphQL context from the MCP `extra`. */
  resolveContext?: (extra: unknown) => Promise<unknown>;
  /**
   * The index `search` ranks with, built from `schema` by `buildSearchIndex`. Pass it when building the tools more
   * than once for one schema; without it, the tools build their own on the first search.
   */
  searchIndex?: SearchIndex;
}

/**
 * Builds the opt-in schema-exploration tools as {@link CustomTool}s, ready to
 * register alongside (or instead of) the generated per-field tools.
 *
 * @param deps - Schema, executor, and context resolution.
 * @param options - Which tools, naming, and the rules `execute` enforces.
 * @returns One {@link CustomTool} per requested meta tool.
 */
export function buildMetaTools(deps: MetaToolDeps, options: MetaToolsOptions = {}): CustomTool[] {
  if (deps.searchIndex && deps.searchIndex.schema !== deps.schema) {
    throw packageError(
      'searchIndex was built from a different schema than deps.schema. Build it with buildSearchIndex(deps.schema), or leave it out.',
    );
  }
  const prefix = options.prefix ?? META_TOOL_PREFIX;
  const wanted = options.tools ?? META_TOOL_NAMES;
  const maxChars = options.maxChars ?? RESULT_DEFAULTS.maxChars;
  const isExposed = exposureOf({ include: options.include, exclude: options.exclude, filter: options.filter });
  const allowMutations = options.allowMutations ?? true;
  const allows = (name: string, kind: OperationKind) => {
    const root = kind === OperationKind.mutation ? deps.schema.getMutationType() : deps.schema.getQueryType();
    const field = root?.getFields()[name];
    return field !== undefined && isExposed(field, kind);
  };
  const rootKinds = rootKindsOf(deps.schema);
  const subscriptionType = deps.schema.getSubscriptionType()?.name;
  const shows = (type: string, field: string): boolean => {
    const kind = rootKinds.get(type);
    if (type === subscriptionType) {
      return false;
    }
    if (kind === undefined) {
      return true;
    }
    const isRefusedMutation = kind === OperationKind.mutation && !allowMutations;
    return !isRefusedMutation && allows(field, kind);
  };

  const context: MetaToolContext = { prefix, deps, allows, shows, allowMutations, maxChars };
  const built: CustomTool[] = [];
  for (const name of wanted) {
    // A name from untyped JavaScript may not be one of ours; it builds nothing.
    const build = META_TOOL_BUILDERS[name] as MetaToolBuilder | undefined;
    if (build) {
      built.push(build(context));
    }
  }
  return built;
}

/** Everything a meta tool is built from, resolved once per {@link buildMetaTools} call. */
interface MetaToolContext {
  prefix: string;
  deps: MetaToolDeps;
  allows: RuleMatcher;
  /** Whether a field may be shown: any field of a non-root type, and a root field only when `execute` would run it. */
  shows: RootFieldAllowed;
  allowMutations: boolean;
  maxChars: number;
}

type MetaToolBuilder = (context: MetaToolContext) => CustomTool;

/** One entry per meta tool; adding a tool is a name above and a builder here. */
const META_TOOL_BUILDERS: Record<MetaToolName, MetaToolBuilder> = {
  introspect: introspectTool,
  search: searchTool,
  validate: validateTool,
  execute: executeTool,
};

/* ------------------------------------------------------------------ tools -- */

/**
 * Builds the `introspect` tool, which prints a schema overview or the SDL of one named type.
 *
 * @param context - The prefix, schema access, allow rules and limits shared by the meta tools.
 * @returns The tool, which answers an unknown type name with an error result.
 */
function introspectTool({ prefix, deps, shows, maxChars }: MetaToolContext): CustomTool {
  const { schema } = deps;
  return {
    name: `${prefix}introspect`,
    title: 'Introspect GraphQL Schema',
    description:
      'Print the SDL for a GraphQL type. Call with no arguments for an overview: the callable ' +
      'root fields and the names of every type in the schema. Then call again with a `type` ' +
      "name to see that type's fields, and a `depth` above 1 to see the types those fields use in the same call. " +
      `Use this before writing a document for \`${prefix}execute\`.`,
    inputSchema: {
      type: z.string().optional().describe('Type name to print (e.g. `Todo`). Omit for the schema overview.'),
      depth: z
        .number()
        .int()
        .positive()
        .optional()
        .describe(
          'With `type`: 1 prints that type only (the default); 2 adds the types its fields, arguments and input ' +
            'fields use; each step adds the next level, as far as the size limit allows.',
        ),
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    handler: (args) => {
      const typeName = stringOf(args.type);
      if (!typeName) {
        return text(overview(schema, shows), maxChars);
      }
      const type = schema.getType(typeName);
      if (!type || isIntrospectionType(type)) {
        return errorText(
          `Unknown type '${typeName}'.${suggest(typeName, typeNames(schema))} ` +
            'Call with no arguments to list every type.',
        );
      }
      const depth = typeof args.depth === 'number' ? args.depth : 1;
      return text(depth > 1 ? withReferencedTypes(schema, type, depth, maxChars) : withShapeExample(type), maxChars);
    },
  };
}

/**
 * The SDL for one type followed by the types it uses, nearest first, up to `depth` levels and within `maxChars`.
 *
 * @param schema - The schema the type belongs to.
 * @param type - The type asked for.
 * @param depth - How many levels to print: 1 is the type alone.
 * @param maxChars - The budget the blocks must fit in, with room left for the note on what was left out.
 * @returns The SDL blocks separated by blank lines, and a note naming the types the budget left out.
 */
function withReferencedTypes(schema: GraphQLSchema, type: GraphQLNamedType, depth: number, maxChars: number): string {
  const blocks = [withShapeExample(type)];
  let used = blocks[0].length;
  const seen = new Set([type.name]);
  const omitted: string[] = [];
  let level = [type];
  for (let step = 1; step < depth && level.length; step += 1) {
    const next: GraphQLNamedType[] = [];
    for (const name of level.flatMap(referencedTypeNames)) {
      const found = schema.getType(name);
      if (seen.has(name) || !found || isSpecifiedScalarType(found) || isHiddenType(found)) {
        continue;
      }
      seen.add(name);
      const block = withShapeExample(found);
      // Leaves room for the note, so a clamp never cuts a block in half.
      if (omitted.length || used + block.length + 2 > maxChars - OMITTED_NOTE_ROOM) {
        omitted.push(name);
        continue;
      }
      blocks.push(block);
      used += block.length + 2;
      next.push(found);
    }
    level = next;
  }
  if (omitted.length) {
    const named = omitted.slice(0, OMITTED_NAMES_SHOWN).join(', ');
    const more = omitted.length > OMITTED_NAMES_SHOWN ? `, and ${omitted.length - OMITTED_NAMES_SHOWN} more` : '';
    blocks.push(`# Left out to stay within the size limit: ${named}${more}. Introspect them by name.`);
  }
  return blocks.join('\n\n');
}

/** Characters kept free for the note that names the types `depth` could not fit. */
const OMITTED_NOTE_ROOM = 600;

/** The most left-out type names the note lists. */
const OMITTED_NAMES_SHOWN = 20;

/**
 * Names the types a type's SDL mentions: field, argument and input field types, union members and interfaces.
 *
 * @param type - The type to read.
 * @returns The named types, in the order the SDL mentions them, possibly repeated.
 */
function referencedTypeNames(type: GraphQLNamedType): string[] {
  if (isUnionType(type)) {
    return type.getTypes().map((member) => member.name);
  }
  if (isInputObjectType(type)) {
    return Object.values(type.getFields()).map((field) => getNamedType(field.type).name);
  }
  if (isObjectType(type) || isInterfaceType(type)) {
    return [
      ...type.getInterfaces().map((iface) => iface.name),
      ...Object.values(type.getFields()).flatMap((field) => [
        getNamedType(field.type).name,
        ...field.args.map((arg) => getNamedType(arg.type).name),
      ]),
    ];
  }
  return [];
}

/**
 * The printed SDL for one type, plus a JSON shape example when it is an input
 * object.
 *
 * The overview deliberately gets no examples — it is a whole-schema listing on
 * schemas large enough to need meta tools, and one example per argument per
 * field would spend the `maxChars` budget on what this call answers better.
 * Here it is bounded and asked for: reading `orderBy: TaskOrderBy` in the
 * overview is precisely what sends an agent to introspect `TaskOrderBy`, and the
 * SDL alone leaves it to assemble the literal itself.
 *
 * @param type - The type to print.
 * @returns The SDL, followed by a commented JSON example when the type is an input object that has one.
 */
function withShapeExample(type: GraphQLNamedType): string {
  const sdl = printType(type);
  if (!isInputObjectType(type)) {
    return sdl;
  }
  const example = exampleForType(type);
  return example ? `${sdl}\n\n# Minimal JSON example (required fields only):\n# ${example}` : sdl;
}

/**
 * Builds the `search` tool, which ranks the types and fields that match a set of words.
 *
 * @param context - The prefix, schema access, allow rules and limits shared by the meta tools.
 * @returns The tool, which answers with one line per match, best first, or a note that nothing matched.
 */
function searchTool({ prefix, deps, shows, maxChars }: MetaToolContext): CustomTool {
  const { schema } = deps;
  let index = deps.searchIndex;
  return {
    name: `${prefix}search`,
    title: 'Search GraphQL Schema',
    description:
      'Find where a schema answers a question, best match first. Pass several `terms`, including synonyms and the ' +
      'words the API itself might use, e.g. ["overdue", "due date", "deadline", "todo"]: names, arguments, input ' +
      'fields, enum values and descriptions are all searched. Each line starts at the root field a document would ' +
      'begin with, e.g. `Query.Page → Page.media(sort): [Media] — MediaSort.SCORE_DESC, Media.averageScore`: the ' +
      'field, its matching arguments, and the members that matched. The best answers are followed by a document that ' +
      'validates, with variables when the search could fill them: run it with execute, or introspect the types first.',
    inputSchema: {
      terms: z
        .array(z.string().min(1))
        .min(1)
        .optional()
        .describe('Words and short phrases to look for, synonyms included. Matching any one is enough.'),
      query: z.string().min(1).optional().describe('One phrase to look for, instead of or as well as `terms`.'),
      limit: z
        .number()
        .int()
        .positive()
        .optional()
        .describe(`Maximum lines to return, best first. Default ${SEARCH_DEFAULTS.limit}.`),
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    handler: (args) => {
      const query = stringOf(args.query);
      const texts = [...(Array.isArray(args.terms) ? args.terms.map(String) : []), ...(query ? [query] : [])];
      if (!texts.length) {
        return errorText('Pass `terms`, `query` or both.');
      }
      const limit = typeof args.limit === 'number' ? args.limit : SEARCH_DEFAULTS.limit;
      index ??= buildSearchIndex(schema);
      const hits = search(schema, index, texts, limit, shows);
      if (!hits.length) {
        return text(`No type or field matches ${texts.map((t) => `'${t}'`).join(', ')}.`, maxChars);
      }
      return text(hits.join('\n'), maxChars);
    },
  };
}

/**
 * Builds the `validate` tool, which checks a document against the schema without running it.
 *
 * @param context - The prefix, schema access, allow rules and limits shared by the meta tools.
 * @returns The tool, which answers `Valid.` or an error result listing what is wrong.
 */
function validateTool(context: MetaToolContext): CustomTool {
  const { prefix, deps } = context;
  const { schema } = deps;
  return {
    name: `${prefix}validate`,
    title: 'Validate GraphQL Document',
    description:
      'Check a GraphQL document against the schema without running it. Returns the validation ' +
      `errors, or confirms it is valid. Cheaper than a failed \`${prefix}execute\` — use it ` +
      'when unsure about field names or argument types.',
    inputSchema: {
      query: z.string().min(1).describe('The GraphQL document to check.'),
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    handler: (args) => {
      const parsed = tryParse(String(args.query));
      if ('error' in parsed) {
        return errorText(parsed.error);
      }
      const errors = validate(schema, parsed.document);
      if (errors.length) {
        return invalidDocument(parsed.document, errors, context);
      }
      return text('Valid.');
    },
  };
}

/**
 * Builds the `execute` tool, which runs a document the caller wrote after checking it against the allow rules.
 *
 * @param context - The prefix, schema access, allow rules and limits shared by the meta tools.
 * @returns The tool, which answers with an error result when the document is invalid or not permitted.
 */
function executeTool(context: MetaToolContext): CustomTool {
  const { prefix, deps, allows, allowMutations, maxChars } = context;
  return {
    name: `${prefix}execute`,
    title: 'Execute GraphQL Operation',
    description:
      'Run a GraphQL document against the API and return its result. Pass argument values via ' +
      '`variables`, never inlined into the document. Not every root field is callable — the ' +
      `server restricts them; \`${prefix}introspect\` lists the ones that are.`,
    inputSchema: {
      query: z.string().min(1).describe('The GraphQL document to run.'),
      variables: z
        .record(z.string(), z.any())
        .optional()
        .describe('Variable values keyed by variable name (without the `$`).'),
      operationName: z
        .string()
        .optional()
        .describe('Which operation to run. Required only if the document defines more than one.'),
    },
    annotations: {
      readOnlyHint: !allowMutations,
      destructiveHint: allowMutations,
      openWorldHint: true,
    },
    handler: async (args, extra) => {
      const query = String(args.query);
      const parsed = tryParse(query);
      if ('error' in parsed) {
        return errorText(parsed.error);
      }

      const errors = validate(deps.schema, parsed.document);
      if (errors.length) {
        return invalidDocument(parsed.document, errors, context);
      }

      const operationName = stringOf(args.operationName);
      const picked = pickOperation(parsed.document, operationName);
      if ('error' in picked) {
        return errorText(picked.error);
      }
      const { operation } = picked;

      if (operation.operation === 'subscription') {
        return errorText('Subscriptions are not supported over MCP.');
      }
      const kind = kindOf(operation);
      if (kind === OperationKind.mutation && !allowMutations) {
        return errorText('This server does not allow mutations through the execute tool.');
      }

      // The allow-list check that keeps a hand-written document from reaching
      // past the surface the generated tools expose.
      const roots = rootFieldNames(parsed.document, operation);
      const denied = roots.filter((name) => name !== '__typename' && !allows(name, kind));
      if (denied.length) {
        return errorText(
          `Not permitted: ${denied.map((n) => `\`${n}\``).join(', ')}. ` +
            `This server exposes only part of its schema — use \`${prefix}introspect\` to see ` +
            'which root fields are callable.',
        );
      }

      const result = await runWithContext(
        deps.executor,
        {
          query,
          // Cast: the input schema has already checked this is a record.
          variables: (args.variables as Record<string, unknown> | undefined) ?? {},
          ...(operationName ? { operationName } : {}),
          signal: requestSignal(extra),
        },
        () => deps.resolveContext?.(extra),
      );
      return toCallToolResult(result, maxChars);
    },
  };
}

/* ---------------------------------------------------------------- helpers -- */

/**
 * Root-field names of `operation`, expanding fragment spreads and inline fragments.
 *
 * @param document - The document that defines the fragments the operation may spread.
 * @param operation - The operation whose top-level selections are read.
 * @returns Each root field name once, in the order first selected.
 */
function rootFieldNames(document: DocumentNode, operation: OperationDefinitionNode): string[] {
  const fragments = new Map<string, SelectionSetNode>();
  for (const def of document.definitions) {
    if (def.kind === Kind.FRAGMENT_DEFINITION) {
      fragments.set(def.name.value, def.selectionSet);
    }
  }
  const names: string[] = [];
  const visited = new Set<string>();

  const walk = (selectionSet: SelectionSetNode) => {
    for (const selection of selectionSet.selections) {
      if (selection.kind === Kind.FIELD) {
        names.push(selection.name.value);
      } else if (selection.kind === Kind.INLINE_FRAGMENT) {
        walk(selection.selectionSet);
      } else {
        // A fragment spread at the root would otherwise hide the fields it selects.
        const name = selection.name.value;
        if (visited.has(name)) {
          continue;
        }
        visited.add(name);
        const set = fragments.get(name);
        if (set) {
          walk(set);
        }
      }
    }
  };

  walk(operation.selectionSet);
  return [...new Set(names)];
}

/**
 * Picks the operation to run, matching graphql-js's rules for an omitted name.
 *
 * @param document - The parsed document to pick from.
 * @param operationName - The operation to run, or `undefined` when the document should define only one.
 * @returns The operation, or an `error` message when none matches or the choice is ambiguous.
 */
function pickOperation(
  document: DocumentNode,
  operationName: string | undefined,
): { operation: OperationDefinitionNode } | { error: string } {
  const operations = document.definitions.filter(
    (def): def is OperationDefinitionNode => def.kind === Kind.OPERATION_DEFINITION,
  );
  if (!operations.length) {
    return { error: 'The document defines no operation.' };
  }
  if (operationName) {
    const found = operations.find((op) => op.name?.value === operationName);
    return found ? { operation: found } : { error: `No operation named '${operationName}'.` };
  }
  if (operations.length > 1) {
    const names = operations.map((op) => op.name?.value ?? '<anonymous>').join(', ');
    return { error: `The document defines multiple operations (${names}) — pass operationName.` };
  }
  // Length is exactly 1 here.
  return { operation: operations[0] };
}

/**
 * An optional string argument; the tool's input schema has already checked it.
 *
 * @param value - The raw argument value.
 * @returns The value when it is a string, otherwise `undefined`.
 */
function stringOf(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/**
 * Parses a GraphQL document, reporting a syntax error instead of throwing.
 *
 * @param query - The document source text.
 * @returns The parsed document, or an `error` message that starts with `Syntax error:`.
 */
function tryParse(query: string): { document: DocumentNode } | { error: string } {
  try {
    return { document: parse(query) };
  } catch (cause) {
    return { error: `Syntax error: ${messageOf(cause, 'the parser gave no reason')}` };
  }
}

/**
 * The no-argument `introspect` response: callable root fields plus every type name.
 *
 * @param schema - The schema being described.
 * @param shows - Decides which root fields are listed as callable.
 * @returns The overview as text, one block per root type and a final line of type names.
 */
function overview(schema: GraphQLSchema, shows: RootFieldAllowed): string {
  const lines: string[] = [];
  for (const root of [schema.getQueryType(), schema.getMutationType()]) {
    const sdl = root && rootSdl(root, shows);
    if (sdl) {
      lines.push(sdl, '');
    }
  }
  const names = typeNames(schema);
  lines.push(`Types (${names.length}): ${names.join(', ')}`);
  return lines.join('\n');
}

/** A type, or a field of a type, as a search names it. */
interface SchemaMember {
  type: string;
  field?: string;
}

/** The most matched members one search line lists after its field. */
const EVIDENCE_PER_LINE = 4;

/** How many of the best answers carry an example document. */
const EXAMPLES_PER_ANSWER = 5;

/** The most matched arguments one search line shows on its field. */
const ARGUMENTS_PER_LINE = 3;

/**
 * Lists where the schema answers the words: ranked groups first, then plain substring matches the groups did not
 * mention, leaving out hidden types and root fields that `execute` would refuse.
 *
 * @param schema - The schema to search.
 * @param index - The ranked index of that schema.
 * @param texts - The words and phrases asked for.
 * @param limit - The most lines to return.
 * @param allowed - Which fields may be shown: a root field only when `execute` would run it.
 * @returns One line per answer, empty when nothing matches.
 */
function search(
  schema: GraphQLSchema,
  index: SearchIndex,
  texts: string[],
  limit: number,
  allowed: RootFieldAllowed,
): string[] {
  const lines: string[] = [];
  const mentioned = new Set<string>();
  for (const [rank, group] of groupHits(schema, index.search(texts), allowed).slice(0, limit).entries()) {
    const example = rank < EXAMPLES_PER_ANSWER ? exampleFor(schema, group) : undefined;
    lines.push(example ? `${groupLine(schema, group)}\n${exampleLine(example)}` : groupLine(schema, group));
    for (const id of [...group.path.map((use) => `${use.type}.${use.field}`), ...group.evidence, group.owner]) {
      mentioned.add(id);
    }
  }
  // A substring the words miss, such as `Id` inside `taskId`, still turns up after the ranked answers.
  for (const needle of texts.map((t) => t.toLowerCase())) {
    for (const member of substringMatches(schema, needle)) {
      if (lines.length >= limit) {
        return lines;
      }
      const key = member.field === undefined ? member.type : `${member.type}.${member.field}`;
      if (mentioned.has(key) || (member.field !== undefined && !allowed(member.type, member.field))) {
        continue;
      }
      mentioned.add(key);
      const line = memberLine(schema, member);
      if (line) {
        lines.push(line);
      }
    }
  }
  return lines;
}

/**
 * Renders one search answer: the root field, the field it leads to with its matching arguments and type, and what
 * matched.
 *
 * @param schema - The schema the group comes from.
 * @param group - The answer.
 * @returns A line such as `Query.Page → Page.media(sort): [Media] — MediaSort.SCORE_DESC, Media.averageScore`, with
 *   every field on the way from the root.
 */
function groupLine(schema: GraphQLSchema, group: SearchGroup): string {
  const last = group.path.at(-1);
  let head: string;
  if (last) {
    const args =
      group.field !== undefined && group.arguments.length
        ? `(${group.arguments.slice(0, ARGUMENTS_PER_LINE).join(', ')})`
        : '';
    const type = schema.getType(last.type);
    const returns = isObjectType(type) || isInterfaceType(type) ? `: ${type.getFields()[last.field]?.type}` : '';
    head = `${group.path.map((use) => `${use.type}.${use.field}`).join(' → ')}${args}${returns}`;
  } else {
    head = group.field === undefined ? group.owner : `${group.owner}.${group.field}`;
  }
  const evidence = group.evidence.slice(0, EVIDENCE_PER_LINE);
  return evidence.length ? `${head} — ${evidence.join(', ')}` : head;
}

/**
 * Renders an answer's example document, indented under its line.
 *
 * @param example - The document and the variables the search filled.
 * @returns A line such as `  query($sort: [MediaSort]) { … } variables {"sort":["SCORE_DESC"]}`.
 */
function exampleLine({ document, variables }: SearchExample): string {
  return `  ${document}${variables ? ` variables ${JSON.stringify(variables)}` : ''}`;
}

/**
 * Lists the types and fields whose name or description contains a substring.
 *
 * @param schema - The schema to search.
 * @param needle - The substring to look for, already lower-cased.
 * @returns Each match in schema order, leaving out hidden types.
 */
function* substringMatches(schema: GraphQLSchema, needle: string): Generator<SchemaMember> {
  const matches = (...values: (string | null | undefined)[]) =>
    values.some((value) => value?.toLowerCase().includes(needle));
  for (const type of Object.values(schema.getTypeMap())) {
    if (isHiddenType(type)) {
      continue;
    }
    if (matches(type.name, type.description)) {
      yield { type: type.name };
    }
    if (!(isObjectType(type) || isInterfaceType(type) || isInputObjectType(type))) {
      continue;
    }
    for (const field of Object.values(type.getFields())) {
      if (matches(field.name, field.description)) {
        yield { type: type.name, field: field.name };
      }
    }
  }
}

/**
 * Renders a type or field as a search answers with it.
 *
 * @param schema - The schema the member belongs to.
 * @param member - The type, or the type and field.
 * @returns A line such as `Todo.dueAt: String — When it is due`, or `undefined` when the schema has no such member.
 */
function memberLine(schema: GraphQLSchema, { type: typeName, field: fieldName }: SchemaMember): string | undefined {
  const type = schema.getType(typeName);
  if (!type) {
    return undefined;
  }
  if (fieldName === undefined) {
    return `${kindWord(type)} ${type.name}${describeSuffix(type.description)}`;
  }
  if (!(isObjectType(type) || isInterfaceType(type) || isInputObjectType(type))) {
    return undefined;
  }
  const field = type.getFields()[fieldName];
  if (!field) {
    return undefined;
  }
  const shown = 'args' in field ? signature(field) : `${field.name}: ${field.type}`;
  return `${type.name}.${shown}${describeSuffix(field.description)}`;
}

/**
 * Renders a field the way SDL writes it, with its arguments, type and any deprecation.
 *
 * @param field - The field to render.
 * @returns The line, such as `todo(id: ID!): Todo`.
 */
// biome-ignore lint/suspicious/noExplicitAny: signatures are printed for any root field
function signature(field: GraphQLField<any, any>): string {
  const args = field.args.length ? `(${field.args.map(argumentSignature).join(', ')})` : '';
  // The overview builds its own lines instead of printing SDL, so it has to add `@deprecated` itself.
  // Without it an agent may pick a deprecated root field, since this listing can be its whole view of them.
  const deprecated = field.deprecationReason ? ` @deprecated(reason: ${JSON.stringify(field.deprecationReason)})` : '';
  return `${field.name}${args}: ${field.type}${deprecated}`;
}

/**
 * Renders an argument the way SDL writes it, with its default when it has one.
 *
 * @param arg - The argument to render.
 * @returns The argument, such as `first: Int = 20`.
 */
function argumentSignature(arg: GraphQLArgument): string {
  const fallback = defaultOf(arg);
  return fallback === undefined ? `${arg.name}: ${arg.type}` : `${arg.name}: ${arg.type} = ${fallback}`;
}

/**
 * Gives the SDL keyword a search hit is labelled with.
 *
 * @param type - The type that matched.
 * @returns `interface` or `input` for those kinds, and `type` for everything else.
 */
function kindWord(type: GraphQLNamedType): string {
  if (isObjectType(type)) {
    return 'type';
  }
  if (isInterfaceType(type)) {
    return 'interface';
  }
  if (isInputObjectType(type)) {
    return 'input';
  }
  return 'type';
}

/**
 * Formats a description for the end of a search hit.
 *
 * @param [description] - The description of the type or field, if it has one.
 * @returns A dash followed by the first line of the description, or an empty string when there is none.
 */
function describeSuffix(description?: string | null): string {
  return description ? ` — ${description.trim().split('\n')[0]}` : '';
}

/**
 * Lists the names of every type that belongs to the API.
 *
 * @param schema - The schema whose type map is read.
 * @returns The type names in schema order, without the hidden types.
 */
function typeNames(schema: GraphQLSchema): string[] {
  return Object.values(schema.getTypeMap())
    .filter((type) => !isHiddenType(type))
    .map((type) => type.name);
}

/**
 * `'Toodo'` → `" Did you mean 'Todo'?"` — a cheap prefix/substring nudge.
 *
 * @param input - The name the caller gave.
 * @param candidates - The names that exist.
 * @returns A hint naming up to three near matches, with a leading space, or an empty string when none is near.
 */
function suggest(input: string, candidates: string[]): string {
  const lower = input.toLowerCase();
  const near = candidates.filter(
    (name) => name.toLowerCase().startsWith(lower.slice(0, 3)) || name.toLowerCase().includes(lower),
  );
  return near.length
    ? ` Did you mean ${near
        .slice(0, 3)
        .map((n) => `'${n}'`)
        .join(', ')}?`
    : '';
}

/**
 * Wraps a message as a failed tool result.
 *
 * @param body - The message shown to the caller.
 * @returns A result with `isError` set and the message as its only text content.
 */
function errorText(body: string): CallToolResult {
  return { content: [{ type: 'text', text: body }], isError: true };
}

/**
 * The error result for a document that failed validation, with the SDL of the types the errors are about.
 *
 * @param document - The rejected document.
 * @param errors - The validation errors, at least one.
 * @param context - The prefix, schema, rules and budget shared by the meta tools.
 * @returns An error result listing each message, then the SDL that fits.
 */
function invalidDocument(
  document: DocumentNode,
  errors: ReadonlyArray<GraphQLError>,
  context: MetaToolContext,
): CallToolResult {
  const involved: InvolvedType[] = [];
  for (const type of involvedTypes(context.deps.schema, document, errors)) {
    const sdl = shownSdl(type, context);
    if (sdl) {
      involved.push({ name: type.name, sdl });
    }
  }
  return invalidDocumentResult(
    errors.map((error) => error.message),
    involved,
    `Call \`${context.prefix}introspect\` with a type name to see one.`,
    context.maxChars,
  );
}

/**
 * The SDL a rejected document may be shown for one type, keeping to what the tools let an agent call.
 *
 * A root type lists only the fields the allow rules let `execute` call, like the overview does; `Mutation` is left
 * out when mutations are off, and `Subscription` always. Any other type prints in full, as `introspect` prints it.
 *
 * @param type - A type the errors are about.
 * @param context - The schema, allow rules and mutation switch shared by the meta tools.
 * @returns The SDL, or `undefined` when nothing of the type may be shown.
 */
function shownSdl(type: GraphQLNamedType, { deps, shows }: MetaToolContext): string | undefined {
  const { schema } = deps;
  const roots = [schema.getQueryType(), schema.getMutationType(), schema.getSubscriptionType()];
  const isRoot = roots.some((root) => root === type);
  if (!isRoot) {
    return withShapeExample(type);
  }
  return isObjectType(type) ? rootSdl(type, shows) : undefined;
}

/**
 * Prints a root type with only the fields that may be shown.
 *
 * @param root - The `Query`, `Mutation` or `Subscription` type.
 * @param shows - Decides which of its fields are listed.
 * @returns The type's SDL, or `undefined` when none of its fields may be shown.
 */
function rootSdl(root: GraphQLObjectType, shows: RootFieldAllowed): string | undefined {
  const fields = Object.values(root.getFields()).filter((field) => shows(root.name, field.name));
  const hasFields = fields.length > 0;
  return hasFields
    ? [`type ${root.name} {`, ...fields.map((field) => `  ${signature(field)}`), '}'].join('\n')
    : undefined;
}

/**
 * Finds the abort signal of the MCP request a tool call belongs to.
 *
 * @param extra - The SDK's per-request context, as a tool handler receives it.
 * @returns The signal, or `undefined` when the context carries none.
 */
function requestSignal(extra: unknown): AbortSignal | undefined {
  const request = isRecord(extra) && isRecord(extra.mcpReq) ? extra.mcpReq : undefined;
  return request?.signal instanceof AbortSignal ? request.signal : undefined;
}

/**
 * Tells whether a value is a non-null object.
 *
 * @param value - Anything.
 * @returns `true` for an object that is not `null`.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * Maps each operation root type's name to its kind.
 *
 * @param schema - The schema.
 * @returns `Query` and `Mutation` (by their names in this schema), when the schema has them.
 */
function rootKindsOf(schema: GraphQLSchema): Map<string, OperationKind> {
  const kinds = new Map<string, OperationKind>();
  for (const [root, kind] of [
    [schema.getQueryType(), OperationKind.query],
    [schema.getMutationType(), OperationKind.mutation],
  ] as const) {
    if (root) {
      kinds.set(root.name, kind);
    }
  }
  return kinds;
}

/**
 * Whether a type is GraphQL's own machinery rather than part of the API.
 *
 * @param type - A type from the schema's type map.
 * @returns `true` for introspection types and anything named `__…`.
 */
function isHiddenType(type: GraphQLNamedType): boolean {
  return isIntrospectionType(type) || type.name.startsWith('__');
}
