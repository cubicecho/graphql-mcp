/**
 * Groups of GraphQL type kinds the package asks about together.
 */

import {
  type GraphQLInputObjectType,
  type GraphQLInterfaceType,
  type GraphQLNamedType,
  type GraphQLObjectType,
  isInputObjectType,
  isInterfaceType,
  isIntrospectionType,
  isObjectType,
} from 'graphql';
import type { AnyGraphQLField } from './types.ts';

/**
 * Tells whether a type has output fields a selection can name.
 *
 * @param type - Any type, or nothing.
 * @returns `true` for an object or an interface type.
 */
export function hasOutputFields(
  type: GraphQLNamedType | null | undefined,
): type is GraphQLObjectType | GraphQLInterfaceType {
  return isObjectType(type) || isInterfaceType(type);
}

/**
 * Tells whether a type has fields of any kind.
 *
 * @param type - Any type, or nothing.
 * @returns `true` for an object, interface or input object type.
 */
export function hasFields(
  type: GraphQLNamedType | null | undefined,
): type is GraphQLObjectType | GraphQLInterfaceType | GraphQLInputObjectType {
  return hasOutputFields(type) || isInputObjectType(type);
}

/**
 * Finds an output field of a type by name.
 *
 * @param type - Any type, or nothing.
 * @param name - The field's name.
 * @returns The field, or `undefined` when the type has no output fields or none by that name.
 */
export function outputFieldOf(type: GraphQLNamedType | null | undefined, name: string): AnyGraphQLField | undefined {
  return hasOutputFields(type) ? type.getFields()[name] : undefined;
}

/**
 * Tells whether a type is GraphQL's own machinery rather than part of the API.
 *
 * @param type - A type from the schema's type map.
 * @returns `true` for introspection types and anything named `__…`.
 */
export function isHiddenType(type: GraphQLNamedType): boolean {
  return isIntrospectionType(type) || type.name.startsWith('__');
}
