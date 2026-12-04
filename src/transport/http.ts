/**
 * {@link createHttpHandler} returns a `(req, res)` handler to mount on a route: `@cubicecho/mcp-host`'s HTTP door over
 * this package's tools. It serves 2026-07-28 clients and, unless `legacy: 'reject'`, 2025-era clients statelessly, with
 * a fresh server per request either way. Any framework works if it passes a Node `IncomingMessage` and
 * `ServerResponse`; a body already parsed onto `req.body` is used as it is.
 *
 * The SDK hands the server factory a web `Request` rebuilt from the Node one, without its socket or anything a
 * framework attached (`req.ip`, `req.user`). `@cubicecho/mcp-host` keeps the Node request for the factory
 * (`currentNodeRequest`), so `contextFromRequest`, `toolsFor` and `serverFor` see the request the framework gave.
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { createMcpHttpHandler, currentNodeRequest, type McpHostHandler } from '@cubicecho/mcp-host';
import { packageError } from '../core/errors.ts';
import type { CreateMcpServerOptions } from '../runtime/server.ts';
import { type HttpSettings, refuseSessions } from './http-settings.ts';
import { requestServers, type ServerForRequest, type ToolsForRequest } from './request-server.ts';

/** A request, optionally with a parsed JSON body attached (as `express.json()` provides). */
export type McpHttpRequest = IncomingMessage & { body?: unknown };

/**
 * An Express/Node-compatible request handler for MCP-over-HTTP, carrying `fetch` for the same door over a web
 * `Request`, `notify` for `subscriptions/listen` streams, and `close()` for shutdown.
 */
export interface McpHttpHandler {
  (req: McpHttpRequest, res: ServerResponse): Promise<void>;
  /** The same door for a web `Request`; the per-request hooks need the Node request, so use it only without them. */
  readonly fetch: McpHostHandler['fetch'];
  /** Publishes list and resource changes to open `subscriptions/listen` streams. */
  readonly notify: McpHostHandler['notify'];
  /** Ends in-flight 2026-era exchanges. Call it on shutdown, before closing what the tools use. */
  close(): Promise<void>;
}

/** Options for {@link createHttpHandler}. */
export interface HttpHandlerOptions extends CreateMcpServerOptions {
  /**
   * Derive per-request GraphQL context from the HTTP request (e.g. read an auth header or `req.ip`). Takes precedence
   * over the `context` option and lets you key context off the real request rather than the SDK's per-request context.
   */
  contextFromRequest?: (req: McpHttpRequest) => unknown | Promise<unknown>;
  /**
   * Chooses the tools a request's server offers, by tool name, from the request and the context `contextFromRequest`
   * derived for it — for a surface that depends on who is calling. A tool left out is not listed, and a call to it is
   * answered as one to a tool that does not exist. The schema projection and every tool's JSON Schema are still built
   * once, so a narrowed request costs what any other does.
   *
   * With this set, `contextFromRequest` runs once per request, before the selection, and its value is the context of
   * every call on that request. This decides what is listed, not what is allowed; keep permissions on the schema.
   */
  toolsFor?: ToolsForRequest<McpHttpRequest>;
  /**
   * Builds the server for each request yourself, for a server that differs per caller in more than its tools (per
   * caller prompts, say). The SDK still reads the body, owns the transport and closes both when the response ends;
   * return a server that is not yet connected. The server options on this object are not read, so build the server
   * with your own `createServerFactory`, once, outside the hook. `contextFromRequest` runs once per request and its
   * value is passed in. Cannot be combined with `toolsFor` or `extensions`.
   */
  serverFor?: ServerForRequest<McpHttpRequest>;
  /**
   * Refuses a request body larger than this many bytes with a `413`, before anything is parsed. A body already on
   * `req.body` was parsed upstream and is used as it is, so cap it there.
   *
   * @defaultValue `HTTP_HOST_DEFAULTS.maxRequestBodyBytes` from `@cubicecho/mcp-host` (4 MiB)
   */
  maxBodyBytes?: number;
  /** The door's other settings: legacy serving, response mode, keep-alive and the subscription cap. */
  http?: HttpSettings;
  /** Told about failures a client only sees as a `500`. */
  onerror?: (error: Error) => void;
}

/**
 * Creates the `/mcp` HTTP handler.
 *
 * ```ts
 * app.all('/mcp', express.json(), createHttpHandler({ schema, contextFromRequest: (req) => authFrom(req) }));
 * ```
 *
 * @param options - Server options plus the per-request hooks and the door's settings.
 * @returns A `(req, res)` handler to mount on all methods of one route, carrying `fetch`, `notify` and `close()`.
 * @throws When `sessions` is given: stateful sessions are gone in 4.0, as the 2026-07-28 protocol has none.
 */
export function createHttpHandler(options: HttpHandlerOptions): McpHttpHandler {
  refuseSessions(options);
  const { contextFromRequest, toolsFor, serverFor, maxBodyBytes, http, onerror, ...serverOptions } = options;
  const factory = requestServers({ contextFromRequest, toolsFor, serverFor }, serverOptions, () => {
    // Cast: mcp-host types the request it keeps structurally; it is the one the framework passed to `serve`.
    const request = currentNodeRequest() as McpHttpRequest | undefined;
    if (request === undefined) {
      throw packageError('the HTTP handler was reached through `fetch`; use createFetchHandler for web requests.');
    }
    return request;
  });
  const host = createMcpHttpHandler(
    factory,
    { ...http, ...(maxBodyBytes === undefined ? {} : { maxRequestBodyBytes: maxBodyBytes }) },
    onerror,
  );
  const serve = (req: McpHttpRequest, res: ServerResponse): Promise<void> => host(req, res);
  return Object.assign(serve, { fetch: host.fetch, notify: host.notify, close: host.close });
}
