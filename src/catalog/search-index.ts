/**
 * A ranked keyword index over a schema, for the `search` meta tool. An agent asks in its own words ("overdue todos",
 * "token usage"), which rarely appear verbatim in one name, so every type, field, argument, input field and enum
 * value is a document scored with BM25 across several terms at once, not matched as one substring.
 *
 * Names are split at case changes and underscores, so `dueAt` matches "due". A member is also found by its parent,
 * its type, its argument names and its description, each weighted by how much it says about the member. Each hit
 * records which fields use it, so an enum value deep in a filter input still points at the field that takes it.
 */

import {
  type GraphQLNamedType,
  type GraphQLSchema,
  getNamedType,
  isEnumType,
  isInputObjectType,
  isInterfaceType,
  isObjectType,
} from 'graphql';
import MiniSearch from 'minisearch';
import { SEARCH_DEFAULTS } from '../core/defaults.ts';
import { hasOutputFields, isHiddenType } from '../core/type-kinds.ts';
import type { AnyGraphQLField } from '../core/types.ts';

/** What kind of schema member a hit is. */
export const SearchHitKind = {
  Type: 'type',
  Field: 'field',
  Argument: 'argument',
  InputField: 'inputField',
  EnumValue: 'enumValue',
} as const;
export type SearchHitKind = (typeof SearchHitKind)[keyof typeof SearchHitKind];

/** An output field, or one argument of it, that uses what a search matched. */
export interface FieldUse {
  /** The object or interface type that holds the field. */
  type: string;
  /** The field's name. */
  field: string;
  /** The argument through which the field takes the match, for an argument, input field or enum value. */
  argument?: string;
}

/** A schema member that matched, best first. */
export interface SearchHit {
  /** `Type`, `Type.field`, `Type.field(argument)` or `Enum.VALUE`. */
  id: string;
  /** What the hit names: a type, field, argument, input field or enum value. */
  kind: SearchHitKind;
  /** The type the member belongs to. */
  type: string;
  /**
   * The fields that use the member: the field itself; the field that takes the argument; or every field whose
   * arguments reach the input type or enum, through nested input fields too. Empty for a type, and for an input type
   * or enum no argument reaches.
   */
  usedBy: FieldUse[];
  /** The BM25 score: only the order between hits means anything. */
  score: number;
}

/** A ranked index over one schema, built once by {@link buildSearchIndex} and read by any number of searches. */
export interface SearchIndex {
  /** The schema the index was built from. */
  readonly schema: GraphQLSchema;
  /**
   * Ranks the members that match any of the words.
   *
   * @param texts - Words or phrases, split the same way names are.
   * @returns Every match, best first; empty when no word survives splitting.
   */
  search(texts: string[]): SearchHit[];
}

type SearchedPart = keyof typeof SEARCH_DEFAULTS.fieldBoosts;

/** One searchable document, with its parts already split into words. */
type Doc = { id: number } & Record<SearchedPart, string>;

/** Words that say nothing about which member is meant. */
const NOISE_WORDS = new Set(
  (
    'about all also am an and any are as at be been being but by can could do does for from had has have how if in ' +
    'into is it its just me more most my no not of on or other our out over please should so some such than that the ' +
    'their them then there these they this to too up us very was we were what when where which who will with would ' +
    'you your'
  ).split(' '),
);

/** Where a camelCase or PascalCase name changes word: `dueAt`, `HTTPServer`. */
const CASE_BREAK_RE = /([a-z0-9])([A-Z])|([A-Z]+)([A-Z][a-z])/g;

/** Anything that is not a letter or digit separates words. */
const SEPARATOR_RE = /[^a-z0-9]+/;

/**
 * Names a field or enum value as a hit id: `Type.member`.
 *
 * @param owner - The type's name.
 * @param member - The field's or value's name.
 * @returns The id.
 */
export function memberId(owner: string, member: string): string {
  return `${owner}.${member}`;
}

/**
 * Splits a hit id made by {@link memberId}.
 *
 * @param id - The id.
 * @returns The type's name and the member's name, empty for a type's own id.
 */
export function parseMemberId(id: string): { owner: string; member: string } {
  const dot = id.indexOf('.');
  return dot === -1 ? { owner: id, member: '' } : { owner: id.slice(0, dot), member: id.slice(dot + 1) };
}

/** Words shorter than this keep a trailing `s`: `bus`, `gas`, `yes`. */
const SHORTEST_PLURAL = 4;

/**
 * Splits names and prose into the words the index holds.
 *
 * @param text - A name such as `totalTokens`, or a description or query.
 * @returns Lower-case words, without one-letter words or noise words, with a plural `s` removed.
 */
export function searchWords(text: string | null | undefined): string[] {
  return (text ?? '')
    .replace(CASE_BREAK_RE, (_, a, b, c, d) => (a ? `${a} ${b}` : `${c} ${d}`))
    .toLowerCase()
    .split(SEPARATOR_RE)
    .filter((word) => word.length > 1 && !NOISE_WORDS.has(word))
    .map((word) => {
      const isPlural = word.length >= SHORTEST_PLURAL && word.endsWith('s') && !word.endsWith('ss');
      return isPlural ? word.slice(0, -1) : word;
    });
}

/**
 * Joins the words of several texts into one indexed string.
 *
 * @param texts - The texts to split.
 * @returns Their words, separated by single spaces.
 */
function wordsOf(...texts: (string | null | undefined)[]): string {
  return texts.flatMap(searchWords).join(' ');
}

/**
 * Builds the index of every type, field, argument, input field and enum value in a schema, leaving out GraphQL's own
 * introspection types.
 *
 * @param schema - The schema to index.
 * @returns The index, which does not change when the schema object is later mutated.
 */
export function buildSearchIndex(schema: GraphQLSchema): SearchIndex {
  const targets: Omit<SearchHit, 'score'>[] = [];
  const docs: Doc[] = [];
  const add = (target: Omit<SearchHit, 'score'>, parts: Partial<Record<SearchedPart, string>>) => {
    docs.push({ id: targets.length, name: '', out: '', parent: '', args: '', desc: '', ...parts });
    targets.push(target);
  };
  const takers = inputTakers(schema);

  for (const type of Object.values(schema.getTypeMap())) {
    if (isHiddenType(type)) {
      continue;
    }
    add(
      { id: type.name, kind: SearchHitKind.Type, type: type.name, usedBy: [] },
      { name: wordsOf(type.name), desc: wordsOf(type.description) },
    );
    if (isEnumType(type)) {
      for (const value of type.getValues()) {
        add(
          {
            id: memberId(type.name, value.name),
            kind: SearchHitKind.EnumValue,
            type: type.name,
            usedBy: takers.get(type.name) ?? [],
          },
          { name: wordsOf(value.name), parent: wordsOf(type.name), desc: wordsOf(value.description) },
        );
      }
    } else if (isInputObjectType(type)) {
      for (const field of Object.values(type.getFields())) {
        add(
          {
            id: memberId(type.name, field.name),
            kind: SearchHitKind.InputField,
            type: type.name,
            usedBy: takers.get(type.name) ?? [],
          },
          memberParts(type.name, field),
        );
      }
    } else if (isObjectType(type) || isInterfaceType(type)) {
      for (const field of Object.values(type.getFields())) {
        const use = { type: type.name, field: field.name };
        add(
          { id: memberId(type.name, field.name), kind: SearchHitKind.Field, type: type.name, usedBy: [use] },
          {
            ...memberParts(type.name, field),
            args: wordsOf(...field.args.map((arg) => arg.name)),
          },
        );
        for (const arg of field.args) {
          add(
            {
              id: `${memberId(type.name, field.name)}(${arg.name})`,
              kind: SearchHitKind.Argument,
              type: type.name,
              usedBy: [{ ...use, argument: arg.name }],
            },
            // No parent words: the field's own document already matches them, and the argument would echo it.
            { ...memberParts(arg.name, arg), parent: '' },
          );
        }
      }
    }
  }

  const engine = new MiniSearch<Doc>({
    fields: Object.keys(SEARCH_DEFAULTS.fieldBoosts),
    // Text is split by `wordsOf` before it reaches the engine, which then only separates the words.
    tokenize: (text) => text.split(' '),
    processTerm: (term) => term || null,
  });
  engine.addAll(docs);

  return {
    schema,
    search(texts) {
      const words = [...new Set(texts.flatMap(searchWords))];
      const hasNoWords = words.length === 0;
      if (hasNoWords) {
        return [];
      }
      return engine
        .search(words.join(' '), { boost: SEARCH_DEFAULTS.fieldBoosts, combineWith: 'OR' })
        .map((result) => ({ ...targets[result.id], score: result.score }));
    },
  };
}

/**
 * The searched parts every member has: its name, its parent, its type and its description.
 *
 * @param parent - The name of the type, or field, that holds the member.
 * @param member - The field, argument or input field.
 * @returns The parts, split into words.
 */
function memberParts(
  parent: string,
  member: { name: string; description?: string | null; type: Parameters<typeof getNamedType>[0] },
): Partial<Record<SearchedPart, string>> {
  return {
    name: wordsOf(member.name),
    parent: wordsOf(parent),
    out: wordsOf(getNamedType(member.type)?.name),
    desc: wordsOf(member.description),
  };
}

/**
 * Finds, for every input type and enum, the output fields whose arguments take it, directly or one input level down.
 *
 * @param schema - The schema to read.
 * @returns The fields that take each input type or enum, keyed by its name.
 */
function inputTakers(schema: GraphQLSchema): Map<string, FieldUse[]> {
  const takers = new Map<string, FieldUse[]>();
  const reach = (type: GraphQLNamedType, use: FieldUse, depth: number) => {
    const holdsSearchableValues = isInputObjectType(type) || isEnumType(type);
    if (!holdsSearchableValues) {
      return;
    }
    const known = takers.get(type.name) ?? [];
    const isKnownTaker = known.some((taker) => taker.type === use.type && taker.field === use.field);
    if (isKnownTaker) {
      return;
    }
    takers.set(type.name, [...known, use]);
    const shouldWalkInputFields = isInputObjectType(type) && depth < SEARCH_DEFAULTS.nestedInputDepth;
    if (shouldWalkInputFields) {
      for (const field of Object.values(type.getFields())) {
        reach(getNamedType(field.type), use, depth + 1);
      }
    }
  };
  for (const type of Object.values(schema.getTypeMap())) {
    const isSkipped = isHiddenType(type) || !hasOutputFields(type);
    if (isSkipped) {
      continue;
    }
    for (const field of Object.values<AnyGraphQLField>(type.getFields())) {
      for (const arg of field.args) {
        reach(getNamedType(arg.type), { type: type.name, field: field.name, argument: arg.name }, 0);
      }
    }
  }
  return takers;
}
