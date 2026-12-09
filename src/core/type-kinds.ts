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
  isObjectType,
} from 'graphql';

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
