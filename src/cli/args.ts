/**
 * Reads the `graphql-mcp` command line and environment into a {@link CliConfig}. Nothing here touches the network or
 * the process, so every rule is testable on its own.
 */

import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { packageError } from '../core/errors.ts';

/** Which tools the command serves: the four schema-exploration tools, one tool per root field, or both. */
export const Surface = { meta: 'meta', generated: 'generated', both: 'both' } as const;
export type Surface = (typeof Surface)[keyof typeof Surface];

/** How the command talks to its MCP client. */
export const Transport = { stdio: 'stdio', http: 'http' } as const;
export type Transport = (typeof Transport)[keyof typeof Transport];

/** Everything the command needs to serve, read from its arguments and environment. */
export interface CliConfig {
  /** The GraphQL endpoint every operation is sent to. */
  endpoint: string;
  /** A schema file to read instead of introspecting the endpoint. */
  schema?: string;
  /** Headers on every request to the endpoint, introspection included, with lowercase names. */
  headers: Record<string, string>;
  /** Whether mutations may run. */
  allowMutations: boolean;
  /** Which tools to serve. */
  surface: Surface;
  /** Which transport to serve over. */
  transport: Transport;
  /** The interface the HTTP transport listens on. */
  host: string;
  /** The port the HTTP transport listens on. */
  port: number;
}

/** What the command line asks for: the usage text, or a server. */
export type CliCommand = { kind: 'help' } | { kind: 'serve'; config: CliConfig };

/** The environment variable holding header lines, one `name=value` or `name: value` per line. */
export const HEADERS_ENV = 'GRAPHQL_MCP_HEADERS';

/** The environment variable naming a file of header lines, for secrets kept out of the environment. */
export const HEADERS_FILE_ENV = 'GRAPHQL_MCP_HEADERS_FILE';

/** The port the HTTP transport listens on by default. */
export const DEFAULT_PORT = 3000;

/** The highest TCP port. */
const MAX_PORT = 65_535;

/** The interface the HTTP transport listens on by default: this machine only. */
export const DEFAULT_HOST = '127.0.0.1';

/** What `--help` prints. */
export const USAGE = `Usage: graphql-mcp --endpoint <url> [options]

Serves a GraphQL endpoint as MCP tools.

Options:
  --endpoint <url>        The GraphQL endpoint (required)
  --schema <file>         Read the schema from SDL or introspection JSON instead of introspecting the endpoint
  --header <name=value>   A header on every request to the endpoint; repeat for more
  --allow-mutations       Let tools run mutations (refused by default)
  --surface <surface>     meta (default): 4 tools to search, read and run the schema
                          generated: one tool per root field; both: the two together
  --transport <name>      stdio (default) or http
  --port <port>           The HTTP port (default ${DEFAULT_PORT})
  --host <host>           The HTTP interface (default ${DEFAULT_HOST})
  -h, --help              Show this text

Environment:
  ${HEADERS_ENV}       Header lines, one name=value per line
  ${HEADERS_FILE_ENV}  A file of header lines, for secrets

Over http the caller's Authorization header is sent to the endpoint in place of a configured one.
`;

/**
 * Reads the command line and environment.
 *
 * @param argv - The arguments after the command name.
 * @param env - The environment.
 * @param readText - Reads a file as text; replaced in tests.
 * @returns The command to run.
 * @throws When an option is unknown, missing its value or invalid, or `--endpoint` is absent.
 */
export function parseCliArgs(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  readText: (path: string) => string = (path) => readFileSync(path, 'utf8'),
): CliCommand {
  const { values } = parseArgs({
    args: [...argv],
    strict: true,
    options: {
      endpoint: { type: 'string' },
      schema: { type: 'string' },
      header: { type: 'string', multiple: true },
      'allow-mutations': { type: 'boolean' },
      surface: { type: 'string' },
      transport: { type: 'string' },
      port: { type: 'string' },
      host: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    return { kind: 'help' };
  }
  if (!values.endpoint) {
    throw packageError('--endpoint is required. Run graphql-mcp --help for the options.');
  }
  const fileEnv = env[HEADERS_FILE_ENV];
  const headers = {
    ...(fileEnv ? parseHeaderLines(readText(fileEnv), fileEnv) : {}),
    ...parseHeaderLines(env[HEADERS_ENV] ?? '', HEADERS_ENV),
    ...parseHeaderLines((values.header ?? []).join('\n'), '--header'),
  };
  return {
    kind: 'serve',
    config: {
      endpoint: values.endpoint,
      schema: values.schema,
      headers,
      allowMutations: values['allow-mutations'] ?? false,
      surface: oneOf(Surface, values.surface ?? Surface.meta, '--surface'),
      transport: oneOf(Transport, values.transport ?? Transport.stdio, '--transport'),
      host: values.host ?? DEFAULT_HOST,
      port: portOf(values.port),
    },
  };
}

/**
 * Parses header lines, each `name=value` or `name: value`. Blank lines are skipped.
 *
 * @param text - The lines.
 * @param where - Where they came from, for the error.
 * @returns The headers, with lowercase names.
 * @throws When a line has no `=` or `:`, or an empty name.
 */
export function parseHeaderLines(text: string, where: string): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === '') {
      continue;
    }
    // A header name holds neither `=` nor `:`, so the first of them ends it.
    const at = line.search(/[=:]/);
    const name = at < 0 ? '' : line.slice(0, at).trim().toLowerCase();
    if (name === '') {
      throw packageError(`${where}: "${line}" is not a header; write name=value.`);
    }
    headers[name] = line.slice(at + 1).trim();
  }
  return headers;
}

/**
 * Checks a value against the members of a constant object.
 *
 * @typeParam T - The members' type.
 * @param members - The constant object.
 * @param value - The value given.
 * @param option - The option it was given to, for the error.
 * @returns The value, typed as a member.
 * @throws When it is not a member.
 */
function oneOf<T extends string>(members: Record<string, T>, value: string, option: string): T {
  const allowed = Object.values(members);
  const found = allowed.find((member) => member === value);
  if (found === undefined) {
    throw packageError(`${option} must be one of ${allowed.join(', ')}; got "${value}".`);
  }
  return found;
}

/**
 * Reads `--port`.
 *
 * @param value - The value given, if any.
 * @returns The port, or {@link DEFAULT_PORT} when none was given.
 * @throws When it is not a whole number from 0 to 65535.
 */
function portOf(value: string | undefined): number {
  if (value === undefined) {
    return DEFAULT_PORT;
  }
  const port = Number(value);
  if (!/^\d+$/.test(value) || port > MAX_PORT) {
    throw packageError(`--port must be a number from 0 to ${MAX_PORT}; got "${value}".`);
  }
  return port;
}
