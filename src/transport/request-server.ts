/**
 * Builds the server factory both HTTP doors hand to `@cubicecho/mcp-host`, so they stay in step. Without a hook every
 * request gets a server with every tool. `toolsFor` narrows that server's tools per caller, and `serverFor` hands the
 * whole server to the host, while the SDK keeps the transport, the headers and the body either way. Both hooks see the
 * request's context, so `contextFromRequest` is then resolved once per request and its value is every call's context,
 * because the caller has to be known before the server is chosen.
 */

import {
  createMcpHttpHandler,
  type McpHostHandler,
  type McpRequestContext,
  type McpServer,
  type McpServerFactory,
} from '@cubicecho/mcp-host';
import { packageError } from '../core/errors.ts';
import { type CreateMcpServerOptions, createMcpServerFactory, type ToolSelection } from '../runtime/server.ts';
import { type HttpSettings, refuseSessions } from './http-settings.ts';

/** Chooses the tools one request's server offers, from the request and its resolved context. */
export type ToolsForRequest<R> = (
  request: R,
  context: unknown,
) => ToolSelection | undefined | Promise<ToolSelection | undefined>;

/** Builds the server one request is answered by, unconnected; the SDK connects and closes it. */
export type ServerForRequest<R> = (request: R, context: unknown) => McpServer | Promise<McpServer>;

/** The per-request hooks both handlers take, typed by the request shape each one receives. */
export interface RequestServerOptions<R> {
  /** Derives the GraphQL context from the request. */
  contextFromRequest?: (request: R) => unknown | Promise<unknown>;
  /** Narrows the tools per request. */
  toolsFor?: ToolsForRequest<R>;
  /** Replaces the handler's own server per request. */
  serverFor?: ServerForRequest<R>;
}

/** What the Node and fetch handlers both take: server options, per-request hooks, and the door's settings. */
export interface RequestHostOptions<R> extends CreateMcpServerOptions, RequestServerOptions<R> {
  /** Refuses a larger request body with a `413`. */
  maxBodyBytes?: number;
  /** Settings passed through to the HTTP host. */
  http?: HttpSettings;
  /** Receives errors the host handles without an answer to send. */
  onerror?: (error: Error) => void;
}

/**
 * Builds the HTTP host both handlers wrap: refuses stateful sessions, then serves a fresh server per request.
 *
 * @typeParam R - The request shape the handler receives.
 * @param options - The handler's options.
 * @param requestOf - Finds the handler's request for the SDK's request context.
 * @returns The host, answering web requests through `fetch` and Node requests when called.
 * @throws When `sessions` is given, or the hooks conflict (see {@link requestServers}).
 */
export function hostRequests<R>(
  options: RequestHostOptions<R>,
  requestOf: (context: McpRequestContext) => R,
): McpHostHandler {
  refuseSessions(options);
  const { contextFromRequest, toolsFor, serverFor, maxBodyBytes, http, onerror, ...serverOptions } = options;
  const factory = requestServers({ contextFromRequest, toolsFor, serverFor }, serverOptions, requestOf);
  const limits = maxBodyBytes === undefined ? {} : { maxRequestBodyBytes: maxBodyBytes };
  return createMcpHttpHandler(factory, { ...http, ...limits }, onerror);
}

/**
 * Builds the factory that mints a request's server. The schema projection is built here, once, unless `serverFor`
 * is given, which leaves nothing for this package to build.
 *
 * @typeParam R - The request shape the handler receives.
 * @param hooks - The handler's per-request hooks.
 * @param serverOptions - The server options, read only when `serverFor` is absent.
 * @param requestOf - Finds the handler's request for the SDK's request context.
 * @returns The factory for `createMcpHttpHandler`.
 * @throws When both `toolsFor` and `serverFor` are given, since a server the host builds has no tools for this package
 *   to narrow, or when `serverFor` is given with `extensions`, which would not be installed on the host's server.
 */
export function requestServers<R>(
  hooks: RequestServerOptions<R>,
  serverOptions: CreateMcpServerOptions,
  requestOf: (context: McpRequestContext) => R,
): McpServerFactory {
  const { contextFromRequest, toolsFor, serverFor } = hooks;
  const combinesToolsForAndServerFor = toolsFor !== undefined && serverFor !== undefined;
  if (combinesToolsForAndServerFor) {
    throw packageError(
      'toolsFor and serverFor cannot be combined: a server from serverFor is built by your code, so narrow its tools ' +
        'there, for example by passing a selection to your own createServerFactory factory.',
    );
  }
  if (serverFor) {
    const hasExtensions = (serverOptions.extensions?.length ?? 0) > 0;
    if (hasExtensions) {
      throw packageError(
        'extensions cannot be combined with serverFor: the server is built by your code, so build it with ' +
          "@cubicecho/mcp-host's createMcpServer and install them there.",
      );
    }
    return async (context) => {
      const request = requestOf(context);
      return serverFor(request, await contextOf(contextFromRequest, request));
    };
  }
  if (toolsFor) {
    return createMcpServerFactory(serverOptions, async (context) => {
      const request = requestOf(context);
      const resolved = await contextOf(contextFromRequest, request);
      return {
        context: contextFromRequest ? () => resolved : undefined,
        selection: await toolsFor(request, resolved),
      };
    });
  }
  if (contextFromRequest === undefined) {
    return createMcpServerFactory(serverOptions);
  }
  // No hook needs the caller up front, so the context stays lazy, derived per call as it always was.
  return createMcpServerFactory(serverOptions, (context) => {
    const request = requestOf(context);
    return { context: () => contextFromRequest(request) };
  });
}

/**
 * Resolves a request's context once.
 *
 * @typeParam R - The request shape the handler receives.
 * @param contextFromRequest - The handler's `contextFromRequest`, or `undefined` when it has none.
 * @param request - The request being answered.
 * @returns The derived context, or `undefined` without a `contextFromRequest`.
 */
async function contextOf<R>(
  contextFromRequest: ((request: R) => unknown | Promise<unknown>) | undefined,
  request: R,
): Promise<unknown> {
  return contextFromRequest ? await contextFromRequest(request) : undefined;
}
