/**
 * Serves a {@link CliConfig}: loads the schema, builds the server options for its surface, and serves them over stdio
 * or HTTP. The schema has no resolvers, so every operation goes to the endpoint through `createHttpExecutor`.
 */

import http from 'node:http';
import { serveStdio } from '@cubicecho/mcp-host/stdio';
import type { GraphQLSchema } from 'graphql';
import { messageOf } from '../core/errors.ts';
import { createHttpExecutor } from '../runtime/executor.ts';
import { loadSchema } from '../runtime/load-schema.ts';
import { createMcpServerFactory } from '../runtime/server.ts';
import { createHttpHandler, type HttpHandlerOptions, type McpHttpRequest } from '../transport/http.ts';
import { type CliConfig, parseCliArgs, Surface, Transport, USAGE } from './args.ts';

/** The path the HTTP transport serves MCP on. */
export const MCP_PATH = '/mcp';

/** The per-call context over HTTP: the caller's own `Authorization`, when it sent one. */
interface ForwardedAuth {
  authorization?: string;
}

/** Where the command writes; replaced in tests. */
export interface CliIo {
  /** Writes text meant for a person: the usage, and what is being served. Never stdout under stdio. */
  log(text: string): void;
}

/** A running server, for shutdown. */
export interface RunningServer {
  /** Stops serving. */
  close(): Promise<void>;
  /** The URL MCP is served at, over HTTP. */
  url?: URL;
}

/**
 * Builds the server options for a config and its schema.
 *
 * @param config - What the command line asked for.
 * @param schema - The endpoint's schema.
 * @returns Options for `createMcpServerFactory` or `createHttpHandler`.
 */
export function serverOptions(config: CliConfig, schema: GraphQLSchema): HttpHandlerOptions {
  const executor = createHttpExecutor(config.endpoint, {
    headers: (context) => ({ ...config.headers, ...forwardedAuth(context) }),
  });
  const generated = config.surface !== Surface.meta;
  return {
    schema,
    name: 'graphql-mcp',
    executor,
    includeQueries: generated,
    includeMutations: generated && config.allowMutations,
    metaTools: config.surface === Surface.generated ? false : { allowMutations: config.allowMutations },
  };
}

/**
 * Runs the command: prints the usage, or loads the schema and serves it.
 *
 * @param argv - The arguments after the command name.
 * @param env - The environment.
 * @param io - Where to write.
 * @returns The running server, or `undefined` after printing the usage.
 * @throws When the arguments are invalid or the schema cannot be loaded.
 */
export async function runCli(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  io: CliIo,
): Promise<RunningServer | undefined> {
  const command = parseCliArgs(argv, env);
  if (command.kind === 'help') {
    io.log(USAGE);
    return undefined;
  }
  const { config } = command;
  const schema = await loadSchema(config.schema ?? config.endpoint, { headers: config.headers });
  const options = serverOptions(config, schema);
  if (config.transport === Transport.http) {
    const running = await serveHttp(options, config.host, config.port);
    io.log(`graphql-mcp: serving ${config.endpoint} at ${running.url}`);
    return running;
  }
  const handle = serveStdio(createMcpServerFactory(options));
  io.log(`graphql-mcp: serving ${config.endpoint} over stdio`);
  return { close: () => handle.close() };
}

/**
 * Serves the options over HTTP on {@link MCP_PATH}, forwarding each caller's `Authorization` to the endpoint.
 *
 * @param options - The server options.
 * @param host - The interface to listen on.
 * @param port - The port to listen on; 0 picks a free one.
 * @returns The running server and its URL.
 */
export async function serveHttp(options: HttpHandlerOptions, host: string, port: number): Promise<RunningServer> {
  const mcp = createHttpHandler({
    ...options,
    contextFromRequest: (req: McpHttpRequest): ForwardedAuth => ({ authorization: req.headers.authorization }),
  });
  const server = http.createServer((req, res) => {
    if (new URL(req.url ?? '/', 'http://localhost').pathname !== MCP_PATH) {
      res.writeHead(404, { 'content-type': 'text/plain' }).end(`MCP is served at ${MCP_PATH}\n`);
      return;
    }
    mcp(req, res).catch((error: unknown) => {
      console.error(`graphql-mcp: ${messageOf(error, 'the request failed')}`);
      if (!res.headersSent) {
        res.writeHead(500);
      }
      res.end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  const address = server.address();
  const bound = typeof address === 'object' && address !== null ? address.port : port;
  const url = new URL(`http://${host.includes(':') ? `[${host}]` : host}:${bound}${MCP_PATH}`);
  return {
    url,
    close: async () => {
      await mcp.close();
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      server.closeAllConnections();
      await closed;
    },
  };
}

/**
 * The caller's `Authorization` from the per-call context, which only the HTTP transport sets.
 *
 * @param context - The per-call context.
 * @returns A header record holding it, or an empty one.
 */
function forwardedAuth(context: unknown): Record<string, string> {
  const authorization = (context as ForwardedAuth | undefined)?.authorization;
  return authorization ? { authorization } : {};
}
