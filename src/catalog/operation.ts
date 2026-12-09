/**
 * Assembles a complete, named GraphQL operation document for a single root
 * field, passing every argument as a variable (so values are never inlined into
 * the query string — the executor's variable layer handles escaping/coercion).
 *
 * Example output for a `Mutation.createTodo(input: CreateTodoInput!)` field:
 *
 * ```graphql
 * mutation createTodo($input: CreateTodoInput!) {
 *   createTodo(input: $input) { id completed __typename }
 * }
 * ```
 */

import type { GraphQLSchema, OperationDefinitionNode } from 'graphql';
import { TOOL_DEFAULTS } from '../core/defaults.ts';
import { type AnyGraphQLField, OperationKind } from '../core/types.ts';
import { buildSelectionSet } from '../output/selection.ts';

/** A built operation: the document plus the metadata needed to invoke it. */
export interface BuiltOperation {
  /** The operation document string. */
  query: string;
  /** The operation name (equal to the field name). */
  operationName: string;
  /** The field's argument names, in declared order. */
  argNames: string[];
  /**
   * The selection set this operation sends, e.g. `{ id title __typename }` —
   * empty for a leaf (scalar/enum) return type. Exposed so a tool description
   * can tell the agent which fields actually come back.
   */
  selection: string;
}

/** How {@link buildOperation} builds the selection set of the document. */
export interface BuildOperationOptions {
  /**
   * How many object levels deep to select, passed to {@link buildSelectionSet} as `maxDepth`.
   *
   * @defaultValue `TOOL_DEFAULTS.selectionDepth`
   */
  selectionDepth?: number;
  /**
   * The schema the field belongs to, passed to {@link buildSelectionSet}, so an interface return type selects each
   * implementation's fields.
   */
  schema?: GraphQLSchema;
}

/**
 * Builds the operation document for a root `field` of the given `kind`.
 *
 * @param kind - `'query'` or `'mutation'` — becomes the operation keyword.
 * @param field - The root field to wrap.
 * @param [options] - The selection depth and the schema.
 * @returns The {@link BuiltOperation}.
 */
export function buildOperation(
  kind: OperationKind,
  field: AnyGraphQLField,
  { selectionDepth = TOOL_DEFAULTS.selectionDepth, schema }: BuildOperationOptions = {},
): BuiltOperation {
  const variableDefs = field.args.map((arg) => `$${arg.name}: ${arg.type.toString()}`);
  const argPassings = field.args.map((arg) => `${arg.name}: $${arg.name}`);
  const varBlock = variableDefs.length ? `(${variableDefs.join(', ')})` : '';
  const argBlock = argPassings.length ? `(${argPassings.join(', ')})` : '';
  const selection = buildSelectionSet(field.type, { maxDepth: selectionDepth, schema });
  const selectionBlock = selection ? ` ${selection}` : '';
  const query = `${kind} ${field.name}${varBlock} {\n  ${field.name}${argBlock}${selectionBlock}\n}`;
  return {
    query,
    operationName: field.name,
    argNames: field.args.map((arg) => arg.name),
    selection,
  };
}

/**
 * The kind of tool a parsed operation becomes. Callers reject subscriptions
 * before asking, so anything that is not a mutation is a query.
 *
 * @param definition - The operation definition from a parsed document.
 * @returns `'mutation'` or `'query'`.
 */
export function kindOf(definition: OperationDefinitionNode): OperationKind {
  return definition.operation === OperationKind.Mutation ? OperationKind.Mutation : OperationKind.Query;
}
