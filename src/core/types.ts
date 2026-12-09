/**
 * Core shared types and the closed sets of values they name. No internal dependencies.
 *
 * The central abstraction is {@link GraphqlExecutor}: the single seam between a
 * generated MCP tool and "where GraphQL actually runs". The default executor
 * (`createLocalExecutor`) runs the operation against the in-process schema, but
 * a tool never knows the difference — swap in `createHttpExecutor` to forward to
 * a separate GraphQL server running side-by-side instead.
 */

import type { GraphQLField } from 'graphql';

/**
 * A field of any schema, whatever its resolvers' source and context types: this package reads fields, never
 * resolves them.
 */
// biome-ignore lint/suspicious/noExplicitAny: resolver source and context types are the schema author's, not ours
export type AnyGraphQLField = GraphQLField<any, any>;

/** Whether a root field originates from the schema's `Query` or `Mutation` type. */
export const OperationKind = {
  Query: 'query',
  Mutation: 'mutation',
  /** @deprecated Use `OperationKind.Query`; removed in the next major. */
  query: 'query',
  /** @deprecated Use `OperationKind.Mutation`; removed in the next major. */
  mutation: 'mutation',
} as const;
export type OperationKind = (typeof OperationKind)[keyof typeof OperationKind];

/** A single GraphQL error, mirroring the spec's error shape. */
export interface GraphqlError {
  /** What went wrong, for a person or a model to read. */
  message: string;
  /** The response path of the field that failed, when one did. */
  path?: ReadonlyArray<string | number>;
  // biome-ignore lint/suspicious/noExplicitAny: GraphQL errors carry arbitrary extensions
  [key: string]: any;
}

/** A GraphQL execution result, mirroring the spec's `{ data, errors }` envelope. */
export interface GraphqlResult {
  /** The fields that resolved; `null` when execution could not start. */
  data?: Record<string, unknown> | null;
  /** Errors from parsing, validation or resolvers. */
  errors?: ReadonlyArray<GraphqlError>;
}

/** A GraphQL request as produced from a tool call: a document plus its variables. */
export interface GraphqlRequest {
  /** The operation document — a `query`/`mutation` string. */
  query: string;
  /** Variables keyed by the root field's argument names. */
  variables: Record<string, unknown>;
  /**
   * The operation name in the document. Generated tools always set it (to the
   * root-field name — not the tool name). It is optional because a hand-written
   * document, such as one passed to the `execute` meta tool, may define a single
   * anonymous operation; omitting it means "run the document's only operation".
   */
  operationName?: string;
  /**
   * Per-call context, opaque to the tool layer. Forwarded as the GraphQL
   * `contextValue` (local executor) or used to derive request headers (HTTP
   * executor). Typically derived from the MCP request via the `context` option.
   */
  context?: unknown;
  /** Aborts the call, for instance when the agent cancels the tool call. An executor that can stop should. */
  signal?: AbortSignal;
}

/**
 * Runs a GraphQL operation and returns its `{ data, errors }` result.
 *
 * This is the one place the library is decoupled from execution: implement it
 * (or use {@link createLocalExecutor} / {@link createHttpExecutor}) to run tools
 * against an in-process schema, a remote endpoint, or anything else.
 */
export type GraphqlExecutor = (request: GraphqlRequest) => Promise<GraphqlResult>;

/**
 * MCP tool behaviour hints. Mirrors the SDK's `ToolAnnotations` (kept local so
 * the type helpers don't depend on SDK internals); all fields are optional.
 */
export interface ToolAnnotations {
  /** A display name for the tool. */
  title?: string;
  /** The tool changes nothing. */
  readOnlyHint?: boolean;
  /** The tool may delete or overwrite data; meaningful only when it is not read-only. */
  destructiveHint?: boolean;
  /** Calling it again with the same arguments changes nothing more; meaningful only when it is not read-only. */
  idempotentHint?: boolean;
  /** The tool reaches entities outside a closed set, such as the web. */
  openWorldHint?: boolean;
}

/**
 * How a nullable *input position* is rendered — an argument, or a field of an
 * input object.
 *
 * - `'always'` (default) — a nullable position accepts an explicit `null` as
 *   well as being absent, so it renders an explicit null branch
 *   (`anyOf: [T, {type: 'null'}]`, or `type: [X, 'null']` for a scalar) on top
 *   of being left out of `required`.
 * - `'never'` — a nullable position is merely optional. `required` already says
 *   it may be absent, so the shape is not lost; what *is* lost is the ability to
 *   send an explicit `null`.
 *
 * The choice is a real trade, which is why it is an option rather than a fix.
 * See `ZodShapeOptions.nullBranches`.
 */
export const NullBranches = {
  Always: 'always',
  Never: 'never',
  /** @deprecated Use `NullBranches.Always`; removed in the next major. */
  always: 'always',
  /** @deprecated Use `NullBranches.Never`; removed in the next major. */
  never: 'never',
} as const;
export type NullBranches = (typeof NullBranches)[keyof typeof NullBranches];
