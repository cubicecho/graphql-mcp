/**
 * graphql-mcp — turn a GraphQL schema into an MCP server.
 *
 * Every `Query` and `Mutation` root field of a `GraphQLSchema` becomes a Model Context Protocol tool, described from
 * the SDL. Mount the returned HTTP handler beside your GraphQL server, or run it as its own process and forward to a
 * remote endpoint.
 *
 * The source is grouped into `core` (shared types, defaults, errors), `input` (the arguments a tool takes), `output` (what a tool
 * returns), `catalog` (which tools exist and what each says), `runtime` (registering tools and running calls) and
 * `transport` (serving over HTTP). Serving and protocol extensions come from `@cubicecho/mcp-host`.
 *
 * @example
 * ```ts
 * import express from 'express';
 * import { createHttpHandler } from '@cubicecho/graphql-mcp';
 * import { schema } from './schema.js';
 *
 * const app = express();
 * app.use(express.json());
 * app.all('/mcp', createHttpHandler({ schema })); // beside app.post('/graphql', …)
 * app.listen(4000);
 * ```
 *
 * @packageDocumentation
 */

export type { SchemaExtension } from './catalog/extend.ts';
export { extendSchemaForMcp, stripRootTypes } from './catalog/extend.ts';
export type { BuiltOperation } from './catalog/operation.ts';
export { buildOperation } from './catalog/operation.ts';
export type {
  BuildOperationToolsOptions,
  OperationSource,
  OperationsInput,
} from './catalog/operations.ts';
export { buildOperationTools } from './catalog/operations.ts';
export type { RuleMatcher } from './catalog/rules.ts';
export { compileRules } from './catalog/rules.ts';
export type { FieldUse, SearchHit, SearchIndex } from './catalog/search-index.ts';
export { buildSearchIndex, SearchHitKind } from './catalog/search-index.ts';
export type {
  ArgMapper,
  BuildToolsOptions,
  ExampleDepth,
  McpFieldExtensions,
  NullBranchesOption,
  SelectionDepth,
  ToolDescriptor,
} from './catalog/tools.ts';
export { applyNameCase, buildTools, MutationHints, NameCase } from './catalog/tools.ts';
export type {
  CliSettings,
  MetaToolSettings,
  ResultSettings,
  SearchSettings,
  ServerSettings,
  ToolSettings,
  UpstreamSettings,
} from './core/defaults.ts';
export {
  CLI_DEFAULTS,
  META_DEFAULTS,
  RESULT_DEFAULTS,
  SEARCH_DEFAULTS,
  SERVER_DEFAULTS,
  TOOL_DEFAULTS,
  UPSTREAM_DEFAULTS,
} from './core/defaults.ts';
export type {
  AnyGraphQLField,
  GraphqlError,
  GraphqlExecutor,
  GraphqlRequest,
  GraphqlResult,
  ToolAnnotations,
} from './core/types.ts';
export { NullBranches, OperationKind } from './core/types.ts';
export { VERSION } from './core/version.ts';
export type { AnyZodType, ZodShape } from './core/zod-compat.ts';
export type {
  InputFieldFilter,
  NullBranchesByParent,
  NullBranchesByType,
  NullBranchesSetting,
  ScalarMap,
  ScalarMapping,
  ScalarResolver,
  ZodShapeOptions,
} from './input/zod-schema.ts';
export { argsToZodShape } from './input/zod-schema.ts';
export { buildOutputSchema } from './output/output-schema.ts';
export type { Pagination } from './output/pagination.ts';
export { detectPagination, PaginationStyle, paginationHint } from './output/pagination.ts';
export type { ExecutorRequest } from './output/result.ts';
export { clamp, runExecutor, text, toCallToolResult, toStructuredResult } from './output/result.ts';
export { deepNullable, resultEnvelopeSchema } from './output/result-schema.ts';
export { buildSelectionSet } from './output/selection.ts';
export type { HttpExecutorOptions, LocalExecutorOptions } from './runtime/executor.ts';
export { createHttpExecutor, createLocalExecutor } from './runtime/executor.ts';
export {
  /**
   * `extensions.code` on an argument-validation error. Exported so a custom tool
   * can answer a bad call with the same code the generated ones do — a client
   * that branches on it should not have to know which kind of tool it called.
   */
  BAD_INPUT,
  /** `extensions.code` on a failure caused by the server's own configuration. */
  BAD_TOOL_CONFIG,
  /** The `extensions.code` values on the errors this package raises, for a custom tool to answer with. */
  ErrorCode,
} from './runtime/handlers.ts';
export type { LoadSchemaOptions } from './runtime/load-schema.ts';
export { loadSchema } from './runtime/load-schema.ts';
export type { MetaToolDeps, MetaToolName, MetaToolsOptions } from './runtime/meta.ts';
export { buildMetaTools } from './runtime/meta.ts';
export type {
  ContextFactory,
  CreateMcpServerOptions,
  CustomTool,
  RegisterGraphqlToolsOptions,
  ScopeForRequest,
  ServerDecorator,
  ServerFactory,
  ServerRequestScope,
  ToolHandler,
  ToolSelection,
} from './runtime/server.ts';
export {
  createMcpServer,
  createMcpServerFactory,
  createServerFactory,
  registerGraphqlTools,
} from './runtime/server.ts';
export type { FetchHandlerOptions, McpFetchHandler } from './transport/fetch.ts';
export { createFetchHandler } from './transport/fetch.ts';
export type { HttpHandlerOptions, McpHttpHandler, McpHttpRequest } from './transport/http.ts';
export { createHttpHandler } from './transport/http.ts';
export type { HttpSettings } from './transport/http-settings.ts';
export type { ServerForRequest, ToolsForRequest } from './transport/request-server.ts';
