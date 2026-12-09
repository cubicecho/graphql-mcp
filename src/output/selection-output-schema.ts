/**
 * Derives a Zod schema for what a hand-written operation returns, from the selection set its author wrote. It is the
 * document-driven counterpart to `output-schema.ts`, which walks a field's return type, and shares its conventions:
 * plain objects, a nullable field as `.nullable()`, a list as `z.array(...)`, and the same scalar mapping.
 *
 * Fields are collected per concrete type, the way GraphQL executes them: a fragment applies when its type condition
 * is that type or an abstract type it belongs to. Types that come back with the same fields share one branch, so a
 * union or interface selection becomes one object per distinct shape, discriminated by `__typename` when the
 * operation selects it. A field under `@include` or `@skip` may be left out, so it is optional.
 */

import {
  type DirectiveNode,
  type DocumentNode,
  type FieldNode,
  type FragmentDefinitionNode,
  type GraphQLCompositeType,
  type GraphQLInterfaceType,
  type GraphQLNamedOutputType,
  type GraphQLObjectType,
  type GraphQLSchema,
  getNamedType,
  isAbstractType,
  isEnumType,
  isInterfaceType,
  isObjectType,
  isScalarType,
  Kind,
  type OperationDefinitionNode,
  type SelectionSetNode,
} from 'graphql';
import { z } from 'zod';
import { TYPENAME_FIELD } from '../core/consts.ts';
import type { AnyZodType, ZodShape } from '../core/zod-compat.ts';
import {
  describe,
  enumSchema,
  type ScalarMapping,
  type ScalarResolver,
  scalarSchema,
  toResolver,
} from '../input/zod-schema.ts';
import { oneOf, wrapField } from './output-schema.ts';

/**
 * Builds the Zod schema for the `data` an operation returns. An operation with one root field is described by that
 * field's value, as a generated tool's `outputSchema` is; one with several root fields is an object keyed by their
 * response names. The operation is assumed to be valid against `schema`, and a field the schema lacks is typed
 * `z.unknown()` instead of throwing.
 *
 * @param schema - The schema the operation was validated against.
 * @param operation - The operation whose selection set is described.
 * @param document - A document holding every fragment the operation spreads.
 * @param [scalars] - The scalar mapping, so custom scalars are typed as they are on the input side.
 * @returns A Zod schema for the operation's single root value, or for the object of its root fields.
 */
export function buildSelectionOutputSchema(
  schema: GraphQLSchema,
  operation: OperationDefinitionNode,
  document: DocumentNode,
  scalars?: ScalarMapping,
): AnyZodType {
  const root = schema.getRootType(operation.operation);
  if (!root) {
    return z.unknown();
  }
  const walk: Walk = { schema, scalar: toResolver(scalars), fragments: fragmentsOf(document), ids: new Map() };
  const fields = collect(walk, root, [operation.selectionSet]);
  const only = soleRoot(fields);
  if (only) {
    return fieldSchema(walk, [root], only[1]);
  }
  return objectOf(walk, [root], fields);
}

/**
 * The key in `data` that {@link buildSelectionOutputSchema} unwraps the operation to, if it does.
 *
 * @param schema - The schema the operation was validated against.
 * @param operation - The operation whose root fields are read.
 * @param document - A document holding every fragment the operation spreads.
 * @returns The response key (alias or field name) of the operation's one unconditional root field, or `undefined`
 * when the schema describes the whole of `data`.
 */
export function unwrappedRootKey(
  schema: GraphQLSchema,
  operation: OperationDefinitionNode,
  document: DocumentNode,
): string | undefined {
  const root = schema.getRootType(operation.operation);
  if (!root) {
    return undefined;
  }
  const walk: Walk = { schema, scalar: toResolver(undefined), fragments: fragmentsOf(document), ids: new Map() };
  return soleRoot(collect(walk, root, [operation.selectionSet]))?.[0];
}

/**
 * A selection's one root field, when that field alone can stand for `data`.
 *
 * @param fields - The root type's collected fields.
 * @returns The field's response key and its collected nodes, or `undefined` for several root fields or one under
 * `@include`/`@skip`.
 */
function soleRoot(fields: Collected): [string, CollectedField] | undefined {
  const [only, ...others] = fields.entries();
  // A conditional root field may be missing from `data`, so only an unconditional one can stand for it.
  const isSoleUnconditionalRoot = only !== undefined && others.length === 0 && !only[1].conditional;
  if (isSoleUnconditionalRoot) {
    return only;
  }
  return undefined;
}

/** What every level of the walk shares. */
interface Walk {
  schema: GraphQLSchema;
  scalar: ScalarResolver;
  /** The document's fragments, by name. */
  fragments: ReadonlyMap<string, FragmentDefinitionNode>;
  /** A stable number per field node, so two types that collected the same nodes are known to share a shape. */
  ids: Map<FieldNode, number>;
}

/** One response key of a collected selection: every field node that writes it. */
interface CollectedField {
  /** The field's schema name, as opposed to its response key. */
  name: string;
  nodes: FieldNode[];
  /** Whether every node that writes the key sits under `@include` or `@skip`. */
  conditional: boolean;
}

/** A selection set's fields for one type, keyed by response name in selection order. */
type Collected = Map<string, CollectedField>;

/** The types a field's value can be, as an object or one of the two abstract kinds with fields. */
type FieldedType = GraphQLObjectType | GraphQLInterfaceType;

/**
 * Indexes a document's fragment definitions by name.
 *
 * @param document - The document to read.
 * @returns Each fragment definition under its name.
 */
function fragmentsOf(document: DocumentNode): Map<string, FragmentDefinitionNode> {
  const fragments = new Map<string, FragmentDefinitionNode>();
  for (const definition of document.definitions) {
    if (definition.kind === Kind.FRAGMENT_DEFINITION) {
      fragments.set(definition.name.value, definition);
    }
  }
  return fragments;
}

/**
 * Collects the fields `selectionSets` select on `type`, following every fragment that applies to it.
 *
 * @param walk - The schema, scalars and fragments.
 * @param type - The type whose fields come back.
 * @param selectionSets - The selection sets merged at this position, one per field node that writes it.
 * @returns The fields by response key.
 */
function collect(walk: Walk, type: FieldedType, selectionSets: readonly SelectionSetNode[]): Collected {
  const into: Collected = new Map();
  for (const selectionSet of selectionSets) {
    collectInto(walk, type, selectionSet, { into, conditional: false, spread: new Set() });
  }
  return into;
}

/** Where one step of {@link collectInto} writes, and what it inherits from the fragments around it. */
interface Collecting {
  into: Collected;
  /** Whether an enclosing fragment carries `@include` or `@skip`. */
  conditional: boolean;
  /** Fragment names spread on the way down, so a cycle ends instead of recursing forever. */
  spread: ReadonlySet<string>;
}

/**
 * Adds one selection set's fields on `type` to `at.into`.
 *
 * @param walk - The schema, scalars and fragments.
 * @param type - The type whose fields come back.
 * @param selectionSet - The selection set to read.
 * @param at - The map to write, whether the position is conditional, and the fragments already spread.
 */
function collectInto(walk: Walk, type: FieldedType, selectionSet: SelectionSetNode, at: Collecting): void {
  for (const selection of selectionSet.selections) {
    const conditional = at.conditional || isConditional(selection.directives);
    if (selection.kind === Kind.FIELD) {
      addField(at.into, selection, conditional);
    } else if (selection.kind === Kind.INLINE_FRAGMENT) {
      if (applies(walk.schema, type, selection.typeCondition?.name.value)) {
        collectInto(walk, type, selection.selectionSet, { ...at, conditional });
      }
    } else {
      const name = selection.name.value;
      const fragment = walk.fragments.get(name);
      const shouldSpread =
        fragment !== undefined && !at.spread.has(name) && applies(walk.schema, type, fragment.typeCondition.name.value);
      if (shouldSpread) {
        collectInto(walk, type, fragment.selectionSet, { ...at, conditional, spread: new Set(at.spread).add(name) });
      }
    }
  }
}

/**
 * Records one field node under its response key, merging with any node already there.
 *
 * @param into - The collected fields.
 * @param node - The field node.
 * @param conditional - Whether this node may be skipped.
 */
function addField(into: Collected, node: FieldNode, conditional: boolean): void {
  const key = node.alias?.value ?? node.name.value;
  const existing = into.get(key);
  if (existing) {
    existing.nodes.push(node);
    existing.conditional &&= conditional;
    return;
  }
  into.set(key, { name: node.name.value, nodes: [node], conditional });
}

/**
 * Whether `@include` or `@skip` can leave a selection out. A literal `@include(if: true)` or `@skip(if: false)`
 * never does.
 *
 * @param [directives] - The selection's directives.
 * @returns `true` when a directive makes the selection depend on its argument.
 */
function isConditional(directives: readonly DirectiveNode[] | undefined): boolean {
  return (directives ?? []).some((directive) => {
    const name = directive.name.value;
    const isIncludeOrSkip = name === 'include' || name === 'skip';
    if (!isIncludeOrSkip) {
      return false;
    }
    const value = directive.arguments?.find((argument) => argument.name.value === 'if')?.value;
    const kept = name === 'include';
    const alwaysKept = value?.kind === Kind.BOOLEAN && value.value === kept;
    return !alwaysKept;
  });
}

/**
 * Whether a fragment with type condition `condition` applies to `type`.
 *
 * @param schema - The schema the condition is resolved in.
 * @param type - The type the fields are collected for.
 * @param [condition] - The fragment's type condition; an inline fragment may have none.
 * @returns `true` when there is no condition, it names `type`, or it names an abstract type `type` belongs to.
 */
function applies(schema: GraphQLSchema, type: FieldedType, condition: string | undefined): boolean {
  if (condition === undefined) {
    return true;
  }
  const named = schema.getType(condition);
  if (named === type) {
    return true;
  }
  return named !== undefined && named !== null && isAbstractType(named) && schema.isSubType(named, type);
}

/**
 * The schema for a composite value: one object per distinct shape among the types it can be.
 *
 * @param walk - The schema, scalars and fragments.
 * @param named - The composite type of the field.
 * @param selectionSets - The selection sets of every field node at this position.
 * @returns An object schema, a union of them, or `z.unknown()` for a union with no members.
 */
function compositeOf(walk: Walk, named: GraphQLCompositeType, selectionSets: readonly SelectionSetNode[]): AnyZodType {
  const types = concreteTypes(walk.schema, named);
  const groups = new Map<string, { types: FieldedType[]; fields: Collected }>();
  for (const type of types) {
    const fields = collect(walk, type, selectionSets);
    const signature = signatureOf(walk, type, fields);
    const group = groups.get(signature);
    if (group) {
      group.types.push(type);
    } else {
      groups.set(signature, { types: [type], fields });
    }
  }
  // Without `__typename` branches overlap, and a union takes the first that fits, so the widest is tried first.
  const branches = [...groups.values()]
    .sort((a, b) => b.fields.size - a.fields.size)
    .map((group) => objectOf(walk, group.types, group.fields));
  return oneOf(branches) ?? z.unknown();
}

/**
 * The concrete types a composite value can be. An interface with no implementations stands for itself, as
 * `buildOutputSchema` treats it.
 *
 * @param schema - The schema that lists the possible types.
 * @param named - The composite type of the field.
 * @returns The object types, or the interface itself when nothing implements it.
 */
function concreteTypes(schema: GraphQLSchema, named: GraphQLCompositeType): readonly FieldedType[] {
  if (isObjectType(named)) {
    return [named];
  }
  const possible = schema.getPossibleTypes(named);
  const isUnimplementedInterface = possible.length === 0 && isInterfaceType(named);
  if (isUnimplementedInterface) {
    return [named];
  }
  return possible;
}

/**
 * A key equal for two types exactly when their collected fields produce the same schema.
 *
 * @param walk - Holds the field node ids.
 * @param type - The type the fields were collected for.
 * @param fields - The collected fields.
 * @returns The signature.
 */
function signatureOf(walk: Walk, type: FieldedType, fields: Collected): string {
  const parts: string[] = [];
  for (const [key, field] of fields) {
    const ids = field.nodes.map((node) => idOf(walk, node)).join(',');
    // A field's type is part of it: an implementation may narrow an interface field's nullability.
    parts.push(`${key}:${ids}:${field.conditional}:${String(type.getFields()[field.name]?.type)}`);
  }
  return parts.join(';');
}

/**
 * A stable number for a field node, assigned on first sight.
 *
 * @param walk - Holds the ids.
 * @param node - The field node.
 * @returns The node's id.
 */
function idOf(walk: Walk, node: FieldNode): number {
  let id = walk.ids.get(node);
  if (id === undefined) {
    id = walk.ids.size;
    walk.ids.set(node, id);
  }
  return id;
}

/**
 * The object schema for fields shared by `types`, with `__typename` typed by the types it can name.
 *
 * @param walk - The schema, scalars and fragments.
 * @param types - The types that come back with these fields; the first one types them.
 * @param fields - The collected fields.
 * @returns An object schema keyed by response name.
 */
function objectOf(walk: Walk, types: readonly FieldedType[], fields: Collected): AnyZodType {
  const shape: ZodShape = {};
  for (const [key, field] of fields) {
    shape[key] = fieldSchema(walk, types, field);
  }
  return z.object(shape);
}

/**
 * The schema for one response key's value, optional when every node writing it is conditional.
 *
 * @param walk - The schema, scalars and fragments.
 * @param types - The types the parent object can be; the first one types the field.
 * @param field - The collected field.
 * @returns The field's schema, described with the field's description.
 */
function fieldSchema(walk: Walk, types: readonly FieldedType[], field: CollectedField): AnyZodType {
  const [type] = types;
  const definition = type?.getFields()[field.name];
  let value: AnyZodType;
  if (field.name === TYPENAME_FIELD) {
    value = typenameOf(types);
  } else if (definition) {
    value = wrapField(definition.type, namedOf(walk, getNamedType(definition.type), field.nodes));
  } else {
    value = z.unknown();
  }
  return describe(field.conditional ? value.optional() : value, definition?.description);
}

/**
 * The schema for `__typename` on a value that is one of `types`.
 *
 * @param types - The types the value can be.
 * @returns A literal for one object type, an enum for several, or a string when an interface stands for its types.
 */
function typenameOf(types: readonly FieldedType[]): AnyZodType {
  const names = types.filter(isObjectType).map((type) => type.name);
  const [first, ...rest] = names;
  const includesAnInterface = !first || names.length !== types.length;
  if (includesAnInterface) {
    return z.string();
  }
  const hasSeveralTypes = rest.length > 0;
  return hasSeveralTypes ? z.enum([first, ...rest]) : z.literal(first);
}

/**
 * The schema for a field's named type, before its list and nullability wrappers.
 *
 * @param walk - The schema, scalars and fragments.
 * @param named - The field's named type.
 * @param nodes - The field nodes, whose selection sets describe a composite value.
 * @returns The scalar, enum or composite schema.
 */
function namedOf(walk: Walk, named: GraphQLNamedOutputType, nodes: readonly FieldNode[]): AnyZodType {
  if (isScalarType(named)) {
    return scalarSchema(named, walk.scalar);
  }
  if (isEnumType(named)) {
    return enumSchema(named);
  }
  const selectionSets = nodes.flatMap((node) => (node.selectionSet ? [node.selectionSet] : []));
  return compositeOf(walk, named, selectionSets);
}
