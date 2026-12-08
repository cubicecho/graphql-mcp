/**
 * A ranked keyword index over a schema, for the `search` meta tool. An agent asks in its own words ("overdue todos",
 * "token usage"), which rarely appear verbatim in one name, so every type and field is a document scored with BM25
 * across several terms at once, not matched as one substring.
 *
 * Names are split at case changes and underscores, so `dueAt` matches "due". A field is also found by its parent
 * type, its return type, its argument names and its description, each weighted by how much it says about the field.
 */

import {
  type GraphQLField,
  type GraphQLInputField,
  type GraphQLNamedType,
  type GraphQLSchema,
  getNamedType,
  isInputObjectType,
  isInterfaceType,
  isIntrospectionType,
  isObjectType,
} from 'graphql';
import MiniSearch from 'minisearch';

/** A type or field that matched, best first. */
export interface SearchHit {
  /** The type that matched, or the type that holds the field that matched. */
  type: string;
  /** The field that matched; absent when the type itself matched. */
  field?: string;
  /** The BM25 score: only the order between hits means anything. */
  score: number;
}

/** A ranked index over one schema, built once by {@link buildSearchIndex} and read by any number of searches. */
export interface SearchIndex {
  /** The schema the index was built from. */
  readonly schema: GraphQLSchema;
  /**
   * Ranks the types and fields that match any of the words.
   *
   * @param texts - Words or phrases, split the same way names are.
   * @returns Every match, best first; empty when no word survives splitting.
   */
  search(texts: string[]): SearchHit[];
}

/** The parts of a document that are searched, and how much a match in each counts. */
const FIELD_BOOSTS = { name: 4, out: 2, parent: 1.5, args: 1.5, desc: 1 } as const;

type SearchedPart = keyof typeof FIELD_BOOSTS;

/** One searchable document: a type or a field, with its parts already split into words. */
type Doc = { id: number } & Record<SearchedPart, string>;

/** Words that say nothing about which field is meant. */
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
    .map((word) => (word.length > 3 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word));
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
 * Builds the index of every type and field in a schema, leaving out GraphQL's own introspection types.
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

  for (const type of Object.values(schema.getTypeMap())) {
    if (isHidden(type)) {
      continue;
    }
    add({ type: type.name }, { name: wordsOf(type.name), desc: wordsOf(type.description) });
    if (!(isObjectType(type) || isInterfaceType(type) || isInputObjectType(type))) {
      continue;
    }
    // biome-ignore lint/suspicious/noExplicitAny: a field's source and context types do not matter to the index
    for (const field of Object.values<GraphQLField<any, any> | GraphQLInputField>(type.getFields())) {
      add(
        { type: type.name, field: field.name },
        {
          name: wordsOf(field.name),
          parent: wordsOf(type.name),
          out: wordsOf(getNamedType(field.type).name),
          args: 'args' in field ? wordsOf(...field.args.map((arg) => arg.name)) : '',
          desc: wordsOf(field.description),
        },
      );
    }
  }

  const engine = new MiniSearch<Doc>({
    fields: Object.keys(FIELD_BOOSTS),
    // Text is split by `wordsOf` before it reaches the engine, which then only separates the words.
    tokenize: (text) => text.split(' '),
    processTerm: (term) => term || null,
  });
  engine.addAll(docs);

  return {
    schema,
    search(texts) {
      const words = [...new Set(texts.flatMap(searchWords))];
      if (!words.length) {
        return [];
      }
      return engine
        .search(words.join(' '), { boost: FIELD_BOOSTS, combineWith: 'OR' })
        .map((result) => ({ ...targets[result.id], score: result.score }));
    },
  };
}

/**
 * Tells whether a type is GraphQL's own machinery rather than part of the API.
 *
 * @param type - A type from the schema's type map.
 * @returns True for introspection types and anything named `__…`.
 */
function isHidden(type: GraphQLNamedType): boolean {
  return isIntrospectionType(type) || type.name.startsWith('__');
}
