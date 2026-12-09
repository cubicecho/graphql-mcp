/**
 * Auto-generates a GraphQL selection set for a field's return type, because a tool call cannot ask which fields the
 * caller wants. It selects every scalar and enum leaf at each level and descends into object, interface and union types
 * up to `maxDepth`, always adding `__typename` so the selection is never empty.
 *
 * It skips fields that require arguments and types already on the current path. Given the schema, an interface adds
 * an inline fragment per implementation for the fields that implementation adds, up to a cap. `returnedFields`,
 * `implementationsOf` and `implementationFields` hold these rules once, for this module and for `output-schema.ts`;
 * `selectionGaps` lists what they left out, so a tool description can name it.
 */

import {
  type GraphQLInterfaceType,
  type GraphQLNamedType,
  type GraphQLObjectType,
  type GraphQLOutputType,
  type GraphQLSchema,
  getNamedType,
  isEnumType,
  isInterfaceType,
  isObjectType,
  isScalarType,
  isUnionType,
} from 'graphql';
import { TYPENAME_FIELD } from '../core/consts.ts';
import { isRequiredArgument } from '../core/declared-default.ts';
import { TOOL_DEFAULTS } from '../core/defaults.ts';
import type { AnyGraphQLField } from '../core/types.ts';

/** How deep {@link buildSelectionSet} selects, and the schema it needs to expand interfaces. */
export interface BuildSelectionSetOptions {
  /**
   * How many object levels deep to select. `1` is the leaf fields of the return type only; `2` also expands one
   * level of nested objects. Give the selection set and the output schema the same value, so the schema describes
   * what is selected.
   *
   * @defaultValue `TOOL_DEFAULTS.selectionDepth`
   */
  maxDepth?: number;
  /**
   * The schema the type belongs to. With it, an interface also selects each implementation's own fields, up to
   * `TOOL_DEFAULTS.maxImplementations`; without it, only the interface's fields. Give the selection set and the
   * output schema the same one.
   */
  schema?: GraphQLSchema;
}

/**
 * Builds a selection set string (e.g. `{ id name author { id __typename } }`)
 * for a field's return type. Returns `''` when the type is a scalar/enum leaf
 * (such a field takes no selection set).
 *
 * @param type - The field's return type (wrappers are unwrapped automatically).
 * @param [options] - The depth and the schema.
 * @returns The selection set string, or `''` for a leaf return type.
 */
export function buildSelectionSet(
  type: GraphQLOutputType,
  { maxDepth = TOOL_DEFAULTS.selectionDepth, schema }: BuildSelectionSetOptions = {},
): string {
  return selectionFor(getNamedType(type), maxDepth, new Set(), schema);
}

/**
 * Returns a `{ ... }` block for a composite type, or `''` for a leaf.
 *
 * @param named - The type to select from, with list and non-null wrappers removed.
 * @param depth - Object levels left to select.
 * @param path - Type names already on the way down to `named`.
 * @param schema - The schema, when interfaces are to be expanded.
 * @returns The braced selection, or `''` for a scalar or enum.
 */
function selectionFor(
  named: GraphQLNamedType,
  depth: number,
  path: ReadonlySet<string>,
  schema: GraphQLSchema | undefined,
): string {
  const isLeaf = isScalarType(named) || isEnumType(named);
  if (isLeaf) {
    return '';
  }
  if (isUnionType(named)) {
    const parts = [TYPENAME_FIELD];
    for (const member of named.getTypes()) {
      parts.push(`... on ${member.name} { ${joinFields(returnedFields(member, depth, path), schema)} }`);
    }
    return `{ ${parts.join(' ')} }`;
  }
  if (isInterfaceType(named)) {
    const parts = [joinFields(returnedFields(named, depth, path), schema)];
    for (const implementation of implementationsOf(named, schema)) {
      const own = implementationFields(implementation, named, depth, path);
      const hasOwnFields = own.length > 0;
      if (hasOwnFields) {
        parts.push(`... on ${implementation.name} { ${joinFields(own, schema, false)} }`);
      }
    }
    return `{ ${parts.join(' ')} }`;
  }
  if (isObjectType(named)) {
    return `{ ${joinFields(returnedFields(named, depth, path), schema)} }`;
  }
  return '';
}

/**
 * The implementations an interface is expanded into: every object type the schema says implements it, or none when
 * there is no schema or more than `TOOL_DEFAULTS.maxImplementations`. The output schema reads the same answer.
 *
 * @param type - The interface.
 * @param schema - The schema it belongs to, if known.
 * @returns The implementations to add an inline fragment for, in schema order.
 */
export function implementationsOf(
  type: GraphQLInterfaceType,
  schema: GraphQLSchema | undefined,
): ReadonlyArray<GraphQLObjectType> {
  const implementations = schema?.getPossibleTypes(type) ?? [];
  const hasTooManyToExpand = implementations.length > TOOL_DEFAULTS.maxImplementations;
  return hasTooManyToExpand ? [] : implementations;
}

/**
 * The fields an implementation adds to an interface's selection: its returned fields that the interface does not
 * declare. They sit at the interface's level, so they take its depth, and the interface joins the path.
 *
 * @param implementation - An object type implementing `type`.
 * @param type - The interface being selected.
 * @param depth - Object levels left, counting the interface itself.
 * @param path - Type names already on the way down to the interface.
 * @returns The extra fields, in schema order.
 */
export function implementationFields(
  implementation: GraphQLObjectType,
  type: GraphQLInterfaceType,
  depth: number,
  path: ReadonlySet<string>,
): ReturnedField[] {
  const declared = type.getFields();
  return returnedFields(implementation, depth, new Set(path).add(type.name)).filter(
    (field) => declared[field.name] === undefined,
  );
}

/** One field the returnable-field walk kept, with what a renderer needs to descend into it. */
export interface ReturnedField {
  /** The field's name on its parent type. */
  name: string;
  /** The field's declared return type, wrappers included. */
  type: GraphQLOutputType;
  /** Its description from the schema, if any. */
  description: string | null | undefined;
  /** The return type with list and non-null wrappers removed. */
  named: GraphQLNamedType;
  /** `true` for a scalar or enum, which takes no selection of its own. */
  isLeaf: boolean;
  /** Object levels left for rendering `named`. */
  depth: number;
  /** Type names already on the way down to `named`. */
  path: ReadonlySet<string>;
}

/**
 * Decides which fields of a composite type come back. This is the single rule
 * set behind both the selection set and the output schema describing it.
 *
 * @param type - The object or interface type whose fields are walked.
 * @param depth - Object levels left, counting `type` itself.
 * @param path - Type names already on the way down to `type`.
 * @returns The kept fields in schema order; `__typename` is the renderer's to add.
 */
export function returnedFields(
  type: GraphQLObjectType | GraphQLInterfaceType,
  depth: number,
  path: ReadonlySet<string>,
): ReturnedField[] {
  const returned: ReturnedField[] = [];
  const nextPath = new Set(path).add(type.name);
  for (const [name, field] of Object.entries(type.getFields())) {
    // Can't auto-select a field that requires arguments we don't have.
    const needsArguments = requiredArguments(field).length > 0;
    if (needsArguments) {
      continue;
    }
    const named = getNamedType(field.type);
    const shared = { name, type: field.type, description: field.description, named };
    const isLeaf = isScalarType(named) || isEnumType(named);
    if (isLeaf) {
      returned.push({ ...shared, isLeaf: true, depth, path });
      continue;
    }
    // A composite field: only descend if we have depth left and aren't cycling.
    const shouldStopDescending = depth <= 1 || path.has(named.name);
    if (shouldStopDescending) {
      continue;
    }
    returned.push({ ...shared, isLeaf: false, depth: depth - 1, path: nextPath });
  }
  return returned;
}

/**
 * Joins returned fields into a selection, by default ending with `__typename`.
 *
 * @param fields - The fields to select, from {@link returnedFields} or {@link implementationFields}.
 * @param schema - The schema, when nested interfaces are to be expanded.
 * @param withTypename - Whether to add `__typename`; an implementation's fragment leaves it to the interface.
 * @returns The field selections separated by spaces, without the surrounding braces.
 */
function joinFields(fields: readonly ReturnedField[], schema: GraphQLSchema | undefined, withTypename = true): string {
  const selected: string[] = [];
  for (const field of fields) {
    if (field.isLeaf) {
      selected.push(field.name);
      continue;
    }
    const sub = selectionFor(field.named, field.depth, field.path, schema);
    if (sub) {
      selected.push(`${field.name} ${sub}`);
    }
  }
  if (withTypename) {
    selected.push(TYPENAME_FIELD);
  }
  return selected.join(' ');
}

/**
 * The arguments of `field` that have no value unless the caller gives one: non-null and without a default.
 *
 * @param field - A field of an object or interface type.
 * @returns Those arguments, in declared order; empty when the field can be selected as it stands.
 */
function requiredArguments(field: AnyGraphQLField) {
  return field.args.filter(isRequiredArgument);
}

/** What a generated selection leaves out that a tool description should name. */
export interface SelectionGaps {
  /** Fields skipped because they require arguments, as `Type.field(arg: Type!)`. */
  needArguments: string[];
  /** Interfaces with too many implementations to expand, as `Name (count)`. */
  unexpanded: string[];
}

/**
 * Lists what the selection for `type` leaves out: fields that require arguments, and interfaces with more than
 * `TOOL_DEFAULTS.maxImplementations` implementations. It walks the types {@link buildSelectionSet} does, so a gap is
 * listed only where the selection reached it, and once however often its type recurs.
 *
 * @param type - The field's return type (wrappers are unwrapped automatically).
 * @param [options] - The depth and the schema the selection was built with.
 * @returns The gaps in walk order; both lists are empty when nothing was left out.
 */
export function selectionGaps(
  type: GraphQLOutputType,
  { maxDepth = TOOL_DEFAULTS.selectionDepth, schema }: BuildSelectionSetOptions = {},
): SelectionGaps {
  const needArguments = new Set<string>();
  const unexpanded = new Set<string>();
  const note = (owner: GraphQLObjectType | GraphQLInterfaceType, skip: (name: string) => boolean): void => {
    for (const field of Object.values(owner.getFields())) {
      const required = requiredArguments(field);
      const isLeftOutForArguments = required.length > 0 && !skip(field.name);
      if (isLeftOutForArguments) {
        const args = required.map((arg) => `${arg.name}: ${arg.type.toString()}`).join(', ');
        needArguments.add(`${owner.name}.${field.name}(${args})`);
      }
    }
  };
  const descend = (fields: readonly ReturnedField[]): void => {
    for (const field of fields) {
      if (!field.isLeaf) {
        visit(field.named, field.depth, field.path);
      }
    }
  };
  const visit = (named: GraphQLNamedType, depth: number, path: ReadonlySet<string>): void => {
    for (const owner of declaringTypes(named)) {
      note(owner, () => false);
      descend(returnedFields(owner, depth, path));
    }
    if (!isInterfaceType(named)) {
      return;
    }
    const all = schema?.getPossibleTypes(named) ?? [];
    const hasTooManyToExpand = all.length > TOOL_DEFAULTS.maxImplementations;
    if (hasTooManyToExpand) {
      unexpanded.add(`${named.name} (${all.length})`);
    }
    const declared = named.getFields();
    for (const implementation of implementationsOf(named, schema)) {
      note(implementation, (name) => declared[name] !== undefined);
      descend(implementationFields(implementation, named, depth, path));
    }
  };
  visit(getNamedType(type), maxDepth, new Set());
  return { needArguments: [...needArguments], unexpanded: [...unexpanded] };
}

/**
 * The types whose own fields a selection on `named` lists: a union's members, the type itself, or none for a leaf.
 * An interface's implementations are not among them; they add fields through {@link implementationFields}.
 *
 * @param named - A type with list and non-null wrappers removed.
 * @returns The object or interface types to read fields from.
 */
function declaringTypes(named: GraphQLNamedType): ReadonlyArray<GraphQLObjectType | GraphQLInterfaceType> {
  if (isUnionType(named)) {
    return named.getTypes();
  }
  const declaresFields = isObjectType(named) || isInterfaceType(named);
  if (declaresFields) {
    return [named];
  }
  return [];
}
