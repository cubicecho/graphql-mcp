/**
 * {@link loadSchema} gets a `GraphQLSchema` from where a server that forwards to a remote endpoint finds one: the
 * endpoint itself, through introspection, or a file of SDL or introspection JSON. The schema it returns has no
 * resolvers, so pair it with {@link createHttpExecutor} pointed at the same endpoint.
 */

import {
  buildClientSchema,
  buildSchema,
  type GraphQLSchema,
  getIntrospectionQuery,
  type IntrospectionQuery,
} from 'graphql';
import { UPSTREAM_DEFAULTS } from '../core/defaults.ts';
import { messageOf, packageError } from '../core/errors.ts';
import { isRecord } from '../core/values.ts';
import { isTimeout, postJson } from './executor.ts';

/** Options for {@link loadSchema}. */
export interface LoadSchemaOptions {
  /** Headers on the introspection request, such as `authorization`. Not read for a file. */
  headers?: Record<string, string>;
  /** Override the `fetch` implementation (defaults to the global `fetch`). */
  fetch?: typeof fetch;
  /** Aborts the introspection request. */
  signal?: AbortSignal;
  /**
   * Seconds the introspection request may take.
   *
   * @defaultValue `UPSTREAM_DEFAULTS.timeoutSeconds`
   */
  timeoutSeconds?: number;
}

/**
 * Loads a schema from a GraphQL endpoint or a file. An `http:` or `https:` URL is introspected with
 * `getIntrospectionQuery`; a path ending in `.json` is read as an introspection result, with or without its `data`
 * wrapper; any other path is read as SDL.
 *
 * @param source - The endpoint URL, or the path of a `.graphql` or `.json` file.
 * @param [options] - Headers, `fetch`, the cancel signal and the time limit for the introspection request.
 * @returns The schema, without resolvers.
 * @throws When the endpoint fails or refuses introspection, or the file is not a schema.
 */
export async function loadSchema(source: string | URL, options: LoadSchemaOptions = {}): Promise<GraphQLSchema> {
  const location = String(source);
  if (/^https?:\/\//i.test(location)) {
    return buildClientSchema(await introspect(location, options));
  }
  // Imported here, so the package still loads on a runtime without `node:fs`.
  const { readFile } = await import('node:fs/promises');
  const text = await readFile(location, 'utf8');
  if (location.toLowerCase().endsWith('.json')) {
    return buildClientSchema(introspectionIn(parseJson(text, location), location));
  }
  try {
    return buildSchema(text);
  } catch (cause) {
    throw packageError(`${location} is not a schema in SDL: ${messageOf(cause, 'it did not parse')}`, { cause });
  }
}

/**
 * Parses JSON read from an endpoint or a file.
 *
 * @param text - The text read.
 * @param where - The endpoint or file, for the error.
 * @returns The parsed value.
 * @throws When the text is not JSON, naming where it came from.
 */
function parseJson(text: string, where: string): unknown {
  try {
    return JSON.parse(text);
  } catch (cause) {
    throw packageError(`${where} did not give JSON: ${messageOf(cause, 'it did not parse')}`, { cause });
  }
}

/**
 * Runs the introspection query against an endpoint.
 *
 * @param endpoint - The GraphQL endpoint URL.
 * @param options - Headers, `fetch`, the cancel signal and the time limit.
 * @returns The introspection result.
 * @throws When the endpoint does not answer in time, the response is not OK, or it carries no `__schema`.
 */
async function introspect(endpoint: string, options: LoadSchemaOptions): Promise<IntrospectionQuery> {
  const timeoutSeconds = options.timeoutSeconds ?? UPSTREAM_DEFAULTS.timeoutSeconds;
  let response: Response;
  try {
    response = await postJson(endpoint, { query: getIntrospectionQuery() }, { ...options, timeoutSeconds });
  } catch (error) {
    if (isTimeout(error)) {
      throw packageError(`introspecting ${endpoint} failed: it did not answer within ${timeoutSeconds} seconds.`);
    }
    throw error;
  }
  if (!response.ok) {
    throw packageError(`introspecting ${endpoint} failed: it responded ${response.status} ${response.statusText}.`);
  }
  return introspectionIn(parseJson(await response.text(), endpoint), endpoint);
}

/**
 * Tells whether a parsed body holds an introspection result. Only `__schema` is checked; `buildClientSchema`
 * reports a malformed one.
 *
 * @param data - The parsed body, or its `data`.
 * @returns `true` when it has an object `__schema`.
 */
function hasSchema(data: Record<string, unknown>): data is Record<string, unknown> & IntrospectionQuery {
  return isRecord(data.__schema);
}

/**
 * Finds the introspection result in a parsed body, which may or may not wrap it in `data`.
 *
 * @param body - The parsed JSON.
 * @param where - The endpoint or file, for the error.
 * @returns The introspection result.
 * @throws When the body holds no `__schema`, quoting its first error when it has one.
 */
function introspectionIn(body: unknown, where: string): IntrospectionQuery {
  const record = isRecord(body) ? body : {};
  const data = isRecord(record.data) ? record.data : record;
  if (hasSchema(data)) {
    return data;
  }
  const errors = Array.isArray(record.errors) ? record.errors : [];
  const [firstError] = errors;
  const hasMessage = isRecord(firstError) && typeof firstError.message === 'string';
  const first = hasMessage ? `: ${firstError.message}` : '.';
  throw packageError(`${where} gave no introspection result (no \`__schema\`)${first}`);
}
