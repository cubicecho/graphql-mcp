/**
 * Every tunable in the package: a value someone chose where a different choice
 * would still be a working server. Each group is frozen, so a default cannot be changed at run time.
 */

import { NullBranches } from './types.ts';

/** How a generated tool is built when its options say nothing. */
export const TOOL_DEFAULTS: Readonly<{
  /** Object levels a selection descends. The selection, its operation and the output schema share it. */
  selectionDepth: number;
  /** Levels of optional expansion an argument example may use. */
  exampleDepth: number;
  /** The mode a nullable input position takes. */
  nullBranches: NullBranches;
  /** The most implementations an interface may have and still be expanded into an inline fragment per type. */
  maxImplementations: number;
}> = Object.freeze({ selectionDepth: 2, exampleDepth: 3, nullBranches: NullBranches.always, maxImplementations: 8 });

/** Limits on a tool result. */
export const RESULT_DEFAULTS: Readonly<{
  /** Characters a tool result may hold before it is truncated. */
  maxChars: number;
}> = Object.freeze({ maxChars: 50_000 });

/** Limits on the `search` meta tool. */
export const SEARCH_DEFAULTS: Readonly<{
  /** Answer lines returned when the caller gives no limit: on the benchmark, 15 or 20 found no more than 10. */
  limit: number;
}> = Object.freeze({ limit: 10 });

/** Calls to a remote GraphQL endpoint: tool calls through the HTTP executor, and introspection by `loadSchema`. */
export const UPSTREAM_DEFAULTS: Readonly<{
  /** Seconds a request may take before it is abandoned. */
  timeoutSeconds: number;
}> = Object.freeze({ timeoutSeconds: 30 });
