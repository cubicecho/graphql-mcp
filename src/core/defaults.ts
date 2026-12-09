/**
 * Every tunable in the package: a value someone chose where a different choice
 * would still be a working server. Each group is frozen, so a default cannot be changed at run time.
 */

import { NullBranches } from './types.ts';

/** How a generated tool is built when its options say nothing. */
export interface ToolSettings {
  /** Object levels a selection descends. The selection, its operation and the output schema share it. */
  selectionDepth: number;
  /** Levels of optional expansion an argument example may use. */
  exampleDepth: number;
  /** The mode a nullable input position takes. */
  nullBranches: NullBranches;
  /** The most implementations an interface may have and still be expanded into an inline fragment per type. */
  maxImplementations: number;
  /** Characters an argument example may take in a description before it is left out. */
  maxExampleChars: number;
}

/** The defaults for {@link ToolSettings}. */
export const TOOL_DEFAULTS: Readonly<ToolSettings> = Object.freeze({
  selectionDepth: 2,
  exampleDepth: 3,
  nullBranches: NullBranches.Always,
  maxImplementations: 8,
  maxExampleChars: 300,
});

/** Limits on a tool result. */
export interface ResultSettings {
  /** Characters a tool result may hold before it is truncated. */
  maxChars: number;
  /** Characters kept free for the note that says what a truncated result left out. */
  omittedNoteRoom: number;
  /**
   * Whether a tool registers its result envelope as an output schema and answers with `structuredContent`. Off,
   * because it changes what every client receives.
   */
  structuredContent: boolean;
}

/** The defaults for {@link ResultSettings}. */
export const RESULT_DEFAULTS: Readonly<ResultSettings> = Object.freeze({
  maxChars: 50_000,
  omittedNoteRoom: 300,
  structuredContent: false,
});

/** How the `search` meta tool ranks and writes its answers. */
export interface SearchSettings {
  /** Answer lines returned when the caller gives no limit: on the benchmark, 15 or 20 found no more than 10. */
  limit: number;
  /** How much a match in each part of a member counts. */
  fieldBoosts: Readonly<{ name: number; out: number; parent: number; args: number; desc: number }>;
  /** Levels of nested input objects whose fields are credited to the field that takes them. */
  nestedInputDepth: number;
  /** Ranked hits grouped into answers; later hits rarely start a useful one. */
  groupedHits: number;
  /** Weight of each hit after the first in a group. */
  laterHitWeight: number;
  /** Weight of a group's score when it is folded into the group of the field that reaches it. */
  foldedWeight: number;
  /** Score lost per level an answer's field is below a root. */
  depthPenalty: number;
  /** Matched members named on one answer line. */
  evidencePerLine: number;
  /** Answers, from the top, that carry an example document. */
  examplesPerAnswer: number;
  /** Arguments named on one answer line. */
  argumentsPerLine: number;
  /** Matched arguments an example document passes. */
  matchedArguments: number;
  /** Leaves an example selects beside the matched ones. */
  extraLeaves: number;
}

/** The defaults for {@link SearchSettings}. */
export const SEARCH_DEFAULTS: Readonly<SearchSettings> = Object.freeze({
  limit: 10,
  fieldBoosts: Object.freeze({ name: 4, out: 2, parent: 1.5, args: 1.5, desc: 1 }),
  nestedInputDepth: 1,
  groupedHits: 40,
  laterHitWeight: 0.5,
  foldedWeight: 0.8,
  depthPenalty: 0.15,
  evidencePerLine: 4,
  examplesPerAnswer: 5,
  argumentsPerLine: 3,
  matchedArguments: 2,
  extraLeaves: 2,
});

/** The meta tools' naming, mutation switch and the limits on what `introspect` and errors print. */
export interface MetaToolSettings {
  /** Put before each meta tool's name. */
  prefix: string;
  /** Whether `execute` runs mutations. */
  allowMutations: boolean;
  /** Characters kept free for the note that says which types an answer left out. */
  omittedNoteRoom: number;
  /** Left-out type names the note lists before it says how many more. */
  omittedNamesShown: number;
  /** Leading letters a suggested name must share with the name given, when it does not contain it. */
  suggestPrefix: number;
  /** Names a suggestion lists at most. */
  maxSuggestions: number;
}

/** The defaults for {@link MetaToolSettings}. */
export const META_DEFAULTS: Readonly<MetaToolSettings> = Object.freeze({
  prefix: 'graphql_',
  allowMutations: true,
  omittedNoteRoom: 600,
  omittedNamesShown: 20,
  suggestPrefix: 3,
  maxSuggestions: 3,
});

/** How the MCP server describes itself. */
export interface ServerSettings {
  /** The server name sent in the handshake. */
  name: string;
}

/** The defaults for {@link ServerSettings}. */
export const SERVER_DEFAULTS: Readonly<ServerSettings> = Object.freeze({ name: 'graphql-mcp-server' });

/** Calls to a remote GraphQL endpoint: tool calls through the HTTP executor, and introspection by `loadSchema`. */
export interface UpstreamSettings {
  /** Seconds a request may take before it is abandoned. */
  timeoutSeconds: number;
}

/** The defaults for {@link UpstreamSettings}. */
export const UPSTREAM_DEFAULTS: Readonly<UpstreamSettings> = Object.freeze({ timeoutSeconds: 30 });

/** The `graphql-mcp` command. */
export interface CliSettings {
  /** The port the HTTP transport listens on. */
  port: number;
  /** The interface the HTTP transport listens on: this machine only. */
  host: string;
  /** Seconds a stop may take before the command gives up on it. */
  stopTimeoutSeconds: number;
}

/** The defaults for {@link CliSettings}. */
export const CLI_DEFAULTS: Readonly<CliSettings> = Object.freeze({
  port: 3000,
  host: '127.0.0.1',
  stopTimeoutSeconds: 10,
});
