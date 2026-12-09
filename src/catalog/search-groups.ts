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
import { hasOutputFields } from '../core/type-kinds.ts';
import type { FieldUse, SearchHit } from './search-index.ts';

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
  score: number;
}

/** Tells whether a root field may be shown, given the root type's name and the field's name. */
export type RootFieldAllowed = (rootType: string, field: string) => boolean;

/** How many of the best hits are grouped; the rest add only noise. */
const GROUPED_HITS = 40;

/** How much each hit after the first counts toward its group's score. */
const LATER_HIT_WEIGHT = 0.5;

/** How much a group of leaf fields counts toward the field that returns their type, once folded into it. */
const FOLDED_WEIGHT = 0.8;

/** How much each step from the root lowers a group's score: the shorter document usually answers. */
const DEPTH_PENALTY = 0.15;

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
    draft.score += hit.score * (draft.hits === 0 ? 1 : LATER_HIT_WEIGHT);
    draft.hits += 1;
    if (argument) {
      draft.arguments.add(argument);
    }
    // An argument hit is shown by its argument; an input field or enum value reached through one is shown itself.
    if (hit.kind !== 'argument' && hit.id !== key && !draft.evidence.includes(hit.id)) {
      draft.evidence.push(hit.id);
    }
  };

  const outputs = new Set<string>();
  for (const hit of hits.slice(0, GROUPED_HITS)) {
    if (hit.kind === 'field' || hit.kind === 'type') {
      outputs.add(hit.id);
    }
    if (hit.kind === 'type' && !roots.has(hit.type)) {
      credit(hit.type, undefined, hit);
    }
    // A member many fields take, such as a shared sort enum, says less about each of them.
    const shared = { ...hit, score: hit.score / Math.sqrt(hit.usedBy.length) };
    for (const use of hit.usedBy) {
      const isRoot = roots.has(use.type);
      if (isRoot && !allowed(use.type, use.field)) {
        continue;
      }
      // A scalar on an object says which object is wanted, so it waits to join the field that returns that object.
      const isLeaf = hit.kind === 'field' && !isRoot && isLeafType(returnTypeOf(schema, use));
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
      into.score += leaves.score * FOLDED_WEIGHT;
      into.evidence.push(...leaves.evidence.filter((id) => !into.evidence.includes(id)));
      drafts.delete(key);
    }
  }

  return [...drafts.values()]
    .map(({ hits: _, arguments: args, ...draft }) => {
      const toOwner = paths.get(draft.owner);
      const path =
        toOwner && draft.field !== undefined ? [...toOwner, { type: draft.owner, field: draft.field }] : toOwner;
      return {
        ...draft,
        path: path ?? [],
        arguments: shownArguments(args),
        evidence: [...draft.evidence].sort((a, b) => Number(outputs.has(b)) - Number(outputs.has(a))),
        score: draft.score / (1 + DEPTH_PENALTY * depthOf(draft.owner)),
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
  return [...shown.filter((arg) => arg === 'sort'), ...shown.filter((arg) => arg !== 'sort')];
}

/**
 * Finds the type a field returns, without its list and non-null wrappers.
 *
 * @param schema - The schema that holds the field.
 * @param use - The field.
 * @returns The named type, or `undefined` when the schema has no such field.
 */
function returnTypeOf(schema: GraphQLSchema, use: FieldUse): GraphQLNamedType | undefined {
  const type = schema.getType(use.type);
  if (!hasOutputFields(type)) {
    return undefined;
  }
  const field = type.getFields()[use.field];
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
  for (const root of [schema.getQueryType(), schema.getMutationType()]) {
    if (root) {
      paths.set(root.name, []);
      queue.push(root);
    }
  }
  for (let i = 0; i < queue.length; i += 1) {
    const type = queue[i];
    if (!hasOutputFields(type)) {
      continue;
    }
    const here = paths.get(type.name) ?? [];
    for (const field of Object.values(type.getFields())) {
      // Only a root type has an empty path.
      if (here.length === 0 && !allowed(type.name, field.name)) {
        continue;
      }
      const target = getNamedType(field.type);
      const reached = isUnionType(target) ? [target, ...target.getTypes()] : [target];
      for (const next of reached) {
        if (!paths.has(next.name) && (isObjectType(next) || isInterfaceType(next) || isUnionType(next))) {
          paths.set(next.name, [...here, { type: type.name, field: field.name }]);
          queue.push(next);
        }
      }
    }
  }
  return paths;
}
