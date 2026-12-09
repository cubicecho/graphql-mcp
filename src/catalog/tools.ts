/**
 * Turns a `GraphQLSchema` into a flat list of {@link ToolDescriptor}s — one per
 * `Query`/`Mutation` root field. This is the heart of the wrapper: it reads the
 * SDL (field + argument descriptions, types) and projects each operation into an
 * MCP tool whose name, description, and input schema mirror the GraphQL surface
 * one-to-one.
 *
 * Descriptors are pure data (no SDK, no executor). `registerGraphqlTools` binds
 * them to an executor and an `McpServer`.
 */

import type { GraphQLArgument, GraphQLSchema } from 'graphql';
import { astFromValue, isNonNullType, print } from 'graphql';
import { declaredDefault } from '../core/declared-default.ts';
import { TOOL_DEFAULTS } from '../core/defaults.ts';
import { packageError } from '../core/errors.ts';
import { operationRoots } from '../core/schema-roots.ts';
import { type AnyGraphQLField, NullBranches, OperationKind, type ToolAnnotations } from '../core/types.ts';
import type { AnyZodType, ZodShape } from '../core/zod-compat.ts';
import { buildArgExample } from '../input/arg-example.ts';
import {
  argsToZodShape,
  branchesAt,
  type InputFieldFilter,
  type NullBranchesSetting,
  type ScalarMapping,
  type ZodShapeOptions,
} from '../input/zod-schema.ts';
import { buildOutputSchema } from '../output/output-schema.ts';
import { paginationHint } from '../output/pagination.ts';
import { type SelectionGaps, selectionGaps } from '../output/selection.ts';
import { buildOperation } from './operation.ts';
import { compileRules } from './rules.ts';

/**
 * Turns a tool's validated arguments into the variables its operation sends.
 *
 * `args` has already been checked against the tool's advertised `inputSchema`, so a mapper reshapes and never
 * validates. `extra` is the SDK's per-call handler argument, so a mapper can inject something request-scoped. A key
 * that is not a variable the operation declares is reported as `ErrorCode.BadToolConfig`, because graphql-js would otherwise
 * discard it silently.
 */
export type ArgMapper = (
  args: Record<string, unknown>,
  extra: unknown,
) => Record<string, unknown> | Promise<Record<string, unknown>>;

/** A schema-derived MCP tool, prior to being bound to an executor/server. */
export interface ToolDescriptor {
  /** Tool name (the field name under `nameCase`, unless remapped via `toolName`). */
  name: string;
  /** Whether this came from `Query` or `Mutation`. */
  kind: OperationKind;
  /** Human-friendly title (e.g. `Create Todo`). */
  title: string;
  /** Full tool description, derived from the SDL. */
  description: string;
  /** Zod raw shape for the field's arguments (the tool `inputSchema`). */
  inputSchema: ZodShape;
  /**
   * Zod schema describing what the tool returns, mirroring the selection set it sends: the root field's value when
   * {@link ToolDescriptor.dataKey} is set (a generated tool, or an operation tool with one unconditional root field),
   * otherwise the whole of `data` (an operation with several root fields). Registered with the SDK, deep-nullable and
   * inside the result envelope, only under the `structuredContent` server option.
   */
  outputSchema: AnyZodType;
  /**
   * The key under the result's `data` that {@link ToolDescriptor.outputSchema} describes: the root field, for a
   * generated tool. Absent when the schema describes `data` itself, as an operation tool's does.
   */
  dataKey?: string;
  /** MCP behaviour hints, defaulted from the operation kind. */
  annotations: ToolAnnotations;
  /** The pre-built operation document this tool runs. */
  query: string;
  /** The operation name inside `query` (the root-field name — not the tool name). */
  operationName: string;
  /**
   * The variables the operation in {@link ToolDescriptor.query} declares.
   *
   * Without {@link ToolDescriptor.mapArgs} these are also the advertised
   * argument names, and the handler plucks them straight from validated input.
   * With one, the advertised shape and the operation's variables are no longer
   * the same list, and this stays the *operation's* side of it — so it becomes
   * the check that a mapper returned something the operation can actually send.
   */
  argNames: string[];
  /**
   * Rewrites validated arguments into the operation's variables, letting a tool
   * advertise a shape that isn't the field's own.
   *
   * The point is to flatten a generated argument surface without hand-writing
   * the operation behind it: advertise `id: String!` from `decorate` while the
   * query still sends `where: { id: { eq } }`. Set it alongside a replaced
   * `inputSchema` — the advertised schema and the pre-call validator are the
   * same object, so replacing it is coherent end to end.
   *
   * Optional, and absent it changes nothing: a descriptor without one plucks
   * {@link ToolDescriptor.argNames} from the arguments as before.
   */
  mapArgs?: ArgMapper;
  /**
   * The selection depth `query` and {@link ToolDescriptor.outputSchema} were
   * built at. Always set by {@link buildTools}; optional so a hand-built
   * descriptor need not carry one.
   *
   * Settable from `decorate`, which rebuilds the operation, the description, and
   * the output schema at the new depth — the three would otherwise disagree
   * about what the tool returns. Prefer a `selectionDepth` callback in the
   * options when the depth is a function of the field, which is the common case;
   * that decides the depth before anything is built instead of after.
   */
  selectionDepth?: number;
  /**
   * Whether this tool's nullable arguments advertise an explicit `null` branch.
   * Always set by {@link buildTools}; optional so a hand-built descriptor need
   * not carry one.
   *
   * Settable from `decorate`, which rebuilds the input schema *and* the
   * description at the new setting — the description's per-argument advice about
   * sending an explicit `null` is only true for one of the two modes, so the
   * prose and the schema have to move together.
   */
  nullBranches?: NullBranchesSetting;
  /**
   * Advice naming the field's pagination argument, appended to a result's
   * truncation note. Absent when the field takes no recognised paging argument.
   */
  pageHint?: string;
}

/**
 * Per-field MCP metadata read from `field.extensions.mcp`, set where the schema
 * is defined. Applied over the SDL-derived defaults (and under `decorate`).
 */
export interface McpFieldExtensions {
  /** Skip this field entirely. */
  hidden?: boolean;
  /** Override the tool name (wins over the `toolName` option). */
  name?: string;
  /** Override the humanized title (also reflected in `annotations.title`). */
  title?: string;
  /** Replace the SDL-derived description. */
  description?: string;
  /** Append to the description (after a blank line) instead of replacing it. */
  appendDescription?: string;
  /** Shallow-merged over the kind-derived default annotations. */
  annotations?: Partial<ToolAnnotations>;
  /** Per-field selection depth (overrides the `selectionDepth` option). */
  selectionDepth?: number;
  /** Per-field null-branch handling (overrides the `nullBranches` option). */
  nullBranches?: NullBranchesSetting;
  /** Per-field argument-example depth, `0` to omit them (overrides the option). */
  exampleDepth?: number;
}

/**
 * Selection depth for a schema's tools: one number for every field, or a
 * callback deciding per field.
 *
 * The callback exists because depth is a per-field trade-off that a generated
 * schema gives you nowhere to record. A field returning a large collection of
 * rich objects wants depth 1; its neighbours are cheap at 2 and far more useful
 * there. With a single number the worst field sets the depth and every other
 * tool pays for it.
 */
export type SelectionDepth = number | ((field: AnyGraphQLField, kind: OperationKind) => number);

/**
 * Null-branch handling for a schema's tools, as one mode for every field, a callback deciding per field,
 * `{ byType }` deciding per named input type, or `{ byParent }` deciding per input object for the fields in it.
 *
 * A callback fits a generated CRUD surface, where reads never legitimately take an explicit null and writes use one
 * to clear a column. A per-kind callback can render one input type two ways across the tool listing, so see
 * `_agents/docs/input-size.md` before flattening every tool's `$defs` into a single downstream namespace. `{ byType }`
 * and `{ byParent }` give one named type one rendered body, so they stay safe under a flattened `$defs` and carry into
 * `operations`, where the field callback cannot. A filter's null branches sit on its scalar leaves, whose own type is
 * `String` or `Int`, so a rule naming the filter type belongs in `byParent`; root arguments then keep the default.
 *
 * ```ts
 * nullBranches: (_field, kind) => (kind === OperationKind.Query ? 'never' : 'always')
 * nullBranches: { byParent: (inputType) => (inputType.name.endsWith('Filter') ? 'never' : 'always') }
 * ```
 */
export type NullBranchesOption =
  | NullBranchesSetting
  | ((field: AnyGraphQLField, kind: OperationKind) => NullBranchesSetting);

/**
 * How deep an argument's `shape:` example expands, or a callback deciding per
 * field. `0` omits examples for that field.
 *
 * The depth bounds *optional* expansion only — a required field is always shown,
 * because an example missing one is a call the server rejects. See
 * {@link BuildToolsOptions.exampleDepth}.
 */
export type ExampleDepth = number | ((field: AnyGraphQLField, kind: OperationKind) => number);

/**
 * How a GraphQL field name is cased when projected into a tool name.
 * `'snake'` (the default) matches the convention MCP servers use; `'preserve'`
 * keeps the field name exactly as the schema spells it.
 */
export const NameCase = {
  Snake: 'snake',
  Preserve: 'preserve',
  /** @deprecated Use `NameCase.Snake`; removed in the next major. */
  snake: 'snake',
  /** @deprecated Use `NameCase.Preserve`; removed in the next major. */
  preserve: 'preserve',
} as const;
export type NameCase = (typeof NameCase)[keyof typeof NameCase];

/**
 * How a mutation's `destructiveHint` and `idempotentHint` are decided.
 *
 * `'uniform'` (the default) marks every mutation destructive and non-idempotent. `'byName'` reads a conventional
 * prefix on a word boundary, where `create`, `add` or `insert` clears `destructiveHint`, `delete`, `remove` or
 * `destroy` sets `idempotentHint`, and any other name keeps the uniform default. It is opt-in because it changes
 * what a client asks the operator to confirm.
 */
export const MutationHints = {
  Uniform: 'uniform',
  ByName: 'byName',
  /** @deprecated Use `MutationHints.Uniform`; removed in the next major. */
  uniform: 'uniform',
  /** @deprecated Use `MutationHints.ByName`; removed in the next major. */
  byName: 'byName',
} as const;
export type MutationHints = (typeof MutationHints)[keyof typeof MutationHints];

/** Options controlling which fields become tools and how they're named. */
export interface BuildToolsOptions {
  /**
   * Wrap `Query` fields as tools.
   *
   * @defaultValue `true`
   */
  includeQueries?: boolean;
  /**
   * Wrap `Mutation` fields as tools.
   *
   * @defaultValue `true`
   */
  includeMutations?: boolean;
  /**
   * Project fields carrying `@deprecated` into tools, with the reason in the description. Set `false` to drop
   * them when a replacement exists and an agent should never reach for the old one.
   *
   * @defaultValue `true`
   */
  includeDeprecated?: boolean;
  /**
   * Selection-set depth for return types (see `buildSelectionSet`). Also drives `outputSchema`, so the
   * descriptor's schema always matches what the generated operation selects.
   *
   * A callback ({@link SelectionDepth}) sets it per field, which gives the one expensive field of a generated schema
   * a shallower selection without flattening every other tool to match.
   *
   * @defaultValue `TOOL_DEFAULTS.selectionDepth`
   */
  selectionDepth?: SelectionDepth;
  /**
   * Zod schemas for GraphQL scalars, keyed by scalar name (or a resolver
   * function). Consulted before the built-in mapping, so custom scalars stop
   * falling back to `z.any()` — and `ID`/`String` can be retyped. A generated
   * map (e.g. `defaultScalarMap` from `@vantreeseba/graphql-zod`) can be spread
   * in directly.
   */
  scalars?: ScalarMapping;
  /**
   * Prune fields from the input *types* a tool advertises — the one axis every
   * other option here misses, since the rest all address a root field. Return
   * `false` to drop a field.
   *
   * ```ts
   * // drop relation filters from the MCP projection; the API keeps them
   * inputField: (field) => !/ListRelationFilter/.test(String(field.type))
   * ```
   *
   * Applies to every tool: it is a statement about the type, not about the
   * field it was reached through, and it has to be — see
   * {@link ZodShapeOptions.inputField} for why a per-root-field prune cannot
   * work. Pruning a non-null field throws.
   */
  inputField?: InputFieldFilter;
  /**
   * Whether a nullable argument advertises an explicit `null` branch alongside being absent from `required`.
   *
   * `'never'` drops the branch, which roughly halves the node count of a filter-heavy input schema, but an explicit
   * `null` becomes a validation error, so a mutation that uses `null` to clear a field can no longer express that.
   * A callback sets it per field, `{ byType }` per named input type and `{ byParent }` per enclosing input object, as
   * {@link NullBranchesOption} describes.
   *
   * @defaultValue `TOOL_DEFAULTS.nullBranches`
   */
  nullBranches?: NullBranchesOption;
  /**
   * How deep the `shape:` example under each argument expands; `0` turns examples off.
   *
   * An argument whose type is an input object gets a compact JSON literal in its description showing what to send,
   * because a model does not read a large `inputSchema`. The examples cost about 1% of the listing. A callback sets
   * it per field, and `extensions.mcp.exampleDepth` or a `decorate` patch replacing `description` still have the
   * last word.
   *
   * @defaultValue `TOOL_DEFAULTS.exampleDepth`
   */
  exampleDepth?: ExampleDepth;
  /**
   * How mutation `destructiveHint`/`idempotentHint` are decided. `'byName'` derives them from the conventional
   * `create`/`delete` prefixes. See {@link MutationHints}.
   *
   * @defaultValue `'uniform'`
   */
  mutationHints?: MutationHints;
  /**
   * Keep only fields matching one of these patterns (`compileRules` syntax:
   * `'todos'`, `'Query.*'`, `'delete*'`). Omit to keep every field; a present
   * but empty array matches nothing and so exposes no tools.
   */
  include?: string[];
  /** Drop fields matching one of these patterns. Wins over `include` and `filter`. */
  exclude?: string[];
  /** Keep a field only when this returns `true`. Receives the field and its kind. The `execute` meta tool obeys it too. */
  filter?: (field: AnyGraphQLField, kind: OperationKind) => boolean;
  /**
   * Case convention for generated tool names. `'snake'` converts
   * the GraphQL field name to `snake_case` (`createTodo` → `create_todo`) —
   * every example in the MCP spec names tools that way, and it's what agents
   * see across other servers. `'preserve'` keeps the field name verbatim.
   *
   * Only the *name* changes: the humanized `title` (`Create Todo`) and the
   * description still carry the real field name, and `include`/`exclude`
   * patterns match the GraphQL field name either way.
   *
   * @defaultValue `'snake'`
   */
  nameCase?: NameCase;
  /**
   * Map a field to a custom tool name, which is used verbatim without `nameCase` applied on top.
   *
   * Return `undefined` to decline and keep the default, the field name under `nameCase`. Do not reimplement the
   * casing, because a hand-rolled snake_case diverges from {@link applyNameCase} on an acronym run such as
   * `parseURLFilter` and nothing reports it.
   */
  toolName?: (field: AnyGraphQLField, kind: OperationKind) => string | undefined;
  /**
   * Adjust a generated descriptor last, after `extensions.mcp` metadata. Return
   * a full or partial descriptor to merge, or nothing to keep it as-is. Keys set
   * to `undefined` are ignored and `annotations` merge over the existing ones.
   * If you override `query`, `argNames`, or `operationName`, they must stay
   * mutually consistent.
   */
  decorate?: (
    descriptor: ToolDescriptor,
    field: AnyGraphQLField,
    kind: OperationKind,
  ) => ToolDescriptor | Partial<ToolDescriptor> | undefined;
}

/**
 * Builds the {@link ToolDescriptor}s for a schema's root fields.
 *
 * Each field runs through a fixed pipeline: `exclude`/`include` rules → the
 * `filter` callback → `extensions.mcp.hidden` → SDL-derived defaults →
 * `extensions.mcp` metadata → the `decorate` callback. Later stages win; the
 * rule/filter stages only drop fields, never rename them.
 *
 * @param schema - The GraphQL schema to wrap.
 * @param [options] - Inclusion, depth, filtering, naming, and decoration options.
 * @returns One descriptor per included root field.
 * @throws If two included fields map to the same final tool name (e.g. a query
 *   and a mutation share a name) — resolve the clash with `toolName`,
 *   `extensions.mcp.name`, `decorate`, or a filtering option. Also if an
 *   `include`/`exclude` pattern has a prefix other than `Query`/`Mutation`.
 */
export function buildTools(schema: GraphQLSchema, options: BuildToolsOptions = {}): ToolDescriptor[] {
  const { includeQueries = true, includeMutations = true } = options;
  const isExposed = exposureOf(options);
  const included = { [OperationKind.Query]: includeQueries, [OperationKind.Mutation]: includeMutations };
  const roots = operationRoots(schema).filter(([, kind]) => included[kind]);
  const descriptors: ToolDescriptor[] = [];
  const seen = new Set<string>();
  for (const [root, kind] of roots) {
    for (const field of Object.values(root?.getFields() ?? {})) {
      if (!isExposed(field, kind)) {
        continue;
      }
      const extensions = mcpExtensionsOf(field);
      const built = descriptorOptionsFor(schema, field, kind, extensions, options);
      const descriptor = decorated(describeField(field, built, extensions), {
        field,
        built,
        extensions,
        decorate: options.decorate,
      });
      if (seen.has(descriptor.name)) {
        throw packageError(
          `duplicate tool name '${descriptor.name}'. A query and mutation field ` +
            'likely collide, or two field names differ only in case — disambiguate with ' +
            "`nameCase: 'preserve'`, `toolName`, `extensions.mcp.name`, `decorate`, or a " +
            'filtering option.',
        );
      }
      seen.add(descriptor.name);
      descriptors.push(descriptor);
    }
  }
  return descriptors;
}

/**
 * Reads a field's `extensions.mcp` metadata.
 *
 * @param field - A root field.
 * @returns The metadata, or `undefined` when the field carries none.
 */
function mcpExtensionsOf(field: AnyGraphQLField): McpFieldExtensions | undefined {
  return (field.extensions as { mcp?: McpFieldExtensions } | undefined)?.mcp;
}

/** The options {@link exposureOf} reads. */
export type ExposureOptions = Pick<BuildToolsOptions, 'includeDeprecated' | 'include' | 'exclude' | 'filter'>;

/**
 * Compiles the filtering options and `extensions.mcp.hidden` into one question: does this field become a tool?
 * The `execute` meta tool asks it too, so a raw document cannot reach a field the tools leave out.
 *
 * @param options - Reads `includeDeprecated`, `include`, `exclude` and `filter`.
 * @returns A predicate over a root field and its kind.
 */
export function exposureOf(options: ExposureOptions): (field: AnyGraphQLField, kind: OperationKind) => boolean {
  const { includeDeprecated = true } = options;
  // A present-but-empty `include` denies everything (matching `compileRules([])`);
  // only an omitted `include` keeps every field.
  const included = options.include ? compileRules(options.include) : undefined;
  const excluded = options.exclude ? compileRules(options.exclude) : undefined;
  return (field, kind) => {
    const isDeprecated = Boolean(field.deprecationReason);
    if (isDeprecated && !includeDeprecated) {
      return false;
    }
    if (excluded?.(field.name, kind)) {
      return false;
    }
    const isNotIncluded = included !== undefined && !included(field.name, kind);
    if (isNotIncluded) {
      return false;
    }
    const isFilteredOut = options.filter !== undefined && !options.filter(field, kind);
    if (isFilteredOut) {
      return false;
    }
    return !mcpExtensionsOf(field)?.hidden;
  };
}

/**
 * Resolves everything {@link toDescriptor} needs for one field: its name and the
 * per-field settings, where `extensions.mcp` wins over the `buildTools` options.
 *
 * @param schema - The schema the field belongs to.
 * @param field - The root field.
 * @param kind - Whether it came from `Query` or `Mutation`.
 * @param extensions - The field's `extensions.mcp`, if any.
 * @param options - The `buildTools` options.
 * @returns The options the descriptor is built — and, after a patch, rebuilt — with.
 */
function descriptorOptionsFor(
  schema: GraphQLSchema,
  field: AnyGraphQLField,
  kind: OperationKind,
  extensions: McpFieldExtensions | undefined,
  options: BuildToolsOptions,
): DescriptorOptions {
  return {
    schema,
    name: options.toolName?.(field, kind) ?? applyNameCase(field.name, options.nameCase),
    kind,
    selectionDepth: extensions?.selectionDepth ?? depthFor(options.selectionDepth, field, kind),
    shape: {
      scalars: options.scalars,
      nullBranches: extensions?.nullBranches ?? branchesFor(options.nullBranches, field, kind),
      inputField: options.inputField,
    },
    mutationHints: options.mutationHints ?? MutationHints.Uniform,
    exampleDepth: extensions?.exampleDepth ?? depthFor(options.exampleDepth, field, kind),
  };
}

/**
 * Builds a field's descriptor and overlays its `extensions.mcp` metadata.
 *
 * @param field - The root field.
 * @param built - The options from {@link descriptorOptionsFor}.
 * @param extensions - The field's `extensions.mcp`, if any.
 * @returns The descriptor before any `decorate` patch.
 */
function describeField(
  field: AnyGraphQLField,
  built: DescriptorOptions,
  extensions: McpFieldExtensions | undefined,
): ToolDescriptor {
  const descriptor = toDescriptor(field, built);
  return extensions ? applyExtensions(descriptor, extensions) : descriptor;
}

/** What {@link decorated} needs beyond the descriptor itself. */
interface Decoration {
  /** The root field the descriptor was built from. */
  field: AnyGraphQLField;
  /** The options it was built with, reused for a rebuild. */
  built: DescriptorOptions;
  /** The field's `extensions.mcp`, reapplied after a rebuild. */
  extensions: McpFieldExtensions | undefined;
  /** The `buildTools` `decorate` callback, if any. */
  decorate: BuildToolsOptions['decorate'];
}

/**
 * Applies the `decorate` callback's patch, rebuilding the descriptor first when
 * the patch changes its selection depth or null-branch mode.
 *
 * @param descriptor - The descriptor from {@link describeField}.
 * @param decoration - The field, its build options and the callback.
 * @returns The patched descriptor, or `descriptor` when there is no patch.
 */
function decorated(descriptor: ToolDescriptor, decoration: Decoration): ToolDescriptor {
  const { field, built, extensions, decorate } = decoration;
  const patch = decorate?.(descriptor, field, built.kind);
  if (!patch) {
    return descriptor;
  }
  // A patched depth or null-branch mode changes everything derived from it, so the descriptor is rebuilt. Both are
  // resolved first, because forwarding a stale copy of the one the patch did not mention would silently reset it.
  const depth = patch.selectionDepth ?? descriptor.selectionDepth;
  const branches = patch.nullBranches ?? descriptor.nullBranches;
  const isUnchanged = depth === descriptor.selectionDepth && branches === descriptor.nullBranches;
  const base = isUnchanged
    ? descriptor
    : describeField(
        field,
        { ...built, selectionDepth: depth, shape: { ...built.shape, nullBranches: branches } },
        extensions,
      );
  // The patch goes over the rebuilt descriptor, so an explicit `query` or
  // `description` alongside it still wins.
  return applyPatch(base, patch);
}

/**
 * Merges a `decorate` return value onto the descriptor. Keys explicitly set to
 * `undefined` are ignored (so a patch never blanks a required field),
 * `annotations` merge rather than replace, and a patched `title` mirrors into
 * `annotations.title` unless the patch sets that itself — the SDK advertises
 * both, so they must not drift apart.
 *
 * @param descriptor - The descriptor to patch, which is left unmodified.
 * @param patch - The `decorate` return value, full or partial.
 * @returns A new descriptor with the patch merged in.
 */
function applyPatch(descriptor: ToolDescriptor, patch: ToolDescriptor | Partial<ToolDescriptor>): ToolDescriptor {
  // A replaced `inputSchema` under the generated `description` would describe arguments the tool now rejects, so
  // that pairing is refused at boot. A mapper that keeps the same keys sets no `inputSchema` and never trips it.
  const remapsUnderGeneratedDescription =
    patch.mapArgs !== undefined && patch.inputSchema !== undefined && patch.description === undefined;
  if (remapsUnderGeneratedDescription) {
    throw packageError(
      `tool '${descriptor.name}' sets \`mapArgs\` and \`inputSchema\` without a ` +
        "`description`. The generated description still lists the field's own arguments, " +
        'which this tool no longer accepts — set `description` in the same patch.',
    );
  }
  const set = Object.entries(patch).filter(([, value]) => value !== undefined);
  const merged: ToolDescriptor = Object.assign({ ...descriptor }, Object.fromEntries(set));
  if (patch.annotations) {
    merged.annotations = { ...descriptor.annotations, ...patch.annotations };
  }
  const titleNeedsMirroring = patch.title !== undefined && patch.annotations?.title === undefined;
  if (titleNeedsMirroring) {
    merged.annotations = { ...merged.annotations, title: patch.title };
  }
  return merged;
}

/**
 * Overlays `field.extensions.mcp` metadata onto the SDL-derived descriptor.
 *
 * @param descriptor - The SDL-derived descriptor, which is left unmodified.
 * @param extensions - The field's `extensions.mcp` metadata.
 * @returns A new descriptor with the name, title, description and annotations the metadata sets.
 */
function applyExtensions(descriptor: ToolDescriptor, extensions: McpFieldExtensions): ToolDescriptor {
  let description = extensions.description ?? descriptor.description;
  if (extensions.appendDescription) {
    description = `${description}\n\n${extensions.appendDescription}`;
  }
  return {
    ...descriptor,
    name: extensions.name ?? descriptor.name,
    title: extensions.title ?? descriptor.title,
    description,
    annotations: {
      ...descriptor.annotations,
      ...(extensions.title ? { title: extensions.title } : {}),
      ...extensions.annotations,
    },
  };
}

/**
 * Everything {@link toDescriptor} needs about one field beyond the field itself.
 *
 * One object rather than a positional list because `buildTools` calls
 * `toDescriptor` *twice* — once to build, and again to rebuild when a `decorate`
 * patch changes what the operation selects. A per-field input added as a
 * parameter is easy to forward at the first call site and forget at the second,
 * and the result is silently wrong for exactly the tools a patch touched. With
 * an object the rebuild spreads what it was built with and overrides the one key
 * that changed.
 */
interface DescriptorOptions {
  /** The schema the field belongs to, so an interface return type can be expanded. */
  schema: GraphQLSchema;
  /** The tool name, already through `toolName`/`nameCase`. */
  name: string;
  /** Whether the field came from `Query` or `Mutation`. */
  kind: OperationKind;
  /** Depth to build the selection at; `undefined` takes the package default. */
  selectionDepth?: number;
  /** Scalar mapping and null-branch handling for the input schema. */
  shape?: ZodShapeOptions;
  /** How a mutation's write hints are decided. */
  mutationHints?: MutationHints;
  /** Depth for the argument `shape:` examples; `0` omits them. */
  exampleDepth?: number;
}

/**
 * Builds the descriptor for one root field from its SDL: the operation it runs, its description, its input and
 * output schemas and its annotations.
 *
 * @param field - The root field the tool calls.
 * @param options - The tool name, the kind and the per-field settings.
 * @returns The descriptor before any `extensions.mcp` metadata or `decorate` patch is applied.
 */
function toDescriptor(field: AnyGraphQLField, options: DescriptorOptions): ToolDescriptor {
  const {
    schema,
    name,
    kind,
    selectionDepth,
    shape = {},
    mutationHints = MutationHints.Uniform,
    exampleDepth = TOOL_DEFAULTS.exampleDepth,
  } = options;
  const { query, operationName, argNames, selection } = buildOperation(kind, field, selectionDepth, schema);
  const pageHint = paginationHint(field.args);
  // Resolved once and passed to all three: the argument prose warns about an explicit `null` only where one can
  // still be sent, so the schema and the description must be built at the same mode.
  const nullBranches = shape.nullBranches ?? TOOL_DEFAULTS.nullBranches;
  return {
    name,
    kind,
    title: humanize(field.name),
    description: buildDescription({
      field,
      kind,
      selection,
      gaps: selectionGaps(field.type, selectionDepth, schema),
      nullBranches,
      exampleDepth,
    }),
    inputSchema: argsToZodShape(field.args, { ...shape, nullBranches }),
    // `nullBranches` is an input concern, the ability to send an explicit null. An output schema describes what
    // comes back, which the caller does not choose, so it keeps its null branches.
    outputSchema: buildOutputSchema(field.type, selectionDepth, shape.scalars, schema),
    dataKey: field.name,
    annotations: annotationsFor(kind, field.name, humanize(field.name), mutationHints),
    query,
    operationName,
    argNames,
    selectionDepth: selectionDepth ?? TOOL_DEFAULTS.selectionDepth,
    nullBranches,
    ...(pageHint ? { pageHint } : {}),
  };
}

/**
 * A depth for one field: a callback is asked, a number is taken as-is.
 *
 * @param depth - A fixed depth, a per-field callback, or `undefined` when the option is unset.
 * @param field - The root field handed to the callback.
 * @param kind - Whether the field came from `Query` or `Mutation`.
 * @returns The depth for this field, or `undefined` when the option is unset.
 */
function depthFor(
  depth: SelectionDepth | ExampleDepth | undefined,
  field: AnyGraphQLField,
  kind: OperationKind,
): number | undefined {
  return typeof depth === 'function' ? depth(field, kind) : depth;
}

/**
 * The null-branch setting for one field: a callback is asked, anything else
 * taken as-is. A `{ byType }` or `{ byParent }` object is *not* a callback — it is resolved later,
 * per input position, by {@link branchesAt}.
 *
 * @param nullBranches - A fixed setting, a per-field callback, or `undefined` when the option is unset.
 * @param field - The root field handed to the callback.
 * @param kind - Whether the field came from `Query` or `Mutation`.
 * @returns The setting for this field, or `undefined` when the option is unset.
 */
function branchesFor(
  nullBranches: NullBranchesOption | undefined,
  field: AnyGraphQLField,
  kind: OperationKind,
): NullBranchesSetting | undefined {
  return typeof nullBranches === 'function' ? nullBranches(field, kind) : nullBranches;
}

/** What a generated tool's description is written from. */
interface FieldProse {
  field: AnyGraphQLField;
  kind: OperationKind;
  /** The selection set the tool's operation requests. */
  selection: string;
  /** What the selection left out: fields that require arguments, and interfaces too wide to expand. */
  gaps?: SelectionGaps;
  nullBranches?: NullBranchesSetting;
  exampleDepth?: number;
}

/**
 * Composes a tool description from the field's SDL: docstring, signature, args, and result.
 *
 * @param prose - The field, its kind, the selection its operation requests, and the two rendering settings.
 * @returns The description as lines joined with newlines.
 */
function buildDescription({
  field,
  kind,
  selection,
  gaps = { needArguments: [], unexpanded: [] },
  nullBranches = TOOL_DEFAULTS.nullBranches,
  exampleDepth = TOOL_DEFAULTS.exampleDepth,
}: FieldProse): string {
  const lines: string[] = [];
  lines.push(field.description?.trim() || `The \`${field.name}\` ${kind}.`);
  // Directly under the summary, where it can't be missed: a tool that reads as
  // ordinary is one an agent will pick as readily as its replacement.
  if (field.deprecationReason) {
    lines.push('');
    lines.push(`DEPRECATED — ${field.deprecationReason.trim()}`);
  }
  lines.push('');
  lines.push(`GraphQL ${kind}: \`${field.name}\` → \`${field.type.toString()}\``);
  lines.push(...describeArguments(field.args, nullBranches, exampleDepth));
  // The selection is built automatically and truncated at `selectionDepth`, so the return type alone does not
  // tell an agent which fields arrive. Show the real selection.
  if (selection) {
    lines.push('');
    lines.push('Returns this fixed selection (chosen automatically — not requestable):');
    lines.push(selection);
  }
  // Without these lines a left-out field is absent with no trace (issues #11 and #12).
  const hasFieldsNeedingArguments = gaps.needArguments.length > 0;
  if (hasFieldsNeedingArguments) {
    lines.push('');
    lines.push(`Not selected, because they require arguments: ${gaps.needArguments.join(', ')}`);
  }
  const hasUnexpandedTypes = gaps.unexpanded.length > 0;
  if (hasUnexpandedTypes) {
    lines.push('');
    lines.push(
      `Only the interface's own fields are selected, because it has more than ${TOOL_DEFAULTS.maxImplementations} implementations: ${gaps.unexpanded.join(', ')}`,
    );
  }
  return lines.join('\n');
}

/**
 * The "Arguments" block of a tool description: a header, then one line per
 * argument with its `shape:` example beneath it. Exported for sibling modules
 * on the same terms as {@link describeArgument}.
 *
 * @param args - The arguments to list, in declaration order.
 * @param nullBranches - The null-branch setting the input schema was built at.
 * @param exampleDepth - Object levels a `shape:` example descends; `0` omits them.
 * @returns The block's lines, led by a blank separator; empty when there are no arguments.
 */
export function describeArguments(
  args: ReadonlyArray<GraphQLArgument>,
  nullBranches: NullBranchesSetting,
  exampleDepth: number,
): string[] {
  if (args.length === 0) {
    return [];
  }
  const examples = args.map((arg) => buildArgExample(arg, exampleDepth));
  // The caveat rides on the header, once per tool rather than once per
  // argument, and only where there is an example for it to qualify.
  const header = examples.some(Boolean)
    ? 'Arguments (`shape:` shows a minimal JSON example — required fields only):'
    : 'Arguments:';
  // An example takes its own line, never appended to the argument line: the
  // default there is a GraphQL literal, and two syntaxes together read as one.
  const listed = args.flatMap((arg, index) => {
    const line = `- ${describeArgument(arg, nullBranches)}`;
    const example = examples[index];
    return example ? [line, `  shape: ${example}`] : [line];
  });
  return ['', header, ...listed];
}

/**
 * One argument's description line: name, type, its default, and any deprecation.
 *
 * The default is shown because an agent told only the type cannot tell whether omitting the argument returns
 * everything or a server-chosen page. Exported for sibling modules so there is one renderer, and deliberately not
 * re-exported from `index.ts` because it is not public API.
 *
 * @param arg - The argument to describe.
 * @param [nullBranches] - The setting the input schema was built at; decides whether the line warns about `null`.
 * @returns The line, without a leading bullet.
 */
export function describeArgument(
  arg: GraphQLArgument,
  nullBranches: NullBranchesSetting = TOOL_DEFAULTS.nullBranches,
): string {
  const parts = [`\`${arg.name}\`: \`${arg.type.toString()}\``];
  const fallback = defaultOf(arg);
  // GraphQL treats a passed null as null, not as a request for the default, so the line says to omit the argument.
  // The null warning appears only where null can still be sent, which `nullBranches: 'never'` rules out.
  if (fallback) {
    const nullable = !isNonNullType(arg.type) && branchesAt(nullBranches, arg.type) !== NullBranches.Never;
    parts.push(
      nullable
        ? `(omit for the default \`${fallback}\`; an explicit \`null\` is sent as null)`
        : `(omit for the default \`${fallback}\`)`,
    );
  }
  if (arg.deprecationReason) {
    parts.push(`(deprecated: ${arg.deprecationReason.trim()})`);
  }
  const description = arg.description?.trim();
  const suffix = description ? ` — ${description}` : '';
  return `${parts.join(' ')}${suffix}`;
}

/**
 * An argument's default rendered as GraphQL source, or `undefined` if it has
 * none. The AST node is preferred over the coerced `defaultValue` because an
 * enum's internal value need not be its SDL name — printing the AST always gives
 * the literal a caller would actually write.
 *
 * @param arg - The argument whose default is read.
 * @returns The default as a GraphQL literal, as JSON only when the value cannot be written as one, or `undefined`
 *   when there is none.
 */
export function defaultOf(arg: GraphQLArgument): string | undefined {
  const declared = declaredDefault(arg);
  if (!declared) {
    return undefined;
  }
  if ('literal' in declared) {
    return print(declared.literal);
  }
  // A schema built in code carries no literal: write the coerced value back out as one.
  return literalOf(declared.value, arg) ?? JSON.stringify(declared.value);
}

/**
 * Writes a coerced value back out as GraphQL source for an argument's type.
 *
 * @param value - The coerced value.
 * @param arg - The argument whose type the value belongs to.
 * @returns The literal, or `undefined` when a custom scalar cannot serialize the value.
 */
function literalOf(value: unknown, arg: GraphQLArgument): string | undefined {
  try {
    const node = astFromValue(value, arg.type);
    return node ? print(node) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A name prefix that adds a row without touching an existing one, so the
 * operation is a write but not a destructive one.
 */
const ADDITIVE_PREFIX = /^(?:create|add|insert)(?=$|_|[A-Z0-9])/;

/**
 * A name prefix that removes something. Destructive, and idempotent: the second
 * call finds nothing left to delete, so it changes nothing further.
 */
const REMOVING_PREFIX = /^(?:delete|remove|destroy)(?=$|_|[A-Z0-9])/;

/**
 * Default MCP annotations: queries are read-only and idempotent, mutations are
 * writes. Under `mutationHints: 'byName'` a mutation's two write hints are read
 * off the conventional prefix instead — see {@link MutationHints}. The match is
 * on the *GraphQL field name*, not the tool name, so `nameCase`, `toolName`, and
 * `extensions.mcp.name` cannot change what a tool claims about itself.
 *
 * Exported for sibling modules on the same terms as {@link describeArgument}.
 *
 * @param kind - Whether the operation is a query or a mutation.
 * @param fieldName - The GraphQL field or operation name the prefix match reads.
 * @param title - The human-friendly title copied into the annotations.
 * @param [mutationHints] - How a mutation's write hints are decided, `'uniform'` by default.
 * @returns The annotations, with `openWorldHint` always `true`.
 */
export function annotationsFor(
  kind: OperationKind,
  fieldName: string,
  title: string,
  mutationHints: MutationHints = MutationHints.Uniform,
): ToolAnnotations {
  const isQuery = kind === OperationKind.Query;
  const isMutation = !isQuery;
  const byName = isMutation && mutationHints === MutationHints.ByName;
  const isAdditive = byName && ADDITIVE_PREFIX.test(fieldName);
  return {
    title,
    readOnlyHint: isQuery,
    destructiveHint: isMutation && !isAdditive,
    idempotentHint: isQuery || (byName && REMOVING_PREFIX.test(fieldName)),
    // Tools reach a GraphQL backend, whose data lives outside this server.
    openWorldHint: true,
  };
}

/** A lower-case letter or digit followed by a capital: where a camelCase name splits. */
const CAMEL_HUMP = /([a-z0-9])([A-Z])/g;

/**
 * `createTodo` → `create_todo`; `getHTTPResponse` → `get_http_response`; `me` → `me`.
 *
 * The second pattern splits an acronym run from the word that follows it, so a
 * run of capitals stays one word rather than becoming one underscore per letter.
 * GraphQL names are already `[_A-Za-z][_0-9A-Za-z]*`, so the result is always a
 * valid tool name; a field already spelled `snake_case` comes through unchanged.
 *
 * @param fieldName - A GraphQL field name in any casing.
 * @returns The name in lower-case `snake_case`.
 */
function toSnakeCase(fieldName: string): string {
  return fieldName
    .replace(CAMEL_HUMP, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .toLowerCase();
}

/**
 * Applies the `nameCase` option to a field name — the naming a tool gets when
 * nothing overrides it.
 *
 * Part of the public surface so a `toolName` callback can delegate to the
 * default explicitly (`applyNameCase(base)`) rather than reimplement it. The
 * `undefined` return on `toolName` covers the common case; this covers the one
 * where the caller wants to transform the name *and* case it the way the
 * package does.
 *
 * @param fieldName - The GraphQL field name to case.
 * @param [nameCase] - The casing convention, `'snake'` by default.
 * @returns The name unchanged under `'preserve'`, otherwise in `snake_case`.
 */
export function applyNameCase(fieldName: string, nameCase: NameCase = NameCase.Snake): string {
  return nameCase === NameCase.Preserve ? fieldName : toSnakeCase(fieldName);
}

/**
 * `createTodo` → `Create Todo`; `me` → `Me`. Exported for sibling modules.
 *
 * @param fieldName - A name in camelCase, `snake_case` or hyphenated form.
 * @returns The name as words separated by spaces, each starting with a capital.
 */
export function humanize(fieldName: string): string {
  const spaced = fieldName.replace(CAMEL_HUMP, '$1 $2').replace(/[_-]+/g, ' ').trim();
  return spaced.replace(/\b\w/g, (char) => char.toUpperCase());
}
