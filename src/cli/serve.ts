/**
 * Serves a {@link CliConfig}: loads the schema, builds the server options for its surface, and serves them over stdio
 * or HTTP. The schema has no resolvers, so every operation goes to the endpoint through `createHttpExecutor`.
 */

import http from 'node:http';
import { serveStdio } from '@cubicecho/mcp-host/stdio';
import type { GraphQLSchema } from 'graphql';
import { MS_PER_SECOND, PACKAGE_NAME } from '../core/consts.ts';
import { CLI_DEFAULTS } from '../core/defaults.ts';
import { ERROR_PREFIX, messageOf } from '../core/errors.ts';
import { isRecord } from '../core/values.ts';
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
/** The HTTP statuses the command answers with itself. */
const HttpStatus = { NotFound: 404, InternalError: 500 } as const;

/** The exit codes of the command. */
export const ExitCode = { Ok: 0, Failed: 1 } as const;
export type ExitCode = (typeof ExitCode)[keyof typeof ExitCode];

/**
 * Stops a running server, giving up after a time limit.
 *
 * @param running - The server to stop.
 * @param log - Where to report a stop that failed or hung.
 * @param timeoutSeconds - Seconds to wait for it.
 * @returns {@link ExitCode.Ok} when it stopped in time, otherwise {@link ExitCode.Failed}.
 */
export async function stopWithin(
  running: RunningServer,
  log: (text: string) => void,
  timeoutSeconds: number = CLI_DEFAULTS.stopTimeoutSeconds,
): Promise<ExitCode> {
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), timeoutSeconds * MS_PER_SECOND);
  });
  try {
    const outcome = await Promise.race([running.close().then(() => 'stopped' as const), timedOut]);
    if (outcome === 'timeout') {
      log(`${ERROR_PREFIX}the server did not stop within ${timeoutSeconds} seconds.`);
      return ExitCode.Failed;
    }
    return ExitCode.Ok;
  } catch (error) {
    log(`${ERROR_PREFIX}stopping failed: ${messageOf(error, 'no reason given')}`);
    return ExitCode.Failed;
  } finally {
    clearTimeout(timer);
  }
}

export interface RunningServer {
  /** Stops serving. */
  close(): Promise<void>;
  /** The URL MCP is served at, over HTTP. */
  url?: URL;
}

/** Which tool sets each surface serves: one tool per root field, the schema-exploration tools, or both. */
const TOOLS_BY_SURFACE = {
  [Surface.Meta]: { generated: false, meta: true },
  [Surface.Generated]: { generated: true, meta: false },
  [Surface.Both]: { generated: true, meta: true },
} satisfies Record<Surface, { generated: boolean; meta: boolean }>;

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
  const served = TOOLS_BY_SURFACE[config.surface];
  return {
    schema,
    name: PACKAGE_NAME,
    executor,
    includeQueries: served.generated,
    includeMutations: served.generated && config.allowMutations,
    metaTools: served.meta ? { allowMutations: config.allowMutations } : false,
    structuredContent: config.structuredContent,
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
  const structuredContentDoesNothing = config.structuredContent && config.surface === Surface.Meta;
  if (structuredContentDoesNothing) {
    // Only generated tools have a typed result; the meta tools answer in prose, so the flag would change nothing.
    io.log(
      `${ERROR_PREFIX}--structured-content has no effect on the meta surface; pass --surface generated or both to use it.`,
    );
  }
  const schema = await loadSchema(config.schema ?? config.endpoint, { headers: config.headers });
  const options = serverOptions(config, schema);
  if (config.transport === Transport.Http) {
    const running = await serveHttp(options, config.host, config.port);
    io.log(`${ERROR_PREFIX}serving ${config.endpoint} at ${running.url}`);
    return running;
  }
  const handle = serveStdio(createMcpServerFactory(options));
  io.log(`${ERROR_PREFIX}serving ${config.endpoint} over stdio`);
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
    const isMcpPath = new URL(req.url ?? '/', 'http://localhost').pathname === MCP_PATH;
    if (!isMcpPath) {
      res.writeHead(HttpStatus.NotFound, { 'content-type': 'text/plain' }).end(`MCP is served at ${MCP_PATH}\n`);
      return;
    }
    mcp(req, res).catch((error: unknown) => {
      console.error(`${ERROR_PREFIX}${messageOf(error, 'the request failed')}`);
      if (!res.headersSent) {
        res.writeHead(HttpStatus.InternalError);
      }
      res.end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve();
    });
  });
  server.on('error', (error) => console.error(`${ERROR_PREFIX}${messageOf(error, 'the HTTP server failed')}`));
  const address = server.address();
  const isNetworkAddress = typeof address === 'object' && address !== null;
  const bound = isNetworkAddress ? address.port : port;
  const isIpv6Host = host.includes(':');
  const url = new URL(`http://${isIpv6Host ? `[${host}]` : host}:${bound}${MCP_PATH}`);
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
  const authorization = isRecord(context) ? context.authorization : undefined;
  const hasAuthorization = typeof authorization === 'string' && authorization !== '';
  return hasAuthorization ? { authorization } : {};
}
