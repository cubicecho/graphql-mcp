/**
 * Writes a runnable document for a search answer, so the agent can go from search straight to execute. The document
 * starts at the answer's root field, follows its path, passes the required and matched arguments as variables, and
 * selects the matched fields plus a few leaf fields beside them. A document that does not validate is not offered.
 */

import {
  type GraphQLArgument,
  type GraphQLField,
  type GraphQLInterfaceType,
  type GraphQLNamedType,
  type GraphQLObjectType,
  type GraphQLSchema,
  getNamedType,
  isEnumType,
  isInterfaceType,
  isLeafType,
  isListType,
  isNonNullType,
  isObjectType,
  isUnionType,
  parse,
  validate,
} from 'graphql';
import { defaultJsonOf } from '../input/zod-schema.ts';
import type { SearchGroup } from './search-groups.ts';

/** A document that answers one search group, and the variables that make it answer the words. */
export interface SearchExample {
  /** The operation, on one line, e.g. `query($sort: [MediaSort]) { Page { media(sort: $sort) { averageScore id } } }`. */
  document: string;
  /** Values for the matched arguments the search could fill, such as an enum value that matched; absent when none. */
  variables?: Record<string, unknown>;
}

/** The most matched arguments an example passes; more make it longer without making it more right. */
const MATCHED_ARGUMENTS = 2;

/** The leaf fields an example selects beside the matched ones, so a result says which row is which. */
const EXTRA_LEAVES = 2;

/** Leaf fields that usually identify a row, selected before the others. */
const IDENTIFYING_RE = /^(?:id|name|title|key|code|slug)$/i;

/**
 * Writes the example document for one search group.
 *
 * @param schema - The schema the group comes from.
 * @param group - The answer, with its path from a root field.
 * @returns The document and its variables, or `undefined` when the group has no path or no valid document.
 */
export function exampleFor(schema: GraphQLSchema, group: SearchGroup): SearchExample | undefined {
  const [first] = group.path;
  if (!first) {
    return undefined;
  }
  const operation = first.type === schema.getMutationType()?.name ? 'mutation' : 'query';
  if (operation === 'query' && first.type !== schema.getQueryType()?.name) {
    return undefined;
  }
  const declared: string[] = [];
  const variables: Record<string, unknown> = {};
  const names = new Set<string>();
  const steps: { field: string; args: string[]; returned: string }[] = [];
  for (const [i, step] of group.path.entries()) {
    const field = fieldOf(schema, step.type, step.field);
    if (!field) {
      return undefined;
    }
    const isLast = i === group.path.length - 1;
    const passed = field.args.filter(
      (arg) => isRequired(arg) || (isLast && matchedArguments(group).includes(arg.name)),
    );
    const args = passed.map((arg) => {
      const name = uniqueName(arg.name, names);
      declared.push(`$${name}: ${arg.type}`);
      const value = isLast ? matchedValue(schema, group, arg) : undefined;
      if (value !== undefined) {
        variables[name] = value;
      }
      return `${arg.name}: $${name}`;
    });
    steps.push({ field: step.field, args, returned: getNamedType(field.type).name });
  }
  // Steps are written innermost first, each wrapping the one below it.
  let body = targetSelection(schema, group);
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const { field, args, returned } = steps[i];
    const next = group.path[i + 1];
    // A path through a union or interface reaches the next type through a fragment on it.
    const inner = next && returned !== next.type ? `{ ... on ${next.type} ${body} }` : body;
    body = `{ ${field}${args.length ? `(${args.join(', ')})` : ''}${inner ? ` ${inner}` : ''} }`;
  }
  const document = `${operation}${declared.length ? `(${declared.join(', ')})` : ''} ${body}`;
  if (!isValid(schema, document)) {
    return undefined;
  }
  return Object.keys(variables).length ? { document, variables } : { document };
}

/**
 * Writes the selection on the type the group's path ends at: the matched fields, a few leaf fields beside them, and
 * the matched fields one level further down.
 *
 * @param schema - The schema the group comes from.
 * @param group - The answer.
 * @returns The braced selection, or `''` when the path ends at a leaf.
 */
function targetSelection(schema: GraphQLSchema, group: SearchGroup): string {
  const last = group.path.at(-1);
  const field = last && fieldOf(schema, last.type, last.field);
  if (!field) {
    return '';
  }
  const target = getNamedType(field.type);
  if (isLeafType(target)) {
    return '';
  }
  if (isUnionType(target) || isInterfaceType(target)) {
    const members = isUnionType(target) ? target.getTypes() : schema.getPossibleTypes(target);
    const fragments = members
      .map((member) => {
        const own = matchedSelections(member, group.evidence);
        return own.length ? `... on ${member.name} { ${own.join(' ')} }` : '';
      })
      .filter(Boolean);
    const shared = isInterfaceType(target) ? matchedSelections(target, group.evidence) : [];
    return `{ __typename ${[...shared, ...fragments].join(' ')} }`.replace(/ {2,}/g, ' ');
  }
  if (!isObjectType(target)) {
    return '';
  }
  const selected = matchedSelections(target, group.evidence);
  const extra = leafNames(target).filter((name) => !selected.includes(name));
  // One identifying field is enough beside matched ones; an answer with few matches gets a couple of fields.
  const identified = selected.some((name) => IDENTIFYING_RE.test(name));
  const shown = [...selected, ...extra.slice(0, Math.max(identified ? 0 : 1, EXTRA_LEAVES - selected.length))];
  return `{ ${shown.length ? shown.join(' ') : '__typename'} }`;
}

/**
 * Lists the selections that show the group's matched output fields on a type: its own, and those of a type one of its
 * fields returns.
 *
 * @param type - The type being selected from.
 * @param evidence - The group's matched member ids, as `Type.member`.
 * @returns Selections such as `averageScore` or `title { romaji }`, in evidence order.
 */
function matchedSelections(type: GraphQLObjectType | GraphQLInterfaceType, evidence: string[]): string[] {
  const own: string[] = [];
  const nested = new Map<string, string[]>();
  const fields = type.getFields();
  for (const id of evidence) {
    const [owner, member] = id.split('.');
    if (owner === type.name && fields[member] && !fields[member].args.some(isRequired)) {
      const sub = getNamedType(fields[member].type);
      const leaves = isLeafType(sub) ? [] : selectableNames(sub);
      if (isLeafType(sub) || leaves.length) {
        own.push(isLeafType(sub) ? member : `${member} { ${leaves.slice(0, EXTRA_LEAVES).join(' ')} }`);
      }
      continue;
    }
    // A matched field one level down, such as `MediaTitle.romaji` under `Media.title`.
    const via = Object.values(fields).find(
      (field) => getNamedType(field.type).name === owner && !field.args.some(isRequired),
    );
    const child = via && getNamedType(via.type);
    if (via && (isObjectType(child) || isInterfaceType(child)) && child.getFields()[member]) {
      if (isLeafType(getNamedType(child.getFields()[member].type))) {
        nested.set(via.name, [...(nested.get(via.name) ?? []), member]);
      }
    }
  }
  for (const [name, members] of nested) {
    if (!own.includes(name)) {
      own.push(`${name} { ${members.join(' ')} }`);
    }
  }
  return own;
}

/**
 * Lists the leaf fields of a composite type that can be selected as they stand.
 *
 * @param type - The type.
 * @returns The names, or `['__typename']` for a union, whose members share no fields.
 */
function selectableNames(type: GraphQLNamedType): string[] {
  if (isObjectType(type) || isInterfaceType(type)) {
    return leafNames(type);
  }
  return isUnionType(type) ? ['__typename'] : [];
}

/**
 * Lists the leaf fields of a type that take no required argument, identifying ones such as `id` first.
 *
 * @param type - An object or interface type.
 * @returns The field names.
 */
function leafNames(type: GraphQLObjectType | GraphQLInterfaceType): string[] {
  const leaves = Object.values(type.getFields())
    .filter((field) => isLeafType(getNamedType(field.type)) && !field.args.some(isRequired))
    .map((field) => field.name);
  return [
    ...leaves.filter((name) => IDENTIFYING_RE.test(name)),
    ...leaves.filter((name) => !IDENTIFYING_RE.test(name)),
  ];
}

/**
 * Finds a field of an object or interface type.
 *
 * @param schema - The schema that holds the type.
 * @param type - The type's name.
 * @param field - The field's name.
 * @returns The field, or `undefined` when there is none.
 */
// biome-ignore lint/suspicious/noExplicitAny: a field's source/context types are irrelevant here
function fieldOf(schema: GraphQLSchema, type: string, field: string): GraphQLField<any, any> | undefined {
  const named = schema.getType(type);
  return isObjectType(named) || isInterfaceType(named) ? named.getFields()[field] : undefined;
}

/**
 * Picks the matched arguments an example passes, a sort first, as the group already orders them.
 *
 * @param group - The answer.
 * @returns At most {@link MATCHED_ARGUMENTS} argument names; none when the group has no field of its own.
 */
function matchedArguments(group: SearchGroup): string[] {
  return group.field === undefined ? [] : group.arguments.slice(0, MATCHED_ARGUMENTS);
}

/**
 * Fills a matched argument from what matched: an enum argument takes the first of its values the search matched.
 *
 * @param schema - The schema the group comes from.
 * @param group - The answer.
 * @param arg - The argument being passed.
 * @returns The value, in a list when the argument takes one, or `undefined` when nothing matched it.
 */
function matchedValue(schema: GraphQLSchema, group: SearchGroup, arg: GraphQLArgument): unknown {
  const named = getNamedType(arg.type);
  if (!(isEnumType(named) && matchedArguments(group).includes(arg.name))) {
    return undefined;
  }
  const value = group.evidence
    .map((id) => id.split('.'))
    .find(([owner, member]) => owner === named.name && schema.getType(owner) && named.getValue(member))?.[1];
  if (value === undefined) {
    return undefined;
  }
  const unwrapped = isNonNullType(arg.type) ? arg.type.ofType : arg.type;
  return isListType(unwrapped) ? [value] : value;
}

/**
 * Tells whether an argument must be given: non-null and without a default.
 *
 * @param arg - The argument.
 * @returns True when a document that leaves it out is invalid.
 */
function isRequired(arg: GraphQLArgument): boolean {
  // graphql 17 keeps a default from introspection in `default`, not `defaultValue`.
  const graphql17Default = (arg as { default?: unknown }).default;
  return isNonNullType(arg.type) && defaultJsonOf(arg) === undefined && graphql17Default === undefined;
}

/**
 * Names a variable after its argument, numbered when another step already took the name.
 *
 * @param base - The argument's name.
 * @param taken - The names used so far; the result is added to it.
 * @returns A name not used before.
 */
function uniqueName(base: string, taken: Set<string>): string {
  let name = base;
  for (let n = 2; taken.has(name); n += 1) {
    name = `${base}${n}`;
  }
  taken.add(name);
  return name;
}

/**
 * Tells whether a document parses and validates against the schema.
 *
 * @param schema - The schema.
 * @param document - The document's text.
 * @returns True when it does.
 */
function isValid(schema: GraphQLSchema, document: string): boolean {
  try {
    return validate(schema, parse(document)).length === 0;
  } catch {
    return false;
  }
}
