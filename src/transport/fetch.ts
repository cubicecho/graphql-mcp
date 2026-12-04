/**
 * {@link createFetchHandler} serves MCP over web-standard `Request`/`Response`, for runtimes without Node's `http`
 * module (Deno, Bun, Cloudflare Workers) or a framework that speaks fetch. It is `@cubicecho/mcp-host`'s door over
 * this package's tools, with a fresh server per request on either protocol era, so it suits isolate-per-request
 * platforms. It imports nothing from `node:`.
 */

import { createMcpHttpHandler, type McpRequestContext } from '@cubicecho/mcp-host';
import { packageError } from '../core/errors.ts';
import type { CreateMcpServerOptions } from '../runtime/server.ts';
import { type HttpSettings, refuseSessions } from './http-settings.ts';
import { requestServers, type ServerForRequest, type ToolsForRequest } from './request-server.ts';

/** A fetch-style handler: web `Request` in, `Response` out. */
export interface McpFetchHandler {
  (request: Request): Promise<Response>;
  /** Publishes list and resource changes to open `subscriptions/listen` streams. */
  notify: ReturnType<typeof createMcpHttpHandler>['notify'];
  /** Ends in-flight 2026-era exchanges. Call it on shutdown. */
  close(): Promise<void>;
}

/** Options for {@link createFetchHandler}. */
export interface FetchHandlerOptions extends CreateMcpServerOptions {
  /** Derive per-request GraphQL context from the incoming `Request` (e.g. read an auth header). */
  contextFromRequest?: (request: Request) => unknown | Promise<unknown>;
  /** Chooses the tools a request's server offers — see `HttpHandlerOptions.toolsFor`. */
  toolsFor?: ToolsForRequest<Request>;
  /** Builds the server for each request yourself — see `HttpHandlerOptions.serverFor`. */
  serverFor?: ServerForRequest<Request>;
  /** Refuses a larger request body with a `413` — see `HttpHandlerOptions.maxBodyBytes`. */
  maxBodyBytes?: number;
  /** The door's other settings: legacy serving, response mode, keep-alive and the subscription cap. */
  http?: HttpSettings;
  /** Told about failures a client only sees as a `500`. */
  onerror?: (error: Error) => void;
}

/**
 * Creates a fetch-style MCP handler.
 *
 * ```ts
 * const handler = createFetchHandler({ schema });
 * Deno.serve((request) => handler(request));
 * ```
 *
 * @param options - Server options plus the per-request hooks and the door's settings.
 * @returns The handler, carrying `notify` and `close()`.
 * @throws When `sessions` is given: stateful sessions are gone in 4.0, as the 2026-07-28 protocol has none.
 */
export function createFetchHandler(options: FetchHandlerOptions): McpFetchHandler {
  refuseSessions(options);
  const { contextFromRequest, toolsFor, serverFor, maxBodyBytes, http, onerror, ...serverOptions } = options;
  const factory = requestServers({ contextFromRequest, toolsFor, serverFor }, serverOptions, requestOf);
  const host = createMcpHttpHandler(
    factory,
    { ...http, ...(maxBodyBytes === undefined ? {} : { maxRequestBodyBytes: maxBodyBytes }) },
    onerror,
  );
  const serve = (request: Request): Promise<Response> => host.fetch(request);
  return Object.assign(serve, { notify: host.notify, close: host.close });
}

/**
 * The request a server is being built for: the SDK passes it through as `requestInfo`.
 *
 * @param context - The SDK's request context.
 * @returns The request.
 */
function requestOf(context: McpRequestContext): Request {
  if (context.requestInfo === undefined) {
    throw packageError('the SDK built a server without the request it answers.');
  }
  return context.requestInfo;
}
