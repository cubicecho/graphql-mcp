/**
 * Where an argument or input field keeps its default, which differs by graphql version and by how the schema was built.
 */

import { type ConstValueNode, type GraphQLArgument, type GraphQLInputField, isNonNullType } from 'graphql';

/** A declared default: the literal as written when the schema has it, otherwise the coerced value. */
export type DeclaredDefault = { literal: ConstValueNode } | { value: unknown };

/**
 * Reads an argument's or input field's default, the one place that knows where each graphql version keeps it.
 *
 * - A schema built from SDL keeps the literal on `astNode.defaultValue`.
 * - graphql 17 keeps a default in `default`, as a literal or a value, and leaves `defaultValue` unset. A schema
 *   built from introspection has no `astNode`, so this is the only place its default is.
 * - graphql 16 keeps the coerced value in `defaultValue`.
 *
 * @param source - The argument or input field.
 * @returns The default, or `undefined` when none is declared.
 */
export function declaredDefault(source: GraphQLArgument | GraphQLInputField): DeclaredDefault | undefined {
  const node = source.astNode?.defaultValue;
  if (node) {
    return { literal: node };
  }
  // Cast: graphql 16's types have no `default`; graphql 17 sets it.
  const graphql17 = (source as { default?: { literal?: ConstValueNode; value?: unknown } }).default;
  if (graphql17?.literal) {
    return { literal: graphql17.literal };
  }
  if (graphql17) {
    return { value: graphql17.value };
  }
  return source.defaultValue === undefined ? undefined : { value: source.defaultValue };
}

/**
 * Tells whether an argument must be given: non-null and without a default.
 *
 * @param arg - The argument.
 * @returns `true` when a document that leaves it out is invalid.
 */
export function isRequiredArgument(arg: GraphQLArgument): boolean {
  return isNonNullType(arg.type) && declaredDefault(arg) === undefined;
}
