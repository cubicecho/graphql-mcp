/**
 * Auto-generates a GraphQL selection set for a field's return type, because a tool call cannot ask which fields the
 * caller wants. It selects every scalar and enum leaf at each level and descends into object, interface and union types
 * up to `maxDepth`, always adding `__typename` so the selection is never empty.
 *
 * It skips fields that require arguments and types already on the current path, and an interface contributes only
 * its own fields (issue #11). `returnedFields` holds these rules once, for this module and for `output-schema.ts`;
 * `skippedForArguments` lists what the first rule left out, so a tool description can name it.
 */

import {
  type GraphQLField,
  type GraphQLInterfaceType,
  type GraphQLNamedType,
  type GraphQLObjectType,
  type GraphQLOutputType,
  getNamedType,
  isEnumType,
  isInterfaceType,
  isNonNullType,
  isObjectType,
  isScalarType,
  isUnionType,
} from 'graphql';
import { TOOL_DEFAULTS } from '../core/defaults.ts';
import { defaultJsonOf } from '../input/zod-schema.ts';

/**
 * Builds a selection set string (e.g. `{ id name author { id __typename } }`)
 * for a field's return `type`. Returns `''` when the type is a scalar/enum leaf
 * (such a field takes no selection set).
 *
 * @param type - The field's return type (wrappers are unwrapped automatically).
 * @param maxDepth - How many object levels deep to select. `1` = leaf fields of
 *   the return type only; `2` (default) also expands one level of nested objects.
 * @returns The selection set string, or `''` for a leaf return type.
 */
export function buildSelectionSet(type: GraphQLOutputType, maxDepth = TOOL_DEFAULTS.selectionDepth): string {
  return selectionFor(getNamedType(type), maxDepth, new Set());
}

/**
 * Returns a `{ ... }` block for a composite type, or `''` for a leaf.
 *
 * @param named - The type to select from, with list and non-null wrappers removed.
 * @param depth - Object levels left to select.
 * @param path - Type names already on the way down to `named`.
 * @returns The braced selection, or `''` for a scalar or enum.
 */
function selectionFor(named: GraphQLNamedType, depth: number, path: ReadonlySet<string>): string {
  if (isScalarType(named) || isEnumType(named)) {
    return '';
  }
  if (isUnionType(named)) {
    const parts = ['__typename'];
    for (const member of named.getTypes()) {
      parts.push(`... on ${member.name} { ${compositeFields(member, depth, path)} }`);
    }
    return `{ ${parts.join(' ')} }`;
  }
  if (isObjectType(named) || isInterfaceType(named)) {
    return `{ ${compositeFields(named, depth, path)} }`;
  }
  return '';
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
    if (requiredArguments(field).length > 0) {
      continue;
    }
    const named = getNamedType(field.type);
    const shared = { name, type: field.type, description: field.description, named };
    if (isScalarType(named) || isEnumType(named)) {
      returned.push({ ...shared, isLeaf: true, depth, path });
      continue;
    }
    // A composite field: only descend if we have depth left and aren't cycling.
    if (depth <= 1 || path.has(named.name)) {
      continue;
    }
    returned.push({ ...shared, isLeaf: false, depth: depth - 1, path: nextPath });
  }
  return returned;
}

/**
 * Joins the selectable fields of an object/interface type, always ending with `__typename`.
 *
 * @param type - The object or interface type whose fields are selected.
 * @param depth - Object levels left, counting `type` itself.
 * @param path - Type names already on the way down to `type`.
 * @returns The field selections separated by spaces, without the surrounding braces.
 */
function compositeFields(
  type: GraphQLObjectType | GraphQLInterfaceType,
  depth: number,
  path: ReadonlySet<string>,
): string {
  const selected: string[] = [];
  for (const field of returnedFields(type, depth, path)) {
    const sub = selectionFor(field.named, field.depth, field.path);
    if (field.isLeaf) {
      selected.push(field.name);
    } else if (sub) {
      selected.push(`${field.name} ${sub}`);
    }
  }
  selected.push('__typename');
  return selected.join(' ');
}

/**
 * The arguments of `field` that have no value unless the caller gives one: non-null and without a default.
 *
 * @param field - A field of an object or interface type.
 * @returns Those arguments, in declared order; empty when the field can be selected as it stands.
 */
// biome-ignore lint/suspicious/noExplicitAny: a field's source/context types are irrelevant to its arguments
function requiredArguments(field: GraphQLField<any, any>) {
  // `defaultJsonOf`, not `arg.defaultValue`: graphql 17 leaves that unset for an SDL default.
  return field.args.filter((arg) => isNonNullType(arg.type) && defaultJsonOf(arg) === undefined);
}

/**
 * Lists the fields the selection for `type` leaves out because they require arguments, as `Type.field(arg: Type!)`.
 * It walks the same types {@link buildSelectionSet} does, so a field is listed only where the selection reached its
 * parent type, and each one once however often that type recurs.
 *
 * @param type - The field's return type (wrappers are unwrapped automatically).
 * @param maxDepth - The depth the selection was built at.
 * @returns The skipped fields in walk order; empty when nothing was skipped for want of arguments.
 */
export function skippedForArguments(type: GraphQLOutputType, maxDepth = TOOL_DEFAULTS.selectionDepth): string[] {
  const skipped = new Set<string>();
  const visit = (named: GraphQLNamedType, depth: number, path: ReadonlySet<string>): void => {
    for (const composite of selectedTypes(named)) {
      for (const field of Object.values(composite.getFields())) {
        const required = requiredArguments(field);
        if (required.length > 0) {
          const args = required.map((arg) => `${arg.name}: ${arg.type.toString()}`).join(', ');
          skipped.add(`${composite.name}.${field.name}(${args})`);
        }
      }
      for (const field of returnedFields(composite, depth, path)) {
        if (field.isLeaf === false) {
          visit(field.named, field.depth, field.path);
        }
      }
    }
  };
  visit(getNamedType(type), maxDepth, new Set());
  return [...skipped];
}

/**
 * The object and interface types a selection on `named` takes fields from: a union's members, the type itself, or
 * none for a leaf.
 *
 * @param named - A type with list and non-null wrappers removed.
 * @returns The types whose fields the selection walks.
 */
function selectedTypes(named: GraphQLNamedType): ReadonlyArray<GraphQLObjectType | GraphQLInterfaceType> {
  if (isUnionType(named)) {
    return named.getTypes();
  }
  if (isObjectType(named) || isInterfaceType(named)) {
    return [named];
  }
  return [];
}
