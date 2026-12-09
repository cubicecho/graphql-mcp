/**
 * Turns ranked search hits into answers an agent can act on. A hit is credited to the field that uses it, hits on one
 * field are gathered into one group, and each group carries the path from the root field a document would start at.
 * So `MediaSort.SCORE_DESC` and `Media.averageScore` answer together as `Query.Page → Page.media(sort)`, instead of
 * as two lines the agent has to connect itself.
 */

import {
  type GraphQLNamedType,
  type GraphQLSchema,
  getNamedType,
  isInterfaceType,
  isLeafType,
  isObjectType,
  isUnionType,
} from 'graphql';
import { SEARCH_DEFAULTS } from '../core/defaults.ts';
import { operationRoots } from '../core/schema-roots.ts';
import { hasOutputFields, outputFieldOf } from '../core/type-kinds.ts';
import { type FieldUse, type SearchHit, SearchHitKind } from './search-index.ts';

/** The argument name an answer lists first: a sort is what turns "top" or "latest" into a query. */
const SORT_ARGUMENT = 'sort';

/** Several hits on one field, ranked as one answer. */
export interface SearchGroup {
  /**
   * The fields from a root field down to the one this group is about, shortest first found; empty when no allowed
   * root field reaches it.
   */
  path: FieldUse[];
  /** The type that holds the group's field, or whose leaf fields the group gathers. */
  owner: string;
  /** The group's field; absent when the group gathers leaf fields of `owner` that no matching field returns. */
  field?: string;
  /** The field's arguments that matched, a sort first and comparison variants such as `score_greater` folded. */
  arguments: string[];
  /**
   * The ids of the hits gathered here, without the field and arguments themselves: output fields first, since they are
   * what a document reads, then input fields and enum values, each best first.
   */
  evidence: string[];
  /** The group's rank: its hits' scores, weighted, less a penalty for depth. Only the order means anything. */
  score: number;
}

/** Tells whether a root field may be shown, given the root type's name and the field's name. */
export type RootFieldAllowed = (rootType: string, field: string) => boolean;

/** The depth given to a type no allowed root field reaches. */
const UNREACHABLE_DEPTH = 9;

/** Comparison variants of one argument, as generated filter APIs name them: `score_greater`, `id_not_in`. */
const COMPARISON_SUFFIX_RE = /_(?:greater|lesser|not_in|not|in|like)$/;

interface Draft extends Omit<SearchGroup, 'path' | 'arguments'> {
  hits: number;
  arguments: Set<string>;
}

/**
 * Gathers hits into groups, one per field, ranked best first.
 *
 * @param schema - The schema the hits come from.
 * @param hits - Hits from the search index, best first.
 * @param allowed - Decides which root fields may be shown or lead to a group.
 * @returns The groups, best first.
 */
export function groupHits(schema: GraphQLSchema, hits: SearchHit[], allowed: RootFieldAllowed): SearchGroup[] {
  const roots = new Set(
    [schema.getQueryType(), schema.getMutationType(), schema.getSubscriptionType()].map((root) => root?.name),
  );
  const drafts = new Map<string, Draft>();
  const credit = (owner: string, field: string | undefined, hit: SearchHit, argument?: string) => {
    const key = field === undefined ? owner : `${owner}.${field}`;
    const draft = drafts.get(key) ?? { owner, field, hits: 0, score: 0, evidence: [], arguments: new Set<string>() };
    drafts.set(key, draft);
    const isFirstHit = draft.hits === 0;
    draft.score += hit.score * (isFirstHit ? 1 : SEARCH_DEFAULTS.laterHitWeight);
    draft.hits += 1;
    if (argument) {
      draft.arguments.add(argument);
    }
    // An argument hit is shown by its argument; an input field or enum value reached through one is shown itself.
    const isNewEvidence = hit.kind !== SearchHitKind.Argument && hit.id !== key && !draft.evidence.includes(hit.id);
    if (isNewEvidence) {
      draft.evidence.push(hit.id);
    }
  };

  const outputs = new Set<string>();
  for (const hit of hits.slice(0, SEARCH_DEFAULTS.groupedHits)) {
    const isOutputHit = hit.kind === SearchHitKind.Field || hit.kind === SearchHitKind.Type;
    if (isOutputHit) {
      outputs.add(hit.id);
    }
    const isNonRootType = hit.kind === SearchHitKind.Type && !roots.has(hit.type);
    if (isNonRootType) {
      credit(hit.type, undefined, hit);
    }
    // A member many fields take, such as a shared sort enum, says less about each of them.
    const shared = { ...hit, score: hit.score / Math.sqrt(hit.usedBy.length) };
    for (const use of hit.usedBy) {
      const isRoot = roots.has(use.type);
      const isHiddenRoot = isRoot && !allowed(use.type, use.field);
      if (isHiddenRoot) {
        continue;
      }
      // A scalar on an object says which object is wanted, so it waits to join the field that returns that object.
      const isLeaf = hit.kind === SearchHitKind.Field && !isRoot && isLeafType(returnTypeOf(schema, use));
      if (isLeaf) {
        credit(use.type, undefined, hit);
      } else {
        credit(use.type, use.field, shared, use.argument);
      }
    }
  }

  const paths = entryPaths(schema, allowed);
  const depthOf = (type: string) => paths.get(type)?.length ?? UNREACHABLE_DEPTH;
  for (const [key, leaves] of [...drafts]) {
    if (leaves.field !== undefined) {
      continue;
    }
    // The shallowest field that returns the leaves' type takes them, so `Todo.dueAt` joins `Query.todos`.
    const [into] = [...drafts.values()]
      .filter(
        (draft) =>
          draft.field !== undefined &&
          returnTypeOf(schema, { type: draft.owner, field: draft.field })?.name === leaves.owner,
      )
      .sort((a, b) => depthOf(a.owner) - depthOf(b.owner));
    if (into) {
      into.score += leaves.score * SEARCH_DEFAULTS.foldedWeight;
      into.evidence.push(...leaves.evidence.filter((id) => !into.evidence.includes(id)));
      drafts.delete(key);
    }
  }

  return [...drafts.values()]
    .map(({ hits: _, arguments: args, ...draft }) => {
      const toOwner = paths.get(draft.owner);
      const { field } = draft;
      const reachesField = toOwner !== undefined && field !== undefined;
      const path = reachesField ? [...toOwner, { type: draft.owner, field }] : toOwner;
      return {
        ...draft,
        path: path ?? [],
        arguments: shownArguments(args),
        evidence: [...draft.evidence].sort((a, b) => Number(outputs.has(b)) - Number(outputs.has(a))),
        score: draft.score / (1 + SEARCH_DEFAULTS.depthPenalty * depthOf(draft.owner)),
      };
    })
    .sort((a, b) => b.score - a.score);
}

/**
 * Orders matched arguments for display, folding comparison variants into the first one seen.
 *
 * @param args - The argument names that matched, in the order they matched.
 * @returns The names to show, a sort first.
 */
function shownArguments(args: Set<string>): string[] {
  const byStem = new Map<string, string>();
  for (const arg of args) {
    const stem = arg.replace(COMPARISON_SUFFIX_RE, '');
    if (!byStem.has(stem)) {
      byStem.set(stem, arg);
    }
  }
  const shown = [...byStem.values()];
  return [...shown.filter((arg) => arg === SORT_ARGUMENT), ...shown.filter((arg) => arg !== SORT_ARGUMENT)];
}

/**
 * Finds the type a field returns, without its list and non-null wrappers.
 *
 * @param schema - The schema that holds the field.
 * @param use - The field.
 * @returns The named type, or `undefined` when the schema has no such field.
 */
function returnTypeOf(schema: GraphQLSchema, use: FieldUse): GraphQLNamedType | undefined {
  const field = outputFieldOf(schema.getType(use.type), use.field);
  return field ? getNamedType(field.type) : undefined;
}

/**
 * Finds the shortest path from an allowed root field to every object and interface type, queries first.
 *
 * @param schema - The schema to walk.
 * @param allowed - Decides which root fields a path may start with.
 * @returns The fields leading to each reachable type, keyed by its name; a root type maps to an empty path.
 */
function entryPaths(schema: GraphQLSchema, allowed: RootFieldAllowed): Map<string, FieldUse[]> {
  const paths = new Map<string, FieldUse[]>();
  const queue: GraphQLNamedType[] = [];
  for (const [root] of operationRoots(schema)) {
    paths.set(root.name, []);
    queue.push(root);
  }
  for (let i = 0; i < queue.length; i += 1) {
    const type = queue[i];
    if (!hasOutputFields(type)) {
      continue;
    }
    const here = paths.get(type.name) ?? [];
    for (const field of Object.values(type.getFields())) {
      // Only a root type has an empty path.
      const isHiddenRootField = here.length === 0 && !allowed(type.name, field.name);
      if (isHiddenRootField) {
        continue;
      }
      const target = getNamedType(field.type);
      const reached = isUnionType(target) ? [target, ...target.getTypes()] : [target];
      for (const next of reached) {
        const isNewComposite =
          !paths.has(next.name) && (isObjectType(next) || isInterfaceType(next) || isUnionType(next));
        if (isNewComposite) {
          paths.set(next.name, [...here, { type: type.name, field: field.name }]);
          queue.push(next);
        }
      }
    }
  }
  return paths;
}
