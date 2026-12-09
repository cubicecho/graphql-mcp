/**
 * Derives a Zod schema for a field's GraphQL return type, a machine-readable companion to {@link buildSelectionSet}. It
 * walks the same `returnedFields` as `selection.ts` and always adds `__typename`, so the schema never describes a field
 * the query does not fetch.
 *
 * A list becomes `z.array(...)`, and a nullable field becomes `.nullable()` because GraphQL returns a selected nullable
 * field as `null` instead of leaving it out. It describes a complete result; the server registers it with the SDK only
 * under the `structuredContent` option, deep-nullable and inside the result envelope (`result-schema.ts`).
 */

import {
  type GraphQLNamedType,
  type GraphQLOutputType,
  type GraphQLSchema,
  getNamedType,
  isEnumType,
  isInterfaceType,
  isListType,
  isNonNullType,
  isObjectType,
  isScalarType,
  isUnionType,
} from 'graphql';
import { z } from 'zod';
import { TYPENAME_FIELD } from '../core/consts.ts';
import { TOOL_DEFAULTS } from '../core/defaults.ts';
import type { AnyZodType, ZodShape } from '../core/zod-compat.ts';
import {
  describe,
  enumSchema,
  type ScalarMapping,
  type ScalarResolver,
  scalarSchema,
  toResolver,
} from '../input/zod-schema.ts';
import { implementationFields, implementationsOf, type ReturnedField, returnedFields } from './selection.ts';

/** How deep {@link buildOutputSchema} describes a return type, and what it needs to type scalars and interfaces. */
export interface BuildOutputSchemaOptions {
  /**
   * How many object levels deep to describe. `1` is the leaf fields of the return type only; `2` also expands one
   * level of nested objects. Pass the same value used for the selection set.
   *
   * @defaultValue `TOOL_DEFAULTS.selectionDepth`
   */
  maxDepth?: number;
  /** The scalar mapping, so custom scalars are typed on the output side the same way they are on the input side. */
  scalars?: ScalarMapping;
  /**
   * The schema the type belongs to. Pass the one the selection set was built with, so an interface is described per
   * implementation exactly when it was selected that way.
   */
  schema?: GraphQLSchema;
}

/**
 * Builds the Zod schema for a field's return type, mirroring the selection set `buildSelectionSet` generates for
 * that same type and depth.
 *
 * @param type - The field's return type (wrappers are handled, not stripped).
 * @param [options] - The depth, the scalar mapping and the schema.
 * @returns A Zod schema for the return type; `z.string()`, `z.array(...)` etc.
 */
export function buildOutputSchema(
  type: GraphQLOutputType,
  { maxDepth = TOOL_DEFAULTS.selectionDepth, scalars, schema }: BuildOutputSchemaOptions = {},
): AnyZodType {
  const inner = schemaFor(getNamedType(type), maxDepth, new Set(), { scalar: toResolver(scalars), schema });
  return wrapField(type, inner ?? z.unknown());
}

/** What every level of the walk shares: the scalar mapping, and the schema when interfaces are expanded. */
interface Walk {
  scalar: ScalarResolver;
  schema: GraphQLSchema | undefined;
}

/**
 * Returns the schema for a composite/leaf named type, or `undefined` for a non-selectable one.
 *
 * @param named - The type to describe, with list and non-null wrappers removed.
 * @param depth - Object levels left to describe.
 * @param path - Type names already on the way down to `named`.
 * @param walk - The scalar mapping and the schema.
 * @returns The schema, or `undefined` for a union with no members or a type that is not an output type.
 */
function schemaFor(
  named: GraphQLNamedType,
  depth: number,
  path: ReadonlySet<string>,
  walk: Walk,
): AnyZodType | undefined {
  if (isScalarType(named)) {
    return scalarSchema(named, walk.scalar);
  }
  if (isEnumType(named)) {
    return enumSchema(named);
  }
  if (isUnionType(named)) {
    // The selection set emits an inline fragment per member, so a result matches
    // exactly one member — told apart by the `__typename` literal each carries.
    return oneOf(
      named.getTypes().map((member) => objectOf(returnedFields(member, depth, path), z.literal(member.name), walk)),
    );
  }
  if (isInterfaceType(named)) {
    const own = returnedFields(named, depth, path);
    const implementations = implementationsOf(named, walk.schema);
    if (implementations.length === 0) {
      return objectOf(own, z.string(), walk);
    }
    // Expanded like a union: each implementation is the interface's fields plus its own fragment's.
    return oneOf(
      implementations.map((implementation) =>
        objectOf(
          [...own, ...implementationFields(implementation, named, depth, path)],
          z.literal(implementation.name),
          walk,
        ),
      ),
    );
  }
  if (isObjectType(named)) {
    return objectOf(returnedFields(named, depth, path), z.literal(named.name), walk);
  }
  return undefined;
}

/**
 * One object schema, or a union of several, or `undefined` for none.
 *
 * @param members - The candidate object schemas.
 * @returns The single member, a union of them, or `undefined` when there are none.
 */
export function oneOf(members: AnyZodType[]): AnyZodType | undefined {
  const [first, second, ...rest] = members;
  if (!first) {
    return undefined;
  }
  if (!second) {
    return first;
  }
  return z.union([first, second, ...rest]);
}

/**
 * Builds the object schema for a set of returned fields, ending with `__typename`.
 *
 * @param fields - The fields that come back, from the shared walk in `selection.ts`.
 * @param typename - The schema for `__typename`: a literal for a known object type, else a string.
 * @param walk - The scalar mapping and the schema.
 * @returns An object schema of the fields plus `__typename`.
 */
function objectOf(fields: readonly ReturnedField[], typename: AnyZodType, walk: Walk): AnyZodType {
  const shape: ZodShape = {};
  for (const field of fields) {
    const inner = schemaFor(field.named, field.depth, field.path, walk);
    if (inner) {
      shape[field.name] = describe(wrapField(field.type, inner), field.description);
    }
  }
  shape[TYPENAME_FIELD] = typename;
  return z.object(shape);
}

/**
 * Applies a field type's nullability around `inner`: required for `NonNull`, else `.nullable()`.
 *
 * @param type - The field's type, wrappers included.
 * @param inner - The schema for the named type at the centre of `type`.
 * @returns `inner` with the list and nullability wrappers of `type` applied.
 */
export function wrapField(type: GraphQLOutputType, inner: AnyZodType): AnyZodType {
  if (isNonNullType(type)) {
    return wrapBase(type.ofType, inner);
  }
  return wrapBase(type, inner).nullable();
}

/**
 * Applies a (nullability-stripped) type's list wrappers around the named-type schema.
 *
 * @param type - A list or named type, with no non-null wrapper on the outside.
 * @param inner - The schema for the named type at the centre of `type`.
 * @returns An array schema for a list type, otherwise `inner` unchanged.
 */
function wrapBase(type: GraphQLOutputType, inner: AnyZodType): AnyZodType {
  if (isListType(type)) {
    return z.array(wrapField(type.ofType, inner));
  }
  return inner;
}
