/**
 * A schema's operation root types and the kind of operation each starts.
 */

import type { GraphQLObjectType, GraphQLSchema } from 'graphql';
import { type AnyGraphQLField, OperationKind } from './types.ts';

/**
 * Lists the root types an operation tool can start from.
 *
 * @param schema - The schema.
 * @returns `Query` and `Mutation` with their kinds, leaving out a root the schema lacks.
 */
export function operationRoots(schema: GraphQLSchema): Array<[GraphQLObjectType, OperationKind]> {
  const roots: Array<[GraphQLObjectType | null | undefined, OperationKind]> = [
    [schema.getQueryType(), OperationKind.query],
    [schema.getMutationType(), OperationKind.mutation],
  ];
  return roots.filter((entry): entry is [GraphQLObjectType, OperationKind] => Boolean(entry[0]));
}

/**
 * Maps each operation root type's name to its kind.
 *
 * @param schema - The schema.
 * @returns `Query` and `Mutation` (by their names in this schema), when the schema has them.
 */
export function rootKindsOf(schema: GraphQLSchema): Map<string, OperationKind> {
  return new Map(operationRoots(schema).map(([root, kind]) => [root.name, kind]));
}

/**
 * Finds a root field by its operation kind and name.
 *
 * @param schema - The schema.
 * @param kind - Which root type to look in.
 * @param name - The field's name.
 * @returns The field, or `undefined` when the root type or the field is missing.
 */
export function rootFieldOf(schema: GraphQLSchema, kind: OperationKind, name: string): AnyGraphQLField | undefined {
  const root = kind === OperationKind.mutation ? schema.getMutationType() : schema.getQueryType();
  return root?.getFields()[name];
}
