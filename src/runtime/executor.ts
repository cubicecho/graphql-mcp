/**
 * The two built-in {@link GraphqlExecutor}s — the seam that decides *where* a
 * tool's GraphQL operation runs.
 *
 * - {@link createLocalExecutor} runs it in-process against the schema you already
 *   have (the simplest "side-by-side" setup: mount the MCP handler on a route in
 *   the same app as your GraphQL endpoint).
 * - {@link createHttpExecutor} forwards it to a separate GraphQL HTTP endpoint —
 *   for when the MCP server runs as its own process next to the GraphQL server.
 */

import { execute, type GraphQLSchema, parse } from 'graphql';
import { MS_PER_SECOND } from '../core/consts.ts';
import { UPSTREAM_DEFAULTS } from '../core/defaults.ts';
import type { GraphqlExecutor, GraphqlResult } from '../core/types.ts';
import { isRecord } from '../core/values.ts';

/** Options for {@link createLocalExecutor}. */
export interface LocalExecutorOptions {
  /** Default `rootValue` for execution (e.g. a resolver root for `buildSchema` schemas). */
  rootValue?: unknown;
  /** Fallback `contextValue` used when a call provides no per-request `context`. */
  contextValue?: unknown;
}

/**
 * An executor that runs operations in-process against `schema` via graphql-js's
 * `execute`. The per-call `context` (from the `contextValue`, `contextFactory` or
 * `contextFromRequest` server option) is passed
 * as the GraphQL `contextValue`, falling back to `options.contextValue`.
 *
 * @param schema - The executable schema to run against.
 * @param [options] - Default root/context values.
 * @returns The executor, which resolves with the result of the execution.
 */
export function createLocalExecutor(schema: GraphQLSchema, options: LocalExecutorOptions = {}): GraphqlExecutor {
  return async ({ query, variables, operationName, context }) => {
    const result = await execute({
      schema,
      document: parse(query),
      variableValues: variables,
      operationName,
      rootValue: options.rootValue,
      contextValue: context ?? options.contextValue,
    });
    // Cast: graphql-js's result type is this one with narrower `extensions`.
    return result as GraphqlResult;
  };
}

/** Options for {@link createHttpExecutor}. */
export interface HttpExecutorOptions {
  /**
   * Extra request headers. Either a static record or a function of the per-call
   * `context` — use the function form to forward auth derived from the MCP
   * request (e.g. `(ctx) => ({ authorization: ctx.token })`).
   */
  headers?: Record<string, string> | ((context: unknown) => Record<string, string>);
  /** Override the `fetch` implementation (defaults to the global `fetch`). */
  fetch?: typeof fetch;
  /**
   * Seconds a call may take before it is abandoned with an error.
   *
   * @defaultValue `UPSTREAM_DEFAULTS.timeoutSeconds`
   */
  timeoutSeconds?: number;
}

/** What a JSON POST to an endpoint is sent with. */
export interface PostJsonOptions {
  /** Request headers beside the JSON content type. */
  headers?: Record<string, string>;
  /** The `fetch` to send it with. */
  fetch?: typeof fetch;
  /** Aborts the request. */
  signal?: AbortSignal;
  /** Seconds before the request is abandoned. */
  timeoutSeconds?: number;
}

/**
 * POSTs a JSON body to an endpoint, abandoning it after a time limit or when `signal` aborts.
 *
 * @param endpoint - The URL.
 * @param body - The value to send as JSON.
 * @param [options] - Headers, `fetch`, the cancel signal and the time limit.
 * @returns The response.
 * @throws A `TimeoutError` past the time limit, an `AbortError` when `signal` aborts, or what `fetch` throws.
 */
export function postJson(endpoint: string, body: unknown, options: PostJsonOptions = {}): Promise<Response> {
  const doFetch = options.fetch ?? globalThis.fetch;
  const timeoutMs = (options.timeoutSeconds ?? UPSTREAM_DEFAULTS.timeoutSeconds) * MS_PER_SECOND;
  const signals = [AbortSignal.timeout(timeoutMs), ...(options.signal ? [options.signal] : [])];
  return doFetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json', ...options.headers },
    body: JSON.stringify(body),
    signal: AbortSignal.any(signals),
  });
}

/**
 * Tells whether an error is a request abandoned for taking too long.
 *
 * @param error - What a `fetch` threw.
 * @returns `true` for the `TimeoutError` that `AbortSignal.timeout` raises.
 */
export function isTimeout(error: unknown): boolean {
  return error instanceof Error && error.name === 'TimeoutError';
}

/**
 * An executor that POSTs operations to a GraphQL HTTP `endpoint` (the standard
 * `{ query, variables, operationName }` body) and returns the parsed JSON.
 *
 * @param endpoint - The GraphQL endpoint URL.
 * @param [options] - Header, `fetch` and time-limit overrides.
 * @returns The executor, which resolves with a single-error result when the response is not OK, not JSON or not a
 * GraphQL response, or the endpoint does not answer in time.
 */
export function createHttpExecutor(endpoint: string, options: HttpExecutorOptions = {}): GraphqlExecutor {
  const timeoutSeconds = options.timeoutSeconds ?? UPSTREAM_DEFAULTS.timeoutSeconds;
  return async ({ query, variables, operationName, context, signal }) => {
    const headers = typeof options.headers === 'function' ? options.headers(context) : options.headers;
    let response: Response;
    try {
      response = await postJson(
        endpoint,
        { query, variables, operationName },
        { headers, fetch: options.fetch, signal, timeoutSeconds },
      );
    } catch (error) {
      if (isTimeout(error)) {
        return failure(`GraphQL endpoint did not answer within ${timeoutSeconds} seconds.`);
      }
      throw error;
    }
    if (!response.ok) {
      return failure(`GraphQL endpoint responded ${response.status} ${response.statusText}`);
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      return failure(`GraphQL endpoint responded ${response.status} with a body that is not JSON.`);
    }
    if (!isGraphqlResult(body)) {
      return failure(
        `GraphQL endpoint responded ${response.status} with a body that has neither \`data\` ` +
          'nor `errors`, so it is not a GraphQL response. Check the endpoint URL and its auth.',
      );
    }
    return body;
  };
}

/**
 * A result carrying one error and no data.
 *
 * @param message - The text of the error.
 * @returns A result whose `errors` holds that one message and whose `data` is absent.
 */
function failure(message: string): GraphqlResult {
  return { errors: [{ message }] };
}

/**
 * Whether a parsed body has the one thing every GraphQL response has.
 *
 * @param body - The parsed JSON body of a response.
 * @returns `true` when the body is an object with a `data` or an `errors` key.
 */
function isGraphqlResult(body: unknown): body is GraphqlResult {
  return isRecord(body) && ('data' in body || 'errors' in body);
}
