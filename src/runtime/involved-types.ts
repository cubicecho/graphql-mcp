/**
 * Which schema types a set of validation errors is about, so a rejected document can come back with their SDL.
 *
 * The agent's next step after `Cannot query field "nme" on type "Country"` is almost always to introspect
 * `Country`; naming the types here lets the meta tools attach that SDL to the error and save the round trip.
 */

import {
  type ASTNode,
  type DocumentNode,
  type GraphQLError,
  type GraphQLNamedType,
  type GraphQLSchema,
  getNamedType,
  isSpecifiedScalarType,
  Kind,
  TypeInfo,
  visit,
  visitWithTypeInfo,
} from 'graphql';
import { isHiddenType } from '../core/type-kinds.ts';

/** A quoted name in an error message, such as `"Country"`, or the type half of `"Country.name"`. */
const QUOTED_NAME_RE = /"(\w+)(?:\.\w+)?"/g;

/**
 * Lists the types the errors are about, in the order the errors name them.
 *
 * Each error's AST nodes are located in the document with a {@link TypeInfo} walk, which gives the type a field
 * was selected on, an argument's input type or a variable's type. Quoted type names in the message are added after
 * those, for errors whose nodes say little. Introspection types and the built-in scalars are left out.
 *
 * @param schema - The schema the document was validated against.
 * @param document - The rejected document.
 * @param errors - The validation errors.
 * @returns Each named type once, first mention first.
 */
export function involvedTypes(
  schema: GraphQLSchema,
  document: DocumentNode,
  errors: ReadonlyArray<GraphQLError>,
): GraphQLNamedType[] {
  const byNode = typesAtErrorNodes(schema, document, errors);
  const found = new Map<string, GraphQLNamedType>();
  const add = (type: GraphQLNamedType | undefined | null) => {
    if (!type) {
      return;
    }
    const isNewApiType = !found.has(type.name) && isApiType(type);
    if (isNewApiType) {
      found.set(type.name, type);
    }
  };
  for (const error of errors) {
    for (const node of error.nodes ?? []) {
      for (const type of byNode.get(node) ?? []) {
        add(type);
      }
    }
    for (const match of error.message.matchAll(QUOTED_NAME_RE)) {
      add(schema.getType(match[1]));
    }
  }
  return [...found.values()];
}

/**
 * Walks the document once and records, for every node an error points at, the types in scope there.
 *
 * @param schema - The schema the walk resolves types against.
 * @param document - The document the error nodes belong to.
 * @param errors - The errors whose nodes are looked up.
 * @returns The types at each error node, most specific context first.
 */
function typesAtErrorNodes(
  schema: GraphQLSchema,
  document: DocumentNode,
  errors: ReadonlyArray<GraphQLError>,
): Map<ASTNode, GraphQLNamedType[]> {
  const wanted = new Set(errors.flatMap((error) => error.nodes ?? []));
  const byNode = new Map<ASTNode, GraphQLNamedType[]>();
  const typeInfo = new TypeInfo(schema);
  visit(
    document,
    visitWithTypeInfo(typeInfo, {
      enter(node) {
        if (wanted.has(node)) {
          byNode.set(node, typesInScope(node, typeInfo));
        }
      },
    }),
  );
  return byNode;
}

/**
 * The types an error at `node` is most likely about.
 *
 * @param node - The node the error points at.
 * @param typeInfo - The walk's type context, positioned at `node`.
 * @returns The owning type first (the type a field is selected on, or an input field's input object), then the
 *   node's own type.
 */
function typesInScope(node: ASTNode, typeInfo: TypeInfo): GraphQLNamedType[] {
  const named = (type: Parameters<typeof getNamedType>[0] | null | undefined) =>
    type ? getNamedType(type) : undefined;
  let candidates: (GraphQLNamedType | undefined)[];
  switch (node.kind) {
    case Kind.FIELD:
      candidates = [named(typeInfo.getParentType()), named(typeInfo.getType())];
      break;
    case Kind.ARGUMENT:
      candidates = [named(typeInfo.getParentType()), named(typeInfo.getInputType())];
      break;
    case Kind.OBJECT_FIELD:
      candidates = [named(typeInfo.getParentInputType()), named(typeInfo.getInputType())];
      break;
    case Kind.OPERATION_DEFINITION:
    case Kind.FRAGMENT_DEFINITION:
    case Kind.INLINE_FRAGMENT:
      candidates = [named(typeInfo.getType())];
      break;
    default:
      // Variables, variable definitions and literal values: the input type expected there.
      candidates = [named(typeInfo.getInputType())];
  }
  return candidates.filter((type) => type !== undefined);
}

/**
 * Whether a type belongs to the API rather than to GraphQL itself.
 *
 * @param type - A named type from the schema.
 * @returns `false` for introspection types and the built-in scalars.
 */
function isApiType(type: GraphQLNamedType): boolean {
  const isGraphqlOwn = isHiddenType(type) || isSpecifiedScalarType(type);
  return !isGraphqlOwn;
}
