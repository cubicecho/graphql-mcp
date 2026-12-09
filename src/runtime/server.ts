/**
 * Wires schema-derived {@link ToolDescriptor}s onto an `McpServer`, binding each to a {@link GraphqlExecutor}, and lets
 * callers register custom tools that add to the generated ones or override them by name.
 *
 * Everything derived from the schema is built once, by {@link prepareServer}. Registering it on a server is then
 * cheap, which matters because the SDK serves HTTP with a fresh server per request. {@link createServerFactory} mints
 * plain servers from it; {@link createMcpServerFactory} gives `@cubicecho/mcp-host` a factory, which is how
 * extensions get installed and how both protocol eras are served.
 *
 * A descriptor's {@link ToolDescriptor.outputSchema} is registered with the SDK only under the `structuredContent`
 * option, because a registered schema obliges every non-error result to carry matching `structuredContent`. So it is
 * registered as the whole result envelope, an object even for a list field, with `data` deep-nullable, since a partial
 * result is validated and may hold `null` anywhere (`output/result-schema.ts`).
 */

import {
  type CallToolResult,
  createMcpServer as createHostServer,
  type McpExtension,
  type McpRequestContext,
  McpServer,
  type McpServerFactory,
  type ServerContext,
} from '@cubicecho/mcp-host';
import type { GraphQLSchema } from 'graphql';
import { z } from 'zod';
import { extendSchemaForMcp, type SchemaExtension } from '../catalog/extend.ts';
import { buildOperationTools, type OperationsInput } from '../catalog/operations.ts';
import { buildSearchIndex, type SearchIndex } from '../catalog/search-index.ts';
import { type BuildToolsOptions, buildTools, type ToolDescriptor } from '../catalog/tools.ts';
import { META_DEFAULTS, RESULT_DEFAULTS, SERVER_DEFAULTS } from '../core/defaults.ts';
import { messageOf, packageError } from '../core/errors.ts';
import type { GraphqlExecutor, ToolAnnotations } from '../core/types.ts';
import { isRecord } from '../core/values.ts';
import { VERSION } from '../core/version.ts';
import type { AnyZodType, ZodShape } from '../core/zod-compat.ts';
import { gatedInput } from '../input/gated-input.ts';
import { runWithContext, toCallToolResult, toStructuredResult } from '../output/result.ts';
import { resultEnvelopeSchema } from '../output/result-schema.ts';
import { createLocalExecutor } from './executor.ts';
import { checkArguments, ErrorCode } from './handlers.ts';
import { buildMetaTools, type MetaToolsOptions } from './meta.ts';

/**
 * The handler signature for a custom tool: the parsed arguments, and the SDK's per-request context (`ctx.http?.authInfo`,
 * `ctx.mcpReq.signal`), typed `unknown` so a handler written against SDK 1's `extra` still compiles.
 */
export type ToolHandler = (args: Record<string, unknown>, extra: unknown) => CallToolResult | Promise<CallToolResult>;

/**
 * A user-supplied tool. If its `name` matches a generated tool, it replaces that
 * tool; otherwise it's added. Omit `inputSchema` for a no-argument tool.
 */
export interface CustomTool {
  /** The tool's name; a generated tool with this name is replaced. */
  name: string;
  /** A display name for the tool. */
  title?: string;
  /** What the tool does, written for the model that picks it. */
  description: string;
  /** The arguments, as a Zod shape; leave it out for a tool that takes none. */
  inputSchema?: ZodShape;
  /** Behaviour hints such as `readOnlyHint`. */
  annotations?: ToolAnnotations;
  /**
   * What the result's `data` holds, as a Zod schema. Under the `structuredContent` option it is registered inside the
   * result envelope, so the handler must then answer with `structuredContent`, as {@link toStructuredResult} does.
   * Ignored without the option, and a tool without one registers no output schema.
   */
  outputSchema?: AnyZodType;
  /** Answers a call with the validated arguments and the SDK's per-request context. */
  handler: ToolHandler;
}

/** Derives the per-call GraphQL context from the SDK's per-request context (`ServerContext`). */
export type ContextFactory = (extra: unknown) => unknown | Promise<unknown>;

/**
 * Where each call's GraphQL context comes from: a fixed value or a factory. Give at most one; both is refused when the
 * server or tools are built, and neither leaves the context `undefined`.
 */
export interface ContextSource {
  /** A fixed GraphQL context, the same for every call. A function here is the context itself and is never called. */
  contextValue?: unknown;
  /**
   * Derives each call's GraphQL context from the SDK's per-request context, which carries `http.authInfo` under HTTP
   * transport. Use it to derive auth context per call.
   */
  contextFactory?: ContextFactory;
}

/**
 * A hook run on each freshly minted server, after every generated, meta and custom tool is registered and before the
 * server is connected, for what this package does not generate, such as `registerPrompt` and `registerResource`.
 *
 * Synchronous by design: see {@link CreateMcpServerOptions.decorateServer}.
 */
export type ServerDecorator = (server: McpServer) => void;

/** Options for {@link createMcpServer} / {@link createServerFactory}. */
export interface CreateMcpServerOptions extends BuildToolsOptions, ContextSource {
  /** The GraphQL schema to expose. */
  schema: GraphQLSchema;
  /**
   * MCP server name advertised to clients.
   *
   * @defaultValue `SERVER_DEFAULTS.name`
   */
  name?: string;
  /**
   * MCP server version advertised to clients.
   *
   * @defaultValue this package's version
   */
  version?: string;
  /**
   * Where tool operations run. Swap in {@link createHttpExecutor} to forward to a separate server.
   *
   * @defaultValue {@link createLocalExecutor} against `schema`
   */
  executor?: GraphqlExecutor;
  /** Custom tools to add or override generated (and meta) ones by name. */
  tools?: CustomTool[];
  /**
   * Hand-written GraphQL documents to expose as tools ({@link buildOperationTools}), each replacing any generated tool
   * of the same name.
   *
   * Takes documents, never paths, because a top-level `node:fs` import would make this package unloadable on a fetch
   * runtime, so on Node read each file into a `Source`, which puts the file name into every boot-time error:
   *
   * ```ts
   * operations: globSync('mcp/*.graphql').map(
   *   (path) => new Source(readFileSync(path, 'utf8'), path),
   * ),
   * ```
   *
   * Documents validate against the extended schema, so an operation may select an MCP-only field. `nameCase`,
   * `scalars`, `mutationHints` and `inputField` carry over, as do `nullBranches` and `exampleDepth` unless given as a
   * callback that takes a `GraphQLField`, and the options that project a schema (`include`, `exclude`, `filter`,
   * `selectionDepth`, `toolName`, `extensions.mcp`) do not apply.
   */
  operations?: OperationsInput;
  /**
   * Runs against each server this factory mints, before it is connected, so you can call what this package does not
   * generate, such as `registerPrompt` and `registerResource`.
   *
   * It must be synchronous, and a hook that returns a promise is refused, because {@link createServerFactory} returns
   * the server synchronously and the SDK cannot register capabilities once it is connected. Do async work before
   * building the factory and close over the result. Prefer the {@link CreateMcpServerOptions.tools} option for tools,
   * since a tool registered here gets the SDK's bare-text validation error instead of this package's JSON envelope.
   */
  decorateServer?: ServerDecorator;
  /**
   * Character budget for a tool result before it is truncated (with a note
   * saying how much was cut). Guards an agent's context against a field that
   * returns a large collection. Also the default for {@link MetaToolsOptions.maxChars}.
   *
   * @defaultValue `RESULT_DEFAULTS.maxChars`
   */
  maxChars?: number;
  /**
   * Expose the schema-exploration tools ({@link buildMetaTools}) — `introspect`,
   * `search`, `validate`, `execute` — for schemas too large to project one tool
   * per field. `true` enables all four with defaults; pass an object to choose
   * which, rename them, or restrict what `execute` may call.
   *
   * `execute` inherits this server's `include`/`exclude`/`filter`/`includeMutations`
   * by default, and refuses fields marked `extensions.mcp.hidden`, so a hand-written
   * document can't reach past the generated tool surface. Combine with `includeQueries: false, includeMutations: false` to
   * expose *only* the meta tools.
   */
  metaTools?: boolean | MetaToolsOptions;
  /**
   * MCP-only schema additions ({@link extendSchemaForMcp}) merged before tool
   * generation. The extended schema is used both for building tools and for the
   * default local executor. If you supply a custom `executor` (e.g.
   * `createHttpExecutor`), it must be able to resolve the extended fields — a
   * remote GraphQL endpoint will not know them.
   */
  extend?: SchemaExtension;
  /**
   * Protocol extensions to install (`@cubicecho/mcp-host`'s `McpExtension`): a spec extension such as
   * `io.modelcontextprotocol/tasks`, or one of your own. Installed by {@link createMcpServerFactory} and the HTTP and
   * fetch handlers; {@link createServerFactory} mints plain servers and refuses this option.
   */
  extensions?: readonly McpExtension[];
  /**
   * Registers each generated and operation tool's result envelope as its output schema, and answers every call that is
   * not an error with that envelope as `structuredContent` beside the text body. `data` is deep-nullable in the
   * registered schema, because a partial result may hold `null` anywhere. A custom tool takes part only when it
   * declares an {@link CustomTool.outputSchema}; the meta tools never do.
   *
   * @defaultValue `RESULT_DEFAULTS.structuredContent`
   */
  structuredContent?: boolean;
}

/**
 * Builds a single `McpServer` with all generated and custom tools registered.
 *
 * For HTTP, prefer {@link createHttpHandler}; for stdio, `serveStdio(createMcpServerFactory(options))` from
 * `@cubicecho/mcp-host/stdio`, which serves both protocol eras. Use this for a transport you connect yourself.
 *
 * @param options - Schema, executor, context, and tool options.
 * @returns The server, with its tools registered and not yet connected to a transport.
 */
export function createMcpServer(options: CreateMcpServerOptions): McpServer {
  return createServerFactory(options)();
}

/**
 * Which of a factory's tools one server offers, by **tool name** — the final name `tools/list` shows, after casing,
 * `toolName` and every override — so it reaches generated, operation, meta and custom tools alike, which the
 * field-name `include`/`exclude` options cannot. A tool left out is not registered, so a call to it is answered as
 * one to a tool that does not exist. This narrows what is listed, not what is allowed: permissions belong on the
 * schema, where `/graphql` meets them too.
 */
export interface ToolSelection {
  /** The tools to offer. Omitted offers every tool; present but empty offers none, so a built allow-list fails closed. */
  include?: Iterable<string>;
  /** Tools to leave out, applied after `include`. A name that is no tool here is ignored. */
  exclude?: Iterable<string>;
}

/**
 * A factory minting fresh `McpServer`s. The scope's `contextValue` or `contextFactory` overrides the options' context,
 * and its `selection` narrows the tools the server offers.
 */
export type ServerFactory = (scope?: ServerRequestScope) => McpServer;

/**
 * Builds the tool descriptors once and returns a factory that mints a fresh `McpServer` (with those tools registered)
 * on each call. The factory accepts an optional {@link ServerRequestScope}, so a caller can supply request-derived
 * context and a caller-dependent tool set without rebuilding the descriptors.
 *
 * @param options - Schema, executor, context, and tool options.
 * @returns A {@link ServerFactory}, which throws when its scope gives both `contextValue` and `contextFactory`.
 * @throws When `extensions` is given: a plain server has no way to install them. Use {@link createMcpServerFactory}.
 *   Also when both `contextValue` and `contextFactory` are given.
 */
export function createServerFactory(options: CreateMcpServerOptions): ServerFactory {
  const hasExtensions = (options.extensions?.length ?? 0) > 0;
  if (hasExtensions) {
    throw packageError(
      'createServerFactory mints plain servers and cannot install extensions. Use createMcpServerFactory, or ' +
        'createHttpHandler / createFetchHandler, which install them.',
    );
  }
  const prepared = prepareServer(options);
  return (scope) => {
    const server = new McpServer(prepared.info);
    populate(server, prepared, scope);
    return server;
  };
}

/**
 * What one server's tools are chosen and run with, for one request or connection. A `contextValue` or
 * `contextFactory` here overrides the options' own for every call this server answers.
 */
export interface ServerRequestScope extends ContextSource {
  /** Narrows the tools the server offers. */
  selection?: ToolSelection;
}

/**
 * Chooses a server's context and tools from what the SDK knows about the request it is built for.
 *
 * @param request - The protocol era, `authInfo`, and the web `Request` when served over HTTP.
 * @returns The scope, or `undefined` for the options' own context and every tool.
 */
export type ScopeForRequest = (
  request: McpRequestContext,
) => ServerRequestScope | undefined | Promise<ServerRequestScope | undefined>;

/**
 * Builds the tool descriptors once and returns an `@cubicecho/mcp-host` server factory: one fresh server per HTTP
 * request or stdio connection, with `extensions` installed, serving both protocol eras.
 *
 * ```ts
 * import { serveStdio } from '@cubicecho/mcp-host/stdio';
 * serveStdio(createMcpServerFactory({ schema }));
 * ```
 *
 * @param options - Schema, executor, context, tool options and extensions.
 * @param [scopeFor] - Chooses each server's context and tools; omitted, every server gets the options' context and
 *   every tool.
 * @returns A factory for `serveStdio` or `createMcpHttpHandler`.
 * @throws When both `contextValue` and `contextFactory` are given; a scope giving both fails that request's server.
 */
export function createMcpServerFactory(options: CreateMcpServerOptions, scopeFor?: ScopeForRequest): McpServerFactory {
  const prepared = prepareServer(options);
  return createHostServer({
    ...prepared.info,
    extensions: options.extensions,
    register: async (server, request) => {
      populate(server, prepared, await scopeFor?.(request));
    },
  });
}

/** Everything derived from the options once, before any server exists. */
interface PreparedServer {
  info: { name: string; version: string };
  schema: GraphQLSchema;
  descriptors: ToolDescriptor[];
  executor: GraphqlExecutor;
  customTools: CustomTool[];
  maxChars: number;
  structuredContent: boolean;
  metaOptions: MetaToolsOptions | null;
  /** Built once and shared by every server; building it costs ten times a search. */
  searchIndex: SearchIndex | undefined;
  decorateServer: ServerDecorator | undefined;
  /** Resolves each call's context from the options, unless a server's scope gives its own. */
  resolveContext: ResolveContext;
}

/**
 * Builds what every server shares: the extended schema, the descriptors and the executor.
 *
 * @param options - The server options.
 * @returns The prepared state.
 */
function prepareServer(options: CreateMcpServerOptions): PreparedServer {
  const resolveContext = contextResolverOf(options) ?? NO_CONTEXT;
  const schema = options.extend ? extendSchemaForMcp(options.schema, options.extend) : options.schema;
  // Meta tools default to the surface the generated tools expose, so `execute` cannot reach past it.
  const metaOptions: MetaToolsOptions | null = options.metaTools
    ? {
        ...(typeof options.metaTools === 'object' ? options.metaTools : {}),
        include: pickMeta(options, 'include') ?? options.include,
        exclude: pickMeta(options, 'exclude') ?? options.exclude,
        filter: pickMeta(options, 'filter') ?? options.filter,
        allowMutations: pickMeta(options, 'allowMutations') ?? options.includeMutations ?? META_DEFAULTS.allowMutations,
        maxChars: pickMeta(options, 'maxChars') ?? options.maxChars,
      }
    : null;
  return {
    info: { name: options.name ?? SERVER_DEFAULTS.name, version: options.version ?? VERSION },
    schema,
    descriptors: withOperations(schema, buildTools(schema, options), options),
    executor: options.executor ?? createLocalExecutor(schema),
    customTools: options.tools ?? [],
    maxChars: options.maxChars ?? RESULT_DEFAULTS.maxChars,
    structuredContent: options.structuredContent ?? RESULT_DEFAULTS.structuredContent,
    metaOptions,
    searchIndex:
      metaOptions && (metaOptions.tools ?? ['search']).includes('search') ? buildSearchIndex(schema) : undefined,
    decorateServer: options.decorateServer,
    resolveContext,
  };
}

/**
 * Registers every offered tool on a fresh server, then runs the `decorateServer` hook.
 *
 * @param server - The server, not yet connected.
 * @param prepared - What {@link prepareServer} built.
 * @param [scope] - This server's context, overriding the options' own, and the tools it offers.
 * @throws When the scope gives both `contextValue` and `contextFactory`.
 */
function populate(server: McpServer, prepared: PreparedServer, scope?: ServerRequestScope): void {
  const { schema, descriptors, executor, customTools, maxChars, structuredContent, metaOptions, searchIndex } =
    prepared;
  const resolveContext = (scope && contextResolverOf(scope)) ?? prepared.resolveContext;
  const offers = offeredBy(scope?.selection);
  // Built per server: `execute` closes over this server's GraphQL context.
  const metaTools = metaOptions
    ? buildMetaTools(
        { schema, executor, searchIndex, resolveContext: async (extra) => resolveContext(extra) },
        metaOptions,
      )
    : [];
  // Later wins by name: user `tools` override meta tools, both override generated ones.
  const byName = new Map<string, CustomTool>();
  for (const tool of [...metaTools, ...customTools]) {
    byName.set(tool.name, tool);
  }
  for (const descriptor of descriptors) {
    const isReplacedOrNotOffered = byName.has(descriptor.name) || !offers(descriptor.name);
    if (isReplacedOrNotOffered) {
      continue;
    }
    registerGeneratedTool(server, {
      descriptor,
      input: strictInput(descriptor.inputSchema),
      executor,
      resolveContext,
      maxChars,
      structuredContent,
    });
  }
  for (const tool of byName.values()) {
    if (offers(tool.name)) {
      registerCustomTool(server, tool, maxChars, structuredContent);
    }
  }
  runServerDecorator(server, prepared.decorateServer);
}

/**
 * Turns a {@link ToolSelection} into a test on a tool name.
 *
 * @param selection - The selection a server was minted with, or `undefined` for every tool.
 * @returns A predicate that is true for each tool the server should offer.
 */
function offeredBy(selection: ToolSelection | undefined): (name: string) => boolean {
  const include = selection?.include === undefined ? undefined : new Set(selection.include);
  const exclude = new Set(selection?.exclude ?? []);
  return (name) => (include === undefined || include.has(name)) && !exclude.has(name);
}

/**
 * Folds any hand-written `operations` in over the generated descriptors.
 *
 * An operation replaces a generated tool of the same name and **keeps its
 * slot**, because `Map.set` on an existing key does not reorder: swapping one
 * tool's implementation should not shuffle the listing an agent may already
 * have read. Meta and custom tools still win over both, which is handled where
 * they are registered — final precedence is
 * `generated < operations < meta < tools`.
 *
 * Only the plain forms of the shared options carry over: a `selectionDepth`- or
 * `nullBranches`-style callback is handed a `GraphQLField`, and an operation
 * has none to hand it.
 *
 * @param schema - The extended schema the operations are validated against.
 * @param generated - The descriptors built from the schema, in listing order.
 * @param options - The server options, read for `operations` and the settings that carry over.
 * @returns The descriptors with each operation added or swapped in, or `generated` itself when there are none.
 */
function withOperations(
  schema: GraphQLSchema,
  generated: ToolDescriptor[],
  options: CreateMcpServerOptions,
): ToolDescriptor[] {
  if (!options.operations) {
    return generated;
  }
  const curated = buildOperationTools(schema, options.operations, {
    nameCase: options.nameCase,
    scalars: options.scalars,
    // A `{ byType }` or `{ byParent }` object is keyed on input types, so it carries over. A per-field callback is
    // dropped: an operation has no root field to hand it.
    nullBranches: typeof options.nullBranches === 'function' ? undefined : options.nullBranches,
    // Carries over whole: it is already a pure function of the input type, so
    // it has nothing to say about the root field an operation lacks.
    inputField: options.inputField,
    mutationHints: options.mutationHints,
    exampleDepth: typeof options.exampleDepth === 'function' ? undefined : options.exampleDepth,
  });
  const byName = new Map(generated.map((descriptor) => [descriptor.name, descriptor]));
  for (const descriptor of curated) {
    byName.set(descriptor.name, descriptor);
  }
  return [...byName.values()];
}

/**
 * Reads a key off the `metaTools` object form (absent for the `true` form).
 *
 * @typeParam K - The meta tool option being read.
 * @param options - The server options that hold `metaTools`.
 * @param key - The meta tool option to read.
 * @returns The value, or `undefined` when `metaTools` is not an object or does not set the key.
 */
function pickMeta<K extends keyof MetaToolsOptions>(
  options: CreateMcpServerOptions,
  key: K,
): MetaToolsOptions[K] | undefined {
  return typeof options.metaTools === 'object' ? options.metaTools[key] : undefined;
}

/**
 * Runs the `decorateServer` hook, reporting the two ways it can be wrong.
 *
 * A hook is run once per minted server, so under the HTTP handler a throwing one fails every request, not one, and
 * the wrapped message says so.
 *
 * `(server) => void` structurally accepts an `async` function, and a server is
 * returned (and connected) without waiting for it, so an awaited registration would land after the client had listed
 * what the server offers.
 *
 * @param server - The freshly minted server, not yet connected.
 * @param hook - The `decorateServer` option, or `undefined` when the caller gave none.
 */
function runServerDecorator(server: McpServer, hook: ServerDecorator | undefined): void {
  if (!hook) {
    return;
  }
  let result: unknown;
  try {
    result = hook(server);
  } catch (cause) {
    throw packageError(
      'the decorateServer hook threw while preparing a server. It runs on every ' +
        'server this factory mints, so the HTTP handler will fail every request until it ' +
        'is fixed.',
      { cause },
    );
  }
  // The hook is typed `void`; this reads what an async one actually returned.
  const returnedPromise = isRecord(result) && typeof result.then === 'function';
  if (returnedPromise) {
    throw packageError(
      'decorateServer must be synchronous. The server is returned as soon as the hook does, so anything ' +
        'registered after an await would be missing from what the client was told the server offers. Do the async ' +
        'work before creating the factory and close over the result.',
    );
  }
}

/** What {@link registerGraphqlTools} registers and what the tools run against. */
export interface RegisterGraphqlToolsOptions extends ContextSource {
  /** The tools to register, from `buildTools` or `buildOperationTools`. */
  descriptors: ReadonlyArray<ToolDescriptor>;
  /** Where the tools' operations run. */
  executor: GraphqlExecutor;
  /**
   * Characters a result may hold before it is truncated.
   *
   * @defaultValue `RESULT_DEFAULTS.maxChars`
   */
  maxChars?: number;
  /**
   * Registers each tool's result envelope as its output schema and answers with `structuredContent`, as
   * {@link CreateMcpServerOptions.structuredContent} does.
   *
   * @defaultValue `RESULT_DEFAULTS.structuredContent`
   */
  structuredContent?: boolean;
}

/**
 * Registers schema-derived descriptors on an existing server, binding each to the executor. This is the building
 * block behind {@link createMcpServer}; use it when you manage the `McpServer` lifecycle yourself.
 *
 * @param server - The MCP server to register tools on.
 * @param options - The descriptors, the executor they run against, and the optional context and result budget.
 * @throws When both `contextValue` and `contextFactory` are given.
 */
export function registerGraphqlTools(server: McpServer, options: RegisterGraphqlToolsOptions): void {
  const {
    descriptors,
    executor,
    maxChars = RESULT_DEFAULTS.maxChars,
    structuredContent = RESULT_DEFAULTS.structuredContent,
  } = options;
  const resolveContext = contextResolverOf(options) ?? NO_CONTEXT;
  for (const descriptor of descriptors) {
    registerGeneratedTool(server, {
      descriptor,
      input: strictInput(descriptor.inputSchema),
      executor,
      resolveContext,
      maxChars,
      structuredContent,
    });
  }
}

/** One generated tool and what its handler runs against. */
interface GeneratedTool {
  descriptor: ToolDescriptor;
  /** The descriptor's input shape, made strict. */
  input: AnyZodType;
  executor: GraphqlExecutor;
  resolveContext: ResolveContext;
  maxChars: number;
  /** Whether the tool registers its envelope as an output schema and answers with `structuredContent`. */
  structuredContent: boolean;
}

/**
 * Registers one generated tool on a server, with a handler that checks its arguments and runs its operation through
 * the executor.
 *
 * @param server - The MCP server to register the tool on.
 * @param tool - The descriptor with its strict input schema, executor, context and result budget.
 */
function registerGeneratedTool(
  server: McpServer,
  { descriptor, input, executor, resolveContext, maxChars, structuredContent }: GeneratedTool,
): void {
  const answer = structuredContent ? toStructuredResult : toCallToolResult;
  server.registerTool(
    descriptor.name,
    {
      title: descriptor.title,
      description: descriptor.description,
      inputSchema: gatedInput(input),
      ...(structuredContent ? { outputSchema: envelopeOf(descriptor) } : {}),
      annotations: descriptor.annotations,
    },
    async (sent: unknown, extra: ServerContext) => {
      const checked = await checkArguments(input, sent, maxChars);
      if ('failure' in checked) {
        return checked.failure;
      }
      const mapped = await toVariables(descriptor, checked.args, extra, maxChars);
      if ('failure' in mapped) {
        return mapped.failure;
      }
      const result = await runWithContext(
        executor,
        {
          query: descriptor.query,
          variables: mapped.variables,
          operationName: descriptor.operationName,
          signal: extra.mcpReq.signal,
        },
        () => resolveContext(extra),
      );
      return answer(result, { maxChars, hint: descriptor.pageHint });
    },
  );
}

/**
 * The variables one call sends, or a finished failure result.
 *
 * Both failures are *reported*, never thrown: `result.ts` promises a parseable
 * JSON body on every outcome, and a caller that is a model needs the reason in
 * the body it already knows how to read.
 *
 * @param descriptor - The tool being called, read for its argument names and optional mapper.
 * @param args - The validated arguments of the call.
 * @param extra - The SDK's per-request context of the call, passed to the mapper.
 * @param maxChars - Character budget for a failure result.
 * @returns The declared variables that have a value, or a `failure` when the mapper throws or returns an
 * undeclared name.
 */
async function toVariables(
  descriptor: ToolDescriptor,
  args: Record<string, unknown>,
  extra: unknown,
  maxChars: number,
): Promise<{ variables: Record<string, unknown> } | { failure: CallToolResult }> {
  let source = args;
  if (descriptor.mapArgs) {
    try {
      source = await descriptor.mapArgs(args, extra);
    } catch (error) {
      // A mapper holds the server's own argument rules, so what it throws is usually something the caller can fix.
      const message = messageOf(error, `Tool '${descriptor.name}' refused its arguments.`);
      return { failure: failureOf(message, ErrorCode.BadInput, maxChars) };
    }
    const declared = new Set(descriptor.argNames);
    const undeclared = Object.keys(source).filter((key) => !declared.has(key));
    const hasUndeclaredKeys = undeclared.length > 0;
    if (hasUndeclaredKeys) {
      // graphql-js silently drops an undeclared variable, so the call would succeed with the mapped intent discarded.
      const message =
        `Tool '${descriptor.name}' is misconfigured: its argument mapper returned ` +
        `${undeclared.map((key) => `'${key}'`).join(', ')}, which the operation does ` +
        'not declare. Retrying with different arguments will not help.';
      return { failure: failureOf(message, ErrorCode.BadToolConfig, maxChars) };
    }
  }
  const variables: Record<string, unknown> = {};
  for (const argName of descriptor.argNames) {
    if (source[argName] !== undefined) {
      variables[argName] = source[argName];
    }
  }
  return { variables };
}

/**
 * A failed call reported as a result: one error carrying a machine-readable code.
 *
 * @param message - What went wrong, written for the caller.
 * @param code - `ErrorCode.BadInput` or `ErrorCode.BadToolConfig`.
 * @param maxChars - Character budget for the result body.
 * @returns The error result.
 */
function failureOf(message: string, code: ErrorCode, maxChars: number): CallToolResult {
  return toCallToolResult({ errors: [{ message, extensions: { code } }] }, { maxChars });
}

/**
 * The object schema each descriptor shape is checked against, built once per shape and reused by every server. A
 * generated tool's is strict, so a misspelled argument is reported rather than dropped; a custom tool's is not, as
 * SDK 1 accepted unknown keys on a raw shape and custom tools were written against that.
 */
const strictInputs = new WeakMap<ZodShape, AnyZodType>();
const looseInputs = new WeakMap<ZodShape, AnyZodType>();

/**
 * Gives the strict schema for a shape, building it on first use.
 *
 * @param shape - The input shape of a generated tool.
 * @returns The cached strict Zod object schema.
 */
function strictInput(shape: ZodShape): AnyZodType {
  return cachedInput(strictInputs, shape, () => z.object(shape).strict());
}

/**
 * Gives the plain object schema for a custom tool's shape, building it on first use.
 *
 * @param shape - The input shape of a custom tool.
 * @returns The cached Zod object schema.
 */
function looseInput(shape: ZodShape): AnyZodType {
  return cachedInput(looseInputs, shape, () => z.object(shape));
}

/**
 * Reads a schema from a cache, building and storing it on a miss.
 *
 * @param cache - The cache keyed by shape.
 * @param shape - The shape.
 * @param build - Builds the schema.
 * @returns The cached schema.
 */
function cachedInput(cache: WeakMap<ZodShape, AnyZodType>, shape: ZodShape, build: () => AnyZodType): AnyZodType {
  const cached = cache.get(shape);
  if (cached) {
    return cached;
  }
  const schema = build();
  cache.set(shape, schema);
  return schema;
}

/** The registered output schema of each descriptor or custom tool, built once and reused by every server. */
const envelopes = new WeakMap<ToolDescriptor | CustomTool, AnyZodType>();

/**
 * Gives the result envelope schema a tool registers, building it on first use.
 *
 * @param tool - A descriptor, or a custom tool that declares an output schema.
 * @returns The cached envelope schema.
 */
function envelopeOf(tool: ToolDescriptor | CustomTool): AnyZodType {
  const cached = envelopes.get(tool);
  if (cached) {
    return cached;
  }
  const envelope = resultEnvelopeSchema(dataSchemaOf(tool));
  envelopes.set(tool, envelope);
  return envelope;
}

/**
 * What a tool's result `data` holds, before it is made deep-nullable. A descriptor's `outputSchema` describes the
 * value under its `dataKey` (the root field of a generated tool or of a one-root operation tool), so it is placed under
 * that key; without a key, as for a custom tool or an operation with several root fields, it describes `data` itself.
 *
 * @param tool - A descriptor, or a custom tool that declares an output schema.
 * @returns The schema of `data`.
 */
function dataSchemaOf(tool: ToolDescriptor | CustomTool): AnyZodType {
  const described = tool.outputSchema ?? z.unknown();
  const dataKey = 'dataKey' in tool ? tool.dataKey : undefined;
  return dataKey === undefined ? described : z.object({ [dataKey]: described });
}

/**
 * Registers a user-supplied tool on a server, checking its arguments in the same envelope as a generated tool's.
 *
 * @param server - The MCP server to register the tool on.
 * @param tool - The tool to register.
 * @param maxChars - Character budget for a rejected call's error body.
 * @param structuredContent - Whether a tool that declares an output schema registers its envelope.
 */
function registerCustomTool(server: McpServer, tool: CustomTool, maxChars: number, structuredContent: boolean): void {
  const registersEnvelope = structuredContent && tool.outputSchema !== undefined;
  const outputSchema = registersEnvelope ? envelopeOf(tool) : undefined;
  const config = {
    title: tool.title,
    description: tool.description,
    annotations: tool.annotations,
    ...(outputSchema ? { outputSchema } : {}),
  };
  if (tool.inputSchema === undefined) {
    server.registerTool(tool.name, config, async (extra: ServerContext) => tool.handler({}, extra));
    return;
  }
  const input = looseInput(tool.inputSchema);
  server.registerTool(
    tool.name,
    { ...config, inputSchema: gatedInput(input) },
    async (sent: unknown, extra: ServerContext) => {
      const checked = await checkArguments(input, sent, maxChars);
      return 'failure' in checked ? checked.failure : tool.handler(checked.args, extra);
    },
  );
}

/** Resolves one call's GraphQL context from the SDK's per-request context. */
type ResolveContext = (extra: unknown) => unknown;

/** The resolver when no context is given: every call's context is `undefined`. */
const NO_CONTEXT: ResolveContext = () => undefined;

/**
 * The resolver a context source describes, checked once when the server or tools are built.
 *
 * @param source - The options or scope that may give `contextValue` or `contextFactory`.
 * @returns The factory, a resolver returning the fixed value, or `undefined` when the source gives neither.
 * @throws When the source gives both, or the `context` key 5.0 replaced, which would otherwise be silently ignored.
 */
function contextResolverOf(source: ContextSource): ResolveContext | undefined {
  if ('context' in source) {
    throw packageError(
      'The context option was replaced in 5.0: pass a fixed value as contextValue, or a function that derives the ' +
        'context per call as contextFactory.',
    );
  }
  const { contextValue, contextFactory } = source;
  const givesBoth = contextValue !== undefined && contextFactory !== undefined;
  if (givesBoth) {
    throw packageError(
      'contextValue and contextFactory cannot be combined: give a fixed context as contextValue, or a function ' +
        'that derives it per call as contextFactory.',
    );
  }
  if (contextFactory !== undefined) {
    return contextFactory;
  }
  return contextValue === undefined ? undefined : () => contextValue;
}
